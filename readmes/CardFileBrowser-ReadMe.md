# CardFileBrowser ReadMe

Welcome! This guide explains what the CardFileBrowser component does, how it is wired together, and the exact steps you need to follow to reuse it in a new workspace. It is intentionally written for engineers who are still getting familiar with the Cinter codebase, so feel free to copy the snippets and adapt them.

---

## What CardFileBrowser Does
- Renders the **folder tree** (left rail) and **image grid** (main panel) for AI Control Cards.
- Talks to the Cinter viewer service by calling `GET /gallery?scope=...&folder=...` and expects JSON describing folders and files.
- Auto-selects the newest folder, keeps counts in sync, and reacts to `generate:state` events so fresh generations appear without reloading.
- Emits data attributes (`data-cardInfo-*`) on each card so other UI pieces (CardPopover, detail panels, etc.) can hook in.

Internally the constructor:
1. Resolves base URLs (`data-cardfile-base-url` / `data-cardfile-base-urls`) and scope.
2. Locates the required DOM hooks (tree, grid, titles, status elements).
3. Fetches folders (`refresh()`), then selects a folder and fetches items (`selectFolder()`).
4. Listens for clicks on `[data-cardfile-folder]` buttons and for `generate:state` events so it can refresh when new content is created.

---

## DOM Anatomy

CardFileBrowser reads specific data attributes to find the elements it will manage:

| Data attribute | Required | Purpose |
| --- | --- | --- |
| `data-cardfile` | ✅ | Root container that you pass to `CardFile.mount(...)`.|
| `data-cardfile-gallery` | ✅ | Section that wraps the gallery header + grid. Used for busy states.|
| `data-cardfile-gallery-title` | ✅ | Displays the selected folder name.|
| `data-cardfile-gallery-meta` | ✅ | Shows item counts or “No items”.|
| `data-cardfile-gallery-grid` | ✅ | The grid where individual cards render.|
| `data-cardfile-tree` | ⬜ | Optional. When inside the root, the component populates it automatically. If the tree lives elsewhere, give the root an `id` and add `data-cardfile-owner="that-id"` on the external tree (see example below).|
| `data-cardfile-base-url(s)` | ⬜ | Sets the HTTP hosts to try when calling `/gallery`. Fallback is `http(s)://<host>:8080`.|
| `data-cardfile-image-base` | ⬜ | Host used for thumbnail `img` tags. Defaults to the first `baseUrl`.|
| `data-cardfile-scope` | ⬜ | Accepts `creations` (default), `templates`, or `cards`.|

> Tip: Use the existing partials (`cardfilefinder.html` or `cardfile.html`) unless you have a strong reason to hand-roll the markup—they already include the correct structure.

### Example: Markup with the Finder-style partial

```html
{{ $cardfileID := "collection-cardfile" }}

<details data-panel name="cardfile" open>
  <summary data-panel-summary>Card File</summary>
  <div class="finder-cardfile-toolbar">
    <button type="button"
            data-cardfile-grid-toggle
            aria-pressed="false"
            data-label-comfortable="Comfortable Grid"
            data-label-compact="Compact Grid">
      Comfortable Grid
    </button>
  </div>

  {{ partial "components/cardfilefinder.html" (dict
      "id" $cardfileID
      "scope" "creations"
      "baseUrl" ""
  ) }}
</details>

<!-- Optional external tree (sidebar) -->
<ul class="promptcard-tree__list"
    role="tree"
    data-cardfile-tree
    data-cardfile-owner="{{ $cardfileID }}"></ul>
```

If you prefer inline tree markup, use `components/cardfile.html` instead. It renders the tree and gallery together inside the `data-cardfile` root.

---

## Data & API Expectation

The component calls the viewer service with `fetch`. Each response should look like the following:

```json
{
  "folders": [
    {
      "name": "2024-06-01",
      "created": "2024-06-01T02:10:00Z",
      "itemCount": 12
    }
  ],
  "items": [
    {
      "name": "2024-06-01_001.jpg",
      "ext": ".jpg",
      "created": "2024-06-01T02:13:45Z",
      "size": 421337,
      "url": "http://your-host:8082/path/to/file"
    },
    {
      "name": "2024-06-01_001.json",
      "ext": ".json",
      "created": "2024-06-01T02:13:45Z",
      "size": 2019
    }
  ]
}
```

