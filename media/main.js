const vscode = acquireVsCodeApi();

const environmentSelector = document.getElementById('environmentSelector');
const requestTree = document.getElementById('requestTree');
const treeContextMenu = document.getElementById('treeContextMenu');
const editorPanel = document.getElementById('editorPanel');
const responsePanel = document.getElementById('responsePanel');
const scriptOutputPanel = document.getElementById('scriptOutputPanel');
const notificationPanel = document.getElementById('notificationPanel');
const envVarTooltip = document.getElementById('envVarTooltip');
const clearResponseButton = document.getElementById('clearResponseButton');
const openResponseFullscreenButton = document.getElementById('openResponseFullscreen');
const openScriptOutputFullscreenButton = document.getElementById('openScriptOutputFullscreen');
const textWorkbench = document.getElementById('textWorkbench');
const textWorkbenchTitle = document.getElementById('textWorkbenchTitle');
const textWorkbenchEditor = document.getElementById('textWorkbenchEditor');
const textWorkbenchClose = document.getElementById('textWorkbenchClose');
const extensionState = vscode.getState() || {};

let activeRequest = null;
let activeRequestPath = null;
let targetFolderPath = '.request';
let selectedNodeType = extensionState.selectedNodeType || 'root';
let selectedNodePath = extensionState.selectedNodePath || '.request';
const collapsedFolders = new Set(extensionState.collapsedFolders || []);
let currentTreeNodes = [];
let lastSavedEditorState = null;
const responseCacheByRequest = {};
let activeWorkbenchSession = null;
let isSendingRequest = false;
let variableLookup = {};
let draggedItem = null;
let currentDropFolderPath = null;
const REQUEST_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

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
  currentDropFolderPath = null;
}

function updateDropTargetFromPointer(target) {
  if (!requestTree) {
    return;
  }

  clearDropTargetHighlight();
  const element = target instanceof Element ? target : null;
  if (!element) {
    return;
  }

  const folderItem = element.closest('.tree-item.folder');
  if (!folderItem) {
    return;
  }

  folderItem.classList.add('drag-target');
  currentDropFolderPath = folderItem.dataset.nodePath || null;
}

