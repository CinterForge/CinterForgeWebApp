# Rename Workspace

This guide documents the safe process for renaming an existing workspace in CinterWebApp, based on the Digitize → Identifire migration.

## Scope

A workspace rename is not just file renaming. It touches:

- Workspace registration and loader wiring
- Layout, Sass, JS, and JSON workspace artifacts
- Helper/onboarding metadata (`helperInfo.json`)
- Content/front matter references
- Any selectors keyed by workspace name (`data-workspace="..."`)
- Asset filenames used by workspace switcher buttons/icons

## Recommended Sequence

1. Inventory all references first.
2. Rename physical files/folders.
3. Update runtime registration and loader paths.
4. Update helper metadata and selectors.
5. Update style scopes and workspace-specific selectors.
6. Validate with repo-wide search and JSON parse checks.
7. Run app/build smoke tests.

## 1) Inventory References

Run a broad search before changing anything:

```bash
rg -n "\bOldName\b|\boldname\b|OldName\.json|OldName\.js|oldname\.html|_oldname\.sass" CinterWebApp -g '*.json' -g '*.js' -g '*.html' -g '*.sass' -g '*.md'
```

Also search for workspace-selector hooks:

```bash
rg -n 'data-workspace="OldName"|data-workspace-target="OldName"' CinterWebApp -g '*.html' -g '*.sass' -g '*.js'
```

## 2) Rename Files/Folders

Rename the workspace artifacts together:

- `static/Code/Workspaces/OldName/` → `.../NewName/`
- `OldName.js` → `NewName.js`
- `OldName.json` → `NewName.json`
- `layouts/workspace/oldname.html` → `layouts/workspace/newname.html`
- `Assets/SASS/workspaces/_oldname.sass` → `_newname.sass`
- optional content doc:
  - `content/Workspaces/OldName/OldName.md` → `.../NewName/NewName.md`
- optional icon:
  - `static/Assets/Images/OldName.png` → `.../NewName.png`

## 3) Update Runtime Registration

Update these core files:

- `static/Code/Workspaces/Workspaces.json`
  - `"name": "NewName"`
  - `"json": "../../../Workspaces/NewName/NewName.json"`
  - `"html": "NewName.html"`
  - `"png": "../../../Assets/Images/NewName.png"`
- `layouts/partials/loaders/jsCodeFiles.html`
  - workspace script include path
- `static/Code/CinterForge.js`
  - workspace object key
  - constructor name
  - init call and workspace settings key

## 4) Update HelperOverlay Metadata

Important: `HelperOverlay` currently loads from:

- `static/Code/Workspaces/helperInfo.json`

So if you only edit `static/Code/Workspaces/NewName/NewName.json`, tooltips/onboarding may not change at runtime.

Update:

- workspace key (`"OldName"` → `"NewName"`)
- onboarding/tooltip IDs if name-prefixed
- wording shown to users

## 5) Update Workspace Internals

Inside the renamed workspace JS/JSON/HTML/Sass:

- Class/function name (`OldNameWorkspace` → `NewNameWorkspace`)
- Constructor references
- front matter title/layout/url in content md
- wrapper class and panel IDs where tied to workspace naming
- Sass forward entry in `Assets/SASS/workspaces/_index.sass`

## 6) Update Cross-Workspace Hooks

Search and update:

- Workspace switcher name lists
- `data-workspace-target` links
- any `[data-workspace="OldName"]` conditional Sass selectors
- docs that include code snippets with old workspace wrapper classes

## 7) Validate

### A. No stale workspace-path references

```bash
rg -n "OldName|oldname|OldName\.js|OldName\.json|oldname\.html|_oldname\.sass" CinterWebApp -g '*.js' -g '*.json' -g '*.html' -g '*.sass' -g '*.md'
```

### B. JSON validity

```bash
python3 - <<'PY'
import json
files = [
  'CinterWebApp/static/Code/Workspaces/Workspaces.json',
  'CinterWebApp/static/Code/Workspaces/helperInfo.json',
  'CinterWebApp/static/Code/Workspaces/NewName/NewName.json',
]
for f in files:
  with open(f, 'r', encoding='utf-8') as fh:
    json.load(fh)
  print('OK', f)
PY
```

### C. Runtime smoke checks

- Workspace appears in switcher
- Workspace loads its HTML
- Workspace JS initializes without constructor errors
- Left/right drawer toggles still work
- Tooltips/onboarding appear for renamed workspace

## Known Gotcha

If onboarding appears but tooltips do not:

- Check whether onboarding is still active (tooltips are suppressed in onboarding mode).
- Confirm selectors in helper metadata match actual DOM targets.
- Confirm metadata was updated in `helperInfo.json`, not only workspace-local JSON.

## Minimal Rename Checklist

- `Workspaces.json` updated
- `CinterForge.js` workspace mapping updated
- JS include path updated
- Workspace folder/file names updated
- `helperInfo.json` updated
- Sass `@forward` updated
- icon filename/path updated
- full grep confirms no stale runtime references
