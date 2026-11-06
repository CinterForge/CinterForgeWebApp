# Project Snapshots
A snapshot of the CinterForge App, in reverse order.
(Add new snapshots to the top of this doc.)


## Project Snapshot – 2025-09-17

### Snapshot Summary
- **Project**: CinterForge “Cinter” Hugo site; multi-workspace UI mirroring the legacy desktop app with Babylon.js viewer and Universal Card Registry (`static/Code/CinterForge.js`, `layouts/_default/index.html`).
- **Scope**: Legacy scripts hosted under `static/Code`, modern Hugo-built JS/Sass in `assets`. `Cinter.Initialize()` loads `Registry.zip`, instantiates workspaces, and bridges DropUploader OCR events.

### How It Works
- Base layout injects legacy and modern bundles, then triggers `Cinter.Initialize()` (`layouts/_default/index.html`, `layouts/partials/loaders/jsCodeFiles.html`).
- Initialization pulls `Registry.zip` via `axios`/`JSZip`, builds `Cinter.gUCRegData`, and loads workspace JSON (`static/Code/CinterForge.js:73-111`, `static/Code/CinterForge.js:687-713`).
- Generate workspace leverages `data/*.json`, syncs hidden form state, listens for drop-uploader results, and toggles side panels (`layouts/workspace/generate.html`, `static/Code/Workspaces/Generate/Generate.js`).
- UI/animation helpers live in `assets/js` (menus, segmented controls, animation manager) and expose optional `Cinter` hooks.

### Serious Issues
- `axios` is loaded with `async`, but `Cinter.Initialize` calls `axios.get` immediately; startup can fail with `ReferenceError: axios is not defined` (`layouts/partials/loaders/jsCodeFiles.html:13`, `static/Code/CinterForge.js:73-96`, `static/Code/CinterForge.js:687-713`).
- DropUploader OCR callback is broken: `performOCR` invokes `this.callback(...)` inside a strict IIFE, so `this` is `undefined` and OCR results never reach `Cinter.FileImported` (`static/Code/Libs/OCR/dropUploader.js:242-273`).
