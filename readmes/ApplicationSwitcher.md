# Application (Workspace) Switcher

## Purpose

The application switcher is the global navigation control for CinterForge’s workspace-based shell. In the implementation it is called the **workspace switcher**. It creates one control per enabled workspace, marks the current workspace, and routes navigation through `Cinter.WorkspaceButtonClicked()` so workspace lifecycle, content loading, visibility flags, and cross-workspace state handoff remain centralized.

## Where it is integrated

| Concern | Location | Responsibility |
| --- | --- | --- |
| Host markup | `layouts/_default/index.html` | Renders the empty `[data-workspace-switcher]` container and the `#workspace` content host. |
| Alternate partial | `layouts/partials/components/workspace_buttons.html` | Provides the same switcher hook for layouts that include the partial. |
| Runtime controller | `static/Code/CinterForge.js` | Loads metadata, owns switching/lifecycle/global state, and delegates switcher UI work. |
| Switcher component | `static/Code/Components/WorkspaceSwitcher.js` | Builds controls, binds input/feedback behavior, and renders active state. |
| Workspace registry | `static/Code/Workspaces/Workspaces.json` | Defines workspace names, HTML/JSON references, icon paths, feature flags, and canvas types. |
| Mode configuration | `static/Code/Workspaces/app_mode.json` | Selects the default workspace and controls switcher/status/help/Cinter visibility. |
| Workspace implementations | `static/Code/Workspaces/<Workspace>/` | Supply workspace classes, HTML, and per-workspace JSON settings. |
| Presentation | `Assets/SASS/components/_workspaceSwitcher.sass` | Defines the icon, label, and button-group variants plus active, hover, focus, responsive, and reduced-motion states. |

The page starts the shell with `Cinter.Initialize()` from the body `onload` handler. Initialization eventually loads `app_mode.json`, loads `Workspaces.json`, creates workspace controls, initializes workspace objects, and opens the configured default workspace.

## Control creation

`WorkspaceSwitcher.EnsureControl(workspaceName, buttonID, iconPath)` finds the container and appends a control only if that control ID does not already exist. Cinter calls this component through the compatibility wrapper `Cinter.EnsureWorkspaceControl()`. The container’s `data-workspace-switcher-style` selects the markup and styling variant:

- `button-group`: an accessible `<button>` containing an icon and visible text label. This is the current default in `layouts/_default/index.html` only when that layout’s attribute is changed; the current index uses `label-group`.
- `label-group`: an accessible `<button>` containing a visible text label and no icon.
- `resizing-icons` (fallback): an `<img>` control using the legacy `workspaceBtn` class.

Controls receive `data-workspace`, `aria-label`, `title`, and—when they are buttons—`aria-pressed`. Click and touch input calls `WorkspaceButtonClicked()`. Pointer entry announces the workspace through the status bar and plays the hover sound; leaving, blurring, cancelling, or activating clears that transient status. Activation plays `Woom02b`.

## Workspace eligibility and ordering

The master registry currently lists workspaces such as Collection, Cinter, Forge, Identifire, Brewery, Lobby, DS, Universe, ViewAR, Research, Template, Help, Plugin, and Mosaic. Runtime initialization also constructs the corresponding workspace classes.

During app-mode initialization, entries whose `featureFlag` array contains the active mode are added to `gActiveWorkspaces` and passed to `EnsureWorkspaceControl()`. In the View AR/iOS fallback, only ViewAR is registered and the switcher is hidden. The default workspace comes from `app_mode.json` (`default_workspace`), and the initial navigation calls `WorkspaceButtonClicked()` after workspace initialization completes.

When adding a workspace, all of these must agree:

1. A registry entry in `Workspaces.json` with a unique `name`.
2. A matching runtime constructor in `Cinter.InitializeWorkspaces()` and an `init()` path.
3. `<Workspace>.html`, `<Workspace>.json`, and the referenced icon asset at the paths expected by the registry/runtime.
4. A feature flag matching the intended `app_mode` values.
5. Any required script inclusion in the JavaScript loader and workspace-specific styles.

