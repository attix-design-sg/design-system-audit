/* Design System Audit — popup script (v0.5) */

const STORAGE_KEYS = {
  PROJECTS: 'ds_audit_projects',
  ACTIVE_PROJECT_ID: 'ds_audit_active_project_id',
  LAST_REPORT: 'ds_audit_last_report'
};

const els = {
  projectSelect: document.getElementById('project-select'),
  btnRun: document.getElementById('btn-run'),
  btnOptions: document.getElementById('btn-options'),
  linkOptions: document.getElementById('link-options'),
  status: document.getElementById('status'),
  emptyState: document.getElementById('empty-state'),
  report: document.getElementById('report'),
  coverageBanner: document.getElementById('coverage-banner'),
  totalMismatch: document.getElementById('total-mismatch'),
  totalAmbiguous: document.getElementById('total-ambiguous'),
  totalMatch: document.getElementById('total-match'),
  totals: document.querySelectorAll('.total'),
  filterInput: document.getElementById('filter-input'),
  filterRow: document.getElementById('filter-row'),
  kindFilter: document.getElementById('kind-filter'),
  importanceFilter: document.getElementById('importance-filter'),
  findingsList: document.getElementById('findings-list'),
  btnExportScope: document.getElementById('btn-export-scope'),
  btnCopy: document.getElementById('btn-copy'),
  btnDownload: document.getElementById('btn-download'),
  filteredFootnote: document.getElementById('filtered-footnote')
};

let state = {
  report: null,
  activeBucket: 'mismatches',
  filter: '',
  kindFilter: '',
  importanceFilter: '',
  selectedFindings: new Map(), // key → finding object (multi-select pins)
  exportFiltered: true         // when no pins: true = visible, false = all
};

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
init();

async function init() {
  await loadProjects();
  await loadLastReport();

  els.btnRun.addEventListener('click', runAudit);
  els.btnOptions.addEventListener('click', openOptions);
  els.linkOptions.addEventListener('click', (e) => { e.preventDefault(); openOptions(); });
  els.projectSelect.addEventListener('change', onProjectChange);
  els.filterInput.addEventListener('input', (e) => {
    state.filter = e.target.value.toLowerCase().trim();
    renderFindings();
  });
  els.kindFilter.addEventListener('change', (e) => {
    state.kindFilter = e.target.value;
    renderFindings();
  });
  els.importanceFilter.addEventListener('change', (e) => {
    state.importanceFilter = e.target.value;
    renderFindings();
  });
  els.totals.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeBucket = btn.dataset.bucket;
      state.kindFilter = '';
      state.importanceFilter = '';
      clearHighlight();
      updateBucketButtons();
      populateFilters();
      renderFindings();
    });
  });
  els.btnExportScope.addEventListener('click', toggleExportScope);
  els.btnCopy.addEventListener('click', copyReport);
  els.btnDownload.addEventListener('click', downloadReport);
  updateExportScopeButton();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[STORAGE_KEYS.LAST_REPORT]) {
      const newReport = changes[STORAGE_KEYS.LAST_REPORT].newValue;
      if (newReport) {
        state.report = newReport;
        state.selectedFindings.clear();
        renderReport();
        setStatus('');
        els.btnRun.disabled = false;
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------
async function loadProjects() {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.PROJECTS,
    STORAGE_KEYS.ACTIVE_PROJECT_ID
  ]);
  const projects = data[STORAGE_KEYS.PROJECTS] || [];
  const activeId = data[STORAGE_KEYS.ACTIVE_PROJECT_ID];

  els.projectSelect.innerHTML = '';
  if (!projects.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '— no projects —';
    els.projectSelect.appendChild(opt);
    els.projectSelect.disabled = true;
    els.btnRun.disabled = true;
    return;
  }

  els.projectSelect.disabled = false;
  els.btnRun.disabled = false;
  for (const p of projects) {
    const opt = document.createElement('option');
    opt.value = p.id;
    const tokenCount = p.themes
      ? Object.keys(p.themes.light || {}).length
      : Object.keys(p.tokens || {}).length;
    opt.textContent = `${p.name}  (${tokenCount} tokens)`;
    if (p.id === activeId) opt.selected = true;
    els.projectSelect.appendChild(opt);
  }

  if (!projects.find((p) => p.id === activeId)) {
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_PROJECT_ID]: projects[0].id });
  }
}

async function onProjectChange(e) {
  await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_PROJECT_ID]: e.target.value });
}

function openOptions() { chrome.runtime.openOptionsPage(); }

