/**
 * HelperOverlay is the front-end tour/onboarding driver that shows inline
 * tooltips and walkthrough steps for Cinter workspaces. It clones a template
 * from the document, loads helper metadata, and coordinates the navigation UI.
 *
 * The module keeps all of its gHelperState in a shared `gHelperState` bag so that the
 * overlay can survive workspace switches without reloading the page.
 */

// Location of the helper metadata JSON (workspaces, steps, tooltips).

HelperOverlay = function (cinter) {
	this.init(cinter);
};

var HELPER_TOOLTIP_COOKIE_KEY = "Cinter.HelperOverlay.TooltipsEnabled";
var HELPER_DELAYED_TOOLTIP_COOKIE_KEY = "Cinter.HelperOverlay.DelayedTooltipsEnabled";

/*
This is the proto for the object allocated and held by the app that gives it access to the helper state
*/

HelperOverlay.prototype = {

	constructor: HelperOverlay,

	init: function (cinter) {
		this.gCinter = cinter

		this.gHelperState = {
			// Whether Initialize has succeeded for the current document.
			initialized: false,
			// Document that owns the overlay DOM.
			hostDocument: null,
			// <template> node that provides the overlay markup.
			templateEl: null,
			// Root overlay element cloned from the template.
			rootNode: null,
			// Pointers to important child elements (title, body, buttons).
			refs: null,
			// Parsed helper metadata (workspaces -> onboarding/tooltip config).
			helperData: null,
			// Promise returned while helper metadata is loading.
			helperDataPromise: null,
			// Map of workspace progress saved to localStorage.
			progress: {},
			// Name of the active workspace.
			currentWorkspace: null,
			// Helper config for the active workspace.
			currentWorkspaceConfig: null,
			// Array of onboarding steps currently being shown.
			currentSequence: [],
			// Version string attached to the onboarding sequence (used for invalidation).
			currentSequenceVersion: null,
			// Index of the current step within `currentSequence`.
			currentIndex: -1,
			// Cached copy of the current step object.
			currentStep: null,
			// Mode flag: "hidden", "tooltip", or "onboarding".
			mode: "hidden",
			// Whether hover/focus tooltips are currently enabled.
			tooltipsEnabled: true,
			// Whether hover/focus tooltips should delay before showing.
			delayedTooltipsEnabled: true,
			// Delay duration (ms) used when delayed tooltips are enabled.
			tooltipDelayMs: 1500,
			// Active tooltip handlers that need to be torn down on exit.
			boundTooltipHandlers: [],
			// Pending delayed tooltip timer metadata.
			pendingTooltipDisplay: null,
			// When true, the next init call will wipe stored progress.
			resetOnNextInit: false,
			// Workspace whose tooltip handlers are currently bound (to avoid rebinding).
			tooltipBindingsWorkspace: null,
			// Prevent repeated missing-config log spam per workspace.
			missingWorkspaceLogCache: {}
		};

		// Centralised cache of UI gHelperState, helper data, and progression metadata.
	},

	/*
	Two Publich Functions - Initialize and HandleEvent
	*/

	// Set up the overlay inside the provided document (or window.document).
	Initialize: function (options) {
		// Skip reinitialisation if we already booted for this document.
		// if (this.gHelperState.initialized) {
		// 	return;
		// }

		// Use the provided document (or default to window.document).
		var doc = (options && options.document) || document;

		this.gHelperState.hostDocument = doc;
		// Locate the <template> that describes the overlay shell.
		this.gHelperState.templateEl = doc.querySelector("[data-helper-template]");
		if (!this.gHelperState.templateEl) {
			console.warn("Helper overlay template not found.");
			this.gHelperState.initialized = false;
			return;
		}

		// Clone the template (content or fallback) so we can edit independently.
		this.gHelperState.rootNode = this.cloneTemplate(this.gHelperState.templateEl);
		if (!this.gHelperState.rootNode) {
			console.warn("Helper overlay template is missing expected content.");
			this.gHelperState.initialized = false;
			return;
		}

		// Prime the instance with identifying attributes and keep it hidden initially.
		this.gHelperState.rootNode.setAttribute("data-helper-instance", "true");
		this.gHelperState.rootNode.setAttribute("data-helper-type", "tooltip");
		this.gHelperState.rootNode.style.display = "none";

		// Collect references to child nodes we reuse for each step.
		this.gHelperState.refs = {
			title: this.gHelperState.rootNode.querySelector("[data-helper-title]"),
			body: this.gHelperState.rootNode.querySelector("[data-helper-info]"),
			close: this.gHelperState.rootNode.querySelector("[data-helper-close]"),
			pager: this.gHelperState.rootNode.querySelector("[data-helper-pager]"),
			previousItem: this.gHelperState.rootNode.querySelector("[data-helper-link].previous"),
			nextItem: this.gHelperState.rootNode.querySelector("[data-helper-link].next"),
			previousLink: this.gHelperState.rootNode.querySelector("[data-helper-link-previous]"),
			nextLink: this.gHelperState.rootNode.querySelector("[data-helper-link-next]")
		};

		// Decide whether to drop any persisted progress.
		var shouldReset = false;
		if (options && options.resetProgress === true) {
			shouldReset = true;
		} else if (this.gHelperState.resetOnNextInit === true) {
			shouldReset = true;
		}


		// Ensure the node is attached and begin loading helper metadata.
		this.ensureAttached();
		this.ensureDataLoaded();
		this.gHelperState.tooltipsEnabled = this.readTooltipEnabledFromCookie();
		this.gHelperState.delayedTooltipsEnabled = this.readDelayedTooltipEnabledFromCookie();

		// Either clear stored progress or rehydrate from disk.
		if (shouldReset) {
			this.gHelperState.resetOnNextInit = false;
			this.resetProgressState();
		} else {
			this.loadProgressFromStorage();
		}

		// Flag the overlay as ready for use.
		this.gHelperState.initialized = true;// Wire pager controls to advance/rewind onboarding steps.
		var self = this;
		if (this.gHelperState.refs.close) {
			this.gHelperState.refs.close.addEventListener("click", () => { self.closeHandler() });
		}
		if (this.gHelperState.refs.previousLink) {
			this.gHelperState.refs.previousLink.addEventListener("click", function (evt) {
				if (self.gHelperState.mode !== "onboarding") {
					evt.preventDefault();
					return;
				}
				evt.preventDefault();
				self.ShowPrevious();
			});
		}
		if (this.gHelperState.refs.nextLink) {
			this.gHelperState.refs.nextLink.addEventListener("click", function (evt) {
				if (self.gHelperState.mode !== "onboarding") {
					evt.preventDefault();
					return;
				}
				evt.preventDefault();
				self.ShowNext();
			});
		}

	},


	HandleEvent: function (cinter, event) {
		if (event.type == "enter") {
			this.HandleWorkspaceEnter(event.workspaceName);
		} else if (event.type == "exit") {
			this.HandleWorkspaceExit(event.workspaceName);
		}
	},

	/*
	Everything below here is provate I believe
	*/


	// Close button hides the overlay (and marks the tour complete when relevant).
	closeHandler: function (evt) {
		if (evt && typeof evt.preventDefault === "function") {
			evt.preventDefault();
		}
		if (this.gHelperState.mode === "onboarding" && this.gHelperState.currentWorkspace && this.gHelperState.currentStep) {
			this.markWorkspaceComplete(this.gHelperState.currentWorkspace, this.gHelperState.currentStep.version);
		}
		this.hideOverlay();
	},
	// Ensure the overlay's DOM is attached to the given host node.
	EnsureAttached: function (target) {
		this.ensureAttached(target);
	},
	// Hook invoked once workspaces have finished loading; re-attach the overlay.
	OnWorkspacesReady: function () {
		this.ensureAttached();
	},
	// Expose internal initialization status.
	IsInitialized: function () {
		return this.gHelperState.initialized;
	},
	// Return the overlay root so callers can inspect or move it.
	GetRoot: function () {
		return this.gHelperState.rootNode || null;
	},
	// Called before leaving a workspace to tear down this.gHelperState and handlers.
	HandleWorkspaceExit: function () {
		this.hideOverlay();
		this.teardownTooltipHandlers();
		this.gHelperState.currentWorkspace = null;
		this.gHelperState.currentWorkspaceConfig = null;
		this.gHelperState.currentSequence = [];
		this.gHelperState.currentSequenceVersion = null;
		this.gHelperState.currentIndex = -1;
		this.gHelperState.currentStep = null;
		this.gHelperState.mode = "hidden";
	},
	// Load helper config for a workspace and begin the onboarding sequence.
	HandleWorkspaceEnter: function (workspaceName) {
		if (!workspaceName) {
			return;
		}
		this.ensureAttached();
		var self = this;
		var workspaceConfig = this.resolveWorkspaceHelperConfig(workspaceName);
		if (workspaceConfig) {
			this.applyWorkspaceConfig(workspaceName, workspaceConfig);
			this.ensureDataLoaded().then(function (helperData) {
				self.mergeGlobalTooltips(workspaceName, helperData);
			});
			return;
		}

		// Backward-compatible fallback while legacy helperInfo.json is still present.
		this.ensureDataLoaded().then(function (helperData) {
			if (!helperData || !helperData.workspaces) {
				self.hideOverlay();
				self.teardownTooltipHandlers();
				return;
			}
			var fallbackConfig = helperData.workspaces && helperData.workspaces[workspaceName];
			var globalTooltips = Array.isArray(helperData.globalTooltips) ? helperData.globalTooltips : [];
			if (!fallbackConfig && globalTooltips.length === 0) {
				self.hideOverlay();
				self.teardownTooltipHandlers();
				return;
			}
			var effectiveConfig = Object.assign({}, fallbackConfig || {});
			effectiveConfig.tooltips = globalTooltips.concat(Array.isArray(effectiveConfig.tooltips) ? effectiveConfig.tooltips : []);
			self.applyWorkspaceConfig(workspaceName, effectiveConfig);
		});
	},

	// Add global helper definitions to the active workspace config without
	// replacing workspace-specific onboarding or tooltip behavior.
	mergeGlobalTooltips: function (workspaceName, helperData) {
		if (!helperData || this.gHelperState.currentWorkspace !== workspaceName) return;
		var globalTooltips = Array.isArray(helperData.globalTooltips) ? helperData.globalTooltips : [];
		if (!globalTooltips.length || !this.gHelperState.currentWorkspaceConfig) return;
		var config = Object.assign({}, this.gHelperState.currentWorkspaceConfig);
		var workspaceTooltips = Array.isArray(config.tooltips) ? config.tooltips : [];
		var existingIds = workspaceTooltips.map(function (tooltip) { return tooltip && tooltip.id; });
		config.tooltips = globalTooltips.filter(function (tooltip) {
			return tooltip && existingIds.indexOf(tooltip.id) === -1;
		}).concat(workspaceTooltips);
		this.gHelperState.currentWorkspaceConfig = config;
		this.RefreshTooltips();
	},

	resolveWorkspaceHelperConfig: function (workspaceName) {
		var settings = this.gCinter && this.gCinter.gWorkspaceSettings
			? this.gCinter.gWorkspaceSettings[workspaceName]
			: null;
		var payload = settings && settings.workspaces ? settings.workspaces : null;
		if (!payload || typeof payload !== "object" || Object.keys(payload).length === 0) {
			this.logMissingWorkspaceHelperConfig(workspaceName);
			return null;
		}
		if (!payload.onboarding && !Array.isArray(payload.tooltips)) {
			return null;
		}
		return payload;
	},

	logMissingWorkspaceHelperConfig: function (workspaceName) {
		if (!workspaceName) {
			return;
		}
		if (!this.gHelperState.missingWorkspaceLogCache) {
			this.gHelperState.missingWorkspaceLogCache = {};
		}
		if (this.gHelperState.missingWorkspaceLogCache[workspaceName]) {
			return;
		}
		this.gHelperState.missingWorkspaceLogCache[workspaceName] = true;
		var msg = "no HelperOverlay JSON for " + workspaceName;
		if (this.gCinter && typeof this.gCinter.log === "function") {
			this.gCinter.log(msg);
		} else {
			console.log(msg);
		}
	},

	applyWorkspaceConfig: function (workspaceName, workspaceConfig) {
		if (!workspaceConfig) {
			this.hideOverlay();
			this.teardownTooltipHandlers();
			return;
		}

		var onboarding = workspaceConfig.onboarding;
		if (!onboarding || !Array.isArray(onboarding.steps) || onboarding.steps.length === 0) {
			this.hideOverlay();
			this.teardownTooltipHandlers();
			this.gHelperState.currentWorkspace = workspaceName;
			this.gHelperState.currentWorkspaceConfig = workspaceConfig;
			// Allow tooltip-only workspaces when onboarding is absent.
			this.bindTooltipHandlers(this.gHelperState.currentWorkspaceConfig);
			return;
		}

		var progressInfo = this.gHelperState.progress[workspaceName];
		if (progressInfo && progressInfo.completed && progressInfo.version === onboarding.version) {
			this.hideOverlay();
			this.teardownTooltipHandlers();
			this.gHelperState.currentWorkspace = workspaceName;
			this.gHelperState.currentWorkspaceConfig = workspaceConfig;
			this.bindTooltipHandlers(this.gHelperState.currentWorkspaceConfig);
			return;
		}

		this.gHelperState.currentWorkspace = workspaceName;
		this.gHelperState.currentWorkspaceConfig = workspaceConfig;
		this.gHelperState.currentSequence = onboarding.steps.slice();
		this.gHelperState.currentSequenceVersion = onboarding.version || "";
		this.gHelperState.currentIndex = 0;
		this.showCurrentStep();
	},
	// Advance to the next onboarding step (completes the tour at the end).
	ShowNext: function () {
		if (this.gHelperState.mode !== "onboarding") {
			return;
		}
		var nextIndex = this.gHelperState.currentIndex + 1;
		if (nextIndex >= this.gHelperState.currentSequence.length) {
			if (this.gHelperState.currentWorkspace && this.gHelperState.currentStep) {
				this.markWorkspaceComplete(this.gHelperState.currentWorkspace, this.gHelperState.currentStep.version);
			}
			this.hideOverlay();
			return;
		}
		this.gHelperState.currentIndex = nextIndex;
		this.showCurrentStep();
	},
	// Go back to the previous onboarding step when available.
	ShowPrevious: function () {
		if (this.gHelperState.mode !== "onboarding") {
			return;
		}
		var prevIndex = this.gHelperState.currentIndex - 1;
		if (prevIndex < 0) {
			return;
		}
		this.gHelperState.currentIndex = prevIndex;
		this.showCurrentStep();
	},
	// Immediately hide the overlay without mutating stored progress.
	Hide: function () {
		this.hideOverlay();
	},
	// Clear persisted progress and restart onboarding if currently active.
	ResetProgress: function () {
		this.resetProgressState();
		this.gHelperState.resetOnNextInit = false;
		if (this.gHelperState.currentWorkspace && this.gHelperState.currentSequence && this.gHelperState.currentSequence.length > 0) {
			this.gHelperState.currentIndex = 0;
			this.showCurrentStep();
		} else {
			this.hideOverlay();
		}
	},
	// Request that progress be reset the next time Initialize executes.
	ResetProgressOnNextInit: function () {
		this.gHelperState.resetOnNextInit = true;
	},

	/*
		
	These are statically allocated functions for the overlay system
		
	*/

	// Clone the helper overlay template and return a detached DOM node.
	cloneTemplate: function (templateEl) {
		if (!templateEl) {
			return null;
		}
		if (templateEl.content && templateEl.content.firstElementChild) {
			return templateEl.content.firstElementChild.cloneNode(true);
		}
		return templateEl.firstElementChild ? templateEl.firstElementChild.cloneNode(true) : null;
	},

	// Ensure helper metadata has been loaded, returning a promise for the data.
	ensureDataLoaded: function () {
		if (this.gHelperState.helperData) {
			return Promise.resolve(this.gHelperState.helperData);
		}
		if (this.gHelperState.helperDataPromise) {
			return this.gHelperState.helperDataPromise;
		}
		var self = this
		this.gHelperState.helperDataPromise = new Promise(function (resolve) {
			// Fetch helper metadata via XHR (must support older browsers without fetch).

			var DATA_URL = "./Code/Workspaces/helperInfo.json";
			var path = "./Code/Workspaces/helperInfo.json";
			self.gCinter.DownloadItem(DATA_URL, path, 'json', (response, path_written, url_retrieved) => {
				try {
					// DownloadItem now returns parsed JSON directly, but keep compatibility
					// with legacy callback payloads that wrapped data in { response }.
					var payload = (response && typeof response === "object" && response.response !== undefined)
						? response.response
						: response;
					self.gHelperState.helperData = payload || null;
				} catch (err) {
					console.error("Helper overlay JSON parse error:", err);
					self.gHelperState.helperData = null;
				}
				// Resolve the promise with either parsed data or null on failure.
				resolve(self.gHelperState.helperData);
			})
		})

		return this.gHelperState.helperDataPromise;
	},

	// Attach the overlay root to the host document if it has not been inserted yet.
	ensureAttached: function (host) {
		if (!this.gHelperState.initialized || !this.gHelperState.rootNode) {
			return;
		}
		var parent = host || (this.gHelperState.hostDocument && this.gHelperState.hostDocument.body);
		if (!parent) {
			return;
		}
		if (!parent.contains(this.gHelperState.rootNode)) {
			parent.appendChild(this.gHelperState.rootNode);
		}
	},

	// Remove any directional classes so the overlay can be repositioned safely.
	clearPlacementClasses: function () {
		if (!this.gHelperState.rootNode) {
			return;
		}
		this.gHelperState.rootNode.classList.remove("top", "bottom", "left", "right");
	},

	// Hide the overlay entirely and reset the current step/mode.
	hideOverlay: function () {
		if (!this.gHelperState.rootNode) {
			return;
		}
		this.gHelperState.rootNode.style.display = "none";
		this.clearPlacementClasses();
		this.gHelperState.rootNode.setAttribute("data-helper-type", "tooltip");
		this.gHelperState.mode = "hidden";
		this.gHelperState.currentStep = null;
	},

	readTooltipEnabledFromCookie: function () {
		try {
			var list = (document && document.cookie ? document.cookie : "").split(";");
			for (var i = 0; i < list.length; i++) {
				var chunk = list[i].trim();
				if (chunk.indexOf(HELPER_TOOLTIP_COOKIE_KEY + "=") !== 0) {
					continue;
				}
				var raw = decodeURIComponent(chunk.substring((HELPER_TOOLTIP_COOKIE_KEY + "=").length)).toLowerCase();
				return !(raw === "0" || raw === "false" || raw === "off");
			}
		} catch (_) { }
		// Default is enabled when cookie is absent.
		return true;
	},

	writeTooltipEnabledCookie: function (enabled) {
		try {
			var value = enabled ? "true" : "false";
			document.cookie = HELPER_TOOLTIP_COOKIE_KEY + "=" + encodeURIComponent(value) + "; path=/; max-age=31536000; samesite=lax";
		} catch (_) { }
	},

	readDelayedTooltipEnabledFromCookie: function () {
		try {
			var list = (document && document.cookie ? document.cookie : "").split(";");
			for (var i = 0; i < list.length; i++) {
				var chunk = list[i].trim();
				if (chunk.indexOf(HELPER_DELAYED_TOOLTIP_COOKIE_KEY + "=") !== 0) {
					continue;
				}
				var raw = decodeURIComponent(chunk.substring((HELPER_DELAYED_TOOLTIP_COOKIE_KEY + "=").length)).toLowerCase();
				return !(raw === "0" || raw === "false" || raw === "off");
			}
		} catch (_) { }
		// Default is enabled when cookie is absent.
		return true;
	},

	writeDelayedTooltipEnabledCookie: function (enabled) {
		try {
			var value = enabled ? "true" : "false";
			document.cookie = HELPER_DELAYED_TOOLTIP_COOKIE_KEY + "=" + encodeURIComponent(value) + "; path=/; max-age=31536000; samesite=lax";
		} catch (_) { }
	},

	IsTooltipsEnabled: function () {
		return this.gHelperState.tooltipsEnabled !== false;
	},

	SetTooltipsEnabled: function (enabled) {
		var next = enabled !== false;
		this.gHelperState.tooltipsEnabled = next;
		this.writeTooltipEnabledCookie(next);
		if (!next) {
			this.cancelPendingTooltipDisplay();
		}
		if (!next && this.gHelperState.mode === "tooltip") {
			this.hideOverlay();
		}
	},

	// Rebind metadata-driven tooltips after a component replaces dynamic controls.
	RefreshTooltips: function () {
		if (!this.gHelperState.currentWorkspaceConfig) return;
		this.teardownTooltipHandlers();
		this.bindTooltipHandlers(this.gHelperState.currentWorkspaceConfig);
	},

	IsDelayedTooltipsEnabled: function () {
		return this.gHelperState.delayedTooltipsEnabled !== false;
	},

	SetDelayedTooltipsEnabled: function (enabled) {
		var next = enabled !== false;
		this.gHelperState.delayedTooltipsEnabled = next;
		this.writeDelayedTooltipEnabledCookie(next);
		if (!next) {
			this.cancelPendingTooltipDisplay();
		}
	},

	// Toggle next/previous controls depending on onboarding progress.
	updatePagerControls: function () {
		if (!this.gHelperState.refs) {
			return;
		}
		var previous = this.gHelperState.refs.previousLink;
		var next = this.gHelperState.refs.nextLink;

		if (!previous || !next) {
			return;
		}

		if (this.gHelperState.mode !== "onboarding") {
			previous.setAttribute("aria-disabled", "true");
			previous.classList.add("disabled");
			next.setAttribute("aria-disabled", "true");
			next.classList.add("disabled");
			return;
		}

		var hasPrev = this.gHelperState.currentIndex > 0;
		var hasNext = this.gHelperState.currentIndex >= 0 && this.gHelperState.currentIndex < this.gHelperState.currentSequence.length - 1;

		if (hasPrev) {
			previous.classList.remove("disabled");
			previous.removeAttribute("aria-disabled");
		} else {
			previous.classList.add("disabled");
			previous.setAttribute("aria-disabled", "true");
		}

		if (hasNext) {
			next.classList.remove("disabled");
			next.removeAttribute("aria-disabled");
			next.textContent = next.getAttribute("data-label-next") || "Next";

		} else {
			next.classList.add("disabled");
			next.setAttribute("aria-disabled", "true");
			next.textContent = next.getAttribute("data-label-done") || "Done";

		}
	},

	// Swap title/body content and set the correct mode for the current step.
	applyStepContent: function (step) {
		if (!this.gHelperState.refs) {
			return;
		}
		var resolveMessage = function (value) {
			if (this.gCinter && typeof this.gCinter.ResolveStatusMessage === "function") {
				return this.gCinter.ResolveStatusMessage(value);
			}
			if (value === undefined || value === null) return "";
			if (typeof value !== "object") return String(value);
			return String(value.fallback || value.text || value.message || value.key || "");
		}.bind(this);
		if (this.gHelperState.refs.title) {
			this.gHelperState.refs.title.textContent = resolveMessage(step.title);
		}
		if (this.gHelperState.refs.body) {
			var body = resolveMessage(step.body);
			if (body) {
				this.gHelperState.refs.body.innerHTML = body;
			} else {
				this.gHelperState.refs.body.textContent = "";
			}
		}
		if (this.gHelperState.rootNode) {
			this.gHelperState.mode = step.templateStyle === "onboarding" ? "onboarding" : "tooltip";
			this.gHelperState.rootNode.setAttribute("data-helper-type", this.gHelperState.mode);
		}
	},

	// Position the overlay relative to an anchor element (centered when absent).
	applyPlacement: function (targetElement, placement) {
		if (!this.gHelperState.rootNode) {
			return;
		}

		this.ensureAttached();
		this.gHelperState.rootNode.style.display = "block";
		this.gHelperState.rootNode.style.visibility = "hidden";

		this.clearPlacementClasses();
		if (placement) {
			this.gHelperState.rootNode.classList.add(placement);
		}

		var scrollX = window.pageXOffset || document.documentElement.scrollLeft || 0;
		var scrollY = window.pageYOffset || document.documentElement.scrollTop || 0;
		var viewportWidth = window.innerWidth || document.documentElement.clientWidth;
		var viewportHeight = window.innerHeight || document.documentElement.clientHeight;
		var rootWidth = this.gHelperState.rootNode.offsetWidth;
		var rootHeight = this.gHelperState.rootNode.offsetHeight;

		var top = 0;
		var left = 0;

		if (!targetElement) {
			left = (viewportWidth - rootWidth) / 2 + scrollX;
			top = (viewportHeight - rootHeight) / 2 + scrollY;
		} else {
			var rect = targetElement.getBoundingClientRect();
			switch (placement) {
				case "top":
					top = rect.top + scrollY - rootHeight - 16;
					left = rect.left + scrollX + (rect.width - rootWidth) / 2;
					break;
				case "bottom":
					top = rect.bottom + scrollY + 16;
					left = rect.left + scrollX + (rect.width - rootWidth) / 2;
					break;
				case "left":
					top = rect.top + scrollY + (rect.height - rootHeight) / 2;
					left = rect.left + scrollX - rootWidth - 16;
					break;
				case "right":
					top = rect.top + scrollY + (rect.height - rootHeight) / 2;
					left = rect.right + scrollX + 16;
					break;
				case "center":
				default:
					left = (viewportWidth - rootWidth) / 2 + scrollX;
					top = (viewportHeight - rootHeight) / 2 + scrollY;
					break;
			}
		}

		var minMargin = 16;
		left = Math.max(minMargin + scrollX, Math.min(left, scrollX + viewportWidth - rootWidth - minMargin));
		top = Math.max(minMargin + scrollY, Math.min(top, scrollY + viewportHeight - rootHeight - minMargin));

		this.gHelperState.rootNode.style.left = left + "px";
		this.gHelperState.rootNode.style.top = top + "px";
		this.gHelperState.rootNode.style.visibility = "visible";
	},
	// Query the host document for an element matching the provided selector.
	resolveTarget: function (selector) {
		if (!selector || !this.gHelperState.hostDocument) {
			return null;
		}
		try {
			return this.gHelperState.hostDocument.querySelector(selector);
		} catch (err) {
			console.warn("Invalid helper selector:", selector, err);
			return null;
		}
	},

	// Feature-detect whether localStorage is writable (Safari private mode, etc.).
	storageAvailable: function () {
		try {
			var testKey = "__cinter_helper_overlay_test__";
			window.localStorage.setItem(testKey, testKey);
			window.localStorage.removeItem(testKey);
			return true;
		} catch (err) {
			return false;
		}
	},
	// Restore previously completed onboarding runs from localStorage.
	loadProgressFromStorage: function () {
		if (!this.storageAvailable()) {
			return;
		}
		try {
			var raw = window.localStorage.getItem("Cinter.HelperOverlay.Progress");
			if (raw) {
				var parsed = JSON.parse(raw);
				if (parsed && typeof parsed === "object") {
					this.gHelperState.progress = parsed;
				}
			}
		} catch (err) {
			console.warn("Failed to load helper overlay progress:", err);
		}
	},

	// Save onboarding progress so we can skip completed walks next time.
	saveProgressToStorage: function () {
		if (!this.storageAvailable()) {
			return;
		}
		try {
			window.localStorage.setItem("Cinter.HelperOverlay.Progress", JSON.stringify(this.gHelperState.progress));
		} catch (err) {
			console.warn("Failed to persist helper overlay progress:", err);
		}
	},

	// Clear cached progress and persist the empty this.gHelperState.
	resetProgressState: function () {
		this.gHelperState.progress = {};
		this.saveProgressToStorage();
	},

	// Remember that a workspace onboarding flow has been completed at a version.
	markWorkspaceComplete: function (workspaceName, version) {
		this.gHelperState.progress[workspaceName] = {
			version: version || "",
			completed: true,
			completedAt: Date.now()
		};
		this.saveProgressToStorage();
	},

	// Remove mouse/focus handlers that show tooltips to avoid leaks.
	teardownTooltipHandlers: function () {
		this.cancelPendingTooltipDisplay();
		if (!this.gHelperState.boundTooltipHandlers || this.gHelperState.boundTooltipHandlers.length === 0) {
			return;
		}
		this.gHelperState.boundTooltipHandlers.forEach(function (binding) {
			if (binding.element && binding.enterHandler) {
				binding.element.removeEventListener("mouseenter", binding.enterHandler);
			}
			if (binding.element && binding.leaveHandler) {
				binding.element.removeEventListener("mouseleave", binding.leaveHandler);
			}
			if (binding.element && binding.focusHandler) {
				binding.element.removeEventListener("focus", binding.focusHandler);
			}
			if (binding.element && binding.blurHandler) {
				binding.element.removeEventListener("blur", binding.blurHandler);
			}
		});
		this.gHelperState.boundTooltipHandlers = [];
		this.gHelperState.tooltipBindingsWorkspace = null;
	},

	// Render a specific step and place the overlay near the provided anchor.
	showStep: function (step, anchorElement) {
		this.gHelperState.currentStep = step;
		this.gHelperState.mode = step.templateStyle === "onboarding" ? "onboarding" : "tooltip";
		this.applyStepContent(step);
		this.updatePagerControls();
		this.applyPlacement(anchorElement, step.placement || "center");
	},

	// Display whichever step `currentIndex` points to, hiding the overlay when invalid.
	showCurrentStep: function () {
		if (!this.gHelperState.currentSequence || this.gHelperState.currentIndex < 0 || this.gHelperState.currentIndex >= this.gHelperState.currentSequence.length) {
			this.hideOverlay();
			return;
		}
		var step = this.gHelperState.currentSequence[this.gHelperState.currentIndex];
		if (!step) {
			this.hideOverlay();
			return;
		}
		this.gHelperState.currentStep = step;
		step.version = this.gHelperState.currentSequenceVersion || step.version;
		if (this.gHelperState.currentWorkspaceConfig) {
			this.bindTooltipHandlers(this.gHelperState.currentWorkspaceConfig);
		}
		var anchor = this.resolveTarget(step.targetSelector);
		this.showStep(step, anchor);
	},
	enterHandler: function (tooltip, el) {
		if (this.gHelperState.mode === "onboarding") {
			return;
		}
		if (!this.IsTooltipsEnabled()) {
			return;
		}
		this.showTooltipStatus(tooltip, el);
		this.showTooltipStep(tooltip, el);
	},
	leaveHandler: function (tooltip, el) {
		this.cancelPendingTooltipDisplayForElement(el);
		this.clearTooltipStatus(tooltip, el);
		if (this.gHelperState.mode === "tooltip") {
			this.hideOverlay();
		}
	},
	focusHandler: function (tooltip, el) {
		this.enterHandler(tooltip, el);
	},
	blurHandler: function (tooltip, el) {
		this.cancelPendingTooltipDisplayForElement(el);
		this.clearTooltipStatus(tooltip, el);
		if (this.gHelperState.mode === "tooltip") {
			this.hideOverlay();
		}
	},
	getTooltipStatusMessage: function (tooltip) {
		if (!tooltip) return "";
		var value = tooltip.statusMessage !== undefined && tooltip.statusMessage !== null ? tooltip.statusMessage : tooltip.status;
		if (value !== undefined && value !== null && this.gCinter && typeof this.gCinter.ResolveStatusMessage === "function") {
			return this.gCinter.ResolveStatusMessage(value);
		}
		if (value !== undefined && value !== null) {
			if (typeof value !== "object") return String(value);
			return String(value.fallback || value.text || value.message || value.key || "");
		}
		return "";
	},
	getTooltipStatusToken: function (tooltip, el) {
		var id = tooltip && tooltip.id ? String(tooltip.id) : "";
		var selector = tooltip && tooltip.targetSelector ? String(tooltip.targetSelector) : "";
		var elementId = el && el.id ? String(el.id) : "";
		return "helper-tooltip-" + (id || selector || elementId || "status");
	},
	showTooltipStatus: function (tooltip, el) {
		var message = this.getTooltipStatusMessage(tooltip);
		if (!message || !this.gCinter || typeof this.gCinter.UpdateStatusBar !== "function") return;
		var statusPayload = tooltip.statusMessage !== undefined && tooltip.statusMessage !== null ? tooltip.statusMessage : tooltip.status;
		if (statusPayload === undefined || statusPayload === null) statusPayload = message;
		this.gCinter.UpdateStatusBar(statusPayload, {
			mode: "hover",
			state: tooltip.statusState || "info",
			origin: tooltip.statusOrigin || "HelperOverlay",
			durationMs: tooltip.statusDurationMs,
			token: this.getTooltipStatusToken(tooltip, el)
		});
	},
	clearTooltipStatus: function (tooltip, el) {
		if (!this.gCinter || typeof this.gCinter.UpdateStatusBar !== "function") return;
		this.gCinter.UpdateStatusBar("", {
			mode: "hover",
			clear: true,
			clearDelayMs: tooltip.statusClearDelayMs !== undefined ? tooltip.statusClearDelayMs : tooltip.clearDelayMs,
			token: this.getTooltipStatusToken(tooltip, el)
		});
	},
	showTooltipStep: function (tooltip, el) {
		var step = {
			id: tooltip.id,
			title: tooltip.title,
			body: tooltip.body,
			placement: tooltip.placement || "top",
			templateStyle: tooltip.templateStyle || "tooltip"
		};

		if (!this.IsDelayedTooltipsEnabled()) {
			this.showStep(step, el);
			return;
		}

		this.scheduleTooltipDisplay(tooltip, el, step);
	},
	scheduleTooltipDisplay: function (tooltip, el, step) {
		this.cancelPendingTooltipDisplay();
		var self = this;
		var timeoutId = window.setTimeout(function () {
			self.gHelperState.pendingTooltipDisplay = null;
			if (!self.IsTooltipsEnabled()) {
				return;
			}
			self.showStep(step, el);
		}, this.gHelperState.tooltipDelayMs || 3000);

		this.gHelperState.pendingTooltipDisplay = {
			tooltipId: tooltip && tooltip.id ? tooltip.id : "",
			element: el,
			timeoutId: timeoutId
		};
	},
	cancelPendingTooltipDisplay: function () {
		var pending = this.gHelperState.pendingTooltipDisplay;
		if (!pending || !pending.timeoutId) {
			this.gHelperState.pendingTooltipDisplay = null;
			return;
		}
		window.clearTimeout(pending.timeoutId);
		this.gHelperState.pendingTooltipDisplay = null;
	},
	cancelPendingTooltipDisplayForElement: function (el) {
		var pending = this.gHelperState.pendingTooltipDisplay;
		if (!pending || pending.element !== el) {
			return;
		}
		this.cancelPendingTooltipDisplay();
	},
	// Create tooltip enter/leave handlers based on workspace configuration.
	bindTooltipHandlers: function (workspaceConfig) {
		if (this.gHelperState.tooltipBindingsWorkspace === this.gHelperState.currentWorkspace && this.gHelperState.boundTooltipHandlers.length > 0) {
			return;
		}
		this.teardownTooltipHandlers();
		if (!workspaceConfig || !workspaceConfig.tooltips || !Array.isArray(workspaceConfig.tooltips)) {
			return;
		}
		var self2 = this
		workspaceConfig.tooltips.forEach(function (tooltip) {
			if (!tooltip || !tooltip.targetSelector) {
				return;
			}
			var elements = [];
			try {
				elements = Array.prototype.slice.call(self2.gHelperState.hostDocument.querySelectorAll(tooltip.targetSelector));
			} catch (err) {
				console.warn("Invalid tooltip selector:", tooltip.targetSelector, err);
				return;
			}
			var self = self2
			elements.forEach(function (el) {
				var self3 = self
				var enter = function () { self3.enterHandler(tooltip, el); };
				var leave = function () { self3.leaveHandler(tooltip, el); };
				var focus = function () { self3.focusHandler(tooltip, el); };
				var blur = function () { self3.blurHandler(tooltip, el); };
				el.addEventListener("mouseenter", enter);
				el.addEventListener("mouseleave", leave);
				el.addEventListener("focus", focus);
				el.addEventListener("blur", blur);
				self.gHelperState.boundTooltipHandlers.push({
					element: el,
					enterHandler: enter,
					leaveHandler: leave,
					focusHandler: focus,
					blurHandler: blur
				});
			});
		});
		this.gHelperState.tooltipBindingsWorkspace = this.gHelperState.currentWorkspace;
	}

};