## Activation flow

`Cinter.WorkspaceButtonClicked(buttonName)` performs the following sequence:

1. Removes the mouse blocker and splash state.
2. Gives Cinter-owned session handoff code a chance to prepare state, notably Collection-to-Forge and related card/template flows.
3. Sends an `exit` event to the current workspace and clears the active viewer surface.
4. Stores the target as `gOriginalWorkspacesJSON.current` and points `#workspace[data-src]` to `./Code/Workspaces/<name>/<name>.html`.
5. Updates `#workspace`, `#mainBody[data-workspace]`, the switcher class, active CSS class, and button `aria-pressed` state.
6. Applies app-mode visibility flags to the switcher, status bar, Help button, and Cinter button.
7. Downloads the target HTML into `#workspace`.
8. Refreshes popover content when available and emits the target workspace’s `enter` event through `InitializeWorkspace()` / `HandleEvent()`.

The same activation path is available to non-visual callers through the command dispatcher: a `switch-workspace` command with `targetWorkspace` calls `WorkspaceButtonClicked()` directly. Workspace code also uses this API for internal navigation, so it is the supported integration boundary. The component never becomes the navigation authority; it requests navigation from Cinter.

## Current ownership boundary

The first extraction keeps behavior stable while establishing the intended architecture:

- `Cinter`: workspace metadata loading, workspace object initialization, application state, handoff preparation, HTML loading, lifecycle events, and visibility policy.
- `WorkspaceSwitcher`: switcher DOM construction, control event listeners, hover feedback hooks, and active-control rendering.
- Sass: all visual treatment and responsive behavior.

`Cinter.EnsureWorkspaceControl()` remains as a compatibility entry point and delegates to `WorkspaceSwitcher` when the component is registered. `WorkspaceSwitcher.SetActiveWorkspace()` is now the single active-control DOM-rendering path; Cinter remains responsible for deciding when the workspace changes.

The extracted component now also manages presentation state: it starts collapsed around the active button, expands when the pointer enters the wrapper or focus enters one of its controls, and applies a bounded horizontal scroll region while expanded. Overflow-menu behavior is intentionally still separate and can be added after this interaction model is validated.

The expanded scroll region hides native scrollbar chrome while retaining native scrolling. The component listens for wheel input and maps the dominant trackpad delta to horizontal scrolling, so vertical two-finger trackpad gestures also move the workspace list. Touch input adds an explicit touch-open state; tapping a workspace selects it and closes the switcher, while tapping outside cancels/closes it. Pointer-leave does not close an active touch-open state.

Touch opening uses pointer events, while selection uses the normal click path. This avoids double activation from the browser’s synthesized touch click. Horizontal touch scrolling is explicitly enabled with `touch-action: pan-x`.

The current workspace is stored as `data-current-workspace`. Workspace name classes are maintained without replacing the wrapper’s component state classes, so collapsed sizing is preserved on initial entry and after subsequent workspace changes.

The switcher’s last stable visual checkpoint is the baseline for subsequent motion work: collapsed intrinsic sizing, active-button visibility, glow rendering, and the shell/viewport/track separation are preserved. Hover exit is handled as an explicit boundary event so layout changes during the transition cannot leave the shell open.

Interaction state is coordinated through a single component state value (`collapsed`, `opening`, `expanded`, `closing`, or `touch-open`). Open requests are idempotent, user scrolling cancels active-button anchoring, and selection is recorded before Cinter receives the navigation request. This prevents duplicate hover/focus transitions and avoids workspace navigation racing the switcher’s own state update.

The shell owns the visual boundary, while a dedicated viewport owns horizontal overflow and a stable track owns button layout:

