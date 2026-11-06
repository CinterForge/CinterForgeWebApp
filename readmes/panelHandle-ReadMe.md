# Properties Handle — SPA-Safe Panel Controller

Control open/close state of one or more `.panel` elements using lightweight “handles” (usually buttons). Designed for Single-Page Apps where DOM nodes are injected/replaced frequently. No framework required.

- **Source of truth:** `assets/js/panelHandle.js`
- **Reference styles:** `assets/sass/widgets/panel_handle.sass`
- **Optional partial:** `layouts/partials/panel_handle.html`

---

## Features

- **SPA-safe:** Delegated events (no stale listeners after DOM swaps)
- **Auto-linking:** Handles are paired to panels via `aria-controls` or `data-handle-for`; if missing, we fall back to the nearest `.panel` in the same workspace
- **Accessible by default:** Syncs `aria-expanded` on the handle and `aria-hidden` on the panel
- **Multiple handles per panel:** All stay in sync
- **Tiny public API:** `window.PropertiesPanels` for programmatic control

---

## Quick Start

### Minimal Markup

```html
<!-- Handle (button recommended) -->
<button class="properties-handle"
        aria-controls="properties-panel"
        aria-label="Toggle properties">
</button>

<!-- Panel -->
<aside id="properties-panel" class="panel closed" aria-hidden="true">
  ...
</aside>
```

> If you **omit** `aria-controls`, the script will try to pair the handle with the **nearest** `.panel` inside the same workspace wrapper.

### No inline JS required

**Do not** add `onclick` handlers. Clicks are handled via **event delegation** inside `panelHandle.js`.

---

## How It Works

- A “**handle**” is any element matching:

  ```
  [data-handle-for], [aria-controls], #panelHandle, .properties-handle
  ```

- A “**panel**” is any element with class `.panel`.
- **Closed state** is expressed with the class `.closed` on the **panel** (the script mirrors `.closed` on the **handle** for styling).
- The script:
  - toggles `.closed` on the panel
  - sets `aria-hidden="true|false"` on the panel
  - sets `aria-expanded="true|false"` on the handle
  - optionally mirrors `.closed` on the handle (for CSS states)

---

## Workspaces (Fallback Scoping)

When a handle does **not** specify a target panel, resolution is **scoped** to the nearest workspace wrapper before falling back to the document:

```js
const WORKSPACE_SELECTORS = [
  '.universe-workspace',
  '.identifire-workspace',
  '.cinterforge-workspace',
  '.widgets-workspace',
  '.threeD-workspace',
  '.html-workspace'
].join(',');
```

Place your handle and panel inside one of those wrappers (or add your own in the JS) to make the fallback deterministic.

---

## Public API

Available globally as `window.PropertiesPanels`. All methods accept either a **panel element** or the **panel id** (string).

```js
// Open a panel
PropertiesPanels.open('properties-panel');

// Close a panel
PropertiesPanels.close('properties-panel');

// Toggle a panel
const panelEl = document.getElementById('properties-panel');
PropertiesPanels.toggle(panelEl);

// Link a handle to a panel at runtime (useful after injecting HTML)
const handle = document.querySelector('.properties-handle');
PropertiesPanels.linkHandle(handle, 'properties-panel');
```

---

## Keyboard & A11y

- **Escape** closes the **nearest open** panel within the current workspace scope.
- **`aria-expanded`** is kept in sync on the handle.
- **`aria-hidden`** is kept in sync on the panel.
- Ensure each handle has an **accessible name** (`aria-label` or visible text).
- Keep visible **focus styles** (see SASS snippet below).

---

## CSS / SASS Hooks

The script toggles `.closed` on both panel and handle. Use that in your styles.

```sass
// panel_handle.sass (reference)
#panelHandle, .properties-handle
  @include mixins.glass()
  position: absolute
  height: 2rem
  width: 2rem
  border-radius: 9999px
  transition: bottom 162ms ease-in-out, right 162ms ease-in-out, left 162ms ease-in-out

  &:hover
    animation: pulseHandle 1.8s ease-in-out infinite

  &:focus-visible
    box-shadow: 0 0 0 3px rgba(255,255,255,0.5)

.panel
  &.closed
    // your hide/collapse animation

.properties-handle
  &.closed
    // optional handle styling when its panel is closed

@media (prefers-reduced-motion: reduce)
  .properties-handle:hover
    animation: none
```

> The included keyframes and responsive placement in your existing `panel_handle.sass` already match these hooks.

---

## Using the Hugo Partial (optional)

`layouts/partials/panel_handle.html` can render a handle anywhere. You can add attributes directly in the template call:

```go-html-template
{{/* example usage */}}
{{ partial "panel_handle.html" . }}
```

Then in the template or page:
```html
<!-- Add classes/attributes as needed -->
<button class="properties-handle pos-right is-horizontal"
        aria-controls="properties-panel"
        aria-label="Toggle properties">
</button>
```

> You don’t need an `id` on the handle unless your CSS or tests require one. Avoid duplicate IDs.

---

## Initialization & SPA Behavior

- The module **auto-initializes** on `DOMContentLoaded` or immediately if the document is already ready.
- A **MutationObserver** re-runs auto-linking when DOM changes occur under the root (`#properties` if present, otherwise `document`).
- Because clicks are **delegated**, newly injected handles **just work**.

---

## Troubleshooting

**Handle click does nothing**
- Confirm the handle matches the selector (`.properties-handle` or has `aria-controls`/`data-handle-for`)
- Ensure the target **panel exists** and has an `id` if referenced

**Panel opens/closes but styles don’t change**
- Style against `.panel.closed` and optional `.properties-handle.closed`
- Verify your CSS specificity (IDs beat classes)

**Wrong panel toggles with fallback**
- Add `aria-controls="the-panel-id"` to the handle to remove ambiguity
- Or wrap handle + panel in a workspace container that matches one of the `WORKSPACE_SELECTORS`

**Keyboard Escape not closing anything**
- Ensure your panel is not missing `.panel`
- Check that at least one open panel (`.panel:not(.closed)`) exists in the current workspace scope

---

## Examples

**Multiple handles for one panel**
```html
<button class="properties-handle" aria-controls="properties-panel" aria-label="Toggle"></button>
<button class="properties-handle" aria-controls="properties-panel" aria-label="Toggle (header)"></button>
<aside id="properties-panel" class="panel closed" aria-hidden="true"></aside>
```

**No explicit mapping (fallback by workspace)**
```html
<div class="identifire-workspace">
  <button class="properties-handle" aria-label="Toggle"></button>
  <aside class="panel closed" aria-hidden="true"></aside>
</div>
```

---

## File Map

- `assets/js/panelHandle.js` — logic (delegated events, ARIA, observer, API)
- `assets/sass/widgets/panel_handle.sass` — styling hooks for the handle
- `layouts/partials/panel_handle.html` — optional handle partial (HTML)

---

## License

MIT (project default)
