const vscode = acquireVsCodeApi();

const environmentSelector = document.getElementById('environmentSelector');
const requestTree = document.getElementById('requestTree');
const requestSearch = document.getElementById('requestSearch');
const treeContextMenu = document.getElementById('treeContextMenu');
const editorPanel = document.getElementById('editorPanel');
const responsePanel = document.getElementById('responsePanel');
const scriptOutputPanel = document.getElementById('scriptOutputPanel');
const notificationPanel = document.getElementById('notificationPanel');
const envVarTooltip = document.getElementById('envVarTooltip');
const treeLabelTooltip = document.getElementById('treeLabelTooltip');
const clearResponseButton = document.getElementById('clearResponseButton');
const copyResponseButton = document.getElementById('copyResponseButton');
const editEnvironmentButton = document.getElementById('editEnvironmentButton');
const newEnvironmentButton = document.getElementById('newEnvironmentButton');
const newRequestButton = document.getElementById('newRequestButton');
const newFolderButton = document.getElementById('newFolderButton');
const openResponseFullscreenButton = document.getElementById('openResponseFullscreen');
const openScriptOutputFullscreenButton = document.getElementById('openScriptOutputFullscreen');
const textWorkbench = document.getElementById('textWorkbench');
const textWorkbenchTitle = document.getElementById('textWorkbenchTitle');
const textWorkbenchEditor = document.getElementById('textWorkbenchEditor');
const textWorkbenchClose = document.getElementById('textWorkbenchClose');
const textWorkbenchBeautify = document.getElementById('textWorkbenchBeautify');
const textWorkbenchStatus = document.getElementById('textWorkbenchStatus');
const extensionState = vscode.getState() || {};

let activeRequest = null;
let activeRequestPath = null;
let targetFolderPath = '.request';
let selectedNodeType = extensionState.selectedNodeType || 'root';
let selectedNodePath = extensionState.selectedNodePath || '.request';
const collapsedFolders = new Set(extensionState.collapsedFolders || []);
let currentTreeNodes = [];
let treeSearchQuery = '';
let lastSavedEditorState = null;
const responseCacheByRequest = {};
let activeWorkbenchSession = null;
let isSendingRequest = false;
// Path of the request whose send is in flight (only one send runs at a time).
let pendingSendPath = null;
let activeEnvironmentId = null;
// CodeMirror editors of the open request, keyed by field id (see EDITOR_FIELDS).
const fieldEditors = Object.create(null);
let headerTable = null;
// Preferred headers view: 'json' or 'table'.
let headersView = extensionState.headersView === 'table' ? 'table' : 'json';
let workbenchEditor = null;
// Folded JSON blocks per request path and field, so they survive re-renders.
const foldStateByPath = Object.create(null);
let variableLookup = {};
// Where each visible variable comes from: Environment, Collection, Globals or Runtime.
let variableSources = {};
let dynamicVariableNames = new Set();
let draggedItem = null;
let currentDrop = null;
// Set briefly after a drag ends so the trailing click a drag can emit does not
// get treated as a real click (e.g. toggling a folder you meant to move).
let suppressTreeClickUntil = 0;
const REQUEST_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const METHOD_BADGE_LABELS = { DELETE: 'DEL', OPTIONS: 'OPT' };
const STATUS_DOT_TITLES = {
  success: 'Last send succeeded',
  warning: 'Last send returned a 4xx status',
  error: 'Last send failed (network error, 5xx status or a failed script)'
};

function getTreeParentPath(nodePath) {
  const parts = String(nodePath || '').split('/').slice(0, -1);
  return parts.length ? parts.join('/') : '.request';
}

function findTreeNodeByPath(nodePath, nodes = currentTreeNodes) {
  for (const node of nodes) {
    if (node.relativePath === nodePath) {
      return node;
    }
    if (node.children) {
      const match = findTreeNodeByPath(nodePath, node.children);
      if (match) {
        return match;
      }
    }
  }
  return null;
}

function getChildNodesForParent(parentPath) {
  if (!parentPath || parentPath === '.request') {
    return currentTreeNodes;
  }
  const node = findTreeNodeByPath(parentPath);
  return node && node.children ? node.children : [];
}

function getDraggedItem(event) {
  if (draggedItem) {
    return draggedItem;
  }

  const requestPath = event?.dataTransfer?.getData('text/fer-request-path')
    || event?.dataTransfer?.getData('application/x-fer-request');
  if (requestPath) {
    return { type: 'request', path: requestPath };
  }

  const folderPath = event?.dataTransfer?.getData('text/fer-folder-path')
    || event?.dataTransfer?.getData('application/x-fer-folder');
  if (folderPath) {
    return { type: 'folder', path: folderPath };
  }

  return null;
}

function clearDropTargetHighlight() {
  requestTree?.querySelectorAll('.tree-item.drag-target').forEach(element => element.classList.remove('drag-target'));
  requestTree?.querySelectorAll('.tree-row.drop-before, .tree-row.drop-after').forEach(element => {
    element.classList.remove('drop-before', 'drop-after');
  });
  currentDrop = null;
}

function updateDropIndicator(event) {
  if (!requestTree) {
    return;
  }

  clearDropTargetHighlight();
  const element = event.target instanceof Element ? event.target : null;
  const rowElement = element ? element.closest('.tree-row') : null;

  if (!rowElement) {
    currentDrop = { mode: 'reorder', parentPath: '.request', referencePath: null, position: 'end' };
    return;
  }

  const itemElement = rowElement.querySelector('.tree-item');
  const nodePath = itemElement?.dataset.nodePath || null;
  const nodeType = itemElement?.dataset.nodeType || null;
  if (!nodePath) {
    currentDrop = { mode: 'reorder', parentPath: '.request', referencePath: null, position: 'end' };
    return;
  }

  const rect = rowElement.getBoundingClientRect();
  const ratio = rect.height ? (event.clientY - rect.top) / rect.height : 0.5;

  if (nodeType === 'folder' && ratio > 0.25 && ratio < 0.75) {
    itemElement.classList.add('drag-target');
    currentDrop = { mode: 'folder', folderPath: nodePath };
    return;
  }

  const position = ratio < 0.5 ? 'before' : 'after';
  rowElement.classList.add(position === 'before' ? 'drop-before' : 'drop-after');
  currentDrop = {
    mode: 'reorder',
    parentPath: getTreeParentPath(nodePath),
    referencePath: nodePath,
    position
  };
}

function computeReorderedNames(parentPath, movedName, referencePath, position) {
  const siblings = getChildNodesForParent(parentPath)
    .map(node => node.relativePath.split('/').pop())
    .filter(name => name && name !== movedName);

  if (position === 'end' || !referencePath) {
    siblings.push(movedName);
    return siblings;
  }

  const referenceName = referencePath.split('/').pop();
  let index = siblings.indexOf(referenceName);
  if (index === -1) {
    siblings.push(movedName);
    return siblings;
  }
  if (position === 'after') {
    index += 1;
  }
  siblings.splice(index, 0, movedName);
  return siblings;
}

function handleTreeReorderDrop(dragPayload) {
  if (!currentDrop || currentDrop.mode !== 'reorder') {
    return false;
  }

  if (currentDrop.referencePath === dragPayload.path) {
    return true;
  }

  const movedName = dragPayload.path.split('/').pop();
  const targetParentPath = currentDrop.parentPath || '.request';

  if (dragPayload.type === 'folder') {
    if (targetParentPath === dragPayload.path || targetParentPath.startsWith(`${dragPayload.path}/`)) {
      return true;
    }
  }

  const sourceParent = getTreeParentPath(dragPayload.path);
  const orderedNames = computeReorderedNames(targetParentPath, movedName, currentDrop.referencePath, currentDrop.position);

  if (sourceParent === targetParentPath) {
    const currentNames = getChildNodesForParent(targetParentPath).map(node => node.relativePath.split('/').pop());
    if (currentNames.join('\u0000') === orderedNames.join('\u0000')) {
      return true;
    }
  }

  flushUnsavedEdits();
  vscode.postMessage({
    command: 'reorderItem',
    payload: {
      itemPath: dragPayload.path,
      itemType: dragPayload.type,
      targetParentPath,
      orderedNames
    }
  });
  return true;
}

function persistUiState() {
  vscode.setState({
    selectedNodeType,
    selectedNodePath,
    headersView,
    collapsedFolders: Array.from(collapsedFolders)
  });
}

function selectNode(type, path) {
  selectedNodeType = type;
  selectedNodePath = path;
  persistUiState();
}

function toggleFolder(relativePath) {
  if (collapsedFolders.has(relativePath)) {
    collapsedFolders.delete(relativePath);
  } else {
    collapsedFolders.add(relativePath);
  }
  persistUiState();
}

function renderEnvironmentOptions(environments, activeId) {
  if (!environmentSelector) return;
  activeEnvironmentId = activeId || null;
  environmentSelector.innerHTML = '';

  const list = Array.isArray(environments) ? environments : [];
  if (!list.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No environment';
    environmentSelector.appendChild(option);
  }

  list.forEach(env => {
    const option = document.createElement('option');
    option.value = env.id;
    option.textContent = env.id;
    if (env.id === activeId) option.selected = true;
    environmentSelector.appendChild(option);
  });

  environmentSelector.disabled = !list.length;
  if (editEnvironmentButton) {
    editEnvironmentButton.disabled = !list.length;
  }
}

function filterTreeNodes(nodes, query) {
  const result = [];
  for (const node of nodes) {
    const nameMatches = node.name.toLowerCase().includes(query);
    if (node.type === 'folder') {
      const filteredChildren = node.children ? filterTreeNodes(node.children, query) : [];
      if (nameMatches || filteredChildren.length) {
        result.push({ ...node, children: nameMatches ? (node.children || []) : filteredChildren });
      }
    } else if (nameMatches) {
      result.push(node);
    }
  }
  return result;
}

