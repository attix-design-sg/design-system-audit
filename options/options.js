/* Design System Audit — options page script (v0.4)
 *
 * Project shape:
 *   {
 *     id, name, updatedAt,
 *     themes: { light: {name: value}, dark: {name: value} },
 *     layers: { name: 'primitive' | 'semantic' | 'typography' | 'other' }
 *   }
 *
 * v0.3 projects (with `tokens: {}`) are migrated on load into the new shape.
 */

const STORAGE_KEYS = {
  PROJECTS: 'ds_audit_projects',
  ACTIVE_PROJECT_ID: 'ds_audit_active_project_id'
};

const EXAMPLE_TOKENS = {
  '--color-primary-main': '#1a1a2e',
  '--color-primary-dark': '#0f1020',
  '--color-bg-default': '#ffffff',
  '--color-text-primary': '#0f1115',
  '--color-error-main': '#e53e3e',
  '--color-success-main': '#2f855a',
  '--font-family-base': 'Inter, system-ui, sans-serif',
  '--font-size-base': '16px',
  '--font-size-lg': '20px',
  '--font-weight-regular': '400',
  '--font-weight-bold': '700',
  '--spacing-sm': '8px',
  '--spacing-md': '16px',
  '--spacing-lg': '24px',
  '--radius-sm': '4px',
  '--radius-md': '8px'
};

const els = {
  btnNew: document.getElementById('btn-new'),
  projectList: document.getElementById('project-list'),
  sidebarEmpty: document.getElementById('sidebar-empty'),
  editor: document.getElementById('editor'),
  editorEmpty: document.getElementById('editor-empty'),
  projectName: document.getElementById('project-name'),
  btnSave: document.getElementById('btn-save'),
  btnDelete: document.getElementById('btn-delete'),
  tabs: document.querySelectorAll('.tab'),
  panels: document.querySelectorAll('.tab-panel'),
  cssFileInput: document.getElementById('css-file-input'),
  cssStatus: document.getElementById('css-status'),
  jsonInput: document.getElementById('json-input'),
  btnLoadExample: document.getElementById('btn-load-example'),
  btnParse: document.getElementById('btn-parse'),
  parseStatus: document.getElementById('parse-status'),
  previewSummary: document.getElementById('preview-summary'),
  themeButtons: document.querySelectorAll('.theme-btn'),
  tokenPreview: document.getElementById('token-preview')
};

let state = {
  projects: [],
  activeProjectId: null,
  // Current draft being edited (lives here until SAVE).
  draft: {
    themes: { light: {}, dark: {} },
    layers: {}
  },
  previewTheme: 'light'
};

init();

async function init() {
  await loadProjects();
  renderSidebar();
  renderEditor();

  els.btnNew.addEventListener('click', createProject);
  els.btnSave.addEventListener('click', saveProject);
  els.btnDelete.addEventListener('click', deleteProject);

  els.tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      els.tabs.forEach((t) => t.classList.toggle('tab--active', t === tab));
      els.panels.forEach((p) =>
        p.classList.toggle('tab-panel--active', p.dataset.panel === tab.dataset.tab)
      );
      if (tab.dataset.tab === 'preview') renderPreview();
    });
  });

  els.themeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.previewTheme = btn.dataset.theme;
      els.themeButtons.forEach((b) =>
        b.classList.toggle('theme-btn--active', b === btn)
      );
      renderPreview();
    });
  });

  els.cssFileInput.addEventListener('change', onCssFileChosen);
  els.btnLoadExample.addEventListener('click', onLoadExample);
  els.btnParse.addEventListener('click', onParseJson);
}

// ---------------------------------------------------------------------------
// Storage (with v0.3 → v0.4 migration)
// ---------------------------------------------------------------------------
async function loadProjects() {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.PROJECTS,
    STORAGE_KEYS.ACTIVE_PROJECT_ID
  ]);
  const raw = data[STORAGE_KEYS.PROJECTS] || [];
  state.projects = raw.map(migrateProject);
  state.activeProjectId = data[STORAGE_KEYS.ACTIVE_PROJECT_ID] || null;
  if (state.activeProjectId) {
    const active = state.projects.find((p) => p.id === state.activeProjectId);
    if (active) state.draft = cloneDraft(active);
  }
}

