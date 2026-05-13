import { useState, useEffect } from 'react';
import HeaderEditor from './HeaderEditor.jsx';

function RequestEditor({ request, onRequestChange, onSend }) {
  const [localHeaders, setLocalHeaders] = useState(request.headers || {});

  useEffect(() => {
    setLocalHeaders(request.headers || {});
  }, [request.headers]);

  const handleMethodChange = (e) => {
    // Read-only - no changes allowed
  };

  const handleUrlChange = (e) => {
    // Read-only - no changes allowed
  };

  const handleBodyChange = (e) => {
    // Read-only - no changes allowed
  };

  const handleHeadersChange = (headers) => {
    // Read-only - no changes allowed
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    onSend();
  };

  return (
    <div className="request-editor">
      <h2>Request Editor</h2>
      <form onSubmit={handleSubmit}>
        <label>
          Method:
          <input type="text" value={request.method} disabled className="method-field" />
        </label>
        <label>
          URL:
          <input type="text" value={request.url} onChange={handleUrlChange} disabled />
        </label>
        <HeaderEditor headers={localHeaders} onHeadersChange={handleHeadersChange} />
        <label>
          Body:
          <textarea value={request.body || ''} onChange={handleBodyChange} disabled />
        </label>
        <div className="button-row">
          <button type="submit">Send Request</button>
        </div>
      </form>
    </div>
  );
}

export default RequestEditor;
