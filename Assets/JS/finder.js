// Finder UI Module
// - Renders a macOS-like Finder with collapsible sidebar tree
// - Uses data-* attributes; no global IDs required
(function () {
  function $(sel, root = document) { return root.querySelector(sel); }
  function $all(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }

  function parseModel(root) {
    const script = root.querySelector('script[type="application/json"][data-model="finder"]');
    if (!script) return { roots: [] };
    try { return JSON.parse(script.textContent) || { roots: [] }; }
    catch { return { roots: [] }; }
  }

  function renderTree(container, nodes, level = 1) {
    nodes.forEach((node) => {
      const li = document.createElement('li');
      li.setAttribute('role', 'treeitem');
      li.setAttribute('aria-level', String(level));
      li.setAttribute('aria-expanded', node.children?.length ? 'false' : 'false');
      li.setAttribute('tabindex', '-1');
      li.dataset.id = node.id || '';

      // caret, label, badge
      const caret = document.createElement('span');
      caret.className = 'caret';
      caret.setAttribute('aria-hidden', 'true');
      caret.dataset.open = 'false';

      const label = document.createElement('button');
      label.type = 'button';
      label.textContent = node.name || 'Untitled';
      label.setAttribute('aria-label', node.name || 'Untitled');
      label.style.textAlign = 'left';
      label.style.background = 'none';
      label.style.border = '0';

      li.appendChild(caret);
      li.appendChild(label);

      // children container
      if (node.children && node.children.length) {
        const group = document.createElement('ul');
        group.setAttribute('role', 'group');
        group.hidden = true;
        renderTree(group, node.children, level + 1);
        li.appendChild(group);
      }

      container.appendChild(li);
    });
  }

  function setSelected(item, treeRoot) {
    $all('[role="treeitem"][aria-selected="true"]', treeRoot).forEach((el) => el.setAttribute('aria-selected', 'false'));
    if (item) item.setAttribute('aria-selected', 'true');
    if (item) item.focus();
  }

  function toggleItem(item, open) {
    const hasChildren = !!item.querySelector(':scope > [role="group"]');
    if (!hasChildren) return;
    const group = item.querySelector(':scope > [role="group"]');
    const caret = item.querySelector(':scope > .caret');
    const expanded = open != null ? !!open : item.getAttribute('aria-expanded') !== 'true';
    item.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (group) group.hidden = !expanded;
    if (caret) caret.dataset.open = expanded ? 'true' : 'false';
  }

  function treeKeydown(e, treeRoot) {
    const current = document.activeElement?.closest('[role="treeitem"]');
    if (!current || !treeRoot.contains(current)) return;
    const items = $all('[role="treeitem"]', treeRoot);
    const idx = items.indexOf(current);
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); if (idx < items.length - 1) items[idx + 1].focus(); break;
      case 'ArrowUp': e.preventDefault(); if (idx > 0) items[idx - 1].focus(); break;
      case 'ArrowRight': e.preventDefault(); toggleItem(current, true); break;
      case 'ArrowLeft': e.preventDefault(); toggleItem(current, false); break;
      case 'Enter':
      case ' ': e.preventDefault(); setSelected(current, treeRoot); current.click(); break;
      default: break;
    }
  }

  function renderCards(grid, folderName) {
    grid.innerHTML = '';
    const count = 18;
    for (let i = 0; i < count; i++) {
      const card = document.createElement('article');
      card.setAttribute('data-card', '');
      card.setAttribute('role', 'row');
      const thumb = document.createElement('div');
      thumb.setAttribute('data-card-thumb', '');
      const title = document.createElement('h3');
      title.setAttribute('data-card-title', '');
      title.textContent = `${folderName || 'Collection'} · Album ${i + 1}`;
      const meta = document.createElement('div');
      meta.setAttribute('data-card-meta', '');
      meta.textContent = `${Math.floor(Math.random()*50)+10} cards`;
      card.appendChild(thumb); card.appendChild(title); card.appendChild(meta);
      grid.appendChild(card);
    }
    grid.setAttribute('aria-rowcount', String(count));
  }

  function init(root) {
    const model = parseModel(root);
    const tree = $('[data-tree]', root);
    renderTree(tree, model.roots || []);

    // Focus first item
    const first = tree.querySelector('[role="treeitem"]');
    if (first) first.setAttribute('tabindex', '0');

    // Interactions
    tree.addEventListener('keydown', (e) => treeKeydown(e, tree));
    tree.addEventListener('click', (e) => {
      const item = e.target.closest('[role="treeitem"]');
      if (!item) return;
      setSelected(item, tree);
      const hasChildren = !!item.querySelector(':scope > [role="group"]');
      if (hasChildren && (e.target.matches('.caret') || e.target.tagName === 'BUTTON')) {
        toggleItem(item);
      }
      const name = item.querySelector('button')?.textContent?.trim() || 'Folder';
      $('[data-section-title]', root).textContent = name;
      $('[data-breadcrumb]', root).textContent = name;
      renderCards($('[data-content]', root), name);
      $('[data-statusbar]', root).textContent = `${$all('[data-card]', root).length} items`;
    });

    $('[data-action="toggle-sidebar"]', root)?.addEventListener('click', (e) => {
      const pressed = e.currentTarget.getAttribute('aria-pressed') === 'true';
      e.currentTarget.setAttribute('aria-pressed', String(!pressed));
      const collapsed = root.getAttribute('data-sidebar-collapsed') === 'true';
      root.setAttribute('data-sidebar-collapsed', String(!collapsed));
    });

    // Initial render
    renderCards($('[data-content]', root), 'All Items');
    $('[data-statusbar]', root).textContent = `${$all('[data-card]', root).length} items`;
  }

  function boot() {
    $all('[data-finder]').forEach(init);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

