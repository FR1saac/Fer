import { useState } from 'react';

function buildFolderTree(requests) {
  const root = { name: '', path: '', children: {}, requests: [] };

  requests.forEach((request) => {
    const folderPath = request.folder || '';
    if (!folderPath) {
      root.requests.push(request);
      return;
    }

    const segments = folderPath.split(/[\\/]/).filter(Boolean);
    let node = root;
    let accumulatedPath = '';

    segments.forEach((segment) => {
      accumulatedPath = accumulatedPath ? `${accumulatedPath}/${segment}` : segment;
      if (!node.children[segment]) {
        node.children[segment] = {
          name: segment,
          path: accumulatedPath,
          children: {},
          requests: []
        };
      }
      node = node.children[segment];
    });

    node.requests.push(request);
  });

  return root;
}

function Sidebar({ requests = [], environments = [], onSelectRequest }) {
  const [expandedFolders, setExpandedFolders] = useState(new Set());
  const rootNode = buildFolderTree(requests);

  const toggleFolder = (folderPath) => {
    const newExpanded = new Set(expandedFolders);
    if (newExpanded.has(folderPath)) {
      newExpanded.delete(folderPath);
    } else {
      newExpanded.add(folderPath);
    }
    setExpandedFolders(newExpanded);
  };

  const renderRequestItem = (request) => (
    <li key={request.id}>
      <button type="button" onClick={() => onSelectRequest(request)}>
        <span className="request-label">{request.label || `${request.method} ${request.url}`}</span>
        <span className="request-meta">{request.method}</span>
      </button>
    </li>
  );

  const renderFolderNode = (node, level = 0) => {
    const isRoot = node.path === '';
    const isExpanded = isRoot || expandedFolders.has(node.path);

    return (
      <div key={node.path || 'root'} className="folder-node" style={{ marginLeft: level * 12 }}>
        {!isRoot && (
          <button
            type="button"
            className="folder-toggle"
            onClick={() => toggleFolder(node.path)}
          >
            <span className="folder-icon">{isExpanded ? '📁' : '📂'}</span>
            <span className="folder-name">{node.name}</span>
          </button>
        )}

        {isExpanded && node.requests.length > 0 && (
          <ul
            className={isRoot ? 'root-requests-list' : 'folder-requests'}
            style={isRoot ? undefined : { marginLeft: (level + 1) * 12 }}
          >
            {node.requests.map(renderRequestItem)}
          </ul>
        )}

        {isExpanded && Object.values(node.children)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((child) => renderFolderNode(child, level + 1))}
      </div>
    );
  };

  return (
    <div className="sidebar">
      <h2>Requests</h2>
      {requests.length === 0 ? (
        <div className="sidebar-empty">No saved requests yet.</div>
      ) : (
        <div className="folders-list">{renderFolderNode(rootNode)}</div>
      )}

      <div className="sidebar-divider" />

      <h2>Environments</h2>
      {environments.length === 0 ? (
        <div className="sidebar-empty">No saved environments yet.</div>
      ) : (
        <ul className="environment-list">
          {environments.map((env) => (
            <li key={env.id}>
              <div className="environment-item">
                <span>{env.name}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default Sidebar;
