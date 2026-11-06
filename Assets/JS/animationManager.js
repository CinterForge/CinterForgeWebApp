/* ===========================================================================
 * AnimationManager — Core animation orchestrator (ES module)
 * ---------------------------------------------------------------------------
 * Drives CSS animations via data-attributes. Zero dependencies.
 *
 * Highlights
 *  • AOS (animate-on-scroll) with IntersectionObserver
 *  • Prefers-reduced-motion awareness (graceful reveal)
 *  • Clean API: init/register/unregister/play/stop/reset/replay
 *  • Events (CustomEvent): animation:* lifecycle hooks
 *  • Plugin system: am.use(plugin) with lifecycle callbacks
 *  • Sequences & stagger helpers
 *  • Group animations via parent data-attributes (stagger/sequence)
 *  • Per-element observer options via data-anim-threshold/root-margin
 *
 * Data attributes (HTML)
 *  data-animation="slideInUp"           // required to bind a CSS @keyframes rule
 *  data-anim-when="enter|once|immediate"// default: immediate ("group" is reserved)
 *  data-anim-state="ready|playing|done" // managed by JS; you can seed with "ready"
 *  data-anim-duration="300"             // ms
 *  data-anim-delay="150"                // ms
 *  data-anim-easing="ease-out"          // CSS animation-timing-function
 *  data-anim-iter="1|infinite"          // iteration count
 *  data-anim-threshold="0.1"            // IO threshold for this element
 *  data-anim-root-margin="0px 0px -10%" // IO rootMargin for this element
 *  data-anim-allow="essential"          // still animate under reduced-motion
 *  data-anim-hover="rubberBand"         // play this animation on mouseenter (opt-in)
 *  data-anim-hover-out="fadeOut"        // optional: play on mouseleave; else reset()
 *  data-anim-hover-once="true"          // optional: detach hover after first run
 *
 * Parent group attributes (HTML)
 *  data-anim-stagger="80"               // per-child delay in ms (stagger mode)
 *  data-anim-sequence="true"            // sequence mode: children play one-by-one
 *  data-anim-target=".card"             // child selector (default: [data-anim-item], [data-animation])
 *  data-anim-name="fadeInUp"            // default child animation (overridable per-child)
 *  data-anim-wait="end"                 // wait for child completion (stagger/sequence)
 *  data-anim-when="immediate|enter|once"// when to trigger the group
 *
 * Child helpers (HTML)
 *  data-anim-item                       // marks child for group when it lacks data-animation
 *  data-anim-name="..."                 // per-child override for group default name
*/

// ============================== Hover Plugin ===============================
// Built-in plugin: enables on-hover animations via data attributes.
//  data-anim-hover="NAME"         → animation to play on mouseenter
//  data-anim-hover-out="NAME"     → optional animation for mouseleave
//  data-anim-hover-once="true"    → remove listeners after first enter


/**
* Example
*  <div
*    data-animation="slideInUp"
*    data-anim-when="once"
*    data-anim-state="ready"
*    data-anim-duration="300"
*    data-anim-delay="150"></div>
*
* Usage (JS)
*  import { AnimationManager } from '/assets/js/animationManager.js'
*  const am = new AnimationManager({ autoDiscover: true }).init()
*  am.play(el, 'fadeIn', { durationMs: 400, delayMs: 50, iter: 1 })
*
* API quickref (JS)
*  am.init(): this
*  am.use(plugin): this                      // function or object with hooks
*  am.register(el): this                     // observe/play based on data-anim-when
*  am.unregister(el): this
 *  am.play(el, name?, { durationMs, delayMs, iter, easing }): this
 *  am.playRun(el, name?, { durationMs, delayMs, iter, easing }): AnimationRun
*  am.stop(el): this
*  am.reset(el): this
*  am.replay(el): this
*  am.destroy(): this                         // teardown observers and plugin observers
*  am.sequence(steps, { waitForEnd=true }): Promise<this>
*  am.stagger(nodes, { eachMs=80, name?, opts={}, waitForEnd=false }): Promise<this>
*
* Sequences (JS)
*  // Steps can be elements or objects with per-step overrides
*  const steps = [
*    document.querySelector('#heroTitle'),
*    { el: document.querySelector('#heroSubtitle'), name: 'fadeInUp', opts: { delayMs: 100 } },
*    { el: document.querySelector('#cta'), name: 'bounceIn', opts: { durationMs: 600 } },
*  ]
*  // Waits for each step to finish by default (waitForEnd=true)
*  await am.sequence(steps)
*  // Or run without waiting per step
*  // await am.sequence(steps, { waitForEnd: false })
*
* Stagger (JS)
*  // Apply the same animation to a list with incremental delay
*  const cards = Array.from(document.querySelectorAll('.feature-card'))
*  am.stagger(cards, {
*    eachMs: 80,                // delay added per item index
*    name: 'fadeInUp',          // default animation name (optional)
*    opts: { durationMs: 400 }, // per-item base options
*    waitForEnd: false          // when true, resolves after the last card ends
*  })
*
* Notes
*  • Respects prefers-reduced-motion: reveals elements without animating unless marked essential.
*  • Group plugin installs a MutationObserver to auto-bind new parents on pages without manual init.
*  • For frameworks/routers, you can manage lifecycle via am.register()/am.reset() as needed.
*
* Debug logging
*  • Enable via: Cinter.Animation.debug(true)
*  • Or set: localStorage.AM_DEBUG = '1'
*  • Or add to URL: ?amdebug=1
*  • Or add to <body>: data-am-debug
*  Logs:
*   - init lifecycle, plugin use, discovery and observers
*   - register/unregister/observe decisions per element
*   - play/stop/reset (with names and timing), sequence/stagger
*   - group/hover plugin actions and IO enter/leave
*
* Group via parent (HTML)
*  <!-- Stagger children -->
*  <div class="grid"
*       data-anim-stagger="90"
*       data-anim-target=".card"
*       data-anim-name="fadeInUp"
*       data-anim-when="enter">
*    <div class="card" data-anim-item></div>
*    <div class="card" data-anim-item></div>
*    <div class="card" data-anim-item></div>
*  </div>
*
*  <!-- Sequence children (one after another) -->
*  <div class="steps"
*       data-anim-sequence="true"
*       data-anim-target=".step"
*       data-anim-name="fadeInUp"
*       data-anim-wait="end"
*       data-anim-when="once">
*    <div class="step" data-anim-item></div>
*    <div class="step" data-anim-item></div>
*    <div class="step" data-anim-item></div>
*  </div>
*
* NOTE: This file intentionally avoids any framework bindings. Hook your router
* or component lifecycle to am.register()/am.reset() as needed.
* ========================================================================== */

