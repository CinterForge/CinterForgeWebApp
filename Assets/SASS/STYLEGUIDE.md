# SASS Style Guide (Conservative starter)

This document provides the minimal guidance and public API expectations for the project's SASS architecture. It's intentionally small and safe so it can be followed and extended.

## Goals
- Make tokens the single source of truth.
- Keep public mixins and helpers stable and documented.
- Namespace component selectors to avoid global collisions.
- Provide a lightweight linting/config scaffold for consistent edits.

## Token expectations
Place tokens in `core/tokens` and re-export them from `core/_variables.sass`.
Required maps (shapes expected by mixins/helpers):
- `$colors` — color palette used by `c()` helper
- `$space` — spacing scale used by `s()` helper
- `$radius` — border-radius scale used by `r()` helper
- `$breakpoints` — breakpoint sizes used by `respond()` mixin
- `$z-index-map` — named z-index values used by `z()` mixin
- `$glass-surfaces` — presets used by `glass()` mixin

Example usage in SASS:
```
// tokens are exposed via core/_variables.sass
.my-component
  padding: s('md')
  border-radius: r('sm')
  color: c('forge-text')
```

## Public mixins & helpers
Treat the following as the stable API for components:
- `glass()` — glass surface helper (presets + overrides)
- `respond()` — breakpoint wrapper
- `z()` — named z-index helper
- `cf-heading()` / `cf-body()` — typography helpers
- `ellipsis`, `hide-scrollbars`, `hairline` — small utilities

When adding new mixins, document them in this file with parameter expectations and required token keys.

## Component conventions
- Prefix public component classes with `cf-` or `c-` (e.g., `.cf-help-button`) to reduce collisions.
- Each component file should export a single top-level selector and nest its internals under that selector.
- Update `components/index` to explicitly `@forward` component modules so imports are predictable.

## Hugo integration / contract
- Templates should prefer `data-` attributes for JS-injected markup (e.g., `data-component="workspace-switcher"`).
- Document the minimal DOM structure a partial requires in `layouts/partials/` as a short comment block.

## Process & tooling
- Use `stylelint` with the conservative rules in the project `.stylelintrc`.
- Add new token keys only after updating `core/_variables.sass` and this guide.

## Where to extend
- Add more rules and examples to this file as the team converges on naming and token shapes.
