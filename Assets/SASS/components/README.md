# Components README

This file documents the public component APIs (selectors, `data-` attributes, and sample markup) used by the Cinter WebApp SASS and Hugo partials. It's intentionally concise — add examples when you update or create components.

General rules:
- Prefer `data-` attributes for behavioral hooks and public styling API (e.g., `data-popover`, `data-component`).
- Components should support both legacy IDs/classes and attribute-based selectors when practical.
- Use token helpers and mixins (`s()`, `r()`, `c()`, `mixins.glass()`, etc.) in component SASS.

1) Profile Button
- Selectors supported: `#ProfileButton`, `[data-component="profile-button"]` (both supported for compatibility)
- Partial: `layouts/partials/components/profile_button.html`
- Sample markup:

```
<div id="ProfileButton" data-component="profile-button" class="shadowfilter grow">
  <button class="profile-button" type="button" aria-haspopup="true" aria-controls="profile-popover">...</button>
  <div class="popover-content" id="profile-popover" popover>...</div>
</div>
```

2) Popover system
- Selectors: `[data-popover]` root, `[data-popover-trigger]`, `[data-popover-panel]`, `[data-popover-item]`, plus variants: `data-popover-variant`, `data-popover-size`, `data-popover-surface`.
- SASS: `Assets/SASS/components/_popover.sass`
- Usage contract: place a trigger and panel inside a single `[data-popover]` host. JS may toggle `:popover-open` on the panel or set `[data-state="open"]` on the host.

Sample markup:

```
<div data-popover>
  <button data-popover-trigger aria-haspopup="true">Actions</button>
  <div data-popover-panel role="menu">
    <a data-popover-item href="#">Item 1</a>
    <a data-popover-item href="#">Item 2</a>
  </div>
</div>
```

3) Card Popover
- Selectors: `[data-cardpopover]`, `[data-cardpopover-panel]`, `[data-cardpopover-body]`, etc.
- SASS: `Assets/SASS/components/_cardPopover.sass`
- Sample usage: used for card metadata overlays; positioned by JS/positioning library.

4) System primitives (attribute-driven)
- Provided in `Assets/SASS/system/_components.sass` and include:
  - `[data-toolbar]` and `[data-toolbar-button]`
  - `[data-panel]`
  - `[data-sidebar]`
  - `[data-statusbar]`
  - `[data-card]`
  - `[role="table"]` / `table[data-table]`
  - `[role="menu"][data-menu]` and `[role="menuitem"]`
  - `[data-playbar]` and nested button controls

5) Helper templates / overlays
- `layouts/partials/overlays/helper.html` uses `data-helper` attributes; CSS is under `components`/`system` and should be styled via `data-` attributes.

Notes & next steps:
- If you add or rename any `data-` attribute, update this README and the `Assets/SASS/STYLEGUIDE.md` token docs.
- Consider standardizing on either `data-component` or namespaced classes (e.g., `.cf-...`) for new components.