function renderTree(nodes) {
  if (!requestTree) return;
  currentTreeNodes = nodes;
  hideTreeLabelTooltip();
  requestTree.innerHTML = '';

  const query = treeSearchQuery.trim().toLowerCase();
  const forceExpand = query.length > 0;
  const displayNodes = query ? filterTreeNodes(nodes, query) : nodes;

  if (query && displayNodes.length === 0) {
    const emptyState = document.createElement('div');
    emptyState.className = 'tree-empty';

    const emptyText = document.createElement('div');
    emptyText.className = 'tree-empty-text';
    emptyText.textContent = 'No results? ):';
    emptyState.appendChild(emptyText);

    const imageSrc = requestTree.dataset.noResultsImage;
    if (imageSrc) {
      const emptyImage = document.createElement('img');
      emptyImage.className = 'tree-empty-image';
      emptyImage.src = imageSrc;
      emptyImage.alt = 'No results';
      emptyState.appendChild(emptyImage);
    }

    requestTree.appendChild(emptyState);
    return;
  }

  if (!nodes.length) {
    const emptyState = document.createElement('div');
    emptyState.className = 'tree-empty';

    const emptyText = document.createElement('div');
    emptyText.className = 'tree-empty-text';
    emptyText.textContent = 'No requests yet. Create your first one to get started.';
    emptyState.appendChild(emptyText);

    const createButton = document.createElement('button');
    createButton.type = 'button';
    createButton.className = 'sidebar-button';
    createButton.textContent = '+ New Request';
    createButton.addEventListener('click', event => {
      event.stopPropagation();
      vscode.postMessage({ command: 'createRequestInFolder', payload: '.request' });
    });
    emptyState.appendChild(createButton);

    requestTree.appendChild(emptyState);
    return;
  }

  const renderNode = (node, indent = 0) => {
    const folderCollapsed = !forceExpand && collapsedFolders.has(node.relativePath);
    const row = document.createElement('div');
    row.className = `tree-row ${node.type}`;
    row.style.paddingLeft = `${indent * 14}px`;

    const item = document.createElement('button');
    item.className = `tree-item ${node.type}`;
    item.type = 'button';
    item.dataset.nodeType = node.type;
    item.dataset.nodePath = node.relativePath;
    if (node.relativePath === activeRequestPath || (node.type === 'folder' && node.relativePath === activeFolderPath)) {
      item.classList.add('selected');
    }
    if (node.type === 'folder' && node.relativePath === targetFolderPath) {
      item.classList.add('selected-target');
    }
    if (selectedNodePath === node.relativePath && selectedNodeType === node.type) {
      item.classList.add('selected-node');
    }

    if (node.type === 'folder') {
      const toggleButton = document.createElement('button');
      toggleButton.type = 'button';
      toggleButton.className = 'tree-toggle';
      toggleButton.textContent = folderCollapsed ? '▸' : '▾';
      toggleButton.addEventListener('click', event => {
        event.stopPropagation();
        toggleFolder(node.relativePath);
        renderTree(nodes);
      });
      row.appendChild(toggleButton);
    }

    const body = document.createElement('span');
    body.className = 'tree-body';

    const nameLabel = document.createElement('span');
    nameLabel.className = 'tree-label';
    nameLabel.textContent = node.name;
    nameLabel.addEventListener('mouseenter', () => {
      if (nameLabel.scrollWidth > nameLabel.clientWidth + 1) {
        showTreeLabelTooltip(node.name, nameLabel);
      }
    });
    nameLabel.addEventListener('mouseleave', hideTreeLabelTooltip);
    body.appendChild(nameLabel);

    if (node.type === 'request') {
      const methodBadge = document.createElement('span');
      const method = node.invalid ? '!' : String(node.method || '').toUpperCase();
      methodBadge.className = `tree-method tree-method-${node.invalid ? 'invalid' : method.toLowerCase() || 'none'}`;
      methodBadge.textContent = METHOD_BADGE_LABELS[method] || method;
      if (node.invalid) {
        methodBadge.title = 'This file is not valid JSON';
      }
      item.appendChild(methodBadge);
    }

    item.appendChild(body);

    if (node.type === 'folder' && node.hasScripts) {
      const scriptsBadge = document.createElement('span');
      scriptsBadge.className = 'tree-folder-scripts';
      scriptsBadge.textContent = 'JS';
      scriptsBadge.title = 'This folder has scripts that run for every request inside it (right-click: Folder Page)';
      item.appendChild(scriptsBadge);
    }

    if (node.status) {
      const statusDot = document.createElement('span');
      statusDot.className = `tree-status-dot tree-status-${node.status}`;
      statusDot.title = STATUS_DOT_TITLES[node.status] || '';
      item.appendChild(statusDot);
    }

    item.addEventListener('click', () => {
      if (draggedItem || Date.now() < suppressTreeClickUntil) {
        // A drag is in progress or just finished on this item — ignore the click.
        return;
      }

      if (node.type === 'request') {
        flushFolderEdits();
        selectNode('request', node.relativePath);
        // Unsaved edits are saved before leaving the request; untouched requests
        // are left alone so their files are not rewritten for no reason.
        const updatedRequest = isEditorDirty() ? buildRequestFromEditor() : null;
        if (updatedRequest && activeRequest?.relativePath && activeRequest.relativePath !== node.relativePath) {
          vscode.postMessage({
            command: 'openRequestWithAutosave',
            payload: {
              currentRequestPath: activeRequest.relativePath,
              currentRequestFile: updatedRequest,
              nextRequestPath: node.relativePath
            }
          });
        } else {
          vscode.postMessage({ command: 'openRequest', payload: node.relativePath });
        }
        return;
      }

      // Clicking the folder name toggles it collapsed/expanded, same as the arrow.
      toggleFolder(node.relativePath);
      selectNode('folder', node.relativePath);
      vscode.postMessage({ command: 'selectFolder', payload: node.relativePath });
      renderTree(nodes);
    });

    if (node.type === 'request') {
      item.draggable = true;
      item.addEventListener('dragstart', event => {
        draggedItem = { type: 'request', path: node.relativePath };
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
        }
        event.dataTransfer?.setData('text/fer-request-path', node.relativePath);
        event.dataTransfer?.setData('text/plain', node.relativePath);
        event.dataTransfer?.setData('application/x-fer-request', node.relativePath);
      });
      item.addEventListener('dragend', () => {
        draggedItem = null;
        clearDropTargetHighlight();
        suppressTreeClickUntil = Date.now() + 300;
      });
    }

    if (node.type === 'folder' && node.relativePath !== '.request') {
      item.draggable = true;
      item.addEventListener('dragstart', event => {
        draggedItem = { type: 'folder', path: node.relativePath };
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
        }
        event.dataTransfer?.setData('text/fer-folder-path', node.relativePath);
        event.dataTransfer?.setData('application/x-fer-folder', node.relativePath);
      });
      item.addEventListener('dragend', () => {
        draggedItem = null;
        clearDropTargetHighlight();
        suppressTreeClickUntil = Date.now() + 300;
      });
    }

    row.appendChild(item);
    requestTree.appendChild(row);

    if (node.children && !folderCollapsed) {
      node.children.forEach(child => renderNode(child, indent + 1));
    }
  };

  displayNodes.forEach(node => renderNode(node));
}

function renderTargetFolder(path) {
  targetFolderPath = path || '.request';
}

function buildRequestFromEditor() {
  if (!activeRequest) {
    return null;
  }

  const state = readEditorState();
  if (!state.name.trim()) {
    return null;
  }

  return {
    ...activeRequest,
    name: state.name,
    request: {
      ...activeRequest.request,
      method: state.method || 'GET',
      url: state.url,
      headers: parseHeadersInput(state.headers),
      body: state.body
    },
    scripts: {
      pre: state.pre,
      after: state.after
    },
    ignoreSsl: state.ignoreSsl
  };
}

function setSendingState(isSending) {
  isSendingRequest = isSending;
  if (!isSending) {
    pendingSendPath = null;
  }

  // While a request is in flight the button turns into "Cancel".
  const sendButton = document.getElementById('sendRequestPrimary');
  if (sendButton) {
    sendButton.classList.toggle('is-loading', isSending);
    sendButton.textContent = isSending ? 'Cancel' : 'Send Request';
    sendButton.title = isSending ? 'Cancel the request that is in flight' : 'Send the request (Ctrl+Enter)';
  }

  const runButton = document.getElementById('runFolderPrimary');
  if (runButton) {
    runButton.classList.toggle('is-loading', isSending);
    runButton.textContent = isSending ? 'Cancel' : 'Run Folder';
    runButton.title = isSending ? 'Stop what is being sent' : 'Send every request in this folder (Ctrl+Enter)';
  }
}

// The code editors of the open request, by the id of their <textarea>.
const EDITOR_FIELDS = {
  requestUrl: { kind: 'url', placeholder: 'https://api.example.com/users  or  {{baseUrl}}/users' },
  requestHeaders: { kind: 'headers', lineNumbers: true, placeholder: '{\n  "Content-Type": "application/json"\n}' },
  requestBody: { kind: 'body', lineNumbers: true, placeholder: 'Request body: JSON, a GraphQL query or plain text' },
  requestPre: { kind: 'script', lineNumbers: true, placeholder: "// Runs before the request is sent.\n// env.set('id', random.uuid());" },
  requestAfter: { kind: 'script', lineNumbers: true, placeholder: "// Runs when the response arrived.\n// assert.equal(response.status, 200, 'Expected status 200');" }
};

function editorsAvailable() {
  return !!window.FerEditors && window.FerEditors.isReady();
}

function destroyFieldEditors() {
  Object.keys(fieldEditors).forEach(id => {
    try {
      fieldEditors[id].toTextArea();
    } catch {
      // The textarea may already be gone; nothing to restore.
    }
    delete fieldEditors[id];
  });
  headerTable = null;
}

function renderRequest(request) {
  if (!editorPanel) return;
  activeRequest = request;
  destroyFieldEditors();
  hideEnvTooltip();

  if (!request) {
    editorPanel.textContent = 'Select a request to start editing.';
    lastSavedEditorState = null;
    setSaveButtonDirty(false);
    clearErrors();
    return;
  }

  clearErrors();

  const saved = editorStateFromRequest(request);
  const methodOptions = REQUEST_METHODS.map(method => `<option value="${method}" ${saved.method === method ? 'selected' : ''}>${method}</option>`).join('');
  // A browser drops one newline right after <textarea>, so each textarea starts
  // with one that can be dropped.
  const textarea = (id, value, extraClass = '') => `<textarea id="${id}" class="code-editor ${extraClass}" spellcheck="false">\n${escapeHtml(value)}</textarea>`;
  // A drop-down of ready-made script pieces; picking one inserts it at the cursor.
  const snippetSelect = (id, phase) => {
    const snippets = window.FerEditors?.snippets?.[phase] || [];
    if (!snippets.length) {
      return '';
    }
    const options = snippets.map((snippet, index) => `<option value="${index}">${escapeHtml(snippet.label)}</option>`).join('');
    return `<select id="${id}" class="snippet-select" title="Insert a ready-made piece of script at the cursor" aria-label="Insert a snippet"><option value="">Snippets...</option>${options}</select>`;
  };
  const expandButton = (id, label) => `<button type="button" class="inline-expand-button" id="${id}" title="Open ${label} in a larger editor">⛶</button>`;

  editorPanel.innerHTML = `
    <section class="editor-section">
      <div class="section-header section-header-with-button">
        <span>Request</span>
        <div class="section-header-actions">
          <button id="saveRequestPrimary" type="button" class="save-button save-button-inline" title="Save the request (Ctrl+S)">Save</button>
          <button id="sendRequestPrimary" type="button" class="save-button send-button-inline" title="Send the request (Ctrl+Enter)">Send Request</button>
        </div>
      </div>
      <div class="request-field"><label for="requestName">Name</label><input id="requestName" spellcheck="false" autocomplete="off" value="${escapeHtml(saved.name)}" /></div>
      <div class="request-field"><label for="requestMethod">Method</label><select id="requestMethod">${methodOptions}</select></div>
      <div class="request-field">
        <label>URL</label>
        <div class="code-field code-field-single-line">${textarea('requestUrl', saved.url, 'code-editor-single-line')}</div>
      </div>
      <div class="request-field request-code-field">
        <div class="field-label-with-action">
          <label>Headers</label>
          <span class="field-actions">
            <span class="view-toggle" role="group" aria-label="Headers view">
              <button type="button" class="view-toggle-button" id="headersViewTable" title="Edit headers as a list of names and values">Table</button>
              <button type="button" class="view-toggle-button" id="headersViewJson" title="Edit headers as JSON">JSON</button>
            </span>
            <button type="button" class="field-action" id="beautifyHeaders" title="Format the JSON (Shift+Alt+F)">Beautify</button>
          </span>
        </div>
        <div id="headersTable" class="header-table hidden"></div>
        <div id="headersJson" class="code-field">
          ${textarea('requestHeaders', saved.headers, 'code-editor-compact with-expand')}
          ${expandButton('openHeadersFullscreen', 'headers')}
        </div>
        <div class="field-status hidden" id="requestHeadersStatus" role="status"></div>
      </div>
      <div class="request-field request-code-field">
        <div class="field-label-with-action">
          <label>Body</label>
          <span class="field-actions">
            <button type="button" class="field-action" id="beautifyBody" title="Format JSON or GraphQL (Shift+Alt+F)">Beautify</button>
          </span>
        </div>
        <div class="code-field">
          ${textarea('requestBody', saved.body, 'with-expand')}
          ${expandButton('openBodyFullscreen', 'body')}
        </div>
        <div class="field-status hidden" id="requestBodyStatus" role="status"></div>
      </div>
      <label class="inline-toggle"><input id="requestIgnoreSsl" type="checkbox" ${saved.ignoreSsl ? 'checked' : ''} /> Ignore SSL for this request</label>
    </section>
    <section class="editor-section">
      <div class="section-header section-header-with-button">
        <span>Pre Script</span>
        ${snippetSelect('preSnippets', 'pre')}
      </div>
      <div class="request-code-field">
        <div class="code-field">
          ${textarea('requestPre', saved.pre, 'script-editor with-expand')}
          ${expandButton('openPreFullscreen', 'pre script')}
        </div>
      </div>
    </section>
    <section class="editor-section">
      <div class="section-header section-header-with-button">
        <span>After Script</span>
        ${snippetSelect('afterSnippets', 'after')}
      </div>
      <div class="request-code-field">
        <div class="code-field">
          ${textarea('requestAfter', saved.after, 'script-editor with-expand')}
          ${expandButton('openAfterFullscreen', 'after script')}
        </div>
      </div>
    </section>
  `;

  setSendingState(isSendingRequest);

  // Plain controls
  ['#requestName', '#requestMethod', '#requestIgnoreSsl'].forEach(selector => {
    const control = editorPanel.querySelector(selector);
    if (!control) return;
    const eventName = control.tagName === 'SELECT' || control.type === 'checkbox' ? 'change' : 'input';
    control.addEventListener(eventName, updateUnsavedState);
  });
  document.getElementById('requestName')?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      saveRequest();
    }
  });

  // Code editors
  if (editorsAvailable()) {
    const foldKey = request.relativePath || '__unsaved__';
    foldStateByPath[foldKey] = foldStateByPath[foldKey] || Object.create(null);

    Object.entries(EDITOR_FIELDS).forEach(([id, field]) => {
      const element = document.getElementById(id);
      if (!element) return;
      foldStateByPath[foldKey][id] = foldStateByPath[foldKey][id] || Object.create(null);
      fieldEditors[id] = window.FerEditors.create(element, field.kind, {
        lineNumbers: field.lineNumbers,
        placeholder: field.placeholder,
        foldStore: foldStateByPath[foldKey][id],
        statusElement: document.getElementById(`${id}Status`),
        onChange: () => {
          updateUnsavedState();
          if (id === 'requestHeaders' && headerTable && displayedHeadersView === 'table') {
            headerTable.syncFromSource();
          }
        },
        onEnter: id === 'requestUrl' ? () => sendRequestFromEditor() : undefined,
        onFormat: id === 'requestHeaders' || id === 'requestBody' ? () => beautifyJsonField(id) : undefined
      });
    });
  } else {
    // CodeMirror failed to load: the plain textareas still work.
    Object.keys(EDITOR_FIELDS).forEach(id => {
      document.getElementById(id)?.addEventListener('input', updateUnsavedState);
    });
  }

  // Headers: table view next to the JSON view
  const headersTableElement = document.getElementById('headersTable');
  if (headersTableElement && window.FerEditors) {
    headerTable = window.FerEditors.createHeaderTable(headersTableElement, {
      getHeaders: () => {
        const parsed = parseHeadersInput(fieldValue('requestHeaders'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
      },
      setHeaders: headers => {
        setFieldValue('requestHeaders', Object.keys(headers).length ? JSON.stringify(headers, null, 2) : '{}');
      }
    });
  }
  document.getElementById('headersViewTable')?.addEventListener('click', () => setHeadersView('table', true));
  document.getElementById('headersViewJson')?.addEventListener('click', () => setHeadersView('json', true));
  setHeadersView(headersView, false);

  [['preSnippets', 'requestPre', 'pre'], ['afterSnippets', 'requestAfter', 'after']].forEach(([selectId, fieldId, phase]) => {
    const select = document.getElementById(selectId);
    select?.addEventListener('change', () => {
      const snippet = window.FerEditors?.snippets?.[phase]?.[Number(select.value)];
      select.value = '';
      if (snippet && fieldEditors[fieldId]) {
        window.FerEditors.insertSnippet(fieldEditors[fieldId], snippet.code);
      }
    });
  });

  document.getElementById('beautifyHeaders')?.addEventListener('click', () => beautifyJsonField('requestHeaders'));
  document.getElementById('beautifyBody')?.addEventListener('click', () => beautifyJsonField('requestBody'));
  document.getElementById('openHeadersFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestHeaders', 'Request Headers'));
  document.getElementById('openBodyFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestBody', 'Request Body'));
  document.getElementById('openPreFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestPre', 'Pre Script'));
  document.getElementById('openAfterFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestAfter', 'After Script'));
  document.getElementById('sendRequestPrimary')?.addEventListener('click', sendRequestFromEditor);
  document.getElementById('saveRequestPrimary')?.addEventListener('click', () => saveRequest());

  lastSavedEditorState = readEditorState();
  updateUnsavedState();
}

