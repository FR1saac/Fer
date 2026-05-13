import { useEffect, useRef, useState } from 'react';
import RequestEditor from './components/RequestEditor.jsx';
import ResponseViewer from './components/ResponseViewer.jsx';
import Sidebar from './components/Sidebar.jsx';
import { useVSCode, useVSCodeMessage } from './hooks/useVSCode.js';

function App() {
  const vscode = useVSCode();
  const [sidebarWidth, setSidebarWidth] = useState(300);
  const resizing = useRef(false);
  const [currentRequest, setCurrentRequest] = useState({
    id: '',
    method: 'GET',
    url: '',
    headers: {},
    body: ''
  });
  const [savedRequests, setSavedRequests] = useState([]);
  const [environments, setEnvironments] = useState([]);
  const [response, setResponse] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (vscode) {
      vscode.postMessage({ type: 'loadSavedRequests' });
    }
  }, [vscode]);

  useEffect(() => {
    const handleMouseMove = (event) => {
      if (!resizing.current) return;
      const minWidth = 220;
      const maxWidth = 520;
      const newWidth = Math.min(Math.max(event.clientX, minWidth), maxWidth);
      setSidebarWidth(newWidth);
    };

    const handleMouseUp = () => {
      resizing.current = false;
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  useVSCodeMessage((message) => {
    switch (message.type) {
      case 'loadRequest':
        setCurrentRequest(message.request);
        break;
      case 'savedRequests':
        setSavedRequests(message.requests || []);
        break;
      case 'savedEnvironments':
        setEnvironments(message.environments || []);
        break;
      case 'response':
        setResponse(message.response);
        setError('');
        break;
      case 'error':
        setError(message.error);
        setResponse(null);
        break;
      default:
        break;
    }
  });

  const handleSendRequest = () => {
    if (vscode) {
      vscode.postMessage({
        type: 'sendRequest',
        request: currentRequest
      });
    }
  };

  const handleSelectRequest = (request) => {
    setCurrentRequest(request);
  };

  return (
    <div className="app" style={{ gridTemplateColumns: `${sidebarWidth}px 8px 1fr` }}>
      <Sidebar
        requests={savedRequests}
        environments={environments}
        onSelectRequest={handleSelectRequest}
      />
      <div
        className="sidebar-resizer"
        onMouseDown={() => {
          resizing.current = true;
        }}
      />
      <div className="main-content">
        <div className="shalev-tribute">Shalev was here</div>
        <RequestEditor
          request={currentRequest}
          onRequestChange={setCurrentRequest}
          onSend={handleSendRequest}
        />
        <ResponseViewer response={response} error={error} />
      </div>
    </div>
  );
}

export default App;
