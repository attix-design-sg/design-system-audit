// Background service worker (v0.5).
// Responsibilities:
//  1. Inject the audit content script on demand.
//  2. Pass the active token project into the page.
//  3. Receive the finished report and stash in session storage.
//  4. Handle page highlight on/off for redlining mismatches.

const STORAGE_KEYS = {
  PROJECTS: 'ds_audit_projects',
  ACTIVE_PROJECT_ID: 'ds_audit_active_project_id',
  LAST_REPORT: 'ds_audit_last_report'
};

async function getActiveProject() {
  const data = await chrome.storage.local.get([STORAGE_KEYS.PROJECTS, STORAGE_KEYS.ACTIVE_PROJECT_ID]);
  const projects = data[STORAGE_KEYS.PROJECTS] || [];
  const activeId = data[STORAGE_KEYS.ACTIVE_PROJECT_ID];
  if (!projects.length) return null;
  return projects.find((p) => p.id === activeId) || projects[0];
}

async function runAuditOnTab(tab) {
  if (!tab || !tab.id) return { ok: false, error: 'No active tab.' };

  const project = await getActiveProject();
  if (!project) {
    return {
      ok: false,
      error: 'No token project configured. Open the extension options to add one.'
    };
  }

  await chrome.storage.session.remove(STORAGE_KEYS.LAST_REPORT);

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: false },
      func: (proj) => {
        window.__dsAuditProject = proj;
      },
      args: [project]
    });

    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ['content.js']
    });

    return { ok: true };
  } catch (err) {
    console.error('[DS Audit] Injection failed:', err);
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

// ---------------------------------------------------------------------------
// Page highlight — inject/remove redline outlines
// ---------------------------------------------------------------------------
async function highlightOn(tab, findings) {
  if (!tab || !tab.id) return { ok: false };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: false },
      func: (findings) => {
        // Remove any previous highlights first
        document.getElementById('ds-audit-hl-style')?.remove();
        document.querySelectorAll('[data-ds-hl]').forEach(el => {
          delete el.dataset.dsHl;
        });

        // Inject highlight stylesheet
        const style = document.createElement('style');
        style.id = 'ds-audit-hl-style';
        style.textContent = `
          [data-ds-hl="high"] {
            outline: 3px solid #ff5a5a !important;
            outline-offset: 2px !important;
          }
          [data-ds-hl="medium"] {
            outline: 2px dashed #ffa63a !important;
            outline-offset: 2px !important;
          }
          [data-ds-hl="low"] {
            outline: 1px dotted #999 !important;
            outline-offset: 2px !important;
          }
          [data-ds-hl]::before {
            position: absolute;
            z-index: 2147483647;
            font-size: 9px;
            font-family: monospace;
            padding: 1px 4px;
            line-height: 1.3;
            pointer-events: none;
            white-space: nowrap;
          }
          [data-ds-hl="high"]::before {
            content: attr(data-ds-hl-label);
            background: #ff5a5a;
            color: #fff;
          }
          [data-ds-hl="medium"]::before {
            content: attr(data-ds-hl-label);
            background: #ffa63a;
            color: #000;
          }
        `;
        document.head.appendChild(style);

        // Apply highlights to elements matching the finding selectors
        const rank = { high: 3, medium: 2, low: 1 };
        let count = 0;

        for (const f of findings) {
          const imp = f.importance || 'medium';
          const label = `${f.property}: ${f.value}`;
          for (const sel of (f.exampleSelectors || [])) {
            try {
              const elements = document.querySelectorAll(sel);
              for (const el of elements) {
                const current = el.dataset.dsHl;
                if (!current || (rank[imp] || 0) > (rank[current] || 0)) {
                  el.dataset.dsHl = imp;
                  el.dataset.dsHlLabel = label;
                  // Ensure position context for the ::before pseudo-element
                  const pos = getComputedStyle(el).position;
                  if (pos === 'static') {
                    el.style.position = 'relative';
                    el.dataset.dsHlResetPos = '1';
                  }
                  count++;
                }
              }
            } catch {
              // Invalid selector, skip
            }
          }
        }
        return count;
      },
      args: [findings]
    });
    return { ok: true, count: results?.[0]?.result || 0 };
  } catch (err) {
    console.error('[DS Audit] Highlight injection failed:', err);
    return { ok: false };
  }
}

async function highlightOff(tab) {
  if (!tab || !tab.id) return { ok: false };
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: false },
      func: () => {
        document.getElementById('ds-audit-hl-style')?.remove();
        document.querySelectorAll('[data-ds-hl]').forEach(el => {
          delete el.dataset.dsHl;
          delete el.dataset.dsHlLabel;
          if (el.dataset.dsHlResetPos) {
            el.style.position = '';
            delete el.dataset.dsHlResetPos;
          }
        });
      }
    });
    return { ok: true };
  } catch (err) {
    console.error('[DS Audit] Highlight removal failed:', err);
    return { ok: false };
  }
}

// ---------------------------------------------------------------------------
// Event listeners
// ---------------------------------------------------------------------------
chrome.action.onClicked.addListener(runAuditOnTab);

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'run-audit') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await runAuditOnTab(tab);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'RUN_AUDIT') {
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const result = await runAuditOnTab(tab);
      sendResponse(result);
    })();
    return true;
  }

  if (msg && msg.type === 'AUDIT_REPORT') {
    chrome.storage.session.set({ [STORAGE_KEYS.LAST_REPORT]: msg.report }).then(() => {
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg && msg.type === 'HIGHLIGHT_ON') {
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const result = await highlightOn(tab, msg.findings);
      sendResponse(result);
    })();
    return true;
  }

  if (msg && msg.type === 'HIGHLIGHT_OFF') {
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const result = await highlightOff(tab);
      sendResponse(result);
    })();
    return true;
  }

  return false;
});