// Which headers view is on screen. It can differ from the preferred one
// (headersView) when the JSON is not valid and the table cannot show it.
let displayedHeadersView = 'json';

function setHeadersView(view, chosenByUser) {
  const tableElement = document.getElementById('headersTable');
  const jsonElement = document.getElementById('headersJson');
  if (!tableElement || !jsonElement) {
    return;
  }

  let display = view;
  if (display === 'table' && !(headerTable && headerTable.render())) {
    display = 'json';
    if (chosenByUser) {
      renderNotification({ message: 'The headers are not valid JSON yet. Fix them to use the table view.', kind: 'error' });
    }
  }

  if (chosenByUser && display === view) {
    headersView = view;
    persistUiState();
  }
  displayedHeadersView = display;

  tableElement.classList.toggle('hidden', display !== 'table');
  jsonElement.classList.toggle('hidden', display !== 'json');
  document.getElementById('beautifyHeaders')?.classList.toggle('hidden', display !== 'json');
  document.getElementById('requestHeadersStatus')?.classList.toggle('field-status-suppressed', display !== 'json');
  document.getElementById('headersViewTable')?.classList.toggle('active', display === 'table');
  document.getElementById('headersViewJson')?.classList.toggle('active', display === 'json');
  document.getElementById('headersViewTable')?.setAttribute('aria-pressed', String(display === 'table'));
  document.getElementById('headersViewJson')?.setAttribute('aria-pressed', String(display === 'json'));

  if (display === 'json') {
    fieldEditors.requestHeaders?.refresh();
  }
}

// Replaces the text of a code field as one undoable step.
function setFieldValue(id, text) {
  const editor = fieldEditors[id];
  if (editor) {
    window.FerEditors.setValuePreservingCursor(editor, text);
    return;
  }
  const control = document.getElementById(id);
  if (control && control.value !== text) {
    control.value = text;
    updateUnsavedState();
  }
}

function saveRequest() {
  if (activeFolder) return saveFolder();
  if (!activeRequest) return false;

  clearErrors();

  const updatedRequest = buildRequestFromEditor();
  if (!updatedRequest) {
    renderErrors(['Request name is required.']);
    return false;
  }

  vscode.postMessage({
    command: 'saveRequest',
    payload: {
      relativePath: activeRequest.relativePath,
      requestFile: updatedRequest
    }
  });
  return true;
}

// Saves unsaved edits before an action that replaces the editor content
// (creating, duplicating, renaming or moving requests), so they are not lost.
function flushUnsavedEdits() {
  if (activeFolder) {
    flushFolderEdits();
    return;
  }
  if (!activeRequest || !isEditorDirty()) {
    return;
  }
  const updatedRequest = buildRequestFromEditor();
  if (!updatedRequest) {
    return;
  }
  vscode.postMessage({
    command: 'saveRequest',
    payload: {
      relativePath: activeRequest.relativePath,
      requestFile: updatedRequest
    }
  });
}

function sendRequestFromEditor() {
  if (activeFolder) {
    runFolderFromPage();
    return;
  }
  if (!activeRequest) {
    return;
  }

  if (isSendingRequest) {
    vscode.postMessage({ command: 'cancelRequest' });
    return;
  }

  clearErrors();
  const updatedRequest = buildRequestFromEditor();
  if (!updatedRequest) {
    renderErrors(['Request name is required.']);
    return;
  }

  const hasUnsavedEdits = isEditorDirty();
  setSendingState(true);
  pendingSendPath = activeRequest.relativePath || null;
  clearScriptOutput();
  renderResponseLoading();

  // The extension saves unsaved edits first, then sends what is on disk.
  vscode.postMessage({
    command: 'sendRequestWithAutosave',
    payload: hasUnsavedEdits
      ? { currentRequestPath: activeRequest.relativePath, currentRequestFile: updatedRequest }
      : {}
  });
}

function headersToEditorText(headers) {
  return typeof headers === 'string' ? headers : JSON.stringify(headers || {}, null, 2);
}

// The editor content a saved request would produce, in the same shape as readEditorState().
function editorStateFromRequest(request) {
  return {
    name: request.name || '',
    method: String(request.request?.method || 'GET').toUpperCase(),
    url: request.request?.url || '',
    headers: headersToEditorText(request.request?.headers),
    body: request.request?.body || '',
    pre: request.scripts?.pre || '',
    after: request.scripts?.after || '',
    ignoreSsl: request.ignoreSsl === true
  };
}

function readEditorState() {
  if (!activeRequest) {
    return null;
  }

  const saved = editorStateFromRequest(activeRequest);
  const ignoreSslControl = document.getElementById('requestIgnoreSsl');

  return {
    name: fieldValue('requestName', saved.name),
    method: fieldValue('requestMethod', saved.method),
    url: fieldValue('requestUrl', saved.url),
    headers: fieldValue('requestHeaders', saved.headers),
    body: fieldValue('requestBody', saved.body),
    pre: fieldValue('requestPre', saved.pre),
    after: fieldValue('requestAfter', saved.after),
    ignoreSsl: ignoreSslControl ? ignoreSslControl.checked === true : saved.ignoreSsl
  };
}

// True when the editor already shows exactly what `request` contains. Headers are
// compared by meaning, so a different JSON layout does not count as a difference.
function editorMatchesRequest(request) {
  const current = readEditorState();
  if (!current || !request) {
    return false;
  }

  const saved = editorStateFromRequest(request);
  const sameText = (left, right) => normalizeNewlines(left) === normalizeNewlines(right);
  const headersKey = text => {
    const parsed = parseHeadersInput(text);
    return typeof parsed === 'string' ? `text:${normalizeNewlines(parsed)}` : `json:${JSON.stringify(parsed)}`;
  };

  return current.name === saved.name
    && current.method === saved.method
    && sameText(current.url, saved.url)
    && sameText(current.body, saved.body)
    && sameText(current.pre, saved.pre)
    && sameText(current.after, saved.after)
    && current.ignoreSsl === saved.ignoreSsl
    && headersKey(current.headers) === headersKey(saved.headers);
}

function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

function setSaveButtonDirty(isDirty) {
  const saveButton = document.getElementById('saveRequestPrimary') || document.getElementById('saveFolderPrimary');
  if (!saveButton) return;
  saveButton.classList.toggle('save-button-dirty', isDirty);
}

function isEditorDirty() {
  if (activeFolder) {
    return isFolderDirty();
  }
  const currentEditorState = readEditorState();
  if (!currentEditorState || !lastSavedEditorState) {
    return false;
  }
  return JSON.stringify(currentEditorState) !== JSON.stringify(lastSavedEditorState);
}

function updateUnsavedState() {
  setSaveButtonDirty(isEditorDirty());
}

function renderErrors(errors) {
  const errorPanel = document.getElementById('editorErrorPanel');
  if (!errorPanel) return;
  errorPanel.innerHTML = errors.map(error => `<div class="error-item">${escapeHtml(error)}</div>`).join('');
  errorPanel.style.display = errors.length ? 'block' : 'none';
}

function clearErrors() {
  const errorPanel = document.getElementById('editorErrorPanel');
  if (!errorPanel) return;
  errorPanel.innerHTML = '';
  errorPanel.style.display = 'none';
}

let notificationTimer = null;

function renderNotification(notification) {
  if (!notificationPanel) return;
  const message = typeof notification === 'string' ? notification : String(notification?.message ?? '');
  const isError = typeof notification === 'object' && notification?.kind === 'error';
  if (!message) return;

  notificationPanel.textContent = message;
  notificationPanel.classList.toggle('notification-error', isError);
  notificationPanel.style.display = 'block';
  clearTimeout(notificationTimer);
  // Errors stay longer: they usually need to be read, not just noticed.
  notificationTimer = setTimeout(clearNotification, isError ? 8000 : 2500);
}

function clearNotification() {
  if (!notificationPanel) return;
  clearTimeout(notificationTimer);
  notificationPanel.textContent = '';
  notificationPanel.style.display = 'none';
}

function clearResponse() {
  if (!responsePanel) return;
  renderedResponse = null;
  responsePanel.textContent = 'No response yet.';
  openResponseFullscreenButton?.classList.add('hidden');
  copyResponseButton?.classList.add('hidden');
}

function highlightEnvVariables(text) {
  return escapeHtml(String(text || '')).replace(/\{\{([^}]+)\}\}/g, (fullMatch, rawName) => {
    const name = String(rawName || '').trim();
    const defined = isVariableDefined(name);
    const valueAttr = defined ? ` data-env-value="${escapeHtml(String(variableLookup[name]))}"` : '';
    // Render the match verbatim so the overlay stays character-aligned with the
    // textarea (e.g. keep the inner spaces of "{{ baseUrl }}").
    return `<span class="env-var-token${defined ? '' : ' env-var-missing'}" data-env-name="${escapeHtml(name)}"${valueAttr}>${fullMatch}</span>`;
  });
}

// Dynamic variables such as {{$guid}} get a fresh value on every send.
function isDynamicVariable(name) {
  return dynamicVariableNames.has(name);
}

function isVariableDefined(name) {
  return Object.prototype.hasOwnProperty.call(variableLookup, name) || isDynamicVariable(name);
}

// Tooltip text for a {{variable}}: its value, or why it has none.
function describeVariable(name) {
  if (Object.prototype.hasOwnProperty.call(variableLookup, name)) {
    const value = String(variableLookup[name]);
    const text = value === '' ? '(empty value)' : value;
    // Say where the value comes from when it is not the environment.
    const source = variableSources[name];
    return source && source !== 'Environment' ? `${text}\n(${source.toLowerCase()} variable)` : text;
  }
  if (isDynamicVariable(name)) {
    return 'A new value is generated every time the request is sent';
  }
  return activeEnvironmentId
    ? `"${name}" is not defined in the "${activeEnvironmentId}" environment`
    : `"${name}" is not defined (no environment selected)`;
}

function showEnvTooltip(value, x, y) {
  if (!envVarTooltip || !value) {
    return;
  }

  envVarTooltip.textContent = value;
  envVarTooltip.classList.remove('hidden');
  const rect = envVarTooltip.getBoundingClientRect();
  const left = Math.max(6, Math.min(x + 12, window.innerWidth - rect.width - 6));
  const top = y + 12 + rect.height > window.innerHeight - 6 ? Math.max(6, y - rect.height - 8) : y + 12;
  envVarTooltip.style.left = `${left}px`;
  envVarTooltip.style.top = `${top}px`;
  envVarTooltip.setAttribute('aria-hidden', 'false');
}

function hideEnvTooltip() {
  if (!envVarTooltip) {
    return;
  }
  envVarTooltip.classList.add('hidden');
  envVarTooltip.setAttribute('aria-hidden', 'true');
}

function showTreeLabelTooltip(text, anchor) {
  if (!treeLabelTooltip || !text || !anchor) {
    return;
  }

  treeLabelTooltip.textContent = text;
  treeLabelTooltip.classList.remove('hidden');
  treeLabelTooltip.setAttribute('aria-hidden', 'false');

  const anchorRect = anchor.getBoundingClientRect();
  const tipRect = treeLabelTooltip.getBoundingClientRect();

  let left = anchorRect.left;
  const maxLeft = window.innerWidth - tipRect.width - 6;
  if (left > maxLeft) {
    left = Math.max(6, maxLeft);
  }
  if (left < 6) {
    left = 6;
  }

  let top = anchorRect.top - tipRect.height - 8;
  if (top < 6) {
    top = anchorRect.bottom + 8;
  }

  treeLabelTooltip.style.left = `${left}px`;
  treeLabelTooltip.style.top = `${top}px`;
}

