# DropUploader — Drag & Drop + File Input (SPA‑safe)

Vanilla JS utility to accept image files via **drag & drop** or **file input**, resize them to a maximum width, and append the result as `<img>` elements into one or more result containers. Designed to work in **Single‑Page Apps** (dynamic DOM) via a `MutationObserver` and idempotent attachment.

- **Source:** `assets/js/dropUploader.js`
- **Selectors (defaults):**
  - `dropArea`: `.dragArea`
  - `fileInput`: `#imageFile`
  - `resultWrapper`: `.resultImageWrapper`
- **Public API:** `window.DropUploader = { init, attach, destroy, version }`

---

## Features

- Drag & drop with hover feedback (`.over` class)
- File input change handling
- **Image resize** on the client with `<canvas>` → PNG data URL
- Multiple result wrappers supported (clones the `<img>` for each)
- SPA‑safe: auto‑attach to **dynamically added** nodes via `MutationObserver`
- Guards against accidental browser navigation when dropping outside the drop area
- Idempotent attachment using `WeakSet` (no duplicate listeners)

---

## Quick Start

### HTML
```html
<div class="dragArea">
  <h3>Drag & Drop File Here</h3>
  <h4>Or Select File:</h4>
  <input type="file" id="imageFile" accept="image/*">
</div>

<div class="resultImageWrapper"></div>
```

### Include in Hugo (assets pipeline)
```go-html-template
{{ $du := resources.Get "js/dropUploader.js" | js.Build | minify | fingerprint }}
<script src="{{ $du.RelPermalink }}" integrity="{{ $du.Data.Integrity }}" defer></script>
```

> Or place the file under `/static/js/` and include with `<script src="/js/dropUploader.js" defer></script>`.

### Auto‑init
The script auto‑initializes on load and keeps watching for new drop areas / inputs added later.

---

## Configuration

Call `DropUploader.init(options)` **once** if you want to override defaults:

```js
DropUploader.init({
  selectors: {
    dropArea: '.dragArea',
    fileInput: '#imageFile',
    resultWrapper: '.resultImageWrapper'
  },
  hoverClass: 'over',
  maxWidth: 512,        // default 100
  mimePrefix: 'image/'  // accepts only image/*
});
```

You generally don’t need to call `init()` because the module auto‑inits. If you dynamically inject a specific fragment and want to ensure it’s processed immediately, call:

```js
// after adding DOM
DropUploader.attach(containerElementOrSelector);
```

---

## Public API

```js
// Initialize / reconfigure (merges with defaults)
DropUploader.init(options?);

// Attach listeners to specific element(s) or selector (idempotent)
DropUploader.attach(elementOrSelector);

// Stop the MutationObserver (listeners remain; GC cleans up on removal)
DropUploader.destroy();

// Version string
DropUploader.version; // e.g., "1.1.0"
```

**Options**
- `selectors.dropArea` — container receiving drag events
- `selectors.fileInput` — input[type=file] for manual pick
- `selectors.resultWrapper` — one or more containers to receive `<img>` results
- `hoverClass` — toggled on drop area during dragover/dragenter
- `maxWidth` — output image width cap (height scales proportionally)
- `mimePrefix` — `"image/"` to accept any image; change if you want a stricter type

---

## Behavior Details

- **Resize**: Images are scaled to `maxWidth` (keeping aspect ratio). Smaller images are left unchanged.
- **Output**: Each processed image is appended as an `<img src="data:image/png;base64,...">` into **every** `.resultImageWrapper`. Each wrapper gets its **own clone**.
- **Errors**: Non‑images trigger an alert; image processing errors are logged and alert the user.
- **Memory**: Uses `URL.createObjectURL(file)` and revokes it after decoding the image.
- **Navigation Guard**: Global `dragover/drop` prevent navigating away when dropping a file outside valid areas.

---

## Styling Hooks (example in SASS)

```sass
$drag-bg: #efefef
$drag-border: #ccc
$drag-over-border: #ff0000
$drag-over-bg: #FFE9EA

.dragArea
  background-color: $drag-bg
  border: 3px dashed $drag-border
  border-radius: 10px
  text-align: center
  padding: 50px

  &.over
    border-color: $drag-over-border
    background-color: $drag-over-bg

.resultImageWrapper
  display: none
  margin-top: 50px
  text-align: center

  > img
    box-shadow: rgba(0, 0, 0, 0.4) 0 2px 5px
```

> The script sets `.resultImageWrapper` to `display: block` inline when adding images. If you prefer purely CSS control, remove that line from `appendResult()` and manage visibility via classes.

---

## SPA Notes

- A `MutationObserver` watches `document.body` for DOM insertions and calls a **scan** to attach to matching elements inside additions.
- You can **opt‑in** for explicit control using `DropUploader.attach()` after rendering a specific block.

---

## Security & Performance

- Client‑side resizing uses Canvas and produces **PNG** (`canvas.toDataURL('image/png')`). Change to JPEG if you want smaller output (modify the code).
- Data URLs are kept in DOM; for large batches consider generating Blob URLs instead.
- Very large images may consume memory during decode; consider adding a file size cap check in `handleFiles()` if needed.

---

## Troubleshooting

- **Nothing happens on drop**: Ensure the drop zone has class `.dragArea` (or your custom selector) and that `dragover` isn’t blocked by a child overlay.
- **`TypeError: e.target.closest is not a function`**: Ensure target is Element; the guard checks for `closest` existence, but if your app polyfills DOM APIs, review global listeners in `installGlobalGuards()`.
- **Multiple images appended**: You likely have multiple `.resultImageWrapper` elements; that’s by design. Narrow your selector or remove extras.

---

## File Map

- `assets/js/dropUploader.js` — this module
- `assets/sass/…` — place your drag/drop styles with your other SASS

---

## License

MIT (project default)