const HoverPlugin = {
  /** called for each registered element */
  onRegister(el, am) {
    const hoverName = el.getAttribute('data-anim-hover');
    if (!hoverName) return;

    const once = el.getAttribute('data-anim-hover-once') === 'true';
    const leaveName = el.getAttribute('data-anim-hover-out');

    const onEnter = () => {
      am.play(el, hoverName, { iter: 1 });
      if (once) {
        el.removeEventListener('mouseenter', onEnter);
        el.removeEventListener('mouseleave', onLeave);
      }
    };
    const onLeave = () => {
      if (leaveName) {
        am.play(el, leaveName, { iter: 1 });
      } else {
        am.reset(el);
      }
    };

    // Store handlers for cleanup
    el.__amHoverHandlers = { onEnter, onLeave };
    el.addEventListener('mouseenter', onEnter);
    el.addEventListener('mouseleave', onLeave);
    try { am && am._log('hover:attach', { el: am._elSig(el), enter: hoverName, leave: leaveName, once }); } catch (_) { }
  },

  /** cleanup when element is unregistered */
  onUnregister(el/*, am */) {
    const h = el.__amHoverHandlers;
    if (!h) return;
    el.removeEventListener('mouseenter', h.onEnter);
    el.removeEventListener('mouseleave', h.onLeave);
    delete el.__amHoverHandlers;
  },
};

