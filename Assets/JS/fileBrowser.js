

export class FileBrowser {
  /**
   * @param {HTMLElement} el root section[data-fb]
   * @param {Object} options
   * @param {(path:string, query:string) => Promise<Item[]>} options.provider async item provider
   * @param {('list'|'thumbs')} [options.initialView]
   * @param {function(Item):string} [options.iconFor] map mime/kind to icon text/HTML
   * @param {function(Item):string} [options.thumbFor] map item to thumb URL (or empty)
   * @param {(item:Item)=>void} [options.onOpen] open handler (folder nav or file open)
   * @param {(items:Item[])=>void} [options.onSelect] selection handler
   */
  constructor(el, options) {
    this.el = el;
    this.opts = Object.assign({ initialView: 'list' }, options);

    this.state = {
      path: '/',
      query: '',
      view: this.opts.initialView,
      items: [],
      selected: new Set(),
    };

    this.$ = {
      crumbs: el.querySelector('[data-fb-breadcrumbs]'),
      search: el.querySelector('[data-fb-search]'),
      list: el.querySelector('[data-fb-list]'),
      grid: el.querySelector('[data-fb-grid]'),
      empty: el.querySelector('[data-fb-empty]'),
      status: el.querySelector('[data-fb-status]'),
      main: el.querySelector('[data-fb-main]'),
      tree: el.querySelector('[data-fb-tree]'),
      viewBtns: el.querySelectorAll('[data-fb-view]'),
    };

    this.bindUI();
    this.load();
  }

  bindUI() {
    // View toggle
    this.$.viewBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        this.state.view = btn.dataset.fbView;
        this.$.viewBtns.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        this.render();
      });
    });

    // Search with simple debounce
    let t;
    this.$.search.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        this.state.query = this.$.search.value.trim();
        this.load();
      }, 200);
    });

    // Keyboard: Enter on focused row/card
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target?.dataset?.fbItem) {
        const item = JSON.parse(e.target.dataset.fbItem);
        this.open(item);
      }
    });
  }

  async load(path = this.state.path) {
    this.state.path = path;
    this.$.main.setAttribute('aria-busy', 'true');
    try {
      this.state.items = await this.opts.provider(path, this.state.query);
    } catch (err) {
      console.error('Provider error', err);
      this.state.items = [];
    }
    this.$.main.setAttribute('aria-busy', 'false');
    this.render();
  }

  open(item) {
    if (item.kind === 'folder') {
      const next = this.join(this.state.path, item.name);
      this.load(next);
    } else if (this.opts.onOpen) {
      this.opts.onOpen(item);
    }
  }

  join(base, name) {
    if (base === '/') return `/${name}`;
    return `${base.replace(/\/$/, '')}/${name}`;
  }

  breadcrumbParts() {
    const parts = this.state.path.split('/').filter(Boolean);
    const acc = [];
    return [''].concat(parts).map((p, i) => {
      const seg = i === 0 ? '/' : p;
      acc.push(seg);
      const href = i === 0 ? '/' : `/${parts.slice(0, i).join('/')}`;
      return { name: seg === '/' ? 'Root' : p, path: href || '/' };
    });
  }

  render() {
    // Breadcrumbs
    this.$.crumbs.innerHTML = '';
    for (const crumb of this.breadcrumbParts()) {
      const li = document.createElement('li');
      const a = document.createElement('button');
      a.type = 'button';
      a.textContent = crumb.name;
      a.addEventListener('click', () => this.load(crumb.path));
      if (crumb.path === this.state.path) a.setAttribute('aria-current', 'page');
      li.appendChild(a);
      this.$.crumbs.appendChild(li);
    }

    const filtered = this.state.items;
    const has = filtered.length > 0;
    this.$.empty.hidden = has;

    // Toggle list/grid
    const showList = this.state.view === 'list';
    this.$.list.hidden = !showList;
    this.$.grid.hidden = showList;

    // Render list
    if (showList) {
      this.$.list.innerHTML = '';

      // Rows
      for (const item of filtered) {
        const row = document.createElement('li');
        row.className = 'fb__row';

        const name = document.createElement('div');
        name.className = 'fb__name';
        name.innerHTML = `${this.icon(item)} <button class="fb__open" data-fb-item='${JSON.stringify(item)}'>${item.name}</button>`;

        const kind = this.cell(item.kind || 'file');
        const size = this.cell(item.size ? this.hum(item.size) : '—');
        const mtime = this.cell(item.modified ? new Date(item.modified).toLocaleString() : '—');

        name.querySelector('.fb__open').addEventListener('click', () => this.open(item));

        row.appendChild(name);
        row.appendChild(kind);
        row.appendChild(size);
        row.appendChild(mtime);
        this.$.list.appendChild(row);
      }
    } else {
      // Render grid
      this.$.grid.innerHTML = '';
      for (const item of filtered) {
        const card = document.createElement('article');
        card.className = 'fb__card';
        card.tabIndex = 0;
        card.dataset.fbItem = JSON.stringify(item);

        const thumb = document.createElement('div');
        thumb.className = 'fb__thumb';
        const url = this.thumb(item);
        thumb.innerHTML = url ? `<img alt="" src="${url}">` : this.icon(item);

        const label = document.createElement('div');
        label.className = 'fb__label';
        label.textContent = item.name;

        card.appendChild(thumb);
        card.appendChild(label);
        card.addEventListener('dblclick', () => this.open(item));
        this.$.grid.appendChild(card);
      }
    }

    // Status
    const folderCount = this.state.items.filter(i => i.kind === 'folder').length;
    const fileCount = this.state.items.length - folderCount;
    this.$.status.textContent = `${folderCount} folder(s), ${fileCount} file(s)`;
  }

  cell(text) {
    const d = document.createElement('div');
    d.textContent = text;
    return d;
  }

  hum(bytes) {
    const u = ['B','KB','MB','GB','TB'];
    let i = 0; let n = bytes;
    while (n >= 1024 && i < u.length-1) { n/=1024; i++; }
    return `${n.toFixed(n >= 10 ? 0 : 1)} ${u[i]}`;
  }

  icon(item) {
    if (this.opts.iconFor) return this.opts.iconFor(item);
    const glyph = item.kind === 'folder' ? '📁' : '📄';
    return `<span aria-hidden="true">${glyph}</span>`;
  }

  thumb(item) {
    return this.opts.thumbFor ? this.opts.thumbFor(item) : '';
  }
}

// ---- Sample in‑memory provider (replace in production) ----
/**
 * @typedef {Object} Item
 * @property {string} name
 * @property {'folder'|'file'} kind
 * @property {number} [size]
 * @property {string} [modified] ISO date
 * @property {string} [mime]
 * @property {string} [thumb]
 */

export function makeMemoryProvider(tree) {
  // tree: { '/': [Item], '/Folder': [Item], ... }
  return async function provider(path, query) {
    const items = tree[path] || [];
    const q = (query||'').toLowerCase();
    return q ? items.filter(i => i.name.toLowerCase().includes(q)) : items;
  }
}