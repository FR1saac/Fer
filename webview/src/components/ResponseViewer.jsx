function ResponseViewer({ response, error }) {
  return (
    <div className="response-viewer">
      <h2>Response</h2>
      {error && <div className="error">Error: {error}</div>}
      {response ? (
        <pre>{typeof response === 'string' ? response : JSON.stringify(response, null, 2)}</pre>
      ) : (
        !error && <pre>Response content will appear here</pre>
      )}
    </div>
  );
}

export default ResponseViewer;
