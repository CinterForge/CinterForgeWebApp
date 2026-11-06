var STATUS_BAR_HOVER_COOKIE_KEY = "Cinter.StatusBar.HoverStatusEnabled";

StatusBarController = function (cinter) {
	this.init(cinter);
};

StatusBarController.prototype = {
	constructor: StatusBarController,

	init: function (cinter) {
		this.gCinter = cinter;
		this.gStatusBarState = {
			defaultMessage: "",
			defaultState: "idle",
			defaultOrigin: "",
			push: null,
			hover: null,
			task: null,
			timer: null,
			hoverTimer: null,
			copyTimer: null,
			copySnapshot: null,
			copySequence: 0,
			copyBoundElement: null,
			sequence: 0
		};
	},

	Initialize: function () {
		this.BindCopyHandler();
		this.RenderStatusBar();
	},

	HandleEvent: function (cinter, event) {
		return false;
	},

	GetStatusBarElement: function () {
		return document.querySelector('[data-status]') || document.getElementById("status");
	},

	BindCopyHandler: function () {
		var el = this.GetStatusBarElement ? this.GetStatusBarElement() : null;
		if (!el || this.gStatusBarState.copyBoundElement === el) return;
		var self = this;
		el.addEventListener("dblclick", function () {
			self.CopyActiveStatusToClipboard();
		});
		this.gStatusBarState.copyBoundElement = el;
	},

	ClearCopyTimer: function () {
		if (this.gStatusBarState && this.gStatusBarState.copyTimer) {
			window.clearTimeout(this.gStatusBarState.copyTimer);
			this.gStatusBarState.copyTimer = null;
		}
	},

	CopyText: function (text) {
		if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") return navigator.clipboard.writeText(text);
		return new Promise(function (resolve, reject) {
			var input = document.createElement("textarea");
			input.value = text;
			input.setAttribute("readonly", "readonly");
			input.style.position = "fixed";
			input.style.opacity = "0";
			document.body.appendChild(input);
			input.select();
			try {
				if (!document.execCommand("copy")) throw new Error("Clipboard copy was not available.");
				resolve();
			} catch (error) {
				reject(error);
			} finally {
				document.body.removeChild(input);
			}
		});
	},

	CopyActiveStatusToClipboard: function () {
		var state = this.gStatusBarState || {};
		var active = null;
		var entries = [state.push, state.hover, state.task];
		for (var i = 0; i < entries.length; i++) {
			if (entries[i] && (!active || Number(entries[i].order || 0) >= Number(active.order || 0))) active = entries[i];
		}
		if (!active || active.copyable !== true) return;
		var text = this.ResolveStatusMessage(active.message);
		if (!text) return;
		var snapshot = { entry: active, mode: active.mode, sequence: ++state.copySequence };
		this.ClearCopyTimer();
		state.copySnapshot = snapshot;
		var self = this;
		this.CopyText(text).then(function () {
			if (!self.gStatusBarState.copySnapshot || self.gStatusBarState.copySnapshot.sequence !== snapshot.sequence) return;
			var confirmation = "Copied - " + text + " - to the Clipboard";
			self.ApplyStatusBarUpdate(confirmation, { mode: "push", state: "success", origin: active.origin || "StatusBar.Copy", durationMs: 1800, copyable: false });
			self.gStatusBarState.copyTimer = window.setTimeout(function () {
				self.gStatusBarState.copyTimer = null;
				if (self.gStatusBarState.push && self.gStatusBarState.push.message === confirmation) {
					self.gStatusBarState.push = null;
					if (snapshot.mode === "task" && snapshot.entry && snapshot.entry.state !== "success" && snapshot.entry.state !== "error") self.gStatusBarState.task = snapshot.entry;
					self.RenderStatusBar();
				}
			}, 1800);
		}).catch(function (error) {
			console.warn("[StatusBar] Clipboard copy failed", error);
		});
	},

	ResolveStatusMessage: function (statusMessage) {
		if (this.gCinter && typeof this.gCinter.ResolveStatusMessage === "function") {
			return this.gCinter.ResolveStatusMessage(statusMessage);
		}
		if (statusMessage === undefined || statusMessage === null) return "";
		if (typeof statusMessage !== "object") return String(statusMessage);
		return String(statusMessage.fallback || statusMessage.text || statusMessage.message || statusMessage.key || "");
	},

	readHoverStatusEnabledFromCookie: function () {
		try {
			var list = (document && document.cookie ? document.cookie : "").split(";");
			for (var i = 0; i < list.length; i++) {
				var chunk = list[i].trim();
				if (chunk.indexOf(STATUS_BAR_HOVER_COOKIE_KEY + "=") !== 0) continue;
				var raw = decodeURIComponent(chunk.substring((STATUS_BAR_HOVER_COOKIE_KEY + "=").length)).toLowerCase();
				return !(raw === "0" || raw === "false" || raw === "off");
			}
		} catch (_) { }
		return true;
	},

	writeHoverStatusEnabledCookie: function (enabled) {
		try {
			var value = enabled ? "true" : "false";
			document.cookie = STATUS_BAR_HOVER_COOKIE_KEY + "=" + encodeURIComponent(value) + "; path=/; max-age=31536000; samesite=lax";
		} catch (_) { }
	},

	IsHoverStatusEnabled: function () {
		return this.readHoverStatusEnabledFromCookie() !== false;
	},

	SetHoverStatusEnabled: function (enabled) {
		var next = enabled !== false;
		this.writeHoverStatusEnabledCookie(next);
		if (!next) this.ClearStatusBarMode("hover", "");
	},

	NormalizeStatusBarState: function (state, mode) {
		state = String(state || "").toLowerCase();
		mode = String(mode || "push").toLowerCase();
		if (state) return state;
		if (mode === "default") return "idle";
		if (mode === "task") return "loading";
		if (mode === "hover") return "info";
		return "info";
	},

	GetStatusDuration: function (state, opts) {
		if (opts && opts.durationMs !== undefined) return Number(opts.durationMs);
		state = String(state || "").toLowerCase();
		if (state === "loading" || state === "thinking") return 0;
		if (state === "error") return 8000;
		if (state === "warning") return 4200;
		if (state === "success" || state === "complete") return 5000;
		return 4200;
	},

	RenderStatusBar: function () {
		this.BindCopyHandler();
		var statusState = this.gStatusBarState || {};
		var active = null;
		var entries = [statusState.push, statusState.hover, statusState.task];
		for (var i = 0; i < entries.length; i++) {
			if (!entries[i]) continue;
			if (!active || Number(entries[i].order || 0) >= Number(active.order || 0)) active = entries[i];
		}
		active = active || {
			message: statusState.defaultMessage || "",
			state: statusState.defaultState || "idle",
			origin: statusState.defaultOrigin || "",
			mode: "default",
			order: 0
		};
		var el = this.GetStatusBarElement ? this.GetStatusBarElement() : null;
		if (!el) return;

		var message = this.ResolveStatusMessage(active.message);
		var state = this.NormalizeStatusBarState(active.state, active.mode);
		var origin = active.origin || "";
		var mode = active.mode || "push";

		el.textContent = message;
		el.setAttribute("data-status-state", state);
		el.setAttribute("data-status-mode", mode);
		el.setAttribute("data-status-empty", message ? "false" : "true");
		if (active.copyable === true && message) {
			el.setAttribute("data-status-copyable", "true");
			el.setAttribute("title", "Double-click to copy");
		} else {
			el.removeAttribute("data-status-copyable");
			el.removeAttribute("title");
		}

		if (origin) {
			el.setAttribute("data-status-origin", origin);
		} else {
			el.removeAttribute("data-status-origin");
		}
	},

	ClearStatusBarTimer: function () {
		if (this.gStatusBarState && this.gStatusBarState.timer) {
			window.clearTimeout(this.gStatusBarState.timer);
			this.gStatusBarState.timer = null;
		}
	},

	ClearStatusBarHoverTimer: function () {
		if (this.gStatusBarState && this.gStatusBarState.hoverTimer) {
			window.clearTimeout(this.gStatusBarState.hoverTimer);
			this.gStatusBarState.hoverTimer = null;
		}
	},

	ResetStatusBar: function () {
		this.ClearStatusBarTimer();
		this.ClearStatusBarHoverTimer();
		this.ClearCopyTimer();
		this.gStatusBarState.copySnapshot = null;
		this.gStatusBarState.push = null;
		this.gStatusBarState.hover = null;
		this.gStatusBarState.task = null;
		this.RenderStatusBar();
	},

	ClearStatusBarMode: function (mode, token) {
		mode = String(mode || "push").toLowerCase();
		if (!this.gStatusBarState) return;
		var current = this.gStatusBarState[mode];
		if (current && token && current.token && current.token !== token) return;
		if (mode === "push") this.ClearStatusBarTimer();
		if (mode === "hover") this.ClearStatusBarHoverTimer();
		this.gStatusBarState[mode] = null;
		this.RenderStatusBar();
	},

	ScheduleStatusBarHoverClear: function (token, delayMs) {
		this.ClearStatusBarHoverTimer();
		delayMs = Number(delayMs);
		if (!isFinite(delayMs) || delayMs < 0) delayMs = 630;
		if (delayMs === 0) {
			this.ClearStatusBarMode("hover", token || "");
			return;
		}
		var self = this;
		this.gStatusBarState.hoverTimer = window.setTimeout(function () {
			self.gStatusBarState.hoverTimer = null;
			self.ClearStatusBarMode("hover", token || "");
		}, delayMs);
	},

	ApplyStatusBarUpdate: function (statusMessage, options) {
		var opts = options || {};
		var mode = String(opts.mode || "push").toLowerCase();
		if (mode !== "push" && mode !== "task" && mode !== "hover" && mode !== "default") mode = "push";

		if (opts.clear === true || mode === "default") {
			if (mode === "default") {
				this.ResetStatusBar();
			} else {
				if (mode === "hover") {
					this.ScheduleStatusBarHoverClear(opts.token || "", opts.clearDelayMs);
				} else {
					this.ClearStatusBarMode(mode, opts.token || "");
				}
			}
			return opts.token || "";
		}

		if (mode === "hover" && !this.IsHoverStatusEnabled()) {
			return opts.token || "";
		}

		var statusState = this.gStatusBarState;
		var order = ++statusState.sequence;
		var token = opts.token || (mode + "-" + order);
		var state = this.NormalizeStatusBarState(opts.state, mode);
		var entry = {
			token: token,
			message: statusMessage,
			state: state,
			origin: opts.origin || "",
			mode: mode,
			order: order,
			copyable: opts.copyable === true
		};

		if (mode === "push") this.ClearStatusBarTimer();
		if (mode === "hover") this.ClearStatusBarHoverTimer();
		statusState[mode] = entry;
		this.RenderStatusBar();

		if (mode === "push") {
			var durationMs = this.GetStatusDuration(state, opts);
			if (durationMs > 0) {
				var self = this;
				statusState.timer = window.setTimeout(function () {
					if (self.gStatusBarState.push && self.gStatusBarState.push.token === token) {
						self.gStatusBarState.push = null;
						self.gStatusBarState.timer = null;
						self.RenderStatusBar();
					}
				}, durationMs);
			}
		}

		return token;
	},

	UpdateStatus: function (statusMessage, options) {
		var opts = options || {};
		if (!opts.mode) opts.mode = "push";
		return this.ApplyStatusBarUpdate(statusMessage, opts);
	},

	UpdateStatusBar: function (statusMessage, options) {
		return this.ApplyStatusBarUpdate(statusMessage, options || {});
	}
};
