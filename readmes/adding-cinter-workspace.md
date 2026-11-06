# Registering the Cinter Workspace

Use this checklist right after cloning the `Template` workspace into `static/Code/Workspaces/Cinter/`.

## 1. Hook it into Workspaces.json
- Open `static/Code/Workspaces/Workspaces.json`.
- Add an object for **Cinter** (order doesn't matter). Example:
  ```json
  {
    "name": "Cinter",
    "json": "../../../Code/Workspaces/Cinter/Cinter.json",
    "html": "Cinter.html",
    "png": "../../../Assets/Images/Cinter.png",
    "featureFlag": ["Internal"],
    "canvasType": "Image"
  }
  ```
- Use whichever `featureFlag` values and `canvasType` your workspace needs.

## 2. Register the controller in CinterForge.js
- In `static/Code/CinterForge.js` inside `Cinter.InitializeWorkspaces()`:
  1. Instantiate the workspace:
     ```js
     this.gWorkspaces["Cinter"] = new CinterWorkspace();
     ```
  2. Call its `init` right after the other workspaces:
     ```js
     this.gWorkspaces["Cinter"].init(this, this.gWorkspaceSettings["Cinter"]["workspaces"], () => {});
     ```
- Follow the same pattern/order used for the other workspace initializers.

## 3. Build the Hugo pieces
1. **Content stub** – create `content/Workspaces/Cinter/Cinter.md`:
   ```toml
   +++
   title = "Cinter"
   type = "workspace"
   layout = "cinter"
   url = "./Code/Workspaces/Cinter/Cinter.html"
   draft = false
   +++
   ```
2. **Layout** – add `layouts/workspace/cinter.html`. Start by copying an existing workspace layout (Collection, Generate, etc.) and trim it to the UI your `CinterWorkspace` expects. This file is what `Cinter.ShowHTML()` injects when the workspace is active.

## 4. Wire up Sass
- Create `assets/sass/workspaces/_cinter.sass` for all Cinter-specific styling.
- Forward it inside `assets/sass/workspaces/_index.sass`:
  ```sass
  @forward './cinter'
  ```
- This ensures `assets/sass/main.sass` (and the site-wide CSS) includes your new styles.

## 5. Provide an icon
- Drop `Cinter.png` (or whatever filename you referenced in Workspaces.json) into `static/Assets/Images/`.
- `Cinter.EnsureWorkspaceControl()` uses that asset to draw the workspace-switcher button, so it must exist before launch.

## 6. Build + smoke test
1. Run the Hugo/Sass build so `/Code/Workspaces/Cinter/Cinter.html` and the CSS bundle are regenerated.
2. Reload the Cinter app:
   - You should see the Cinter button in the workspace switcher.
   - Clicking it should call `CinterWorkspace.init`, load the Cinter layout, and display your UI with the new styles.

Once all of the above is in place, Cinter behaves just like the other workspaces and is ready for further development.