function hideTreeLabelTooltip() {
  if (!treeLabelTooltip) {
    return;
  }
  treeLabelTooltip.classList.add('hidden');
  treeLabelTooltip.setAttribute('aria-hidden', 'true');
}

function attachTokenHoverForElement(element) {
  if (!element || element.dataset.tokenHoverBound === '1') {
    return;
  }

  element.addEventListener('mousemove', event => {
    const token = event.target && event.target.closest ? event.target.closest('.env-var-token') : null;
    if (token) {
      showEnvTooltip(describeVariable(token.getAttribute('data-env-name') || ''), event.clientX, event.clientY);
      return;
    }
    hideEnvTooltip();
  });

  element.addEventListener('mouseleave', hideEnvTooltip);
  element.dataset.tokenHoverBound = '1';
}

function clearCachedResponse(relativePath) {
  if (!relativePath) {
    return;
  }
  delete responseCacheByRequest[relativePath];
}

function getActiveResponsePayload() {
  if (!activeRequestPath) {
    return null;
  }
  return responseCacheByRequest[activeRequestPath] || null;
}

// What the response panel currently shows: a response payload, RESPONSE_LOADING
// or null. Used to skip re-renders that would reset the scroll position.
const RESPONSE_LOADING = { loading: true };
let renderedResponse = null;
let responseHeadersOpen = false;
const MAX_RENDERED_BODY_CHARS = 500000;

function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(milliseconds) {
  const time = Number(milliseconds) || 0;
  return time < 1000 ? `${time} ms` : `${(time / 1000).toFixed(2)} s`;
}

function renderResponseLoading() {
  if (!responsePanel) return;
  renderedResponse = RESPONSE_LOADING;
  openResponseFullscreenButton?.classList.add('hidden');
  copyResponseButton?.classList.add('hidden');
  responsePanel.innerHTML = `
    <div class="response-loading">
      <span class="response-loading-spinner" aria-hidden="true"></span>
      <span>Sending request...</span>
    </div>
  `;
}

// Shows the right thing for the open request: the loading state while its send
// is in flight, otherwise its last response (if any).
function renderResponseForActiveRequest(force = false) {
  if (isSendingRequest && pendingSendPath && pendingSendPath === activeRequestPath) {
    if (force || renderedResponse !== RESPONSE_LOADING) {
      clearScriptOutput();
      renderResponseLoading();
    }
    return;
  }

  const cachedResponse = activeRequestPath ? responseCacheByRequest[activeRequestPath] : null;
  if (!cachedResponse) {
    clearResponse();
    clearScriptOutput();
    return;
  }

  if (force || renderedResponse !== cachedResponse) {
    renderResponsePayload(cachedResponse);
  }
}

function copyActiveResponseBody() {
  const payload = getActiveResponsePayload();
  if (!payload) {
    return;
  }

  const text = typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body, null, 2);
  const done = () => renderNotification('Response body copied.');
  const fallback = () => {
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.style.position = 'fixed';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    const copied = document.execCommand('copy');
    helper.remove();
    if (copied) {
      done();
    } else {
      renderNotification({ message: 'Could not copy the response body.', kind: 'error' });
    }
  };

  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done, fallback);
  } else {
    fallback();
  }
}

function scriptLogLineClass(line) {
  if (/ - FAIL \(/.test(line) || /^ERROR:/.test(line) || /^(Pre|After) script error\b/.test(line) || /^Environment save error:/.test(line)) {
    return 'script-line-error';
  }
  if (/ - OK \(/.test(line)) {
    return 'script-line-ok';
  }
  return /^WARN:/.test(line) ? 'script-line-warn' : '';
}

function renderScriptOutput(scriptOutput) {
  if (!scriptOutputPanel) return;
  const logs = scriptOutput && Array.isArray(scriptOutput.logs) ? scriptOutput.logs : [];
  if (!logs.length) {
    clearScriptOutput();
    return;
  }

  openScriptOutputFullscreenButton?.classList.remove('hidden');
  const lines = logs.flatMap(entry => String(entry).split('\n'));
  scriptOutputPanel.innerHTML = `<pre class="script-output-logs">${lines.map(line => `<span class="${scriptLogLineClass(line)}">${highlightEnvVariables(line)}</span>`).join('\n')}</pre>`;
}

function clearScriptOutput() {
  if (!scriptOutputPanel) return;
  scriptOutputPanel.textContent = 'No script output yet.';
  openScriptOutputFullscreenButton?.classList.add('hidden');
  renderTestResults([]);
}

// The results of fer.test(...): one row per test, with the reason when it failed.
function renderTestResults(tests) {
  const container = document.getElementById('testResults');
  const list = document.getElementById('testResultsList');
  const summary = document.getElementById('testSummary');
  if (!container || !list || !summary) {
    return;
  }

  const results = Array.isArray(tests) ? tests : [];
  container.classList.toggle('hidden', results.length === 0);
  if (!results.length) {
    list.innerHTML = '';
    summary.textContent = '';
    return;
  }

  const skipped = results.filter(test => test.skipped).length;
  const failed = results.filter(test => !test.passed && !test.skipped).length;
  const passed = results.length - skipped - failed;
  const parts = [`${passed} passed`];
  if (failed) parts.push(`${failed} failed`);
  if (skipped) parts.push(`${skipped} skipped`);
  summary.textContent = parts.join(', ');
  summary.className = `test-summary ${failed ? 'test-summary-failed' : 'test-summary-passed'}`;

  list.innerHTML = results.map(test => {
    const state = test.skipped ? 'skip' : test.passed ? 'pass' : 'fail';
    const label = test.skipped ? 'SKIP' : test.passed ? 'PASS' : 'FAIL';
    const error = state === 'fail' && test.error ? `<div class="test-error">${escapeHtml(test.error)}</div>` : '';
    return `<div class="test-row test-${state}"><span class="test-mark">${label}</span><span class="test-name">${escapeHtml(test.name)}</span>${error}</div>`;
  }).join('');
}

function tokenizeGraphql(source) {
  const text = String(source);
  const tokens = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (/\s/.test(ch) || ch === ',') {
      i++;
      continue;
    }

    if (ch === '#') {
      let end = text.indexOf('\n', i);
      if (end === -1) end = text.length;
      tokens.push({ type: 'comment', value: text.slice(i, end).replace(/\s+$/, '') });
      i = end;
      continue;
    }

    if (ch === '"' && text.startsWith('"""', i)) {
      const end = text.indexOf('"""', i + 3);
      const stop = end === -1 ? text.length : end + 3;
      tokens.push({ type: 'value', value: text.slice(i, stop) });
      i = stop;
      continue;
    }

    if (ch === '"') {
      let j = i + 1;
      let value = '"';
      while (j < text.length) {
        const c = text[j];
        value += c;
        j++;
        if (c === '\\') {
          value += text[j] || '';
          j++;
        } else if (c === '"') {
          break;
        }
      }
      tokens.push({ type: 'value', value });
      i = j;
      continue;
    }

    if (text.startsWith('...', i)) {
      tokens.push({ type: 'spread', value: '...' });
      i += 3;
      continue;
    }

    if ('{}()[]'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch });
      i++;
      continue;
    }

    if (ch === ':') {
      tokens.push({ type: 'colon', value: ':' });
      i++;
      continue;
    }

    if (ch === '=') {
      tokens.push({ type: 'equals', value: '=' });
      i++;
      continue;
    }

    let j = i;
    let value = '';
    while (j < text.length && !/[\s,#"{}()\[\]:=]/.test(text[j]) && !text.startsWith('...', j)) {
      value += text[j];
      j++;
    }
    if (!value) {
      value = text[i];
      j = i + 1;
    }
    tokens.push({ type: 'word', value });
    i = j;
  }

  return tokens;
}

function formatGraphqlQuery(source) {
  const tokens = tokenizeGraphql(source);
  if (!tokens.length) {
    return String(source).trim();
  }

  let out = '';
  let indent = 0;
  let needNewline = false;
  let inlineSignature = false;
  // Stack of open inline brackets: '(' arg list, '[' list value, '{' input object.
  const inlineStack = [];

  const inInlineArgs = () => inlineStack.length > 0;
  const trimEnd = () => { out = out.replace(/[ \t]+$/, ''); };
  const endsWithOpenOrSep = () => out === '' || /[([{:=]\s*$/.test(out) || /,\s$/.test(out);
  const startsOnOwnLine = () => out === '' || /\n[ \t]*$/.test(out);
  const newline = () => {
    trimEnd();
    out += '\n' + '  '.repeat(Math.max(indent, 0));
    needNewline = false;
  };

  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k];
    const next = tokens[k + 1];

    if (inInlineArgs()) {
      if (token.type === 'punct' && (token.value === '(' || token.value === '[' || token.value === '{')) {
        inlineStack.push(token.value);
        out += token.value + (token.value === '{' ? ' ' : '');
        continue;
      }
      if (token.type === 'punct' && (token.value === ')' || token.value === ']' || token.value === '}')) {
        trimEnd();
        inlineStack.pop();
        out += (token.value === '}' ? ' }' : token.value);
        if (!inInlineArgs()) {
          needNewline = indent >= 1 && !inlineSignature;
        }
        continue;
      }
      if (token.type === 'colon') {
        trimEnd();
        out += ': ';
        continue;
      }
      if (token.type === 'equals') {
        trimEnd();
        out += ' = ';
        continue;
      }
      const top = inlineStack[inlineStack.length - 1];
      if (!endsWithOpenOrSep()) {
        const isNamedPair = (top === '(' || top === '{') && next && next.type === 'colon';
        if (isNamedPair || top === '[') {
          trimEnd();
          out += ', ';
        } else if (!/\s$/.test(out)) {
          out += ' ';
        }
      }
      out += token.value;
      continue;
    }

    if (token.type === 'punct' && (token.value === '(' || token.value === '[')) {
      trimEnd();
      out += token.value;
      inlineStack.push(token.value);
      continue;
    }

    if (token.type === 'punct' && token.value === '{') {
      trimEnd();
      out += startsOnOwnLine() ? '{' : ' {';
      indent++;
      inlineSignature = false;
      newline();
      continue;
    }

    if (token.type === 'punct' && token.value === '}') {
      indent = Math.max(indent - 1, 0);
      newline();
      out += '}';
      needNewline = indent >= 1;
      inlineSignature = false;
      continue;
    }

    if (token.type === 'comment') {
      out += startsOnOwnLine() ? token.value : ' ' + token.value;
      newline();
      continue;
    }

    if (token.type === 'colon') {
      trimEnd();
      out += ': ';
      needNewline = false;
      continue;
    }

    if (token.type === 'equals') {
      trimEnd();
      out += ' = ';
      needNewline = false;
      continue;
    }

    if (token.type === 'spread') {
      if (needNewline && !startsOnOwnLine()) newline();
      out += '...';
      if (next && next.type === 'word' && next.value !== 'on') {
        out += next.value;
        k++;
        needNewline = indent >= 1;
      } else {
        inlineSignature = true;
      }
      continue;
    }

    const isDirective = token.type === 'word' && token.value.startsWith('@');
    const signatureMode = indent === 0 || inlineSignature;

    if (isDirective) {
      trimEnd();
      out += ' ' + token.value;
      needNewline = indent >= 1 && !inlineSignature;
      continue;
    }

    if (needNewline && !startsOnOwnLine()) {
      newline();
    } else if (!startsOnOwnLine() && !/\s$/.test(out)) {
      out += ' ';
    }
    out += token.value;
    needNewline = !signatureMode;
  }

  return out
    .split('\n')
    .map(line => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseHeadersWithPlaceholders(text) {
  try {
    return JSON.parse(text);
  } catch {
    const placeholderPrefix = '__FER_PLACEHOLDER__';
    const normalized = text.replace(/:\s*\{\{([^}]+)\}\}/g, (_match, key) => `: "${placeholderPrefix}${key}__"`);
    const parsed = JSON.parse(normalized);

    const restore = value => {
      if (Array.isArray(value)) {
        return value.map(restore);
      }
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([entryKey, entryValue]) => [entryKey, restore(entryValue)]));
      }
      if (typeof value === 'string' && value.startsWith(placeholderPrefix) && value.endsWith('__')) {
        return `{{${value.slice(placeholderPrefix.length, -2)}}}`;
      }
      return value;
    };

    return restore(parsed);
  }
}

// Current text of an editor field. Code fields are CodeMirror editors; the
// fallback is only used when the control does not exist, so clearing a field
// really results in an empty value.
function fieldValue(id, fallback) {
  if (fieldEditors[id]) {
    return fieldEditors[id].getValue();
  }
  const control = document.getElementById(id);
  return control ? control.value : (fallback ?? '');
}