// ---------------------------------------------------------------------------
// Last report
// ---------------------------------------------------------------------------
async function loadLastReport() {
  const data = await chrome.storage.session.get(STORAGE_KEYS.LAST_REPORT);
  const report = data[STORAGE_KEYS.LAST_REPORT];
  if (report) {
    state.report = report;
    renderReport();
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------
async function runAudit() {
  els.btnRun.disabled = true;
  setStatus('Running audit…', 'info');
  const response = await chrome.runtime.sendMessage({ type: 'RUN_AUDIT' });
  if (!response || !response.ok) {
    setStatus(response && response.error ? response.error : 'Audit failed.', 'error');
    els.btnRun.disabled = false;
  }
}

function setStatus(msg, kind) {
  if (!msg) {
    els.status.hidden = true;
    els.status.textContent = '';
    els.status.className = 'status';
    return;
  }
  els.status.hidden = false;
  els.status.textContent = msg;
  els.status.className = `status status--${kind || 'info'}`;
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
function renderReport() {
  const r = state.report;
  if (!r) { els.emptyState.hidden = false; els.report.hidden = true; return; }
  if (r.error) { setStatus(r.error, 'error'); els.emptyState.hidden = false; els.report.hidden = true; return; }

  els.emptyState.hidden = true;
  els.report.hidden = false;

  els.totalMismatch.textContent = r.meta.totals.uniqueMismatches;
  els.totalAmbiguous.textContent = r.meta.totals.uniqueAmbiguous;
  els.totalMatch.textContent = r.meta.totals.uniqueMatches;

  renderCoverageBanner(r);
  renderFilteredFootnote(r);
  populateFilters();
  updateBucketButtons();
  renderFindings();
}

function renderCoverageBanner(r) {
  const cov = r.meta.coverage;
  if (!cov) { els.coverageBanner.hidden = true; return; }
  const uncovered = Object.entries(cov).filter(([, v]) => !v.covered).map(([k]) => k);
  if (!uncovered.length) { els.coverageBanner.hidden = true; return; }
  els.coverageBanner.hidden = false;
  els.coverageBanner.textContent = `No tokens for ${uncovered.join(', ')} — excluded`;
}

function renderFilteredFootnote(r) {
  const f = r.meta.filtered;
  if (!f) { els.filteredFootnote.hidden = true; return; }
  const total = Object.values(f).reduce((a, b) => a + b, 0);
  if (total === 0) { els.filteredFootnote.hidden = true; return; }
  const parts = [];
  if (f.skippedElements) parts.push(`${f.skippedElements} charts/SVG`);
  if (f.skippedBrowserDefaults) parts.push(`${f.skippedBrowserDefaults} defaults`);
  if (f.skippedUncoveredKinds) parts.push(`${f.skippedUncoveredKinds} uncovered`);
  if (f.skippedInvisibleBorders) parts.push(`${f.skippedInvisibleBorders} hidden borders`);
  if (f.skippedTransparent) parts.push(`${f.skippedTransparent} transparent`);
  els.filteredFootnote.hidden = false;
  els.filteredFootnote.textContent = `${total.toLocaleString()} noise filtered — ${parts.join(', ')}`;
}

// ---------------------------------------------------------------------------
// Smart filters
// ---------------------------------------------------------------------------
function populateFilters() {
  const r = state.report;
  if (!r) return;
  const bucket = r[state.activeBucket] || [];

  const kindCounts = new Map();
  const impCounts = new Map();
  for (const f of bucket) {
    if (f.kind) kindCounts.set(f.kind, (kindCounts.get(f.kind) || 0) + 1);
    if (f.importance) impCounts.set(f.importance, (impCounts.get(f.importance) || 0) + 1);
  }

  // Kind
  els.kindFilter.innerHTML = '<option value="">all kinds</option>';
  for (const [k, count] of [...kindCounts.entries()].sort((a, b) => b[1] - a[1])) {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = `${k} (${count})`;
    els.kindFilter.appendChild(opt);
  }
  els.kindFilter.hidden = kindCounts.size <= 1;

  // Importance
  els.importanceFilter.innerHTML = '<option value="">all importance</option>';
  for (const imp of ['high', 'medium', 'low']) {
    const count = impCounts.get(imp);
    if (!count) continue;
    const opt = document.createElement('option');
    opt.value = imp;
    opt.textContent = `${imp} (${count})`;
    els.importanceFilter.appendChild(opt);
  }
  els.importanceFilter.hidden = impCounts.size <= 1 || state.activeBucket === 'matches';

  // Hide row if both hidden
  els.filterRow.hidden = els.kindFilter.hidden && els.importanceFilter.hidden;

  els.kindFilter.value = state.kindFilter;
  els.importanceFilter.value = state.importanceFilter;
}

function updateBucketButtons() {
  els.totals.forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.bucket === state.activeBucket));
  });
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------
function findingKey(f) {
  return [f.status, f.property, f.kind, f.value, (f.tokens || []).join('|')].join('::');
}

