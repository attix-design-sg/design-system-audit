/**
 * CSS token parser.
 *
 * Parses a tokens.css file into a structured project:
 *
 *   {
 *     themes: {
 *       light: { '--color-primary-main': '#007BFF', ... },
 *       dark:  { '--color-primary-main': '#009EFF', ... }
 *     },
 *     layers: {
 *       '--color-primary-main': 'semantic',
 *       '--color-blue-700': 'primitive',
 *       ...
 *     }
 *   }
 *
 * Design choices:
 *   - Only walks top-level :root and [data-theme="..."] blocks. @media blocks
 *     and other nesting are ignored (best-effort; see TODO in tests).
 *   - var(...) references are resolved after parsing, using the same-theme
 *     values first and then falling back to :root (light).
 *   - Layer classification uses simple heuristics on the token name:
 *       primitive: matches /^--color-(blue|black|teal|green|navy|grey|...)-\d+$/
 *                  or /^--color-(common|status)-/
 *       semantic:  everything else under --color-*
 *       typography: --font-*, --type-*
 *     This is imperfect but matches the "primitives are scales, semantics
 *     are intents" convention almost every design system follows.
 */

/**
 * Strip C-style and line comments so they don't confuse the block parser.
 * Preserves line numbers only roughly; we don't expose line info anyway.
 */
function stripComments(css) {
  // Remove /* ... */ comments. Non-greedy, multi-line.
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Find all top-level blocks with a given selector. Returns an array of the
 * declaration bodies (the text between { and matching }). Uses brace
 * counting so nested blocks (though we don't have any here) wouldn't break it.
 *
 * NB: we match selectors loosely — `:root` also matches `:root, [data-theme="light"]`.
 */
function findBlocks(css, selectorTest) {
  const blocks = [];
  let i = 0;
  while (i < css.length) {
    // Find the next '{' that isn't inside a string.
    const braceIdx = css.indexOf('{', i);
    if (braceIdx === -1) break;
    const selector = css.slice(i, braceIdx).trim();
    // Find the matching closing brace.
    let depth = 1;
    let j = braceIdx + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') depth--;
      j++;
    }
    if (depth !== 0) break; // unbalanced; bail
    const body = css.slice(braceIdx + 1, j - 1);
    if (selectorTest(selector)) {
      blocks.push({ selector, body });
    }
    i = j;
  }
  return blocks;
}

/**
 * Parse a block body ("--foo: bar; --baz: qux;") into an ordered map of
 * declarations. Handles values that contain commas, parens, and quoted
 * strings. A declaration ends at a semicolon that's not inside parens or
 * quotes.
 */
function parseDeclarations(body) {
  const decls = {};
  let i = 0;
  const n = body.length;
  while (i < n) {
    // Skip whitespace.
    while (i < n && /\s/.test(body[i])) i++;
    if (i >= n) break;

    // Read property name up to ':'.
    const colonIdx = body.indexOf(':', i);
    if (colonIdx === -1) break;
    const prop = body.slice(i, colonIdx).trim();

    // Read value up to an unnested, unquoted ';'.
    let j = colonIdx + 1;
    let depth = 0;
    let quote = null;
    while (j < n) {
      const ch = body[j];
      if (quote) {
        if (ch === quote && body[j - 1] !== '\\') quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;
      } else if (ch === ';' && depth === 0) {
        break;
      }
      j++;
    }
    const value = body.slice(colonIdx + 1, j).trim();
    if (prop.startsWith('--') && value) {
      decls[prop] = value;
    }
    i = j + 1;
  }
  return decls;
}

/**
 * Resolve var(...) references in a value against a lookup table.
 * Handles var(--foo) and var(--foo, fallback). Does not handle nested
 * expressions inside the fallback position (rare in token files).
 * Iterates up to MAX_PASSES times to resolve chains.
 */
function resolveVars(value, lookup, maxPasses = 5) {
  let v = value;
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    v = v.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]*))?\)/g, (_, name, fallback) => {
      if (lookup[name] !== undefined) {
        changed = true;
        return lookup[name];
      }
      if (fallback !== undefined) {
        changed = true;
        return fallback.trim();
      }
      return _; // leave as-is; unresolved
    });
    if (!changed) break;
  }
  return v;
}