// ============================== Group Plugin ===============================
// Enables parent-driven group animations via HTML data-attributes.
// Parent attributes:
//  - data-anim-stagger="80"           → per-item delay in ms
//  - data-anim-sequence="true"        → play children one after another
//  - data-anim-target=".card"         → selector for children to animate
//       defaults to "[data-anim-item], [data-animation]"
//  - data-anim-name="fadeInUp"        → default animation for children
//  - data-anim-wait="end"             → wait for each child to finish
//  - data-anim-when="immediate|enter|once" → when to trigger group
// Child helpers (optional):
//  - data-anim-name on child overrides parent's name for that element
//  - data-anim-item marks elements to include even without data-animation
const GroupPlugin = {
  onUse(am) {
    // Pre-scan existing DOM and install dynamic observer early.
    this._ensureParents(am);
    this._ensureObserver(am);
    try { am && am._log('group:onUse') } catch (_) { }
  },
  onRegister(el, am) {
    // If a child with data-animation lives under a group parent, mark it so
    // AM does not auto-play it. The group will orchestrate it instead.
    const parent = el.closest('[data-anim-stagger], [data-anim-sequence]')
    if (!parent) return
    el.setAttribute('data-anim-when', 'group')
  },

  onInit(am) {
    this._ensureParents(am);
    this._ensureObserver(am);
  },

  onIntersect(entry, am) {
    const parent = entry.target
    const conf = parent && parent.__amGroupConf
    if (!conf) return

    // Only respond to intersections for group parents
    if (entry.isIntersecting) {
      if (conf.when === 'enter' || conf.when === 'once') {
        try { am && am._log('group:io:enter', { parent: am._elSig(parent), mode: conf.mode }) } catch (_) { }
        this._runGroup(parent, am)
        if (conf.when === 'once') {
          conf.done = true
          const key = am._observerKeyByEl.get(parent)
          const io = key && am._observers.get(key)
          io && io.unobserve(parent)
        }
      }
    } else if (conf.when === 'enter') {
      // Leaving viewport: reset children to pre-play state
      try { am && am._log('group:io:leave', { parent: am._elSig(parent) }) } catch (_) { }
      if (conf.run && typeof conf.run.cancel === 'function') conf.run.cancel('group-leave')
      conf.run = null
      this._collectChildren(parent, conf).forEach((el) => am.reset(el))
    }
  },

  _setupParent(parent, am) {
    const hasStagger = parent.hasAttribute('data-anim-stagger')
    const hasSequence = parent.hasAttribute('data-anim-sequence')
    if (!hasStagger && !hasSequence) return

    const when = (parent.getAttribute('data-anim-when') || 'immediate').toLowerCase()
    const targetSel = parent.getAttribute('data-anim-target') || '[data-anim-item], [data-animation]'
    const name = parent.getAttribute('data-anim-name') || null
    const waitForEnd = (parent.getAttribute('data-anim-wait') || '').toLowerCase() === 'end'
    const eachMs = parseInt(parent.getAttribute('data-anim-stagger') || '80', 10)

    const prev = parent.__amGroupConf || {}
    const nextConf = {
      mode: hasSequence ? 'sequence' : 'stagger',
      targetSel,
      name,
      waitForEnd,
      eachMs,
      when,
      // preserve done only when semantics unchanged
      done: prev.done === true && when === prev.when ? true : false,
    }
    parent.__amGroupConf = nextConf

    parent.setAttribute('data-anim-group', nextConf.mode)
    try { am && am._log('group:setup', { parent: am._elSig(parent), conf: nextConf }) } catch (_) { }

    if (when === 'immediate') {
      // Run after current call stack to let initial CSS apply
      setTimeout(() => this._runGroup(parent, am), 0)
    } else {
      // Observe parent using AM's IO so plugin receives onIntersect events
      const io = am._ioForElement(parent)
      io && io.observe(parent)
    }

    // If children already declare data-animation, mark them to avoid auto AOS
    // interfering; they will be triggered by the group instead.
    this._collectChildren(parent, nextConf).forEach((el) => {
      if (el.hasAttribute('data-animation')) {
        el.setAttribute('data-anim-when', 'group')
      }
    })

    // For enter/once semantics, prep children so they are hidden until triggered
    if (when !== 'immediate' && !(am.respectReducedMotion && am._prefersReducedMotion())) {
      this._collectChildren(parent, nextConf).forEach((el) => {
        try { am._prep(el) } catch (_) { }
      })
    }
  },

  _ensureParents(am) {
    const scope = (am.root || document)
    const parents = Array.from(scope.querySelectorAll('[data-anim-stagger], [data-anim-sequence]'))
    parents.forEach((p) => this._setupParent(p, am))
  },

  _ensureObserver(am) {
    if (am.__amGroupMO || am.autoDiscover === false) return
    const doc = (am.root || document)
    const rootNode = (doc && doc.nodeType === 9 /* DOCUMENT_NODE */) ? doc.documentElement : doc
    if (!rootNode || !rootNode.querySelectorAll) return
    const observedAttrs = ['data-anim-stagger', 'data-anim-sequence', 'data-anim-target', 'data-anim-name', 'data-anim-wait', 'data-anim-when']
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList') {
          m.addedNodes && m.addedNodes.forEach((node) => {
            this._scanNodeForParents(node, am)
            // If a new node lands under an immediate group, rerun the group
            try {
              if (node && node.closest) {
                const parent = node.closest('[data-anim-stagger], [data-anim-sequence]')
                const conf = parent && parent.__amGroupConf
                if (conf && conf.when === 'immediate' && !conf.done) {
                  this._runGroup(parent, am)
                }
              }
            } catch (_) { }
          })
        } else if (m.type === 'attributes') {
          const el = m.target
          if (!(el instanceof Element)) continue
          if (
            el.hasAttribute('data-anim-stagger') ||
            el.hasAttribute('data-anim-sequence') ||
            m.attributeName === 'data-anim-target' ||
            m.attributeName === 'data-anim-name' ||
            m.attributeName === 'data-anim-wait' ||
            m.attributeName === 'data-anim-when'
          ) {
            // Re-setup (idempotent) to refresh conf
            this._setupParent(el, am)
          }
        }
      }
    })
    try {
      mo.observe(rootNode, { subtree: true, childList: true, attributes: true, attributeFilter: observedAttrs })
      am.__amGroupMO = mo
      try { am && am._log('group:observer:installed') } catch (_) { }
    } catch (_) { }
  },

  _scanNodeForParents(node, am) {
    if (!(node && node.querySelectorAll)) return
    // The node itself may be a parent
    if (node.hasAttribute && (node.hasAttribute('data-anim-stagger') || node.hasAttribute('data-anim-sequence'))) {
      this._setupParent(node, am)
    }
    // And any descendants
    const found = node.querySelectorAll('[data-anim-stagger], [data-anim-sequence]')
    found && found.forEach((p) => this._setupParent(p, am))
  },

  _collectChildren(parent, conf) {
    try {
      return Array.from(parent.querySelectorAll(conf.targetSel))
    } catch (_) {
      // If the selector is invalid, fall back to data-anim-item and data-animation
      return Array.from(parent.querySelectorAll('[data-anim-item], [data-animation]'))
    }
  },

  async _runGroup(parent, am) {
    const conf = parent.__amGroupConf
    if (!conf || conf.done) return

    // Respect reduced motion globally
    if (am.respectReducedMotion && am._prefersReducedMotion() && parent.getAttribute('data-anim-allow') !== 'essential') {
      this._collectChildren(parent, conf).forEach((el) => am._applyReducedMotion(el))
      conf.done = true
      return
    }

    const children = this._collectChildren(parent, conf)
    if (!children.length) return

    if (conf.mode === 'stagger') {
      try { am && am._log('group:stagger', { parent: am._elSig(parent), count: children.length, eachMs: conf.eachMs, name: conf.name }) } catch (_) { }
      const run = typeof am.staggerRun === 'function'
        ? am.staggerRun(children, {
          eachMs: Number.isFinite(conf.eachMs) ? conf.eachMs : 80,
          name: conf.name || null,
          opts: {},
          waitForEnd: !!conf.waitForEnd,
        })
        : null
      conf.run = run
      if (run) await run.finished
      else await am.stagger(children, {
        eachMs: Number.isFinite(conf.eachMs) ? conf.eachMs : 80,
        name: conf.name || null,
        opts: {},
        waitForEnd: !!conf.waitForEnd,
      })
    } else {
      const steps = children.map((el) => ({
        el,
        name: el.getAttribute('data-anim-name') || el.getAttribute('data-animation') || conf.name || null,
        opts: {},
      }))
      try { am && am._log('group:sequence', { parent: am._elSig(parent), count: steps.length }) } catch (_) { }
      const run = typeof am.sequenceRun === 'function' ? am.sequenceRun(steps, { waitForEnd: !!conf.waitForEnd }) : null
      conf.run = run
      if (run) await run.finished
      else await am.sequence(steps, { waitForEnd: !!conf.waitForEnd })
    }
    conf.run = null
  },
};



export class AnimationManager {
  /**
   * @param {Object} opts
   * @param {HTMLElement|Document} [opts.root=document]
   * @param {string}  [opts.rootMargin='0px 0px -10%']
   * @param {number|number[]} [opts.threshold=0.1]
   * @param {boolean} [opts.autoDiscover=true]    // scan DOM for [data-animation]
   * @param {boolean} [opts.respectReducedMotion=true]
   * @param {boolean} [opts.autoBootObserver=true] // create default IO immediately
   * @param {boolean} [opts.legacyAttributeWarnings=true]
   */
  constructor(opts = {}) {
    const doc = (typeof document !== 'undefined') ? document : null
    this.root = opts.root || doc
    this.defaultOptions = {
      rootMargin: opts.rootMargin ?? '0px 0px -10%',
      threshold: opts.threshold ?? 0.1,
    }
    this.autoDiscover = opts.autoDiscover !== false
    this.respectReducedMotion = opts.respectReducedMotion !== false
    this.autoBootObserver = opts.autoBootObserver !== false
    this.legacyAttributeWarnings = opts.legacyAttributeWarnings !== false

    /** @type {Map<string, IntersectionObserver>} */
    this._observers = new Map()
    /** @type {WeakMap<Element, string>} */
    this._observerKeyByEl = new WeakMap()
    /** @type {Set<Element>} */
    this._tracked = new Set()
    /** @type {Array<Function|Object>} */
    this._plugins = []
    this._runId = 0
    this._runs = new Map()
    this._runByEl = new WeakMap()

    this._onIntersect = this._onIntersect.bind(this)

    // Debug flag can be toggled via Cinter.Animation.debug(true) or globals.
    this.debug = false
  }

