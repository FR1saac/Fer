import { useEffect, useState } from 'react';

let vscodeApi = null;

function getVscodeApi() {
  if (typeof window !== 'undefined' && window.acquireVsCodeApi) {
    if (!vscodeApi) {
      vscodeApi = window.acquireVsCodeApi();
    }
    return vscodeApi;
  }

  return null;
}

export function useVSCode() {
  const [vscode, setVscode] = useState(getVscodeApi);

  useEffect(() => {
    if (!vscode) {
      setVscode(getVscodeApi());
    }
  }, [vscode]);

  return vscode;
}

export function useVSCodeMessage(onMessage) {
  const vscode = useVSCode();

  useEffect(() => {
    if (!vscode) {
      return undefined;
    }

    const messageHandler = (event) => {
      onMessage(event.data);
    };

    window.addEventListener('message', messageHandler);
    return () => window.removeEventListener('message', messageHandler);
  }, [vscode, onMessage]);
}