// Re-paints {{variable}} highlights after the variable values changed
// (environment switched, or a script set a variable).
function refreshVariableHighlights() {
  if (!window.FerEditors) {
    return;
  }
  Object.values(fieldEditors).forEach(editor => window.FerEditors.refreshVariables(editor));
  if (workbenchEditor) {
    window.FerEditors.refreshVariables(workbenchEditor);
  }
}

function looksLikeGraphqlBody(text) {
  return !!window.FerEditors && window.FerEditors.looksLikeGraphql(text);
}

// Formats JSON, or a GraphQL document when `allowGraphql` is set.
// Returns { text } or { error }.
function formatCode(raw, allowGraphql) {
  try {
    return { text: JSON.stringify(JSON.parse(raw), null, 2) };
  } catch {
    // Not plain JSON: maybe JSON with {{placeholders}}, or GraphQL.
  }

  if (allowGraphql && looksLikeGraphqlBody(raw)) {
    try {
      return { text: formatGraphqlQuery(raw) };
    } catch {
      return { error: 'could not be formatted as JSON or GraphQL.' };
    }
  }

  const problem = window.FerEditors ? window.FerEditors.validateJson(raw) : { ok: false, message: 'is not valid JSON.', line: 0 };
  if (problem.ok) {
    // Valid apart from unquoted {{placeholders}}: JSON.parse cannot format it.
    return { error: 'contains {{placeholders}} without quotes, so it cannot be re-formatted automatically.' };
  }
  return { error: `is not valid JSON (line ${problem.line + 1}: ${problem.message}).` };
}

const FIELD_LABELS = {
  requestHeaders: 'Headers',
  requestBody: 'Body',
  requestPre: 'Pre script',
  requestAfter: 'After script',
  requestUrl: 'URL'
};

function beautifyJsonField(fieldId) {
  const raw = fieldValue(fieldId);
  if (!raw.trim()) {
    return;
  }

  const result = formatCode(raw, fieldId === 'requestBody');
  if (result.error) {
    renderErrors([`${FIELD_LABELS[fieldId] || 'The text'} ${result.error}`]);
    return;
  }

  setFieldValue(fieldId, result.text);
  fieldEditors[fieldId]?.focus();
  updateUnsavedState();
  clearErrors();
}

// ---- The enlarged editor ("workbench") ----

function destroyWorkbenchEditor() {
  if (workbenchEditor) {
    try {
      workbenchEditor.toTextArea();
    } catch {
      // Already detached.
    }
    workbenchEditor = null;
  }
}

function getWorkbenchValue() {
  return workbenchEditor ? workbenchEditor.getValue() : textWorkbenchEditor.value;
}

function openTextWorkbench({ title, value, kind, onApply }) {
  if (!textWorkbench || !textWorkbenchEditor || !textWorkbenchTitle) {
    return;
  }

  const editable = typeof onApply === 'function';
  const canBeautify = editable && (kind === 'headers' || kind === 'body');
  activeWorkbenchSession = { onApply, editable, kind, returnFocus: document.activeElement };
  textWorkbenchTitle.textContent = title;

  destroyWorkbenchEditor();
  textWorkbenchEditor.value = value || '';
  textWorkbenchEditor.readOnly = !editable;
  textWorkbenchEditor.classList.toggle('workbench-readonly', !editable);
  textWorkbenchBeautify?.classList.toggle('hidden', !canBeautify);
  if (textWorkbenchStatus) {
    textWorkbenchStatus.textContent = '';
    textWorkbenchStatus.classList.add('hidden');
  }

  textWorkbench.classList.remove('hidden');
  textWorkbench.setAttribute('aria-hidden', 'false');
  // Every time the large editor opens, its text starts at the normal size.
  setWorkbenchFontSize(WORKBENCH_FONT.base);

  if (editorsAvailable()) {
    workbenchEditor = window.FerEditors.create(textWorkbenchEditor, kind || 'text', {
      readOnly: !editable,
      autofocus: true,
      lineNumbers: true,
      // The enlarged editor scrolls inside itself, so only the visible part is rendered.
      viewportMargin: 30,
      statusElement: editable ? textWorkbenchStatus : null,
      onFormat: canBeautify ? beautifyWorkbench : undefined
    });
    workbenchEditor.setSize(null, '100%');
    setTimeout(() => {
      if (workbenchEditor) {
        workbenchEditor.refresh();
        workbenchEditor.focus();
      }
    }, 0);
  } else {
    textWorkbenchEditor.focus();
  }
}

// ---- Text size in the enlarged editor (Ctrl + / Ctrl - / Ctrl 0 / Ctrl + mouse wheel) ----
// Only the text of the large editor grows or shrinks; nothing else is zoomed,
// and the size goes back to normal when the large editor is closed.
const WORKBENCH_FONT = { base: 13, min: 8, max: 48 };
let workbenchFontSize = WORKBENCH_FONT.base;

function isWorkbenchOpen() {
  return !!textWorkbench && !textWorkbench.classList.contains('hidden');
}

function setWorkbenchFontSize(size) {
  const next = Math.min(WORKBENCH_FONT.max, Math.max(WORKBENCH_FONT.min, Math.round(size)));
  const changed = next !== workbenchFontSize;
  workbenchFontSize = next;
  if (!textWorkbench) {
    return;
  }

  textWorkbench.style.setProperty('--workbench-font-size', `${next}px`);
  const label = document.getElementById('textWorkbenchZoom');
  if (label) {
    label.textContent = `${Math.round((next / WORKBENCH_FONT.base) * 100)}%`;
  }
  // The - and + buttons stop working at the smallest and largest size.
  const smaller = document.getElementById('textWorkbenchSmaller');
  const bigger = document.getElementById('textWorkbenchBigger');
  if (smaller) smaller.disabled = next <= WORKBENCH_FONT.min;
  if (bigger) bigger.disabled = next >= WORKBENCH_FONT.max;
  if (changed && workbenchEditor) {
    // The editor has to measure its characters again after the size changed.
    workbenchEditor.refresh();
  }
}

function changeWorkbenchFontSize(steps) {
  setWorkbenchFontSize(workbenchFontSize + steps);
}

// What a key press means for the text size: +1 bigger, -1 smaller, 0 reset, null nothing.
function textSizeKey(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) {
    return null;
  }
  if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') {
    return 1;
  }
  if (event.key === '-' || event.key === '_' || event.code === 'NumpadSubtract') {
    return -1;
  }
  if (event.key === '0' || event.code === 'Numpad0') {
    return 0;
  }
  return null;
}

// These listeners run before anything else sees the event (capture), and stop
// it there. Otherwise VS Code would also receive Ctrl + and zoom its whole window.
window.addEventListener('keydown', event => {
  if (!isWorkbenchOpen()) {
    return;
  }
  const direction = textSizeKey(event);
  if (direction === null) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (direction === 0) {
    setWorkbenchFontSize(WORKBENCH_FONT.base);
  } else {
    changeWorkbenchFontSize(direction * 2);
  }
}, true);

window.addEventListener('wheel', event => {
  if (!isWorkbenchOpen() || !(event.ctrlKey || event.metaKey) || event.deltaY === 0) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  changeWorkbenchFontSize(event.deltaY < 0 ? 1 : -1);
}, { capture: true, passive: false });

document.getElementById('textWorkbenchZoom')?.addEventListener('click', () => {
  setWorkbenchFontSize(WORKBENCH_FONT.base);
  workbenchEditor?.focus();
});

// The - and + buttons next to Close do the same as Ctrl - and Ctrl +.
// The focus goes straight back to the text, so typing can continue.
document.getElementById('textWorkbenchSmaller')?.addEventListener('click', () => {
  changeWorkbenchFontSize(-2);
  workbenchEditor?.focus();
});

document.getElementById('textWorkbenchBigger')?.addEventListener('click', () => {
  changeWorkbenchFontSize(2);
  workbenchEditor?.focus();
});

function beautifyWorkbench() {
  if (!workbenchEditor || !activeWorkbenchSession || !activeWorkbenchSession.editable) {
    return;
  }
  const raw = workbenchEditor.getValue();
  if (!raw.trim()) {
    return;
  }
  const result = formatCode(raw, activeWorkbenchSession.kind === 'body');
  if (result.error) {
    renderNotification({ message: `The text ${result.error}`, kind: 'error' });
    return;
  }
  window.FerEditors.setValuePreservingCursor(workbenchEditor, result.text);
  workbenchEditor.focus();
}

function applyTextWorkbenchChanges() {
  if (!activeWorkbenchSession || !textWorkbenchEditor || !activeWorkbenchSession.editable) {
    return;
  }
  activeWorkbenchSession.onApply(getWorkbenchValue());
}

function closeTextWorkbench() {
  if (!textWorkbench) {
    return;
  }

  applyTextWorkbenchChanges();
  const returnFocus = activeWorkbenchSession?.returnFocus;
  destroyWorkbenchEditor();
  textWorkbench.classList.add('hidden');
  textWorkbench.setAttribute('aria-hidden', 'true');
  activeWorkbenchSession = null;
  setWorkbenchFontSize(WORKBENCH_FONT.base);
  if (returnFocus && typeof returnFocus.focus === 'function' && document.contains(returnFocus)) {
    returnFocus.focus();
  }
}

function openRequestFieldWorkbench(fieldId, title) {
  if (!document.getElementById(fieldId)) {
    return;
  }

  openTextWorkbench({
    title,
    value: fieldValue(fieldId),
    kind: (EDITOR_FIELDS[fieldId] || FOLDER_FIELDS[fieldId])?.kind || 'text',
    onApply: nextValue => {
      if (!document.getElementById(fieldId)) {
        return;
      }
      setFieldValue(fieldId, nextValue);
      updateUnsavedState();
    }
  });
}

function openResponseWorkbench() {
  const payload = getActiveResponsePayload();
  if (!payload) {
    renderNotification('No response to open yet.');
    return;
  }

  const formatted = formatResponseBody(payload.body ?? '');
  openTextWorkbench({
    title: 'Response Body',
    value: formatted.text,
    kind: formatted.isJson ? 'json' : 'text'
  });
}

function openScriptOutputWorkbench() {
  const payload = getActiveResponsePayload();
  if (!payload) {
    renderNotification('No script output to open yet.');
    return;
  }

  const logs = payload.scriptOutput && Array.isArray(payload.scriptOutput.logs)
    ? payload.scriptOutput.logs
    : [];

  openTextWorkbench({
    title: 'Script Output',
    value: logs.join('\n'),
    kind: 'text'
  });
}

// ---- Response ----

// Pretty-prints a JSON response body. Returns { text, isJson }.
function formatResponseBody(body) {
  if (typeof body !== 'string') {
    return { text: JSON.stringify(body, null, 2), isJson: true };
  }
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { text: JSON.stringify(JSON.parse(body), null, 2), isJson: true };
    } catch {
      // Not JSON after all: show it as it is.
    }
  }
  return { text: body, isJson: false };
}

function renderResponsePayload(payload) {
  if (!responsePanel) return;
  renderedResponse = payload;

  const statusCode = Number(payload.status || 0);
  const failed = payload.failed === true || statusCode === 0;
  const statusClass = failed || statusCode >= 400
    ? 'response-status-error'
    : statusCode >= 200 && statusCode < 400
      ? 'response-status-success'
      : 'response-status-neutral';
  const statusLabel = failed ? 'Not sent' : `${statusCode}${payload.statusText ? ` ${payload.statusText}` : ''}`;

  const headerEntries = Object.entries(payload.headers || {});
  const headersMarkup = headerEntries.length
    ? `
    <details class="response-headers-wrap" id="responseHeadersDetails" ${responseHeadersOpen ? 'open' : ''}>
      <summary>Headers (${headerEntries.length})</summary>
      <table class="response-headers-table">
        ${headerEntries.map(([name, value]) => `<tr><th>${escapeHtml(name)}</th><td>${escapeHtml(value)}</td></tr>`).join('')}
      </table>
    </details>`
    : '';

  const formatted = formatResponseBody(payload.body ?? '');
  const truncated = formatted.text.length > MAX_RENDERED_BODY_CHARS;
  const visibleBody = truncated ? formatted.text.slice(0, MAX_RENDERED_BODY_CHARS) : formatted.text;
  // Failures are short messages; real bodies get a read-only code viewer.
  const useViewer = !failed && !!visibleBody && editorsAvailable();
  const bodyMarkup = !visibleBody
    ? '<div class="response-body-empty">The response has no body.</div>'
    : useViewer
      ? '<div class="response-body-viewer"><textarea id="responseBodyViewer" readonly></textarea></div>'
      : `<pre class="response-body-pre">${highlightEnvVariables(visibleBody)}</pre>`;
  const truncatedNote = truncated
    ? `<div class="response-body-note">Showing the first ${MAX_RENDERED_BODY_CHARS.toLocaleString()} characters. Use Copy to get the full body.</div>`
    : '';

  renderScriptOutput(payload.scriptOutput);
  renderTestResults(payload.tests);
  openResponseFullscreenButton?.classList.toggle('hidden', !visibleBody);
  copyResponseButton?.classList.toggle('hidden', !visibleBody);
  responsePanel.innerHTML = `
    <div class="response-metrics">
      <div class="response-metric ${statusClass}">
        <span class="response-metric-label">Status</span>
        <span class="response-metric-value">${escapeHtml(statusLabel)}</span>
      </div>
      <div class="response-metric">
        <span class="response-metric-label">Time</span>
        <span class="response-metric-value">${failed ? '-' : escapeHtml(formatDuration(payload.timeMs))}</span>
      </div>
      <div class="response-metric">
        <span class="response-metric-label">Size</span>
        <span class="response-metric-value">${failed ? '-' : escapeHtml(formatBytes(payload.size))}</span>
      </div>
    </div>${headersMarkup}
    <div class="response-body-wrap">
      <div class="response-body-title">${failed ? 'Details' : 'Body'}</div>
      ${bodyMarkup}
      ${truncatedNote}
    </div>
  `;

  const viewerElement = document.getElementById('responseBodyViewer');
  if (viewerElement) {
    viewerElement.value = visibleBody;
    // Scrolls inside itself, so only the visible lines are rendered.
    window.FerEditors.create(viewerElement, formatted.isJson ? 'json' : 'text', { readOnly: true, viewportMargin: 30 });
  }

  document.getElementById('responseHeadersDetails')?.addEventListener('toggle', event => {
    responseHeadersOpen = event.target.open === true;
  });
}

