/*
CardPopover
-----------
Metadata popover component for card gallery tiles. Displays file details and
optionally fetches associated JSON metadata.
*/
(function (global) {
	"use strict";

	// CardPopover creates a floating metadata panel for gallery tiles and
	// wires pointer/focus handlers to keep it in sync with hovered/selected cards.
	function CardPopover(cinter, rootEl, options) {
		this.gCinter = cinter
		if (!rootEl) {
			return;
		}
		this.root = rootEl;
		this.options = Object.assign({
			popoverEl: null,
			template: null,
			renderRoot: null,
			fileBaseUrls: null,
			offset: 12,
			placementMode: "float", // future use (dock mode currently disabled)
			dockTarget: null // reserved for future docking support
		}, options || {});

		// Demo POC: temporarily disable the gallery hover/focus metadata popover.
		// The component remains loadable so existing Collection teardown code is harmless.
		this.disabled = true;
		if (this.disabled) {
			return;
		}

		this.grid = this.root.querySelector("[data-cardfile-gallery-grid]");
		this.renderRoot = this.options.renderRoot || document.body || this.root;
		this.fileBaseUrls = Array.isArray(this.options.fileBaseUrls) ? this.options.fileBaseUrls.filter(Boolean) : [];
		this.template = this.options.template || this.root.querySelector("[data-cardpopover-template]") || (this.renderRoot ? this.renderRoot.querySelector("[data-cardpopover-template]") : null);
		this.popover = this.options.popoverEl || this.root.querySelector("[data-cardpopover]") || (this.renderRoot ? this.renderRoot.querySelector("[data-cardpopover]") : null);
		if (!this.popover && this.renderRoot) {
			this.popover = this.renderRoot.querySelector("[data-cardpopover]");
		}

		if (!this.popover && this.template && this.template.content) {
			var clone = this.template.content.cloneNode(true);
			var created = clone.querySelector ? clone.querySelector("[data-cardpopover]") : null;
			var mountTarget = this.renderRoot || this.root;
			if (mountTarget) {
				mountTarget.appendChild(clone);
			}
			if (created) {
				this.popover = created;
			}
		}

		if (!this.popover) {
			this.popover = document.createElement("div");
			this.popover.className = "cardpopover";
			this.popover.setAttribute("data-cardpopover", "");
			this.popover.setAttribute("role", "dialog");
			this.popover.setAttribute("aria-hidden", "true");
			this.popover.setAttribute("hidden", "");
			this.popover.innerHTML = [
				'<div class="cardpopover__panel" data-cardpopover-panel>',
				'  <button type="button" class="cardpopover__close" data-cardpopover-close aria-label="Close details"></button>',
				'  <div class="cardpopover__body" data-cardpopover-body>',
				'    <h3 class="cardpopover__title" data-cardpopover-name>-</h3>',
				'    <dl class="cardpopover__meta" data-cardpopover-meta>',
				'      <div class="cardpopover__meta-row" data-cardpopover-meta-row><dt>Name</dt><dd data-cardpopover-name-detail>-</dd></div>',
				'      <div class="cardpopover__meta-row" data-cardpopover-meta-row><dt>Type</dt><dd data-cardpopover-type>-</dd></div>',
				'      <div class="cardpopover__meta-row" data-cardpopover-meta-row><dt>Folder</dt><dd data-cardpopover-folder>-</dd></div>',
				'      <div class="cardpopover__meta-row" data-cardpopover-meta-row><dt>Created</dt><dd data-cardpopover-created>-</dd></div>',
				'      <div class="cardpopover__meta-row" data-cardpopover-meta-row><dt>Size</dt><dd data-cardpopover-size>-</dd></div>',
				'    </dl>',
				'  </div>',
				'</div>'
			].join("");
			(this.renderRoot || this.root).appendChild(this.popover);
		}

		if (!this.popover.hasAttribute("role")) {
			this.popover.setAttribute("role", "dialog");
		}
		if (!this.popover.hasAttribute("tabindex")) {
			this.popover.setAttribute("tabindex", "-1");
		}

		this.panelEl = this.popover.querySelector("[data-cardpopover-panel]") || this.popover;
		this.closeButton = this.popover.querySelector("[data-cardpopover-close]");
		this.titleEl = this.popover.querySelector("[data-cardpopover-name]");
		this.nameDetailEl = this.popover.querySelector("[data-cardpopover-name-detail]");
		this.typeEl = this.popover.querySelector("[data-cardpopover-type]");
		this.folderEl = this.popover.querySelector("[data-cardpopover-folder]");
		this.createdEl = this.popover.querySelector("[data-cardpopover-created]");
		this.sizeEl = this.popover.querySelector("[data-cardpopover-size]");

		this._closeTimer = null;
		this._metadataCache = Object.create(null);
		this._pendingMetadata = Object.create(null);
		this._isAnimatingOut = false;
		this._animBridge = null;
		this._animBridgeResolved = false;
		this._closeFallbackTimer = null;
		this.activeCard = null;
		this.previousFocus = null;

		// Click-to-open is disabled for now (touch-only feature).
		// this._boundGridClick = this.onGridClick.bind(this);
		this._boundGridMouseOver = this.onGridMouseOver.bind(this);
		this._boundGridMouseOut = this.onGridMouseOut.bind(this);
		this._boundGridKeydown = this.onGridKeydown.bind(this);
		this._boundGridFocusIn = this.onGridFocusIn.bind(this);
		this._boundGridFocusOut = this.onGridFocusOut.bind(this);
		this._boundCloseClick = this.close.bind(this);
		this._boundDocumentKeydown = this.onDocumentKeydown.bind(this);
		this._boundDocumentClick = this.onDocumentClick.bind(this);
		this._boundWindowResize = this.onWindowResize.bind(this);
		this._boundPopoverMouseEnter = this.onPopoverMouseEnter.bind(this);
		this._boundPopoverMouseLeave = this.onPopoverMouseLeave.bind(this);
		this._boundAnimationEnd = this.onAnimationEnd.bind(this);

		if (this.grid) {
			// this.grid.addEventListener("click", this._boundGridClick);
			this.grid.addEventListener("mouseover", this._boundGridMouseOver);
			this.grid.addEventListener("mouseout", this._boundGridMouseOut);
			this.grid.addEventListener("keydown", this._boundGridKeydown);
			this.grid.addEventListener("focusin", this._boundGridFocusIn);
			this.grid.addEventListener("focusout", this._boundGridFocusOut);
		}
		if (this.closeButton) {
			this.closeButton.addEventListener("click", this._boundCloseClick);
		}
		this._hoverTarget = this.panelEl || this.popover;
		if (this._hoverTarget) {
			this._hoverTarget.addEventListener("mouseenter", this._boundPopoverMouseEnter);
			this._hoverTarget.addEventListener("mouseleave", this._boundPopoverMouseLeave);
		}
		if (this.popover) {
			this.popover.addEventListener("animationend", this._boundAnimationEnd);
		}
		document.addEventListener("keydown", this._boundDocumentKeydown);
		document.addEventListener("click", this._boundDocumentClick, true);
		window.addEventListener("resize", this._boundWindowResize);
	}

	// Tears down all listeners and hides the popover entirely.
	CardPopover.prototype.destroy = function () {
		if (this.disabled) {
			return;
		}
		if (this.grid) {
			// this.grid.removeEventListener("click", this._boundGridClick);
			this.grid.removeEventListener("mouseover", this._boundGridMouseOver);
			this.grid.removeEventListener("mouseout", this._boundGridMouseOut);
			this.grid.removeEventListener("keydown", this._boundGridKeydown);
			this.grid.removeEventListener("focusin", this._boundGridFocusIn);
			this.grid.removeEventListener("focusout", this._boundGridFocusOut);
		}
		if (this.closeButton) {
			this.closeButton.removeEventListener("click", this._boundCloseClick);
		}
		if (this._hoverTarget) {
			this._hoverTarget.removeEventListener("mouseenter", this._boundPopoverMouseEnter);
			this._hoverTarget.removeEventListener("mouseleave", this._boundPopoverMouseLeave);
		}
		if (this.popover) {
			this.popover.removeEventListener("animationend", this._boundAnimationEnd);
		}
		document.removeEventListener("keydown", this._boundDocumentKeydown);
		document.removeEventListener("click", this._boundDocumentClick, true);
		window.removeEventListener("resize", this._boundWindowResize);
		this._clearCloseTimer();
		this.close(true);
	};

	// Click handler reserved for touch support; intentionally disabled.
	// CardPopover.prototype.onGridClick = function (evt) {
	// 	var card = this._findCard(evt.target);
	// 	if (!card) {
	// 		return;
	// 	}
	// 	evt.preventDefault();
	// 	this.open(card, true);
	//
	// 	this.gCinter.HandleEvent(evt)
	// };

	// Hovering a tile preview the popover; only used in float mode.
	CardPopover.prototype.onGridMouseOver = function (evt) {
		if (!this.popover) {
			return;
		}
		var card = this._findCard(evt.target);
		if (!card) {
			return;
		}
		this._clearCloseTimer();
		if (this.activeCard !== card || !this.isOpen()) {
			this.open(card, false);
		}
	};

	// When the pointer leaves the card (and the popover), start the close timer.
	CardPopover.prototype.onGridMouseOut = function (evt) {
		if (!this.popover) {
			return;
		}
		var card = this._findCard(evt.target);
		if (!card) {
			return;
		}
		var related = evt.relatedTarget;
		if (related && (card.contains(related) || (this.popover && this.popover.contains(related)))) {
			return;
		}
		this._scheduleClose();
	};

	// Keyboard focus on a card mirrors the hover behavior for accessibility.
	CardPopover.prototype.onGridFocusIn = function (evt) {
		if (!this.popover) {
			return;
		}
		var card = this._findCard(evt.target);
		if (!card) {
			return;
		}
		this._clearCloseTimer();
		this.open(card, true);
	};

	// Blur away from the grid schedules a close unless focus moves into the popover.
	CardPopover.prototype.onGridFocusOut = function (evt) {
		if (!this.popover) {
			return;
		}
		var related = evt.relatedTarget;
		if (related && ((this.grid && this.grid.contains(related)) || (this.popover && this.popover.contains(related)))) {
			return;
		}
		this._scheduleClose();
	};

	// Keep the popover open while the pointer is over the panel itself.
	CardPopover.prototype.onPopoverMouseEnter = function () {
		this._clearCloseTimer();
	};

	// Closing timer resumes when the pointer leaves both the popover and the card.
	CardPopover.prototype.onPopoverMouseLeave = function (evt) {
		var related = evt.relatedTarget;
		if (related && this.popover && this.popover.contains(related)) {
			return;
		}
		if (related && this._findCard(related)) {
			return;
		}
		this._scheduleClose();
	};

	// Basic keyboard controls: open with Enter/Space, close with Escape.
	CardPopover.prototype.onGridKeydown = function (evt) {
		var card = this._findCard(evt.target);
		if (!card) {
			return;
		}
		var key = evt.key;
		if (key === "Enter" || key === " ") {
			evt.preventDefault();
			this.open(card, true);
		} else if (key === "Escape") {
			this.close();
		}
	};

	CardPopover.prototype.onDocumentKeydown = function (evt) {
		if (evt.key === "Escape") {
			this.close();
		}
	};

	CardPopover.prototype.onDocumentClick = function (evt) {
		if (!this.isOpen()) {
			return;
		}
		if (!this.popover.contains(evt.target) && !this._findCard(evt.target)) {
			this.close();
		}

	};

	CardPopover.prototype.onWindowResize = function () {
		if (this.activeCard && this.isOpen()) {
			this._position(this.activeCard);
		}
	};

	CardPopover.prototype.onAnimationEnd = function (evt) {
		if (!this.popover || evt.target !== this.popover) {
			return;
		}
		var name = evt && typeof evt.animationName === "string" ? evt.animationName : "";
		if (this._isAnimatingOut && name === "slideOutDownLight") {
			this._isAnimatingOut = false;
			this._finalizeClose();
			return;
		}
		if (!this._isAnimatingOut && name === "slideInDownLight") {
			this._clearAnimationState();
		}
	};

	CardPopover.prototype._findCard = function (startEl) {
		if (!startEl) return null;
		return startEl.closest("[data-cardInfo-file]");
	};

	// Populates DOM with card metadata and displays the popover.
	CardPopover.prototype.open = function (card, focusPopover) {
		if (!card || !this.popover) {
			return;
		}
		this._clearCloseTimer();
		if (this._closeFallbackTimer) {
			clearTimeout(this._closeFallbackTimer);
			this._closeFallbackTimer = null;
		}
		this._isAnimatingOut = false;
		this.activeCard = card;
		this.previousFocus = document.activeElement;

		var name = card.getAttribute("data-cardInfo-file") || "";
		var ext = card.getAttribute("data-cardInfo-ext") || "";
		var folder = card.getAttribute("data-cardInfo-folder") || "";
		var created = card.getAttribute("data-cardInfo-created") || "";
		var size = card.getAttribute("data-cardInfo-size") || "";

		var displayTitle = card.getAttribute("data-cardInfo-title") || "";
		var initialTitle = displayTitle || name;

		if (this.titleEl) {
			this.titleEl.textContent = initialTitle || "-";
		}
		if (this.nameDetailEl) {
			this.nameDetailEl.textContent = name || "-";
		}
		if (this.typeEl) {
			this.typeEl.textContent = ext ? ext.replace(/^\./, "").toUpperCase() : "-";
		}
		if (this.folderEl) {
			this.folderEl.textContent = folder || "-";
		}
		if (this.createdEl) {
			this.createdEl.textContent = created ? this._formatDate(created) : "-";
		}
		if (this.sizeEl) {
			this.sizeEl.textContent = size ? this._formatSize(size) : "-";
		}

		this.popover.removeAttribute("hidden");
		this.popover.setAttribute("aria-hidden", "false");
		this.popover.setAttribute("data-cardpopover-open", "true");
		this._playAnimation("slideInDownLight", this.options.openAnimationMs || 320);

		this._position(card);
		var titleText = "No card loaded"
		if (this.gCinter.gCurrentControlCard != null) {
			var metadata = JSON.parse(this.gCinter.gCurrentControlCard.json_string)
			if (!metadata) return;
			if (!card.isConnected || card !== this.activeCard) {
				return;
			}
			titleText = this._extractTitle(metadata);
			if (titleText) {
				card.setAttribute("data-cardInfo-title", titleText);
				if (this.titleEl) {
					this.titleEl.textContent = titleText;
				}
			}
		} else {
			card.setAttribute("data-cardInfo-title", titleText);
		}

		if (focusPopover) {
			if (this.closeButton) {
				this.closeButton.focus();
			} else {
				this.popover.focus();
			}
		}
	};

	// Close request; respects animations unless force=true (e.g., destroy).
	CardPopover.prototype.close = function (force) {
		if (!this.popover) {
			return;
		}
		if (typeof force !== "boolean") {
			force = false;
		}
		this._clearCloseTimer();
		if (!force) {
			if (!this.isOpen() || this._isAnimatingOut) {
				return;
			}
			this._isAnimatingOut = true;
			var duration = this._playAnimation("slideOutDownLight", this.options.closeAnimationMs || 260);
			if (this._closeFallbackTimer) {
				clearTimeout(this._closeFallbackTimer);
			}
			if (duration && duration > 0) {
				var self = this;
				this._closeFallbackTimer = setTimeout(function () {
					self._closeFallbackTimer = null;
					if (self._isAnimatingOut) {
						self._finalizeClose();
					}
				}, duration + 40);
			}
			return;
		}
		this._finalizeClose();
	};

	// Resets DOM state and focus after close animation completes.
	CardPopover.prototype._finalizeClose = function () {
		if (!this.popover) {
			return;
		}
		this._clearAnimationState();
		this.popover.setAttribute("aria-hidden", "true");
		this.popover.removeAttribute("data-cardpopover-open");
		if (!this.popover.hasAttribute("hidden")) {
			this.popover.setAttribute("hidden", "");
		}
		if (this._closeFallbackTimer) {
			clearTimeout(this._closeFallbackTimer);
			this._closeFallbackTimer = null;
		}
		var prev = this.previousFocus;
		if (prev && typeof prev.focus === "function") {
			prev.focus();
		}
		this.activeCard = null;
		this.previousFocus = null;
		this._isAnimatingOut = false;
	};

	CardPopover.prototype.isOpen = function () {
		return this.popover && this.popover.hasAttribute("data-cardpopover-open");
	};

	// Debounced close so brief pointer moves between card/panel don't flicker.
	CardPopover.prototype._scheduleClose = function () {
		var self = this;
		this._clearCloseTimer();
		this._closeTimer = setTimeout(function () {
			self.close();
		}, 180);
	};

	CardPopover.prototype._clearCloseTimer = function () {
		if (this._closeTimer) {
			clearTimeout(this._closeTimer);
			this._closeTimer = null;
		}
	};

	// Lazily resolve whichever animation helper (Cinter.Animation / __AnimationManager) exists.
	CardPopover.prototype._resolveAnimationBridge = function () {
		if (!this._animBridgeResolved || !this._animBridge) {
			var bridge = null;
			try {
				if (global.Cinter && global.Cinter.Animation && typeof global.Cinter.Animation.play === "function") {
					bridge = global.Cinter.Animation;
				} else if (global.__AnimationManager && typeof global.__AnimationManager.play === "function") {
					bridge = global.__AnimationManager;
				}
			} catch (_) { }
			this._animBridge = bridge;
			this._animBridgeResolved = !!bridge;
		}
		try {
			return this._animBridge;
		} catch (_) {
			return null;
		}
	};

	// Runs open/close animations via the bridge or CSS fallback; returns duration.
	CardPopover.prototype._playAnimation = function (name, durationMs) {
		if (!this.popover || !name) {
			return null;
		}
		var bridge = this._resolveAnimationBridge();
		var opts = { durationMs: durationMs, allowEssential: true };
		if (bridge && typeof bridge.play === "function") {
			try {
				bridge.play(this.popover, name, opts);
				return durationMs || null;
			} catch (_) { }
		}
		// Fallback: manual data-attribute toggle
		this.popover.setAttribute("data-animation", name);
		if (typeof durationMs === "number") {
			this.popover.style.animationDuration = durationMs + "ms";
		} else {
			this.popover.style.removeProperty("animation-duration");
		}
		this.popover.style.animationName = "none";
		void this.popover.offsetWidth;
		this.popover.style.animationName = "";
		return durationMs || null;
	};

	CardPopover.prototype._clearAnimationState = function () {
		if (!this.popover) {
			return;
		}
		this.popover.removeAttribute("data-animation");
		this.popover.style.removeProperty("animation-duration");
		this.popover.style.animationName = "";
	};

	// Top-level positioning hook; currently only float mode is active.
	CardPopover.prototype._position = function (card) {
		if (!this.popover || !card) {
			return;
		}
		this._positionFloating(card);
	};

	// Places the popover relative to the card while keeping it inside the viewport.
	CardPopover.prototype._positionFloating = function (card) {
		var rect = card.getBoundingClientRect();
		var scrollTop = window.pageYOffset || document.documentElement.scrollTop || 0;
		var scrollLeft = window.pageXOffset || document.documentElement.scrollLeft || 0;
		var offset = typeof this.options.offset === "number" ? this.options.offset : 12;

		this.popover.style.position = "absolute";
		this.popover.style.right = "auto";
		this.popover.style.bottom = "auto";
		this.popover.style.maxWidth = "";

		// Reset to measure natural size
		this.popover.style.top = "0px";
		this.popover.style.left = "0px";

		var viewportWidth = document.documentElement.clientWidth || window.innerWidth;
		var viewportHeight = document.documentElement.clientHeight || window.innerHeight;
		var popRect = this.popover.getBoundingClientRect();

		var spaceRight = viewportWidth - rect.right;
		var spaceLeft = rect.left;
		var spaceBelow = viewportHeight - rect.bottom;
		var spaceAbove = rect.top;

		var placeRight = (spaceRight >= popRect.width + offset) || (spaceRight >= spaceLeft);
		var placeBelow = (spaceBelow >= popRect.height + offset) || (spaceBelow >= spaceAbove);

		var top = placeBelow ? (rect.bottom + scrollTop + offset) : (rect.top + scrollTop - popRect.height - offset);
		var left = placeRight ? (rect.right + scrollLeft + offset) : (rect.left + scrollLeft - popRect.width - offset);

		// Clamp within viewport padding
		var minX = 16 + scrollLeft;
		var maxX = viewportWidth - popRect.width - 16 + scrollLeft;
		var minY = 16 + scrollTop;
		var maxY = viewportHeight - popRect.height - 16 + scrollTop;

		this.popover.style.left = Math.max(minX, Math.min(maxX, left)) + "px";
		this.popover.style.top = Math.max(minY, Math.min(maxY, top)) + "px";
	};


	// Human-friendly timestamp helper for metadata table.
	CardPopover.prototype._formatDate = function (value) {
		var date = new Date(value);
		if (isNaN(date.getTime())) {
			return value;
		}
		return date.toLocaleString(undefined, {
			year: "numeric",
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit"
		});
	};

	// Basic byte-size formatter (B → KB/MB/etc).
	CardPopover.prototype._formatSize = function (value) {
		var numeric = Number(value);
		if (!isFinite(numeric) || numeric < 0) {
			return value;
		}
		var units = ["B", "KB", "MB", "GB", "TB"];
		var unitIndex = 0;
		while (numeric >= 1024 && unitIndex < units.length - 1) {
			numeric = numeric / 1024;
			unitIndex += 1;
		}
		return numeric.toFixed(numeric >= 10 || unitIndex === 0 ? 0 : 1) + " " + units[unitIndex];
	};

	// Fetches the optional JSON metadata for a card, with simple caching.
	CardPopover.prototype._loadMetadata = function (card) {
		if (!card) {
			return Promise.resolve(null);
		}
		var jsonPath = card.getAttribute("data-cardInfo-json");
		if (!jsonPath) {
			return Promise.resolve(null);
		}
		var cacheKey = jsonPath;
		if (Object.prototype.hasOwnProperty.call(this._metadataCache, cacheKey)) {
			return Promise.resolve(this._metadataCache[cacheKey]);
		}
		if (this._pendingMetadata[cacheKey]) {
			return this._pendingMetadata[cacheKey];
		}
		var urlCandidates = [];
		var explicitUrl = card.getAttribute("data-cardInfo-jsonUrl");
		if (explicitUrl) {
			urlCandidates.push(explicitUrl);
		}
		var encodedRelative = this._encodeRelativePath(jsonPath);
		for (var i = 0; i < this.fileBaseUrls.length; i++) {
			var base = this.fileBaseUrls[i];
			if (!base) continue;
			urlCandidates.push(base.replace(/\/+$/, "") + "/" + encodedRelative);
		}
		if (!urlCandidates.length) {
			return Promise.resolve(null);
		}

		var self = this;
		var attemptIndex = 0;

		var fetchPromise = new Promise(function (resolve) {
			function attempt() {
				if (attemptIndex >= urlCandidates.length) {
					resolve(null);
					return;
				}
				var url = urlCandidates[attemptIndex++];
				fetch(url, {
					method: "GET",
					mode: "cors",
					credentials: "same-origin",
					headers: {
						"Accept": "application/json"
					},
					cache: "no-store"
				}).then(function (response) {
					if (!response.ok) {
						throw new Error("Metadata fetch failed with status " + response.status);
					}
					return response.json();
				}).then(function (data) {
					self._metadataCache[cacheKey] = data;
					resolve(data);
				}).catch(function () {
					attempt();
				});
			}
			attempt();
		});

		this._pendingMetadata[cacheKey] = fetchPromise;

		return fetchPromise.finally(function () {
			delete self._pendingMetadata[cacheKey];
		});
	};

	// Encodes each path segment for safe fetch URLs.
	CardPopover.prototype._encodeRelativePath = function (path) {
		return String(path).split("/").map(function (segment, idx) {
			if (!segment) {
				return "";
			}
			if (idx === 0 && segment === "user?") {
				return segment;
			}
			return encodeURIComponent(segment);
		}).join("/");
	};

	CardPopover.prototype._extractTitle = function (metadata) {
		if (!metadata || typeof metadata !== "object") {
			return "";
		}
		var title = metadata.title || metadata.Title || metadata.cardTitle || metadata.promptTitle || "";
		if (!title && metadata.prompt) {
			title = metadata.prompt;
		}
		if (!title && metadata.meta && typeof metadata.meta === "object") {
			title = metadata.meta.title || metadata.meta.Title || "";
			if (!title && metadata.meta.prompt) {
				title = metadata.meta.prompt;
			}
		}
		if (!title && metadata.data && typeof metadata.data === "object") {
			title = metadata.data.title || metadata.data.Title || "";
			if (!title && metadata.data.prompt) {
				title = metadata.data.prompt;
			}
		}
		if (!title && Array.isArray(metadata.layers)) {
			for (var i = 0; i < metadata.layers.length; i++) {
				var layer = metadata.layers[i];
				if (layer && typeof layer === "object" && layer.title) {
					title = layer.title;
					break;
				}
			}
		}
		if (typeof title === "string") {
			return title.trim();
		}
		return "";
	};

	function parsePopoverOptions(hostEl) {
		if (!hostEl || !hostEl.dataset) {
			return {};
		}
		var ds = hostEl.dataset;
		var options = {};
		if (ds.cardpopoverFileBaseUrls) {
			var list = ds.cardpopoverFileBaseUrls.split(/[,\s]+/);
			options.fileBaseUrls = list.filter(function (entry) { return !!entry; });
		}
		if (ds.cardpopoverTemplateSelector) {
			options.template = document.querySelector(ds.cardpopoverTemplateSelector);
		}
		if (ds.cardpopoverRenderRoot) {
			options.renderRoot = document.querySelector(ds.cardpopoverRenderRoot);
		}
		return options;
	}

	function resolveHost(elOrSelector) {
		if (!elOrSelector) return null;
		if (typeof elOrSelector === "string") {
			return document.querySelector(elOrSelector);
		}
		return elOrSelector;
	}

	function mountCardPopover(host, options) {
		var container = resolveHost(host);
		if (!container) return null;
		var dataOptions = parsePopoverOptions(container);
		var merged = Object.assign({}, dataOptions, options || {});
		if (!merged.popoverEl) {
			var existing = container.querySelector && container.querySelector("[data-cardpopover]");
			if (!existing) {
				existing = document.querySelector("[data-cardpopover]");
			}
			merged.popoverEl = existing;
		}
		if (!merged.template) {
			merged.template = document.querySelector("[data-cardpopover-template]");
		}
		var instance = new CardPopover(this.gCinter, container, merged);
		container.__cardPopover = instance;
		return instance;
	}

	function unmountCardPopover(host) {
		var container = resolveHost(host);
		if (!container || !container.__cardPopover) return;
		var instance = container.__cardPopover;
		if (instance && typeof instance.destroy === "function") {
			try { instance.destroy(); } catch (_) { }
		}
		container.__cardPopover = null;
	}

	global.CardPopover = CardPopover;
	global.CardPopover.mount = mountCardPopover;
	global.CardPopover.unmount = unmountCardPopover;
})(window);
