# Foundation Inventory

This inventory records the current foundation sources and their known consumers. It is a migration map, not a declaration that every consumer has already adopted semantic tokens.

| Foundation | Current authority | Known consumers | Status |
| --- | --- | --- | --- |
| Color | `core/tokens/_foundations.sass` → `$colors` | System tokens, mixins, workspace themes, component states | Semantic migration in progress |
| Typography | `core/tokens/_foundations.sass` → `$cf-fs-*`; `core/_fonts.sass` | DS typography, system/base text, workspace labels | Approved scale; consumer audit ongoing |
| Spacing | `$space`; workspace token helpers | Workspace shells, panels, toolbars, DS examples | Approved scale |
| Radius | `$radius`; workspace token helpers | Panels, controls, cards, dropdowns, workspace surfaces | Approved scale |
| Shadows | `$shadow`; glass/component maps | Cards, glass surfaces, workspace switcher, overlays | Mixed semantic and legacy usage |
| Motion | `core/tokens/_foundations.sass` → `$motion-duration`, `$motion-easing`; `core/_animation.sass` keyframes; `Assets/JS/animationManager.js` orchestration | Workspace entry/exit animations, drawers, panels, viewers, SettingsPanel feedback | Approved contract; consumer migration ongoing |
| Icons | Sprite partials and static icon assets | Toolbars, drawer controls, workspace switcher, actions | Source audit required |
| Background stacks | `$background-stacks` | Forge, Brewery, DS, workspace shells | Approved pattern; names need consumer map |
| Glass/material surfaces | `$glass-surfaces`; component surface maps | Panels, workspace shells, switcher, overlays | Mixed shared and local usage |
| Borders/focus | `$colors` border roles, component-local focus rules | Controls, menus, drawers, accessibility states | Consolidation staged |
| Responsive rules | `$breakpoints`, workspace media queries, DS container queries | Workspace grids, drawers, DS examples | Viewport/container split in pilot |

## Surface variants found in the codebase

| Variant | Source | Consumers | Classification |
| --- | --- | --- | --- |
| Solid popover | `components/_popover.sass` | Solid informational/action popovers | Shared component variant |
| Dark overlay | `components/_popover.sass`, `overlays/_settings_panel.sass` | Overlays and settings | Shared overlay variant |
| Glass popover | `components/_popover.sass` | Contextual popovers | Shared component variant |
| Forge panel | `$glass-surfaces`, `mixins.glass('forge-panel')` | Forge/ViewAR panels | Branded material variant |
| Workspace switcher | `$workspace-switcher` | Global workspace navigation | Navigation-specific surface |
| Workspace panel shells | Forge/ViewAR workspace Sass | Drawers, canvas panels, sheets | Workspace-owned composition |

## Audit rules

- A token is not considered migrated because it appears in the catalog.
- New component styles should consume semantic roles where available.
- Existing consumers remain unchanged until mapped and visually verified.
- One-off values should remain local unless they express a repeated role.
- Legacy consumers must identify their replacement candidate before removal.

## Immediate audit targets

1. Dropdown and popover surfaces: map color, border, radius, shadow, spacing, focus, and motion consumers.
2. DS drawer and panel composition: map workspace tokens separately from component anatomy.
3. Shared controls: identify raw values that duplicate semantic roles.
