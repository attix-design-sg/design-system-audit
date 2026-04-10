/**
 * Design System Audit - content script (v0.5)
 *
 * Injected on demand by background.js. Reads the active token project from
 * window.__dsAuditProject, detects the page's current theme, builds a
 * layer-aware token index, scans the page, and posts a deduplicated report
 * back to the background script.
 *
 * v0.5 changes:
 *   - Filters noise: skips SVG internals, third-party charts, script/style tags
 *   - Skips browser-default values (gap:normal, transparent bg, invisible borders)
 *   - Kind-gating: skips property kinds with zero tokens (reports in meta.coverage)
 *   - Fixed font-family normalization (strips quotes for proper matching)
 *   - oklch/modern color format handling via DOM probe fallback
 *   - Line-height fuzzy matching (±1px tolerance for computed drift)
 *   - Importance classification on mismatches/ambiguous (high/medium/low)
 *   - meta.coverage and meta.filtered for transparency
 */
(() => {
  if (window.__dsAuditRunning) {
    console.warn('[DS Audit] Already running on this page, skipping.');
    return;
  }
  window.__dsAuditRunning = true;

  // ---------------------------------------------------------------------------
  // Project
  // ---------------------------------------------------------------------------
  const project = window.__dsAuditProject;
  if (!project) {
    console.error('[DS Audit] No project on window. Aborting.');
    window.__dsAuditRunning = false;
    return;
  }

  let themes;
  let layers;
  if (project.themes) {
    themes = project.themes;
    layers = project.layers || {};
  } else if (project.tokens) {
    themes = { light: project.tokens, dark: project.tokens };
    layers = {};
    for (const name of Object.keys(project.tokens)) {
      if (/^--color-(blue|black|teal|green|navy|grey|gray|red|yellow|orange|purple|pink|pastel-pink)-a?\d+$/.test(name)) {
        layers[name] = 'primitive';
      } else if (/^--color-(common|status)-/.test(name)) {
        layers[name] = 'primitive';
      } else if (/^--(font|type)-/.test(name)) {
        layers[name] = 'typography';
      } else if (/^--color-/.test(name)) {
        layers[name] = 'semantic';
      } else {
        layers[name] = 'other';
      }
    }
  } else {
    console.error('[DS Audit] Project has neither themes nor tokens. Aborting.');
    window.__dsAuditRunning = false;
    return;
  }

  const projectName = project.name || 'Untitled project';

  // ---------------------------------------------------------------------------
  // Theme detection
  // ---------------------------------------------------------------------------
  function detectTheme() {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') return attr;
    const bodyAttr = document.body && document.body.getAttribute('data-theme');
    if (bodyAttr === 'dark' || bodyAttr === 'light') return bodyAttr;
    const htmlClass = document.documentElement.className || '';
    if (/\b(dark|theme-dark)\b/.test(htmlClass)) return 'dark';
    if (/\b(light|theme-light)\b/.test(htmlClass)) return 'light';
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    return 'light';
  }

  const activeTheme = detectTheme();
  const activeTokens = themes[activeTheme] || themes.light || {};

  if (!Object.keys(activeTokens).length) {
    console.error('[DS Audit] No tokens for active theme. Aborting.');
    window.__dsAuditRunning = false;
    return;
  }

  // ---------------------------------------------------------------------------
  // Element filtering
  // ---------------------------------------------------------------------------
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'META', 'LINK',
    'BR', 'HR', 'OBJECT', 'EMBED', 'SLOT', 'BASE', 'COL',
    'PARAM', 'SOURCE', 'TRACK', 'WBR'
  ]);

  // Third-party chart/widget class/id patterns
  const THIRD_PARTY_PATTERNS = [
    /highcharts/i, /recharts/i, /chartjs/i, /apexcharts/i,
    /plotly/i, /victory-/i, /visx-/i, /nivo-/i
  ];

  function shouldSkipElement(el) {
    if (!el || !el.tagName) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    // Skip SVG internal elements (text, tspan, path, etc.) — their styles
    // are controlled by the charting library, not the design system.
    if (el.closest && el.closest('svg')) return true;
    // Skip canvas elements (chart renderers)
    if (el.tagName === 'CANVAS') return true;
    // Skip inside known third-party widget containers
    const testStr = ((typeof el.className === 'string' ? el.className : '') + ' ' + (el.id || '')).toLowerCase();
    if (THIRD_PARTY_PATTERNS.some(p => p.test(testStr))) return true;
    // Skip elements with a third-party ancestor (check up to 3 levels)
    let ancestor = el.parentElement;
    for (let i = 0; i < 3 && ancestor; i++) {
      const aStr = ((typeof ancestor.className === 'string' ? ancestor.className : '') + ' ' + (ancestor.id || '')).toLowerCase();
      if (THIRD_PARTY_PATTERNS.some(p => p.test(aStr))) return true;
      ancestor = ancestor.parentElement;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Property → token-kind mapping
  // ---------------------------------------------------------------------------
  const PROPERTY_TO_KIND = {
    color: 'color',
    backgroundColor: 'color',
    borderTopColor: 'color',
    borderRightColor: 'color',
    borderBottomColor: 'color',
    borderLeftColor: 'color',
    outlineColor: 'color',
    fontFamily: 'font-family',
    fontSize: 'font-size',
    fontWeight: 'font-weight',
    lineHeight: 'line-height',
    letterSpacing: 'letter-spacing',
    borderTopLeftRadius: 'radius',
    borderTopRightRadius: 'radius',
    borderBottomLeftRadius: 'radius',
    borderBottomRightRadius: 'radius',
    paddingTop: 'spacing',
    paddingRight: 'spacing',
    paddingBottom: 'spacing',
    paddingLeft: 'spacing',
    marginTop: 'spacing',
    marginRight: 'spacing',
    marginBottom: 'spacing',
    marginLeft: 'spacing',
    gap: 'spacing'
  };
  const PROPS_TO_CHECK = Object.keys(PROPERTY_TO_KIND);

  // Border-color properties (need special handling)
  const BORDER_COLOR_PROPS = new Set([
    'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor'
  ]);

  // Mapping from border-color prop to its width/style counterparts
  const BORDER_SIDE_MAP = {
    borderTopColor: { width: 'borderTopWidth', style: 'borderTopStyle' },
    borderRightColor: { width: 'borderRightWidth', style: 'borderRightStyle' },
    borderBottomColor: { width: 'borderBottomWidth', style: 'borderBottomStyle' },
    borderLeftColor: { width: 'borderLeftWidth', style: 'borderLeftStyle' }
  };

  // Values that are browser defaults / noise for each kind
  const SKIP_RAW_VALUES = {
    spacing: new Set(['normal', 'auto', 'none']),
    color: new Set(['transparent'])
  };

  // ---------------------------------------------------------------------------
  // Colour normalisation (with oklch/modern format fallback)
  // ---------------------------------------------------------------------------
  const _canvasCtx = (() => {
    try {
      return document.createElement('canvas').getContext('2d');
    } catch {
      return null;
    }
  })();

  // DOM-based fallback for modern color formats (oklch, oklab, lab, lch, etc.)
  let _colorProbe = null;
  function normaliseColorViaDom(color) {
    try {
      if (!_colorProbe) {
        _colorProbe = document.createElement('span');
        _colorProbe.style.cssText = 'display:none!important;position:absolute!important;';
        (document.body || document.documentElement).appendChild(_colorProbe);
      }
      _colorProbe.style.color = '';
      _colorProbe.style.color = color;
      if (!_colorProbe.style.color) return null;
      const computed = getComputedStyle(_colorProbe).color;
      if (!computed || computed === 'transparent') return null;
      // getComputedStyle returns rgb/rgba for in-gamut sRGB colors
      const m = computed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)/i);
      if (!m) return null;
      const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]);
      const a = m[4] === undefined ? 1 : Number(m[4]);
      if (a >= 0.999) {
        return ('#' + [r, g, b].map(n => n.toString(16).padStart(2, '0')).join('')).toLowerCase();
      }
      return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
    } catch {
      return null;
    }
  }

  function normaliseColor(color) {
    if (!color || !_canvasCtx) return null;
    const trimmed = color.toString().trim();
    if (!trimmed || trimmed === 'transparent' || trimmed === 'none') return null;
    // Skip rgba(0,0,0,0) — fully transparent, not a design decision
    if (/^rgba?\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/.test(trimmed)) return null;

    _canvasCtx.fillStyle = '#000000';
    const before = _canvasCtx.fillStyle;
    try {
      _canvasCtx.fillStyle = trimmed;
    } catch {
      return null;
    }
    const parsed = _canvasCtx.fillStyle;

    // Canvas didn't recognise the color and it's not actually black
    if (parsed === before && !/^#0{3,6}$|^rgba?\(0,\s*0,\s*0/i.test(trimmed)) {
      // Try DOM fallback for modern formats (oklch, etc.)
      return normaliseColorViaDom(trimmed);
    }

    if (parsed.startsWith('#')) return parsed.toLowerCase();

    const m = parsed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)/i);
    if (m) {
      const r = Number(m[1]);
      const g = Number(m[2]);
      const b = Number(m[3]);
      const a = m[4] === undefined ? 1 : Number(m[4]);
      if (a < 0.001) return null; // fully transparent
      if (a >= 0.999) {
        return ('#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')).toLowerCase();
      }
      return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
    }

    // Canvas returned a modern format (oklch, color(), etc.) — try DOM fallback
    return normaliseColorViaDom(parsed);
  }

  // ---------------------------------------------------------------------------
  // Length normalisation
  // ---------------------------------------------------------------------------
  const _rootFontSize = (() => {
    try {
      const v = parseFloat(getComputedStyle(document.documentElement).fontSize);
      return Number.isFinite(v) && v > 0 ? v : 16;
    } catch {
      return 16;
    }
  })();

  function normaliseLength(raw) {
    if (raw == null) return null;
    const value = String(raw).trim().toLowerCase();
    if (!value) return null;
    if (value === '0' || value === '0px' || value === '0rem' || value === '0em') return '0px';
    const m = value.match(/^(-?[\d.]+)(px|rem|em|%)?$/);
    if (!m) return value;
    const num = parseFloat(m[1]);
    const unit = m[2] || 'px';
    if (!Number.isFinite(num)) return value;
    let px;
    if (unit === 'px') px = num;
    else if (unit === 'rem') px = num * _rootFontSize;
    else if (unit === 'em') px = num * _rootFontSize;
    else return value;
    return `${Math.round(px * 100) / 100}px`;
  }

  function normaliseValue(kind, raw) {
    if (raw == null) return null;
    const value = String(raw).trim();
    if (!value) return null;
    if (kind === 'color') return normaliseColor(value);
    if (kind === 'font-family') return value.replace(/['"]/g, '').replace(/\s+/g, '').toLowerCase();
    if (kind === 'font-size' || kind === 'spacing' || kind === 'radius') {
      return normaliseLength(value);
    }
    // letter-spacing: "normal" is the computed form of 0
    if (kind === 'letter-spacing') {
      if (value.toLowerCase() === 'normal') return '0px';
      return normaliseLength(value);
    }
    if (kind === 'line-height') {
      if (/^[\d.]+$/.test(value)) return String(parseFloat(value));
      return normaliseLength(value);
    }
    return value.toLowerCase();
  }

  // ---------------------------------------------------------------------------
  // Token index
  // ---------------------------------------------------------------------------
  const tokenIndex = (() => {
    const idx = {};
    for (const [name, raw] of Object.entries(activeTokens)) {
      const lower = name.toLowerCase();
      let kind = null;
      if (lower.includes('color')) kind = 'color';
      else if (lower.includes('font-family')) kind = 'font-family';
      else if (lower.includes('font-size') || /--type-[a-z0-9-]+-size$/.test(lower)) kind = 'font-size';
      else if (lower.includes('font-weight') || /--type-[a-z0-9-]+-weight$/.test(lower)) kind = 'font-weight';
      else if (lower.includes('line-height') || /--type-[a-z0-9-]+-lh$/.test(lower)) kind = 'line-height';
      else if (lower.includes('letter-spacing') || /--type-[a-z0-9-]+-ls$/.test(lower)) kind = 'letter-spacing';
      else if (lower.includes('radius')) kind = 'radius';
      else if (lower.includes('spacing') || lower.includes('space') || lower.includes('gap')) {
        kind = 'spacing';
      }
      if (!kind) continue;
      const normalised = normaliseValue(kind, raw);
      if (!normalised) continue;
      if (!idx[kind]) idx[kind] = {};
      if (!idx[kind][normalised]) idx[kind][normalised] = [];
      idx[kind][normalised].push(name);
    }
    return idx;
  })();

  // ---------------------------------------------------------------------------
  // Relative-unit token index (em/rem values that need per-element resolution)
  // For letter-spacing and line-height, em values resolve relative to the
  // element's own font-size, not the root. We store these separately so we
  // can match them at scan time using the element's computed font-size.
  // ---------------------------------------------------------------------------
  const relativeTokens = (() => {
    const idx = {};
    for (const [name, raw] of Object.entries(activeTokens)) {
      const lower = name.toLowerCase();
      let kind = null;
      if (lower.includes('letter-spacing') || /--type-[a-z0-9-]+-ls$/.test(lower)) kind = 'letter-spacing';
      else if (lower.includes('line-height') || /--type-[a-z0-9-]+-lh$/.test(lower)) kind = 'line-height';
      if (!kind) continue;
      const val = String(raw).trim().toLowerCase();
      const m = val.match(/^(-?[\d.]+)(em|rem)$/);
      if (!m) continue;
      const num = parseFloat(m[1]);
      if (!Number.isFinite(num) || num === 0) continue;
      if (!idx[kind]) idx[kind] = [];
      idx[kind].push({ name, value: num, unit: m[2] });
    }
    return idx;
  })();

  // ---------------------------------------------------------------------------
  // Kind coverage — skip kinds with zero tokens
  // ---------------------------------------------------------------------------
  const ALL_KINDS = new Set(Object.values(PROPERTY_TO_KIND));
  const coverage = {};
  for (const kind of ALL_KINDS) {
    const count = tokenIndex[kind] ? Object.keys(tokenIndex[kind]).length : 0;
    coverage[kind] = { tokenCount: count, covered: count > 0 };
  }

  // Apply layer preference: semantic > typography > primitive > other.
  function applyLayerPreference(matchedNames) {
    if (!matchedNames.length) return { tokens: [], layer: null };
    const bucketed = { semantic: [], primitive: [], typography: [], other: [] };
    for (const name of matchedNames) {
      const layer = layers[name] || 'other';
      (bucketed[layer] || bucketed.other).push(name);
    }
    if (bucketed.semantic.length) return { tokens: bucketed.semantic, layer: 'semantic' };
    if (bucketed.typography.length) return { tokens: bucketed.typography, layer: 'typography' };
    if (bucketed.primitive.length) return { tokens: bucketed.primitive, layer: 'primitive' };
    return { tokens: bucketed.other, layer: 'other' };
  }

  // ---------------------------------------------------------------------------
  // Token lookup with per-element relative unit resolution
  // ---------------------------------------------------------------------------
  function lookupTokens(kind, normalised, elFontSize) {
    if (!tokenIndex[kind]) return [];
    // Exact match first
    if (tokenIndex[kind][normalised]) return tokenIndex[kind][normalised];

    const computedPx = parseFloat(normalised);
    const isPx = Number.isFinite(computedPx) && normalised.endsWith('px');
    const fontSize = Number.isFinite(elFontSize) && elFontSize > 0 ? elFontSize : _rootFontSize;

    // --- letter-spacing: resolve em/rem tokens against element font-size ---
    if (kind === 'letter-spacing' && isPx && relativeTokens['letter-spacing']) {
      for (const { name, value: emVal, unit } of relativeTokens['letter-spacing']) {
        const base = unit === 'rem' ? _rootFontSize : fontSize;
        const expectedPx = emVal * base;
        if (Math.abs(computedPx - expectedPx) <= 0.15) {
          return [name];
        }
      }
    }

    // --- line-height: fuzzy px match (±1px) + unitless→px resolution ---
    if (kind === 'line-height' && isPx) {
      // Fuzzy match against px-based tokens
      for (const [tokenVal, names] of Object.entries(tokenIndex[kind])) {
        const tokenPx = parseFloat(tokenVal);
        if (Number.isFinite(tokenPx) && tokenVal.endsWith('px') && Math.abs(computedPx - tokenPx) <= 1.0) {
          return names;
        }
      }
      // Resolve unitless line-height tokens: unitless × element font-size = px
      for (const [tokenVal, names] of Object.entries(tokenIndex[kind])) {
        const tokenUnitless = parseFloat(tokenVal);
        if (Number.isFinite(tokenUnitless) && !tokenVal.endsWith('px')) {
          const expectedPx = tokenUnitless * fontSize;
          if (Math.abs(computedPx - expectedPx) <= 1.0) {
            return names;
          }
        }
      }
      // Resolve em/rem line-height tokens
      if (relativeTokens['line-height']) {
        for (const { name, value: emVal, unit } of relativeTokens['line-height']) {
          const base = unit === 'rem' ? _rootFontSize : fontSize;
          const expectedPx = emVal * base;
          if (Math.abs(computedPx - expectedPx) <= 1.0) {
            return [name];
          }
        }
      }
    }

    return [];
  }

  // ---------------------------------------------------------------------------
  // Importance classification
  // ---------------------------------------------------------------------------
  function classifyImportance(kind, property) {
    // High: clearly visible design decisions
    if (kind === 'color' && (property === 'color' || property === 'backgroundColor')) return 'high';
    if (kind === 'font-size') return 'high';
    // Medium: noticeable but secondary
    if (kind === 'color') return 'medium'; // border/outline colors
    if (kind === 'font-weight') return 'medium';
    if (kind === 'letter-spacing') return 'medium';
    // Low: subtle, often framework-managed
    if (kind === 'line-height') return 'low';
    if (kind === 'spacing') return 'low';
    if (kind === 'radius') return 'low';
    if (kind === 'font-family') return 'low';
    return 'medium';
  }

  // ---------------------------------------------------------------------------
  // Selector building
  // ---------------------------------------------------------------------------
  const MAX_DEPTH = 4;
  function getSelector(el) {
    if (!(el instanceof Element)) return '';
    const parts = [];
    let current = el;
    let depth = 0;
    while (current && current.nodeType === Node.ELEMENT_NODE && depth < MAX_DEPTH) {
      let part = current.nodeName.toLowerCase();
      if (current.id) {
        parts.unshift(`${part}#${current.id}`);
        return parts.join(' > ');
      }
      if (current.classList && current.classList.length) {
        const stableClass = Array.from(current.classList).find((c) =>
          /^[a-zA-Z][a-zA-Z-]*$/.test(c)
        );
        if (stableClass) part += `.${stableClass}`;
      }
      parts.unshift(part);
      current = current.parentElement;
      depth++;
    }
    return parts.join(' > ');
  }

  // ---------------------------------------------------------------------------
  // Scanning
  // ---------------------------------------------------------------------------
  const stats = {
    elementsScanned: 0,
    elementsSkipped: 0,
    closedShadowRootsSkipped: 0,
    crossOriginFramesSkipped: 0
  };

  const filtered = {
    skippedElements: 0,
    skippedBrowserDefaults: 0,
    skippedUncoveredKinds: 0,
    skippedInvisibleBorders: 0,
    skippedTransparent: 0
  };

  function maybeCountClosedShadow(el) {
    if (
      el.tagName &&
      el.tagName.includes('-') &&
      !el.shadowRoot &&
      customElements &&
      customElements.get(el.tagName.toLowerCase())
    ) {
      stats.closedShadowRootsSkipped++;
    }
  }

  function isPropertyExplicitlySet(el, propName, ownStyle) {
    const cssName = propName.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
    if (el.style && el.style.getPropertyValue(cssName)) return true;
    const parent = el.parentElement;
    if (!parent) return true;
    try {
      const own = ownStyle[propName];
      const inherited = getComputedStyle(parent)[propName];
      return own !== inherited;
    } catch {
      return true;
    }
  }

  function isBorderVisible(style, prop) {
    const mapping = BORDER_SIDE_MAP[prop];
    if (!mapping) return true;
    const width = style[mapping.width];
    const borderStyle = style[mapping.style];
    return width !== '0px' && borderStyle !== 'none' && borderStyle !== 'hidden';
  }

  function scanRoot(root, framePath) {
    const localFindings = [];
    const elements = root.querySelectorAll('*');

    for (const el of elements) {
      stats.elementsScanned++;
      maybeCountClosedShadow(el);

      if (el.shadowRoot) {
        const childFindings = scanRoot(
          el.shadowRoot,
          `${framePath} » shadow(${el.tagName.toLowerCase()})`
        );
        localFindings.push(...childFindings);
      }

      // Skip non-auditable elements
      if (shouldSkipElement(el)) {
        filtered.skippedElements++;
        continue;
      }

      const style = getComputedStyle(el);
      for (const prop of PROPS_TO_CHECK) {
        const raw = style[prop];
        if (!raw) continue;

        const kind = PROPERTY_TO_KIND[prop];

        // Kind gating: skip kinds with no tokens defined
        if (!coverage[kind] || !coverage[kind].covered) {
          filtered.skippedUncoveredKinds++;
          continue;
        }

        // Skip browser-default values
        if (SKIP_RAW_VALUES[kind] && SKIP_RAW_VALUES[kind].has(raw.toLowerCase())) {
          filtered.skippedBrowserDefaults++;
          continue;
        }

        // Skip invisible borders (width:0 or style:none)
        if (BORDER_COLOR_PROPS.has(prop) && !isBorderVisible(style, prop)) {
          filtered.skippedInvisibleBorders++;
          continue;
        }

        if (!isPropertyExplicitlySet(el, prop, style)) continue;

        const normalised = normaliseValue(kind, raw);
        if (!normalised) {
          if (kind === 'color') filtered.skippedTransparent++;
          continue;
        }

        if (kind === 'spacing' && normalised === '0px') continue;
        if (kind === 'radius' && normalised === '0px') continue;

        // Fuzzy lookup — passes element font-size for em/rem token resolution
        const elFontSize = parseFloat(style.fontSize);
        const rawMatched = lookupTokens(kind, normalised, elFontSize);
        const { tokens: matched, layer: matchedLayer } = applyLayerPreference(rawMatched);

        let status;
        if (matched.length === 0) status = 'mismatch';
        else if (matched.length === 1) status = 'match';
        else status = 'ambiguous';

        const importance = status === 'match' ? null : classifyImportance(kind, prop);

        localFindings.push({
          frame: framePath,
          selector: getSelector(el),
          property: prop,
          kind,
          value: normalised,
          status,
          tokens: matched,
          layer: matchedLayer,
          importance
        });
      }
    }

    return localFindings;
  }

  function scanAllFrames() {
    let findings = scanRoot(document, 'main');
    const iframes = document.querySelectorAll('iframe');
    iframes.forEach((frame, idx) => {
      try {
        const frameDoc = frame.contentDocument;
        if (frameDoc) {
          findings = findings.concat(scanRoot(frameDoc, `iframe[${idx}]`));
        }
      } catch {
        stats.crossOriginFramesSkipped++;
      }
    });
    return findings;
  }

  // ---------------------------------------------------------------------------
  // Dedup + report
  // ---------------------------------------------------------------------------
  function dedupe(findings) {
    const byKey = new Map();
    for (const f of findings) {
      const key = [f.status, f.property, f.kind, f.value, (f.tokens || []).join('|')].join('::');
      if (!byKey.has(key)) {
        byKey.set(key, {
          status: f.status,
          property: f.property,
          kind: f.kind,
          value: f.value,
          tokens: f.tokens,
          layer: f.layer,
          importance: f.importance,
          count: 0,
          exampleSelectors: [],
          frames: new Set()
        });
      }
      const row = byKey.get(key);
      row.count++;
      if (row.exampleSelectors.length < 5) row.exampleSelectors.push(f.selector);
      row.frames.add(f.frame);
    }
    return Array.from(byKey.values()).map((row) => ({
      ...row,
      frames: Array.from(row.frames)
    }));
  }

  function buildReport(findings) {
    const deduped = dedupe(findings);
    const sortByCount = (a, b) => b.count - a.count;
    const mismatches = deduped.filter((f) => f.status === 'mismatch').sort(sortByCount);
    const ambiguous = deduped.filter((f) => f.status === 'ambiguous').sort(sortByCount);
    const matches = deduped.filter((f) => f.status === 'match').sort(sortByCount);
    return {
      meta: {
        generatedAt: new Date().toISOString(),
        url: location.href,
        title: document.title,
        projectName,
        activeTheme,
        rootFontSize: _rootFontSize,
        stats,
        filtered,
        coverage,
        totals: {
          uniqueMismatches: mismatches.length,
          uniqueAmbiguous: ambiguous.length,
          uniqueMatches: matches.length,
          rawFindings: findings.length
        }
      },
      mismatches,
      ambiguous,
      matches
    };
  }

  // ---------------------------------------------------------------------------
  // Run
  // ---------------------------------------------------------------------------
  try {
    const findings = scanAllFrames();
    const report = buildReport(findings);
    console.group(`[DS Audit] ${projectName} (${activeTheme})`);
    console.log('Meta:', report.meta);
    console.log(`Mismatches: ${report.mismatches.length}`);
    console.log(`Ambiguous:  ${report.ambiguous.length}`);
    console.log(`Matches:    ${report.matches.length}`);
    console.log(`Filtered:   ${Object.values(filtered).reduce((a, b) => a + b, 0)} findings suppressed`);
    console.log('Full report:', report);
    console.groupEnd();
    chrome.runtime.sendMessage({ type: 'AUDIT_REPORT', report });
  } catch (err) {
    console.error('[DS Audit] Failed:', err);
    chrome.runtime.sendMessage({
      type: 'AUDIT_REPORT',
      report: { error: String(err && err.message ? err.message : err) }
    });
  } finally {
    window.__dsAuditRunning = false;
    delete window.__dsAuditProject;
    // Clean up DOM probe
    if (_colorProbe && _colorProbe.parentNode) {
      _colorProbe.parentNode.removeChild(_colorProbe);
      _colorProbe = null;
    }
  }
})();
