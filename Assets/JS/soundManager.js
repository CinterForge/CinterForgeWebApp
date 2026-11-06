/* Native Web Audio SoundManager. */
(function (global) {
  "use strict";
  class SoundManager {
    constructor(options) {
      options = options || {};
      this.debug = options.debug === true;
      this.manifest = new Map(); this.buffers = new Map(); this.pendingBuffers = new Map(); this.failed = new Map(); this.active = new Map(); this.loops = new Map(); this.queued = [];
      this.buses = Object.assign({ music: 1, ambient: 1, ui: 1, sfx: 1, notification: 1, startup: 1 }, options.buses);
      this.settings = { muted: false, volume: 1 }; this.context = null; this.masterGain = null; this.busNodes = new Map(); this._nextHandle = 1; this._initialized = false; this._destroyed = false;
      this._unlockHandler = this._unlockHandler.bind(this);
    }
    init() {
      if (this._initialized && !this._destroyed) return this;
      this._destroyed = false; this._initialized = true;
      this._log("initialized", { listeners: true });
      if (global.document) {
        ["pointerdown", "keydown", "touchstart"].forEach(type => document.addEventListener(type, this._unlockHandler, { passive: true }));
      }
      return this;
    }
    _createContext() {
      if (this.context || this._destroyed) return this.context;
      const Context = global.AudioContext || global.webkitAudioContext;
      if (!Context) return null;
      try {
        this.context = new Context(); this.masterGain = this.context.createGain(); this.masterGain.connect(this.context.destination);
        Object.keys(this.buses).forEach(name => { const node = this.context.createGain(); node.gain.value = this.buses[name]; node.connect(this.masterGain); this.busNodes.set(name, node); });
        this._applyMasterGain();
      } catch (error) { this.context = null; this._report("context-failed", { error: String(error) }); }
      return this.context;
    }
    async _unlockHandler() { try { await this.unlock(); } catch (_) { } }
    async unlock() { const before = this.context ? this.context.state : "unavailable"; this._log("unlock-requested", { context: before }); const context = this._createContext(); if (!context) { this._log("unlock-unavailable", { context: "unavailable" }); return false; } if (context.state === "suspended") await context.resume(); if (context.state === "running") { await this._decodePendingBuffers(); this._flushQueued(); this._removeUnlockListeners(); } this._log("unlock-complete", { before, context: context.state, backend: context.state === "running" ? "webaudio" : "htmlaudio" }); return context.state === "running"; }
    _normalizeDefinition(name, sources, bus, volume) { return { name, sources: (Array.isArray(sources) ? sources : [sources]).filter(Boolean), bus: this.buses[bus] != null ? bus : "sfx", volume: volume == null ? 1 : this._clamp(volume) }; }
    async load(name, sources, bus, volume) {
      const definition = this._normalizeDefinition(name, sources, bus, volume); this.manifest.set(name, definition); if (this.buffers.has(name) || this.pendingBuffers.has(name)) return this.buffers.get(name) || null;
      for (const url of definition.sources) { try { const response = await fetch(url); if (!response.ok) throw new Error("HTTP " + response.status); const data = await response.arrayBuffer(); this.pendingBuffers.set(name, { data, url }); if (this.context && this.context.state === "running") { await this._decodePendingBuffers(); return this.buffers.get(name) || null; } this._report("queued", { name, url, reason: "awaiting-user-gesture" }); return null; } catch (error) { this._report("source-failed", { name, url, error: String(error) }); } }
      this.failed.set(name, { sources: definition.sources.slice(), error: "No source could be loaded" }); this._report("failed", { name, sources: definition.sources.slice() }); return null;
    }
    async _decodePendingBuffers() { if (!this.context || this.context.state !== "running") return; for (const [name, pending] of this.pendingBuffers) { try { const buffer = await this.context.decodeAudioData(pending.data.slice(0)); this.buffers.set(name, buffer); this.pendingBuffers.delete(name); this.failed.delete(name); this._report("loaded", { name, url: pending.url }); } catch (error) { this.pendingBuffers.delete(name); this.failed.set(name, { error: String(error) }); this._report("decode-failed", { name, url: pending.url, error: String(error) }); } } }
    async loadManifest(url) {
      const response = await fetch(url); if (!response.ok) throw new Error("Unable to load sound manifest: HTTP " + response.status); const config = await response.json();
      // Audio belongs to the same packaged WebApp as this manifest. Resolve
      // legacy /Assets/Audio/ entries against the manifest directory rather
      // than the site origin (which differs for Hugo, CDN and app bundles).
      const base = new URL("./", response.url || url);
      const resolveSource = source => {
        if (typeof source !== "string") return source;
        const legacyPrefix = "/Assets/Audio/";
        if (source.startsWith(legacyPrefix)) return new URL(source.slice(legacyPrefix.length), base).href;
        return new URL(source, base).href;
      };
      await Promise.all((Array.isArray(config.sounds) ? config.sounds : []).map(sound => {
        const sources = sound.sources || sound.source || sound.url;
        const resolved = (Array.isArray(sources) ? sources : [sources]).filter(Boolean).map(resolveSource);
        return this.load(sound.name, resolved, sound.bus || sound.group || "sfx", sound.volume);
      }));
      if (Array.isArray(config.bindings)) this.bindEvents(config.bindings); this.autoBindDataAttributes(); return this.snapshot();
    }
    // Legacy loader/API compatibility. New callers should use loadManifest/unlock/loop/stop.
    async loadFromJSON(url) { return this.loadManifest(url); }
    resumeContext() { return this.unlock(); }
    play(name, options) { options = Object.assign({}, options, { loop: false }); return this.context && this.context.state === "running" ? this._start(name, options) : this._startHTML(name, options); }
    loop(name, options) { options = Object.assign({}, options, { loop: true }); const key = options.key || options.scope || name; if (this.loops.has(key)) this.stop(this.loops.get(key)); const handle = this.context && this.context.state === "running" ? this._start(name, options) : this._startHTML(name, options); if (handle) this.loops.set(key, handle); return handle; }
    startLoop(name, options) { return this.loop(name, options); }
    stopLoop(name) { const handle = this.loops.get(name); return handle ? this.stop(handle) : false; }
    _startHTML(name, options) {
      const definition = this.manifest.get(name);
      if (!definition || !definition.sources.length || this.settings.muted) return null;
      const bus = options.bus || definition.bus || "sfx";
      const source = new global.Audio(definition.sources[0]);
      const handle = "sound-" + this._nextHandle++;
      const record = { handle, name, scope: options.scope || "global", bus, state: "pending", startedAt: Date.now(), source, backend: "htmlaudio", key: options.key || null };
      source.loop = options.loop === true; source.preload = "auto"; source.volume = this._clamp((options.volume == null ? definition.volume : options.volume) * (this.buses[bus] == null ? 1 : this.buses[bus]) * this.settings.volume);
      source.onended = () => { if (record.state === "running") record.state = "completed"; this.active.delete(handle); };
      this.active.set(handle, record);
      const result = source.play();
      if (result && typeof result.then === "function") {
        result.then(() => { record.state = "running"; this._log("played", { handle, name, backend: "htmlaudio" }); this._report("played", { handle, name, scope: record.scope, bus, backend: "htmlaudio" }); }).catch(() => { record.state = "queued"; this.active.delete(handle); this.queued.push({ name, options }); this._log("queued", { name, reason: "autoplay-blocked", backend: "htmlaudio" }); this._report("queued", { name, reason: "autoplay-blocked", backend: "htmlaudio" }); });
      } else { record.state = "running"; this._log("played", { handle, name, backend: "htmlaudio" }); this._report("played", { handle, name, scope: record.scope, bus, backend: "htmlaudio" }); }
      return handle;
    }
    _flushQueued() { const pending = this.queued.splice(0); pending.forEach(request => { if (this.context && this.context.state === "running") this._start(request.name, request.options); else this._startHTML(request.name, request.options); }); }
    _start(name, options) {
      options = options || {}; const buffer = this.buffers.get(name); const definition = this.manifest.get(name); const context = this.context;
      if (!buffer || !definition || !context || context.state !== "running" || this.settings.muted) { this._report("skipped", { name, reason: !buffer ? "not-loaded" : this.settings.muted ? "muted" : "locked" }); return null; }
      const bus = options.bus || definition.bus || "sfx"; const busNode = this.busNodes.get(bus) || this.busNodes.get("sfx"); if (!busNode) return null;
      const handle = "sound-" + this._nextHandle++; const source = context.createBufferSource(); const gain = context.createGain(); const now = context.currentTime; const volume = this._clamp(options.volume == null ? definition.volume : options.volume); const fadeIn = Math.max(0, Number(options.fadeIn || 0));
      source.buffer = buffer; source.loop = options.loop === true; if (options.playbackRate != null) source.playbackRate.value = Number(options.playbackRate) || 1; gain.gain.setValueAtTime(fadeIn ? 0 : volume, now); if (fadeIn) gain.gain.linearRampToValueAtTime(volume, now + fadeIn); source.connect(gain); gain.connect(busNode);
      const record = { handle, name, scope: options.scope || "global", bus, state: "running", startedAt: Date.now(), source, gain, key: options.key || null }; this.active.set(handle, record); source.onended = () => { if (record.state === "running") record.state = "completed"; this.active.delete(handle); };
      try { source.start(0); } catch (error) { this.active.delete(handle); this._report("play-failed", { name, error: String(error) }); return null; } this._report("played", { handle, name, scope: record.scope, bus }); return handle;
    }
    stop(handle, options) { const record = this.active.get(handle); if (!record) return false; options = options || {}; if (record.backend === "htmlaudio") { try { record.source.pause(); record.source.currentTime = 0; } catch (_) { } } else { const now = this.context ? this.context.currentTime : 0; const fadeOut = Math.max(0, Number(options.fadeOut || 0)); try { if (fadeOut) { record.gain.gain.cancelScheduledValues(now); record.gain.gain.setValueAtTime(record.gain.gain.value, now); record.gain.gain.linearRampToValueAtTime(0, now + fadeOut); record.source.stop(now + fadeOut); } else record.source.stop(); } catch (_) { } } record.state = "cancelled"; this.active.delete(handle); for (const [key, value] of this.loops) if (value === handle) this.loops.delete(key); return true; }
    stopScope(scope) { Array.from(this.active.values()).filter(record => record.scope === scope).forEach(record => this.stop(record.handle)); }
    stopAll() { Array.from(this.active.keys()).forEach(handle => this.stop(handle)); }
    setBusVolume(bus, value) { const volume = this._clamp(value); this.buses[bus] = volume; const node = this.busNodes.get(bus); if (node) node.gain.value = volume; }
    setMasterVolume(value) { this.settings.volume = this._clamp(value); this._applyMasterGain(); }
    setMuted(muted) { this.settings.muted = Boolean(muted); this._applyMasterGain(); }
    muteAll(muted) { this.setMuted(muted === undefined ? true : muted); }
    setVolume(group, value) { group === "master" ? this.setMasterVolume(value) : this.setBusVolume(group, value); }
    // Cinter broadcasts application events to every registered component.
    // SoundManager currently has no event-owned state transitions, but must
    // implement the component lifecycle hook for registry compatibility.
    HandleEvent() { }
    bindEvents(configList) { if (!global.document) return; configList.forEach(binding => { const elements = binding.id ? [document.getElementById(binding.id)].filter(Boolean) : binding.selector ? Array.from(document.querySelectorAll(binding.selector)) : binding.tag ? Array.from(document.getElementsByTagName(binding.tag)) : []; elements.forEach(element => { const scope = "element:" + (element.id || binding.selector || "anonymous"); if (binding.action === "loop-hover") { element.addEventListener("mouseenter", () => this.loop(binding.sound, { key: scope, scope })); element.addEventListener("mouseleave", () => this.stopScope(scope)); } else element.addEventListener(binding.action, () => this.play(binding.sound, { scope })); }); }); }
    autoBindDataAttributes() { if (!global.document) return;["click", "mouseenter", "mouseleave", "focus"].forEach(action => document.querySelectorAll("[data-sound-" + action + "]").forEach(element => element.addEventListener(action, () => this.play(element.getAttribute("data-sound-" + action), { scope: "element:" + (element.id || "anonymous") })))); }
    snapshot() { return { context: this.context ? this.context.state : "unavailable", backend: this.context && this.context.state === "running" ? "webaudio" : "htmlaudio", initialized: this._initialized, muted: this.settings.muted, volume: this.settings.volume, buses: Object.assign({}, this.buses), loaded: Array.from(this.buffers.keys()), pending: Array.from(this.pendingBuffers.keys()), queued: this.queued.length, failed: Array.from(this.failed.keys()), active: Array.from(this.active.values()).map(record => ({ handle: record.handle, name: record.name, scope: record.scope, bus: record.bus, state: record.state, backend: record.backend || "webaudio", startedAt: record.startedAt })) }; }
    destroy() { if (global.document) { ["pointerdown", "keydown", "touchstart"].forEach(type => document.removeEventListener(type, this._unlockHandler)); } this.stopAll(); this.queued = []; this.busNodes.clear(); this.buffers.clear(); this.pendingBuffers.clear(); this.manifest.clear(); this.failed.clear(); this.loops.clear(); if (this.context && this.context.close) this.context.close(); this.context = null; this.masterGain = null; this._destroyed = true; this._initialized = false; }
    _applyMasterGain() { if (this.masterGain) this.masterGain.gain.value = this.settings.muted ? 0 : this.settings.volume; }
    _clamp(value) { return Math.max(0, Math.min(1, Number(value) || 0)); }
    _log(type, detail) { if (global.console && console.log) console.log("[SoundManager]", type, detail || ""); }
    _removeUnlockListeners() { if (!global.document) return;["pointerdown", "keydown", "touchstart"].forEach(type => document.removeEventListener(type, this._unlockHandler)); }
    _report(type, detail) { if (this.debug && global.console) console.debug("[SoundManager]", type, detail || ""); if (global.document && global.CustomEvent) document.dispatchEvent(new CustomEvent("soundManager:" + type, { detail: detail || {} })); }
  }
  global.SoundManager = SoundManager; global.SoundManagerInstance = global.SoundManagerInstance || null;
})(window);
