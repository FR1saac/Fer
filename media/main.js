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
// Where each visible variable comes from: Environment, or Runtime when there is no environment file.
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

// ------------------------------------------------------------------- icons --
// Small line icons, drawn on a 16x16 grid.
const ICON_PATHS = {
  chevron: '<path d="M6 3.5 10.5 8 6 12.5"/>',
  folder: '<path d="M1.75 4.5c0-.55.45-1 1-1h3.1l1.4 1.5h5.95c.55 0 1 .45 1 1v6.25c0 .55-.45 1-1 1H2.75c-.55 0-1-.45-1-1z"/>',
  newFolder: '<path d="M1.75 4.5c0-.55.45-1 1-1h3.1l1.4 1.5h5.95c.55 0 1 .45 1 1v6.25c0 .55-.45 1-1 1H2.75c-.55 0-1-.45-1-1z"/><path d="M8 7.25v3.5M6.25 9h3.5"/>',
  newRequest: '<path d="M4 2.25h5l3 3v8.5H4z"/><path d="M9 2.25v3h3M8 7.75v3.5M6.25 9.5h3.5"/>',
  file: '<path d="M4 2.25h5l3 3v8.5H4z"/><path d="M9 2.25v3h3"/>',
  plus: '<path d="M8 3.25v9.5M3.25 8h9.5"/>',
  search: '<circle cx="7" cy="7" r="4.25"/><path d="m10.25 10.25 3 3"/>',
  more: '<circle cx="3.5" cy="8" r="1.15" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.15" fill="currentColor" stroke="none"/>',
  send: '<path d="M2.5 8h10.5M9 4l4 4-4 4"/>',
  play: '<path d="M4.75 3.25v9.5l8-4.75z"/>',
  save: '<path d="M3 2.75h7.75L13 5v8.25H3z"/><path d="M5.5 2.75v3.25h4.5V2.75M5.5 13.25V9.5h5v3.75"/>',
  copy: '<rect x="5.25" y="5.25" width="8" height="8" rx="1.25"/><path d="M10.75 5.25v-1.5c0-.55-.45-1-1-1h-6c-.55 0-1 .45-1 1v6c0 .55.45 1 1 1h1.5"/>',
  expand: '<path d="M9.5 2.75h3.75V6.5M6.5 13.25H2.75V9.5M13.25 2.75 9 7M2.75 13.25 7 9"/>',
  trash: '<path d="M2.75 4.25h10.5M6.25 4.25v-1.5h3.5v1.5M4.25 4.25l.6 8.1c.04.5.46.9.97.9h4.36c.5 0 .93-.4.97-.9l.6-8.1M6.75 7v3.5M9.25 7v3.5"/>',
  clear: '<circle cx="8" cy="8" r="5.5"/><path d="m4.25 11.75 7.5-7.5"/>',
  edit: '<path d="m2.75 13.25.6-2.9 7.3-7.3a1.1 1.1 0 0 1 1.55 0l.75.75a1.1 1.1 0 0 1 0 1.55l-7.3 7.3z"/><path d="m9.5 4.25 2.25 2.25"/>',
  clock: '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.25l2 1.25"/>',
  weight: '<path d="M2.75 5.25 8 2.5l5.25 2.75v5.5L8 13.5l-5.25-2.75z"/><path d="M2.75 5.25 8 8l5.25-2.75M8 8v5.5"/>',
  dockRight: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M9.75 3v10"/>',
  dockBottom: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M2 9.25h12"/>',
  code: '<path d="m5.5 5-3 3 3 3M10.5 5l3 3-3 3"/>',
  page: '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M2.5 6h11M6.25 6v7.5"/>',
  check: '<path d="m3.5 8.5 3 3 6-7"/>',
  alert: '<path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3M8 11.3v.1"/>',
  globe: '<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.8 1.6 2.6 3.4 2.6 5.5S9.8 11.9 8 13.5C6.2 11.9 5.4 10.1 5.4 8S6.2 4.1 8 2.5z"/>',
  variable: '<path d="M5.25 2.75c-1.4 0-1.75.9-1.75 2v1.5c0 .9-.5 1.75-1.25 1.75.75 0 1.25.85 1.25 1.75v1.5c0 1.1.35 2 1.75 2M10.75 2.75c1.4 0 1.75.9 1.75 2v1.5c0 .9.5 1.75 1.25 1.75-.75 0-1.25.85-1.25 1.75v1.5c0 1.1-.35 2-1.75 2"/>',
  cookie: '<path d="M13.4 8.6A5.5 5.5 0 1 1 7.4 2.6a2.5 2.5 0 0 0 3 3 2.5 2.5 0 0 0 3 3z"/><path d="M6 8v.1M8.5 10.5v.1M5.75 11v.1"/>',
  branch: '<circle cx="4.5" cy="3.75" r="1.5"/><circle cx="4.5" cy="12.25" r="1.5"/><circle cx="11.5" cy="5.75" r="1.5"/><path d="M4.5 5.25v5.5M11.5 7.25c0 2.25-2.25 2.75-7 3"/>',
  pull: '<path d="M8 2.75v8M4.75 7.75 8 11l3.25-3.25M3.25 13.25h9.5"/>',
  push: '<path d="M8 13.25v-8M4.75 8.25 8 5l3.25 3.25M3.25 2.75h9.5"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.65"/><path d="M13.25 2.5v2.75H10.5"/>',
  spinner: '<path d="M8 2.5a5.5 5.5 0 1 0 5.5 5.5"/>'
};