// ------------------------------------------------------------ folder page --
// A folder has a page of its own: its pre and after scripts, which run for
// every request inside the folder, and a Run button that sends all of its
// requests one after another. The result of a run is shown where a request
// shows its response.

const FOLDER_FIELDS = {
  folderPre: {
    kind: 'script',
    lineNumbers: true,
    placeholder: "// Runs before every request in this folder.\n// fer.request.headers.upsert({ key: 'Authorization', value: 'Bearer {{token}}' });"
  },
  folderAfter: {
    kind: 'script',
    lineNumbers: true,
    placeholder: "// Runs after every request in this folder.\n// fer.test('no server error', () => { fer.expect(fer.response.code).to.be.below(500); });"
  }
};

// The folder whose page is open (null while a request is open).
let activeFolder = null;
let activeFolderPath = null;
let lastSavedFolderState = null;
// The last run of each folder, by folder path:
// { entries, summary, running, total, iterations, current }
const runResultsByFolder = Object.create(null);
// Which rows of the run result on screen are expanded (by position in the run).
const openRunEntries = new Set();
// The folder whose run result is on screen, to skip re-renders that would reset the scroll position.
let renderedRunFolder = null;
// Set by "Run Folder" in the tree menu: run as soon as the page of this folder is open.
let runFolderWhenOpened = null;
// The run options are kept while the panel is open.
const folderRunSettings = { iterations: 1, stopOnFailure: false };

function folderStateFromFolder(folder) {
  return {
    pre: folder?.scripts?.pre || '',
    after: folder?.scripts?.after || ''
  };
}

function readFolderState() {
  if (!activeFolder) {
    return null;
  }
  const saved = folderStateFromFolder(activeFolder);
  return {
    pre: fieldValue('folderPre', saved.pre),
    after: fieldValue('folderAfter', saved.after)
  };
}

function sameFolderState(left, right) {
  return !!left && !!right
    && normalizeNewlines(left.pre) === normalizeNewlines(right.pre)
    && normalizeNewlines(left.after) === normalizeNewlines(right.after);
}

function isFolderDirty() {
  const current = readFolderState();
  if (!current || !lastSavedFolderState) {
    return false;
  }
  return !sameFolderState(current, lastSavedFolderState);
}

function saveFolder() {
  if (!activeFolder) {
    return false;
  }
  clearErrors();
  vscode.postMessage({
    command: 'saveFolder',
    payload: { folderPath: activeFolder.relativePath, scripts: readFolderState() }
  });
  return true;
}

// Saves unsaved folder scripts before the page is replaced by something else.
function flushFolderEdits() {
  if (activeFolder && isFolderDirty()) {
    saveFolder();
  }
}

function openFolderPage(folderPath) {
  flushUnsavedEdits();
  vscode.postMessage({ command: 'openFolderPage', payload: folderPath });
}

function describeRequestCount(count) {
  if (!count) {
    return 'No requests in this folder yet';
  }
  return count === 1 ? '1 request' : `${count} requests`;
}

function folderDisplayPath(folder) {
  return folder.relativePath === '.request'
    ? 'Every request of this workspace'
    : folder.relativePath.split('/').slice(1).join(' / ');
}

function updateFolderHeader() {
  if (!activeFolder) {
    return;
  }
  const name = document.getElementById('folderName');
  const location = document.getElementById('folderLocation');
  const count = document.getElementById('folderCount');
  if (name) name.textContent = activeFolder.name;
  if (location) location.textContent = folderDisplayPath(activeFolder);
  if (count) count.textContent = describeRequestCount(Number(activeFolder.requestCount) || 0);
}

function readFolderRunOptions() {
  const iterationsControl = document.getElementById('folderIterations');
  const stopControl = document.getElementById('folderStopOnFailure');
  if (iterationsControl) {
    const value = Math.floor(Number(iterationsControl.value));
    folderRunSettings.iterations = Number.isFinite(value) ? Math.max(1, Math.min(100, value)) : 1;
    iterationsControl.value = String(folderRunSettings.iterations);
  }
  if (stopControl) {
    folderRunSettings.stopOnFailure = stopControl.checked === true;
  }
  return { ...folderRunSettings };
}