function persistUiState() {
  vscode.setState({
    selectedNodeType,
    selectedNodePath,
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
  environmentSelector.innerHTML = '';
  environments.forEach(env => {
    const option = document.createElement('option');
    option.value = env.id;
    option.textContent = env.id;
    if (env.id === activeId) option.selected = true;
    environmentSelector.appendChild(option);
  });
}

function renderTree(nodes) {
  if (!requestTree) return;
  currentTreeNodes = nodes;
  requestTree.innerHTML = '';

  const renderNode = (node, indent = 0) => {
    const row = document.createElement('div');
    row.className = `tree-row ${node.type}`;
    row.style.paddingLeft = `${indent * 14}px`;

    const item = document.createElement('button');
    item.className = `tree-item ${node.type}`;
    item.type = 'button';
    item.dataset.nodeType = node.type;
    item.dataset.nodePath = node.relativePath;
    if (node.relativePath === activeRequestPath) {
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
      toggleButton.textContent = collapsedFolders.has(node.relativePath) ? '▸' : '▾';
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
    body.appendChild(nameLabel);

    item.appendChild(body);

    if (node.status) {
      item.classList.add(`tree-status-${node.status}`);
    }

    item.addEventListener('click', () => {
      if (node.type === 'request') {
        selectNode('request', node.relativePath);
        const updatedRequest = buildRequestFromEditor();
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

      saveRequest(true);
      selectNode('folder', node.relativePath);
      vscode.postMessage({ command: 'selectFolder', payload: node.relativePath });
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
      });
    }

    row.appendChild(item);
    requestTree.appendChild(row);

    if (node.children && !collapsedFolders.has(node.relativePath)) {
      node.children.forEach(child => renderNode(child, indent + 1));
    }
  };

  nodes.forEach(node => renderNode(node));
}

function renderTargetFolder(path) {
  targetFolderPath = path || '.request';
}

function buildRequestFromEditor() {
  if (!activeRequest) {
    return null;
  }

  const requestName = document.getElementById('requestName')?.value || activeRequest.name;
  const method = document.getElementById('requestMethod')?.value || activeRequest.request.method;
  const url = document.getElementById('requestUrl')?.value || activeRequest.request.url;
  const headersText = document.getElementById('requestHeaders')?.value || '{}';
  const body = document.getElementById('requestBody')?.value || '';
  const pre = document.getElementById('requestPre')?.value || '';
  const after = document.getElementById('requestAfter')?.value || '';
  const ignoreSsl = document.getElementById('requestIgnoreSsl')?.checked === true;

  if (!requestName?.trim()) {
    return null;
  }

  return {
    ...activeRequest,
    name: requestName,
    request: {
      ...activeRequest.request,
      method: method || 'GET',
      url,
      headers: parseHeadersInput(headersText),
      body
    },
    scripts: {
      pre,
      after
    },
    ignoreSsl
  };
}

function setSendingState(isSending) {
  isSendingRequest = isSending;
  const sendButton = document.getElementById('sendRequestPrimary');
  if (!sendButton) {
    return;
  }

  sendButton.disabled = isSending;
  sendButton.classList.toggle('is-loading', isSending);
  sendButton.textContent = isSending ? 'Sending...' : 'Send Request';
}

function renderResponseLoading() {
  if (!responsePanel) return;
  responsePanel.innerHTML = `
    <div class="response-loading">
      <span class="response-loading-spinner" aria-hidden="true"></span>
      <span>Sending request...</span>
    </div>
  `;
}

function renderRequest(request) {
  if (!editorPanel) return;
  activeRequest = request;

  if (!request) {
    editorPanel.textContent = 'Select a request to start editing.';
    lastSavedEditorState = null;
    setSaveButtonDirty(false);
    clearErrors();
    return;
  }

  clearErrors();

  const headers = JSON.stringify(request.request.headers || {}, null, 2);
  const preScript = request.scripts?.pre ?? '';
  const afterScript = request.scripts?.after ?? '';
  const methodOptions = REQUEST_METHODS.map(method => `<option value="${method}" ${request.request.method?.toUpperCase() === method ? 'selected' : ''}>${method}</option>`).join('');

  editorPanel.innerHTML = `
    <section class="editor-section">
      <div class="section-header section-header-with-button">
        <span>Request</span>
        <button id="sendRequestPrimary" class="save-button send-button-inline">Send Request</button>
      </div>
      <div class="request-field"><label>Name</label><input id="requestName" value="${escapeHtml(request.name)}" /></div>
      <div class="request-field"><label>Method</label><select id="requestMethod">${methodOptions}</select></div>
      <div class="request-field"><label>URL</label><input id="requestUrl" value="${escapeHtml(request.request.url)}" /></div>
      <div class="request-field request-code-field">
        <label class="field-label-with-action">
          <span>Headers</span>
          <button type="button" class="field-action" id="beautifyHeaders">Beautify</button>
        </label>
        <textarea id="requestHeaders" class="code-editor code-editor-compact with-expand" spellcheck="false">${escapeHtml(typeof request.request.headers === 'string' ? request.request.headers : headers)}</textarea>
        <button type="button" class="inline-expand-button" id="openHeadersFullscreen" title="Open headers in larger editor">⛶</button>
      </div>
      <div class="request-field request-code-field">
        <label class="field-label-with-action">
          <span>Body</span>
          <button type="button" class="field-action" id="beautifyBody">Beautify</button>
        </label>
        <textarea id="requestBody" class="code-editor with-expand" spellcheck="false">${escapeHtml(request.request.body || '')}</textarea>
        <button type="button" class="inline-expand-button" id="openBodyFullscreen" title="Open body in larger editor">⛶</button>
      </div>
      <label class="inline-toggle"><input id="requestIgnoreSsl" type="checkbox" ${request.ignoreSsl ? 'checked' : ''} /> Ignore SSL for this request</label>
    </section>
    <section class="editor-section">
      <div class="section-header">Pre Script</div>
      <div class="request-code-field">
        <textarea id="requestPre" class="code-editor script-editor with-expand" spellcheck="false">${escapeHtml(preScript)}</textarea>
        <button type="button" class="inline-expand-button" id="openPreFullscreen" title="Open pre script in larger editor">⛶</button>
      </div>
    </section>
    <section class="editor-section">
      <div class="section-header">After Script</div>
      <div class="request-code-field">
        <textarea id="requestAfter" class="code-editor script-editor with-expand" spellcheck="false">${escapeHtml(afterScript)}</textarea>
        <button type="button" class="inline-expand-button" id="openAfterFullscreen" title="Open after script in larger editor">⛶</button>
      </div>
    </section>
  `;

  setSendingState(isSendingRequest);
  document.getElementById('beautifyHeaders')?.addEventListener('click', () => beautifyJsonField('requestHeaders', 'Headers'));
  document.getElementById('beautifyBody')?.addEventListener('click', () => beautifyJsonField('requestBody', 'Body'));
  document.getElementById('openHeadersFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestHeaders', 'Request Headers', false));
  document.getElementById('openBodyFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestBody', 'Request Body', true));
  document.getElementById('openPreFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestPre', 'Pre Script', false));
  document.getElementById('openAfterFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestAfter', 'After Script', false));
  const requestBodyField = document.getElementById('requestBody');
  if (requestBodyField) {
    autoResizeTextarea(requestBodyField);
    requestBodyField.addEventListener('input', () => autoResizeTextarea(requestBodyField));
  }

  const trackSelectors = ['#requestName', '#requestMethod', '#requestUrl', '#requestHeaders', '#requestBody', '#requestPre', '#requestAfter', '#requestIgnoreSsl'];
  trackSelectors.forEach(selector => {
    const control = editorPanel.querySelector(selector);
    if (!control) return;
    const eventName = control.tagName === 'SELECT' || control.type === 'checkbox' ? 'change' : 'input';
    control.addEventListener(eventName, updateUnsavedState);
  });

  applyVariableHighlights();

  lastSavedEditorState = readEditorState();
  updateUnsavedState();

  document.getElementById('sendRequestPrimary')?.addEventListener('click', sendRequestFromEditor);
}

