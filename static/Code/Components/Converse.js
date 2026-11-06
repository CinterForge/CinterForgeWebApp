// Cinter.Converse.js
(function (Cinter) {
  const KEY = (workspace) => `converse:${workspace || 'global'}`;

  function init(root, workspace) {
    const state = load(KEY(workspace)) || { mode: 'docked' };
    applyState(root, state);
    bind(root, workspace);
  }

  function bind(root, workspace) {
    root.addEventListener('click', (e) => {
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (!act) return;
      if (act === 'converse-toggle-mode') toggleMode(root, workspace);
      if (act === 'converse-minimize') toggleMin(root, workspace);
      if (act === 'converse-close') root.hidden = true;
    });
    if (root.dataset.mode === 'floating') {
      enableDrag(root, workspace);
      enableResize(root, workspace);
      enableEsc(root);
      trapFocus(root);
    }
  }

  function toggleMode(root, workspace) {
    const mode = root.dataset.mode === 'floating' ? 'docked' : 'floating';
    root.dataset.mode = mode;
    persist(root, workspace);
    if (mode === 'floating') { enableDrag(root, workspace); enableResize(root, workspace); trapFocus(root); }
  }

  function persist(root, workspace) {
    const st = {
      mode: root.dataset.mode,
      x: getCSSVar(root, '--x'),
      y: getCSSVar(root, '--y'),
      w: getCSSVar(root, '--w'),
      h: getCSSVar(root, '--h'),
      minimized: root.dataset.minimized === '1'
    };
    localStorage.setItem(KEY(workspace), JSON.stringify(st));
  }

  // helpers: load/applyState/getCSSVar/setCSSVar/enableDrag/enableResize/trapFocus/enableEsc ...
  // (You know the drill; happy to drop in the full file when you’re ready.)
  Cinter.Cinter = Cinter.Cinter || {};
  Cinter.Cinter.Converse = { init, toggleMode };
})(window.Cinter || (window.Cinter = {}));