function migrateProject(p) {
  // Already v0.4?
  if (p.themes) return p;
  // v0.3: { tokens: {...} }
  if (p.tokens) {
    const layers = {};
    for (const name of Object.keys(p.tokens)) layers[name] = inferLayerFromName(name);
    return {
      id: p.id,
      name: p.name,
      updatedAt: p.updatedAt || new Date().toISOString(),
      themes: { light: { ...p.tokens }, dark: { ...p.tokens } },
      layers
    };
  }
  // Broken / unknown — return an empty project so the UI can still list it.
  return {
    id: p.id || `p_${Date.now().toString(36)}`,
    name: p.name || 'Recovered project',
    updatedAt: new Date().toISOString(),
    themes: { light: {}, dark: {} },
    layers: {}
  };
}

function inferLayerFromName(name) {
  const lower = name.toLowerCase();
  if (/^--color-(blue|black|teal|green|navy|grey|gray|red|yellow|orange|purple|pink|pastel-pink)-a?\d+$/.test(lower)) return 'primitive';
  if (/^--color-(common|status)-/.test(lower)) return 'primitive';
  if (/^--(font|type)-/.test(lower)) return 'typography';
  if (/^--color-/.test(lower)) return 'semantic';
  return 'other';
}

async function persistProjects() {
  await chrome.storage.local.set({
    [STORAGE_KEYS.PROJECTS]: state.projects,
    [STORAGE_KEYS.ACTIVE_PROJECT_ID]: state.activeProjectId
  });
}

function cloneDraft(project) {
  return {
    themes: {
      light: { ...(project.themes?.light || {}) },
      dark: { ...(project.themes?.dark || {}) }
    },
    layers: { ...(project.layers || {}) }
  };
}

// ---------------------------------------------------------------------------
// Project CRUD
// ---------------------------------------------------------------------------
function createProject() {
  const id = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const project = {
    id,
    name: 'New project',
    themes: { light: {}, dark: {} },
    layers: {},
    updatedAt: new Date().toISOString()
  };
  state.projects.unshift(project);
  state.activeProjectId = id;
  state.draft = cloneDraft(project);
  persistProjects();
  renderSidebar();
  renderEditor();
  els.projectName.focus();
  els.projectName.select();
}

async function saveProject() {
  const active = state.projects.find((p) => p.id === state.activeProjectId);
  if (!active) return;
  active.name = els.projectName.value.trim() || 'Untitled project';
  active.themes = {
    light: { ...state.draft.themes.light },
    dark: { ...state.draft.themes.dark }
  };
  active.layers = { ...state.draft.layers };
  active.updatedAt = new Date().toISOString();
  await persistProjects();
  renderSidebar();
  flashButton(els.btnSave, 'SAVED ✓');
}

async function deleteProject() {
  const active = state.projects.find((p) => p.id === state.activeProjectId);
  if (!active) return;
  if (!confirm(`Delete "${active.name}"? This cannot be undone.`)) return;
  state.projects = state.projects.filter((p) => p.id !== state.activeProjectId);
  state.activeProjectId = state.projects[0] ? state.projects[0].id : null;
  state.draft = state.activeProjectId
    ? cloneDraft(state.projects[0])
    : { themes: { light: {}, dark: {} }, layers: {} };
  await persistProjects();
  renderSidebar();
  renderEditor();
}

function selectProject(id) {
  state.activeProjectId = id;
  const p = state.projects.find((p) => p.id === id);
  state.draft = p ? cloneDraft(p) : { themes: { light: {}, dark: {} }, layers: {} };
  persistProjects();
  renderSidebar();
  renderEditor();
}

// ---------------------------------------------------------------------------
// CSS upload
// ---------------------------------------------------------------------------
async function onCssFileChosen(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = window.parseTokensCss(text);
    state.draft = {
      themes: parsed.themes,
      layers: parsed.layers
    };
    const s = parsed.stats;
    showParseStatus(
      els.cssStatus,
      `Parsed ${file.name}:\n` +
        `  ${s.tokensLight} light theme tokens\n` +
        `  ${s.tokensDark} dark theme tokens\n` +
        `  ${s.semantics} semantic  •  ${s.primitives} primitive  •  ${s.typography} typography\n` +
        `\nDon't forget to SAVE.`,
      'ok'
    );
    renderPreview();
  } catch (err) {
    showParseStatus(els.cssStatus, `Could not parse CSS: ${err.message}`, 'err');
  } finally {
    // Reset so the same file can be uploaded again later.
    e.target.value = '';
  }
}