function renderFolderPage(folder) {
  if (!editorPanel) return;
  destroyFieldEditors();
  hideEnvTooltip();
  clearErrors();
  activeRequest = null;
  lastSavedEditorState = null;
  activeFolder = folder;

  const saved = folderStateFromFolder(folder);
  const textarea = (id, value) => `<textarea id="${id}" class="code-editor script-editor with-expand" spellcheck="false">\n${escapeHtml(value)}</textarea>`;
  const snippetSelect = (id, phase) => {
    const snippets = window.FerEditors?.snippets?.[phase] || [];
    if (!snippets.length) {
      return '';
    }
    const options = snippets.map((snippet, index) => `<option value="${index}">${escapeHtml(snippet.label)}</option>`).join('');
    return `<select id="${id}" class="snippet-select" title="Insert a ready-made piece of script at the cursor" aria-label="Insert a snippet"><option value="">Snippets...</option>${options}</select>`;
  };
  const expandButton = (id, label) => `<button type="button" class="inline-expand-button" id="${id}" title="Open ${label} in a larger editor">⛶</button>`;

  editorPanel.innerHTML = `
    <section class="editor-section folder-page" id="folderPage">
      <div class="section-header section-header-with-button">
        <span>Folder</span>
        <div class="section-header-actions">
          <button id="saveFolderPrimary" type="button" class="save-button save-button-inline" title="Save the folder scripts (Ctrl+S)">Save</button>
          <button id="runFolderPrimary" type="button" class="save-button send-button-inline" title="Send every request in this folder (Ctrl+Enter)">Run Folder</button>
        </div>
      </div>
      <div class="folder-summary">
        <div class="folder-name" id="folderName"></div>
        <div class="folder-facts"><span id="folderLocation"></span><span class="folder-facts-separator">·</span><span id="folderCount"></span></div>
      </div>
      <div class="folder-run-options">
        <label class="inline-toggle" for="folderIterations">Run it
          <input id="folderIterations" class="folder-iterations" type="number" min="1" max="100" step="1" value="${folderRunSettings.iterations}" />
          time(s)</label>
        <label class="inline-toggle"><input id="folderStopOnFailure" type="checkbox" ${folderRunSettings.stopOnFailure ? 'checked' : ''} /> Stop at the first failure</label>
      </div>
      <div class="folder-hint">
        Run Folder sends the requests of this folder one after another, in the order of the list on the left, sub-folders included.
        The two scripts below belong to the folder: they run for every request inside it, also when you send one of them on its own.
      </div>
    </section>
    <section class="editor-section">
      <div class="section-header section-header-with-button">
        <span>Folder Pre Script</span>
        ${snippetSelect('folderPreSnippets', 'pre')}
      </div>
      <div class="section-note">Runs before each request in this folder, ahead of the request's own pre script.</div>
      <div class="request-code-field">
        <div class="code-field">
          ${textarea('folderPre', saved.pre)}
          ${expandButton('openFolderPreFullscreen', 'the folder pre script')}
        </div>
      </div>
    </section>
    <section class="editor-section">
      <div class="section-header section-header-with-button">
        <span>Folder After Script</span>
        ${snippetSelect('folderAfterSnippets', 'after')}
      </div>
      <div class="section-note">Runs after each request in this folder answered, ahead of the request's own after script.</div>
      <div class="request-code-field">
        <div class="code-field">
          ${textarea('folderAfter', saved.after)}
          ${expandButton('openFolderAfterFullscreen', 'the folder after script')}
        </div>
      </div>
    </section>
  `;

  updateFolderHeader();
  setSendingState(isSendingRequest);

  if (editorsAvailable()) {
    const foldKey = `folder:${folder.relativePath}`;
    foldStateByPath[foldKey] = foldStateByPath[foldKey] || Object.create(null);
    Object.entries(FOLDER_FIELDS).forEach(([id, field]) => {
      const element = document.getElementById(id);
      if (!element) return;
      foldStateByPath[foldKey][id] = foldStateByPath[foldKey][id] || Object.create(null);
      fieldEditors[id] = window.FerEditors.create(element, field.kind, {
        lineNumbers: field.lineNumbers,
        placeholder: field.placeholder,
        foldStore: foldStateByPath[foldKey][id],
        onChange: updateUnsavedState
      });
    });
  } else {
    Object.keys(FOLDER_FIELDS).forEach(id => {
      document.getElementById(id)?.addEventListener('input', updateUnsavedState);
    });
  }

  [['folderPreSnippets', 'folderPre', 'pre'], ['folderAfterSnippets', 'folderAfter', 'after']].forEach(([selectId, fieldId, phase]) => {
    const select = document.getElementById(selectId);
    select?.addEventListener('change', () => {
      const snippet = window.FerEditors?.snippets?.[phase]?.[Number(select.value)];
      select.value = '';
      if (snippet && fieldEditors[fieldId]) {
        window.FerEditors.insertSnippet(fieldEditors[fieldId], snippet.code);
      }
    });
  });

  document.getElementById('openFolderPreFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('folderPre', 'Folder Pre Script'));
  document.getElementById('openFolderAfterFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('folderAfter', 'Folder After Script'));
  document.getElementById('saveFolderPrimary')?.addEventListener('click', () => saveFolder());
  document.getElementById('runFolderPrimary')?.addEventListener('click', runFolderFromPage);
  document.getElementById('folderIterations')?.addEventListener('change', readFolderRunOptions);
  document.getElementById('folderStopOnFailure')?.addEventListener('change', readFolderRunOptions);

  lastSavedFolderState = readFolderState();
  updateUnsavedState();
}

// The right-hand column shows a response for a request and a run result for a folder.
function setResponseMode(mode) {
  const column = document.getElementById('responseColumn');
  const title = document.getElementById('responseTitle');
  if (!column || column.dataset.mode === mode) {
    return;
  }
  column.dataset.mode = mode;
  column.classList.toggle('response-folder-mode', mode === 'folder');
  if (title) {
    title.textContent = mode === 'folder' ? 'Run Result' : 'Response';
  }
  // Whatever was on screen belongs to the other mode.
  renderedResponse = null;
  renderedRunFolder = null;
}

function leaveFolderPage() {
  activeFolder = null;
  lastSavedFolderState = null;
  openRunEntries.clear();
  setResponseMode('request');
}

// Called for every state update while a folder page is the open page.
function applyFolderState(folder, lookupChanged) {
  const samePage = !!activeFolder
    && activeFolder.relativePath === folder.relativePath
    && !!document.getElementById('folderPage');
  setResponseMode('folder');

  if (samePage && sameFolderState(readFolderState(), folderStateFromFolder(folder))) {
    // The page already shows these scripts (typically right after a save).
    activeFolder = folder;
    lastSavedFolderState = readFolderState();
    updateFolderHeader();
    updateUnsavedState();
    clearErrors();
    if (lookupChanged) refreshVariableHighlights();
  } else if (samePage && isFolderDirty()) {
    // The file changed in the background while there are unsaved edits: the edits win.
    activeFolder = folder;
    lastSavedFolderState = folderStateFromFolder(folder);
    updateFolderHeader();
    updateUnsavedState();
    if (lookupChanged) refreshVariableHighlights();
  } else {
    openRunEntries.clear();
    renderFolderPage(folder);
  }

  renderRunResult();

  if (runFolderWhenOpened === folder.relativePath) {
    runFolderWhenOpened = null;
    if (!isSendingRequest) {
      runFolderFromPage();
    }
  } else {
    runFolderWhenOpened = null;
  }
}

function runFolderFromPage() {
  if (!activeFolder) {
    return;
  }
  if (isSendingRequest) {
    vscode.postMessage({ command: 'cancelRequest' });
    return;
  }

  clearErrors();
  const folderPath = activeFolder.relativePath;
  const options = readFolderRunOptions();
  runResultsByFolder[folderPath] = {
    entries: [],
    summary: null,
    running: true,
    total: null,
    iterations: options.iterations,
    current: null
  };
  openRunEntries.clear();
  setSendingState(true);
  renderRunResult(true);

  // The extension saves unsaved scripts first, then runs what is on disk.
  vscode.postMessage({
    command: 'runFolder',
    payload: {
      folderPath,
      scripts: isFolderDirty() ? readFolderState() : undefined,
      iterations: options.iterations,
      stopOnFailure: options.stopOnFailure
    }
  });
}

// ------------------------------------------------------------- run result --

const RUN_OUTCOME_LABELS = {
  success: 'Succeeded',
  warning: 'Answered with a 4xx status',
  error: 'Failed',
  skipped: 'Skipped by a pre script',
  cancelled: 'Cancelled'
};

function countRunTests(entries) {
  const counts = { passed: 0, failed: 0, skipped: 0 };
  entries.forEach(entry => (entry.tests || []).forEach(test => {
    if (test.skipped) counts.skipped++;
    else if (test.passed) counts.passed++;
    else counts.failed++;
  }));
  return counts;
}

function runEntryMarkup(entry, run) {
  const tests = Array.isArray(entry.tests) ? entry.tests : [];
  const failedTests = tests.filter(test => !test.passed && !test.skipped).length;
  const passedTests = tests.filter(test => test.passed && !test.skipped).length;
  const method = String(entry.method || '').toUpperCase();
  const dotClass = entry.outcome === 'success' || entry.outcome === 'warning' || entry.outcome === 'error'
    ? `tree-status-${entry.outcome}`
    : 'run-dot-neutral';
  const statusText = entry.status
    ? String(entry.status)
    : entry.outcome === 'skipped' ? 'skipped' : entry.outcome === 'cancelled' ? 'cancelled' : 'not sent';
  const testsChip = tests.length
    ? `<span class="run-entry-tests ${failedTests ? 'run-entry-tests-failed' : 'run-entry-tests-passed'}" title="${passedTests} of ${tests.length} tests passed">${passedTests}/${tests.length}</span>`
    : '';

  const facts = [RUN_OUTCOME_LABELS[entry.outcome] || ''];
  if (entry.status) {
    facts.push(`${entry.status}${entry.statusText ? ` ${entry.statusText}` : ''}`);
    facts.push(formatDuration(entry.timeMs));
  }
  const message = entry.message ? `<div class="run-entry-message">${escapeHtml(entry.message)}</div>` : '';
  const testRows = tests.map(test => {
    const state = test.skipped ? 'skip' : test.passed ? 'pass' : 'fail';
    const label = test.skipped ? 'SKIP' : test.passed ? 'PASS' : 'FAIL';
    const error = state === 'fail' && test.error ? `<div class="test-error">${escapeHtml(test.error)}</div>` : '';
    return `<div class="test-row test-${state}"><span class="test-mark">${label}</span><span class="test-name">${escapeHtml(test.name)}</span>${error}</div>`;
  }).join('');
  const logLines = (Array.isArray(entry.logs) ? entry.logs : []).flatMap(line => String(line).split('\n'));
  const logs = logLines.length
    ? `<pre class="script-output-logs run-entry-logs">${logLines.map(line => `<span class="${scriptLogLineClass(line)}">${highlightEnvVariables(line)}</span>`).join('\n')}</pre>`
    : '';

  const passLabel = run.iterations > 1 && (entry.index === 0 || run.entries[entry.index - 1]?.iteration !== entry.iteration)
    ? `<div class="run-pass-label">Pass ${entry.iteration + 1} of ${run.iterations}</div>`
    : '';

  return `${passLabel}
    <details class="run-entry run-entry-${escapeHtml(entry.outcome)}" data-index="${entry.index}" ${openRunEntries.has(entry.index) ? 'open' : ''}>
      <summary title="${escapeHtml(entry.name)}">
        <span class="tree-status-dot ${dotClass}"></span>
        <span class="tree-method tree-method-${escapeHtml(method.toLowerCase() || 'none')}">${escapeHtml(METHOD_BADGE_LABELS[method] || method)}</span>
        <span class="run-entry-name">${escapeHtml(entry.name)}</span>
        ${testsChip}
        <span class="run-entry-status">${escapeHtml(statusText)}</span>
      </summary>
      <div class="run-entry-body">
        <div class="run-entry-facts">${escapeHtml(facts.filter(Boolean).join(' · '))}</div>
        ${message}
        ${testRows ? `<div class="test-list">${testRows}</div>` : ''}
        ${logs}
        <button type="button" class="field-action run-entry-open" data-request-path="${escapeHtml(entry.requestPath)}" title="Open this request with the response it got in this run">Open request</button>
      </div>
    </details>`;
}

function runHeaderMarkup(run) {
  const done = run.entries.length;
  const failedRequests = run.entries.filter(entry => entry.outcome === 'error').length;
  const tests = countRunTests(run.entries);
  const testTotal = tests.passed + tests.failed;
  const requestsValue = run.running && run.total ? `${done} / ${run.total}` : String(done);
  const duration = run.summary ? formatDuration(run.summary.durationMs) : '-';

  let stateClass = 'run-state-finished';
  let stateText;
  if (run.running) {
    stateClass = 'run-state-running';
    const currentName = run.current ? (findTreeNodeByPath(run.current.requestPath)?.name || '') : '';
    stateText = currentName ? `Running ${run.current.index + 1}${run.total ? ` of ${run.total}` : ''}: ${currentName}` : 'Running...';
  } else if (run.summary?.stoppedBecause) {
    stateClass = 'run-state-stopped';
    stateText = run.summary.stoppedBecause;
  } else if (!done) {
    stateText = 'There are no requests in this folder to run.';
  } else if (failedRequests || tests.failed) {
    stateClass = 'run-state-failed';
    stateText = failedRequests === 1 ? 'Finished: 1 request failed.' : `Finished: ${failedRequests} requests failed.`;
  } else {
    stateClass = 'run-state-passed';
    stateText = done === 1 ? 'Finished: the request went through.' : `Finished: all ${done} requests went through.`;
  }

  return `
    <div class="run-metrics">
      <div class="response-metric"><span class="response-metric-label">Requests</span><span class="response-metric-value" id="runRequests">${escapeHtml(requestsValue)}</span></div>
      <div class="response-metric ${failedRequests ? 'response-status-error' : done && !run.running ? 'response-status-success' : ''}"><span class="response-metric-label">Failed</span><span class="response-metric-value" id="runFailed">${failedRequests}</span></div>
      <div class="response-metric ${tests.failed ? 'response-status-error' : testTotal ? 'response-status-success' : ''}"><span class="response-metric-label">Tests</span><span class="response-metric-value" id="runTests">${testTotal ? `${tests.passed} / ${testTotal}` : '-'}</span></div>
      <div class="response-metric"><span class="response-metric-label">Time</span><span class="response-metric-value" id="runTime">${escapeHtml(duration)}</span></div>
    </div>
    <div class="run-state ${stateClass}" id="runState">${run.running ? '<span class="response-loading-spinner" aria-hidden="true"></span>' : ''}<span>${escapeHtml(stateText)}</span></div>`;
}

// Shows the last run of the open folder. Skips the work when it is already on screen.
function renderRunResult(force = false) {
  if (!responsePanel || !activeFolder) {
    return;
  }
  const folderPath = activeFolder.relativePath;
  if (!force && renderedRunFolder === folderPath) {
    return;
  }
  renderedRunFolder = folderPath;
  openResponseFullscreenButton?.classList.add('hidden');
  copyResponseButton?.classList.add('hidden');

  const run = runResultsByFolder[folderPath];
  if (!run) {
    responsePanel.innerHTML = '<div class="run-empty">This folder was not run yet. Press Run Folder to send its requests and see how each of them went.</div>';
    return;
  }

  responsePanel.innerHTML = `
    <div class="run-result">
      <div id="runHeader">${runHeaderMarkup(run)}</div>
      <div class="run-entries" id="runEntries">${run.entries.map(entry => runEntryMarkup(entry, run)).join('')}</div>
    </div>`;
}

function isRunOnScreen(folderPath) {
  return !!activeFolder && activeFolder.relativePath === folderPath && renderedRunFolder === folderPath;
}

function updateRunHeader(folderPath) {
  const header = document.getElementById('runHeader');
  const run = runResultsByFolder[folderPath];
  if (header && run && isRunOnScreen(folderPath)) {
    header.innerHTML = runHeaderMarkup(run);
  }
}

function handleRunMessage(command, payload) {
  const folderPath = payload.folderPath;
  if (!folderPath) {
    return;
  }
  let run = runResultsByFolder[folderPath];
  if (!run) {
    run = runResultsByFolder[folderPath] = { entries: [], summary: null, running: true, total: null, iterations: 1, current: null };
  }

  if (command === 'runStarted') {
    run.total = Number(payload.total) || 0;
    run.iterations = Number(payload.iterations) || 1;
    setSendingState(true);
    updateRunHeader(folderPath);
    return;
  }

  if (command === 'runRequestStarted') {
    run.current = { index: Number(payload.index) || 0, requestPath: payload.requestPath };
    updateRunHeader(folderPath);
    return;
  }

  if (command === 'runProgress') {
    const entry = payload.entry;
    if (!entry) {
      return;
    }
    run.entries.push(entry);
    run.current = null;
    if (payload.response && entry.requestPath) {
      // Opening the request afterwards shows the response it got in this run.
      responseCacheByRequest[entry.requestPath] = payload.response;
      if (!activeFolder && entry.requestPath === activeRequestPath) {
        renderResponsePayload(payload.response);
      }
    }
    if (isRunOnScreen(folderPath)) {
      const list = document.getElementById('runEntries');
      if (list) {
        list.insertAdjacentHTML('beforeend', runEntryMarkup(entry, run));
        list.lastElementChild?.scrollIntoView({ block: 'nearest' });
      }
      updateRunHeader(folderPath);
    }
    return;
  }

  if (command === 'runFinished') {
    run.running = false;
    run.current = null;
    run.summary = payload.summary || null;
    setSendingState(false);
    updateRunHeader(folderPath);
  }
}

// A run that never started (e.g. its scripts could not be saved) leaves no half-open result behind.
function abandonUnstartedRuns() {
  Object.keys(runResultsByFolder).forEach(folderPath => {
    const run = runResultsByFolder[folderPath];
    if (run.running) {
      if (run.entries.length) {
        run.running = false;
        run.current = null;
      } else {
        delete runResultsByFolder[folderPath];
      }
    }
  });
  if (activeFolder) {
    renderRunResult(true);
  }
}

function clearRunResult() {
  if (!activeFolder) {
    return;
  }
  const run = runResultsByFolder[activeFolder.relativePath];
  if (run?.running) {
    renderNotification('The run is still going. Cancel it first.');
    return;
  }
  delete runResultsByFolder[activeFolder.relativePath];
  openRunEntries.clear();
  renderRunResult(true);
}

// Rows of the run result: remember which are open, and open a request from its row.
responsePanel?.addEventListener('toggle', event => {
  const row = event.target instanceof Element ? event.target.closest('.run-entry') : null;
  if (!row) {
    return;
  }
  const index = Number(row.dataset.index);
  if (row.open) {
    openRunEntries.add(index);
  } else {
    openRunEntries.delete(index);
  }
}, true);

responsePanel?.addEventListener('click', event => {
  const button = event.target instanceof Element ? event.target.closest('.run-entry-open') : null;
  if (!button) {
    return;
  }
  const requestPath = button.dataset.requestPath;
  if (!requestPath) {
    return;
  }
  flushFolderEdits();
  selectNode('request', requestPath);
  vscode.postMessage({ command: 'openRequest', payload: requestPath });
});

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function applyState(payload) {
  const previousActiveRequestPath = activeRequestPath;
  activeRequestPath = payload.activeRequestPath || null;
  const incomingFolder = payload.activeFolder || null;
  activeFolderPath = incomingFolder ? incomingFolder.relativePath : null;

  const nextLookup = payload.variableLookup || {};
  const lookupChanged = JSON.stringify(nextLookup) !== JSON.stringify(variableLookup)
    || (payload.activeEnvironmentId || null) !== activeEnvironmentId;
  variableLookup = nextLookup;
  variableSources = payload.variableSources || {};
  if (Array.isArray(payload.dynamicVariables) && payload.dynamicVariables.length !== dynamicVariableNames.size) {
    dynamicVariableNames = new Set(payload.dynamicVariables);
  }

  renderEnvironmentOptions(payload.environments, payload.activeEnvironmentId);
  renderTargetFolder(payload.targetFolderPath);
  renderTree(payload.requestTree || []);

  if (incomingFolder) {
    applyFolderState(incomingFolder, lookupChanged);
    return;
  }
  if (activeFolder) {
    leaveFolderPage();
  }
  runFolderWhenOpened = null;

  const incomingRequest = payload.activeRequest || null;
  const sameRequest = !!incomingRequest && !!activeRequest && previousActiveRequestPath === activeRequestPath;

  if (sameRequest && editorMatchesRequest(incomingRequest)) {
    // The editor already shows this content (typically right after a save).
    // Leave it alone so the cursor, scroll position and folds survive.
    activeRequest = incomingRequest;
    lastSavedEditorState = readEditorState();
    updateUnsavedState();
    clearErrors();
    if (lookupChanged) refreshVariableHighlights();
  } else if (sameRequest && isEditorDirty()) {
    // The file changed in the background while there are unsaved edits: keep
    // the edits, they win when the request is saved.
    activeRequest = incomingRequest;
    lastSavedEditorState = editorStateFromRequest(incomingRequest);
    updateUnsavedState();
    if (lookupChanged) refreshVariableHighlights();
  } else {
    renderRequest(incomingRequest);
  }

  renderResponseForActiveRequest(lookupChanged);
}

function handleMessage(event) {
  const message = event.data;
  if (!message) {
    return;
  }

  switch (message.command) {
    case 'state':
      applyState(message.payload || {});
      break;
    case 'notification':
      renderNotification(message.payload);
      break;
    case 'validationErrors':
      renderErrors(message.payload || []);
      break;
    case 'sendStarted':
      // The request may have been renamed by the save that precedes a send.
      if (isSendingRequest) {
        pendingSendPath = message.payload?.requestPath || pendingSendPath;
        renderResponseForActiveRequest();
      }
      break;
    case 'sendAborted':
      setSendingState(false);
      abandonUnstartedRuns();
      if (!activeFolder) {
        renderResponseForActiveRequest(true);
      }
      break;
    case 'runStarted':
    case 'runRequestStarted':
    case 'runProgress':
    case 'runFinished':
      handleRunMessage(message.command, message.payload || {});
      break;
    case 'response': {
      const payload = message.payload || {};
      const requestPath = payload.requestPath || pendingSendPath || activeRequestPath;
      setSendingState(false);
      if (requestPath) {
        responseCacheByRequest[requestPath] = payload;
      }
      // Only show it when its request is still the one on screen.
      if (!activeFolder && (!requestPath || requestPath === activeRequestPath)) {
        renderResponsePayload(payload);
      }
      break;
    }
  }
}

function parseHeadersInput(text) {
  if (!String(text ?? '').trim()) {
    return {};
  }
  try {
    return parseHeadersWithPlaceholders(text);
  } catch {
    return text;
  }
}

window.addEventListener('message', handleMessage);

function closeTreeContextMenu() {
  if (!treeContextMenu) {
    return;
  }
  treeContextMenu.classList.add('hidden');
  treeContextMenu.innerHTML = '';
}

function showTreeContextMenu(x, y, items) {
  if (!treeContextMenu || !items.length) {
    return;
  }

  treeContextMenu.innerHTML = '';
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `tree-context-item${item.danger ? ' danger' : ''}`;
    button.textContent = item.label;
    button.addEventListener('click', () => {
      closeTreeContextMenu();
      item.action();
    });
    treeContextMenu.appendChild(button);
  }

  treeContextMenu.classList.remove('hidden');
  const rect = treeContextMenu.getBoundingClientRect();
  const left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 4));
  const top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 4));
  treeContextMenu.style.left = `${left}px`;
  treeContextMenu.style.top = `${top}px`;
}