function renderFindings() {
  const r = state.report;
  if (!r) return;
  const bucket = r[state.activeBucket] || [];
  const { filter, kindFilter, importanceFilter } = state;

  const filtered = bucket.filter((f) => {
    if (kindFilter && f.kind !== kindFilter) return false;
    if (importanceFilter && f.importance && f.importance !== importanceFilter) return false;
    if (filter) {
      const haystack = [f.property, f.value, f.kind, ...(f.tokens || []), ...(f.exampleSelectors || [])]
        .join(' ').toLowerCase();
      if (!haystack.includes(filter)) return false;
    }
    return true;
  });

  els.findingsList.innerHTML = '';
  if (!filtered.length) {
    const empty = document.createElement('li');
    empty.className = 'findings-list-empty';
    empty.textContent = filter || kindFilter || importanceFilter
      ? 'No findings match these filters.'
      : 'Nothing here. Nice.';
    els.findingsList.appendChild(empty);
    return;
  }

  for (const f of filtered) {
    els.findingsList.appendChild(renderFinding(f));
  }
}

function renderFinding(f) {
  const key = findingKey(f);
  const isHighlighted = state.selectedFindings.has(key);

  const li = document.createElement('li');
  li.className = `finding finding--${f.status}`;
  if (f.importance) li.classList.add(`finding--imp-${f.importance}`);
  if (isHighlighted) li.classList.add('finding--highlighted');
  li.setAttribute('role', 'button');
  li.setAttribute('tabindex', '0');

  const row = document.createElement('div');
  row.className = 'finding-row';

  // Importance dot
  if (f.importance) {
    const imp = document.createElement('span');
    imp.className = `finding-importance finding-importance--${f.importance}`;
    imp.title = f.importance;
    row.appendChild(imp);
  }

  const prop = document.createElement('span');
  prop.className = 'finding-property';
  prop.textContent = camelToKebab(f.property);
  row.appendChild(prop);

  const value = document.createElement('span');
  value.className = 'finding-value';
  if (f.kind === 'color' && f.value && (f.value.startsWith('#') || f.value.startsWith('rgb'))) {
    const swatch = document.createElement('span');
    swatch.className = 'finding-color-swatch';
    swatch.style.background = f.value;
    value.appendChild(swatch);
  }
  value.appendChild(document.createTextNode(f.value));
  row.appendChild(value);

  const count = document.createElement('span');
  count.className = 'finding-count';
  count.textContent = `×${f.count}`;
  row.appendChild(count);

  // Highlight-on-page button (target icon)
  if (f.exampleSelectors && f.exampleSelectors.length) {
    const hlBtn = document.createElement('button');
    hlBtn.className = 'finding-hl-btn' + (isHighlighted ? ' finding-hl-btn--active' : '');
    hlBtn.textContent = '⊙';
    hlBtn.title = isHighlighted ? 'Remove highlight from page' : 'Highlight on page';
    hlBtn.setAttribute('aria-label', hlBtn.title);
    hlBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFindingHighlight(f, key);
    });
    row.appendChild(hlBtn);
  }

  li.appendChild(row);

  // Detail panel
  const detail = document.createElement('div');
  detail.className = 'finding-detail';

  if (f.tokens && f.tokens.length) {
    const tokensRow = document.createElement('div');
    tokensRow.className = 'finding-detail-row';
    const label = f.status === 'ambiguous' ? `${f.tokens.length} tokens match` : 'tokens';
    tokensRow.innerHTML = `<span class="finding-detail-key">${escapeHtml(label)}</span><span class="finding-detail-tokens">${escapeHtml(f.tokens.join(', '))}</span>`;
    detail.appendChild(tokensRow);
  }

  if (f.status === 'ambiguous') {
    const hint = document.createElement('div');
    hint.className = 'finding-detail-row finding-detail-hint';
    hint.textContent = 'Pick the semantically correct token and bind explicitly.';
    detail.appendChild(hint);
  }

  if (f.exampleSelectors && f.exampleSelectors.length) {
    const selectorsRow = document.createElement('div');
    selectorsRow.className = 'finding-detail-row';
    selectorsRow.innerHTML = `<span class="finding-detail-key">examples</span>`;
    for (const sel of f.exampleSelectors) {
      const s = document.createElement('span');
      s.className = 'finding-detail-selector';
      s.textContent = sel;
      selectorsRow.appendChild(s);
    }
    detail.appendChild(selectorsRow);
  }

  li.appendChild(detail);

  const toggle = () => li.toggleAttribute('open');
  li.addEventListener('click', toggle);
  li.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
  });

  return li;
}