```text
[data-workspace-switcher]  visual shell / animated width
└── .workspaceSwitcher__viewport  native horizontal scrolling
    └── .workspaceSwitcher__track  stable, non-wrapping button row
        └── workspace buttons
```

This separation prevents the shell’s width animation from also changing the scrolling coordinate system or clipping the controls. Explicit component state controls visibility; CSS hover no longer independently reopens the switcher, preventing workspace reloads from leaving buttons in an intermediate width/padding state.

Switcher open/close motion uses the shared `standard` button timing and `slow` wrapper timing, with the shared `enter` easing for opening and `exit` easing for closing. During the opening transition, the component continuously anchors the active control near the center of the scroll region as the wrapper changes size, then releases that anchor for normal horizontal scrolling. Reduced-motion users receive an immediate positioning update.

Motion uses the shared `$motion-duration` and `$motion-easing` foundation tokens. The switcher’s expand/collapse and button-state effects remain CSS transitions because they are continuous pointer/focus state changes. Coordinated workspace-entry cues continue to use the existing `Cinter.Animation` bridge backed by the canonical `Assets/JS/animationManager.js`; the switcher does not create a second animation runtime.

## Dependencies and contracts

- `Cinter` global state: `gWorkspaces`, `gWorkspaceSettings`, `gCurrentWorkspaceName`, `gCurrentWorkspace`, `gOriginalWorkspacesJSON`, and app-mode visibility flags.
- `DownloadItem()`: fetches registry, mode, workspace JSON, and workspace HTML.
- `HandleEvent()`: broadcasts `exit`/`enter` lifecycle events to components and the active workspace.
- `UpdateStatusBar()`: presents hover feedback using a per-workspace token.
- `playSound()`: supplies hover and activation cues.
- DOM shell elements: `[data-workspace-switcher]`, `#workspace`, `#mainBody`, `#MouseBlocker`, `#SplashFrame`, `#status`, `#HelpButton`, and `#CinterButton`.
- Optional integrations: `CinterPopoverDropdown.refresh()` and the animation bridge used for the Cinter button cue.
- Sass foundations/tokens and responsive mixins used by `_workspaceSwitcher.sass`.

## Styling behavior

The current page-level hook is top-centered. The `button-group` and `label-group` variants use a glass-like tokenized container, pill-shaped controls, focus-visible outlines, active styling, and responsive spacing. The legacy icon variant can slide controls into view from the top or left depending on position. `prefers-reduced-motion: reduce` disables icon transitions and leaves icons fully visible.

## Requirements and known maintenance risks

- The switcher container must exist before workspace metadata is processed; otherwise controls are silently skipped.
- Registry names are functional identifiers, not display-only labels: they are used to construct HTML/JSON URLs, DOM classes, state keys, and constructor lookups.
- Registry feature flags are arrays in the current JSON. Any code that compares them as a scalar can fail to create expected controls; mode filtering should consistently use array membership.
- The registry contains entries with paths under both `Code/Workspaces` and `Workspaces`; these paths must remain valid for the deployed asset layout.
- `WorkspaceButtonClicked()` assumes several shell elements exist. Layout changes must preserve those IDs or provide guarded replacements.
- Switching is asynchronous and does not cancel an earlier HTML download. Rapid repeated activation can therefore create a last-response-wins race; this should be addressed if navigation becomes highly interactive.
- Repeated initialization is protected at the individual control level by button ID, but the global arrays/state should still be reset deliberately when bootstrapping a new shell.

## Change checklist

When modifying the switcher, verify:

- all three style modes still create usable controls;
- keyboard focus and `aria-pressed` track the active workspace;
- hover status clears on activation, leave, blur, and pointer cancellation;
- app-mode visibility behavior remains correct, especially View AR/iOS;
- exit and enter events fire in the expected order;
- Collection/Forge handoff behavior survives a switch;
- the target HTML and workspace JSON load from the deployed paths;
- reduced-motion and responsive Sass rules compile and render correctly.
