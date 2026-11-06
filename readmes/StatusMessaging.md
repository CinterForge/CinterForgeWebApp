# Status Messaging Audit

This document captures every location where the UI status bar (`[data-status]`, legacy `#status`) is updated so we can migrate the element into a real component with structured state. All existing updates funnel through `Cinter.UpdateStatus` or the new `Cinter.UpdateStatusBar` helper.

## Status Helpers

### `Cinter.UpdateStatus(message, metadata?)`
- Core setter defined in `static/Code/CinterForge.js`.
- Locates `[data-status]` and writes the message.
- Optional `metadata` object supports `origin` and `state` keys, which map to `data-status-origin` and `data-status-state` attributes for styling/telemetry.

Example:
```js
Cinter.UpdateStatus("Initializing Viewer…", { origin: "Generate.viewer", state: "loading" });
```

### `Cinter.UpdateStatusBar(message, options?)`
- Thin wrapper (same file) that normalises metadata then delegates to `Cinter.UpdateStatus`.
- Use this helper when you want to guarantee both text + state metadata are set.

Example usage inside a workspace:
```js
this.gCinter.UpdateStatusBar(
  `Step ${counter} of ${gTotalSteps}`,
  { origin: "Generate.GenerateImage", state: "loading" }
);
```

## Existing Update Sites

| Area | File | Notes |
| --- | --- | --- |
| Workspace switcher hover | `static/Code/CinterForge.js` | `Cinter.EnsureWorkspaceControl` calls `UpdateStatus(workspaceName)` on hover. |
| Folder open success | `static/Code/CinterForge.js:864` | Legacy `LoadCinterCardFromMemory` path. |
| Cinter3D viewer | `static/Code/Libs/Cinter/Cinter3D.js` | `SetCardTexture` & GLTF loaders use `this.gCinter.UpdateStatus`. |
| Mosaic workspace | `static/Code/Workspaces/Mosaic/Mosaic.js` | Mirrors Cinter3D card loading. |
| Generate workspace | `static/Code/Workspaces/Generate/Generate.js` | Numerous updates: batch toggle, prompt generation, template swaps, rendering progress, downloads, viewer init, cancellation, etc. |

> **Note:** Other workspaces currently do not write to the status bar.

## Migration Plan

1. Update callers to prefer `Cinter.UpdateStatusBar(message, { origin, state })` so the status component can react to metadata (styling, icons, timers, etc.).
2. Maintain `Cinter.UpdateStatus` for simple/legacy calls; it now accepts the same metadata object if provided.
3. Style `[data-status][data-status-state="…"]` using the tokenised gradients/animations defined in `assets/sass/core/tokens/_foundations.sass:$status-bar` and the component styles in `assets/sass/components/_status.sass`.
4. As each workspace migrates, consider defining constants/enums for common states (e.g., `Cinter.STATUS.loading`) to avoid typos.

This audit should serve as a checklist while converting the status bar into a richer component. Keep the table updated as new callers are added or existing ones are refactored.