// ---------------------------------------------------------------------------
// JSON paste
// ---------------------------------------------------------------------------
function onLoadExample() {
  els.jsonInput.value = JSON.stringify(EXAMPLE_TOKENS, null, 2);
  showParseStatus(els.parseStatus, 'Example loaded. Click PARSE INTO PROJECT to apply.', 'ok');
}

function onParseJson() {
  const text = els.jsonInput.value;
  if (!text || !text.trim()) {
    showParseStatus(els.parseStatus, 'No JSON provided.', 'err');
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    showParseStatus(els.parseStatus, `Invalid JSON: ${err.message}`, 'err');
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    showParseStatus(els.parseStatus, 'Expected a JSON object mapping token names to values.', 'err');
    return;
  }
  const tokens = {};
  const layers = {};
  for (const [rawKey, rawVal] of Object.entries(parsed)) {
    if (typeof rawVal !== 'string' && typeof rawVal !== 'number') continue;
    const key = String(rawKey).trim();
    if (!key) continue;
    const normalisedKey = key.startsWith('--') ? key : `--${key}`;
    tokens[normalisedKey] = String(rawVal).trim();
    layers[normalisedKey] = inferLayerFromName(normalisedKey);
  }
  if (!Object.keys(tokens).length) {
    showParseStatus(els.parseStatus, 'No usable tokens found in this JSON.', 'err');
    return;
  }
  // JSON path is single-theme — both themes get the same values.
  state.draft = {
    themes: { light: tokens, dark: tokens },
    layers
  };
  showParseStatus(
    els.parseStatus,
    `Parsed ${Object.keys(tokens).length} tokens. Don't forget to SAVE.`,
    'ok'
  );
  renderPreview();
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
function renderSidebar() {
  els.projectList.innerHTML = '';
  if (!state.projects.length) {
    els.sidebarEmpty.hidden = false;
    return;
  }
  els.sidebarEmpty.hidden = true;
  for (const p of state.projects) {
    const li = document.createElement('li');
    li.className = 'project-list-item';
    if (p.id === state.activeProjectId) li.classList.add('project-list-item--active');
    const lightCount = Object.keys(p.themes?.light || {}).length;
    const darkCount = Object.keys(p.themes?.dark || {}).length;
    const countLabel =
      lightCount === darkCount ? `${lightCount} tokens` : `${lightCount}L / ${darkCount}D`;
    li.innerHTML = `
      <div class="project-list-item-name">${escapeHtml(p.name)}</div>
      <div class="project-list-item-meta">${countLabel}</div>
    `;
    li.addEventListener('click', () => selectProject(p.id));
    els.projectList.appendChild(li);
  }
}

function renderEditor() {
  const active = state.projects.find((p) => p.id === state.activeProjectId);
  if (!active) {
    els.editor.hidden = true;
    els.editorEmpty.hidden = false;
    return;
  }
  els.editor.hidden = false;
  els.editorEmpty.hidden = true;
  els.projectName.value = active.name;
  els.parseStatus.hidden = true;
  els.cssStatus.hidden = true;
  els.jsonInput.value = '';
  renderPreview();
}

function renderPreview() {
  const draft = state.draft;
  const currentTokens = draft.themes[state.previewTheme] || {};
  const entries = Object.entries(currentTokens);

  // Summary counts from the layer map (theme-independent).
  const layerCounts = { semantic: 0, primitive: 0, typography: 0, other: 0 };
  for (const layer of Object.values(draft.layers)) {
    if (layerCounts[layer] !== undefined) layerCounts[layer]++;
  }

  els.previewSummary.innerHTML = `
    <div class="summary-cell">
      <div class="summary-cell-value">${entries.length}</div>
      <div class="summary-cell-label">${state.previewTheme.toUpperCase()} TOKENS</div>
    </div>
    <div class="summary-cell">
      <div class="summary-cell-value summary-cell-value--semantic">${layerCounts.semantic}</div>
      <div class="summary-cell-label">SEMANTIC</div>
    </div>
    <div class="summary-cell">
      <div class="summary-cell-value summary-cell-value--primitive">${layerCounts.primitive}</div>
      <div class="summary-cell-label">PRIMITIVE</div>
    </div>
    <div class="summary-cell">
      <div class="summary-cell-value summary-cell-value--typography">${layerCounts.typography}</div>
      <div class="summary-cell-label">TYPOGRAPHY</div>
    </div>
  `;

  els.tokenPreview.innerHTML = '';
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.style.color = 'var(--text-faint)';
    empty.style.fontSize = '11px';
    empty.style.gridColumn = '1 / -1';
    empty.textContent = 'No tokens parsed yet. Use the UPLOAD CSS or PASTE JSON tab.';
    els.tokenPreview.appendChild(empty);
    return;
  }

  // Show semantic + typography first, then primitives (faded).
  const ordered = entries.slice().sort(([a], [b]) => {
    const rank = { semantic: 0, typography: 1, primitive: 2, other: 3 };
    const la = rank[draft.layers[a]] ?? 3;
    const lb = rank[draft.layers[b]] ?? 3;
    if (la !== lb) return la - lb;
    return a.localeCompare(b);
  });

  for (const [name, value] of ordered) {
    els.tokenPreview.appendChild(renderTokenCard(name, value, draft.layers[name]));
  }
}

