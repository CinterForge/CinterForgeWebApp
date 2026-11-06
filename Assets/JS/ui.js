// Generic UI behaviors for the design system (scoped under [data-ui])
// Features: menus, segmented controls, tabs, generic toggles
(function () {
  function $all(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }
  function on(type, sel, handler, root = document) {
    root.addEventListener(type, (e) => {
      const el = e.target.closest(sel);
      if (!el || !root.contains(el)) return;
      handler(e, el);
    });
  }

  // MENUS ------------------------------------------------------------
  function attachMenus(scope) {
    // Toggle by button with [data-menu-trigger][aria-controls]
    on('click', '[data-menu-trigger][aria-controls]', (e, btn) => {
      const id = btn.getAttribute('aria-controls');
      const menu = id ? document.getElementById(id) : null;
      if (!menu) return;
      const open = menu.hasAttribute('hidden') ? false : true;
      if (open) { closeMenu(menu, btn); } else { openMenu(menu, btn); }
    }, scope);

    // Close on escape and outside click
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      $all('[role="menu"][data-menu]:not([hidden])', scope).forEach((menu) => closeMenu(menu));
    });
    document.addEventListener('click', (e) => {
      const openMenus = $all('[role="menu"][data-menu]:not([hidden])', scope);
      if (!openMenus.length) return;
      const inside = e.target.closest('[role="menu"][data-menu], [data-menu-trigger]');
      if (!inside) openMenus.forEach((m) => closeMenu(m));
    });

    // Arrow navigation inside menu
    on('keydown', '[role="menu"][data-menu] [role="menuitem"]', (e, item) => {
      const menu = item.closest('[role="menu"][data-menu]');
      const items = $all('[role="menuitem"]', menu);
      const idx = items.indexOf(item);
      switch (e.key) {
        case 'ArrowDown': e.preventDefault(); if (idx < items.length - 1) items[idx + 1].focus(); break;
        case 'ArrowUp': e.preventDefault(); if (idx > 0) items[idx - 1].focus(); break;
        case 'Home': e.preventDefault(); if (items[0]) items[0].focus(); break;
        case 'End': e.preventDefault(); if (items.length) items[items.length - 1].focus(); break;
        case 'Enter': case ' ': menu.dispatchEvent(new CustomEvent('ui:menu-select', { detail: { item } })); break;
        default: break;
      }
    }, scope);
  }

  function openMenu(menu, trigger) {
    menu.hidden = false;
    // Basic positioning under trigger
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      Object.assign(menu.style, {
        position: 'fixed',
        left: `${Math.round(rect.left)}px`,
        top: `${Math.round(rect.bottom + 6)}px`,
        zIndex: 9999,
      });
      // Focus first item
      const first = menu.querySelector('[role="menuitem"]');
      if (first) first.focus();
    }
    trigger?.setAttribute('aria-expanded', 'true');
  }
  function closeMenu(menu, trigger) {
    menu.hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
  }

  // SEGMENTED CONTROLS ----------------------------------------------
  function attachSegmented(scope) {
    on('click', '[data-segmented] [data-segment]', (e, btn) => {
      const group = btn.closest('[data-segmented]');
      const multiple = group.getAttribute('data-multiple') === 'true';
      if (multiple) {
        const pressed = btn.getAttribute('aria-pressed') === 'true';
        btn.setAttribute('aria-pressed', String(!pressed));
      } else {
        $all('[data-segment]', group).forEach(b => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');
      }
      group.dispatchEvent(new CustomEvent('ui:segment-change', { detail: { button: btn, multiple } }));
    }, scope);
  }

  // TABS -------------------------------------------------------------
  function attachTabs(scope) {
    on('click', '[data-tabs] [role="tab"]', (e, tab) => activateTab(tab), scope);
    on('keydown', '[data-tabs] [role="tab"]', (e, tab) => {
      const list = tab.closest('[role="tablist"]');
      const tabs = $all('[role="tab"]', list);
      const idx = tabs.indexOf(tab);
      switch (e.key) {
        case 'ArrowRight': e.preventDefault(); if (idx < tabs.length - 1) tabs[idx + 1].focus(); break;
        case 'ArrowLeft': e.preventDefault(); if (idx > 0) tabs[idx - 1].focus(); break;
        case 'Home': e.preventDefault(); if (tabs[0]) tabs[0].focus(); break;
        case 'End': e.preventDefault(); if (tabs.length) tabs[tabs.length - 1].focus(); break;
        case 'Enter': case ' ': e.preventDefault(); activateTab(tab); break;
      }
    }, scope);
  }
  function activateTab(tab) {
    const list = tab.closest('[role="tablist"]');
    const tabs = $all('[role="tab"]', list);
    const root = list.closest('[data-tabs]');
    const id = tab.getAttribute('aria-controls');
    const panel = id ? root.querySelector(`#${CSS.escape(id)}`) : null;
    tabs.forEach(t => t.setAttribute('aria-selected', t === tab ? 'true' : 'false'));
    $all('[role="tabpanel"]', root).forEach(p => p.hidden = true);
    if (panel) panel.hidden = false;
  }

  // GENERIC TOGGLE ---------------------------------------------------
  function attachToggles(scope) {
    on('click', '[data-action="toggle"][data-target]', (e, btn) => {
      const sel = btn.getAttribute('data-target');
      if (!sel) return;
      const target = document.querySelector(sel);
      if (!target) return;
      const expanded = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!expanded));
      target.hidden = expanded ? true : false;
    }, scope);
  }

  function boot() {
    const scopes = $all('[data-ui]');
    scopes.forEach((root) => {
      attachMenus(root);
      attachSegmented(root);
      attachTabs(root);
      attachToggles(root);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

