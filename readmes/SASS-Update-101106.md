# SASS Index Fix – November 6

I introduced a handful of root-level `@forward` stubs so that the imports used in `assets/sass/main.sass` resolve again when Hugo’s TOCSS step runs. Prior to this, Hugo was failing with `Can't find stylesheet to import` because the project referenced module names such as `@use 'components'` or `@use 'workspaces'` even though only nested folders existed (e.g., `assets/sass/components/_index.sass`). Sass module resolution requires a matching file (`components.sass`, `_components.sass`, or `components/_index.sass`), so I added the missing layer.

## Files Added

| File | Purpose |
| --- | --- |
| `assets/sass/_components.sass` | Forwards everything from `components/index` so `@use 'components'` works. |
| `assets/sass/_overlays.sass` | Forwards `overlays/index` so `@use 'overlays'` works. |
| `assets/sass/_properties.sass` | Forwards `properties/index` so `@use 'properties'` works. |
| `assets/sass/_system.sass` | Forwards `system/index` so `@use 'system'` works. |
| `assets/sass/_workspaces.sass` | Forwards `workspaces/index` so `@use 'workspaces'` works. |
| `assets/sass/workspaces/_index.sass` | Collects the individual workspace partials (tokens, widgets, generate, etc.) so the new `_workspaces.sass` can forward a single module. |

## Result

Running `sass --no-source-map assets/sass/main.sass` now completes successfully, and Hugo‘s `TOCSS-DART` step should no longer error out during `hugo` builds. Future additions only need to update the relevant `_index.sass` file or add a new root stub if we introduce another top-level import.
