// assets/js/treePanel.js
(function () {
  function togglePanel(node, expand) {
    if (!node) return;
    const wantOpen = (typeof expand === 'boolean') ? expand : node.hasAttribute('hidden');
    node.toggleAttribute('hidden', !wantOpen);
    const parent = node.closest('[data-collapsible]');
    if (parent) parent.setAttribute('aria-expanded', String(wantOpen));
    const btn = parent ? parent.querySelector('.disclosure') : null;
    if (btn) btn.setAttribute('aria-expanded', String(wantOpen));
  }

  function findPanelFor(toggleEl) {
    const scope = toggleEl.closest('[data-collapsible="card"], [data-collapsible="row"]');
    if (!scope) return null;
    const which = toggleEl.getAttribute('data-toggle');
    if (which === 'card') return scope.querySelector('[data-panel="card"]');
    if (which === 'row') {
      let sib = scope.nextElementSibling;
      while (sib && !(sib.matches('.card__row-children') && sib.hasAttribute('data-panel')))
        sib = sib.nextElementSibling;
      return sib || null;
    }
    return null;
  }

  function clickHandler(e) {
    const toggle = e.target.closest('[data-toggle], .disclosure');
    if (!toggle) return;
    const panel = findPanelFor(toggle);
    togglePanel(panel);
  }

  function hoverHandler(e) {
    const row = e.target.closest('.card__row.has-children');
    if (!row) return;
    const enter = e.type === 'mouseenter';
    if (matchMedia('(hover:hover) and (pointer:fine)').matches) {
      const panel = findPanelFor(row.querySelector('[data-toggle="row"]'));
      if (panel) togglePanel(panel, enter);
    }
  }

  function init(root = document) {
    const trees = root.querySelectorAll('[data-type="tree"]');
    trees.forEach(tree => {
      tree.addEventListener('click', clickHandler);
      tree.addEventListener('mouseenter', hoverHandler, true);
      tree.addEventListener('mouseleave', hoverHandler, true);
    });
    const toggles = root.querySelectorAll('[data-toggle]');
    toggles.forEach(toggle => {
      toggle.setAttribute('aria-label', 'Toggle');
    });

  }

  window.TreePanel = { init };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => init());
  } else {
    init();
  }
})();