editorPanel?.addEventListener('focusout', event => {
  if (!activeRequest) return;
  const nextTarget = event.relatedTarget;
  if (nextTarget && editorPanel.contains(nextTarget)) {
    return;
  }
  saveRequest(true);
});

function saveRequest(isAuto = false) {
  if (!activeRequest) return false;

  if (!isAuto) {
    clearErrors();
  }

  const updatedRequest = buildRequestFromEditor();
  if (!updatedRequest) {
    if (!isAuto) {
      renderErrors(['Request name is required.']);
    }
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

function sendRequestFromEditor() {
  if (!activeRequest || isSendingRequest) {
    return;
  }

  clearErrors();
  const updatedRequest = buildRequestFromEditor();
  if (!updatedRequest) {
    renderErrors(['Request name is required.']);
    return;
  }

  setSendingState(true);
  clearScriptOutput();
  renderResponseLoading();

  vscode.postMessage({
    command: 'sendRequestWithAutosave',
    payload: {
      currentRequestPath: activeRequest.relativePath,
      currentRequestFile: updatedRequest
    }
  });
}

function readEditorState() {
  if (!activeRequest) {
    return null;
  }

  const headersControl = document.getElementById('requestHeaders');
  const fallbackHeaders = typeof activeRequest.request.headers === 'string'
    ? activeRequest.request.headers
    : JSON.stringify(activeRequest.request.headers || {}, null, 2);

  return {
    name: document.getElementById('requestName')?.value || activeRequest.name || '',
    method: document.getElementById('requestMethod')?.value || activeRequest.request.method || 'GET',
    url: document.getElementById('requestUrl')?.value || activeRequest.request.url || '',
    headers: headersControl ? headersControl.value : fallbackHeaders,
    body: document.getElementById('requestBody')?.value || activeRequest.request.body || '',
    pre: document.getElementById('requestPre')?.value || activeRequest.scripts?.pre || '',
    after: document.getElementById('requestAfter')?.value || activeRequest.scripts?.after || '',
    ignoreSsl: document.getElementById('requestIgnoreSsl')?.checked === true
  };
}

function setSaveButtonDirty(isDirty) {
  const sendButton = document.getElementById('sendRequestPrimary');
  if (!sendButton) return;
  sendButton.classList.toggle('save-button-dirty', isDirty);
}

function updateUnsavedState() {
  const currentEditorState = readEditorState();
  if (!currentEditorState || !lastSavedEditorState) {
    setSaveButtonDirty(false);
    return;
  }

  const isDirty = JSON.stringify(currentEditorState) !== JSON.stringify(lastSavedEditorState);
  setSaveButtonDirty(isDirty);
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

function renderNotification(message) {
  if (!notificationPanel) return;
  notificationPanel.textContent = message;
  notificationPanel.style.display = 'block';
  clearTimeout(window.__ferNotificationTimer);
  window.__ferNotificationTimer = setTimeout(() => {
    clearNotification();
  }, 2200);
}

function clearNotification() {
  if (!notificationPanel) return;
  notificationPanel.textContent = '';
  notificationPanel.style.display = 'none';
}

function clearResponse() {
  if (!responsePanel) return;
  responsePanel.textContent = 'No response yet.';
  openResponseFullscreenButton?.classList.add('hidden');
}

function highlightEnvVariables(text) {
  return escapeHtml(String(text || '')).replace(/\{\{([^}]+)\}\}/g, (_match, rawName) => {
    const name = String(rawName || '').trim();
    const value = Object.prototype.hasOwnProperty.call(variableLookup, name) ? String(variableLookup[name]) : '';
    const valueAttr = value ? ` data-env-value="${escapeHtml(value)}"` : '';
    return `<span class="env-var-token" data-env-name="${escapeHtml(name)}"${valueAttr}>{{${escapeHtml(name)}}}</span>`;
  });
}

function setMirrorMarkup(mirror, text) {
  const highlighted = highlightEnvVariables(text);
  mirror.innerHTML = highlighted || '&nbsp;';
}

function attachVariableHighlight(field, singleLine = false) {
  if (!field || field.dataset.varHighlightReady === '1') {
    return;
  }

  const wrapper = document.createElement('div');
  wrapper.className = `var-highlight-wrapper${singleLine ? ' var-highlight-single-line' : ''}`;

  const mirror = document.createElement('div');
  mirror.className = 'var-highlight-mirror';

  const parent = field.parentElement;
  if (!parent) {
    return;
  }

  parent.insertBefore(wrapper, field);
  wrapper.appendChild(mirror);
  wrapper.appendChild(field);
  attachTokenHoverForMirror(wrapper, mirror);

  field.classList.add('var-highlight-source');

  const sync = () => {
    setMirrorMarkup(mirror, field.value || '');
    mirror.scrollTop = field.scrollTop || 0;
    mirror.scrollLeft = field.scrollLeft || 0;
  };

  field.addEventListener('input', sync);
  field.addEventListener('scroll', sync);
  sync();

  field.dataset.varHighlightReady = '1';
}

function applyVariableHighlights() {
  attachVariableHighlight(document.getElementById('requestUrl'), true);
  attachVariableHighlight(document.getElementById('requestHeaders'));
  attachVariableHighlight(document.getElementById('requestBody'));
  attachVariableHighlight(document.getElementById('requestPre'));
  attachVariableHighlight(document.getElementById('requestAfter'));
}

function showEnvTooltip(value, x, y) {
  if (!envVarTooltip || !value) {
    return;
  }

  envVarTooltip.textContent = value;
  envVarTooltip.classList.remove('hidden');
  envVarTooltip.style.left = `${x + 12}px`;
  envVarTooltip.style.top = `${y + 12}px`;
  envVarTooltip.setAttribute('aria-hidden', 'false');
}

function hideEnvTooltip() {
  if (!envVarTooltip) {
    return;
  }
  envVarTooltip.classList.add('hidden');
  envVarTooltip.setAttribute('aria-hidden', 'true');
}

function getHoverTokenValue(event, root) {
  if (!root) {
    return null;
  }

  const tokens = root.querySelectorAll('.env-var-token[data-env-value]');
  for (const token of tokens) {
    const rect = token.getBoundingClientRect();
    if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) {
      return token.getAttribute('data-env-value');
    }
  }

  return null;
}

function attachTokenHoverForMirror(wrapper, mirror) {
  if (!wrapper || wrapper.dataset.tokenHoverBound === '1') {
    return;
  }

  wrapper.addEventListener('mousemove', event => {
    const value = getHoverTokenValue(event, mirror);
    if (value) {
      showEnvTooltip(value, event.clientX, event.clientY);
      return;
    }
    hideEnvTooltip();
  });

  wrapper.addEventListener('mouseleave', hideEnvTooltip);
  wrapper.dataset.tokenHoverBound = '1';
}

function attachTokenHoverForElement(element) {
  if (!element || element.dataset.tokenHoverBound === '1') {
    return;
  }

  element.addEventListener('mousemove', event => {
    const token = event.target && event.target.closest ? event.target.closest('.env-var-token[data-env-value]') : null;
    if (token) {
      showEnvTooltip(token.getAttribute('data-env-value') || '', event.clientX, event.clientY);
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

function openTextWorkbench({ title, value, onApply }) {
  if (!textWorkbench || !textWorkbenchEditor || !textWorkbenchTitle) {
    return;
  }

  const editable = typeof onApply === 'function';
  activeWorkbenchSession = { onApply, editable };
  textWorkbenchTitle.textContent = title;
  textWorkbenchEditor.value = value || '';
  textWorkbenchEditor.readOnly = !editable;
  textWorkbenchEditor.classList.toggle('workbench-readonly', !editable);
  textWorkbench.classList.remove('hidden');
  textWorkbench.setAttribute('aria-hidden', 'false');
  textWorkbenchEditor.focus();
}

function applyTextWorkbenchChanges() {
  if (!activeWorkbenchSession || !textWorkbenchEditor) {
    return;
  }

  if (!activeWorkbenchSession.editable) {
    return;
  }

  activeWorkbenchSession.onApply(textWorkbenchEditor.value);
}

function closeTextWorkbench() {
  if (!textWorkbench) {
    return;
  }

  applyTextWorkbenchChanges();
  textWorkbench.classList.add('hidden');
  textWorkbench.setAttribute('aria-hidden', 'true');
  activeWorkbenchSession = null;
}

function openRequestFieldWorkbench(fieldId, title, autoResize) {
  const field = document.getElementById(fieldId);
  if (!field) {
    return;
  }

  openTextWorkbench({
    title,
    value: field.value || '',
    onApply: nextValue => {
      const liveField = document.getElementById(fieldId);
      if (!liveField) {
        return;
      }

      liveField.value = nextValue;
      liveField.dispatchEvent(new Event('input', { bubbles: true }));
      if (autoResize) {
        autoResizeTextarea(liveField);
      }
      updateUnsavedState();
      saveRequest(true);
    }
  });
}

function openResponseWorkbench() {
  const payload = getActiveResponsePayload();
  if (!payload) {
    renderNotification('No response to open yet.');
    return;
  }

  openTextWorkbench({
    title: 'Response Body',
    value: formatResponseBody(String(payload.body ?? ''))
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
    value: logs.join('\n')
  });
}

function renderResponsePayload(payload) {
  if (!responsePanel) return;
  const formattedBody = formatResponseBody(payload.body);
  const statusCode = Number(payload.status || 0);
  const statusClass = statusCode >= 200 && statusCode < 300
    ? 'response-status-success'
    : statusCode >= 400
      ? 'response-status-error'
      : 'response-status-neutral';

  renderScriptOutput(payload.scriptOutput);
  openResponseFullscreenButton?.classList.remove('hidden');
  responsePanel.innerHTML = `
    <div class="response-metrics">
      <div class="response-metric ${statusClass}">
        <span class="response-metric-label">Status</span>
        <span class="response-metric-value">${payload.status}</span>
      </div>
      <div class="response-metric">
        <span class="response-metric-label">Time</span>
        <span class="response-metric-value">${payload.timeMs} ms</span>
      </div>
      <div class="response-metric">
        <span class="response-metric-label">Size</span>
        <span class="response-metric-value">${payload.size} bytes</span>
      </div>
    </div>
    <div class="response-body-wrap">
      <div class="response-body-title">Body</div>
      <pre class="response-body-pre">${highlightEnvVariables(formattedBody)}</pre>
    </div>
  `;
}

function renderResponseForActiveRequest() {
  if (!activeRequestPath) {
    clearResponse();
    clearScriptOutput();
    return;
  }

  const cachedResponse = responseCacheByRequest[activeRequestPath];
  if (!cachedResponse) {
    clearResponse();
    clearScriptOutput();
    return;
  }

  renderResponsePayload(cachedResponse);
}

function renderScriptOutput(scriptOutput) {
  if (!scriptOutputPanel) return;
  const logs = scriptOutput && Array.isArray(scriptOutput.logs) ? scriptOutput.logs : [];
  if (!logs.length) {
    scriptOutputPanel.textContent = 'No script output yet.';
    openScriptOutputFullscreenButton?.classList.add('hidden');
    return;
  }

  openScriptOutputFullscreenButton?.classList.remove('hidden');
  scriptOutputPanel.innerHTML = `<pre class="script-output-logs">${highlightEnvVariables(logs.join('\n'))}</pre>`;
}

function clearScriptOutput() {
  if (!scriptOutputPanel) return;
  scriptOutputPanel.textContent = 'No script output yet.';
  openScriptOutputFullscreenButton?.classList.add('hidden');
}

function beautifyJsonField(fieldId, label) {
  const field = document.getElementById(fieldId);
  if (!field) return;

  const raw = field.value || '';
  if (!raw.trim()) {
    return;
  }

  try {
    const parsed = JSON.parse(raw);
    field.value = JSON.stringify(parsed, null, 2);
    if (fieldId === 'requestBody') {
      autoResizeTextarea(field);
    }
    updateUnsavedState();
    clearErrors();
  } catch {
    renderErrors([`${label} must be valid JSON to beautify.`]);
  }
}

function autoResizeTextarea(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.max(textarea.scrollHeight, 240)}px`;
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

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function handleMessage(event) {
  const message = event.data;
  switch (message.command) {
    case 'state':
      const nextActiveRequestPath = message.payload.activeRequestPath;
      activeRequestPath = nextActiveRequestPath;
      variableLookup = message.payload.variableLookup || {};
      clearErrors();
      clearNotification();
      renderEnvironmentOptions(message.payload.environments, message.payload.activeEnvironmentId);
      renderTargetFolder(message.payload.targetFolderPath);
      renderTree(message.payload.requestTree);
      renderRequest(message.payload.activeRequest);
      renderResponseForActiveRequest();
      break;
    case 'notification':
      renderNotification(message.payload);
      break;
    case 'validationErrors':
      renderErrors(message.payload || []);
      break;
    case 'response':
      clearErrors();
      setSendingState(false);
      if (activeRequestPath) {
        responseCacheByRequest[activeRequestPath] = message.payload;
      }
      renderResponsePayload(message.payload);
      break;
  }
}

function parseHeadersInput(text) {
  try {
    return parseHeadersWithPlaceholders(text);
  } catch {
    return text;
  }
}

function formatResponseBody(body) {
  if (typeof body !== 'string') {
    return JSON.stringify(body, null, 2);
  }
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

function insertCodeIndentation(textarea, event) {
  if (event.key !== 'Tab') return false;

  event.preventDefault();

  const tabText = '  ';
  const start = textarea.selectionStart ?? 0;
  const end = textarea.selectionEnd ?? 0;

  if (start !== end) {
    const selectedText = textarea.value.slice(start, end);
    const adjustedText = selectedText.replace(/^/gm, tabText);
    textarea.setRangeText(adjustedText, start, end, 'end');
    return true;
  }

  textarea.setRangeText(tabText, start, end, 'end');
  textarea.selectionStart = textarea.selectionEnd = start + tabText.length;
  return true;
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

  treeContextMenu.style.left = `${x}px`;
  treeContextMenu.style.top = `${y}px`;
  treeContextMenu.classList.remove('hidden');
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
      saveRequest(true);
      vscode.postMessage({ command: 'createRequestInFolder', payload: folderTarget });
    }
  });
  items.push({
    label: 'New Folder',
    action: () => {
      saveRequest(true);
      vscode.postMessage({ command: 'createFolderInFolder', payload: folderTarget });
    }
  });

  if (scopeType === 'folder' && scopePath !== '.request') {
    items.push({
      label: 'Rename Folder',
      action: () => {
        saveRequest(true);
        vscode.postMessage({ command: 'renameFolderAtPath', payload: scopePath });
      }
    });
    items.push({
      label: 'Delete Folder',
      danger: true,
      action: () => {
        saveRequest(true);
        vscode.postMessage({ command: 'deleteFolder', payload: scopePath });
      }
    });
  }

  if (scopeType === 'request') {
    items.push({
      label: 'Duplicate Request',
      action: () => {
        saveRequest(true);
        vscode.postMessage({ command: 'duplicateRequestAtPath', payload: scopePath });
      }
    });
    items.push({
      label: 'Rename Request',
      action: () => {
        saveRequest(true);
        vscode.postMessage({ command: 'renameRequestAtPath', payload: scopePath });
      }
    });
    items.push({
      label: 'Delete Request',
      danger: true,
      action: () => {
        saveRequest(true);
        vscode.postMessage({ command: 'deleteRequestAtPath', payload: scopePath });
      }
    });
  }

  showTreeContextMenu(event.clientX, event.clientY, items);
}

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
  updateDropTargetFromPointer(event.target);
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
  updateDropTargetFromPointer(event.target);
  const targetFolderPath = currentDropFolderPath || '.request';

  if (dragPayload.type === 'request') {
    const sourceFolder = getRequestParentFolder(dragPayload.path);
    if (sourceFolder === targetFolderPath) {
      draggedItem = null;
      clearDropTargetHighlight();
      return;
    }

    saveRequest(true);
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

  saveRequest(true);
  vscode.postMessage({ command: 'moveFolderToFolder', payload: { folderPath: sourceFolderPath, targetFolderPath } });
  draggedItem = null;
  clearDropTargetHighlight();
});

document.addEventListener('click', closeTreeContextMenu);
window.addEventListener('blur', closeTreeContextMenu);

clearResponseButton?.addEventListener('click', () => {
  clearCachedResponse(activeRequestPath);
  renderResponseForActiveRequest();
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
  saveRequest(true);
  vscode.postMessage({ command: 'setEnvironment', payload: environmentSelector.value });
});

editorPanel?.addEventListener('keydown', event => {
  const target = event.target;
  if (!target || !target.classList?.contains('code-editor')) {
    return;
  }

  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    if (event.shiftKey) {
      document.execCommand('redo');
    } else {
      document.execCommand('undo');
    }
    return;
  }

  insertCodeIndentation(target, event);
});

textWorkbenchEditor?.addEventListener('keydown', event => {
  if (event.key === 'Tab') {
    insertCodeIndentation(textWorkbenchEditor, event);
  }
});

window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && textWorkbench && !textWorkbench.classList.contains('hidden')) {
    event.preventDefault();
    closeTextWorkbench();
    return;
  }

  if (event.key === 'Escape') {
    closeTreeContextMenu();
    hideEnvTooltip();
  }

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (textWorkbench && !textWorkbench.classList.contains('hidden')) {
      applyTextWorkbenchChanges();
      return;
    }
    saveRequest();
  }
});

clearResponse();
clearScriptOutput();

vscode.postMessage({ command: 'ready' });
