# CinterForge CSS Architecture Reference

This is the working reference for the staged CSS architecture migration. It is intentionally descriptive during the pilot: Sass remains the executable source of truth.

## Current architecture

| Concern | Current source | Ownership/status |
| --- | --- | --- |
| Sass entrypoint | `Assets/SASS/main.sass` | Application composition |
| Foundations and legacy variables | `Assets/SASS/core/_variables.sass` | Executable token authority |
| Token forwarding | `Assets/SASS/core/tokens/_foundations.sass`, `Assets/SASS/system/_tokens.sass` | Foundation/system bridge |
| Shared components | `Assets/SASS/components/` | Component anatomy and states |
| Workspace composition | `Assets/SASS/workspaces/` | Placement and contextual layout |
| Overlays/utilities | `Assets/SASS/overlays/`, `Assets/SASS/system/_utilities.sass` | Cross-workspace behavior |
| Shared dropdown markup | `layouts/partials/components/popover_dropdown/` | Production Popover Dropdown |
| Dropdown interaction | `static/Code/Components/PopoverDropdown.js` | Popover/menu orchestration |
| Runtime UI | `PanelRenderer.js`, `CollectionBrowser.js`, `CardPopover.js` | Data and interaction orchestration |
| Legacy dropdown engine | `Assets/JS/bootstrap.js`, `Assets/JS/ui.js` | Inventory and gradual migration |

## Token hierarchy

```text
Brand → Primitive → Semantic → Component → Workspace
```

- **Brand:** identity values such as `$cinterforge-electric-blue`.
- **Primitive:** reusable scales such as `$space-md`, `$radius-lg`, and shadows.
- **Semantic:** role-based values such as action, panel, focus, and status colors.
- **Component:** anatomy and state values owned by a shared component.
- **Workspace:** real contextual layout values such as DS drawer width and catalog gap.

Sass maps remain authoritative. A future exported token reference may document these values, but it must not become a second executable source.

## Pilot cascade order

```css
@layer reset, tokens, base, components, patterns, workspaces, overlays, utilities, overrides;
```

The initial pilot is limited to the DS workspace. Existing unlayered application styles and legacy implementations remain in place until each usage has been verified.

## Ownership rules

- Components own anatomy and internal states.
- Patterns own composition of components.
- Workspaces own placement, grid, and contextual configuration.
- Runtime JavaScript owns data and interaction orchestration, not duplicate visual anatomy.
- The DS workspace demonstrates production components; it does not create alternate production implementations.

## Dropdown decision boundary

| Need | Preferred pattern | Status |
| --- | --- | --- |
| Ordinary form selection, sorting, filtering | Native `<select>` | Approved |
| Actions and commands | Popover Dropdown `menu` | Approved candidate |
| Rich custom selection | Popover Dropdown `select`/`listbox` | Approved candidate / experimental by semantics |
| Disclosure or panel content | `<details>/<summary>` | Native |
| Contextual information | Informational popover | Approved candidate |
| Generated content | Approved host pattern | Required for new work |

Legacy implementations are not removed by classification alone. Each active usage receives a source reference, behavior check, and migration decision.

### Tooltip and rights guidance

- Do not use native HTML `title` for new Design System UI. It is browser-owned, inconsistently styleable, and does not provide a dependable accessible interaction model.
- Use the metadata-driven `HelperOverlay` for concise, non-interactive help attached to a control or label. It owns hover, focus, delay, and the current tooltip-enabled preference.
- Use `CinterPopoverDropdown` for longer or interactive contextual information, including Library rights and license details. Keep the short license label in a dedicated rights/license field and display it as a chip; keep the complete wording in the popover or helper content.
- Collection category chips and matching Library header selectors share the category color, border, and text treatment. Rights remain semantically separate from `story_info`.

The DS workspace demonstrates these rules with the `BSD-2-Clause` rights chip and the full `BSD-2-Clause via Open Adventure story/data release` explanation.

## Legacy JavaScript audit checkpoint

The legacy JavaScript audit found two different kinds of files:

- `Assets/JS/bootstrap.js` is third-party Bootstrap v3.3.7. It is loaded only by `config/staging/params.toml`; the default bundle does not include it.
- `Assets/JS/ui.js` is CinterForge-owned utility code, loaded by `config/_default/params.toml`. It provides generic menu, segmented-control, tab, and toggle behavior.

The staging site was built successfully and its generated HTML/runtime assets contain no Bootstrap data-API callsites, Bootstrap jQuery calls, or active `ui.js` selectors. Source/runtime inspection also found no confirmed consumers of `data-menu-trigger`, `data-segmented`, `data-tabs`, `data-action="toggle"`, or Bootstrap `data-toggle` patterns outside the legacy implementation itself. Production dropdowns currently use `PopoverDropdown.js` and the shared `popover_dropdown` partials; workspace drawer behavior is owned by workspace controllers.

This is a pre-removal checkpoint, not permission to delete either file. The next migration action is to perform a temporary staging build with Bootstrap excluded, verify representative staging pages and console output, then remove the staging inclusion if that check passes. `ui.js` requires a separate runtime check for dynamically generated markup before it is removed from the default bundle.