  /** Initialize IO, discover elements, notify plugins */
  init() {
    this._log('init:start', { autoDiscover: this.autoDiscover, respectReducedMotion: this.respectReducedMotion, autoBootObserver: this.autoBootObserver })
    this._ensureDiscoveryObserver()
    if (this.respectReducedMotion && this._prefersReducedMotion()) {
      if (this.autoDiscover) this._discover().forEach((el) => this._applyReducedMotion(el))
      this._emitGlobal('init:reduced-motion')
      this._log('init:reduced-motion')
      this._plugins.forEach((p) => this._callHook(p, 'onInit', this))
      return this
    }

    if (this.autoBootObserver) {
      this._getObserver(this.defaultOptions)
      this._log('observer:default', this.defaultOptions)
    }

    if (this.autoDiscover) {
      const found = this._discover()
      this._log('discover', { count: found.length })
      found.forEach((el) => this.register(el))
    }

    this._emitGlobal('init')
    this._log('init:done')
    this._plugins.forEach((p) => this._callHook(p, 'onInit', this))

    // Lightweight GC: unregister elements removed from the DOM
    if (!this.__amGC) {
      const rootNode = (this.root && this.root.nodeType === 9) ? this.root.documentElement : this.root
      if (rootNode && rootNode.querySelectorAll) {
        this.__amGC = new MutationObserver(() => {
          this._tracked.forEach((el) => { if (!el.isConnected) this.unregister(el) })
        })
        try { this.__amGC.observe(rootNode, { childList: true, subtree: true }) } catch (_) { }
      }
    }
    return this
  }

  /** Plugin system: function(plugin) or object with hooks */
  use(plugin) {
    if (!plugin) return this
    this._plugins.push(plugin)
    this._callHook(plugin, 'onUse', this)
    this._log('plugin:use', this._pluginName(plugin))
    return this
  }

  /** Query all animated nodes */
  _discover() {
    return Array.from(this.root.querySelectorAll('[data-animation]'))
  }

  /** Register animated nodes added after init under the configured root. */
  _ensureDiscoveryObserver() {
    if (this.__amDiscoveryMO || !this.root || typeof MutationObserver === 'undefined') return
    const rootNode = this.root.nodeType === 9 ? this.root.documentElement : this.root
    if (!rootNode || !rootNode.querySelectorAll) return
    this.__amDiscoveryMO = new MutationObserver((mutations) => {
      if (!this.autoDiscover) return
      mutations.forEach(({ addedNodes }) => {
        Array.from(addedNodes).forEach((node) => {
          if (!node || node.nodeType !== 1) return
          const found = []
          if (node.matches && node.matches('[data-animation]')) found.push(node)
          if (node.querySelectorAll) found.push(...node.querySelectorAll('[data-animation]'))
          found.forEach((el) => this.register(el))
        })
      })
    })
    try { this.__amDiscoveryMO.observe(rootNode, { childList: true, subtree: true }) } catch (_) { this.__amDiscoveryMO = null }
  }

