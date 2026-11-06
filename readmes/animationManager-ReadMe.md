# AnimationManager (Canonical ES Module)

Core orchestrator for CSS animations using HTML data‑attributes. Zero dependencies. Ships with AOS (animate‑on‑scroll), hover, sequence/stagger helpers, and a small plugin system.

`Assets/JS/animationManager.js` is the only supported implementation. The former `animationManager-suggest-a.js` implementation was never part of the production loader and is retired. Do not add new consumers to it.

## Overview

AnimationManager binds to elements via `data-animation` and drives timing/state with additional `data-anim-*` attributes. It uses `IntersectionObserver` for scroll‑based reveals and honors `prefers-reduced-motion` by default. You can control it directly from JS or declaratively in HTML, including parent‑driven group animations.

## Highlights

- AOS with `IntersectionObserver`
- Prefers‑reduced‑motion awareness (graceful reveal)
- Clean API: `init / register / unregister / play / stop / reset / replay / destroy`
- Lifecycle events: `animation:*` per element, and global `animationManager:*`
- Plugin system: `am.use(plugin)` (functions or objects with hooks)
- Sequences and stagger helpers
- Group animations via parent attributes (stagger/sequence)

## Quick Start

```html
<!-- Basic element animation -->
<div
  data-animation="slideInUp"
  data-anim-when="once"
  data-anim-duration="300"
  data-anim-delay="150"></div>

<script type="module">
  import { AnimationManager } from '/assets/js/animationManager.js'
  const am = new AnimationManager({ autoDiscover: true }).init()
  // Or play via JS
  // am.play(document.querySelector('div'), 'fadeIn', { durationMs: 400, delayMs: 50, iter: 1 })
</script>
```

## Data Attributes (Element)

- `data-animation`: CSS animation name (required to bind a keyframes rule)
- `data-anim-when`: `immediate | enter | once` (default: `immediate`)
- `data-anim-state`: `ready | playing | done` (managed by JS)
- `data-anim-duration`: milliseconds
- `data-anim-delay`: milliseconds
- `data-anim-easing`: CSS `animation-timing-function` such as `ease-out` or `cubic-bezier(...)`
- `data-anim-iter`: number or `infinite` (coerced to `1` if `when=once`)
- `data-anim-threshold`: IO threshold (e.g., `0.1` or comma list)
- `data-anim-root-margin`: IO rootMargin (e.g., `0px 0px -10%`)
- `data-anim-allow="essential"`: still animate under reduced‑motion

The `data-ani-*` spelling is deprecated. The manager temporarily reads `data-ani-duration` and `data-ani-delay` as compatibility aliases, but templates and new code must use `data-anim-*`. Remove the aliases after downstream templates are confirmed clean.

### Hover (opt‑in)

- `data-anim-hover`: animation on `mouseenter`
- `data-anim-hover-out`: animation on `mouseleave` (fallback: `reset()`)
- `data-anim-hover-once="true"`: detach hover after first enter

## Group Animations (Parent)

Parent‑driven orchestration of children via attributes:

- `data-anim-stagger="80"`: per‑child delay in ms (stagger mode)
- `data-anim-sequence="true"`: one by one (sequence mode)
- `data-anim-target": child selector (default: `[data-anim-item], [data-animation]`)
- `data-anim-name": default child animation (children may override with `data-anim-name`)
- `data-anim-wait="end"`: wait for completion (stagger/sequence)
- `data-anim-when`: `immediate | enter | once`
- Child helper: `data-anim-item` marks a child for grouping when it lacks `data-animation`

Examples:

```html
<!-- Stagger children -->
<div class="grid"
     data-anim-stagger="90"
     data-anim-target=".card"
     data-anim-name="fadeInUp"
     data-anim-when="enter">
  <div class="card" data-anim-item></div>
  <div class="card" data-anim-item></div>
  <div class="card" data-anim-item></div>
  <!-- more cards ... -->
  
</div>

<!-- Sequence children (one after another) -->
<div class="steps"
     data-anim-sequence="true"
     data-anim-target=".step"
     data-anim-name="fadeInUp"
     data-anim-wait="end"
     data-anim-when="once">
  <div class="step" data-anim-item></div>
  <div class="step" data-anim-item></div>
  <div class="step" data-anim-item></div>
</div>
```

Behavior details:

- GroupPlugin auto‑binds parents on `init()` and via a MutationObserver.
- Attribute changes (`target/name/wait/when/stagger/sequence`) reconfigure the group.
- Immediate groups re‑run when new children are added (for fine control, prefer targeting only new children via JS).
- Children under a group get `data-anim-when="group"` to avoid individual auto‑play.

## JavaScript API

```ts
am.init(): this
am.use(plugin): this
am.register(el): this
am.unregister(el): this
am.play(el, name?, { durationMs?, delayMs?, iter?, easing? }): this
am.playRun(el, name?, opts?): AnimationRun
am.stop(el): this
am.reset(el): this
am.replay(el): this
am.destroy(): this
am.sequence(steps, { waitForEnd = true }): Promise<this>
am.stagger(nodes, { eachMs = 80, name?, opts = {}, waitForEnd = false }): Promise<this>
am.sequenceRun(steps, opts?): AnimationRun
am.staggerRun(nodes, opts?): AnimationRun
```

