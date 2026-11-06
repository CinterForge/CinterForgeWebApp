# Retired Partial Files

These partials were retired during **Phase 3: Canonical Sidebar Renderer**.
They are kept here for reference and potential rollback, but are no longer
loaded by the application.

## Retired Files

| File | Replaced by | Reason |
| --- | --- | --- |
| `presentation-hybrid.html` | `collection_panel_list.html` (variant=hybrid) | Fragmented renderer; logic consolidated into canonical panel list |
| `presentation-panel.html` | `collection_panel_list.html` (variant=panel) | Fragmented renderer; logic consolidated into canonical panel list |
| `presentation-classic.html` | `collection_panel_list.html` (variant=classic) | Fragmented renderer; logic consolidated into canonical panel list |
| `hybrid-tree.html` | `sidebar_tree.html` (variant=hybrid) | Two tree renderers with different class names; consolidated into one |
| `legacy-tree.html` | `sidebar_tree.html` (variant=legacy) | Two tree renderers with different class names; consolidated into one |

## Migration Path

- All three presentation variants now flow through `collection_panel_list.html`
  with a `variant` parameter controlling CSS class names.
- All tree rendering now flows through `sidebar_tree.html` with a `variant`
  parameter controlling class names (`collection-tree__*` vs `card__*`).
- `panel_body.html` was updated to accept and pass through a `variant` parameter.

## Rollback

To restore a retired partial, copy it back to the parent directory and update
the calling partial to reference it directly again.
