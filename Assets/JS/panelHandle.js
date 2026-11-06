// propertiesHandle.js — resilient, SPA-safe panel controller
// - Uses event delegation (no stale listeners after DOM swaps)
// - Supports multiple handles and panels
// - Matches handles to panels via [data-handle-for] or [aria-controls] (id ref)
//   and falls back to nearest panel in the same workspace
// - Exposes a small API on window.PropertiesPanels

(function () {
  'use strict';

  // Root under which workspaces are injected
  const ROOT = document.getElementById('workspace') || document;

  // What counts as a handle
  const HANDLE_SELECTOR = '[data-handle-for], [aria-controls], #panelHandle, .panel-handle';
  const PANEL_SELECTOR = '.panel';

  // Workspace wrappers to improve local resolution when no explicit target is provided
  // sample: 
  // '.identifire-workspace',
  const WORKSPACE_SELECTORS = [
    '.collection-workspace',
    '.cinter-workspace',
    '.craftmaster-workspace',
    '.mosaic-workspace',
    '.identifire-workspace',
    '.forge-workspace',
    '.cinter-workspace',
    '.research-workspace',
    '.lobby-workspace',
    '.template-workspace',
    '.universe-workspace',
    '.finder-workspace',
    '.threeD-workspace',
    '.html-workspace'
  ].join(',');

  function autoLinkHandles() {
    document.querySelectorAll(HANDLE_SELECTOR).forEach((h) => {
      if (h.getAttribute('aria-controls') || h.getAttribute('data-handle-for')) return;

      // Prefer a panel within the same workspace wrapper
      const scope = findNearestWorkspace(h) || ROOT;
      const panel = scope.querySelector(PANEL_SELECTOR) || ROOT.querySelector(PANEL_SELECTOR);

      if (panel && panel.id) {
        h.setAttribute('aria-controls', panel.id);
        // Initialize handle a11y to match current panel state
        const isOpen = !panel.classList.contains('closed');
        updateHandleState(h, isOpen);
      }
    });
  }

  function byId(id) {
    if (!id) return null;
    const clean = id.replace(/^#/, '');
    return document.getElementById(clean);
  }

  function findNearestWorkspace(el) {
    return el.closest(WORKSPACE_SELECTORS) || ROOT;
  }

  function resolvePanelFromHandle(handle) {
    // 1) Explicit mapping via aria-controls or data-handle-for
    const ref = handle.getAttribute('aria-controls') || handle.getAttribute('data-handle-for');
    if (ref) {
      const target = byId(ref);
      if (target && target.matches(PANEL_SELECTOR)) return target;
    }

    // 2) Fallback: nearest panel inside the same workspace wrapper
    const scope = findNearestWorkspace(handle) || ROOT;
    const nearest = scope.querySelector(PANEL_SELECTOR);
    if (nearest) return nearest;

    // 3) Last resort: any visible panel under ROOT
    return ROOT.querySelector(PANEL_SELECTOR);
  }

  function updateHandleState(handle, isOpen) {
    if (!handle) return;
    handle.setAttribute('aria-expanded', String(isOpen));
    handle.classList.toggle('closed', !isOpen); // keep .closed on the handle in sync
  }

  function setState(panel, handle, open) {
    const isOpen = open != null ? !!open : panel.classList.contains('closed');
    panel.classList.toggle('closed', !isOpen);

    // a11y hints
    panel.setAttribute('aria-hidden', String(!isOpen));

    if (handle) {
      // If a specific handle triggered this, sync that one
      updateHandleState(handle, isOpen);
    } else if (panel.id) {
      // Otherwise, sync all handles that reference this panel id
      const pid = panel.id;
      document.querySelectorAll(HANDLE_SELECTOR).forEach((h) => {
        const ref = h.getAttribute('aria-controls') || h.getAttribute('data-handle-for');
        if (!ref) return;
        const clean = ref.replace(/^#/, '');
        if (clean === pid) updateHandleState(h, isOpen);
      });
    }
  }

  function toggleFromHandle(handle) {
    const panel = resolvePanelFromHandle(handle);
    if (!panel) {
      console.warn('[PropertiesPanels] No panel found for handle:', handle);
      return;
    }
    const willOpen = panel.classList.contains('closed');
    setState(panel, handle, willOpen);
  }

  // Delegated click: works even after DOM replacements inside #properties
  document.addEventListener('click', (evt) => {
    const handle = evt.target.closest(HANDLE_SELECTOR);
    if (!handle) return;
    // Only respond to handles that are in DOM and not disabled
    if (handle.getAttribute('aria-disabled') === 'true' || handle.hasAttribute('disabled')) return;
    toggleFromHandle(handle);
  }, true);

  // Keyboard: Escape closes the nearest open panel in the same workspace
  document.addEventListener('keydown', (evt) => {
    if (evt.key !== 'Escape') return;
    const active = document.activeElement || ROOT;
    const scope = findNearestWorkspace(active) || ROOT;
    const openPanel = scope.querySelector(`${PANEL_SELECTOR}:not(.closed)`) || ROOT.querySelector(`${PANEL_SELECTOR}:not(.closed)`);
    if (openPanel) {
      setState(openPanel, null, false);
    }
  });

  // Public API for programmatic control
  const API = {
    open(target) {
      const panel = typeof target === 'string' ? byId(target) : target;
      if (!panel) return;
      setState(panel, null, true);
    },
    close(target) {
      const panel = typeof target === 'string' ? byId(target) : target;
      if (!panel) return;
      setState(panel, null, false);
    },
    toggle(target) {
      const panel = typeof target === 'string' ? byId(target) : target;
      if (!panel) return;
      const willOpen = panel.classList.contains('closed');
      setState(panel, null, willOpen);
    },
    // Pair a handle with a panel id at runtime (useful when injecting HTML)
    linkHandle(handle, panelId) {
      if (!handle || !panelId) return;
      handle.setAttribute('aria-controls', panelId.replace(/^#/, ''));
    }
  };

  Object.defineProperty(window, 'PropertiesPanels', {
    value: API,
    enumerable: false,
  });

  // Optional: initialize ARIA state for any pre-rendered panels
  function bootstrapAria() {
    const panels = document.querySelectorAll(PANEL_SELECTOR);
    panels.forEach((panel) => {
      const isClosed = panel.classList.contains('closed');
      panel.setAttribute('aria-hidden', String(isClosed));
    });
  }

  // MutationObserver to keep auto-linking handles after SPA swaps
  const mo = new MutationObserver(() => {
    autoLinkHandles();
  });
  mo.observe(ROOT, { childList: true, subtree: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { bootstrapAria(); autoLinkHandles(); });
  } else {
    bootstrapAria();
    autoLinkHandles();
  }
})();
