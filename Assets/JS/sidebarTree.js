/* SidebarTree — robust controller for Hugo sidebar partials
   - Works with markup from layouts/partials/elements/sidebar.html + sidebarItem.html
   - No deps; event delegation friendly; ARIA + hidden kept in sync.
*/
(function () {
  const SELECTORS = {
    tree: '.sidebar[role="tree"]',
    item: '.sidebar-item',
    button: '.sidebar-item__disclosure',
    group: '.sidebar-item__group',
    link: '.sidebar-item__link'
  };

  class SidebarTree {
    constructor(root) {
      this.root = root; // <ul class="sidebar" role="tree">
      // Sync once on construct
      this.syncFromMarkup();

      // Delegated click for disclosure buttons
      document.addEventListener('click', (e) => {
        const btn = e.target.closest(SELECTORS.button);
        if (!btn || !this.root.contains(btn)) return;
        e.preventDefault();
        this.toggleByButton(btn);
      });

      // Keyboard interactions
      document.addEventListener('keydown', (e) => {
        // Only handle if the focused element is in this tree
        const target = document.activeElement;
        if (!target || !this.root.contains(target)) return;

        const btn = target.closest(SELECTORS.button);
        const rowLink = target.closest(SELECTORS.link);

        // Navigation keys apply when focus is on a button or a row link
        if (!btn && !rowLink) return;

        const currentItem = target.closest(SELECTORS.item);
        if (!currentItem) return;

        switch (e.key) {
          case 'Enter':
          case ' ':
            if (btn) {
              e.preventDefault();
              this.toggleByButton(btn);
            }
            break;
          case 'ArrowRight':
            e.preventDefault();
            this.expandItem(currentItem, true);
            break;
          case 'ArrowLeft':
            e.preventDefault();
            // If expanded, collapse; else move focus to parent item (if any)
            if (this.isExpanded(currentItem)) {
              this.expandItem(currentItem, false);
            } else {
              const parentItem = this.findParentItem(currentItem);
              if (parentItem) this.focusItem(parentItem);
            }
            break;
          case 'ArrowDown':
            e.preventDefault();
            this.focusNextItem(currentItem);
            break;
          case 'ArrowUp':
            e.preventDefault();
            this.focusPrevItem(currentItem);
            break;
          case 'Home':
            e.preventDefault();
            this.focusFirstItem();
            break;
          case 'End':
            e.preventDefault();
            this.focusLastItem();
            break;
          default:
            break;
        }
      });

      // Observe dynamic changes and re-sync lightweightly
      this.ensureObserver();
    }

    // ---- Public helpers -----------------------------------------------------

    syncFromMarkup() {
      // Ensure each collapsible item has consistent ARIA + hidden
      const items = this.root.querySelectorAll(SELECTORS.item);
      items.forEach((item) => {
        const btn = item.querySelector(SELECTORS.button);
        const group = document.getElementById(item.id + '__group') ||
                      item.querySelector(`#${CSS.escape(item.id)}__group`) ||
                      item.querySelector(SELECTORS.group);
        const expandedAttr = item.getAttribute('aria-expanded'); // may be null

        // If there's no group or button, clear aria-expanded on item
        if (!btn || !group) {
          item.removeAttribute('aria-expanded');
          return;
        }

        // Determine expanded state:
        // Prefer item's aria-expanded, else button's aria-expanded, else group.hidden
        let expanded = (expandedAttr === 'true');
        if (expandedAttr === null) {
          const btnState = btn.getAttribute('aria-expanded');
          if (btnState === 'true' || btnState === 'false') {
            expanded = btnState === 'true';
          } else {
            expanded = !group.hidden;
          }
        }

        // Apply consistently
        this.applyExpanded(item, btn, group, expanded);
      });

      // Ensure focusability: if no tabbable found, make first disclosure or link tabbable
      this.ensureTabbable();
    }

    toggleByButton(btn) {
      const item = btn.closest(SELECTORS.item);
      if (!item) return;
      const group = document.getElementById(item.id + '__group') ||
                    item.querySelector(`#${CSS.escape(item.id)}__group`) ||
                    item.querySelector(SELECTORS.group);

      const expanded = this.isExpanded(item);
      this.applyExpanded(item, btn, group, !expanded);
    }

    isExpanded(item) {
      return item.getAttribute('aria-expanded') === 'true';
    }

    expandItem(item, expanded) {
      const btn = item.querySelector(SELECTORS.button);
      const group = document.getElementById(item.id + '__group') ||
                    item.querySelector(`#${CSS.escape(item.id)}__group`) ||
                    item.querySelector(SELECTORS.group);
      if (!btn || !group) return;
      this.applyExpanded(item, btn, group, !!expanded);
    }

    // ---- Internal state sync ------------------------------------------------

    applyExpanded(item, btn, group, expanded) {
      // li state
      item.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      // button state
      btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      // group visibility via native hidden attribute
      if (group) group.hidden = !expanded;
    }

    // ---- Focus management (optional but nice) -------------------------------

    focusItem(item) {
      // Prefer focusing the disclosure button; fallback to link
      const btn = item.querySelector(SELECTORS.button);
      const link = item.querySelector(SELECTORS.link);
      const target = btn || link || item;
      target.focus({ preventScroll: false });
    }

    allFocusableRows() {
      // A "row" is either the disclosure button or the link; pick first available per item
      const items = Array.from(this.root.querySelectorAll(SELECTORS.item));
      return items.map((item) => item.querySelector(SELECTORS.button) || item.querySelector(SELECTORS.link))
                  .filter(Boolean);
    }

    focusFirstItem() {
      const rows = this.allFocusableRows();
      if (rows.length) rows[0].focus();
    }

    focusLastItem() {
      const rows = this.allFocusableRows();
      if (rows.length) rows[rows.length - 1].focus();
    }

    focusNextItem(fromItem) {
      const rows = this.allFocusableRows();
      const current = fromItem.querySelector(SELECTORS.button) || fromItem.querySelector(SELECTORS.link);
      const idx = rows.indexOf(current);
      if (idx >= 0 && idx < rows.length - 1) rows[idx + 1].focus();
    }

    focusPrevItem(fromItem) {
      const rows = this.allFocusableRows();
      const current = fromItem.querySelector(SELECTORS.button) || fromItem.querySelector(SELECTORS.link);
      const idx = rows.indexOf(current);
      if (idx > 0) rows[idx - 1].focus();
    }

    findParentItem(item) {
      // Parent is the closest ancestor li.sidebar-item that directly contains this item in its group
      let parentUl = item.parentElement;
      while (parentUl && !(parentUl.matches && parentUl.matches(SELECTORS.group))) {
        parentUl = parentUl.parentElement;
      }
      if (!parentUl) return null;
      return parentUl.closest(SELECTORS.item);
    }

    ensureTabbable() {
      // Make sure at least one element in the tree is tabbable for keyboard users
      const hasTabbable = this.root.querySelector(`${SELECTORS.button}[tabindex], ${SELECTORS.link}[tabindex], ${SELECTORS.button}, ${SELECTORS.link}`);
      if (!hasTabbable) {
        const firstItem = this.root.querySelector(SELECTORS.item);
        if (!firstItem) return;
        const btn = firstItem.querySelector(SELECTORS.button);
        const link = firstItem.querySelector(SELECTORS.link);
        (btn || link || firstItem).setAttribute('tabindex', '0');
      }
    }

    // ---- Observer for dynamic content --------------------------------------

    ensureObserver() {
      if (this._observer) return;
      this._observer = new MutationObserver((mutations) => {
        // Only re-sync when nodes within our root are added
        for (const m of mutations) {
          if (m.type === 'childList') {
            if ([...m.addedNodes].some((n) => n.nodeType === 1 && this.root.contains(n))) {
              this.syncFromMarkup();
              break;
            }
          }
          if (m.type === 'attributes' && this.root.contains(m.target)) {
            // If a button/LI changes aria-expanded externally, reflect it
            if (m.attributeName === 'aria-expanded') {
              const t = m.target;
              if (t.matches(SELECTORS.button)) {
                const item = t.closest(SELECTORS.item);
                const group = document.getElementById(item.id + '__group') || item.querySelector(SELECTORS.group);
                this.applyExpanded(item, t, group, t.getAttribute('aria-expanded') === 'true');
              } else if (t.matches(SELECTORS.item)) {
                const btn = t.querySelector(SELECTORS.button);
                const group = document.getElementById(t.id + '__group') || t.querySelector(SELECTORS.group);
                if (btn && group) this.applyExpanded(t, btn, group, t.getAttribute('aria-expanded') === 'true');
              }
            }
          }
        }
      });

      this._observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-expanded']
      });
    }

    // ---- Static helpers -----------------------------------------------------

    static initAll() {
      const trees = document.querySelectorAll(SELECTORS.tree);
      if (!trees.length) return [];
      return Array.from(trees).map((ul) => new SidebarTree(ul));
    }
  }

  // Expose small API
  window.SidebarTree = SidebarTree;

  // Auto-init on ready (and also run once immediately if DOM is already ready)
  const boot = () => SidebarTree.initAll();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();