  /** Reduced-motion toggle */
  _prefersReducedMotion() {
    return typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  /** Get (or create) an IO for a given options set */
  _getObserver(opts) {
    const key = this._observerKey(opts)
    let io = this._observers.get(key)
    if (!io) {
      io = new IntersectionObserver(this._onIntersect, opts)
      this._observers.set(key, io)
    }
    return io
  }

  _observerKey(opts) {
    const thr = Array.isArray(opts.threshold) ? opts.threshold.join(',') : String(opts.threshold)
    return `${opts.rootMargin}::${thr}`
  }

  /** Choose an IO for an element based on data attributes or defaults */
  _ioForElement(el) {
    const rm = el.getAttribute('data-anim-root-margin') || this.defaultOptions.rootMargin
    const thrAttr = el.getAttribute('data-anim-threshold')
    const thr = thrAttr && thrAttr.includes(',')
      ? thrAttr.split(',').map((t) => parseFloat(t.trim())).filter((n) => Number.isFinite(n))
      : (thrAttr != null ? parseFloat(thrAttr) : this.defaultOptions.threshold)

    const opts = { rootMargin: rm, threshold: (thr == null || Number.isNaN(thr)) ? this.defaultOptions.threshold : thr }
    const io = this._getObserver(opts)
    const key = this._observerKey(opts)
    this._observerKeyByEl.set(el, key)
    return io
  }

  /** Register an element for AOS observation */
  register(el) {
    if (!el || this._tracked.has(el)) return this
    this._normalizeLegacyAttributes(el)
    this._tracked.add(el)
    this._dispatch(el, 'animation:register')
    this._plugins.forEach((p) => this._callHook(p, 'onRegister', el, this))

    const when = (el.getAttribute('data-anim-when') || 'immediate').toLowerCase()
    this._log('register', { el: this._elSig(el), when })

    if (this.respectReducedMotion && this._prefersReducedMotion() && el.getAttribute('data-anim-allow') !== 'essential') {
      this._applyReducedMotion(el)
      return this
    }

    if (when === 'immediate') {
      this.play(el)
    } else if (when === 'group') {
      // Children orchestrated by GroupPlugin; prep but do not observe
      this._prep(el)
      return this
    } else {
      this._prep(el)
      const io = this._ioForElement(el)
      this._log('observe', { el: this._elSig(el), key: this._observerKeyByEl.get(el) })
      io.observe(el)
    }
    return this
  }

  /** Stop observing */
  unregister(el) {
    if (!el) return this
    this._invalidateRun(el, 'unregistered')
    const key = this._observerKeyByEl.get(el)
    if (key) {
      const io = this._observers.get(key)
      io && io.unobserve(el)
      this._observerKeyByEl.delete(el)
    } else {
      // also try all IOs as fallback
      this._observers.forEach((io) => io.unobserve(el))
    }
    this._tracked.delete(el)
    this._dispatch(el, 'animation:unregister')
    this._plugins.forEach((p) => this._callHook(p, 'onUnregister', el, this))
    this._log('unregister', { el: this._elSig(el) })
    // Clear any pending enter lock timers
    try { if (el.__amEnterLockTimer) { clearTimeout(el.__amEnterLockTimer); el.__amEnterLockTimer = null; el.__amEnterLock = false; } } catch (_) { }
    return this
  }

  /** IO callback */
  _onIntersect(entries) {
    for (const entry of entries) {
      const el = entry.target
      const when = (el.getAttribute('data-anim-when') || 'immediate').toLowerCase()
      this._plugins.forEach((p) => this._callHook(p, 'onIntersect', entry, this))

      if (entry.isIntersecting) {
        if (when === 'enter' || when === 'once') {
          this._log('io:enter', { el: this._elSig(el), when })
          // Avoid re-triggering while already playing; wait for animationend
          if (el.getAttribute('data-anim-state') === 'playing') {
            this._log('play:skip', { el: this._elSig(el), reason: 'already playing' })
          } else {
            this.play(el)
          }
        }
      } else if (when === 'enter') {
        this._log('io:leave', { el: this._elSig(el) })
        // For enter semantics, avoid resetting while the element is still animating in.
        // A moving element can transiently dip below IO threshold due to transforms.
        if (el.__amEnterLock) {
          // still in initial enter animation window; skip reset
          continue
        }
        this.reset(el)
      }
    }
  }

  /** Prepare AOS state */
  _prep(el) {
    if (!el.hasAttribute('data-anim-state')) el.setAttribute('data-anim-state', 'ready')
    el.style.visibility = 'hidden'
    el.style.opacity = '0'
  }

  /** Reduced motion behavior: reveal and mark done */
  _applyReducedMotion(el) {
    el.style.visibility = ''
    el.style.opacity = ''
    el.style.animation = 'none'
    el.setAttribute('data-anim-state', 'done')
    this._dispatch(el, 'animation:reduced')
    this._log('reduced-motion:reveal', { el: this._elSig(el) })
  }

  /** Public: play (or replay). If name provided, sets data-animation first */
  play(el, name = null, opts = {}) {
    this._playElement(el, name, opts)
    return this
  }

  /** Start an animation and return a cancellable per-run handle. */
  playRun(el, name = null, opts = {}) {
    const run = this._createRun(el, name, opts)
    if (!run) return null
    this._playElement(el, name, opts, run)
    return run
  }

  _playElement(el, name = null, opts = {}, run = null) {
    if (!el) return this
    this._normalizeLegacyAttributes(el)

    if (this.respectReducedMotion && this._prefersReducedMotion() && el.getAttribute('data-anim-allow') !== 'essential') {
      this._applyReducedMotion(el)
      if (run) this._finishRun(run, 'finished', 'reduced-motion')
      return this
    }

    // If already playing and no name change requested, skip to avoid loops
    if (!name && el.getAttribute('data-anim-state') === 'playing' && !run) {
      this._log('play:skip', { el: this._elSig(el), reason: 'already playing' })
      return this
    }

    if (name) el.setAttribute('data-animation', name)

    // User-specified timing overrides data- attributes
    const durationMs = this._coerceMs(opts.durationMs ?? el.getAttribute('data-anim-duration'))
    const delayMs = this._coerceMs(opts.delayMs ?? el.getAttribute('data-anim-delay'))
    const easing = opts.easing ?? el.getAttribute('data-anim-easing')
    const iter = opts.iter ?? el.getAttribute('data-anim-iter') ?? 1

    if (durationMs != null) el.style.animationDuration = `${durationMs}ms`
    if (delayMs != null) el.style.animationDelay = `${delayMs}ms`
    if (easing != null && String(easing).trim()) el.style.animationTimingFunction = String(easing).trim()
    // Coerce iteration for once: avoid infinite animations hanging completion
    const isOnce = (el.getAttribute('data-anim-when') || '').toLowerCase() === 'once'
    const iterIsInfinite = String(iter).toLowerCase() === 'infinite'
    const effectiveIter = (isOnce && iterIsInfinite) ? 1 : iter
    if (effectiveIter != null) el.style.animationIterationCount = `${effectiveIter}`

    this._dispatch(el, 'animation:beforeplay')
    el.setAttribute('data-anim-state', 'playing')
    el.style.visibility = 'visible'
    el.style.opacity = ''

    const animName = this._getComputedAnimationName(el)
    if (animName && animName !== 'none') this._retrigger(el)

    const firedName = el.getAttribute('data-animation')
    this._dispatch(el, 'animation:play', { name: firedName })
    this._log('play', { el: this._elSig(el), name: firedName, durationMs, delayMs, iter: effectiveIter })

    if (run) {
      this._watchRun(run)
    } else if ((el.getAttribute('data-anim-when') || '').toLowerCase() === 'once') {
      this._markDoneAfterPlay(el)
    }

    // Guard: if using enter semantics, set a short-lived lock to prevent
    // IO-driven resets during the initial animation window.
    const when = (el.getAttribute('data-anim-when') || 'immediate').toLowerCase()
    if (when === 'enter') {
      const base = 1000 // default if no explicit duration
      const endMs = (durationMs != null ? durationMs : base) + (delayMs != null ? delayMs : 0)
      try { clearTimeout(el.__amEnterLockTimer) } catch (_) { }
      el.__amEnterLock = true
      el.__amEnterLockTimer = setTimeout(() => { el.__amEnterLock = false; el.__amEnterLockTimer = null }, Math.max(0, endMs + 30))
    }
    return this
  }

  /** Start an animation while retaining the manager-returning play API. */
  _createRun(el, name, opts) {
    if (!el && name !== null) return null
    const previous = el ? this._runByEl.get(el) : null
    if (previous && !['finished', 'cancelled', 'reset'].includes(previous.status)) previous.cancel('replaced')
    if (el) {
      // A cancelled run leaves the element paused at its current frame. Clear
      // that presentation before starting the next run so it can render again.
      el.style.animationPlayState = ''
      el.style.visibility = 'hidden'
      el.style.opacity = '0'
    }
    const manager = this
    const run = {
      id: ++this._runId,
      el,
      name: name || (el && el.getAttribute('data-animation')) || null,
      status: 'pending',
      finished: null,
      pause() { if (run.status === 'running') { el.style.animationPlayState = 'paused'; run.status = 'paused' } return run },
      resume() { if (run.status === 'paused') { el.style.animationPlayState = 'running'; run.status = 'running' } return run },
      cancel(reason = 'cancelled') { manager._finishRun(run, 'cancelled', reason); return run },
      reset() { manager.reset(el); return run },
      replay() { return manager.playRun(el, run.name, opts) },
    }
    run.finished = new Promise((resolve) => { run._resolve = resolve })
    this._runs.set(run.id, run)
    if (el) this._runByEl.set(el, run)
    return run
  }

  _watchRun(run) {
    const el = run.el
    if (this._runByEl.get(el) !== run) return
    run.status = 'running'
    const onEnd = (event) => {
      if (event && event.target !== el) return
      this._finishRun(run, 'finished')
    }
    run._onEnd = onEnd
    el.addEventListener('animationend', onEnd)
    const duration = this._coerceMs(el.style.animationDuration) || 1000
    const delay = this._coerceMs(el.style.animationDelay) || 0
    const iterations = String(el.style.animationIterationCount || 1).toLowerCase()
    const count = iterations === 'infinite' ? 1 : (parseFloat(iterations) || 1)
    run._timer = setTimeout(() => this._finishRun(run, 'finished', 'timeout'), Math.min(30000, Math.max(50, duration * count + delay + 100)))
  }

  _finishRun(run, status, reason = null) {
    if (!run || ['finished', 'cancelled', 'reset'].includes(run.status)) return
    if (run._onEnd && run.el) run.el.removeEventListener('animationend', run._onEnd)
    if (run._timer) clearTimeout(run._timer)
    run.status = status
    if (run.el && this._runByEl.get(run.el) === run) this._runByEl.delete(run.el)
    this._runs.delete(run.id)
    if (status === 'cancelled') {
      if (run.el) {
        run.el.style.animationPlayState = 'paused'
        run.el.setAttribute('data-anim-state', 'cancelled')
        this._dispatch(run.el, 'animation:cancel', { runId: run.id, reason })
      }
    } else if (status === 'finished' && run.el) {
      run.el.setAttribute('data-anim-state', 'done')
      this._dispatch(run.el, 'animation:done', { runId: run.id, reason })
    }
    run._resolve(run)
  }

  _invalidateRun(el, reason = 'invalidated') {
    const run = this._runByEl.get(el)
    if (run) run.cancel(reason)
  }

  /** Public: stop current animation (preserves final frame) */
  stop(el) {
    if (!el) return this
    el.style.animationPlayState = 'paused'
    el.setAttribute('data-anim-state', 'stopped')
    this._dispatch(el, 'animation:stop')
    this._log('stop', { el: this._elSig(el) })
    return this
  }

  /** Public: reset to pre-play state (useful for AOS enter/leave) */
  reset(el) {
    if (!el) return this
    this._invalidateRun(el, 'reset')
    el.style.removeProperty('animation')
    el.style.animationName = ''
    el.style.animationDuration = ''
    el.style.animationDelay = ''
    el.style.animationTimingFunction = ''
    el.style.animationIterationCount = ''
    el.style.animationPlayState = ''
    el.setAttribute('data-anim-state', 'ready')
    el.style.visibility = 'hidden'
    el.style.opacity = '0'
    this._dispatch(el, 'animation:reset')
    this._log('reset', { el: this._elSig(el) })
    // Clear any pending enter lock timers
    try { if (el.__amEnterLockTimer) { clearTimeout(el.__amEnterLockTimer); el.__amEnterLockTimer = null; el.__amEnterLock = false; } } catch (_) { }
    return this
  }

  /** Public: replay convenience */
  replay(el) {
    if (!el) return this
    this._dispatch(el, 'animation:replay')
    this._log('replay', { el: this._elSig(el), name: el.getAttribute('data-animation') })
    this._retrigger(el)
    return this
  }

  /** Public: teardown observers and cleanup */
  destroy() {
    try {
      this._runs.forEach((run) => this._finishRun(run, 'cancelled', 'destroyed'))

      // Disconnect all IntersectionObservers
      this._observers.forEach((io) => { try { io.disconnect() } catch (_) { } })
      this._observers.clear()
      // Reset IO element key map before unregistering
      this._observerKeyByEl = new WeakMap()

      // Unregister tracked elements (triggers plugin cleanup)
      this._tracked.forEach((el) => { try { this.unregister(el) } catch (_) { } })
      this._tracked.clear()

      // Disconnect Group MutationObserver if present
      if (this.__amGroupMO && typeof this.__amGroupMO.disconnect === 'function') {
        try { this.__amGroupMO.disconnect() } catch (_) { }
      }
      this.__amGroupMO = null

      if (this.__amDiscoveryMO && typeof this.__amDiscoveryMO.disconnect === 'function') {
        try { this.__amDiscoveryMO.disconnect() } catch (_) { }
      }
      this.__amDiscoveryMO = null

      // Disconnect GC observer if present
      if (this.__amGC && typeof this.__amGC.disconnect === 'function') {
        try { this.__amGC.disconnect() } catch (_) { }
      }
      this.__amGC = null
    } catch (_) { }
    this._log('destroy')
    return this
  }

  /** Mark done after first animation end */
  _markDoneAfterPlay(el) {
    const onEnd = () => {
      el.removeEventListener('animationend', onEnd)
      el.setAttribute('data-anim-state', 'done')
      el.style.visibility = 'visible'
      el.style.opacity = ''
      this._dispatch(el, 'animation:done')
      this.unregister(el) // stop observing once-only items
    }
    el.addEventListener('animationend', onEnd, { once: true })
  }

  /** Retrigger by toggling animation-name */
  _retrigger(el) {
    const current = this._getComputedAnimationName(el)
    if (!current || current === 'none') return
    el.style.animationName = 'none'
    // force reflow
    // eslint-disable-next-line no-unused-expressions
    void el.offsetWidth
    el.style.animationName = ''
  }

  /** Computed animation-name (takes first if comma list) */
  _getComputedAnimationName(el) {
    const cs = window.getComputedStyle(el)
    const name = cs.animationName || ''
    return String(name).split(',')[0].trim()
  }

  /** Coerce ms */
  _coerceMs(v) {
    if (v == null) return null
    if (typeof v === 'number') return v
    const n = parseFloat(v)
    return Number.isFinite(n) ? n : null
  }

  /** Normalize the pre-AnimationManager data-ani-* spelling at the boundary. */
  _normalizeLegacyAttributes(el) {
    const aliases = { 'data-ani-duration': 'data-anim-duration', 'data-ani-delay': 'data-anim-delay' }
    Object.entries(aliases).forEach(([legacy, canonical]) => {
      if (!el.hasAttribute(legacy) || el.hasAttribute(canonical)) return
      el.setAttribute(canonical, el.getAttribute(legacy))
      if (this.legacyAttributeWarnings) this._log('deprecated-attribute', { legacy, canonical, el: this._elSig(el) })
    })
  }

  /* ========================= Events & Plugins ============================= */
  _dispatch(el, type, detail = {}) {
    try {
      el.dispatchEvent(new CustomEvent(type, { bubbles: true, detail }))
    } catch (_) {
      // SSR or older envs, ignore
    }
  }

  _emitGlobal(type, detail = {}) {
    try {
      document.dispatchEvent(new CustomEvent(`animationManager:${type}`, { bubbles: true, detail }))
    } catch (_) { }
    this._log('event', { type, detail })
  }

  _callHook(plugin, hook, ...args) {
    if (!plugin) return
    // function plugin
    if (typeof plugin === 'function') {
      if (hook === 'onUse') return plugin(this)
      return // functions only run once on use
    }
    // object plugin
    const fn = plugin && plugin[hook]
    if (typeof fn === 'function') try { fn.apply(plugin, args) } catch (_) { }
  }

  // -------------------------- Debug helpers -------------------------------
  _pluginName(plugin) {
    if (!plugin) return 'unknown'
    if (plugin === HoverPlugin) return 'HoverPlugin'
    if (plugin === GroupPlugin) return 'GroupPlugin'
    return plugin.name || (plugin.constructor && plugin.constructor.name) || 'plugin'
  }
  _elSig(el) {
    try {
      if (!el) return '(null)'
      let s = el.tagName ? el.tagName.toLowerCase() : 'node'
      if (el.id) s += '#' + el.id
      if (el.className && typeof el.className === 'string') {
        const cls = el.className.trim().split(/\s+/).slice(0, 2).join('.')
        if (cls) s += '.' + cls
      }
      const an = el.getAttribute && el.getAttribute('data-animation')
      if (an) s += `[${an}]`
      return s
    } catch (_) { return '(el)' }
  }
  _debugEnabled() {
    try {
      //I need control over this - falco
      // if (typeof window === 'undefined') return false
      // if (window.__AM_DEBUG) return true
      // if (document && document.body && document.body.hasAttribute('data-am-debug')) return true
      // if (window.localStorage && window.localStorage.getItem('AM_DEBUG') === '1') return true
      // if (window.location && /(?:^|[?&])amdebug(?:=1|=true)?(?:&|$)/i.test(window.location.search)) return true
      return this.debug
    } catch (_) { }
    return false
  }
  _log(...args) { if (this._debugEnabled()) { try { console.log('[AM]', ...args) } catch (_) { } } }

  /* ====================== Sequences & Stagger ============================= */
  /**
   * Play a sequence of steps.
   * steps: Array<Element | { el:Element, name?:string, opts?:{durationMs,delayMs,iter} }>
   * opts: { waitForEnd:boolean=true }
   */
  async sequence(steps = [], opts = {}) {
    const waitForEnd = opts.waitForEnd !== false
    this._log('sequence:start', { count: steps.length, waitForEnd })
    for (const step of steps) {
      const el = step && step.el ? step.el : step
      const name = step && step.name ? step.name : null
      const sopts = step && step.opts ? step.opts : {}

      if (!el) continue
      this.play(el, name, sopts)

      if (waitForEnd && !(this.respectReducedMotion && this._prefersReducedMotion())) {
        await this._waitForAnimationEndOrTimeout(el)
      }
    }
    this._log('sequence:done')
    return this
  }

  /** Run a sequence with a cancellable aggregate handle. */
  sequenceRun(steps = [], opts = {}) {
    return this._compositeRun((run) => (async () => {
      const waitForEnd = opts.waitForEnd !== false
      for (const step of steps) {
        if (run.status === 'cancelled') break
        const el = step && step.el ? step.el : step
        if (!el) continue
        const child = this.playRun(el, step && step.name ? step.name : null, step && step.opts ? step.opts : {})
        run.children.push(child)
        if (waitForEnd && child) await child.finished
      }
      if (run.status !== 'cancelled') this._finishRun(run, 'finished')
    })())
  }

  /** Stagger a group of elements */
  async stagger(elements = [], { eachMs = 80, name = null, opts = {}, waitForEnd = false } = {}) {
    this._log('stagger:start', { count: elements.length, eachMs, name, waitForEnd })

    const waiters = []
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]
      const local = { ...opts, delayMs: (opts.delayMs || 0) + i * eachMs }
      this.play(el, name, local)
      if (waitForEnd && !(this.respectReducedMotion && this._prefersReducedMotion())) {
        waiters.push(this._waitForAnimationEndOrTimeout(el))
      }
    }