// ---------------------------------------------------------------------------
// Multi-select highlight
// ---------------------------------------------------------------------------
async function toggleFindingHighlight(finding, key) {
  if (state.selectedFindings.has(key)) {
    state.selectedFindings.delete(key);
  } else {
    state.selectedFindings.set(key, finding);
  }
  await syncHighlightsToPage();
  updateExportScopeButton();
  renderFindings();
}

async function syncHighlightsToPage() {
  // Always clear first
  await chrome.runtime.sendMessage({ type: 'HIGHLIGHT_OFF' });
  // Then re-apply all selected
  if (state.selectedFindings.size > 0) {
    await chrome.runtime.sendMessage({
      type: 'HIGHLIGHT_ON',
      findings: Array.from(state.selectedFindings.values())
    });
  }
}

async function clearHighlight() {
  if (state.selectedFindings.size) {
    state.selectedFindings.clear();
    await chrome.runtime.sendMessage({ type: 'HIGHLIGHT_OFF' });
    updateExportScopeButton();
  }
}

// ---------------------------------------------------------------------------
// Export scope
// ---------------------------------------------------------------------------
function toggleExportScope() {
  if (state.selectedFindings.size > 0) {
    // Clear pins → fall to VISIBLE
    clearHighlight();
    state.exportFiltered = true;
  } else {
    // Toggle VISIBLE ↔ ALL
    state.exportFiltered = !state.exportFiltered;
  }
  updateExportScopeButton();
  renderFindings();
}

function updateExportScopeButton() {
  const n = state.selectedFindings.size;
  if (n > 0) {
    els.btnExportScope.textContent = `${n} PINNED`;
    els.btnExportScope.classList.add('btn-scope--active');
    els.btnExportScope.title = `Exporting ${n} pinned finding${n > 1 ? 's' : ''} — click to clear`;
  } else if (state.exportFiltered) {
    els.btnExportScope.textContent = 'VISIBLE';
    els.btnExportScope.classList.add('btn-scope--active');
    els.btnExportScope.title = 'Exporting visible findings — click for full report';
  } else {
    els.btnExportScope.textContent = 'ALL';
    els.btnExportScope.classList.remove('btn-scope--active');
    els.btnExportScope.title = 'Exporting full report — click to scope to visible';
  }
}

function getVisibleFindings() {
  const r = state.report;
  if (!r) return [];
  const bucket = r[state.activeBucket] || [];
  const { filter, kindFilter, importanceFilter } = state;
  return bucket.filter((f) => {
    if (kindFilter && f.kind !== kindFilter) return false;
    if (importanceFilter && f.importance && f.importance !== importanceFilter) return false;
    if (filter) {
      const haystack = [f.property, f.value, f.kind, ...(f.tokens || []), ...(f.exampleSelectors || [])]
        .join(' ').toLowerCase();
      if (!haystack.includes(filter)) return false;
    }
    return true;
  });
}

function getExportData() {
  const r = state.report;
  if (!r) return null;

  // Priority 1: pinned findings
  if (state.selectedFindings.size > 0) {
    const pinned = Array.from(state.selectedFindings.values());
    return {
      meta: { ...r.meta, exportScope: { mode: 'pinned', count: pinned.length } },
      findings: pinned
    };
  }

  // Priority 2: visible (active tab + filters)
  if (state.exportFiltered) {
    const visible = getVisibleFindings();
    return {
      meta: {
        ...r.meta,
        exportScope: {
          mode: 'visible',
          bucket: state.activeBucket,
          kindFilter: state.kindFilter || null,
          importanceFilter: state.importanceFilter || null,
          count: visible.length
        }
      },
      findings: visible
    };
  }

  // Priority 3: full report
  return r;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
function camelToKebab(s) {
  return s.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
async function copyReport() {
  const data = getExportData();
  if (!data) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
    flashButton(els.btnCopy, 'COPIED ✓');
  } catch {
    flashButton(els.btnCopy, 'FAILED');
  }
}

function downloadReport() {
  const data = getExportData();
  if (!data) return;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const safe = (state.report.meta.title || 'page').replace(/[^a-z0-9]+/gi, '-').slice(0, 40);
  const scope = state.exportFiltered ? '-filtered' : '';
  a.download = `ds-audit-${safe}${scope}-${Date.now()}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 0);
  flashButton(els.btnDownload, 'SAVED ✓');
}

function flashButton(btn, text) {
  const original = btn.textContent;
  btn.textContent = text;
  setTimeout(() => { btn.textContent = original; }, 1200);
}