function renderTokenCard(name, value, layer) {
  const card = document.createElement('div');
  card.className = `token-card token-card--${layer || 'other'}`;

  const kind = inferKind(name);
  const isColor = kind === 'color';

  const swatch = document.createElement('div');
  swatch.className = 'token-swatch';
  if (isColor) {
    swatch.style.background = value;
  } else {
    swatch.style.background = 'var(--bg-elev-2)';
    swatch.style.display = 'grid';
    swatch.style.placeItems = 'center';
    swatch.style.color = 'var(--text-faint)';
    swatch.style.fontSize = '10px';
    swatch.textContent = symbolForKind(kind);
  }
  card.appendChild(swatch);

  const info = document.createElement('div');
  info.className = 'token-info';
  info.innerHTML = `
    <span class="token-name">${escapeHtml(name)}</span>
    <span class="token-value">${escapeHtml(value)}</span>
  `;
  card.appendChild(info);

  if (layer) {
    const layerBadge = document.createElement('span');
    layerBadge.className = `token-layer token-layer--${layer}`;
    layerBadge.textContent = layer.slice(0, 4);
    card.appendChild(layerBadge);
  }

  return card;
}

function inferKind(name) {
  const lower = name.toLowerCase();
  if (lower.includes('color')) return 'color';
  if (lower.includes('font-family')) return 'font-family';
  if (lower.includes('font-size') || /--type-[a-z0-9-]+-size$/.test(lower)) return 'font-size';
  if (lower.includes('font-weight') || /--type-[a-z0-9-]+-weight$/.test(lower)) return 'font-weight';
  if (lower.includes('line-height') || /--type-[a-z0-9-]+-lh$/.test(lower)) return 'line-height';
  if (lower.includes('letter-spacing') || /--type-[a-z0-9-]+-ls$/.test(lower)) return 'letter-spacing';
  if (lower.includes('radius')) return 'radius';
  if (lower.includes('spacing') || lower.includes('space') || lower.includes('gap')) return 'spacing';
  return null;
}

function symbolForKind(kind) {
  switch (kind) {
    case 'font-family':
    case 'font-size':
    case 'font-weight':
    case 'line-height':
    case 'letter-spacing':
      return 'Aa';
    case 'radius':
      return '◐';
    case 'spacing':
      return '↔';
    default:
      return '?';
  }
}

function showParseStatus(el, msg, kind) {
  el.hidden = false;
  el.textContent = msg;
  el.className = `parse-status parse-status--${kind}`;
}

function flashButton(btn, text) {
  const original = btn.textContent;
  btn.textContent = text;
  setTimeout(() => {
    btn.textContent = original;
  }, 1200);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}