    if (waiters.length) {
      await Promise.all(waiters)
    }

    this._log('stagger:done')
    return this
  }

  /** Run a stagger with a cancellable aggregate handle. */
  staggerRun(elements = [], options = {}) {
    const { eachMs = 80, name = null, opts = {}, waitForEnd = false } = options
    return this._compositeRun((run) => (async () => {
      const children = elements.map((el, index) => this.playRun(el, name, { ...opts, delayMs: (opts.delayMs || 0) + index * eachMs }))
      run.children.push(...children)
      if (waitForEnd) await Promise.all(children.filter(Boolean).map((child) => child.finished))
      if (run.status !== 'cancelled') this._finishRun(run, 'finished')
    })())
  }

  _compositeRun(start) {
    const run = this._createRun(null, null, {})
    run.children = []
    run.pause = () => { run.children.forEach((child) => child && child.pause()); run.status = 'paused'; return run }
    run.resume = () => { run.children.forEach((child) => child && child.resume()); run.status = 'running'; return run }
    run.cancel = (reason = 'cancelled') => {
      run.children.forEach((child) => child && child.cancel(reason))
      this._finishRun(run, 'cancelled', reason)
      return run
    }
    run.reset = () => { run.children.forEach((child) => child && child.reset()); return run }
    run.replay = () => run
    start(run).catch((error) => this._finishRun(run, 'cancelled', error && error.message ? error.message : 'error'))
    return run
  }

  _waitForAnimationEnd(el) {
    return new Promise((resolve) => {
      const done = () => { el.removeEventListener('animationend', done); resolve() }
      el.addEventListener('animationend', done, { once: true })
    })
  }

  _cssTimeToMs(str) {
    if (!str) return NaN
    const first = String(str).split(',')[0].trim()
    if (!first) return NaN
    if (/ms$/i.test(first)) return parseFloat(first)
    if (/s$/i.test(first)) return parseFloat(first) * 1000
    const n = parseFloat(first)
    return Number.isFinite(n) ? n : NaN
  }

  _waitForAnimationEndOrTimeout(el, fallbackMs = 5000) {
    return new Promise((resolve) => {
      let timeoutMs = fallbackMs
      try {
        const cs = window.getComputedStyle(el)
        const d = this._cssTimeToMs(cs.animationDuration)
        const dl = this._cssTimeToMs(cs.animationDelay)
        if (Number.isFinite(d) && Number.isFinite(dl)) {
          timeoutMs = Math.min(30000, Math.max(50, Math.round((d + dl) * 1.5 + 30)))
        }
      } catch (_) { }

      let done = false
      const cleanup = () => {
        if (done) return
        done = true
        try { el.removeEventListener('animationend', onEnd) } catch (_) { }
        clearTimeout(timer)
        resolve()
      }
      const onEnd = () => cleanup()
      const timer = setTimeout(cleanup, timeoutMs)
      try { el.addEventListener('animationend', onEnd, { once: true }) } catch (_) { /* no-op */ }
    })
  }
}

