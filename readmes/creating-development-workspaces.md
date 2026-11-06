# Creating Development Workspaces

This guide describes the current process for adding a **development workspace** to the Cinter Web App. It is based on the live codebase as of the Forge / Devi rename work, not on older assumptions.

## Short Answer

- `Template` is now the default **development workspace starter**.
- It uses the current self-contained shell pattern:
  - workspace-specific wrapper ids
  - workspace-specific toolbar/view hooks
  - local left/right drawer toggle JS
- It is also registered in the loader, workspace registry, and `CinterForge.js`.

## Current Status Of `Template`

`Template` now has the expected file family:

- `layouts/workspace/template.html`
- `Assets/SASS/workspaces/_template.sass`
- `static/Code/Workspaces/Template/Template.js`
- `static/Code/Workspaces/Template/Template.json`
- `content/Workspaces/Template/Template.md`

It is now intended to be the **turnkey shell starter** for new internal workspaces.

## Recommended Starting Point

Pick a base pattern by behavior, not by name.

### 1. Shell Workspace

Use this for a workspace with:

- left panel
- center canvas / content area
- right panel
- optional bottom panel
- toolbar buttons that show / hide side panels

Primary starter:

- `Template`

Useful references:

- `Forge` for a feature-rich workspace shell
- `Cinter` for a chat + right-controls shell
- `Cinter` for a simple chat/plugin shell

### 2. Content Workspace

Use this for a workspace that is more custom and less shell-driven.

Best reference:

- `Collection`

`Collection` is not a generic starter. It has custom structure, custom sidebars, its own cardfile behavior, and a detail pane flow.

## Naming Rules

Every workspace should have its own namespaced selectors and hooks.

Do this:

- workspace root class: `.myworkspace-workspace`
- shell class: `.ws-myworkspace`
- wrapper id: `#myworkspace-wrapper`
- toolbar hook: `[data-myworkspace-toolbar]`
- view hook: `[data-myworkspace-view]`

Do not do this:

- reuse `ws-generate`
- reuse `data-gen-*`
- reuse another workspace’s wrapper ids

That reuse caused cross-workspace coupling during the Generate -> Forge migration.

## Required File Set

For a new development workspace named `Example`, create:

- `layouts/workspace/example.html`
- `Assets/SASS/workspaces/_example.sass`
- `static/Code/Workspaces/Example/Example.js`
- `static/Code/Workspaces/Example/Example.json`
- `content/Workspaces/Example/Example.md`
- optional: `static/Assets/Images/Example.png`

## Required Wiring

### 1. Load the JS

Add the workspace script to:

- `layouts/partials/loaders/jsCodeFiles.html`

Example:

```html
<script src="./Code/Workspaces/Example/Example.js"></script>
```

### 2. Load the Sass

Forward the Sass partial from:

- `Assets/SASS/workspaces/_index.sass`

Example:

```sass
@forward './example'
```

### 3. Register the Workspace

Add an entry to:

- `static/Code/Workspaces/Workspaces.json`

That entry controls:

- workspace name
- HTML file
- JSON metadata
- icon
- feature flags

### 4. Initialize It In `CinterForge.js`

Add the workspace constructor and init call in:

- `static/Code/CinterForge.js`

You need both:

- `this.gWorkspaces["Example"] = new ExampleWorkspace()`
- `this.gWorkspaces["Example"].init(...)`

### 5. Add Content Front Matter

Create:

- `content/Workspaces/Example/Example.md`

That front matter should point Hugo at:

- `layout = "example"`
- `url = "./Code/Workspaces/Example/Example.html"`

## Recommended HTML Pattern

For shell workspaces, use this structure:

```html
<div id="WorkspaceUI" class="app-shell app-shell-compact">
  <div class="example-workspace">
    <div id="example-wrapper" class="ws-example ws--no-footer" data-ui="mac" data-example>
      <header class="ws-example__toolbar" role="toolbar"></header>
      <aside id="left-drawer" class="ws-example__left left-drawer" data-drawer="left" data-drawer-id="left-drawer"></aside>
      <main class="ws-example__canvas">
        <div class="canvas-toolbar" data-example-toolbar></div>
        <div class="canvas-view" data-example-view></div>
      </main>
      <aside id="right-drawer" class="ws-example__right right-drawer" data-drawer="right" data-drawer-id="right-drawer"></aside>
      <section id="bottom-drawer" class="ws__bottom bottom-drawer" data-drawer="bottom" data-drawer-id="bottom-drawer" aria-hidden="true"></section>
    </div>
  </div>
</div>
```

## Recommended JS Responsibilities

At minimum, the workspace JS should:

- expose `ExampleWorkspace`
- implement `init(cinter, properties, callback)`
- implement `HandleEvent`
- implement `HandleCommand`
- bind left / right drawer toggles if the shell needs them

If the workspace uses drawer toggles, bind them against the workspace’s own wrapper and toolbar selectors.

Do not query global selectors that could hit another workspace.

## Recommended Sass Responsibilities

The workspace Sass should:

- style only that workspace
- use workspace-specific shell selectors
- avoid global `.canvas-view` or right-drawer rules unless they are safely scoped

Good:

```sass
.example-workspace
  .canvas-view,
  [data-example-view]
    min-height: 0

.ws-example
  &__canvas
    min-height: 0
```

Bad:

```sass
.canvas-view
  min-height: 0
```

## Optional Integration

Depending on the workspace, also update:

- `static/Code/Workspaces/helperInfo.json`
- `data/components/dropdowns/workspace_menu.yaml`
- any workspace-specific icons or switcher treatments

## Best Current Process

For a new development workspace today:

1. Start from `Template`.
2. Copy the file set into a new workspace name.
3. Rename every workspace-specific selector immediately.
4. Register the new workspace in the loader, Sass index, registry, and `CinterForge.js`.
5. Verify show / hide drawer toggles inside the new wrapper only.
6. Build with Hugo and test the workspace in the app.

## Notes

- `Template` is for **development workspaces**, not production content.
- If a new workspace is highly specialized, use `Template` as the shell and borrow behavior from the closest active workspace rather than cloning a production workspace wholesale.
