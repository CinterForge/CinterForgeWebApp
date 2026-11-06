+++
title = "Forge Workspace"
description = "Forge generation controls and output workflow."
workspace = "forge"
weight = 120
draft = false
+++

## Overview

Forge is optimized for generation workflows with prompt, template, and output controls.

## Notes

- Toolbar and prompt areas are fixed in the center canvas region.
- Card viewer and file modules live in the right panel.

## Tooltip Audit (Labels → Controls)

Source files:
- `layouts/workspace/forge.html`
- `static/Code/Workspaces/Forge/Forge.json` (`tooltips`)

| Label | Control | Tooltip Target Present? | Tooltip ID | Notes |
| --- | --- | --- | --- | --- |
| Strength | `#source-strength-input` | No | — | Source image strength slider has no tooltip entry. |
| Model | `#model-select` | Yes | `forge_model_tooltip` | Covered by model status tooltip. |
| Title | `#title-descriptor` | No | — | Title input has onboarding (`forge_title`) but no tooltip. |
| Size Ratio | `#aspect-ratio-select` | No | — | Hidden ratio selector has no tooltip entry. |
| (Lock toggle) | `#aspect-ratio-lock` | No | — | Hidden ratio lock has no tooltip entry. |
| Width | `#width-range` | No | — | Hidden width slider has no tooltip entry. |
| Height | `#height-range` | No | — | Hidden height slider has no tooltip entry. |
| Preset | `#style-select` | No | — | Style preset select has onboarding (`forge_style`) but no tooltip. |
| Keywords | `#style-descriptor` | Yes | `forge_style_tooltip` | Covered by style keyword tooltip. |
| Seed | `#seed-input` | No | — | Numeric seed field has no direct tooltip. |
| (Seed lock toggle) | `#seed-randomize` | Yes | `forge_seed_lock` | Covered by seed lock tooltip. |
| Steps | `#steps-range` | No | — | Steps slider has no tooltip entry. |
| Match | `#match-range` | No | — | Match slider has no tooltip entry. |
| Things to Avoid | `#avoid-text-input` | No | — | Negative prompt textarea has no tooltip entry. |
| Prompt | `#prompt-textarea-input` | No | — | Prompt has onboarding (`forge_prompt_write`) but no direct control tooltip entry. |
| Template | `#template-select` | No | — | Right-panel template picker has no tooltip entry. |

### Summary

- Total active label/control pairs audited: **16**
- With tooltip coverage: **3**
- Missing tooltip coverage: **13**

### Additional Tooltips Not In Label/Control Pair Audit

- `forge_prompt_hint` targets `label[for="prompt-textarea-input"]` (label-level tooltip, not a control tooltip).
- `forge_variation` targets `[data-tooltip="forge-variation"]` on the Generate Prompt action button.

### Related Note (Non-`for` Label Pattern)

- `drop_uploader` uses a wrapped label (`Select image(s)`) around the file input in `layouts/partials/components/drop_uploader.html` rather than a `label for="..."` pair. It is not included in the table above.