Important details:
- Folder entries need `name` (string) and optionally `created`, `itemCount`.
- Image entries are filtered to `.jpg` / `.jpeg`. Matching `.json` files are paired by base filename.
- The viewer service must support CORS when accessed from the web app (`mode: "cors"`).
- When multiple `baseUrls` are supplied, the browser tries them in order until one succeeds.

---

## Programmatic API

`CardFileBrowser` is exposed globally (see `static/Code/Components/CardFileBrowser.js`):

```js
const instance = CardFile.mount(rootElementOrSelector, {
  scope: "creations",             // optional, default "creations"
  baseUrls: ["http://host:8082"], // optional, array or single URL
  imageBase: "http://host:8082"   // optional
});

instance.refresh();        // Refetch folders + latest items.
instance.selectFolder("2024-06-01");
instance.destroy();        // Removes listeners & timers.

CardFile.unmount(rootElementOrSelector); // Convenience helper that calls destroy().
```

If you omit the options object, values are pulled from the element’s dataset. Most workspaces use dataset attributes so markup and scripts remain declarative.

---

## Adding CardFileBrowser to a New Workspace

Use the Finder workspace (`static/Code/Workspaces/Finder/Finder.js`) as a reference. The below checklist is the minimal set of steps to get a working browser.

### 1. Ensure the scripts are loaded
Confirm the workspace template includes `layouts/partials/loaders/jsCodeFiles.html`. That partial loads `Code/Components/CardFileBrowser.js`, `CardPopover.js`, and the workspace scripts.

### 2. Add the markup
Drop the Finder-style partial (or the combined `cardfile.html`) into your workspace layout. Give the root an `id` so you can target it from JavaScript and, if needed, link a sidebar tree with `data-cardfile-owner`.

### 3. Mount the browser in your workspace script

```js
// static/Code/Workspaces/MyWorkspace/MyWorkspace.js
MyWorkspace = function (cinter) {
  this.init(cinter);
};

MyWorkspace.prototype = {
  constructor: MyWorkspace,

  init: function (cinter) {
    this.gCinter = cinter;
    this.cardFileBrowser = null;
    this.viewerServiceBase = "http://" + window.location.hostname + ":8082";

    setTimeout(() => {
      this.setupCardFileBrowser();
    }, 0);
  },

  setupCardFileBrowser: function () {
    const host = document.querySelector("#my-cardfile");
    if (!host) {
      console.warn("[MyWorkspace] CardFile container not found");
      return;
    }

    const options = {
      baseUrls: [this.viewerServiceBase],
      imageBase: this.viewerServiceBase,
      scope: host.dataset.cardfileScope || "creations"
    };

    // Tear down any previous instance before remounting.
    CardFile.unmount(host);
    this.cardFileBrowser = CardFile.mount(host, options);
  },

  teardown: function () {
    CardFile.unmount("#my-cardfile");
    this.cardFileBrowser = null;
  }
};
```

Hook `teardown()` into whatever event the workspace uses to clean up (Finder listens for an `exit` event, for example).

### 4. Optional: Grid toggle and popovers
- Wire up `[data-cardfile-grid-toggle]` to flip CSS classes (see `FinderWorkspace.setupGridToggle()` for a ready-made implementation).
- Include `{{ partial "components/cardpopover.html" (dict "templateId" "your-cardpopover-template") }}` near the end of the layout if you want hover/click details.

---

## Troubleshooting Checklist
- **Blank tree:** Verify the viewer service returns `folders` and that the request is not blocked by CORS. Open DevTools → Network → `gallery?scope=...`.
- **Tree renders but grid stays empty:** The folder probably has no matching `.jpg` files or the JSON companions are missing. CardFileBrowser only displays JPEGs *with* `.json` siblings by default.
- **External tree does not highlight:** Check that the tree `<ul>` has `data-cardfile-owner` pointing to the ID of your root `data-cardfile` container.
- **Images are broken:** Confirm `data-cardfile-image-base` (or the `imageBase` option) points at the service that serves `/ai?folder=...&file=...`.
- **Multiple mounts:** Always unmount before remounting to avoid duplicate event listeners.

---

## Quick Reference
- HTML partials: `layouts/partials/components/cardfilefinder.html` and `layouts/partials/components/cardfile.html`
- Component source: `static/Code/Components/CardFileBrowser.js`
- Working integration example: `static/Code/Workspaces/Finder/Finder.js`
- Optional companion: `static/Code/Components/CardPopover.js`

With these pieces in place you should be able to drop CardFileBrowser into any new workspace and get an interactive, auto-refreshing gallery with minimal effort. Happy building!