function getRequestParentFolder(requestPath) {
  const parts = String(requestPath || '').split('/').slice(0, -1);
  return parts.length ? parts.join('/') : '.request';
}

function openTreeContextMenu(event, nodeType, nodePath) {
  event.preventDefault();
  event.stopPropagation();

  const scopeType = nodeType || 'root';
  const scopePath = nodePath || '.request';
  const folderTarget = scopeType === 'request' ? getRequestParentFolder(scopePath) : scopePath;

  const items = [];
  items.push({
    label: 'New Request',
    action: () => {
      flushUnsavedEdits();
      vscode.postMessage({ command: 'createRequestInFolder', payload: folderTarget });
    }
  });
  items.push({
    label: 'New Folder',
    action: () => {
      vscode.postMessage({ command: 'createFolderInFolder', payload: folderTarget });
    }
  });

  if (scopeType === 'folder' || scopeType === 'root') {
    const isRoot = scopeType === 'root' || scopePath === '.request';
    const pagePath = isRoot ? '.request' : scopePath;
    items.push({
      label: isRoot ? 'Page of All Requests' : 'Folder Page',
      action: () => openFolderPage(pagePath)
    });
    items.push({
      label: isRoot ? 'Run All Requests' : 'Run Folder',
      action: () => {
        runFolderWhenOpened = pagePath;
        openFolderPage(pagePath);
      }
    });
  }

  if (scopeType === 'folder' && scopePath !== '.request') {
    items.push({
      label: 'Duplicate Folder',
      action: () => {
        // The open request may be inside the folder: save it first so the copy has the latest text.
        flushUnsavedEdits();
        vscode.postMessage({ command: 'duplicateFolderAtPath', payload: scopePath });
      }
    });
    items.push({
      label: 'Rename Folder',
      action: () => {
        flushUnsavedEdits();
        vscode.postMessage({ command: 'renameFolderAtPath', payload: scopePath });
      }
    });
    items.push({
      label: 'Delete Folder',
      danger: true,
      action: () => {
        vscode.postMessage({ command: 'deleteFolder', payload: scopePath });
      }
    });
  }

  if (scopeType === 'request') {
    items.push({
      label: 'Duplicate Request',
      action: () => {
        flushUnsavedEdits();
        vscode.postMessage({ command: 'duplicateRequestAtPath', payload: scopePath });
      }
    });
    items.push({
      label: 'Rename Request',
      action: () => {
        // Renaming the open request is done through its Name field so unsaved
        // edits and the rename can never get out of sync.
        if (scopePath === activeRequestPath && isEditorDirty()) {
          flushUnsavedEdits();
        }
        vscode.postMessage({ command: 'renameRequestAtPath', payload: scopePath });
      }
    });
    items.push({
      label: 'Open JSON File',
      action: () => {
        vscode.postMessage({ command: 'openRequestFile', payload: scopePath });
      }
    });
    items.push({
      label: 'Delete Request',
      danger: true,
      action: () => {
        vscode.postMessage({ command: 'deleteRequestAtPath', payload: scopePath });
      }
    });
  }

  showTreeContextMenu(event.clientX, event.clientY, items);
}

requestSearch?.addEventListener('input', () => {
  treeSearchQuery = requestSearch.value;
  renderTree(currentTreeNodes);
});

requestTree?.addEventListener('scroll', hideTreeLabelTooltip);

requestTree?.addEventListener('click', event => {
  closeTreeContextMenu();
  if (event.target !== requestTree) {
    return;
  }

  selectNode('root', '.request');
  vscode.postMessage({ command: 'selectFolder', payload: '.request' });
  renderTree(currentTreeNodes);
});

requestTree?.addEventListener('contextmenu', event => {
  const target = event.target instanceof Element ? event.target : null;
  const item = target ? target.closest('.tree-item') : null;
  if (!item) {
    openTreeContextMenu(event, 'root', '.request');
    return;
  }

  openTreeContextMenu(event, item.dataset.nodeType, item.dataset.nodePath);
});

requestTree?.addEventListener('dragover', event => {
  const dragPayload = getDraggedItem(event);
  if (!dragPayload) {
    return;
  }
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move';
  }
  updateDropIndicator(event);
});

requestTree?.addEventListener('dragleave', event => {
  const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
  if (!related || !requestTree?.contains(related)) {
    clearDropTargetHighlight();
  }
});

requestTree?.addEventListener('drop', event => {
  const dragPayload = getDraggedItem(event);
  if (!dragPayload) {
    return;
  }

  event.preventDefault();
  updateDropIndicator(event);

  const drop = currentDrop;

  if (drop && drop.mode === 'reorder') {
    handleTreeReorderDrop(dragPayload);
    draggedItem = null;
    clearDropTargetHighlight();
    return;
  }

  const targetFolderPath = (drop && drop.mode === 'folder' && drop.folderPath) || '.request';

  if (dragPayload.type === 'request') {
    const sourceFolder = getRequestParentFolder(dragPayload.path);
    if (sourceFolder === targetFolderPath) {
      draggedItem = null;
      clearDropTargetHighlight();
      return;
    }

    flushUnsavedEdits();
    vscode.postMessage({ command: 'moveRequestToFolder', payload: { requestPath: dragPayload.path, targetFolderPath } });
    draggedItem = null;
    clearDropTargetHighlight();
    return;
  }

  const sourceFolderPath = dragPayload.path;
  if (targetFolderPath === sourceFolderPath || targetFolderPath.startsWith(`${sourceFolderPath}/`)) {
    draggedItem = null;
    clearDropTargetHighlight();
    return;
  }

  const sourceParent = sourceFolderPath.split('/').slice(0, -1).join('/') || '.request';
  if (sourceParent === targetFolderPath) {
    draggedItem = null;
    clearDropTargetHighlight();
    return;
  }

  flushUnsavedEdits();
  vscode.postMessage({ command: 'moveFolderToFolder', payload: { folderPath: sourceFolderPath, targetFolderPath } });
  draggedItem = null;
  clearDropTargetHighlight();
});

document.addEventListener('click', closeTreeContextMenu);
window.addEventListener('blur', closeTreeContextMenu);

// A notification can be dismissed early by clicking it.
notificationPanel?.addEventListener('click', clearNotification);

clearResponseButton?.addEventListener('click', () => {
  if (activeFolder) {
    clearRunResult();
    return;
  }
  clearCachedResponse(activeRequestPath);
  renderResponseForActiveRequest(true);
});

openResponseFullscreenButton?.addEventListener('click', openResponseWorkbench);
openScriptOutputFullscreenButton?.addEventListener('click', openScriptOutputWorkbench);
attachTokenHoverForElement(responsePanel);
attachTokenHoverForElement(scriptOutputPanel);

textWorkbenchClose?.addEventListener('click', closeTextWorkbench);

textWorkbench?.addEventListener('click', event => {
  if (event.target === textWorkbench) {
    closeTextWorkbench();
  }
});

environmentSelector?.addEventListener('change', () => {
  if (environmentSelector.value) {
    vscode.postMessage({ command: 'setEnvironment', payload: environmentSelector.value });
  }
});

editEnvironmentButton?.addEventListener('click', () => {
  vscode.postMessage({ command: 'openEnvironmentFile' });
});

// "More": the variables that are not tied to one environment, and cookies.
document.getElementById('variablesMenuButton')?.addEventListener('click', event => {
  event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  showTreeContextMenu(rect.left, rect.bottom + 4, [
    { label: 'Collection variables (all requests)', action: () => vscode.postMessage({ command: 'openCollectionVariablesFile' }) },
    { label: 'Global variables (all environments)', action: () => vscode.postMessage({ command: 'openGlobalsFile' }) },
    { label: 'Clear cookies', danger: true, action: () => vscode.postMessage({ command: 'clearCookies' }) }
  ]);
});

newEnvironmentButton?.addEventListener('click', () => {
  vscode.postMessage({ command: 'createEnvironment' });
});

newRequestButton?.addEventListener('click', () => {
  flushUnsavedEdits();
  vscode.postMessage({ command: 'createRequestInFolder', payload: targetFolderPath });
});

newFolderButton?.addEventListener('click', () => {
  vscode.postMessage({ command: 'createFolderInFolder', payload: targetFolderPath });
});

copyResponseButton?.addEventListener('click', copyActiveResponseBody);

textWorkbenchBeautify?.addEventListener('click', beautifyWorkbench);

// Escape first belongs to the editor when it has something to dismiss (an open
// suggestion list, or extra cursors). This is noted before the editor reacts,
// because afterwards there is no trace of it left.
let escapeUsedByEditor = false;
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape') {
    return;
  }
  const focusedEditor = document.activeElement?.closest?.('.CodeMirror')?.CodeMirror;
  escapeUsedByEditor = !!document.querySelector('.CodeMirror-hints')
    || (!!focusedEditor && focusedEditor.listSelections().length > 1);
}, true);

window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && escapeUsedByEditor) {
    escapeUsedByEditor = false;
    return;
  }

  if (event.key === 'Escape' && textWorkbench && !textWorkbench.classList.contains('hidden')) {
    event.preventDefault();
    closeTextWorkbench();
    return;
  }

  if (event.key === 'Escape') {
    closeTreeContextMenu();
    hideEnvTooltip();
    hideTreeLabelTooltip();
  }

  const workbenchOpen = !!textWorkbench && !textWorkbench.classList.contains('hidden');

  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (workbenchOpen) {
      applyTextWorkbenchChanges();
    }
    saveRequest();
    return;
  }

  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === 'Enter') {
    event.preventDefault();
    if (workbenchOpen) {
      applyTextWorkbenchChanges();
    }
    if (!isSendingRequest) {
      sendRequestFromEditor();
    }
  }
});

window.FerEditors?.configure({
  isVariableDefined,
  describeVariable,
  listVariables: () => Object.keys(variableLookup).sort().map(name => ({ name, value: String(variableLookup[name]) })),
  listDynamicVariables: () => Array.from(dynamicVariableNames),
  showTooltip: showEnvTooltip,
  hideTooltip: hideEnvTooltip
});

clearResponse();
clearScriptOutput();

vscode.postMessage({ command: 'ready' });