Sequences and stagger:

```js
const steps = [
  document.querySelector('#heroTitle'),
  { el: document.querySelector('#heroSubtitle'), name: 'fadeInUp', opts: { delayMs: 100 } },
  { el: document.querySelector('#cta'), name: 'bounceIn', opts: { durationMs: 600 } },
]
await am.sequence(steps) // waits by default

const cards = [...document.querySelectorAll('.feature-card')]
await am.stagger(cards, { eachMs: 80, name: 'fadeInUp', opts: { durationMs: 400 } })

const run = am.playRun(document.querySelector('#heroTitle'), 'fadeIn')
run.pause()
run.resume()
await run.finished
run.replay()

Run handles expose `status` (`pending`, `running`, `paused`, `finished`, or `cancelled`) and a `finished` promise. `cancel()` invalidates completion callbacks and timers; `reset()` returns the element to its ready state. Existing `play()`, `sequence()`, and `stagger()` methods retain their manager/Promise compatibility returns.

Aggregate handles returned by `sequenceRun()` and `staggerRun()` propagate `cancel()` to their child runs. `destroy()`, `unregister()`, removed-node cleanup, and replacement by a newer run invalidate pending handles.
```

## Events

Per‑element (CustomEvent):

- `animation:register | unregister | beforeplay | play | stop | reset | replay | reduced | done`

Global (document):

- `animationManager:init | init:reduced-motion`

Events are bubbling `CustomEvent`s. The manager owns orchestration only; a future EnvironmentManager may coordinate lifecycle without replacing this API.

## Animation Catalog

Core animations defined in `Assets/SASS/core/_animation.sass` are:

`defaultState`, `fadeIn`, `fadeOut`, `zoomIn`, `zoomOut`, `rotateIn`, `rotateOut`, `slideInUp`, `slideInDown`, `slideInLeft`, `slideInRight`, `slideOutUp`, `slideOutDown`, `slideOutLeft`, `slideOutRight`, `flipInX`, `flipInY`, `flipOutX`, `flipOutY`, `hinge`, `hingeTopRight`, `hingeBottomLeft`, `hingeBottomRight`, `flash`, `shake`, `bounce`, `bounceIn`, `tada`, `swing`, `wobble`, `pulse`, `rubberBand`, `heartBeat`, `rotateY3D`, `doorOpenLeft3D`, `doorCloseLeft3D`, `doorOpenRight3D`, `popInZ`, `popOutZ`, `orbitY3D`, and `floatHover3D`.

Consumer-specific animations are defined beside their component: `dollyIn`/`dollyOut` and `slideInDownLight`/`slideOutDownLight`. Shared composition animations such as `cardFanOpen`/`cardFanClose` belong in the central animation library. A name without matching keyframes is a consumer error.

Motion timing tokens are available to SASS consumers through `core/tokens/_foundations.sass`: `$motion-duration` and `$motion-easing`. JavaScript consumers should pass the corresponding resolved CSS value through `data-anim-easing` or the `easing` play option.

## Debug Logging

Enable any of the following:

- `Cinter.Animation.debug(true)`
- `localStorage.AM_DEBUG = '1'`
- URL `?amdebug=1`
- `<body data-am-debug>`

Logs cover init, discovery, plugin use, IO enter/leave, register/unregister, play/stop/reset/replay (with names and timing), sequences/staggers, and group/hover actions.

## SPA Integration

Recommended flow per route:

```js
// Mount
Cinter.Animation.init({ root: routeContainer, autoDiscover: true })

// If you add elements dynamically (non‑group), call:
Cinter.Animation.register(el)

// Unmount
Cinter.Animation.destroy()
// Optionally: re‑init on next route
```

Notes:

- Group parents/children auto‑bind via GroupPlugin (no manual register needed).
- A manager-level discovery observer registers newly inserted `[data-animation]` nodes under `root`; GroupPlugin continues to coordinate grouped children.
- A lightweight GC observer cleans up when nodes are removed from the DOM.

## Accessibility

- If `prefers-reduced-motion: reduce` is active, elements are revealed without animation and marked `data-anim-state="done"` unless `data-anim-allow="essential"` is set.

## SSR

- The constructor safely handles missing `document`. Auto‑boot is guarded by runtime checks. For server usage, avoid calling `init()` unless a DOM is available.

## Troubleshooting

- Seeing multiple `play` logs for the same element? IO enter can fire repeatedly during transforms. The manager now skips re‑plays while `data-anim-state="playing"`.
- `once + infinite` hangs: iteration is coerced to `1` for `when=once`.
- Group not reacting to attribute changes: ensure you changed one of `data-anim-target`, `data-anim-name`, `data-anim-wait`, `data-anim-when`, `data-anim-stagger`, or `data-anim-sequence`.
