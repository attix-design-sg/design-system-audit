# Design System Audit — v0.4

Chrome extension that audits any page against your design tokens. Takes a
`tokens.css` file (with `:root` + `[data-theme="dark"]` blocks and `var()`
references) or a flat JSON and produces a deduplicated report you can paste
into an LLM to drive fixes.

## Install

1. Unzip this folder somewhere permanent (the extension loads from disk, so
   don't put it in Downloads where you might clean it up).
2. Open `chrome://extensions`
3. Toggle **Developer mode** on (top right)
4. Click **Load unpacked** and select the folder
5. Pin the extension to the toolbar

## First run with tradealgo-tokens.css

1. Click the toolbar icon, then the ⚙ icon to open the options page (or go
   to `chrome://extensions` and click **Details → Extension options**).
2. Click **+ NEW PROJECT** in the top right.
3. Name it `TradeAlgo`.
4. Stay on the default **UPLOAD CSS** tab and click the dashed drop-zone to
   choose your `tradealgo-tokens.css` file.
5. You should see a green success message like:
   ```
   Parsed tradealgo-tokens.css:
     255 light theme tokens
     265 dark theme tokens
     78 semantic  •  79 primitive  •  108 typography
   ```
6. Click the **PREVIEW** tab and toggle between LIGHT and DARK to sanity-check
   the tokens. Semantic tokens appear first, primitives are faded at 60%
   opacity.
7. Click **SAVE**.

## Run the audit on the sandbox page

1. Open `https://tradealgo-ws-sandbox.vercel.app/products/wealth-series` in a
   new tab.
2. Click the extension icon (or press **Cmd+Shift+A** on Mac / **Ctrl+Shift+A**
   on Windows).
3. Make sure **TradeAlgo** is selected in the project dropdown.
4. Click **RUN AUDIT**.

The popup's meta panel will show `TradeAlgo · light` (or `· dark` depending
on what theme the page is in — detected automatically from the
`<html data-theme>` attribute, or class names, or `prefers-color-scheme`).

Findings appear in three buckets:
- **MISMATCH** — a CSS value on the page that no token in your active theme
  produces. This is drift.
- **AMBIGUOUS** — the value matches multiple tokens and v0.4's semantic-first
  filter couldn't narrow it to one. For example, if `#ffffff` is used as
  `--color-bg-default`, `--color-bg-paper`, and `--color-primary-contrast`
  all at once, you'll get one ambiguous row listing all three as candidates.
- **MATCH** — the value matches exactly one token. No action needed; shown
  so you can see coverage.

Click any finding to expand it and see up to 5 example selectors. Use
**COPY JSON** or **DOWNLOAD .JSON** to ship the full report into your AI
coding tool.

## Token layers (how v0.4 handles your 3-layer system)

Your `tradealgo-tokens.css` has three layers:
- **Layer 1 primitives**: `--color-blue-700`, `--color-navy-800`, etc.
- **Layer 2 semantics**: `--color-primary-main`, `--color-text-secondary`, etc.
- **Layer 3 typography**: `--font-size-base`, `--type-h1-weight`, etc.

The parser auto-classifies each token by its name:
- Tokens matching `--color-<palette>-<step>` where palette is a known scale
  name (blue, navy, grey, teal, green, etc.) are **primitives**
- Tokens matching `--color-(common|status)-*` are also primitives
- Tokens matching `--font-*` or `--type-*` are **typography**
- Everything else under `--color-*` is **semantic**

When a page value matches multiple tokens, the audit **prefers semantic over
primitive**. So `#007BFF` (which is both `--color-blue-700` and
`--color-primary-main` in your file) will be reported as a match for
`--color-primary-main` — the token your app code should actually be using.
Primitives are only suggested when no semantic token matches the value.

## Theme detection

On each run, the extension looks at the live page in this order:
1. `document.documentElement.getAttribute('data-theme')` — the convention in
   your `tokens.css`
2. `document.body.getAttribute('data-theme')` — some sites set it there
3. Class names on `<html>` matching `dark` / `theme-dark` / `light` / `theme-light`
4. `window.matchMedia('(prefers-color-scheme: dark)')`
5. Falls back to `light`

Whichever theme is detected is the only one used for matching on that run.
If you want to audit both themes, run the extension once in each.

## Known limits

- **No Delta-E colour distance.** `#1a1a2e` and `#1b1b2f` still flag as
  different. Exact matches only.
- **em is approximated as rem.** True contextual `em` resolution would need
  per-element parent lookups and would slow scans. Your file only uses rem
  for sizes, so this shouldn't bite.
- **@media blocks are ignored by the parser.** Your tokens file has a
  `@media (max-width: 599px)` block overriding h3/h4/h5 sizes for mobile;
  the parser currently only reads top-level `:root` and `[data-theme]`
  blocks. Mobile overrides are not in the project. If this matters to your
  audit, run the extension at desktop widths, or shout and I'll add media
  query handling in v0.5.
- **Closed shadow roots are invisible.** Count appears in
  `meta.stats.closedShadowRootsSkipped`.
- **Cross-origin iframes are skipped** (browser security). Count appears in
  `meta.stats.crossOriginFramesSkipped`.

## What changed from v0.3

- **CSS file upload** via a standalone parser that handles `:root` blocks,
  `[data-theme="dark"]` overrides, `var()` references (with fallback values),
  comment stripping, and nested parens in values.
- **Theme-aware audit.** Each project stores both light and dark theme
  token values; the content script detects which theme the page is in and
  uses only that theme's tokens.
- **Layer classification and semantic-first matching.** Tokens are bucketed
  into primitive / semantic / typography; when multiple tokens match a value,
  semantics win.
- **Preview page shows both themes** with a toggle, primitives faded, and a
  summary strip showing counts per layer.
- **v0.3 → v0.4 migration** is automatic on first load — any project from
  the old version gets upgraded without losing data.
- **Extra properties checked:** letter-spacing (for `--type-*-ls` tokens),
  line-height normalisation (unitless values collapse to canonical form).

## File layout

```
manifest.json           MV3 manifest
background.js           Service worker — toolbar/shortcut → injects content.js
content.js              The audit — runs in the page, reads tokens from
                        window.__dsAuditProject, detects theme, builds a
                        value→token index for the active theme, walks DOM
                        (incl. same-origin iframes + open shadow roots),
                        deduplicates, posts back to background.
popup/
  popup.html/css/js     Toolbar popup: run button, totals, filterable list
options/
  options.html/css/js   Token project CRUD
  css-parser.js         Standalone CSS → { themes, layers } parser
README.md               This file
```

## Sending the report to an LLM

Download the JSON from the popup and paste it into your AI coding tool with
a prompt like:

> Here is a design system audit report from my site. The `mismatches` array
> lists CSS values that don't match any token in the active theme
> (`meta.activeTheme`). For each mismatch:
>
> 1. Suggest the most likely correct token, preferring semantic over
>    primitive where possible.
> 2. Use `exampleSelectors` to narrow down which components are affected.
> 3. Group findings into probable root causes — if three different spacing
>    mismatches all come from the same component family, say so.
> 4. Output a checklist of codemods (file path + find/replace) I can run.
>
> [paste report JSON]