### Rights categories and status colors

Rights presentation must be based on normalized policy metadata, not on an ad hoc color assigned to a license label. The short license label belongs in the chip; the complete obligation belongs in the Helper tooltip or rich popover.

| Rights category | Representative licenses | Status color | Policy meaning |
| --- | --- | --- | --- |
| Unrestricted | CC0, Public Domain | Green | Commercial use and modification are generally allowed; attribution is generally not required for CC0. |
| Permissive attribution | MIT, BSD-2-Clause, BSD-3-Clause, Apache 2.0, CC BY | Pale green or teal | Commercial use is generally allowed, with attribution, notice, or license obligations. |
| Conditional use | CC BY-NC 4.0, OpenRAIL variants | Yellow or amber | Additional conditions apply; commercial use may be prohibited or restricted. |
| Restricted or review required | Copyrighted, proprietary, unknown, `Other`, or blank | Gray or red | Do not expose for reuse until rights are verified. |

The current Collection/DS example exposes `BSD-2-Clause`. The broader application also contains metadata for CC BY-NC 4.0, BSD 3-Clause, MIT, Apache 2.0, OpenRAIL variants, `Other`, and unspecified values, primarily in generative-model data. Those values must not be assumed to describe Collection story cards.

Use normalized metadata such as `rights.id`, `rights.category`, `rights.commercialUse`, `rights.attribution`, `rights.redistribution`, `rights.modification`, and `rights.reviewRequired` to drive color, filtering, explanatory text, and reuse eligibility. `BSD-2-Clause` is permissive attribution—not unrestricted—because its notices and disclaimer must be preserved. CC0 is the clearest unrestricted category; Public Domain may require jurisdiction-aware wording.

## Known issue: overlapping token access modules

The project currently has two active `_tokens.sass` modules with different but partially overlapping responsibilities:

- `Assets/SASS/system/_tokens.sass` emits runtime `--ui-*` custom properties.
- `Assets/SASS/workspaces/_tokens.sass` exposes Sass helpers and aliases for shared foundation values.

Both consume the foundational maps from `Assets/SASS/core/tokens/_foundations.sass`, and both expose overlapping spacing, radius, and related values. The files are not duplicate authorities, but their naming and boundaries make the token pipeline harder to understand. Some emitted variables and helper functions also have no current consumers.

### Suggested next steps

1. Create a shared token-access module under `Assets/SASS/core/tokens/` for common Sass accessors such as `space()`, `radius()`, `shadow()`, `color()`, and shared lookup functions.
2. Reduce `workspaces/_tokens.sass` to workspace-specific access and compatibility forwarding.
3. Refactor `system/_tokens.sass` into a focused CSS custom-property output layer, preserving existing `--ui-*` variables during migration.
4. Classify each token as active, reference-only, future candidate, legacy compatibility, or unused before removing anything.
5. Add semantic, component, and workspace token maps only where ownership is clear; do not merge those data responsibilities into the output layer.
6. Compile and visually compare the DS, dropdown, drawer, and representative workspaces after each step.

This is a staged architecture improvement, not a reason to delete or globally rename tokens immediately.

## Known issue: workspace token façade location

`Assets/SASS/workspaces/_tokens.sass` currently exists inside the workspace directory even though its primary responsibility is shared Sass access to foundation values. It is imported by multiple workspace stylesheets and still provides the public `ws.*` variables and functions used by existing workspace code. It should not be treated as a workspace token authority, and it should not be removed until those consumers are migrated.

### Migration plan

1. Inventory every `workspaces/_tokens.sass` import and every `ws.*` consumer, including compatibility and commented examples.
2. Expand `Assets/SASS/core/tokens/_access.sass` to provide the shared access API required by those consumers.
3. Convert workspace files incrementally from `@use './tokens' as ws` to the shared access module, preserving local aliases where they express workspace layout or composition.
4. Retain a temporary compatibility façade at the old path while the workspace migration is in progress; do not duplicate token values in it.
5. Remove or retire `workspaces/_tokens.sass` only after all active consumers, Sass entrypoints, and documentation references have been verified.
6. Compile with both supported Sass paths, build Hugo, and compare representative workspace output before and after each migration group.

The target architecture is shared foundation access under `core/tokens/`, with workspace files owning only contextual layout and composition tokens.

### Sass compatibility note

Keep Sass definitions and compositions on a single physical line where the current compiler requires it. This includes maps, lists, nested map/list values, function arguments, mixin compositions, and other multiline Sass constructs. The project must continue to pass both Dart Sass and LibSass compatibility checks; multiline formatting has caused compiler failures in this codebase. Preserve the existing compact one-line style when adding or reorganizing token definitions, accessors, and compositions.

## Validation contract

Every pilot change is checked through Hugo build, Sass compilation, JavaScript syntax/runtime behavior, keyboard and focus behavior, accessibility semantics, and representative visual states. Review stops before layer adoption expands beyond DS and the dropdown family.
