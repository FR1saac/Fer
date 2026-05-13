import { useState, useEffect } from 'react';

function HeaderEditor({ headers, onHeadersChange }) {
  const [currentHeaders, setCurrentHeaders] = useState(headers || {});

  useEffect(() => {
    setCurrentHeaders(headers || {});
  }, [headers]);

  return (
    <div className="header-editor">
      <label>Headers:</label>
      {Object.keys(currentHeaders).length > 0 ? (
        <div className="headers-list">
          {Object.entries(currentHeaders).map(([key, value]) => (
            <div key={key} className="header-item">
              <span className="header-key">{key}:</span>
              <span className="header-value">{value}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="headers-empty">No headers</div>
      )}
    </div>
  );
}

export default HeaderEditor;