// Optional: auto-boot in the browser. Comment out for manual control.
if (typeof window !== 'undefined') {
  if (!window.__AnimationManager) {
    const __am = new AnimationManager();
    __am.use(HoverPlugin);
    __am.use(GroupPlugin);
    window.__AnimationManager = __am.init();
    if (__am._debugEnabled()) console.log('[AM] auto-booted and initialized')
  }
}


// ===========================================================================
// Cinter bridge (optional): expose a tiny facade so a parent can init/manage AM
// Pattern mirrors other Cinter APIs (e.g., DropUploader.init(...)).
// Usage:
//   Cinter.cinterParentObject.Animation.init({ autoDiscover:true }, () => { /* ready */ })
//   Cinter.cinterParentObject.Animation.play(el, 'fadeIn', { durationMs:300 })
//   Cinter.cinterParentObject.Animation.register(el)
// ===========================================================================
(function attachCinterAnimationBridge() {
  if (typeof window === 'undefined') return;
  const g = window;
  g.Cinter = g.Cinter || {};

  const Bridge = {
    /** @type {AnimationManager|null} */
    _am: null,

    /**
     * Initialize the manager once and store on both Bridge and window.__AnimationManager.
     * @param {Object} [opts]
     * @param {Function} [onReady]
     */
    init(opts = {}, onReady) {
      if (this._am) { try { onReady && onReady(this._am); } catch (_) { } return this._am; }
      // If the module auto-booted, re-use that instance, otherwise create one.
      const am = (g.__AnimationManager instanceof AnimationManager)
        ? g.__AnimationManager
        : (() => {
          const __am = new AnimationManager(opts);
          __am.use(HoverPlugin);
          __am.use(GroupPlugin);
          const inst = __am.init();
          if (inst._debugEnabled()) console.log('[AM] Cinter.Animation.init() created instance')
          return inst;
        })();
      this._am = am;
      g.__AnimationManager = am;
      try { onReady && onReady(am); } catch (_) { }
      if (am && am._debugEnabled()) console.log('[AM] Cinter.Animation ready')
      return am;
    },

    /** Get current manager instance (or null). */
    get am() {
      return this._am || (g.__AnimationManager instanceof AnimationManager ? g.__AnimationManager : null);
    },

    // ---- pass-through helpers ----
    use(plugin) { const am = this.am; return am ? (am.use(plugin), this) : this; },
    register(el) { const am = this.am; return am ? am.register(el) : this; },
    unregister(el) { const am = this.am; return am ? am.unregister(el) : this; },
    play(el, name = null, opts = {}) { const am = this.am; return am ? am.play(el, name, opts) : this; },
    playRun(el, name = null, opts = {}) { const am = this.am; return am ? am.playRun(el, name, opts) : null; },
    stop(el) { const am = this.am; return am ? am.stop(el) : this; },
    reset(el) { const am = this.am; return am ? am.reset(el) : this; },
    replay(el) { const am = this.am; return am ? am.replay(el) : this; },
    sequence(steps = [], opts = {}) { const am = this.am; return am ? am.sequence(steps, opts) : this; },
    sequenceRun(steps = [], opts = {}) { const am = this.am; return am ? am.sequenceRun(steps, opts) : null; },
    stagger(elements = [], opts = {}) { const am = this.am; return am ? am.stagger(elements, opts) : this; },
    staggerRun(elements = [], opts = {}) { const am = this.am; return am ? am.staggerRun(elements, opts) : null; },
    destroy() { const am = this.am; if (am) { try { am.destroy() } catch (_) { } if (am && am._debugEnabled()) console.log('[AM] Cinter.Animation destroyed'); } return this; },
    debug(on = false) {
      const am = this.am; if (!am) { try { window.__AM_DEBUG = !!on; } catch (_) { } return this; }
      am.debug = !!on; try { window.__AM_DEBUG = !!on; } catch (_) { }
      // console.log('[AM] debug', on ? 'enabled' : 'disabled')
      return this;
    },
  };

  // Expose under Cinter namespace and on cinterParentObject if present
  g.Cinter.Animation = Bridge;
  if (g.Cinter && g.Cinter.cinterParentObject) {
    g.Cinter.cinterParentObject.Animation = Bridge;
  }
})();
