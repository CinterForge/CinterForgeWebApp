# CinterForge Components

Shared component managers and UI behavior live in this directory. Motion uses
the central AnimationManager vocabulary from `Assets/SASS/core/_animation.sass`.

## Motion vocabulary

- `placeIn` / `placeOut`: foreground-to-working-plane transitions.
- `surfaceIn` / `surfaceOut`: behind-the-plane transitions.
- `cardFanOpen` / `cardFanClose`: shared card-stack composition transitions.

Components may override animation custom properties locally, but should not
duplicate shared keyframes. Brewery uses `cardFanOpen` with its own stagger and
fan-offset values.

## Sound vocabulary

Components should call the canonical SoundManager through semantic sound IDs.
WorkspaceSwitcher and ContextualWorkspaceSwitcher use `workspace-hover-in`,
`workspace-hover-out`, and `workspace-select` for workspace item feedback. The
contextual switcher applies the hover pair to both its workspace list and
Navigation Rail.


## Store overlay

The Store is mounted once in `layouts/_default/index.html`, not in the workspace registry. The global Profile menu dispatches `open-store-panel` through `Cinter.HandleCommand`. Any other global control can use that same command or `data-action="open-store-panel"`. The native dialog keeps the current workspace, selection and session intact.

- `content/store/index.md` owns the editorial copy (not a separately rendered page).
- `~/cfdev/store.json` is the developer-owned Store catalog, consumed by the standard WebApp/Terminal lifecycle and Stripe provisioning. Companion is App Store-only; set its `app_store_url` to the actual listing when available.
- `layouts/partials/overlays/store_panel.html` and `Assets/SASS/overlays/_store_panel.sass` own markup and shared-theme styling.
- `StorePanel.js` owns product detail, comparisons, non-overlapping cart selection and the checkout handoff.

No commerce service is configured by default. The original mock acquisition and checkout emit `cinterforge:store-action` with `demo: true` and never change entitlements. To enable live actions, the commerce owner must register `CinterStorePanel.setBackend({ checkout, getTerminal })`. Both functions are asynchronous and receive only `{skus: [...]}` or `{sku: "terminal"}`. The adapter owns authenticated requests, authoritative price validation, the payment-provider handoff and entitlement reconciliation; the Store does not create prices, receipts or ownership. An adapter may return `{message: "..."}` for status display. A rejected operation retains the cart and displays the error; no fallback, retry or successful-purchase claim is made. `setBackend(null)` returns to explicit preview mode.