function icon(name, size = 16) {
  const body = ICON_PATHS[name];
  if (!body) {
    return '';
  }
  return `<svg class="icon icon-${name}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

// Drawings for the "nothing here yet" states.
const EMPTY_ART = {
  request: '<svg class="empty-art" width="88" height="72" viewBox="0 0 88 72" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="10" y="12" width="68" height="48" rx="7"/><path d="M10 25h68"/><circle cx="18" cy="18.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="24" cy="18.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="30" cy="18.5" r="1.4" fill="currentColor" stroke="none"/><rect x="18" y="32" width="14" height="7" rx="3.5"/><path d="M37 35.5h32M18 46h40M18 52h26"/></svg>',
  response: '<svg class="empty-art" width="88" height="72" viewBox="0 0 88 72" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 40 72 14 58 58 42 44z"/><path d="M42 44 72 14M42 44v13l7-7"/><path d="M8 54h14M12 60h8" opacity=".55"/></svg>'
};

// Icons for the parts of the page that come from the HTML shell.
document.querySelectorAll('[data-icon]').forEach(element => {
  element.insertAdjacentHTML('afterbegin', icon(element.dataset.icon));
});

// ------------------------------------------------------------- the logo --
// A click on the F of the logo shows one of the pictures of media/memes. Nothing
// about the logo gives this away: no pointer, no tooltip, no hover effect.
const memeOverlay = document.getElementById('memeOverlay');
const memePicture = document.getElementById('memePicture');
const memeList = (document.getElementById('brandMark')?.dataset.memes || '').split('|').filter(Boolean);
let lastMeme = -1;

function isMemeOpen() {
  return !!memeOverlay && !memeOverlay.classList.contains('hidden');
}

function closeMeme() {
  memeOverlay?.classList.add('hidden');
}

function showRandomMeme() {
  if (!memeOverlay || !memePicture || !memeList.length) return;
  // Never the same picture twice in a row.
  let next = Math.floor(Math.random() * memeList.length);
  if (memeList.length > 1 && next === lastMeme) {
    next = (next + 1) % memeList.length;
  }
  lastMeme = next;
  memePicture.src = memeList[next];
  memeOverlay.classList.remove('hidden');
}

document.getElementById('brandMark')?.addEventListener('click', event => {
  event.stopPropagation();
  showRandomMeme();
});
memeOverlay?.addEventListener('click', closeMeme);

// -------------------------------------------------------------------- tabs --
// A row of .tab buttons switches between the [data-panel] children of the
// element named by data-panels.

function refreshEditorsIn(element) {
  if (!element) {
    return;
  }
  element.querySelectorAll('.CodeMirror').forEach(wrapper => wrapper.CodeMirror?.refresh());
}

function activateTab(tabs, name) {
  const panels = tabs ? document.getElementById(tabs.dataset.panels) : null;
  if (!tabs || !panels) {
    return false;
  }
  const buttons = Array.from(tabs.querySelectorAll('.tab'));
  if (!buttons.some(button => button.dataset.tab === name)) {
    return false;
  }
  buttons.forEach(button => {
    const active = button.dataset.tab === name;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  Array.from(panels.children).forEach(panel => {
    if (panel.dataset.panel) {
      panel.classList.toggle('hidden', panel.dataset.panel !== name);
    }
  });
  tabs.dataset.active = name;
  // An editor that was created while hidden has to measure itself once it is shown.
  refreshEditorsIn(panels.querySelector(`[data-panel="${name}"]`));
  return true;
}

function initTabs(tabs, initial, onChange) {
  if (!tabs) {
    return;
  }
  tabs.setAttribute('role', 'tablist');
  tabs.querySelectorAll('.tab').forEach(button => button.setAttribute('role', 'tab'));
  tabs.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('.tab') : null;
    if (!button || !tabs.contains(button)) {
      return;
    }
    if (activateTab(tabs, button.dataset.tab) && onChange) {
      onChange(button.dataset.tab);
    }
  });
  tabs.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') {
      return;
    }
    const buttons = Array.from(tabs.querySelectorAll('.tab'));
    const current = buttons.indexOf(document.activeElement);
    if (current === -1) {
      return;
    }
    event.preventDefault();
    const next = buttons[(current + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length];
    next.focus();
    next.click();
  });
  if (!activateTab(tabs, initial)) {
    activateTab(tabs, tabs.querySelector('.tab')?.dataset.tab);
  }
}

// Shows the tab that holds a field (an editor, a button...), when it is on a hidden one.
function revealField(id) {
  const panel = document.getElementById(id)?.closest('.tab-panel');
  if (!panel || !panel.classList.contains('hidden') || !panel.parentElement?.id) {
    return;
  }
  activateTab(document.querySelector(`.tabs[data-panels="${panel.parentElement.id}"]`), panel.dataset.panel);
}

// The tab each kind of page was left on.
const chosenTabs = {
  request: typeof extensionState.requestTab === 'string' ? extensionState.requestTab : null,
  folder: typeof extensionState.folderTab === 'string' ? extensionState.folderTab : 'pre',
  response: typeof extensionState.responseTab === 'string' ? extensionState.responseTab : 'body'
};

window.FerPanel = {
  revealField,
  showTab: (tabsId, name) => activateTab(document.getElementById(tabsId), name)
};

// ------------------------------------------------------------------ layout --
// The list on the left and the response can be resized by dragging the line
// between the panes; the response sits to the right of the request or below it.

const layoutPrefs = {
  sidebarWidth: Number(extensionState.sidebarWidth) || null,
  responseWidth: Number(extensionState.responseWidth) || null,
  responseHeight: Number(extensionState.responseHeight) || null,
  dock: extensionState.responseDock === 'right' || extensionState.responseDock === 'bottom' ? extensionState.responseDock : null
};

const layoutElement = document.getElementById('layout');
const workareaElement = document.getElementById('workarea');
const responseDockButton = document.getElementById('responseDockButton');

// Where the response is right now. A narrow panel has no room for it at the side.
function effectiveDock() {
  const preferred = layoutPrefs.dock || (window.innerWidth >= 1180 ? 'right' : 'bottom');
  return preferred === 'right' && window.innerWidth < 900 ? 'bottom' : preferred;
}

function refreshVisibleEditors() {
  requestAnimationFrame(() => {
    document.querySelectorAll('.tab-panel:not(.hidden) .CodeMirror, .request-bar .CodeMirror').forEach(wrapper => wrapper.CodeMirror?.refresh());
  });
}

function applyLayout() {
  if (!layoutElement || !workareaElement) {
    return;
  }
  const setSize = (element, name, value) => {
    if (value) {
      element.style.setProperty(name, `${Math.round(value)}px`);
    } else {
      element.style.removeProperty(name);
    }
  };
  setSize(layoutElement, '--sidebar-w', layoutPrefs.sidebarWidth);
  setSize(workareaElement, '--response-w', layoutPrefs.responseWidth);
  setSize(workareaElement, '--response-h', layoutPrefs.responseHeight);

  const dock = effectiveDock();
  workareaElement.dataset.dock = dock;
  document.getElementById('responseSplitter')?.setAttribute('aria-orientation', dock === 'right' ? 'vertical' : 'horizontal');
  if (responseDockButton) {
    const goesTo = dock === 'right' ? 'bottom' : 'right';
    responseDockButton.innerHTML = icon(goesTo === 'bottom' ? 'dockBottom' : 'dockRight');
    responseDockButton.title = goesTo === 'bottom' ? 'Move the response below the request' : 'Move the response next to the request';
    responseDockButton.disabled = goesTo === 'right' && window.innerWidth < 900;
  }
  refreshVisibleEditors();
}

function clampSize(value, min, max) {
  return Math.max(min, Math.min(Math.max(min, max), value));
}

function makeSplitter(element, onDrag, onReset) {
  if (!element) {
    return;
  }
  let dragging = false;
  element.addEventListener('pointerdown', event => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    dragging = true;
    element.setPointerCapture?.(event.pointerId);
    element.classList.add('dragging');
    document.body.classList.add('is-resizing');
  });
  element.addEventListener('pointermove', event => {
    if (dragging) {
      onDrag(event);
      applyLayout();
    }
  });
  const stop = event => {
    if (!dragging) {
      return;
    }
    dragging = false;
    element.releasePointerCapture?.(event.pointerId);
    element.classList.remove('dragging');
    document.body.classList.remove('is-resizing');
    persistUiState();
  };
  element.addEventListener('pointerup', stop);
  element.addEventListener('pointercancel', stop);
  element.addEventListener('dblclick', () => {
    onReset();
    applyLayout();
    persistUiState();
  });
}

makeSplitter(document.getElementById('sidebarSplitter'), event => {
  const box = layoutElement.getBoundingClientRect();
  // the list may take what the request and the response can spare
  layoutPrefs.sidebarWidth = clampSize(event.clientX - box.left, 180, Math.min(520, box.width - 320));
}, () => {
  layoutPrefs.sidebarWidth = null;
});

makeSplitter(document.getElementById('responseSplitter'), event => {
  const box = workareaElement.getBoundingClientRect();
  if (workareaElement.dataset.dock === 'right') {
    layoutPrefs.responseWidth = clampSize(box.right - event.clientX, 280, box.width - 340);
  } else {
    layoutPrefs.responseHeight = clampSize(box.bottom - event.clientY, 110, box.height - 170);
  }
}, () => {
  if (workareaElement.dataset.dock === 'right') {
    layoutPrefs.responseWidth = null;
  } else {
    layoutPrefs.responseHeight = null;
  }
});

responseDockButton?.addEventListener('click', () => {
  layoutPrefs.dock = effectiveDock() === 'right' ? 'bottom' : 'right';
  applyLayout();
  persistUiState();
});

window.addEventListener('resize', applyLayout);

// The height the open tab has for its editor, so the editor can fill it.
let paneObserver = null;

function watchPaneSize() {
  const panels = editorPanel?.querySelector('.tab-panels');
  paneObserver?.disconnect();
  if (!panels) {
    return;
  }
  const measure = () => {
    editorPanel.style.setProperty('--pane-h', `${panels.clientHeight}px`);
  };
  measure();
  if (typeof ResizeObserver === 'undefined') {
    return;
  }
  let frame = 0;
  paneObserver = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      measure();
      refreshEditorsIn(panels.querySelector('.tab-panel:not(.hidden)'));
    });
  });
  paneObserver.observe(panels);
}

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
    collapsedFolders: Array.from(collapsedFolders),
    requestTab: chosenTabs.request,
    folderTab: chosenTabs.folder,
    responseTab: chosenTabs.response,
    sidebarWidth: layoutPrefs.sidebarWidth,
    responseWidth: layoutPrefs.responseWidth,
    responseHeight: layoutPrefs.responseHeight,
    responseDock: layoutPrefs.dock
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
    createButton.className = 'button button-primary button-small';
    createButton.innerHTML = `${icon('plus')}<span class="button-label">New Request</span>`;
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
    row.style.setProperty('--tree-indent', `${indent * 14}px`);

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
      toggleButton.className = `tree-toggle${folderCollapsed ? ' collapsed' : ''}`;
      toggleButton.innerHTML = icon('chevron', 14);
      toggleButton.setAttribute('aria-label', folderCollapsed ? 'Open the folder' : 'Close the folder');
      toggleButton.addEventListener('click', event => {
        event.stopPropagation();
        toggleFolder(node.relativePath);
        renderTree(nodes);
      });
      row.appendChild(toggleButton);

      const folderIcon = document.createElement('span');
      folderIcon.className = 'tree-folder-icon';
      folderIcon.innerHTML = icon('folder');
      item.appendChild(folderIcon);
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

    // The same menu as a right-click, for people who do not think of right-clicking.
    const moreButton = document.createElement('button');
    moreButton.type = 'button';
    moreButton.className = 'tree-more';
    moreButton.innerHTML = icon('more');
    moreButton.title = node.type === 'folder' ? 'Folder actions' : 'Request actions';
    moreButton.setAttribute('aria-label', moreButton.title);
    moreButton.addEventListener('click', event => {
      const box = moreButton.getBoundingClientRect();
      openTreeContextMenu(event, node.type, node.relativePath, { x: box.left, y: box.bottom + 4 });
    });
    row.appendChild(moreButton);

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

function setButtonLabel(button, text) {
  const label = button.querySelector('.button-label');
  if (label) {
    label.textContent = text;
  } else {
    button.textContent = text;
  }
}

function setSendingState(isSending) {
  isSendingRequest = isSending;
  if (!isSending) {
    pendingSendPath = null;
  }
  document.body.classList.toggle('is-sending', isSending);

  // While a request is in flight the button turns into "Cancel".
  const sendButton = document.getElementById('sendRequestPrimary');
  if (sendButton) {
    sendButton.classList.toggle('is-loading', isSending);
    setButtonLabel(sendButton, isSending ? 'Cancel' : 'Send');
    sendButton.title = isSending ? 'Cancel the request that is in flight' : 'Send the request (Ctrl+Enter)';
  }

  const runButton = document.getElementById('runFolderPrimary');
  if (runButton) {
    runButton.classList.toggle('is-loading', isSending);
    setButtonLabel(runButton, isSending ? 'Cancel' : 'Run Folder');
    runButton.title = isSending ? 'Stop what is being sent' : 'Send every request in this folder (Ctrl+Enter)';
  }
}


// The code editors of the open request, by the id of their <textarea>.
const EDITOR_FIELDS = {
  requestUrl: { kind: 'url', placeholder: 'https://api.example.com/users  or  {{baseUrl}}/users' },
  requestHeaders: { kind: 'headers', lineNumbers: true, placeholder: '{\n  "Content-Type": "application/json"\n}' },
  requestBody: { kind: 'body', lineNumbers: true },
  requestPre: { kind: 'script', lineNumbers: true },
  requestAfter: { kind: 'script', lineNumbers: true }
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

// Pieces shared by the request page and the folder page.
function editorTextarea(id, value, extraClass = '') {
  // A browser drops one newline right after <textarea>, so each textarea starts
  // with one that can be dropped.
  return `<textarea id="${id}" class="code-editor ${extraClass}" spellcheck="false">\n${escapeHtml(value)}</textarea>`;
}

// A drop-down of ready-made script pieces; picking one inserts it at the cursor.
function snippetSelectMarkup(id, phase) {
  const snippets = window.FerEditors?.snippets?.[phase] || [];
  if (!snippets.length) {
    return '';
  }
  const options = snippets.map((snippet, index) => `<option value="${index}">${escapeHtml(snippet.label)}</option>`).join('');
  return `<select id="${id}" class="snippet-select" title="Insert a ready-made piece of script at the cursor" aria-label="Insert a snippet"><option value="">Snippets...</option>${options}</select>`;
}

function expandButtonMarkup(id, label) {
  return `<button type="button" class="inline-expand-button" id="${id}" title="Open ${label} in a larger editor" aria-label="Open ${label} in a larger editor">${icon('expand', 14)}</button>`;
}

function wireSnippetSelect(selectId, fieldId, phase) {
  const select = document.getElementById(selectId);
  select?.addEventListener('change', () => {
    const snippet = window.FerEditors?.snippets?.[phase]?.[Number(select.value)];
    select.value = '';
    if (snippet && fieldEditors[fieldId]) {
      window.FerEditors.insertSnippet(fieldEditors[fieldId], snippet.code);
    }
  });
}

function renderEmptyEditor() {
  editorPanel.innerHTML = `
    <div class="empty-state">
      ${EMPTY_ART.request}
      <div class="empty-title">Nothing is open</div>
      <div class="empty-text">Select a request to start editing.</div>
      <button type="button" class="button button-primary" id="emptyNewRequest">${icon('plus')}<span class="button-label">New Request</span></button>
    </div>`;
  document.getElementById('emptyNewRequest')?.addEventListener('click', () => {
    vscode.postMessage({ command: 'createRequestInFolder', payload: targetFolderPath });
  });
}

// The folders a request sits in, as "auth / admin".
function requestCrumbs(relativePath) {
  return String(relativePath || '').split('/').slice(1, -1).join(' / ');
}

function updateMethodColour() {
  const select = document.getElementById('requestMethod');
  if (select) {
    select.className = `method-select method-${String(select.value || 'get').toLowerCase()}`;
  }
}

// Small marks on the tabs: how many headers there are, and which parts have text.
function updateTabBadges() {
  const setDot = (id, on) => {
    const dot = document.getElementById(id);
    if (dot && dot.classList.contains('hidden') === on) {
      dot.classList.toggle('hidden', !on);
    }
  };
  if (activeFolder) {
    setDot('tabDotFolderPre', !!fieldValue('folderPre').trim());
    setDot('tabDotFolderAfter', !!fieldValue('folderAfter').trim());
    return;
  }
  if (!activeRequest) {
    return;
  }
  const headersCount = document.getElementById('tabCountHeaders');
  if (headersCount) {
    const parsed = parseHeadersInput(fieldValue('requestHeaders'));
    const count = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed).length : 0;
    if (headersCount.textContent !== String(count)) {
      headersCount.textContent = String(count);
    }
    if (headersCount.classList.contains('hidden') !== (count === 0)) {
      headersCount.classList.toggle('hidden', count === 0);
    }
  }
  setDot('tabDotBody', !!fieldValue('requestBody').trim());
  setDot('tabDotPre', !!fieldValue('requestPre').trim());
  setDot('tabDotAfter', !!fieldValue('requestAfter').trim());
}

function renderRequest(request) {
  if (!editorPanel) return;
  activeRequest = request;
  destroyFieldEditors();
  hideEnvTooltip();

  if (!request) {
    renderEmptyEditor();
    lastSavedEditorState = null;
    setSaveButtonDirty(false);
    clearErrors();
    return;
  }

  clearErrors();

  const saved = editorStateFromRequest(request);
  const methodOptions = REQUEST_METHODS.map(method => `<option value="${method}" ${saved.method === method ? 'selected' : ''}>${method}</option>`).join('');
  const crumbs = requestCrumbs(request.relativePath);

  editorPanel.innerHTML = `
    <div class="page request-page">
      <div class="page-head">
        <div class="page-title-row">
          ${crumbs ? `<span class="crumbs" title="${escapeHtml(crumbs)}">${escapeHtml(crumbs)} /</span>` : ''}
          <input id="requestName" class="title-input" spellcheck="false" autocomplete="off" aria-label="Request name" title="The name of the request. Press Enter to save it." value="${escapeHtml(saved.name)}" />
        </div>
        <div class="request-bar">
          <select id="requestMethod" class="method-select" aria-label="Method">${methodOptions}</select>
          <div class="code-field code-field-single-line url-field">${editorTextarea('requestUrl', saved.url, 'code-editor-single-line')}</div>
          <button id="sendRequestPrimary" type="button" class="button button-primary send-button" title="Send the request (Ctrl+Enter)">${icon('send')}<span class="button-label">Send</span></button>
          <button id="saveRequestPrimary" type="button" class="button save-button" title="Save the request (Ctrl+S)">${icon('save')}<span class="button-label">Save</span></button>
        </div>
        <div class="tabs" id="requestTabs" data-panels="requestPanels">
          <button type="button" class="tab" data-tab="headers">Headers<span class="tab-count hidden" id="tabCountHeaders"></span></button>
          <button type="button" class="tab" data-tab="body">Body<span class="tab-dot hidden" id="tabDotBody"></span></button>
          <button type="button" class="tab" data-tab="pre">Pre Script<span class="tab-dot hidden" id="tabDotPre"></span></button>
          <button type="button" class="tab" data-tab="after">After Script<span class="tab-dot hidden" id="tabDotAfter"></span></button>
          <button type="button" class="tab" data-tab="settings">Settings</button>
        </div>
      </div>
      <div class="tab-panels" id="requestPanels">
        <div class="tab-panel request-field" data-panel="headers">
          <div class="panel-toolbar">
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
            ${editorTextarea('requestHeaders', saved.headers, 'code-editor-compact with-expand')}
            ${expandButtonMarkup('openHeadersFullscreen', 'headers')}
          </div>
          <div class="field-status hidden" id="requestHeadersStatus" role="status"></div>
        </div>
        <div class="tab-panel request-code-field" data-panel="body">
          <div class="panel-toolbar">
            <span class="field-actions">
              <button type="button" class="field-action" id="beautifyBody" title="Format JSON or GraphQL (Shift+Alt+F)">Beautify</button>
            </span>
          </div>
          <div class="code-field">
            ${editorTextarea('requestBody', saved.body, 'with-expand')}
            ${expandButtonMarkup('openBodyFullscreen', 'body')}
          </div>
          <div class="field-status hidden" id="requestBodyStatus" role="status"></div>
        </div>
        <div class="tab-panel request-code-field" data-panel="pre">
          <div class="panel-toolbar">
            <span class="field-actions">${snippetSelectMarkup('preSnippets', 'pre')}</span>
          </div>
          <div class="code-field">
            ${editorTextarea('requestPre', saved.pre, 'script-editor with-expand')}
            ${expandButtonMarkup('openPreFullscreen', 'pre script')}
          </div>
        </div>
        <div class="tab-panel request-code-field" data-panel="after">
          <div class="panel-toolbar">
            <span class="field-actions">${snippetSelectMarkup('afterSnippets', 'after')}</span>
          </div>
          <div class="code-field">
            ${editorTextarea('requestAfter', saved.after, 'script-editor with-expand')}
            ${expandButtonMarkup('openAfterFullscreen', 'after script')}
          </div>
        </div>
        <div class="tab-panel settings-panel" data-panel="settings">
          <label class="setting-row" for="requestIgnoreSsl">
            <input id="requestIgnoreSsl" class="switch" type="checkbox" ${saved.ignoreSsl ? 'checked' : ''} />
            <span class="setting-text">
              <span class="setting-title">Ignore SSL for this request</span>
              <span class="setting-note">Skips the certificate check, for servers with a self-signed certificate.</span>
            </span>
          </label>
          <div class="setting-row">
            <span class="setting-text">
              <span class="setting-title">Request file</span>
              <span class="setting-note setting-path">${escapeHtml(request.relativePath || '')}</span>
            </span>
            <button type="button" class="button button-small" id="openRequestJson" title="Open the JSON file of this request in the editor">${icon('code')}<span class="button-label">Open JSON File</span></button>
          </div>
        </div>
      </div>
    </div>
  `;

  setSendingState(isSendingRequest);
  updateMethodColour();

  // Plain controls
  ['#requestName', '#requestMethod', '#requestIgnoreSsl'].forEach(selector => {
    const control = editorPanel.querySelector(selector);
    if (!control) return;
    const eventName = control.tagName === 'SELECT' || control.type === 'checkbox' ? 'change' : 'input';
    control.addEventListener(eventName, updateUnsavedState);
  });
  document.getElementById('requestMethod')?.addEventListener('change', updateMethodColour);
  document.getElementById('requestName')?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      saveRequest();
    }
  });
  document.getElementById('openRequestJson')?.addEventListener('click', () => {
    if (activeRequest?.relativePath) {
      vscode.postMessage({ command: 'openRequestFile', payload: activeRequest.relativePath });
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

  wireSnippetSelect('preSnippets', 'requestPre', 'pre');
  wireSnippetSelect('afterSnippets', 'requestAfter', 'after');

  document.getElementById('beautifyHeaders')?.addEventListener('click', () => beautifyJsonField('requestHeaders'));
  document.getElementById('beautifyBody')?.addEventListener('click', () => beautifyJsonField('requestBody'));
  document.getElementById('openHeadersFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestHeaders', 'Request Headers'));
  document.getElementById('openBodyFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestBody', 'Request Body'));
  document.getElementById('openPreFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestPre', 'Pre Script'));
  document.getElementById('openAfterFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('requestAfter', 'After Script'));
  document.getElementById('sendRequestPrimary')?.addEventListener('click', sendRequestFromEditor);
  document.getElementById('saveRequestPrimary')?.addEventListener('click', () => saveRequest());

  // Start on the tab that was used last. The very first time: the body when the
  // request has one, otherwise the headers.
  const firstTab = chosenTabs.request
    || (saved.body.trim() || ['POST', 'PUT', 'PATCH'].includes(saved.method) ? 'body' : 'headers');
  watchPaneSize();
  initTabs(document.getElementById('requestTabs'), firstTab, name => {
    chosenTabs.request = name;
    persistUiState();
  });

  lastSavedEditorState = readEditorState();
  updateUnsavedState();
  // a page that just opened shows its marks right away
  updateTabBadges();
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

// The marks on the tabs follow the text, but typing must never wait for them:
// they are brought up to date once per frame, not once per keystroke.
let tabBadgesScheduled = false;

function scheduleTabBadges() {
  if (tabBadgesScheduled) {
    return;
  }
  tabBadgesScheduled = true;
  requestAnimationFrame(() => {
    tabBadgesScheduled = false;
    updateTabBadges();
  });
}

function updateUnsavedState() {
  setSaveButtonDirty(isEditorDirty());
  scheduleTabBadges();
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

// The small number next to a tab name ("Headers 7", "Tests 2/3").
function setTabCount(id, text, bad = false) {
  const element = document.getElementById(id);
  if (!element) {
    return;
  }
  element.textContent = text || '';
  element.classList.toggle('hidden', !text);
  element.classList.toggle('tab-count-bad', !!text && bad);
}

// A friendly note for a pane that has nothing to show yet. `text` may contain HTML.
function paneEmptyMarkup(title, text = '', art = '') {
  return `<div class="pane-empty">${art}<div class="pane-empty-title">${escapeHtml(title)}</div>${text ? `<div class="pane-empty-text">${text}</div>` : ''}</div>`;
}

// Everything around the body that belongs to one response: status, headers, buttons.
function resetResponseChrome() {
  const meta = document.getElementById('responseMeta');
  if (meta) {
    meta.innerHTML = '';
  }
  const headersPanel = document.getElementById('responseHeadersPanel');
  if (headersPanel) {
    headersPanel.innerHTML = paneEmptyMarkup('No headers yet.', 'The headers of the response show up here.');
  }
  setTabCount('responseHeadersCount', '');
  openResponseFullscreenButton?.classList.add('hidden');
  copyResponseButton?.classList.add('hidden');
}

function clearResponse() {
  if (!responsePanel) return;
  renderedResponse = null;
  resetResponseChrome();
  responsePanel.innerHTML = paneEmptyMarkup(
    'No response yet.',
    'Press <kbd>Send</kbd> or <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to send the request.',
    EMPTY_ART.response
  );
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
  resetResponseChrome();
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
  setTabCount('responseOutputCount', String(lines.length), lines.some(line => scriptLogLineClass(line) === 'script-line-error'));
}


function clearScriptOutput() {
  if (!scriptOutputPanel) return;
  scriptOutputPanel.innerHTML = paneEmptyMarkup(
    'No script output yet.',
    'What your scripts write with <code>console.log(...)</code> shows up here.'
  );
  openScriptOutputFullscreenButton?.classList.add('hidden');
  setTabCount('responseOutputCount', '');
  renderTestResults([]);
}


// The results of fer.test(...): one row per test, with the reason when it failed.
function renderTestResults(tests) {
  const container = document.getElementById('testResults');
  const list = document.getElementById('testResultsList');
  const summary = document.getElementById('testSummary');
  const empty = document.getElementById('testsEmpty');
  if (!container || !list || !summary) {
    return;
  }

  const results = Array.isArray(tests) ? tests : [];
  container.classList.toggle('hidden', results.length === 0);
  empty?.classList.toggle('hidden', results.length > 0);
  if (!results.length) {
    list.innerHTML = '';
    summary.textContent = '';
    if (empty) {
      empty.innerHTML = paneEmptyMarkup(
        'No tests yet.',
        'Write <code>fer.test(...)</code> in the After Script to check the response.'
      );
    }
    setTabCount('responseTestsCount', '');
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
  setTabCount('responseTestsCount', `${passed}/${passed + failed}`, failed > 0);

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
  const statusClass = failed || statusCode >= 500
    ? 'status-error'
    : statusCode >= 400
      ? 'status-warning'
      : statusCode >= 200
        ? 'status-success'
        : 'status-neutral';
  const statusLabel = failed ? 'Not sent' : `${statusCode}${payload.statusText ? ` ${payload.statusText}` : ''}`;

  // Status, time and size sit in the header of the pane, whatever tab is open.
  const meta = document.getElementById('responseMeta');
  if (meta) {
    meta.innerHTML = `<span class="status-pill ${statusClass}" title="Status"><span class="status-pill-dot"></span><span class="response-metric-value">${escapeHtml(statusLabel)}</span></span>`
      + (failed
        ? ''
        : `<span class="meta-chip" title="How long the request took">${icon('clock', 13)}<span>${escapeHtml(formatDuration(payload.timeMs))}</span></span>`
          + `<span class="meta-chip" title="Size of the body">${icon('weight', 13)}<span>${escapeHtml(formatBytes(payload.size))}</span></span>`);
  }

  const headerEntries = Object.entries(payload.headers || {});
  const headersPanel = document.getElementById('responseHeadersPanel');
  if (headersPanel) {
    headersPanel.innerHTML = headerEntries.length
      ? `<table class="response-headers-table"><tbody>${headerEntries.map(([name, value]) => `<tr><th>${escapeHtml(name)}</th><td>${escapeHtml(value)}</td></tr>`).join('')}</tbody></table>`
      : paneEmptyMarkup('No headers.', failed ? 'There was no response.' : 'The response came without headers.');
  }
  setTabCount('responseHeadersCount', headerEntries.length ? String(headerEntries.length) : '');

  const formatted = formatResponseBody(payload.body ?? '');
  const truncated = formatted.text.length > MAX_RENDERED_BODY_CHARS;
  const visibleBody = truncated ? formatted.text.slice(0, MAX_RENDERED_BODY_CHARS) : formatted.text;
  // Failures are short messages; real bodies get a read-only code viewer.
  const useViewer = !failed && !!visibleBody && editorsAvailable();
  let bodyMarkup;
  if (failed) {
    bodyMarkup = `<div class="response-error">${icon('alert', 18)}<div class="response-error-text"><div class="response-error-title">There is no response</div><pre class="response-body-pre">${highlightEnvVariables(visibleBody)}</pre></div></div>`;
  } else if (!visibleBody) {
    bodyMarkup = `<div class="response-body-empty">${paneEmptyMarkup('The response has no body.')}</div>`;
  } else if (useViewer) {
    bodyMarkup = '<div class="response-body-viewer"><textarea id="responseBodyViewer" readonly></textarea></div>';
  } else {
    bodyMarkup = `<pre class="response-body-pre">${highlightEnvVariables(visibleBody)}</pre>`;
  }
  const truncatedNote = truncated
    ? `<div class="response-body-note">Showing the first ${MAX_RENDERED_BODY_CHARS.toLocaleString()} characters. Use Copy to get the full body.</div>`
    : '';

  renderScriptOutput(payload.scriptOutput);
  renderTestResults(payload.tests);
  openResponseFullscreenButton?.classList.toggle('hidden', failed || !visibleBody);
  copyResponseButton?.classList.toggle('hidden', failed || !visibleBody);
  responsePanel.innerHTML = `<div class="response-body-wrap${useViewer ? ' response-body-wrap-viewer' : ''}">${bodyMarkup}${truncatedNote}</div>`;

  const viewerElement = document.getElementById('responseBodyViewer');
  if (viewerElement) {
    viewerElement.value = visibleBody;
    // Scrolls inside itself, so only the visible lines are rendered.
    window.FerEditors.create(viewerElement, formatted.isJson ? 'json' : 'text', { readOnly: true, viewportMargin: 30 });
  }

  // A request that got no response has nothing on the other tabs worth starting with.
  if (failed && !activeFolder) {
    activateTab(document.getElementById('responseTabs'), 'body');
  }
}


// ------------------------------------------------------------ folder page --
// A folder has a page of its own: its pre and after scripts, which run for
// every request inside the folder, and a Run button that sends all of its
// requests one after another. The result of a run is shown where a request
// shows its response.

const FOLDER_FIELDS = {
  folderPre: { kind: 'script', lineNumbers: true },
  folderAfter: { kind: 'script', lineNumbers: true }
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
  if (location) {
    // A folder at the top level would only repeat its own name here.
    const where = folderDisplayPath(activeFolder);
    location.textContent = where;
    location.classList.toggle('hidden', where === activeFolder.name);
    location.nextElementSibling?.classList.toggle('hidden', where === activeFolder.name);
  }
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

  editorPanel.innerHTML = `
    <div class="page folder-page" id="folderPage">
      <div class="page-head">
        <div class="page-title-row">
          <span class="page-icon">${icon('folder', 20)}</span>
          <span class="folder-name" id="folderName"></span>
          <span class="folder-facts"><span id="folderLocation"></span><span class="folder-facts-separator">·</span><span id="folderCount"></span></span>
        </div>
        <div class="request-bar folder-bar">
          <label class="run-option" for="folderIterations">Run it<input id="folderIterations" class="folder-iterations" type="number" min="1" max="100" step="1" value="${folderRunSettings.iterations}" />time(s)</label>
          <label class="run-option"><input id="folderStopOnFailure" class="checkbox" type="checkbox" ${folderRunSettings.stopOnFailure ? 'checked' : ''} />Stop at the first failure</label>
          <span class="bar-spacer"></span>
          <button id="runFolderPrimary" type="button" class="button button-primary send-button" title="Send every request in this folder (Ctrl+Enter)">${icon('play')}<span class="button-label">Run Folder</span></button>
          <button id="saveFolderPrimary" type="button" class="button save-button" title="Save the folder scripts (Ctrl+S)">${icon('save')}<span class="button-label">Save</span></button>
        </div>
        <div class="tabs" id="folderTabs" data-panels="folderPanels">
          <button type="button" class="tab" data-tab="pre">Folder Pre Script<span class="tab-dot hidden" id="tabDotFolderPre"></span></button>
          <button type="button" class="tab" data-tab="after">Folder After Script<span class="tab-dot hidden" id="tabDotFolderAfter"></span></button>
        </div>
      </div>
      <div class="tab-panels" id="folderPanels">
        <div class="tab-panel request-code-field" data-panel="pre">
          <div class="panel-toolbar">
            <span class="field-actions">${snippetSelectMarkup('folderPreSnippets', 'pre')}</span>
          </div>
          <div class="code-field">
            ${editorTextarea('folderPre', saved.pre, 'script-editor with-expand')}
            ${expandButtonMarkup('openFolderPreFullscreen', 'the folder pre script')}
          </div>
        </div>
        <div class="tab-panel request-code-field" data-panel="after">
          <div class="panel-toolbar">
            <span class="field-actions">${snippetSelectMarkup('folderAfterSnippets', 'after')}</span>
          </div>
          <div class="code-field">
            ${editorTextarea('folderAfter', saved.after, 'script-editor with-expand')}
            ${expandButtonMarkup('openFolderAfterFullscreen', 'the folder after script')}
          </div>
        </div>
      </div>
    </div>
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

  wireSnippetSelect('folderPreSnippets', 'folderPre', 'pre');
  wireSnippetSelect('folderAfterSnippets', 'folderAfter', 'after');

  document.getElementById('openFolderPreFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('folderPre', 'Folder Pre Script'));
  document.getElementById('openFolderAfterFullscreen')?.addEventListener('click', () => openRequestFieldWorkbench('folderAfter', 'Folder After Script'));
  document.getElementById('saveFolderPrimary')?.addEventListener('click', () => saveFolder());
  document.getElementById('runFolderPrimary')?.addEventListener('click', runFolderFromPage);
  document.getElementById('folderIterations')?.addEventListener('change', readFolderRunOptions);
  document.getElementById('folderStopOnFailure')?.addEventListener('change', readFolderRunOptions);

  watchPaneSize();
  initTabs(document.getElementById('folderTabs'), chosenTabs.folder, name => {
    chosenTabs.folder = name;
    persistUiState();
  });

  lastSavedFolderState = readFolderState();
  updateUnsavedState();
  updateTabBadges();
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
  resetResponseChrome();
  // A run result has no tabs: it is shown where a response shows its body.
  activateTab(document.getElementById('responseTabs'), mode === 'folder' ? 'body' : chosenTabs.response);
}


function leaveFolderPage() {
  activeFolder = null;
  lastSavedFolderState = null;
  openRunEntries.clear();
  setResponseMode('request');
}

// Called for every state update while a folder page is the open page.
function applyFolderState(folder, lookupChanged, discardEdits = false) {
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
  } else if (samePage && isFolderDirty() && !discardEdits) {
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

// Set when git replaced the files (a branch switch or a pull): what the editor still
// holds belongs to the files as they were, and must never be saved over the new ones.
let discardEditsOnNextState = false;

function applyState(payload) {
  const discardEdits = discardEditsOnNextState;
  discardEditsOnNextState = false;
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
    applyFolderState(incomingFolder, lookupChanged, discardEdits);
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
  } else if (sameRequest && isEditorDirty() && !discardEdits) {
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
    case 'gitState':
      applyGitState(message.payload || { available: false, branches: [] });
      break;
    case 'gitBusy':
      applyGitBusy(message.payload);
      break;
    case 'discardEdits':
      discardEditsOnNextState = true;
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

  closeGitMenu();
  treeContextMenu.innerHTML = '';
  for (const item of items) {
    if (item.separator) {
      const line = document.createElement('div');
      line.className = 'tree-context-separator';
      line.setAttribute('role', 'separator');
      treeContextMenu.appendChild(line);
      continue;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `tree-context-item${item.danger ? ' danger' : ''}`;
    button.setAttribute('role', 'menuitem');
    const mark = document.createElement('span');
    mark.className = 'tree-context-icon';
    mark.innerHTML = icon(item.icon);
    // The label is plain text right inside the button.
    button.append(mark, document.createTextNode(item.label));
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

// `position` places the menu somewhere else than at the mouse (the "..." button of a row).
function openTreeContextMenu(event, nodeType, nodePath, position) {
  event.preventDefault();
  event.stopPropagation();

  const scopeType = nodeType || 'root';
  const scopePath = nodePath || '.request';
  const folderTarget = scopeType === 'request' ? getRequestParentFolder(scopePath) : scopePath;
  const separator = { separator: true };

  const items = [];
  items.push({
    label: 'New Request',
    icon: 'newRequest',
    action: () => {
      flushUnsavedEdits();
      vscode.postMessage({ command: 'createRequestInFolder', payload: folderTarget });
    }
  });
  items.push({
    label: 'New Folder',
    icon: 'newFolder',
    action: () => {
      vscode.postMessage({ command: 'createFolderInFolder', payload: folderTarget });
    }
  });

  if (scopeType === 'folder' || scopeType === 'root') {
    const isRoot = scopeType === 'root' || scopePath === '.request';
    const pagePath = isRoot ? '.request' : scopePath;
    items.push(separator);
    items.push({
      label: isRoot ? 'Page of All Requests' : 'Folder Page',
      icon: 'page',
      action: () => openFolderPage(pagePath)
    });
    items.push({
      label: isRoot ? 'Run All Requests' : 'Run Folder',
      icon: 'play',
      action: () => {
        runFolderWhenOpened = pagePath;
        openFolderPage(pagePath);
      }
    });
  }

  if (scopeType === 'folder' && scopePath !== '.request') {
    items.push(separator);
    items.push({
      label: 'Duplicate Folder',
      icon: 'copy',
      action: () => {
        // The open request may be inside the folder: save it first so the copy has the latest text.
        flushUnsavedEdits();
        vscode.postMessage({ command: 'duplicateFolderAtPath', payload: scopePath });
      }
    });
    items.push({
      label: 'Rename Folder',
      icon: 'edit',
      action: () => {
        flushUnsavedEdits();
        vscode.postMessage({ command: 'renameFolderAtPath', payload: scopePath });
      }
    });
    items.push(separator);
    items.push({
      label: 'Delete Folder',
      icon: 'trash',
      danger: true,
      action: () => {
        vscode.postMessage({ command: 'deleteFolder', payload: scopePath });
      }
    });
  }

  if (scopeType === 'request') {
    items.push(separator);
    items.push({
      label: 'Duplicate Request',
      icon: 'copy',
      action: () => {
        flushUnsavedEdits();
        vscode.postMessage({ command: 'duplicateRequestAtPath', payload: scopePath });
      }
    });
    items.push({
      label: 'Rename Request',
      icon: 'edit',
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
      icon: 'code',
      action: () => {
        vscode.postMessage({ command: 'openRequestFile', payload: scopePath });
      }
    });
    items.push(separator);
    items.push({
      label: 'Delete Request',
      icon: 'trash',
      danger: true,
      action: () => {
        vscode.postMessage({ command: 'deleteRequestAtPath', payload: scopePath });
      }
    });
  }

  const point = position || { x: event.clientX, y: event.clientY };
  showTreeContextMenu(point.x, point.y, items);
}


// --------------------------------------------------------------------- git --
// The branch button in the top bar opens a list of the repository's branches.
// Clicking a branch switches to it; every branch has a pull and a push button.

const gitBranchButton = document.getElementById('gitBranchButton');
const gitMenu = document.getElementById('gitMenu');
// What the extension last reported: the repository and its branches (null until then).
let gitState = null;
// The git action that is running: { action: 'pull' | 'push' | 'fetch' | 'checkout', branch }.
let gitBusy = null;

// What has to be saved before git replaces the files of the current branch.
// Returns { ok, save }: ok is false when there are edits that cannot be saved as they
// are (the reason is shown), and then the git action must not go ahead.
function unsavedWorkForGit() {
  if (activeFolder) {
    return {
      ok: true,
      save: isFolderDirty() ? { kind: 'folder', folderPath: activeFolder.relativePath, scripts: readFolderState() } : null
    };
  }
  if (!activeRequest || !isEditorDirty()) {
    return { ok: true, save: null };
  }
  const updatedRequest = buildRequestFromEditor();
  if (!updatedRequest) {
    renderErrors(['Request name is required.']);
    return { ok: false, save: null };
  }
  return { ok: true, save: { kind: 'request', relativePath: activeRequest.relativePath, requestFile: updatedRequest } };
}

function isGitMenuOpen() {
  return !!gitMenu && !gitMenu.classList.contains('hidden');
}

function closeGitMenu() {
  if (!gitMenu || !isGitMenuOpen()) {
    return;
  }
  gitMenu.classList.add('hidden');
  gitMenu.innerHTML = '';
  gitBranchButton?.setAttribute('aria-expanded', 'false');
}

function gitBranchLabel() {
  if (!gitState) return '';
  if (!gitState.available) return 'No repository';
  if (gitState.currentBranch) return gitState.currentBranch;
  if (gitState.unbornBranch) return gitState.unbornBranch;
  return gitState.detached ? 'No branch' : '';
}

function renderGitButton() {
  if (!gitBranchButton) return;
  gitBranchButton.disabled = !gitState;
  gitBranchButton.textContent = gitBranchLabel();
  gitBranchButton.classList.toggle('git-branch-button-busy', !!gitBusy);
  gitBranchButton.classList.toggle('git-branch-button-empty', !!gitState && !gitState.available);
  gitBranchButton.title = !gitState
    ? ''
    : gitState.available
      ? `Branch of the repository "${gitState.repositoryName}". Click to switch, pull or push.`
      : gitState.reason || 'No git repository';
}

function applyGitState(payload) {
  gitState = payload;
  gitBusy = payload.busy || null;
  renderGitButton();
  if (isGitMenuOpen()) {
    renderGitMenu();
  }
}

function applyGitBusy(busy) {
  gitBusy = busy || null;
  renderGitButton();
  if (isGitMenuOpen()) {
    renderGitMenu();
  }
}

function isGitBusyWith(action, branchName) {
  return !!gitBusy && gitBusy.action === action && (branchName === undefined || gitBusy.branch === branchName);
}

// A small round button of the branch list (pull, push, fetch).
function gitActionButton({ className, iconName, title, count, busy, disabled, onClick }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `git-action ${className}${busy ? ' git-action-busy' : ''}`;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.disabled = !!disabled || !!gitBusy;
  button.innerHTML = icon(busy ? 'spinner' : iconName, 14);
  if (count) {
    const number = document.createElement('span');
    number.className = 'git-action-count';
    number.textContent = String(count);
    button.appendChild(number);
  }
  button.addEventListener('click', onClick);
  return button;
}

function gitBranchRow(branch) {
  const row = document.createElement('div');
  row.className = `git-row${branch.current ? ' git-row-current' : ''}${branch.remoteOnly ? ' git-row-remote' : ''}`;
  row.dataset.branch = branch.name;

  const switching = isGitBusyWith('checkout', branch.name);
  const select = document.createElement('button');
  select.type = 'button';
  select.className = 'git-branch';
  select.setAttribute('role', 'menuitemradio');
  select.setAttribute('aria-checked', branch.current ? 'true' : 'false');
  select.disabled = !!gitBusy;
  select.title = branch.current
    ? `${branch.name} is the current branch`
    : branch.remoteOnly
      ? `Switch to ${branch.name} (it is on the remote only; a local branch is created)`
      : `Switch to ${branch.name}`;
  const mark = document.createElement('span');
  mark.className = `git-branch-mark${switching ? ' git-action-busy' : ''}`;
  mark.innerHTML = switching ? icon('spinner', 14) : branch.current ? icon('check', 14) : '';
  const label = document.createElement('span');
  label.className = 'git-branch-label';
  label.textContent = branch.name;
  select.append(mark, label);
  if (branch.remoteOnly) {
    const tag = document.createElement('span');
    tag.className = 'git-branch-tag';
    tag.textContent = 'remote';
    select.appendChild(tag);
  }
  select.addEventListener('click', () => {
    closeGitMenu();
    if (branch.current) {
      return;
    }
    // Edits that are not saved yet are saved (and committed) on this branch first.
    const work = unsavedWorkForGit();
    if (!work.ok) {
      return;
    }
    vscode.postMessage({ command: 'gitCheckout', payload: { branch: branch.name, save: work.save } });
  });
  row.appendChild(select);

  if (branch.remoteOnly) {
    return row;
  }

  const noRemote = !gitState.hasRemote;
  const noUpstream = !branch.upstream || branch.upstreamGone;
  row.appendChild(gitActionButton({
    className: 'git-pull',
    iconName: 'pull',
    title: noRemote
      ? 'This repository has no remote to pull from'
      : noUpstream
        ? `${branch.name} is not on the remote yet: there is nothing to pull`
        : branch.behind
          ? `Pull ${branch.name} (${branch.behind} new commit${branch.behind === 1 ? '' : 's'} on the remote)`
          : `Pull ${branch.name}`,
    count: branch.behind,
    busy: isGitBusyWith('pull', branch.name),
    disabled: noRemote || noUpstream,
    onClick: () => {
      // Pulling the current branch rewrites its files: what is being edited is saved first.
      const work = branch.current ? unsavedWorkForGit() : { ok: true, save: null };
      if (!work.ok) {
        return;
      }
      vscode.postMessage({ command: 'gitPull', payload: { branch: branch.name, save: work.save } });
    }
  }));
  row.appendChild(gitActionButton({
    className: 'git-push',
    iconName: 'push',
    title: noRemote
      ? 'This repository has no remote to push to'
      : noUpstream
        ? `Push ${branch.name} (it is created on the remote)`
        : branch.ahead
          ? `Push ${branch.name} (${branch.ahead} commit${branch.ahead === 1 ? '' : 's'} to send)`
          : `Push ${branch.name}`,
    count: branch.ahead,
    busy: isGitBusyWith('push', branch.name),
    disabled: noRemote,
    onClick: () => vscode.postMessage({ command: 'gitPush', payload: { branch: branch.name } })
  }));
  return row;
}

function gitMenuItem(label, iconName, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'tree-context-item';
  button.setAttribute('role', 'menuitem');
  const mark = document.createElement('span');
  mark.className = 'tree-context-icon';
  mark.innerHTML = icon(iconName);
  button.append(mark, document.createTextNode(label));
  button.addEventListener('click', () => {
    closeGitMenu();
    action();
  });
  return button;
}

function renderGitMenu() {
  if (!gitMenu || !gitState) return;
  const scrollTop = gitMenu.querySelector('.git-branches')?.scrollTop || 0;
  gitMenu.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'git-menu-head';
  const repository = document.createElement('span');
  repository.className = 'git-repository';
  if (gitState.available) {
    repository.innerHTML = icon('folder', 14);
    repository.appendChild(document.createTextNode(gitState.repositoryName || ''));
    repository.title = gitState.repositoryPath || '';
  } else {
    repository.textContent = gitState.reason || 'No git repository.';
    repository.classList.add('git-repository-missing');
  }
  head.appendChild(repository);
  if (gitState.available && gitState.hasRemote) {
    head.appendChild(gitActionButton({
      className: 'git-fetch',
      iconName: 'refresh',
      title: 'Fetch: look on the remote for new branches and commits',
      busy: isGitBusyWith('fetch'),
      onClick: () => vscode.postMessage({ command: 'gitFetch' })
    }));
  }
  gitMenu.appendChild(head);

  if (gitState.available) {
    const list = document.createElement('div');
    list.className = 'git-branches';
    if (gitState.branches.length) {
      gitState.branches.forEach(branch => list.appendChild(gitBranchRow(branch)));
    } else {
      const empty = document.createElement('div');
      empty.className = 'git-empty';
      empty.textContent = 'No branches yet.';
      list.appendChild(empty);
    }
    gitMenu.appendChild(list);
    list.scrollTop = scrollTop;
  }

  const line = document.createElement('div');
  line.className = 'tree-context-separator';
  line.setAttribute('role', 'separator');
  gitMenu.appendChild(line);
  gitMenu.appendChild(gitMenuItem('Choose Repository...', 'folder', () => vscode.postMessage({ command: 'gitChooseRepository' })));
  if (gitState.assigned) {
    gitMenu.appendChild(gitMenuItem("Use This Workspace's Repository", 'clear', () => vscode.postMessage({ command: 'gitUseWorkspaceRepository' })));
  }
}

function openGitMenu() {
  if (!gitMenu || !gitBranchButton || !gitState) return;
  closeTreeContextMenu();
  gitMenu.classList.remove('hidden');
  gitBranchButton.setAttribute('aria-expanded', 'true');
  renderGitMenu();

  const anchor = gitBranchButton.getBoundingClientRect();
  const width = gitMenu.getBoundingClientRect().width;
  gitMenu.style.left = `${Math.max(4, Math.min(anchor.left, window.innerWidth - width - 4))}px`;
  gitMenu.style.top = `${anchor.bottom + 6}px`;
  // The list may be out of date when branches changed outside of Fer.
  vscode.postMessage({ command: 'gitRefresh' });
}

gitBranchButton?.addEventListener('click', event => {
  event.stopPropagation();
  if (isGitMenuOpen()) {
    closeGitMenu();
  } else {
    openGitMenu();
  }
});
// A click inside the list is not a click "somewhere else".
gitMenu?.addEventListener('click', event => event.stopPropagation());
document.addEventListener('click', closeGitMenu);
window.addEventListener('blur', closeGitMenu);
window.addEventListener('resize', closeGitMenu);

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

document.getElementById('clearCookiesButton')?.addEventListener('click', () => {
  vscode.postMessage({ command: 'clearCookies' });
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

  if (event.key === 'Escape' && isMemeOpen()) {
    event.preventDefault();
    closeMeme();
    return;
  }

  if (event.key === 'Escape' && textWorkbench && !textWorkbench.classList.contains('hidden')) {
    event.preventDefault();
    closeTextWorkbench();
    return;
  }

  if (event.key === 'Escape') {
    closeTreeContextMenu();
    closeGitMenu();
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

initTabs(document.getElementById('responseTabs'), chosenTabs.response, name => {
  chosenTabs.response = name;
  persistUiState();
});
applyLayout();
clearResponse();
clearScriptOutput();

vscode.postMessage({ command: 'ready' });