/**
 * Classify a token name into a layer: 'primitive', 'semantic', or 'typography'.
 *
 * Primitive colour tokens follow the pattern --color-<scale>-<step>, where
 * <scale> is a recognised palette name and <step> is a Material-style step
 * (50, 100...900, or a100/a200/a400/a700). Common/status colours are also
 * treated as primitives — they're fixed values that semantics may reference.
 *
 * Everything else under --color-* is treated as a semantic token. This
 * lines up with how tradealgo-tokens.css is structured: Layer 1 has
 * --color-blue-700 style names, Layer 2 has --color-primary-main style names.
 * Elevation tokens like --color-bg-paper-4 are treated as semantic because
 * their numeric suffix is an MD3 elevation level, not a palette step.
 */
// Known palette scale names. Extend as you encounter more.
const PRIMITIVE_SCALE_NAMES = new Set([
  'blue', 'black', 'teal', 'green', 'navy', 'grey', 'gray',
  'red', 'yellow', 'orange', 'purple', 'pink', 'indigo', 'cyan',
  'amber', 'lime', 'emerald', 'slate', 'zinc', 'neutral', 'stone',
  'pastel-pink'
]);

function classifyLayer(name) {
  // --color-<scale>-<step> where scale is a known palette and step is a
  // numeric or a-prefixed Material accent step.
  const paletteMatch = name.match(/^--color-([a-z]+(?:-[a-z]+)?)-(a?\d+)$/);
  if (paletteMatch && PRIMITIVE_SCALE_NAMES.has(paletteMatch[1])) return 'primitive';
  if (/^--color-(common|status)-/.test(name)) return 'primitive';
  if (/^--(font|type)-/.test(name)) return 'typography';
  if (/^--color-/.test(name)) return 'semantic';
  return 'other';
}

/**
 * Main entry point. Parse a CSS string into the structured project format.
 */
function parseTokensCss(cssText) {
  const css = stripComments(cssText);

  // Find all :root blocks — these are the base tokens, treated as "light".
  // A selector counts as :root if it contains the substring ':root'. This
  // catches both `:root` and `:root, [data-theme="light"]`.
  const rootBlocks = findBlocks(css, (sel) => /:root/.test(sel));
  const darkBlocks = findBlocks(css, (sel) => /\[data-theme\s*=\s*["']?dark["']?\]/.test(sel));

  // Merge all root blocks into a single light-mode map, in document order
  // so later declarations override earlier ones (CSS cascade).
  const light = {};
  for (const block of rootBlocks) {
    Object.assign(light, parseDeclarations(block.body));
  }

  // Dark mode: start from light and overlay dark overrides. This mirrors
  // how the cascade actually works at runtime — anything not overridden in
  // [data-theme="dark"] still resolves to the :root value.
  const dark = { ...light };
  for (const block of darkBlocks) {
    Object.assign(dark, parseDeclarations(block.body));
  }

  // Resolve var() references within each theme. Do light first (its own
  // lookup), then dark (against dark's lookup).
  const resolvedLight = {};
  for (const [k, v] of Object.entries(light)) {
    resolvedLight[k] = resolveVars(v, light);
  }
  const resolvedDark = {};
  for (const [k, v] of Object.entries(dark)) {
    resolvedDark[k] = resolveVars(v, dark);
  }

  // Build the layer map. A token's layer is the same across themes.
  const layers = {};
  const allNames = new Set([...Object.keys(resolvedLight), ...Object.keys(resolvedDark)]);
  for (const name of allNames) {
    layers[name] = classifyLayer(name);
  }

  return {
    themes: {
      light: resolvedLight,
      dark: resolvedDark
    },
    layers,
    stats: {
      tokensLight: Object.keys(resolvedLight).length,
      tokensDark: Object.keys(resolvedDark).length,
      primitives: Object.values(layers).filter((l) => l === 'primitive').length,
      semantics: Object.values(layers).filter((l) => l === 'semantic').length,
      typography: Object.values(layers).filter((l) => l === 'typography').length,
      other: Object.values(layers).filter((l) => l === 'other').length
    }
  };
}

// Export in both CommonJS (for Node tests) and as a global (for browser use
// via the options page). The browser side includes this file with a <script>
// tag, which defines window.parseTokensCss.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseTokensCss, classifyLayer, resolveVars, parseDeclarations };
} else if (typeof window !== 'undefined') {
  window.parseTokensCss = parseTokensCss;
}
