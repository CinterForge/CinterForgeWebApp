/*
Forge.js
--------
Forge workspace controller for creating and editing cards.

Forge consumes the CinterApplicationState Forge session prepared by Cinter when the
user enters Forge.  The session decides which card type is active and which
selected/template card should be used.  Forge then:

- loads the matching template-card bundle through Cinter/shared caches
- loads the template host plugin when needed
- lets plugins prepare/build/modify the CinterUI panel
- renders card/artwork previews through Cinter3D and plugin render hooks
- saves a new card artifact using the current panel metadata and rendered card

Forge should stay generic.  AIControl, CraftMaster World, and CraftMaster
Character behavior belongs in their plugins.  Shared cross-workspace state and
template-card resolution belongs in Cinter/CinterApplicationState.
*/

var gDocument


// --- helper: turn "whatever" into a real Blob (JPEG bytes) ---
function normalizeToJpegBlob(input) {
	// already a Blob?
	if (input instanceof Blob) {
		// If it's not jpeg, still keep bytes; server/native can decide.
		return Promise.resolve(input);
	}

	// ArrayBuffer
	if (input instanceof ArrayBuffer) {
		return Promise.resolve(new Blob([input], { type: "image/jpeg" }));
	}

	// Typed array / Buffer-ish
	if (input && input.buffer instanceof ArrayBuffer) {
		// Uint8Array, etc.
		return Promise.resolve(new Blob([input], { type: "image/jpeg" }));
	}

	// dataURL string
	if (typeof input === "string" && input.startsWith("data:")) {
		return fetch(input).then(r => r.blob());
	}

	// If you got an <img> element or ImageBitmap etc, you can add cases here.
	throw new Error("normalizeToJpegBlob: unsupported input type");
}

// Keep ONE stable objectURL per card until card changes.
function getOrCreateArtObjectUrl(cardData) {
	if (!cardData) return null;

	// already cached and still valid
	if (cardData.__artObjectUrl && typeof cardData.__artObjectUrl === "string") {
		return cardData.__artObjectUrl;
	}

	// create from art blob if present
	if (cardData.art_original instanceof Blob) {
		try {
			cardData.__artObjectUrl = URL.createObjectURL(cardData.art_original);
			return cardData.__artObjectUrl;
		} catch (e) {
			console.warn("[Generate] Failed to create objectURL for art_original", e);
		}
	}

	return null;
}

function revokeArtObjectUrl(cardData) {
	try {
		if (cardData && cardData.__artObjectUrl) {
			URL.revokeObjectURL(cardData.__artObjectUrl);
			cardData.__artObjectUrl = null;
		}
	} catch (_) { }
}

// --- helper: POST bytes to your existing /saveExport endpoint ---
function saveExportTemp(bytesOrBlob, suggestedName) {
	const safeName = (suggestedName || "export.jpg");
	const url = this.viewerServiceBase + "/saveExport?name=" + encodeURIComponent(safeName);

	return normalizeToJpegBlob(bytesOrBlob).then((blob) => {
		return new Promise((resolve, reject) => {
			const xhr = new XMLHttpRequest();
			xhr.open("POST", url, true);
			xhr.responseType = "text";
			xhr.setRequestHeader("Content-Type", blob.type || "application/octet-stream");

			xhr.onload = () => {
				if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.responseText);
				else reject(new Error("saveExportTemp failed: " + xhr.status + " " + xhr.responseText));
			};
			xhr.onerror = () => reject(new Error("saveExportTemp network error"));
			xhr.ontimeout = () => reject(new Error("saveExportTemp timeout"));

			xhr.send(blob);
		});
	});
}

// --- helper: native dialog ---
function showDialog(payload) {
	// payload must be plain object (bridge will JSON.stringify it)
	return CinterBridge.request("export", payload, { timeoutMs: 120000, acceptedTimeoutMs: 120000 });
}


ForgeWorkspace = function () {
};





ForgeWorkspace.prototype = {

	constructor: ForgeWorkspace,

	GetApplicationState: function () {
		return (this.gCinter && typeof this.gCinter.GetApplicationState === "function") ? this.gCinter.GetApplicationState() : null;
	},

	/*
	DRAWER LOOKUP CANONICALIZATION (Forge):
	- Canonical runtime names are drawer-based (`left-drawer/right-drawer`).
	- Use drawer-first runtime method names throughout.
	*/
	drawerIdForSide: function (side) {
		return side === 'right' ? 'right-drawer' : 'left-drawer';
	},
	drawerSelectorForSide: function (side) {
		if (side === 'right') return '#right-drawer, .right-drawer, [data-drawer="right"], [data-drawer-id="right-drawer"]';
		return '#left-drawer, .left-drawer, [data-drawer="left"], [data-drawer-id="left-drawer"]';
	},
	getDrawerElement: function (ws, side, explicitDrawerId) {
		var drawer = null;
		if (explicitDrawerId) {
			var drawerSelector = '[data-drawer-id="' + explicitDrawerId + '"]';
			if (ws && ws.querySelector) {
				drawer = ws.querySelector(drawerSelector);
				if (drawer) return drawer;
			}
			drawer = document.querySelector(drawerSelector);
			if (drawer) return drawer;
			drawer = document.getElementById(explicitDrawerId);
			if (drawer) return drawer;
		}
		drawer = document.getElementById(this.drawerIdForSide(side));
		if (drawer) return drawer;
		var selector = this.drawerSelectorForSide(side);
		if (!selector) return null;
		if (ws && ws.querySelector) {
			drawer = ws.querySelector(selector);
			if (drawer) return drawer;
		}
		return document.querySelector(selector);
	},

	toggleDrawer: function (side) {
		var ws = document.getElementById('forge-wrapper');
		if (!ws) return false;

		var normalizedSide = side === 'right' ? 'right' : 'left';
		this.bindDrawerToggles();
		var btn = ws.querySelector('[data-gen-toolbar] [data-toggle="' + normalizedSide + '"]');
		if (!btn || btn.disabled) return false;

		try { btn.click(); } catch (_) { return false; }
		return true;
	},

	//Public
	init: function (cinter, properties, callback) {
		this.properties = properties
		this.gCinter = cinter
		this._forgeWorkspaceActive = false;
		this._forgeInventoryRefreshPending = false;
		if (!this._boundNativeFeatureInventoryHandler) {
			this._boundNativeFeatureInventoryHandler = () => {
				// Inventory events are global. Forge must never build or repaint its
				// panel while another workspace is active. Record the invalidation;
				// the next Forge entry consumes the new CinterSteam snapshot before render.
				this._forgeInventoryRefreshPending = true;
				if (!this._forgeWorkspaceActive) return;
				var hasControls = document.querySelector('select[data-cinterui-source="generative_models"], select[data-source="generative_models"]') !== null;
				if (!hasControls) return;
				this.RefreshInstalledFeatureMenus(false);
			};
			document.addEventListener('cinter:native-feature-inventory-changed', this._boundNativeFeatureInventoryHandler, false);
		}
		this.initializedPromptText = false
		this.importedControlCardBound = false
		this.activeControlCardSource = null
		this._importClearFlagUnsub = null
		this._importClearManagerStateBound = false
		this.instacardViewer = null
		this.instacardCanvasViewer = null
		this.controlCardDirty = true
		this.isShiftPressed = false;
		this.collectionBrowser = null;
		this.sourceCardPicker = null;
		this.selectedSourceCards = [];
		this.gCinter.batchMode = false
		this.serviceHost = window.location && window.location.hostname ? window.location.hostname : "127.0.0.1";

		this.viewerServiceBase = this.gCinter.GetViewerServiceBase()
		this.automationArray = []          // now: Array<Array<string>>
		this.automationIndex = 0
		this.curretSetCardIndex = 0
		this.curretSetCardCount = 0
		this.generateColumnHeaders = {}
		this.exportColumnHeaders = {}
		this.promptTargets = {}
		this.resultDataUrl = null
		this._progressDataUrl = null
		this._templateOperationProgressDataUrl = null
		this._activeProgressDataUrl = null
		this._finalImageBlob = null
		this.canvasMode = "artwork"
		this.panelMode = "card"
		this.uiChecker = null
		this.gTotalSteps = 0
		this.progressAnimationFrame = 0
		this.progressAnimationFrameCount = 8
		this._genTemplatePrimed = {};
		this._templateCache = {};
		this._templateCardBundleCache = {};
		this._templateRuntimeScriptCache = {};
		this._cinteruiSourceCache = {};
		this._panelRenderRequestId = 0;
		this._templateStyleCache = {};
		this.saveActionDisabled = false;
		this._lastPanelCardJpegData = null;
		this._lastCanvasArtworkJpegData = null;
		this._lastRenderedCardTemplateURL = "";
		this._lastRenderedArtworkURL = "";
		this._templateStageHost = null;
		this._templateStageIframe = null;


		this.templateBaseURL = this.viewerServiceBase + "/user?/Templates/"
		this.panelRenderer = new PanelRenderer({
			workspace: "forge",
			values: (this.gCinter && this.gCinter.gCurrentControlCard && this.gCinter.gCurrentControlCard.metadata) ? this.gCinter.gCurrentControlCard.metadata : {},
			resolveSelectOptions: (source, ctrl, values, schema) => {
				var sourceId = String(source || "").trim();
				var sources = this.gCinter && this.gCinter.cinteruiSources ? this.gCinter.cinteruiSources : null;

				// Forge owns these two sources globally. They are exact projections from
				// CinterSteam and may never be read from a template-scoped cache or schema.
				if (sourceId === "generative_models" || sourceId === "style_presets") {
					var owned = sources ? sources[sourceId] : null;
					return Array.isArray(owned) ? owned : [];
				}

				var templateName = String((this.gCinter && this.gCinter.gCurrentTemplateName) || "").trim();
				var scopedSourceId = templateName && sourceId ? (templateName + "::" + sourceId) : "";
				var runtimeSource = scopedSourceId && sources ? sources[scopedSourceId] : null;
				if (Array.isArray(runtimeSource)) return runtimeSource;
				runtimeSource = sources ? sources[sourceId] : null;
				if (Array.isArray(runtimeSource)) return runtimeSource;

				var schemaSource = schema && schema.cinterui && schema.cinterui.sources && schema.cinterui.sources[sourceId];
				return Array.isArray(schemaSource) ? schemaSource : [];
			},
			onChange: (eventInfo) => this.onMetaChanged(eventInfo),
			onAction: (eventInfo) => this.onPanelAction(eventInfo)
		});
		this.dataBinder = (typeof CardDataBinder === "function")
			? new CardDataBinder({ enableDeepKeyFallback: false })
			: null;

		var self = this

		// -------------------------
		// Ctrl+B: Load Automation CSV
		// -------------------------
		document.addEventListener('keydown', function (event) {
			try {
				if (event.key === 'b' && event.ctrlKey === true) {
					if (!window.Papa || typeof Papa.parse !== "function") {
						console.error("[Automation] PapaParse not available (window.Papa missing).");
						self.gCinter.UpdateStatus("Batch Mode FAILED: PapaParse not loaded");
						return;
					}

					var url = self.viewerServiceBase + "/automation?all";

					self.gTotalSteps = 0
					self.automationIndex = 0
					self.curretSetCardIndex = 0
					self.curretSetCardCount = 0
					self.generateColumnHeaders = {}
					self.exportColumnHeaders = {}
					self.promptTargets = {}

					self.gCinter.DownloadItem(url, "automation?all", 'text', (csvText, path_written, url_retrieved) => {
						try {
							const parsed = Papa.parse(csvText, {
								skipEmptyLines: true
							});

							if (parsed.errors && parsed.errors.length) {
								console.warn("[Automation] CSV parse errors (first 5):", parsed.errors.slice(0, 5));
							}

							self.automationArray = Array.isArray(parsed.data) ? parsed.data : [];
							self.automationIndex = 0;

							self.gCinter.batchMode = !self.gCinter.batchMode;
							self.gCinter.UpdateStatus('Batch Mode: ' + self.gCinter.batchMode + " (rows=" + self.automationArray.length + ")");
							const form = document.getElementById('prompt-form');
							self.GenerateImage(form, false);
						} catch (e) {
							console.error("[Automation] parse failed:", e);
							self.gCinter.UpdateStatus("Batch Mode FAILED: CSV parse error");
						}
					});
				}
			} catch (e) {
				console.warn("[Automation] key handler failed", e);
			}
		});

		// Enable AM debug safely if requested (pre-init friendly)
		try {
			if (window.Cinter && Cinter.Animation && typeof Cinter.Animation.debug === 'function') {
				Cinter.Animation.debug(true);
			} else {
				window.__AM_DEBUG = true;
			}
		} catch (_) { }

		// Resolve Animation bridge safely
		const resolveAnimation = () => {
			if (window.Cinter && Cinter.Animation && typeof Cinter.Animation.init === 'function') {
				Cinter.Animation.init();
			}
			if (window.Cinter && Cinter.Animation && typeof Cinter.Animation.register === 'function') {
				return Cinter.Animation;
			}
			const am = window.__AnimationManager;
			if (am && typeof am.register === 'function') {
				return { register: (el) => am.register(el) };
			}
			return null;
		};
		let Anim = resolveAnimation();

		const root = document.querySelector('[data-forge]') || document;

		const registerAll = (node) => {
			if (!node) return;
			if (!Anim) return;
			if (node.matches && (node.matches('[data-animation]') || node.matches('[data-anim-hover]'))) {
				Anim.register(node);
			}
			node.querySelectorAll && node.querySelectorAll('[data-animation], [data-anim-hover]')
				.forEach((el) => Anim.register(el));
		};

		registerAll(root);

		if (this._animObserver) this._animObserver.disconnect();
		this._animObserver = new MutationObserver((mutations) => {
			for (const m of mutations) {
				m.addedNodes && m.addedNodes.forEach((n) => {
					if (n.nodeType === 1) {
						if (!Anim) { Anim = resolveAnimation(); }
						registerAll(n);
					}
				});
			}
		});
		this._animObserver.observe(root, { childList: true, subtree: true });

		if (!Anim) {
			setTimeout(() => {
				Anim = resolveAnimation();
				registerAll(root);
			}, 0);
		}

		setTimeout(() => {
			try {
				callback()
			} catch (err) {
				console.warn('[Forge] initialization callback failed', err);
			}
		}, 0);
	},
	primeTemplateOnce: function (template_url) {
		try {
			if (!template_url) return false;
			if (!this._genTemplatePrimed) this._genTemplatePrimed = {};

			// Only do this once per template URL
			if (this._genTemplatePrimed[template_url]) return false;

			this._genTemplatePrimed[template_url] = true;

			// Purge cached template so Cinter3D re-downloads (and re-loads layer images)
			if (this.gCinter && this.gCinter.templateCache && this.gCinter.templateCache[template_url]) {
				delete this.gCinter.templateCache[template_url];
			}
			return true;
		} catch (_) {
			return false;
		}
	},

	ensureArtDataUrl: function (cardData, done) {
		try {
			if (!cardData || !cardData.art_original) return done && done();

			// already done
			if (cardData.artDataUrl && cardData.artDataUrl.startsWith("data:")) {
				cardData.dataUrl = URL.createObjectURL(cardData.art_original);
				return done && done();
			}

			const reader = new FileReader();
			reader.onloadend = () => {
				cardData.artDataUrl = reader.result; // data:image/jpeg;base64,...
				cardData.dataUrl = URL.createObjectURL(cardData.art_original);;
				if (done) done();
			};
			reader.readAsDataURL(cardData.art_original);
		} catch (_) {
			if (done) done();
		}
	},

	ensureSubmitButton: function () {
		if (this.submitButton && document.contains(this.submitButton)) {
			return this.submitButton;
		}
		var form = document.getElementById('prompt-form');
		if (!form) return null;
		this.submitButton = form.querySelector('.prompt-submit');
		if (this.submitButton && !this.submitButton.dataset.labelDefault) {
			this.submitButton.dataset.labelDefault = (this.submitButton.textContent || 'Generate').trim();
		}
		return this.submitButton;
	},
	teardownWorkspace: function () {
		this._forgeWorkspaceActive = false;
		this._forgeEnterToken = (this._forgeEnterToken || 0) + 1;
		try {
			if (this.collectionBrowser && typeof this.collectionBrowser.destroy === "function") {
				this.collectionBrowser.destroy();
			}
		} catch (_) { }
		this.collectionBrowser = null;
		try {
			if (this.sourceCardPicker && typeof this.sourceCardPicker.destroy === "function") {
				this.sourceCardPicker.destroy();
			}
		} catch (_) { }
		this.sourceCardPicker = null;
		if (this._importClearFlagUnsub) {
			try { this._importClearFlagUnsub(); } catch (_) { }
			this._importClearFlagUnsub = null;
		}
		if (this.uiChecker != null) {
			clearInterval(this.uiChecker)
			this.uiChecker = null
		}
		if (this.instacardViewer && typeof this.instacardViewer.destroy === "function") this.instacardViewer.destroy();
		else if (this.instacardViewer && typeof this.instacardViewer.UnloadScene === "function") this.instacardViewer.UnloadScene();
		if (this.instacardCanvasViewer && typeof this.instacardCanvasViewer.destroy === "function") this.instacardCanvasViewer.destroy();
		else if (this.instacardCanvasViewer && typeof this.instacardCanvasViewer.UnloadScene === "function") this.instacardCanvasViewer.UnloadScene();
		this.instacardViewer = null;
		this.instacardCanvasViewer = null;
	},

	setSubmitState: function (state) {
		var btn = this.ensureSubmitButton();
		if (!btn) return;
		var defaultLabel = btn.dataset.labelDefault || btn.textContent || "Generate";
		var busyLabel = btn.dataset.labelBusy || "Generating…";
		if (state === "busy") {
			btn.classList.add("is-busy");
			btn.setAttribute("aria-busy", "true");
			btn.textContent = busyLabel;
			this.isGenerating = true;
		} else {
			btn.classList.remove("is-busy");
			btn.removeAttribute("aria-busy");
			btn.textContent = defaultLabel;
			this.isGenerating = false;
		}
		this.syncSaveActionState();
	},

	// -------------------------
	// Save action menu controls
	// -------------------------
	// Notes:
	// - Keeps Save trigger styling/state in sync with runtime enabled/disabled.
	// - Blocks interactions when disabled (mouse + keyboard + popover toggle).
	// - Uses AnimationManager bridge for button-only feedback on valid click.
	getSaveMenuElements: function () {
		if (!this.saveMenuEl || !document.contains(this.saveMenuEl)) {
			this.saveMenuEl = document.querySelector('[data-popover-id="forge-save-menu"]');
		}
		if (!this.saveMenuTriggerEl || !document.contains(this.saveMenuTriggerEl)) {
			this.saveMenuTriggerEl = this.saveMenuEl ? this.saveMenuEl.querySelector('[data-role="trigger"]') : null;
		}
		return {
			menu: this.saveMenuEl,
			trigger: this.saveMenuTriggerEl
		};
	},

	getSaveMenuPanel: function () {
		var refs = this.getSaveMenuElements();
		var menu = refs && refs.menu ? refs.menu : null;
		return menu && menu.querySelector ? menu.querySelector("[data-role='panel']") : null;
	},
	GetCurrentTemplatePlugin: function () {
		var templateName = String(this.gCinter && this.gCinter.gCurrentTemplateName || "").trim();
		if (!templateName || !this.gCinter || typeof this.gCinter.GetCinterForgePlugin !== "function") {
			return null;
		}
		return this.gCinter.GetCinterForgePlugin(templateName);
	},

	GetCurrentTemplateHostConfig: function () {
		var templateName = String(this.gCinter && this.gCinter.gCurrentTemplateName || "").trim();
		var plugin = this.GetCurrentTemplatePlugin();
		if (!plugin) return null;

		/*
			Use the same plugin-host contract as the panel/runtime path below.
			Template plugins receive their template name in GetHostConfig(templateName);
			calling GetHostConfig() without it caused CRAFTMASTER-World to return no
			primary operation. Forge then fell through to ordinary card generation,
			so the card rendered immediately and no map operation or progress polling
			started. Keep hostConfig as the established data-only fallback.
		*/
		if (typeof plugin.GetHostConfig === "function") {
			try {
				return plugin.GetHostConfig(templateName) || plugin.hostConfig || null;
			} catch (e) {
				console.warn("[Forge] GetHostConfig failed", e);
			}
		}
		return plugin.hostConfig || null;
	},

	GetPrimaryTemplateOperation: function () {
		var cfg = this.GetCurrentTemplateHostConfig();
		return cfg && cfg.operations && cfg.operations.primary ? cfg.operations.primary : null;
	},

	AbsoluteTemplateOperationURL: function (url) {
		if (!url) return "";
		if (/^https?:\/\//i.test(url)) return url;
		return this.viewerServiceBase + String(url);
	},

	GetFormValueForOperation: function (form, name) {
		try {
			if (!form || !name) return "";
			var fieldName = String(name);
			var escapedName = fieldName.replace(/'/g, "\\'");
			var el = null;
			if (form.querySelector) {
				el = form.querySelector("[name='" + escapedName + "']");
			}
			if (!el && document && document.getElementById) el = document.getElementById(fieldName);
			if (!el && document && document.querySelector) el = document.querySelector("[name='" + escapedName + "']");
			return el && el.value != null ? String(el.value || "").trim() : "";
		} catch (_) {
			return "";
		}
	},

	IsWorkflowGenerateRequest: function (form) {
		var fields = [
			"workflow", "workflow_runtime", "workflow_path", "workflow_model_id",
			"model_lora_model_id", "style_lora_id", "style_lora_preset",
			"model_lora_path", "style_lora_path", "lora_path"
		];
		var joined = "";
		for (var i = 0; i < fields.length; i++) {
			joined += " " + this.GetFormValueForOperation(form, fields[i]);
		}
		joined = joined.toLowerCase();
		return joined.indexOf("cubemap-panorama") >= 0 ||
			joined.indexOf("workflow.json") >= 0 ||
			this.GetFormValueForOperation(form, "workflow_runtime").toLowerCase() === "workflow";
	},

	ClearStaleGeneratedWorkflowStateForNonWorkflowGenerate: function (form) {
		if (this.IsWorkflowGenerateRequest(form)) return false;

		this._templateOperationProgressDataUrl = null;
		this._activeTemplateOperation = null;
		this._activeProgressDataUrl = null;

		var plugin = this.GetCurrentTemplatePlugin ? this.GetCurrentTemplatePlugin() : null;
		if (plugin && typeof plugin.ClearGeneratedAssetState === "function") {
			try { plugin.ClearGeneratedAssetState(); } catch (_) { }
		}

		try {
			var card = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
			var metadata = card && card.metadata ? card.metadata : null;
			if (metadata) {
				var workflowKeys = [
					"workflow", "workflow_name", "workflowName", "workflow_runtime",
					"workflow_path", "workflow_model_id", "workflow_model_name",
					"workflow_family", "shadowbox_manifest", "shadowbox_assets",
					"panorama_asset_list", "panorama_background", "panorama_depth"
				];
				for (var i = 0; i < workflowKeys.length; i++) delete metadata[workflowKeys[i]];
				try { card.json_string = JSON.stringify(metadata); } catch (_) { }
			}
		} catch (_) { }

		console.log("[Forge] cleared stale workflow-generated asset state for non-workflow image generation");
		return true;
	},

	StartPrimaryTemplateOperation: function (form) {
		var op = this.GetPrimaryTemplateOperation();
		console.log("[Forge] primary template operation resolved", {
			template: String(this.gCinter && this.gCinter.gCurrentTemplateName || ""),
			operation: op && op.id ? op.id : "",
			hasOperation: !!op
		});

		if (op && op.id === "ai-generate-image") {
			this.ClearStaleGeneratedWorkflowStateForNonWorkflowGenerate(form);
		}

		if (!op) {
			return this.GenerateImage(form, false);
		}

		if (op.id === "ai-generate-image") {
			return this.GenerateImage(form, false);
		}

		return this.StartTemplateOperation(op, form);
	},


	RunCinterCommand: function (command, opts) {
		var self = this;
		var resolvedCommand = String(command || "").trim();
		var options = opts || {};

		if (!resolvedCommand) {
			return Promise.reject(new Error("Missing cinter command"));
		}

		// Any mode with a live native bridge should keep using the native/C++ path.
		// OpenSource/raw-browser mode has no native bridge, so it falls through to HTTP.
		var useNativeBridge =
			window.CinterBridge &&
			typeof CinterBridge.request === "function";

		if (useNativeBridge) {
			return CinterBridge.request(
				"cinter.command",
				{ command: resolvedCommand },
				{
					timeoutMs: options.timeoutMs || 15000,
					acceptedTimeoutMs: options.acceptedTimeoutMs || options.timeoutMs || 120000,
					resolveOnAccepted: options.resolveOnAccepted === true
				}
			);
		}

		var base = this.viewerServiceBase || (this.gCinter && typeof this.gCinter.GetViewerServiceBase === "function" ? this.gCinter.GetViewerServiceBase() : "");
		if (!base) {
			return Promise.reject(new Error("Missing viewer service base for HTTP command fallback"));
		}

		return fetch(String(base).replace(/\/$/, "") + "/cinter.command", {
			method: "POST",
			cache: "no-store",
			headers: {
				"Content-Type": "application/json"
			},
			body: JSON.stringify({ command: resolvedCommand })
		}).then(function (r) {
			return r.text().then(function (text) {
				var payload = text;
				try { payload = JSON.parse(text); } catch (_) { }

				if (!r.ok) {
					var httpMsg = payload && payload.error ? payload.error : ("cinter.command failed: " + r.status);
					throw new Error(httpMsg);
				}

				if (payload && payload.ok === false) {
					throw new Error(payload.error || "cinter.command failed");
				}

				return payload;
			});
		});
	},

	StartTemplateOperation: function (op, form) {
		var self = this;

		if (!op || typeof op.startCommand !== "function") {
			this.gCinter.UpdateStatusBar("No template operation is available.", {
				origin: "forge.template.operation",
				state: "error"
			});
			return false;
		}

		if (!window.CinterBridge || typeof CinterBridge.request !== "function") {
			this.gCinter.UpdateStatusBar("Template operation failed: CinterBridge is not available.", {
				origin: "forge.template.operation",
				state: "error"
			});
			return false;
		}

		var command = op.startCommand(this, form);

		this.StopTemplateOperationProgress();
		this.clearProgressPreview();
		this._activeTemplateOperation = op;
		this._templateOperationToken = (this._templateOperationToken || 0) + 1;
		op.__progressToken = this._templateOperationToken;
		op.__operationStartedAt = Date.now();
		op.__observedRunning = false;

		this.waitingForProgress = true;
		this.isGenerating = true;
		this.setSubmitState("busy");

		this.gCinter.UpdateStatusBar((op.label || "Template operation") + " started…", {
			origin: "forge.template.operation",
			state: "loading"
		});

		function launchResolved(resolvedCommand) {
			if (!resolvedCommand) {
				self.waitingForProgress = false;
				self.isGenerating = false;
				self.setSubmitState("idle");
				self.gCinter.UpdateStatusBar("Template operation failed: no command.", {
					origin: "forge.template.operation",
					state: "error"
				});
				return false;
			}

			self.RunCinterCommand(
				resolvedCommand,
				{ timeoutMs: 15000, acceptedTimeoutMs: 120000, resolveOnAccepted: true }
			).then(function () {
				self.StartTemplateOperationProgress(op);
			}).catch(function (err) {
				console.warn("[Forge] template operation start failed", err);
				self.waitingForProgress = false;
				self.isGenerating = false;
				self.setSubmitState("idle");
				self.gCinter.UpdateStatusBar((op.label || "Template operation") + " failed to start.", {
					origin: "forge.template.operation",
					state: "error"
				});
			});
		}

		if (command && typeof command.then === "function") {
			command.then(launchResolved).catch(function (err) {
				console.warn("[Forge] template operation command promise failed", err);
				launchResolved("");
			});
		} else {
			launchResolved(command);
		}

		return false;
	},

	StopTemplateOperationProgress: function () {
		if (this.templateOperationPollTimer) {
			clearTimeout(this.templateOperationPollTimer);
			this.templateOperationPollTimer = null;
		}
	},

	IsTemplateOperationImageBlob: function (blob) {
		return !!(blob && blob.size && /^image\//i.test(String(blob.type || "")));
	},

	StartTemplateOperationProgress: function (op) {
		this.StopTemplateOperationProgress();

		if (!op || !op.progress) {
			this.waitingForProgress = false;
			this.isGenerating = false;
			this.setSubmitState("idle");
			return;
		}

		if (op.progress.mode === "single-image") {
			return this.PollSingleImageTemplateOperation(op);
		}

		if (op.progress.mode === "step-images") {
			return this.PollStepImageTemplateOperation(op);
		}

		this.waitingForProgress = false;
		this.isGenerating = false;
		this.setSubmitState("idle");
	},

	PollStepImageTemplateOperation: function (op) {
		var self = this;
		var progress = op && op.progress ? op.progress : {};
		var token = op.__progressToken || this._templateOperationToken || 0;
		var counter = Number(progress.counterStart || 0);
		var increment = Number(progress.counterIncrement || 1);
		var total = Number(progress.totalSteps ? progress.totalSteps(this) : (this.gTotalSteps || 0));
		var pollDelay = progress.pollDelayMs || 1000;
		var renderDelay = progress.renderDelayMs || 1000;

		function active() { return token === (self._templateOperationToken || 0) && self.isGenerating === true; }
		function stepName(n) { return progress.stepName ? progress.stepName(n) : ("step_" + String(n).padStart(4, "0") + ".jpg"); }
		function stepURL(name) { return progress.stepURL ? progress.stepURL(self, name) : ""; }

		function finishWithFinal() {
			if (!active()) return;
			var finalName = progress.finalStepName || "current_image";
			var finalURL = stepURL(finalName);
			if (!finalURL) {
				self.setSubmitState("idle");
				return;
			}
			fetch(finalURL + (finalURL.indexOf("?") >= 0 ? "&" : "?") + "_=" + Date.now(), { cache: "no-store" })
				.then(function (r) { return r && r.ok ? r.blob() : null; })
				.then(function (blob) {
					if (!active()) return;
					if (!self.IsTemplateOperationImageBlob(blob)) { self.templateOperationPollTimer = setTimeout(finishWithFinal, pollDelay); return; }
					self.StopTemplateOperationProgress();
					self.CompleteTemplateImageOperation(blob, op);
					if (typeof progress.onFinalImage === "function") {
						try { progress.onFinalImage(self, blob, op); return; } catch (e) { console.warn("[Forge] progress onFinalImage failed", e); }
					}
					if (op.id === "ai-generate-image" && typeof self.CompleteImage === "function") {
						self.CompleteImage();
					}
				})
				.catch(function () { if (active()) self.templateOperationPollTimer = setTimeout(finishWithFinal, pollDelay); });
		}

		function pollStep() {
			if (!active()) return;
			if (total > 0 && counter >= total - increment) { finishWithFinal(); return; }
			var name = stepName(counter);
			var url = stepURL(name);
			if (!url) { finishWithFinal(); return; }
			fetch(url, { cache: "no-store" })
				.then(function (r) { return r && r.ok ? r.blob() : null; })
				.then(function (blob) {
					if (!active()) return;
					if (self.IsTemplateOperationImageBlob(blob)) {
						self.gCinter.UpdateStatusBar((progress.statusLabel || op.label || "Progress") + " " + counter + (total ? (" / " + total) : ""), { origin: "forge.template.operation", state: "loading" });
						self.RenderTemplateOperationImage(URL.createObjectURL(blob), { source: "template-operation" });
						counter += increment;
						self.templateOperationPollTimer = setTimeout(pollStep, renderDelay);
					} else {
						self.templateOperationPollTimer = setTimeout(pollStep, pollDelay);
					}
				})
				.catch(function () { if (active()) self.templateOperationPollTimer = setTimeout(pollStep, pollDelay); });
		}

		this.__cancelProgressPolling = function () { self._templateOperationToken = (self._templateOperationToken || 0) + 1; };
		this.templateOperationPollTimer = setTimeout(pollStep, 300);
		return false;
	},

	PollSingleImageTemplateOperation: function (op) {
		var self = this;
		var progress = op && op.progress ? op.progress : {};
		var delay = progress.pollDelayMs || 500;

		function normalizeText(value) {
			return String(value || "").toLowerCase();
		}

		function payloadState(payload) {
			if (!payload || typeof payload !== "object") return "";
			return normalizeText(payload.state || payload.status || payload.phase || payload.result);
		}

		function payloadLooksRunning(payload, text) {
			if (payload) {
				if (payload.running === true || payload.is_running === true) return true;
				var state = payloadState(payload);
				if (state === "starting" || state === "rendering" || state === "finalizing" || state === "running") return true;
			}
			var runningText = normalizeText(text);
			return runningText.indexOf("loading regions") >= 0 ||
				runningText.indexOf("allocating map") >= 0 ||
				runningText.indexOf("rendering") >= 0 ||
				runningText.indexOf("writing final map") >= 0 ||
				runningText.indexOf("progressive render started") >= 0;
		}

		function payloadLooksDone(payload, text) {
			if (payload) {
				var state = payloadState(payload);
				if (state === "complete" || state === "completed" || state === "done" || state === "finished" ||
					state === "failed" || state === "error" || state === "cancelled" || state === "canceled") return true;

				/*
				A false running flag means only that no worker is executing at this
				instant.  It is not a completion signal.  During startup it can be
				false before the worker exists, and after failure it needs the explicit
				terminal state above.  Saving on running:false caused CraftMaster cards
				to be written before their map render began.
				*/
				if (payload.complete === true) return true;
				if (payload.done === true && state !== "starting" && state !== "rendering" && state !== "finalizing") return true;
			}

			var clean = normalizeText(text);
			return clean.indexOf("progressive render finished") >= 0 ||
				clean.indexOf("render finished") >= 0 ||
				clean.indexOf("generation complete") >= 0 ||
				clean.indexOf("failed") >= 0 ||
				clean.indexOf("cancelled") >= 0 ||
				clean.indexOf("canceled") >= 0;
		}


		function shouldRefreshProgressImage(payload, imageURL) {
			if (!imageURL) return false;
			var now = Date.now();
			var revision = "";
			if (payload && typeof payload === "object") {
				revision = String(payload.image_revision || payload.overview_revision || payload.preview_revision || payload.chunks_completed || "");
			}
			var stableURL = String(imageURL).replace(/([?&])_=[^&]*/g, "$1").replace(/[?&]$/, "");
			var key = stableURL + "|" + revision;
			var minimumInterval = Number(progress.imageRefreshDelayMs || 2000);
			if (op.__lastProgressImageKey === key && (now - Number(op.__lastProgressImageAt || 0)) < minimumInterval) return false;
			if ((now - Number(op.__lastProgressImageAt || 0)) < minimumInterval) return false;
			op.__lastProgressImageKey = key;
			op.__lastProgressImageAt = now;
			return true;
		}

		function finishProgress(payload, text, imageURL) {
			self.StopTemplateOperationProgress();
			self.waitingForProgress = false;
			self.isGenerating = false;
			self.setSubmitState("idle");

			var lower = normalizeText(text || (payload && (payload.phase || payload.status || payload.state || payload.result)) || "");
			var failed = lower.indexOf("failed") >= 0 || lower.indexOf("error") >= 0 || lower.indexOf("cancel") >= 0;
			self.gCinter.UpdateStatusBar((progress.statusLabel || op.label || "Template operation") + (failed ? " failed." : " finished."), {
				origin: "forge.template.operation",
				state: failed ? "error" : "success"
			});

			/* Completion hooks redraw the card and can overwrite the status bar. */
			setTimeout(function () {
				self.gCinter.UpdateStatusBar((progress.statusLabel || op.label || "Template operation") + (failed ? " failed." : " finished."), {
					origin: "forge.template.operation",
					state: failed ? "error" : "success"
				});
			}, 150);

			if (!failed && typeof progress.onComplete === "function") {
				try {
					progress.onComplete(self, payload, text, imageURL, op);
					return;
				} catch (e) {
					console.warn("[Forge] template operation onComplete failed", e);
				}
			}

			/*
			Forge stays generic here.  If a plugin needs to refresh disk-backed
			state after an operation completes, it exposes onOperationComplete in
			GetHostConfig(); Forge does not name or special-case that plugin.
			*/
			if (!failed) {
				try {
					var cfg = self.GetCurrentTemplateHostConfig ? self.GetCurrentTemplateHostConfig() : null;
					if (cfg && typeof cfg.onOperationComplete === "function") {
						var handled = cfg.onOperationComplete(self, payload, text, imageURL, op);
						if (handled === true) return;
					}
				} catch (e) {
					console.warn("[Forge] plugin operation-complete hook failed", e);
				}
			}

			self.UpdateGenViewers();
		}

		this.FetchTemplateOperationStatus(op, function (payload) {
			var statusLabel = progress.statusLabel || op.label || "Template operation";
			var imageURL = progress.imageURLFromPayload ? progress.imageURLFromPayload(self, payload) : "";
			if (!imageURL && typeof progress.imageURL === "function") {
				try { imageURL = progress.imageURL(self, payload) || ""; } catch (_) { imageURL = ""; }
			}
			var statusTextURL = progress.statusTextURLFromPayload ? progress.statusTextURLFromPayload(self, payload) : "";
			var statusText = "";
			if (typeof progress.statusTextFromPayload === "function") {
				try { statusText = progress.statusTextFromPayload(self, payload) || ""; } catch (_) { statusText = ""; }
			} else if (typeof payload === "string") {
				statusText = payload;
			}

			function continueAfterText(text) {
				if (!text && statusText) text = statusText;
				var clean = String(text || "").trim();
				var state = payloadState(payload);

				if (payloadLooksRunning(payload, clean)) {
					op.__observedRunning = true;
				}

				/* Prefer the structured native text and append its real percentage. */
				if (payload && typeof payload === "object") {
					var nativeText = String(payload.text || "").trim();
					if (nativeText) clean = nativeText;
					var percent = Number(payload.percent_complete);
					if (Number.isFinite(percent) && percent > 0 && percent < 100 &&
						(state === "rendering" || state === "finalizing")) {
						clean += " (" + Math.max(0, Math.min(100, percent)).toFixed(1) + "%)";
					}
				}

				self.gCinter.UpdateStatusBar(clean ? (statusLabel + ": " + clean) : (statusLabel + "…"), {
					origin: "forge.template.operation",
					state: "loading"
				});

				if (shouldRefreshProgressImage(payload, imageURL)) {
					self.RenderTemplateOperationImage(imageURL);
				}

				if (payloadLooksDone(payload, clean)) {
					var requireStartTransition = progress.requireStartTransition === true;
					var startupGraceMs = Number(progress.startupGraceMs || 2500);
					var elapsedMs = Date.now() - Number(op.__operationStartedAt || Date.now());
					if (!requireStartTransition || op.__observedRunning === true || elapsedMs >= startupGraceMs) {
						finishProgress(payload, clean, imageURL);
						return;
					}
					console.log("[Forge] ignoring stale pre-start completion state", {
						operation: op.id || "",
						elapsedMs: elapsedMs,
						startupGraceMs: startupGraceMs
					});
				}

				self.templateOperationPollTimer = setTimeout(function () {
					self.PollSingleImageTemplateOperation(op);
				}, delay);
			}

			/*
			Authoritative operation state must win over optional status-text files.
			CraftMaster writes Map State.txt while rendering, so an HTTP read can race
			the replacement and fail with a content-length mismatch.  When the native
			status payload already says the operation is complete, finish immediately
			instead of making completion depend on that advisory file.
			*/
			var hasStructuredNativeStatus = !!(payload && typeof payload === "object" &&
				(payload.state || payload.status || payload.phase || payload.text ||
					payload.chunks_completed !== undefined || payload.percent_complete !== undefined));
			if (hasStructuredNativeStatus || payloadLooksDone(payload, statusText)) {
				/* Native status is authoritative; do not race the advisory text file. */
				continueAfterText(statusText);
			} else if (statusTextURL) {
				self.FetchTemplateOperationText(statusTextURL, continueAfterText);
			} else {
				continueAfterText("");
			}
		});
	},

	FetchTemplateOperationStatus: function (op, callback) {
		var progress = op && op.progress ? op.progress : {};
		var command = progress.statusCommand ? progress.statusCommand(this) : "";

		if (!command) {
			if (callback) callback(null);
			return;
		}

		this.RunCinterCommand(
			command,
			{ timeoutMs: 8000, acceptedTimeoutMs: 8000, resolveOnAccepted: false }
		).then(function (response) {
			var payload = response && response.result ? response.result : response;
			if (typeof payload === "string") {
				try { payload = JSON.parse(payload); } catch (_) { }
			}
			if (callback) callback(payload || null);
		}).catch(function () {
			if (callback) callback(null);
		});
	},

	FetchTemplateOperationText: function (url, callback) {
		fetch(url + (url.indexOf("?") >= 0 ? "&" : "?") + "_=" + Date.now(), { cache: "no-store" })
			.then(function (r) {
				if (!r.ok) return "";
				return r.text();
			})
			.then(function (text) {
				if (callback) callback(text || "");
			})
			.catch(function () {
				if (callback) callback("");
			});
	},

	CompleteTemplateImageOperation: function (blob, op) {
		var self = this;
		if (!this.IsTemplateOperationImageBlob(blob)) return false;
		this._finalImageBlob = blob;
		var currentCard = this.ensureDraftControlCard ? this.ensureDraftControlCard() : null;
		if (currentCard) {
			try { revokeArtObjectUrl(currentCard); } catch (_) { }
			currentCard.art_original = blob;
			currentCard.__saveArtworkOriginalBlob = blob;
		}
		this.BlobToDataUrl(blob).then(function (dataUrl) {
			if (currentCard) currentCard.artDataUrl = dataUrl;
			self.setProgressPreviewDataUrl(dataUrl, { final: true, source: "template-operation" });
			self.waitingForProgress = false;
			self.isGenerating = false;
			self.setSubmitState("idle");
			self.UpdateGenViewers();
		}).catch(function (err) {
			console.warn("[Forge] CompleteTemplateImageOperation data URL failed", err);
			self.waitingForProgress = false;
			self.isGenerating = false;
			self.setSubmitState("idle");
		});
		return true;
	},

	RenderTemplateOperationImage: function (url, options) {
		var self = this;
		var rawURL = String(url || "").trim();
		if (!rawURL) return;

		var opts = options || {};
		if (rawURL.indexOf("data:") === 0) {
			self.setProgressPreviewDataUrl(rawURL, opts);
			self.waitingForProgress = true;
			self.isGenerating = true;
			self.UpdateGenViewers();
			return;
		}

		var isBlobURL = rawURL.indexOf("blob:") === 0;
		var imageURL = isBlobURL ? rawURL : rawURL + (rawURL.indexOf("?") >= 0 ? "&" : "?") + "_=" + Date.now();

		fetch(imageURL, { cache: "no-store" })
			.then(function (r) {
				if (!r.ok) return null;
				return r.blob();
			})
			.then(function (blob) {
				if (!self.IsTemplateOperationImageBlob(blob)) return;

				var reader = new FileReader();
				reader.onloadend = function () {
					self.setProgressPreviewDataUrl(reader.result, opts);
					self.waitingForProgress = true;
					self.isGenerating = true;
					self.UpdateGenViewers();
					if (isBlobURL) { try { URL.revokeObjectURL(rawURL); } catch (_) { } }
				};
				reader.readAsDataURL(blob);
			})
			.catch(function (err) {
				console.warn("[Forge] template operation image fetch failed", imageURL, err);
			});
	},
	clearProgressPreview: function () {
		this._activeProgressDataUrl = null;
		this._progressDataUrl = null;
		this._templateOperationProgressDataUrl = null;
	},

	setProgressPreviewDataUrl: function (dataUrl, options) {
		var url = (typeof dataUrl === "string") ? dataUrl : "";
		if (!url || !url.startsWith("data:")) return "";

		var opts = options || {};
		this._activeProgressDataUrl = url;

		if (opts.source === "template-operation") {
			this._templateOperationProgressDataUrl = url;
		} else {
			this._progressDataUrl = url;
		}

		return url;
	},

	getProgressPreviewDataUrl: function () {
		return this._activeProgressDataUrl || this._progressDataUrl || this._templateOperationProgressDataUrl || "";
	},

	getActiveArtworkRenderUrl: function (fallbackUrl, includeProgress) {
		if (includeProgress === true) {
			var progressUrl = this.getProgressPreviewDataUrl();
			if (progressUrl) return progressUrl;
		}

		return this.getCurrentArtworkRenderUrl(fallbackUrl);
	},

	getAnimationBridge: function () {
		if (window.Cinter && window.Cinter.Animation && typeof window.Cinter.Animation.play === "function") {
			return window.Cinter.Animation;
		}
		if (window.__AnimationManager && typeof window.__AnimationManager.play === "function") {
			return window.__AnimationManager;
		}
		return null;
	},

	playSaveButtonFeedback: function (trigger) {
		if (!trigger) return;
		var am = this.getAnimationBridge();
		if (!am) return;
		try { am.play(trigger, "bounceIn", { durationMs: 260, delayMs: 0, iter: 1 }); } catch (_) { }
	},

	isSaveActionDisabled: function () {
		if (this.saveActionDisabled === true) return true;
		var refs = this.getSaveMenuElements();
		if (!refs.trigger) return false;
		return refs.trigger.getAttribute("aria-disabled") === "true";
	},

	setSaveActionEnabled: function (enabled) {
		var refs = this.getSaveMenuElements();
		if (!refs.menu || !refs.trigger) return;

		var isEnabled = (enabled !== false);
		refs.menu.setAttribute("data-disabled", isEnabled ? "false" : "true");
		refs.trigger.setAttribute("aria-disabled", isEnabled ? "false" : "true");

		if (isEnabled) {
			refs.trigger.removeAttribute("data-disabled");
			refs.trigger.removeAttribute("tabindex");
			return;
		}

		// Disabled state: keep DOM state explicit and force-close the popover.
		refs.trigger.setAttribute("data-disabled", "true");
		refs.trigger.setAttribute("tabindex", "-1");
		refs.trigger.setAttribute("aria-expanded", "false");
		var panel = this.getSaveMenuPanel();
		if (panel && typeof panel.hidePopover === "function") {
			try { panel.hidePopover(); } catch (_) { }
		} else if (panel) {
			panel.removeAttribute("data-open");
		}
	},

	syncSaveActionState: function () {
		this.setSaveActionEnabled(!this.saveActionDisabled);
	},

	setSaveActionDisabled: function (disabled) {
		this.saveActionDisabled = !!disabled;
		this.syncSaveActionState();
	},

	bindSaveMenuInteractions: function () {
		var refs = this.getSaveMenuElements();
		if (!refs.menu || !refs.trigger) return;

		var self = this;
		// Forge sidebars/popovers can be rebuilt when switching card modes.
		// Bind the current elements by element marker; never use a one-shot
		// workspace-level guard that leaves a new visible Save button inert.
		if (!refs.trigger.__forgeSaveTriggerBound) {
			refs.trigger.__forgeSaveTriggerBound = true;
			refs.trigger.addEventListener("click", function (event) {
				if (self.isSaveActionDisabled()) {
					event.preventDefault();
					event.stopPropagation();
					return false;
				}
				self.playSaveButtonFeedback(refs.trigger);
			});

			refs.trigger.addEventListener("keydown", function (event) {
				if (!self.isSaveActionDisabled()) return;
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					event.stopPropagation();
				}
			});
		}

		var panel = this.getSaveMenuPanel();
		if (panel && !panel.__forgeSavePanelBound) {
			panel.__forgeSavePanelBound = true;
			panel.addEventListener("toggle", function () {
				if (!refs.trigger) return;
				if (self.isSaveActionDisabled()) {
					if (typeof panel.hidePopover === "function") {
						try { panel.hidePopover(); } catch (_) { }
					} else {
						panel.removeAttribute("data-open");
					}
					refs.trigger.setAttribute("aria-expanded", "false");
				}
			});
		}

		var deriveSaveAction = function (el) {
			if (!el) return "";
			var ds = el.dataset || {};
			var rawAction = String(ds.action || ds.command || ds.value || el.getAttribute("data-action") || el.getAttribute("data-command") || el.getAttribute("data-value") || el.getAttribute("value") || "").trim();
			var normalizedAction = rawAction.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[_\s]+/g, "-").toLowerCase();
			if (normalizedAction === "save-to-collection" || normalizedAction === "save-collection" || normalizedAction === "savetocollection") return "save-to-collection";
			if (normalizedAction === "save-artwork-as" || normalizedAction === "save-artwork" || normalizedAction === "saveartworkas") return "save-artwork-as";
			var label = String(
				(ds.label || el.getAttribute("aria-label") || el.getAttribute("title") || el.name || el.id || el.textContent || "")
			).toLowerCase().replace(/\s+/g, " ").trim();
			var compactLabel = label.replace(/[^a-z0-9]+/g, "");
			if ((label.indexOf("save") >= 0 && label.indexOf("collection") >= 0) || compactLabel.indexOf("savetocollection") >= 0) return "save-to-collection";
			if ((label.indexOf("save") >= 0 && label.indexOf("artwork") >= 0) || compactLabel.indexOf("saveartwork") >= 0) return "save-artwork-as";
			return "";
		};

		var handleSaveMenuOptionClick = function (event) {
			var target = event && event.target ? event.target : null;
			var menuItem = target && target.closest ? target.closest('[data-action], [data-command], [data-role="option"], button, [role="menuitem"]') : null;
			if (!menuItem) return;

			// This handler is installed as a document-level capture delegate so Forge
			// keeps working after Hugo/partial rebuilds. Keep it scoped to the actual
			// Forge save menu; Identifire and other workspaces can have visually similar
			// Save rows with the same labels, but those rows must not be stolen by Forge.
			var inForgeSaveMenu = !!(menuItem.closest && menuItem.closest('[data-popover-id="forge-save-menu"]'));
			if (!inForgeSaveMenu) return;

			var action = deriveSaveAction(menuItem);
			if (action !== "save-to-collection" && action !== "save-artwork-as") return;

			if (self.saveActionDisabled === true || self.isSaveActionDisabled()) {
				event.preventDefault();
				event.stopPropagation();
				console.warn("[Forge.Save] ignored disabled save action", { action: action });
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			try { console.log("[Forge.Save] menu option clicked", { action: action, label: menuItem && menuItem.textContent }); } catch (_) { }
			self.HandleCommand({ dataset: { action: action }, name: action, id: action, element: menuItem });
		};

		if (!refs.menu.__forgeSaveMenuBound) {
			refs.menu.__forgeSaveMenuBound = true;
			refs.menu.addEventListener("click", handleSaveMenuOptionClick);
		}

		if (!this._saveMenuDocumentDelegateBound) {
			document.addEventListener("click", handleSaveMenuOptionClick, true);
			this._saveMenuDocumentDelegateBound = true;
		}

		var shareMenu = document.querySelector('[data-popover-id="forge-share-menu"]');
		if (shareMenu && !shareMenu.__forgeShareMenuBound) {
			shareMenu.__forgeShareMenuBound = true;
			shareMenu.addEventListener("click", function (event) {
				var menuItem = event.target && event.target.closest ? event.target.closest('[data-role="option"]') : null;
				if (menuItem) self.HandleCommand(menuItem);
			});
		}

		this.syncSaveActionState();
	},

	emitGenerateState: function (phase, detail) {
		var payload = Object.assign({ phase: phase }, detail || {});
		try {
			document.dispatchEvent(new CustomEvent('generate:state', { detail: payload }));
		} catch (_) { }
	},
	/*
	Feature-gated imported JPEG clear/remove support.
	*/
	isImportClearFeatureEnabled: function () {
		try {
			if (window.CinterFeatureManager && typeof window.CinterFeatureManager.isEnabled === 'function') {
				return !!window.CinterFeatureManager.isEnabled('forge.importClear', {
					workspace: 'Forge',
					userId: this.gCinter && this.gCinter.gSteamUser ? this.gCinter.gSteamUser : undefined
				});
			}
		} catch (_) { }
		return false;
	},

	setImportedControlCardClearState: function () {
		var input = document.getElementById('imported-control_card');
		var clearBtn = document.getElementById('clear-imported-control_card');
		if (!clearBtn) return;

		var featureEnabled = this.isImportClearFeatureEnabled();
		clearBtn.hidden = !featureEnabled;

		if (!featureEnabled) {
			clearBtn.disabled = true;
			clearBtn.setAttribute('aria-disabled', 'true');
			return;
		}

		var hasFile = !!(input && input.files && input.files.length > 0);
		var canClear = hasFile || this.activeControlCardSource === 'import';
		clearBtn.disabled = !canClear;
		clearBtn.setAttribute('aria-disabled', canClear ? 'false' : 'true');
	},

	clearImportedControlCardSelection: function () {
		if (!this.isImportClearFeatureEnabled()) {
			this.setImportedControlCardClearState();
			return false;
		}

		var input = document.getElementById('imported-control_card');
		var wasImportCardActive = this.activeControlCardSource === 'import';

		if (input) {
			input.value = '';
		}

		if (wasImportCardActive) {
			try { revokeArtObjectUrl(this.gCinter.gCurrentControlCard); } catch (_) { }
			this.gCinter.gCurrentControlCard = null;
			this.gCinter.gCurrentControlCardUCI = null;
			this.resultDataUrl = null;
			this.controlCardDirty = false;
			this.activeControlCardSource = null;
			this.SyncHiddenGenerateFields(document);
			this.FillOptions();
		}

		this.setImportedControlCardClearState();
		return false;
	},

	bindImportedControlCardInput: function () {
		if (this.importedControlCardBound) {
			this.setImportedControlCardClearState();
			return;
		}

		var self = this;
		var input = document.getElementById('imported-control_card');
		var clearBtn = document.getElementById('clear-imported-control_card');
		if (!input) return;

		input.addEventListener('change', function (event) {
			var file = event && event.target && event.target.files ? event.target.files[0] : null;
			if (!file) {
				self.setImportedControlCardClearState();
				return;
			}

			var looksLikeJpeg = file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name || '');
			if (!looksLikeJpeg) {
				alert('Please select a JPEG image.');
				input.value = '';
				self.setImportedControlCardClearState();
				return;
			}

			var reader = new FileReader();
			reader.onload = function (e) {
				self.loadCardFromURL(e.target.result, 'import');
			};
			reader.onerror = function () {
				alert('Unable to read the selected JPEG.');
				input.value = '';
				self.setImportedControlCardClearState();
			};
			reader.readAsDataURL(file);
		});

		if (clearBtn) {
			clearBtn.addEventListener('click', function () {
				return self.clearImportedControlCardSelection();
			});
		}

		this.importedControlCardBound = true;
		this.setImportedControlCardClearState();
	},

	bindImportClearFeatureFlagListener: function () {
		if (this._importClearFlagUnsub) return;
		var self = this;
		if (window.CinterFeatureManager && typeof window.CinterFeatureManager.onFlagChanged === 'function') {
			this._importClearFlagUnsub = window.CinterFeatureManager.onFlagChanged(function (detail) {
				if (!detail || detail.flagKey !== 'forge.importClear') return;
				self.setImportedControlCardClearState();
			});
		}
		if (!this._importClearManagerStateBound) {
			document.addEventListener('feature:manager-state-changed', function () {
				self.setImportedControlCardClearState();
			});
			this._importClearManagerStateBound = true;
		}
	},

	InitializeWorkspace: async function () {
		var self = this;
		var enterToken = (this._forgeEnterToken || 0) + 1;
		this._forgeEnterToken = enterToken;
		this._suppressPanelAutoPreview = true;
		try {
			this.gCinter.gUCIMode = "generate";
			this.canvasMode = "artwork";
			this.panelMode = "card";

			// Forge owns its mode/template. Rebuild the menu on every entry, then
			// force the current session/default template for that mode. Saved-card
			// metadata must not choose the Forge mode when entering.
			this.ApplyForgeSessionTemplateLock();
			this.PopulateTemplatePluginMenu();
			this.EnsureDefaultTemplateSelected();
			this.ApplyForgeSessionTemplateLock();
			this.SyncTemplateDescriptorField();

			var currentCard = this.ensureDraftControlCard();
			if (currentCard && currentCard.metadata) {
				currentCard.metadata.template_name = this.gCinter.gCurrentTemplateName;
				currentCard.metadata.template = this.gCinter.gCurrentTemplateName;
				currentCard.metadata.template_id = this.gCinter.gCurrentTemplateName;
				currentCard.metadata.templateId = this.gCinter.gCurrentTemplateName;
				try { currentCard.json_string = JSON.stringify(currentCard.metadata || {}); } catch (_) { }
			}

			await this.EnsureCurrentTemplateLoaded({ forceReload: true });
			if (enterToken !== this._forgeEnterToken) return;
			await this.RefreshCurrentTemplatePluginForCard(currentCard);
			if (enterToken !== this._forgeEnterToken) return;

			// Install/uninstall can happen while Forge is not visible. Always refresh
			// the live model inventory on entry instead of trusting a prior session's
			// cached manifest or an embedded template source.
			this.mountControlsArea();
			this.bindNativeModelManager();
			this.bindCollectionBrowserDialog();
			this.bindSourceCardPicker();
			if (this.initializedPromptText == false && document.getElementById('imported-control_card') != undefined) {
				this.bindImportedControlCardInput();
				this.initializedPromptText = true;
			}
			this.bindImportClearFeatureFlagListener();
			this.setImportedControlCardClearState();

			// Resolve the authoritative CinterSteam menu data before the panel exists.
			// This is data-only and cannot create/destroy a canvas or panel.
			await this.loadInstalledFeatureMenuData(this._forgeInventoryRefreshPending === true);
			if (enterToken !== this._forgeEnterToken) return;

			try {
				await this.renderPanelForCard(currentCard);
			} catch (error) {
				console.error("[Forge][PANEL] renderPanelForCard failed during Forge entry; continuing viewer initialization", error);
			}
			if (enterToken !== this._forgeEnterToken) return;

			await new Promise(function (resolve) { self.InitializeControlCardViewer(resolve); });
			if (enterToken !== this._forgeEnterToken) return;
			await new Promise(function (resolve) { self.InitializeGenerateCanvasViewer(resolve); });
			if (enterToken !== this._forgeEnterToken) return;
			await this.ApplyTemplateStageUI();
			if (enterToken !== this._forgeEnterToken) return;

			this.FillOptions();
			this._suppressPanelAutoPreview = false;
			this.UpdateGenViewers(function () {
				self.controlCardDirty = false;
				self.SyncHiddenGenerateFields(document);
				self.syncSaveActionState && self.syncSaveActionState();

				/*
				Forge entry can land on a template that is already selected in a
				single-item/locked menu.  In that case the normal popup-change path never
				fires, so the viewers can keep stale template/card surfaces from the
				previous workspace.  Re-dispatch the generic current-template selection
				after the first viewer pass; this is the same path a real menu pick uses
				and is intentionally not tied to any specific template/plugin.
				*/
				if (self.ForceReselectCurrentTemplate) {
					self.ForceReselectCurrentTemplate("forge-enter-current-template", 25);
				}
			});
		} catch (e) {
			console.error("[Forge] InitializeWorkspace failed", e);
			this._suppressPanelAutoPreview = false;
			try { this.gCinter.UpdateStatusBar("Forge initialization failed"); } catch (_) { }
		} finally {
			if (enterToken === this._forgeEnterToken) this._suppressPanelAutoPreview = false;
		}
	},

	mountControlsArea: function () {
		this._controlsHost = document.getElementById("forge-template-properties");
		this._actionsHost = document.getElementById("forge-template-actions");
		if (!this._controlsHost) {
			console.warn("[Forge] controls host missing (#forge-template-properties).");
			return;
		}
		this.panelRenderer.setHost(this._controlsHost);
		this.renderEmptyPanel();
		this.renderTemplateActionBar();
		this.updateStaticForgeUIForTemplate();
		this.refreshExperiencePayloadPanel(this.gCinter && this.gCinter.gCurrentControlCard);
		var forgeUI = this.getForgeUIConfig(this.gCinter && this.gCinter.gCurrentTemplateName);
		if (forgeUI && forgeUI.promptActions === true) {
			this.enhanceForgePromptActions();
		}
	},

	buildTemplatePluginScriptUrl: function (templateName) {
		return this.buildTemplateCardUrl(templateName);
	},

	ensureTemplateHostPluginLoaded: function (templateName) {
		// The installed runtime registers plugin objects. A template card is data,
		// never executable code. Initialize each registered object exactly once.
		var name = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		if (!name) return Promise.reject(new Error("Forge template name is missing"));
		var workspace = this;
		return this.gCinter.EnsureTemplateHostPluginLoaded(name).then(function (plugin) {
			return workspace.initializeRegisteredTemplatePlugin(name, plugin);
		});

	},

	initializeRegisteredTemplatePlugin: function (name, plugin) {
		if (typeof plugin.Initialize !== "function") return Promise.resolve(plugin);

		// Cache on the plugin object, not the template name: variant registrations
		// can share an instance. A failed initialization remains retryable.
		if (plugin._forgeInitializationComplete === true) return Promise.resolve(plugin);
		if (plugin._forgeInitializationPromise) return plugin._forgeInitializationPromise;

		plugin._forgeInitializationPromise = new Promise(function (resolve, reject) {
			var settled = false;
			var timeout = setTimeout(function () {
				finish(new Error("Plugin initialization timed out: " + name));
			}, 120000);

			function finish(error) {
				if (settled) return;
				settled = true;
				clearTimeout(timeout);
				if (error) reject(error);
				else resolve(plugin);
			}

			try {
				var result = plugin.Initialize(function (response, ok, initResponse, initError) {
					if (initError) return finish(initError instanceof Error ? initError : new Error(String(initError)));
					if (ok === false || response === false) {
						return finish(new Error("Plugin initialization failed: " + name));
					}
					finish(null);
				});
				if (result && typeof result.then === "function") {
					result.then(function () { finish(null); }, finish);
				}
			} catch (error) {
				finish(error);
			}
		}).then(function () {
			plugin._forgeInitializationComplete = true;
			return plugin;
		}).catch(function (error) {
			plugin._forgeInitializationPromise = null;
			throw error;
		});
		return plugin._forgeInitializationPromise;
	},

	renderEmptyPanel: function () {
		if (!this.panelRenderer || !this._controlsHost) return;
		this.panelRenderer.setHost(this._controlsHost);
		this.panelRenderer.setValues({});
		this.panelRenderer.setSchema({ cinterui: { panel: { sections: [] }, sources: {} } });
		this.panelRenderer.render();
	},

	getTemplateHostPlugin: function (templateName) {
		var name = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		if (!name || !this.gCinter || typeof this.gCinter.GetCinterForgePlugin !== "function") return null;
		return this.gCinter.GetCinterForgePlugin(name) || null;
	},

	getTemplateHostConfig: function (templateName) {
		var plugin = this.getTemplateHostPlugin(templateName);
		if (!plugin) return null;
		if (typeof plugin.GetHostConfig === "function") {
			try {
				return plugin.GetHostConfig(templateName) || null;
			} catch (error) {
				console.warn("[Forge] GetHostConfig failed", error);
			}
		}
		return plugin.hostConfig || null;
	},

	getForgeUIConfig: function (templateName) {
		var config = this.getTemplateHostConfig(templateName);
		if (!config || typeof config !== "object") return {};
		var forgeUI = config.forgeUI;
		if (!forgeUI || typeof forgeUI !== "object") return {};
		return forgeUI;
	},

	ensureTemplateForgeStyles: function (templateName) {
		var runtimeTemplateName = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		if (!runtimeTemplateName) return Promise.resolve("");

		var forgeUI = this.getForgeUIConfig(runtimeTemplateName);
		var stylesheetRef = forgeUI && forgeUI.stylesheet ? String(forgeUI.stylesheet || "").trim() : "";
		if (!stylesheetRef) return Promise.resolve("");

		var cacheKey = runtimeTemplateName + "::" + stylesheetRef;
		if (this._templateStyleCache[cacheKey]) return this._templateStyleCache[cacheKey];

		var request = this.loadTemplateCardBundle(runtimeTemplateName).then((bundle) => {
			if (!bundle) return "";
			var resolvedRef = this.resolveTemplateJsonRef(runtimeTemplateName, stylesheetRef);
			if (!resolvedRef) return "";
			var cssText = this.getTemplateBundleAssetText(bundle, resolvedRef);
			if (!cssText) return "";

			var styleId = "forge-template-style-" + runtimeTemplateName.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
			var style = document.getElementById(styleId);
			if (!style) {
				style = document.createElement("style");
				style.id = styleId;
				style.setAttribute("data-template-style", runtimeTemplateName);
				document.head.appendChild(style);
			}
			style.textContent = cssText;
			return styleId;
		}).catch((error) => {
			console.warn("[Forge] failed to apply template Forge stylesheet", runtimeTemplateName, error);
			return "";
		});

		this._templateStyleCache[cacheKey] = request;
		return request;
	},



	ClearTemplateStageUI: function () {
		if (this._attachedStagePlugin && typeof this._attachedStagePlugin.DetachStage === "function") {
			this._attachedStagePlugin.DetachStage(this);
		}
		this._attachedStagePlugin = null;
		var switchButton = document.querySelector('[data-gen-toolbar] button[name="Swap Views"]');
		if (switchButton && this._creativeSuiteSwitchHandler) {
			switchButton.removeEventListener('click', this._creativeSuiteSwitchHandler, true);
		}
		this._creativeSuiteSwitchHandler = null;
		if (this._creativeSuiteMessageHandler) {
			window.removeEventListener('message', this._creativeSuiteMessageHandler);
			this._creativeSuiteMessageHandler = null;
		}

		var canvasView = document.querySelector("[data-gen-view]");
		var prompt = document.querySelector("[data-gen-prompt]");
		if (this._templateStageHost && this._templateStageHost.parentNode) {
			this._templateStageHost.parentNode.removeChild(this._templateStageHost);
		}
		this._templateStageHost = null;
		this._templateStageIframe = null;
		if (canvasView) canvasView.style.display = "";
		if (prompt) prompt.style.display = "";
	},

	ApplyTemplateStageUI: async function () {
		this.ClearTemplateStageUI();
		var forgeUI = this.getForgeUIConfig(this.gCinter && this.gCinter.gCurrentTemplateName) || {};
		var stage = forgeUI.stage && typeof forgeUI.stage === "object" ? forgeUI.stage : null;

		// An explicitly selected IF project is authoritative. Experience-card
		// template/card state can survive navigation and must not override it.
		var project = this.gCinter && this.gCinter.pendingIFEditorProject;
		if (project) {
			await this.OpenIFProjectStage(project);
			return;
		}

		// Stage selection is owned by the registered template plugin. Forge
		// never infers a plugin type from card names, UCIs, or session modes.
		var stagePlugin = this.GetCurrentTemplatePlugin();
		var stageConfig = stagePlugin && typeof stagePlugin.GetHostConfig === "function"
			? stagePlugin.GetHostConfig(this.gCinter && this.gCinter.gCurrentTemplateName)
			: null;
		if (stageConfig && stageConfig.forgeUI && stageConfig.forgeUI.stage) {
			stage = stageConfig.forgeUI.stage;
		}
		if (!stage || String(stage.mode || "").toLowerCase() !== "iframe") return;

		var canvasView = document.querySelector("[data-gen-view]");
		var prompt = document.querySelector("[data-gen-prompt]");
		if (!canvasView || !canvasView.parentNode) throw new Error("Forge Stage host is unavailable");

		var startCommand = String(stage.startCommand || "").trim();
		var stageURL = String(stage.url || "").trim();
		if (startCommand) {
			// Use Forge's normal Cinter command transport.  It handles both the
			// native Steam bridge and raw-browser HTTP mode; the stage must not
			// invent a second bridge contract.
			var response = await this.RunCinterCommand(startCommand, {
				timeoutMs: 12000,
				acceptedTimeoutMs: 12000
			});

			// Native cinter.command may wrap the Python payload in one or more
			// result envelopes.  Unwrap those envelopes before consuming the
			// Creative Suite server URL.
			var payload = response;
			for (var unwrap = 0; unwrap < 4; unwrap++) {
				if (typeof payload === "string") {
					try { payload = JSON.parse(payload); } catch (_) { break; }
					continue;
				}
				if (payload && payload.result !== undefined) {
					payload = payload.result;
					continue;
				}
				break;
			}
			if (payload && payload.ok === false) throw new Error(payload.error || "Forge Stage server failed to start");
			if (payload && payload.url) stageURL = String(payload.url);
		}
		if (!stageURL) throw new Error("Forge Stage iframe URL is missing");

		canvasView.style.display = "none";
		if (prompt) prompt.style.display = "none";

		var host = document.createElement("div");
		host.className = "forge-template-stage";
		host.style.cssText = "position:absolute;inset:0;min-width:0;min-height:0;overflow:hidden;background:var(--background-color,#111);";
		var frame = document.createElement("iframe");
		frame.className = "forge-template-stage__iframe";
		frame.title = String(stage.title || "Forge Stage");
		frame.src = stageURL;
		frame.style.cssText = "display:block;width:100%;height:100%;border:0;background:#fff;";
		frame.setAttribute("allow", "clipboard-read; clipboard-write");
		host.appendChild(frame);
		canvasView.parentNode.insertBefore(host, canvasView);
		this._templateStageHost = host;
		this._templateStageIframe = frame;

		// Optional stage behavior is provided by the registered plugin.
		// The host only supplies lifecycle and iframe transport.
		if (stagePlugin && typeof stagePlugin.AttachStage === "function") {
			stagePlugin.AttachStage(this, frame);
			this._attachedStagePlugin = stagePlugin;
		}

	},


	OpenIFProjectStage: async function (project) {
		var canvasView = document.querySelector('[data-gen-view]');
		var prompt = document.querySelector('[data-gen-prompt]');
		if (!canvasView || !canvasView.parentNode) {
			throw new Error('Forge center stage is unavailable');
		}

		var host = document.createElement('div');
		host.className = 'forge-template-stage';
		host.style.cssText = 'position:absolute;left:0;right:0;top:70px;bottom:0;min-width:0;min-height:0;overflow:hidden;background:#071b30;';
		var status = document.createElement('div');
		status.style.cssText = 'padding:16px;color:white;';
		status.textContent = 'Opening ' + project.title + '…';
		host.appendChild(status);
		canvasView.style.display = 'none';
		if (prompt) prompt.style.display = 'none';
		canvasView.parentNode.insertBefore(host, canvasView);
		this._templateStageHost = host;

		try {
			// Cinter owns the only HTTP listener. Project staging and every
			// IFPlayer handler execute in the Cinter process on port 20380.
			var selection = await fetch('/ifplayer/host/select-project', {
				method: 'POST',
				cache: 'no-store',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ story: project.storyId, mode: 'editor' })
			});
			var selected = await selection.json();
			if (!selection.ok || !selected.ok) {
				throw new Error(selected.error || 'IFPlayer project selection failed');
			}
			if (this._templateStageHost !== host) return;
			var frame = document.createElement('iframe');
			frame.className = 'forge-template-stage__iframe';
			frame.title = 'IFEditor — ' + project.title;
			frame.src = '/Code/IFPlayer/ifeditor.html?catalog=skip&project_switch=' +
				encodeURIComponent(selected.alias + '-' + Date.now());
			frame.style.cssText = 'display:block;width:100%;height:100%;border:0;background:#fff;';
			frame.setAttribute('allow', 'clipboard-read; clipboard-write');
			host.replaceChildren(frame);
			this._templateStageIframe = frame;
			console.info('[Forge.IFEditor] opened on Cinter 20380', project.storyId, frame.src);
		} catch (error) {
			status.textContent = 'Unable to open IFEditor: ' + error.message;
			console.error('[Forge.IFEditor] project launch failed', error);
		}
	},

	renderTemplateActionBar: function () {
		// Forge actions now live inline next to their controls/prompt field.
		// Keep the legacy bottom-left action host empty so the old action bar disappears.
		if (this._actionsHost) this._actionsHost.innerHTML = "";
	},

	handleTemplateActionBarClick: function (actionId) {
		var config = this.getTemplateHostConfig(this.gCinter && this.gCinter.gCurrentTemplateName);
		if (config && typeof config.handleAction === "function") {
			var handled = config.handleAction(actionId, { workspace: this, cinter: this.gCinter });
			this.renderTemplateActionBar();
			this.updateStaticForgeUIForTemplate();
			return handled;
		}
		return this.onPanelAction({ id: actionId, ctrl: { id: actionId }, values: this.panelRenderer ? this.panelRenderer.values : {} });
	},

	getRenderedControlElement: function (controlId) {
		if (!controlId) return null;
		return document.getElementById(String(controlId));
	},

	getRenderedControlValue: function (controlId, fallbackIds) {
		var field = this.getRenderedControlElement(controlId);
		if (field) {
			if (field.type === "checkbox") return field.checked ? "1" : "0";
			if ("value" in field && field.value != null) return String(field.value);
		}

		var ids = Array.isArray(fallbackIds) ? fallbackIds : [];
		for (var i = 0; i < ids.length; i++) {
			var legacy = document.getElementById(ids[i]);
			if (!legacy) continue;
			if (legacy.type === "checkbox") return legacy.checked ? "1" : "0";
			if ("value" in legacy && legacy.value != null) return String(legacy.value);
			if (legacy.textContent) return String(legacy.textContent).trim();
		}

		return "";
	},

	setRenderedControlValue: function (controlId, value) {
		var field = this.getRenderedControlElement(controlId);
		if (!field || field.type === "file") return false;
		field.value = value == null ? "" : String(value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
		field.dispatchEvent(new Event("change", { bubbles: true }));
		return true;
	},

	setLegacyVisibleFieldValue: function (legacyId, value) {
		var field = document.getElementById(String(legacyId || ""));
		if (!field) return false;
		field.value = value == null ? "" : String(value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
		field.dispatchEvent(new Event("change", { bubbles: true }));
		return true;
	},

	findCinterUIOptionByValue: function (sourceId, value) {
		var text = String(value == null ? "" : value).trim();
		if (!text) return null;

		var sourceName = String(sourceId || "").trim();
		var templateName = String(this.gCinter && this.gCinter.gCurrentTemplateName ? this.gCinter.gCurrentTemplateName : "").trim();
		var scopedSourceName = templateName && sourceName ? (templateName + "::" + sourceName) : "";
		var options = null;

		if (scopedSourceName && this.gCinter && this.gCinter.cinteruiSources) {
			options = this.gCinter.cinteruiSources[scopedSourceName];
		}
		if (!Array.isArray(options) && this.gCinter && this.gCinter.cinteruiSources) {
			options = this.gCinter.cinteruiSources[sourceName];
		}
		if (!Array.isArray(options)) return null;

		for (var i = 0; i < options.length; i++) {
			var option = options[i] || {};
			if (String(option.is_group_header || "") === "true") continue;
			if (String(option.value || "") === text) return option;
			if (String(option.id || "") === text) return option;
			if (String(option.label || "").replace(/^✓\s*/, "") === text) return option;
			if (String(option.name || "") === text) return option;
		}

		return null;
	},


	getMainPromptValue: function () {
		/*
		The main prompt can exist in two places: the legacy top textarea and the
		PSD/PanelRenderer control named prompt.  Do not let a stale hidden/legacy
		field overwrite the field the user is actually editing.

		In prompt-title mode the legacy top textarea is Title, not Prompt, so the
		actual prompt value must come only from the rendered prompt control.
		*/
		var rendered = this.getRenderedControlElement("prompt");
		var legacy = document.getElementById("prompt-textarea-input");

		if (this.isPromptTitleModeActive && this.isPromptTitleModeActive()) {
			if (rendered && "value" in rendered) return String(rendered.value || "");
			return "";
		}

		if (document.activeElement === rendered && rendered && "value" in rendered) return String(rendered.value || "");
		if (document.activeElement === legacy && legacy && "value" in legacy) return String(legacy.value || "");
		if (legacy && "value" in legacy) return String(legacy.value || "");
		if (rendered && "value" in rendered) return String(rendered.value || "");
		return "";
	},

	getMainTitleValue: function () {
		/*
		Same two-surface rule as prompt: prefer the field being edited, then the
		rendered PSD control, then legacy mirrors.  The previous legacy-first order
		could overwrite a committed AIControl title with stale form text.
		*/
		var rendered = this.getRenderedControlElement("title");
		var descriptor = document.getElementById("title-descriptor");
		var cardTitle = document.getElementById("card-title");
		var promptTitle = document.getElementById("prompt-textarea-input");

		if (this.isPromptTitleModeActive && this.isPromptTitleModeActive()) {
			if (promptTitle && "value" in promptTitle) return String(promptTitle.value || "");
		}

		if (document.activeElement === rendered && rendered && "value" in rendered) return String(rendered.value || "");
		if (document.activeElement === descriptor && descriptor && "value" in descriptor) return String(descriptor.value || "");
		if (rendered && "value" in rendered) return String(rendered.value || "");
		if (descriptor && "value" in descriptor) return String(descriptor.value || "");
		if (cardTitle && "value" in cardTitle) return String(cardTitle.value || "");
		return "";
	},

	setFieldValueNoEvent: function (field, value) {
		if (!field || field.type === "file") return false;
		var next = value == null ? "" : String(value);
		if (field.value !== next) field.value = next;
		return true;
	},

	syncPromptTitleFieldsFrom: function (sourceId, value) {
		var text = value == null ? "" : String(value);
		var promptIds = ["prompt-textarea-input", "prompt"];
		var titleIds = ["title-descriptor", "card-title", "title"];
		var ids = sourceId === "title" ? titleIds : promptIds;
		for (var i = 0; i < ids.length; i++) {
			var el = document.getElementById(ids[i]);
			if (el) this.setFieldValueNoEvent(el, text);
		}
		var card = this.ensureDraftControlCard();
		card.metadata = card.metadata || {};
		if (sourceId === "title") {
			card.metadata.card_title = text;
			card.metadata.title = text;
		} else {
			card.metadata.prompt_text = text;
			card.metadata.prompt = text;
		}
		try { card.json_string = JSON.stringify(card.metadata || {}); } catch (_) { }
	},


	ApplyUCIToCurrentCardAndUI: function (uciValue) {
		var uci = uciValue || (this.gCinter && typeof this.gCinter.GetCurrentUCI === "function" ? this.gCinter.GetCurrentUCI() : null);
		if (!uci) return null;
		if (typeof uci === "string") {
			uci = new UCI(uci);
		}
		if (!uci || typeof uci.getCardUCIString !== "function") return null;

		var uciString = String(uci.getCardUCIString() || "").trim();
		if (!uciString) return null;
		var numberString = (uci.number !== undefined && uci.number !== null) ? String(uci.number) : "";
		var dateString = String(uci.date_string || "");

		if (this.gCinter) {
			this.gCinter.gCurrentControlCardUCI = uci;
		}
		var card = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
		if (card) {
			card.uci = uciString;
			card.number = numberString;
			if (dateString) card.date = dateString;
			card.metadata = card.metadata || {};
			card.metadata.uci = uciString;
			card.metadata.number = numberString;
			card.metadata.card_number = numberString;
			if (dateString) card.metadata.date = dateString;
			try { card.json_string = JSON.stringify(card.metadata || {}); } catch (_) { }
		}
		if (this.panelRenderer && this.panelRenderer.values) {
			this.panelRenderer.values.uci = uciString;
			this.panelRenderer.values.number = numberString;
			this.panelRenderer.values.card_number = numberString;
			if (dateString) this.panelRenderer.values.date = dateString;
		}

		function setFieldNoEvent(id, value) {
			var el = document.getElementById(id);
			if (!el) return;
			if ("value" in el) el.value = value == null ? "" : String(value);
			else el.textContent = value == null ? "" : String(value);
		}
		setFieldNoEvent("uci", uciString);
		setFieldNoEvent("uci-value", uciString);
		setFieldNoEvent("number", numberString);
		setFieldNoEvent("card-number", numberString);
		setFieldNoEvent("card_number", numberString);
		return uci;
	},

	syncCurrentCardMetadataFromPanel: function () {
		var currentCard = this.ensureDraftControlCard();
		var metadata = currentCard.metadata || (currentCard.metadata = {});
		var controlsHost = this._controlsHost || document.getElementById("forge-template-properties");
		var fields = controlsHost ? controlsHost.querySelectorAll("input, textarea, select") : [];

		for (var i = 0; i < fields.length; i++) {
			var field = fields[i];
			if (!field || field.type === "file") continue;

			var fieldId = String(field.id || field.name || "").trim();
			if (!fieldId) continue;

			var value = field.type === "checkbox" ? (field.checked ? "1" : "0") : field.value;
			this.gCinter.controlCardIO.ApplyPanelChangeToMetadata(metadata, {
				id: fieldId,
				value: value,
				element: field
			});
		}

		/*
		Forge has two prompt surfaces: the large main prompt textarea and the
		template/property panel prompt control.  The visible main prompt must win
		during generation/save, otherwise stale imported card metadata or a stale
		panel clone can override what the user just typed.
		*/
		var visiblePromptValue = this.getMainPromptValue();
		if (visiblePromptValue !== undefined && visiblePromptValue !== null) {
			metadata.prompt_text = String(visiblePromptValue || "");
			metadata.prompt = String(visiblePromptValue || "");
		}

		var visibleTitleValue = this.getMainTitleValue();
		if (visibleTitleValue !== undefined && visibleTitleValue !== null && String(visibleTitleValue).trim() !== "") {
			metadata.card_title = String(visibleTitleValue || "");
			metadata.title = String(visibleTitleValue || "");
		}
		if (!metadata.avoid_text && this.getRenderedControlValue("avoid_prompt", ["avoid-text-input"])) {
			metadata.avoid_text = this.getRenderedControlValue("avoid_prompt", ["avoid-text-input"]);
			metadata.avoid_prompt = metadata.avoid_text;
		}

		metadata.template_name = String(this.gCinter.gCurrentTemplateName || metadata.template_name || metadata.template || "").trim();
		if (metadata.template_name) {
			metadata.template = metadata.template_name;
			metadata.template_id = metadata.template_name;
			metadata.templateId = metadata.template_name;
		}

		var activeUci = this.gCinter && typeof this.gCinter.GetCurrentUCI === "function" ? this.gCinter.GetCurrentUCI() : null;
		if (activeUci && typeof activeUci.getCardUCIString === "function") {
			metadata.uci = activeUci.getCardUCIString();
			metadata.number = String(activeUci.number || "");
			metadata.card_number = metadata.number;
		}

		currentCard.metadata = this.gCinter.controlCardIO.NormalizeLegacyCardMetadata(metadata, {});
		currentCard.json_string = JSON.stringify(currentCard.metadata || {});
		currentCard.source_image_uri = currentCard.metadata.source_image_uri || currentCard.metadata.craftmaster_preview_uri || currentCard.source_image_uri || "";

		currentCard.card_title = currentCard.metadata.card_title;
		currentCard.title = currentCard.metadata.title;
		currentCard.prompt_text = currentCard.metadata.prompt_text;
		currentCard.prompt = currentCard.metadata.prompt;
		currentCard.avoid_text = currentCard.metadata.avoid_text;
		currentCard.avoid_prompt = currentCard.metadata.avoid_prompt;
		currentCard.template_name = currentCard.metadata.template_name;
		currentCard.style_name = currentCard.metadata.style_name;
		currentCard.style_description = currentCard.metadata.style_description;
		currentCard.model_id = currentCard.metadata.model_id;
		currentCard.seed_value = currentCard.metadata.seed_value;
		currentCard.steps_amount = currentCard.metadata.steps_amount;
		currentCard.match_amount = currentCard.metadata.match_amount;
		currentCard.source_image_strength = currentCard.metadata.source_image_strength;
		currentCard.source_image_uri = currentCard.metadata.source_image_uri;
		currentCard.controlnet_image_uri = currentCard.metadata.controlnet_image_uri;
		return currentCard;
	},

	isAllowedCinterUISourceForTemplate: function (templateName, sourceId, control, templateJson) {
		var source = String(sourceId || "").trim();
		if (!source) return false;

		/*
		Forge is not allowed to know plugin-specific source names.  A plugin may
		declare the source ids it owns through GetHostConfig().allowedCinterUISources
		or decide per-control with GetHostConfig().shouldUseCinterUISource(...).
		When no plugin policy is present, Forge hydrates the generated JSON as-is.
		*/
		var config = this.getTemplateHostConfig(templateName);
		if (config && typeof config.shouldUseCinterUISource === "function") {
			return config.shouldUseCinterUISource(source, control || null, templateJson || null, this) !== false;
		}

		var allowed = config && Array.isArray(config.allowedCinterUISources) ? config.allowedCinterUISources : null;
		if (allowed && allowed.length) {
			for (var i = 0; i < allowed.length; i++) {
				if (String(allowed[i] || "").trim() === source) return true;
			}
			return false;
		}

		return true;
	},

	collectTemplateSourceIds: function (templateJson, templateName) {
		var sourceIds = [];
		var seen = {};
		var sections = ((((templateJson || {}).cinterui || {}).panel || {}).sections) || [];
		var runtimeTemplateName = String(templateName || (this.gCinter && this.gCinter.gCurrentTemplateName) || "").trim();

		for (var s = 0; s < sections.length; s++) {
			var controls = sections[s] && Array.isArray(sections[s].controls) ? sections[s].controls : [];
			for (var c = 0; c < controls.length; c++) {
				var sourceId = String(controls[c] && controls[c].source || "").trim();
				if (!sourceId || seen[sourceId]) continue;
				if (!this.isAllowedCinterUISourceForTemplate(runtimeTemplateName, sourceId, controls[c], templateJson)) continue;
				seen[sourceId] = true;
				sourceIds.push(sourceId);
			}
		}

		return sourceIds;
	},

	loadTemplateCinterUISource: function (templateName, sourceId, forceAuthoritativeLoad) {
		var runtimeTemplateName = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		var runtimeSourceId = String(sourceId || "").trim();
		var cacheKey = runtimeTemplateName + "::" + runtimeSourceId;

		/*
		generative_models is app-owned inventory now.  Template cards may reference
		the source id in CinterUI, but Forge must hydrate it from the app manifest used
		by CinterBrain, not from CONV/plugin/template-local JSON.
		*/
		if (runtimeSourceId === "generative_models" || runtimeSourceId === "style_presets") {
			return Promise.reject(new Error("Forge live menu source '" + runtimeSourceId + "' must be loaded through RefreshInstalledFeatureMenus(), not template hydration."));
		}

		/*
		Runtime JSON must come from the currently loaded template package.  Do not use
		a cached copy from a previous template or a loose website JSON file.
		*/
		var request = this.loadTemplateCardBundle(runtimeTemplateName, true).then((bundle) => {
			if (!bundle) return [];

			var config = this.getTemplateHostConfig(runtimeTemplateName);
			var defs = config && config.runtimeSources ? config.runtimeSources : null;
			var def = defs ? defs[runtimeSourceId] : null;
			if (!def || !def.url) return [];

			var parser = typeof def.parser === "function" ? def.parser : null;
			var sourceRef = this.resolveTemplateJsonRef(runtimeTemplateName, def.url);
			if (!sourceRef) {
				// Let plugin parsers provide explicit defaults for intentionally-empty
				// runtime sources, such as AICTRL style_presets -> Base.
				return parser ? parser(null, runtimeSourceId, runtimeTemplateName) : [];
			}

			var payloadText = this.getTemplateBundleAssetText(bundle, sourceRef);
			if (!payloadText) {
				// Same as above: absence of an optional source file is not a reason to
				// bypass the plugin parser's deterministic fallback.
				return parser ? parser(null, runtimeSourceId, runtimeTemplateName) : [];
			}

			this.gCinter.cinteruiSourceJsonStrings = this.gCinter.cinteruiSourceJsonStrings || {};
			var scopedSourceId = runtimeTemplateName ? (runtimeTemplateName + "::" + runtimeSourceId) : runtimeSourceId;
			this.gCinter.cinteruiSourceJsonStrings[scopedSourceId] = payloadText;
			this.gCinter.cinteruiSourceJsonStrings[runtimeSourceId] = payloadText;

			var payload = null;
			try {
				payload = JSON.parse(payloadText);
			} catch (error) {
				console.warn("[Forge] failed to parse embedded runtime JSON asset", runtimeTemplateName, sourceRef, error);
				return [];
			}

			if (parser) return parser(payload, runtimeSourceId, runtimeTemplateName);
			return Array.isArray(payload) ? payload : [];
		}).catch((error) => {
			console.warn("[Forge] embedded CinterUI source load failed", runtimeTemplateName, runtimeSourceId, error);
			return [];
		});

		this._cinteruiSourceCache[cacheKey] = request;
		return request;
	},

	invalidateTemplateRuntimeAssets: function (templateName) {
		var name = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		if (!name) return;
		this._templateCache = this._templateCache || {};
		this._templateCardBundleCache = this._templateCardBundleCache || {};
		this._templatePluginLoadCache = this._templatePluginLoadCache || {};
		this._templateRuntimeScriptCache = this._templateRuntimeScriptCache || {};
		this._cinteruiSourceCache = this._cinteruiSourceCache || {};
		delete this._templateCache[name];
		delete this._templateCardBundleCache[name];
		delete this._templatePluginLoadCache[name];
		delete this._templateRuntimeScriptCache[name];
		var prefix = name + "::";
		Object.keys(this._cinteruiSourceCache).forEach((key) => { if (key.indexOf(prefix) === 0) delete this._cinteruiSourceCache[key]; });
		if (this.gCinter && this.gCinter.cinteruiSources) {
			Object.keys(this.gCinter.cinteruiSources).forEach((key) => { if (key.indexOf(prefix) === 0) delete this.gCinter.cinteruiSources[key]; });
		}
		if (this.gCinter && this.gCinter.cinteruiSourceJsonStrings) {
			Object.keys(this.gCinter.cinteruiSourceJsonStrings).forEach((key) => { if (key.indexOf(prefix) === 0) delete this.gCinter.cinteruiSourceJsonStrings[key]; });
		}
		if (this.gCinter && this.gCinter.templateSourceBundles) {
			delete this.gCinter.templateSourceBundles[name];
			delete this.gCinter.templateSourceBundles["template-card://" + name];
		}
	},

	ensureTemplateCinterUISources: function (templateName, templateJson) {
		var sourceIds = this.collectTemplateSourceIds(templateJson, templateName);
		if (!sourceIds.length) return Promise.resolve(templateJson);

		this.gCinter.cinteruiSources = this.gCinter.cinteruiSources || {};
		templateJson.cinterui = templateJson.cinterui || {};
		templateJson.cinterui.sources = templateJson.cinterui.sources || {};

		var runtimeTemplateName = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		var requests = [];
		for (var i = 0; i < sourceIds.length; i++) {
			let sourceId = String(sourceIds[i] || "").trim();
			if (!sourceId) continue;

			/* These sources are not template assets. They are live projections owned
			   exclusively by RefreshInstalledFeatureMenus()/CinterSteam. Do not even
			   participate in template hydration: doing so lets a template render copy
			   its embedded 9/13 authoring catalogs back into templateJson after the
			   authoritative 7/N menu has already been committed. PanelRenderer resolves
			   both ids directly from gCinter.cinteruiSources. */
			if (sourceId === "generative_models" || sourceId === "style_presets") {
				continue;
			}

			requests.push(this.loadTemplateCinterUISource(runtimeTemplateName, sourceId).then((options) => {
				var sourceOptions = Array.isArray(options) ? options.slice() : [];
				var scopedSourceId = runtimeTemplateName ? (runtimeTemplateName + "::" + sourceId) : "";
				var appOwnedSource = false;
				var existingScoped = scopedSourceId && this.gCinter.cinteruiSources ? this.gCinter.cinteruiSources[scopedSourceId] : null;
				var existingExact = this.gCinter.cinteruiSources ? this.gCinter.cinteruiSources[sourceId] : null;
				/* Live plugin sources may be published globally while a generated template
				   variant has an empty scoped placeholder. An empty scoped array is not
				   authoritative and must never erase a populated live source. */
				var existing = (Array.isArray(existingScoped) && existingScoped.length)
					? existingScoped
					: ((Array.isArray(existingExact) && existingExact.length) ? existingExact : null);

				/* Never let a template/plugin-published authoring catalog fill either
				   app-owned menu. Empty means CinterSteam returned empty; it is not a
				   signal to resurrect the embedded all-model/all-style source. */
				if (!appOwnedSource && !sourceOptions.length && existing && existing.length) {
					sourceOptions = existing.slice();
					console.log("[Forge] using plugin-published CinterUI source", runtimeTemplateName, sourceId, "count=", sourceOptions.length);
				}
				if (!sourceOptions.length) {
					console.warn("[Forge] CinterUI source produced no options", { template: runtimeTemplateName, source: sourceId });
				}

				templateJson.cinterui.sources[sourceId] = sourceOptions.slice();
				if (scopedSourceId) this.gCinter.cinteruiSources[scopedSourceId] = sourceOptions.slice();
				this.gCinter.cinteruiSources[sourceId] = sourceOptions.slice();
				console.log("[Forge] resolved CinterUI source", runtimeTemplateName, sourceId, "count=", sourceOptions.length);
			}));
		}

		if (!requests.length) return Promise.resolve(templateJson);
		return Promise.all(requests).then(() => templateJson).catch((error) => {
			console.warn("[Forge] template source hydration failed; rendering panel with available schema", runtimeTemplateName, error);
			return templateJson;
		});
	},

	mergeTemplateJsonFragments: function (baseValue, incomingValue) {
		if (Array.isArray(baseValue) && Array.isArray(incomingValue)) {
			return incomingValue.slice();
		}

		var baseIsObject = baseValue && typeof baseValue === "object" && !Array.isArray(baseValue);
		var incomingIsObject = incomingValue && typeof incomingValue === "object" && !Array.isArray(incomingValue);
		if (!baseIsObject || !incomingIsObject) {
			return incomingValue;
		}

		var merged = Object.assign({}, baseValue);
		var keys = Object.keys(incomingValue);
		for (var i = 0; i < keys.length; i++) {
			var key = keys[i];
			if (Object.prototype.hasOwnProperty.call(baseValue, key)) {
				merged[key] = this.mergeTemplateJsonFragments(baseValue[key], incomingValue[key]);
			} else {
				merged[key] = incomingValue[key];
			}
		}
		return merged;
	},

	resolveTemplateJsonRef: function (templateName, refValue) {
		if (typeof refValue === "string") return String(refValue || "").trim();
		if (!refValue || typeof refValue !== "object") return "";

		var orderedKeys = ["path", "url", "file", "filename", "name", "id", "ref", "source"];
		for (var i = 0; i < orderedKeys.length; i++) {
			var key = orderedKeys[i];
			if (!Object.prototype.hasOwnProperty.call(refValue, key)) continue;
			var value = String(refValue[key] || "").trim();
			if (value) return value;
		}

		return "";
	},

	loadTemplateJsonIncludes: function (templateName, templateJson) {
		var cinterui = templateJson && templateJson.cinterui ? templateJson.cinterui : {};

		// Only these are schema fragments. source_files is package inventory.
		var includeRefs = []
			.concat(Array.isArray(cinterui.includes) ? cinterui.includes : [])
			.concat(Array.isArray(cinterui.popup_jsons) ? cinterui.popup_jsons : []);

		if (!includeRefs.length) return Promise.resolve(templateJson);

		return this.loadTemplateCardBundle(templateName).then((bundle) => {
			if (!bundle) return templateJson;
			var merged = templateJson;
			var seen = {};
			for (var i = 0; i < includeRefs.length; i++) {
				var ref = this.resolveTemplateJsonRef(templateName, includeRefs[i]);
				if (!ref || seen[ref]) continue;
				seen[ref] = true;
				var fragment = this.getTemplateBundleAssetJSON(bundle, ref);
				if (!fragment) continue;
				merged = this.mergeTemplateJsonFragments(merged, fragment);
			}
			return merged;
		});
	},

	fetchTemplateJson: function (templateId, card) {
		var templateName = String(
			templateId ||
			(card && card.metadata && (card.metadata.template_name || card.metadata.template || card.metadata.template_id || card.metadata.templateId)) ||
			this.gCinter.gCurrentTemplateName ||
			""
		).trim();
		if (!templateName) return Promise.resolve(null);

		if (this._templateCache[templateName]) return Promise.resolve(this._templateCache[templateName]);

		return this.loadTemplateCardBundle(templateName)
			.then((bundle) => {
				if (!bundle) return null;
				var templateJson = this.getTemplateDefinitionFromBundle(templateName, bundle);
				if (!templateJson) return null;
				return this.loadTemplateJsonIncludes(templateName, templateJson);
			})
			.then((templateJson) => {
				if (templateJson) this._templateCache[templateName] = templateJson;
				return templateJson;
			})
			.catch((error) => {
				console.error("[Forge] SVG panel load failed", templateName, error);
				throw error;
			});
	},


	getForgePanelSectionName: function (section) {
		if (!section || typeof section !== "object") return "";
		return String(section.title || section.label || section.name || section.id || section.key || section.group || "").trim();
	},

	isForgeGeneratedImageSection: function (section) {
		var name = this.getForgePanelSectionName(section).toLowerCase();
		if (!name) return false;
		return name === "background" || name === "backgrounds" || name === "artwork" || name === "artwork-framed" || name === "artwork framed" || name === "image" || name === "images";
	},

	sectionLooksHiddenForForge: function (section) {
		if (!section || typeof section !== "object") return false;
		if (section.hidden === true || section.visible === false) return true;
		if (String(section.hidden || "").toLowerCase() === "true") return true;
		if (String(section.visibility || "").toLowerCase() === "hidden") return true;
		if (String(section.display || "").toLowerCase() === "none") return true;
		var forgeUI = this.getForgeUIConfig(this.gCinter && this.gCinter.gCurrentTemplateName);
		var panelCfg = forgeUI && forgeUI.panel && typeof forgeUI.panel === "object" ? forgeUI.panel : {};
		var hideContains = Array.isArray(panelCfg.hideNameContains)
			? panelCfg.hideNameContains.map(function (v) { return String(v || "").trim().toLowerCase(); }).filter(function (v) { return !!v; })
			: [];
		if (!hideContains.length) return false;
		var name = this.getForgePanelSectionName(section).toLowerCase();
		for (var i = 0; i < hideContains.length; i++) {
			if (name.indexOf(hideContains[i]) >= 0) return true;
		}
		return false;
	},

	cloneForgePanelSection: function (section) {
		var clone = Object.assign({}, section || {});
		if (Array.isArray(section && section.controls)) clone.controls = section.controls.slice();
		if (Array.isArray(section && section.sections)) clone.sections = section.sections.slice();
		if (Array.isArray(section && section.children)) clone.children = section.children.slice();
		return clone;
	},

	buildForgePanelTemplateJson: function (templateJson) {
		if (!templateJson || typeof templateJson !== "object") return templateJson;
		var forgeUI = this.getForgeUIConfig(this.gCinter && this.gCinter.gCurrentTemplateName);
		var panelCfg = forgeUI && forgeUI.panel && typeof forgeUI.panel === "object" ? forgeUI.panel : {};
		var cinterui = templateJson.cinterui || {};
		var panel = cinterui.panel || {};
		var sections = Array.isArray(panel.sections) ? panel.sections : [];
		if (!sections.length) return templateJson;

		var excluded = Array.isArray(panelCfg.excludeSections) ? panelCfg.excludeSections.map(function (v) { return String(v || "").trim().toLowerCase(); }) : [];
		var reverseSections = panelCfg.reverseSections === true || panelCfg.reverseOrder === true;
		// Trust the PSD/generated JSON order. Do not reverse controls in Forge
		// unless the authored panel config explicitly asks for it.
		var reverseControls = panelCfg.reverseControls === true;

		var filtered = [];
		var runtimeTemplateName = String((this.gCinter && this.gCinter.gCurrentTemplateName) || "").trim();
		for (var i = 0; i < sections.length; i++) {
			var section = sections[i];
			if (!section || typeof section !== "object") continue;
			var sectionName = this.getForgePanelSectionName(section).toLowerCase();
			if (excluded.length && excluded.indexOf(sectionName) >= 0) continue;
			if (!excluded.length && panelCfg.filterGeneratedImageSections === true && this.isForgeGeneratedImageSection(section)) continue;
			var clone = this.cloneForgePanelSection(section);
			if (Array.isArray(clone.controls)) {
				clone.controls = clone.controls.filter((ctrl) => {
					var sourceId = String(ctrl && ctrl.source || "").trim();
					return !sourceId || this.isAllowedCinterUISourceForTemplate(runtimeTemplateName, sourceId, ctrl, templateJson);
				});
			}
			if (this.sectionLooksHiddenForForge(clone)) {
				clone.hidden = true;
				clone.visible = false;
				clone.visibility = "hidden";
			}
			if (!Array.isArray(clone.controls) || clone.controls.length) filtered.push(clone);
		}

		if (reverseSections) filtered.reverse();

		var nextTemplate = Object.assign({}, templateJson);
		var nextCinterui = Object.assign({}, cinterui);
		var nextPanel = Object.assign({}, panel);
		nextPanel.sections = filtered;
		nextPanel.reverseSections = reverseSections;
		nextPanel.reverseControls = reverseControls;
		nextCinterui.panel = nextPanel;
		nextTemplate.cinterui = nextCinterui;
		return nextTemplate;
	},

	hideForgeHiddenPanelSections: function () {
		var host = this._controlsHost || document.getElementById("forge-template-properties");
		if (!host) return;
		var candidates = host.querySelectorAll("[hidden], [data-hidden='true'], [data-visible='false'], [aria-hidden='true']");
		for (var i = 0; i < candidates.length; i++) {
			var el = candidates[i];
			if (!el || el === host) continue;
			el.style.display = "none";
		}
		var sectionLike = host.querySelectorAll("details, section, fieldset, [data-panel-section], [data-section], .panel-section, .cinterui-section");
		for (var j = 0; j < sectionLike.length; j++) {
			var node = sectionLike[j];
			var headerNode = node.querySelector("summary, legend, h1, h2, h3, h4, .panel-label");
			var text = String(node.getAttribute("data-title") || node.getAttribute("data-section") || node.getAttribute("aria-label") || (headerNode ? headerNode.textContent : "") || "").trim().toLowerCase();
			if (text.indexOf("controlnet") >= 0 || text.indexOf("control net") >= 0) {
				node.style.display = "none";
				node.setAttribute("hidden", "");
				node.setAttribute("aria-hidden", "true");
			}
		}
	},



	injectForgeInlineControlStyles: function () {
		// Template-owned Forge styles are loaded via ensureTemplateForgeStyles(...)
		// from the template package (for example AICTRL-Full/forge-ui.css).
	},

	getForgeInlineIconMarkup: function (name) {
		var key = String(name || "").trim().toLowerCase();
		var icons = {
			"sparks": '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2l1.35 5.05L18.4 8.4l-5.05 1.35L12 14.8l-1.35-5.05L5.6 8.4l5.05-1.35L12 2zm6.4 10.2l.85 3.15 3.15.85-3.15.85-.85 3.15-.85-3.15-3.15-.85 3.15-.85.85-3.15zM5.7 13.3l.65 2.35 2.35.65-2.35.65-.65 2.35-.65-2.35-2.35-.65 2.35-.65.65-2.35z"/></svg>',
			"xmark": '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.4 5.1L12 10.7l5.6-5.6 1.3 1.3-5.6 5.6 5.6 5.6-1.3 1.3-5.6-5.6-5.6 5.6-1.3-1.3 5.6-5.6-5.6-5.6 1.3-1.3z"/></svg>',
			"lock": '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 10V8a5 5 0 0 1 10 0v2h2v11H5V10h2zm2 0h6V8a3 3 0 0 0-6 0v2zm3 4.1a1.4 1.4 0 0 0-.75 2.58V18h1.5v-1.32A1.4 1.4 0 0 0 12 14.1z"/></svg>',
			"unlock": '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17 8h-2a3 3 0 0 0-5.83-1H7.1A5 5 0 0 1 17 8v2h2v11H5V10h12V8zm-5 6.1a1.4 1.4 0 0 0-.75 2.58V18h1.5v-1.32A1.4 1.4 0 0 0 12 14.1z"/></svg>'
		};
		return icons[key] || icons.sparks;
	},

	makeForgeInlineIconButton: function (id, title, iconName, clickHandler) {
		var button = document.createElement("button");
		button.type = "button";
		button.id = id;
		button.className = "sprite-button forge-inline-icon";
		button.title = title;
		button.setAttribute("aria-label", title);
		button.innerHTML = this.getForgeInlineIconMarkup(iconName);
		button.addEventListener("click", (event) => {
			event.preventDefault();
			event.stopPropagation();
			return clickHandler.call(this, button, event);
		});
		return button;
	},

	findForgeControlRow: function (field) {
		if (!field) return null;
		return field.closest("[data-control], [data-cinterui-control], .cinterui-control, .panel-control, .form-group, label") || field.parentNode;
	},

	wrapForgeFieldMain: function (field) {
		if (!field || !field.parentNode) return null;
		if (field.parentNode.classList && field.parentNode.classList.contains("forge-control-main")) return field.parentNode;

		var main = document.createElement("span");
		main.className = "forge-control-main";
		field.parentNode.insertBefore(main, field);
		main.appendChild(field);
		return main;
	},

	ensureForgeActionCluster: function (row) {
		if (!row) return null;
		var cluster = row.querySelector(":scope > .forge-inline-action-cluster");
		if (cluster) return cluster;
		cluster = document.createElement("span");
		cluster.className = "forge-inline-action-cluster";
		row.appendChild(cluster);
		return cluster;
	},

	enhanceForgeInlineControls: function () {
		var host = this._controlsHost || document.getElementById("forge-template-properties");
		if (!host) return;

		var forgeUI = this.getForgeUIConfig(this.gCinter && this.gCinter.gCurrentTemplateName);
		if (forgeUI && forgeUI.editableRangeInputs === true) this.enhanceForgeRangeTextInputs(host);
		if (forgeUI && forgeUI.titleActions === true) this.enhanceForgeTitleActions(host);
		if (forgeUI && forgeUI.seedActions === true) this.enhanceForgeSeedActions(host);
		if (forgeUI && forgeUI.promptActions === true) this.enhanceForgePromptActions();
		this.removeLegacyForgeActionBar();
	},

	removeLegacyForgeActionBar: function () {
		var host = this._actionsHost || document.getElementById("forge-template-actions");
		if (host) host.innerHTML = "";
	},

	enhanceForgeRangeTextInputs: function (host) {
		var ranges = host.querySelectorAll('input[type="range"]');
		for (var i = 0; i < ranges.length; i++) {
			var range = ranges[i];
			if (!range || range.dataset.forgeRangeTextBound === "1") continue;
			range.dataset.forgeRangeTextBound = "1";

			var row = this.findForgeControlRow(range);
			if (!row) continue;
			row.classList.add("forge-range-grid");

			var main = this.wrapForgeFieldMain(range);
			if (main) main.classList.add("forge-control-main");

			var text = null;
			var existingOutput = row.querySelector(":scope > .output-value");
			if (existingOutput && existingOutput.tagName && existingOutput.tagName.toLowerCase() === "input") {
				text = existingOutput;
			} else {
				text = document.createElement("input");
				text.type = "number";
				text.className = "forge-range-value";
				text.id = (range.id || range.name || "range") + "-text";
				text.setAttribute("aria-label", (range.getAttribute("aria-label") || range.name || range.id || "Range") + " value");
				if (existingOutput && existingOutput.parentNode) {
					existingOutput.parentNode.replaceChild(text, existingOutput);
				}
			}

			text.classList.add("forge-range-value");
			if (range.min !== "") text.min = range.min;
			if (range.max !== "") text.max = range.max;
			if (range.step !== "") text.step = range.step;
			text.value = range.value || "";

			var syncText = () => { text.value = range.value || ""; };
			var syncRange = () => {
				var raw = String(text.value == null ? "" : text.value).trim();
				if (!raw) return;
				var num = Number(raw);
				if (!isFinite(num)) return;
				if (range.min !== "") num = Math.max(num, Number(range.min));
				if (range.max !== "") num = Math.min(num, Number(range.max));
				range.value = String(num);
				text.value = range.value || "";
				range.dispatchEvent(new Event("input", { bubbles: true }));
				range.dispatchEvent(new Event("change", { bubbles: true }));
			};

			range.addEventListener("input", syncText);
			range.addEventListener("change", syncText);
			text.addEventListener("input", syncRange);
			text.addEventListener("change", syncRange);

			var cluster = this.ensureForgeActionCluster(row);
			if (!text.parentNode || text.parentNode !== row) {
				row.insertBefore(text, cluster);
			}
		}
	},

	enhanceForgeTitleActions: function (host) {
		var titleField = host.querySelector("#title, #card_title, #card-title, #title-descriptor, [name='title'], [name='card_title']");
		if (!titleField || titleField.dataset.forgeTitleActionBound === "1") return;
		titleField.dataset.forgeTitleActionBound = "1";

		var row = this.findForgeControlRow(titleField);
		if (!row) return;
		row.classList.add("forge-control-grid");
		this.wrapForgeFieldMain(titleField);

		var cluster = this.ensureForgeActionCluster(row);
		var generateButton = this.makeForgeInlineIconButton("forge-inline-generate-title", "Generate Title", "sparks", function () {
			return this.GenerateTitle(titleField);
		});
		cluster.appendChild(generateButton);
	},

	enhanceForgeSeedActions: function (host) {
		var seedField = host.querySelector("#seed_value, #seed-value, #seed-input, [name='seed_value']");
		if (!seedField || seedField.dataset.forgeSeedActionBound === "1") return;
		seedField.dataset.forgeSeedActionBound = "1";

		var row = this.findForgeControlRow(seedField);
		if (!row) return;

		if (seedField.type === "range") {
			row.classList.add("forge-range-grid");
		} else {
			row.classList.add("forge-control-grid");
			this.wrapForgeFieldMain(seedField);
		}

		var cluster = this.ensureForgeActionCluster(row);
		var seedButton = this.makeForgeInlineIconButton("forge-inline-seed-lock", "Toggle Seed Lock", "lock", function () {
			var hidden = document.getElementById("seed-randomize-hidden");
			var checked = hidden ? hidden.value !== "1" : false;
			return this.ToggleRandom({ checked: checked });
		});
		cluster.appendChild(seedButton);
	},

	enhanceForgePromptActions: function () {
		var promptActions = document.querySelector(".prompt-top__right");
		if (!promptActions) return;

		var oldButtons = promptActions.querySelectorAll("[data-action='generate-prompt'], [data-action='clear-prompt']");
		for (var ob = 0; ob < oldButtons.length; ob++) {
			var oldBtn = oldButtons[ob];
			if (!oldBtn) continue;
			if (oldBtn.id === "forge-prompt-generate") continue;
			oldBtn.remove();
		}

		var generateButton = document.getElementById("forge-prompt-generate");
		if (!generateButton) {
			generateButton = document.createElement("button");
			generateButton.type = "button";
			generateButton.id = "forge-prompt-generate";
			generateButton.className = "sprite-button prompt-action forge-inline-icon";
			generateButton.dataset.action = "generate-prompt";
			generateButton.title = "Generate Prompt";
			generateButton.setAttribute("aria-label", "Generate Prompt");
			generateButton.innerHTML = this.getForgeInlineIconMarkup("sparks");
			generateButton.addEventListener("click", (event) => {
				event.preventDefault();
				event.stopPropagation();
				return this.handleTemplateActionBarClick("generate-prompt");
			});
			promptActions.appendChild(generateButton);
		} else {
			generateButton.classList.add("forge-inline-icon");
			if (!generateButton.innerHTML || !generateButton.querySelector("svg")) {
				generateButton.innerHTML = this.getForgeInlineIconMarkup("sparks");
			}
			if (generateButton.parentNode !== promptActions) {
				promptActions.appendChild(generateButton);
			}
		}

		/*
		 * The Forge toolbar clear action is intentionally disabled here.
		 * The Forge prompt already renders a dedicated inline clear button inside
		 * the textarea input area, and generating the toolbar version causes
		 * duplicate clear controls in the UI.
		 *
		 * If this behavior needs to be restored later, uncomment the block below.
		 */
		/*
		var clearButton = document.getElementById("forge-prompt-clear");
		if (!clearButton) {
			clearButton = document.createElement("button");
			clearButton.type = "button";
			clearButton.id = "forge-prompt-clear";
			clearButton.className = "sprite-button prompt-action forge-inline-icon";
			clearButton.dataset.action = "clear-prompt";
			clearButton.title = "Clear Prompt";
			clearButton.setAttribute("aria-label", "Clear Prompt");
			clearButton.innerHTML = this.getForgeInlineIconMarkup("xmark");
			clearButton.addEventListener("click", (event) => {
				event.preventDefault();
				event.stopPropagation();
				return this.ClearPrompt(clearButton);
			});
			promptActions.appendChild(clearButton);
		} else {
			clearButton.classList.add("forge-inline-icon");
			if (!clearButton.innerHTML || !clearButton.querySelector("svg")) {
				clearButton.innerHTML = this.getForgeInlineIconMarkup("xmark");
			}
			if (clearButton.parentNode !== promptActions) {
				promptActions.appendChild(clearButton);
			}
		}
		*/
	},


	getCurrentPanelConfig: function () {
		var forgeUI = this.getForgeUIConfig(this.gCinter && this.gCinter.gCurrentTemplateName) || {};
		return forgeUI && forgeUI.panel && typeof forgeUI.panel === "object" ? forgeUI.panel : {};
	},

	isPromptTitleModeActive: function () {
		var panelCfg = this.getCurrentPanelConfig ? (this.getCurrentPanelConfig() || {}) : {};
		var forgeUI = this.getForgeUIConfig ? (this.getForgeUIConfig(this.gCinter && this.gCinter.gCurrentTemplateName) || {}) : {};
		var promptCfg = forgeUI && forgeUI.promptPanel && typeof forgeUI.promptPanel === "object" ? forgeUI.promptPanel : {};
		return panelCfg.promptTitleMode === true || String(promptCfg.mode || "").toLowerCase() === "title";
	},
	updateStaticForgeUIForTemplate: function () {
		var templateName = this.gCinter && this.gCinter.gCurrentTemplateName;
		var forgeCfg = this.getForgeUIConfig(templateName) || {};
		var panelCfg = forgeCfg.panel && typeof forgeCfg.panel === "object" ? forgeCfg.panel : {};
		var promptCfg = forgeCfg.promptPanel && typeof forgeCfg.promptPanel === "object" ? forgeCfg.promptPanel : {};

		var sourcePanel = document.getElementById("forge-panel-drop-uploader");
		if (sourcePanel) {
			var hideSource = panelCfg.hideSourceImagePanel === true || forgeCfg.sourceImagePanel === false;
			sourcePanel.style.display = hideSource ? "none" : "";
			sourcePanel.hidden = hideSource;
			sourcePanel.setAttribute("aria-hidden", hideSource ? "true" : "false");
		}

		var promptTitleMode = this.isPromptTitleModeActive ? this.isPromptTitleModeActive() : (panelCfg.promptTitleMode === true || String(promptCfg.mode || "").toLowerCase() === "title");
		var promptLabel = document.querySelector('.prompt-top__left label[for="prompt-textarea-input"]');
		if (promptLabel) {
			promptLabel.textContent = promptTitleMode ? "Title:" : "Prompt:";
		}

		var promptActions = document.querySelector(".prompt-top__right");
		if (promptActions) {
			var hidePromptActions = panelCfg.hidePromptActions === true || promptCfg.actions === false;
			promptActions.style.display = hidePromptActions ? "none" : "";
			promptActions.hidden = hidePromptActions;
			promptActions.setAttribute("aria-hidden", hidePromptActions ? "true" : "false");
		}

		var promptField = document.getElementById("prompt-textarea-input");
		var currentCard = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
		var metadata = currentCard && currentCard.metadata ? currentCard.metadata : null;
		if (promptField && metadata && promptTitleMode) {
			if (!promptField.__forgeTitleModeCommitBound) {
				var self = this;
				var commitTitleModeValue = function () {
					// This listener can survive template/session switches because the main
					// textarea is shared.  Only treat it as Title while the active plugin
					// explicitly declares prompt-title mode.
					if (self.isPromptTitleModeActive && !self.isPromptTitleModeActive()) return true;
					var card = self.ensureDraftControlCard();
					card.metadata = card.metadata || {};
					var value = String(promptField.value || "");
					card.metadata.card_title = value;
					card.metadata.title = value;
					card.json_string = JSON.stringify(card.metadata || {});

					// Keep mirror fields current without dispatching input/change back into Forge.
					// Commit owns the single preview refresh; typing remains cheap and inert.
					self.setFieldValueNoEvent(document.getElementById("card-title"), value);
					self.setFieldValueNoEvent(document.getElementById("title"), value);
					self.setFieldValueNoEvent(document.getElementById("title-descriptor"), value);
					return self.queueDraftPreviewRefresh(0);
				};
				promptField.addEventListener("change", commitTitleModeValue);
				promptField.addEventListener("blur", commitTitleModeValue);
				promptField.__forgeTitleModeCommitBound = true;
			}
			promptField.value = String(metadata.card_title || metadata.title || "");
		}
	},


	/*
	Renders the Forge properties panel for the current draft/selected card.

	Forge resolves the template-card bundle, asks the host plugin to prepare or
	replace CinterUI when appropriate, binds the panel to the card metadata, and then
	lets plugin-specific applyPanelChange handlers own mode-specific behavior.
	*/
	/*
	 * Display the assets owned by the active Experience Card, not its artwork.
	 * The plugin's GetCardAssetsForSave is the same authoritative definition
	 * consumed by SaveCurrentCardToCollection. Do not mutate plugin metadata
	 * here: removal requires a plugin-aware persistent edit operation.
	 */
	/**
	 * Experience Card payload entries are card-owned metadata, not UI state.
	 * Keep their save definitions separate from template-owned generated assets.
	 */
	GetExperiencePayloadAssets: function (card) {
		var plugin = this.GetCurrentTemplatePluginForSave();
		return plugin && typeof plugin.GetPayloadAssets === "function"
			? plugin.GetPayloadAssets(card)
			: [];
	},

	/**
	 * Add the selected Collection card as a real JPEG payload asset.
	 * Validate that its source is retrievable before mutating the active card.
	 */

	/** Accept only asset selections from the currently mounted Creative Suite iframe. */
	HandleCreativeSuiteMessage: async function (event) {
		if (!this._templateStageIframe || event.source !== this._templateStageIframe.contentWindow) return;
		if (event.origin !== window.location.origin) return;
		var message = event.data;
		if (!message || message.type !== "cinterforge:creative-suite:add-asset") return;
		var frame = this._templateStageIframe;
		var reply = { type: "cinterforge:creative-suite:add-result", requestId: message.requestId, ok: false };
		try {
			var card = this.gCinter && this.gCinter.gCurrentControlCard;
			if (!card) throw new Error("No active card");
			var plugin = this.GetCurrentTemplatePluginForSave();
			if (!plugin || typeof plugin.AddDataSourceAsset !== "function") {
				throw new Error("Registered template plugin does not support adding data sources");
			}
			await plugin.AddDataSourceAsset(this, card, message.asset || {});
			this.controlCardDirty = true;
			this.refreshExperiencePayloadPanel(card);
			reply.ok = true;
		} catch (error) {
			reply.error = error.message;
			console.error('[Forge] Creative Suite Add failed', error);
		}
		if (frame.isConnected) frame.contentWindow.postMessage(reply, window.location.origin);
	},

	/** Creative Suite owns installation status and native editor launching. */
	GetExperienceAssetEditors: async function (asset) {
		var plugin = this.GetCurrentTemplatePluginForSave();
		if (!plugin || typeof plugin.GetCompatibleEditors !== "function") {
			throw new Error("Template plugin does not support editor discovery");
		}
		return plugin.GetCompatibleEditors(asset);
	},

	EditExperienceAssetIn: async function (asset, editor) {
		var plugin = this.GetCurrentTemplatePluginForSave();
		if (!plugin || typeof plugin.EditCardAssetIn !== "function") {
			throw new Error("Template plugin does not support external editing");
		}
		return plugin.EditCardAssetIn(asset, editor, this);
	},

	RemoveExperiencePayloadAsset: function (asset, card) {
		var plugin = this.GetCurrentTemplatePluginForSave();
		if (!plugin || typeof plugin.RemovePayloadAsset !== "function") {
			throw new Error("Template plugin does not support payload removal");
		}
		var removed = plugin.RemovePayloadAsset(asset, card, this);
		if (removed) {
			this.controlCardDirty = true;
			this.refreshExperiencePayloadPanel(card);
		}
		return removed;
	},

	RenderLibraryModelPicker: function (card, plugin) {
		var host = document.getElementById("forge-library-model-picker");
		if (!host) return;
		host.replaceChildren();
		var cinter = this.gCinter;
		var access = cinter && (cinter.gDesktopDevelopmentAccess === true ||
			(cinter.gDesktopEntitlements && (cinter.gDesktopEntitlements.has("voxel") || cinter.gDesktopEntitlements.has("converter") || cinter.gDesktopEntitlements.has("media"))));
		host.hidden = !(card && window.CINTERFORGE_DESKTOP_HOST === true && access && plugin &&
			typeof plugin.ListLibraryModels === "function" && typeof plugin.AddLibraryModel === "function");
		if (host.hidden) return;
		var open = document.createElement("button");
		open.type = "button";
		open.textContent = "Add 3D Asset…";
		var status = document.createElement("p");
		status.setAttribute("role", "status");
		var controls = document.createElement("div");
		host.append(open, controls, status);
		var self = this;
		var active = function () { return host.contains(open) && cinter.gCurrentControlCard === card; };
		open.onclick = async function () {
			open.disabled = true;
			controls.replaceChildren();
			status.textContent = "Reading the native Assets library…";
			try {
				var models = await plugin.ListLibraryModels();
				if (!active()) return;
				if (!models.length) { status.textContent = "Import a 3D model in Media or Voxel first."; return; }
				var select = document.createElement("select");
				select.setAttribute("aria-label", "Imported 3D asset");
				var placeholder = new Option("Choose imported asset", "");
				select.append(placeholder);
				for (var model of models) {
					select.append(new Option(model.name + " · " + model.uci, model.uci));
				}
				var add = document.createElement("button");
				add.type = "button"; add.textContent = "Add to Payload"; add.disabled = true;
				select.onchange = function () { add.disabled = !select.value; };
				add.onclick = async function () {
					if (!active() || !select.value) return;
					if (!window.confirm("Embed this model in the portable Card? Only include models you have permission to redistribute.")) return;
					select.disabled = add.disabled = open.disabled = true;
					status.textContent = "Reading and verifying model bytes…";
					try {
						await plugin.AddLibraryModel(self, card, select.value, active);
						if (!active()) return;
						self.controlCardDirty = true;
						self.refreshExperiencePayloadPanel(card);
					} catch (error) {
						if (active()) status.textContent = error.message;
					} finally {
						select.disabled = open.disabled = false;
						add.disabled = !select.value;
					}
				};
				controls.append(select, add);
				status.textContent = "Select a self-contained GLB from your imported Assets.";
			} catch (error) { if (active()) status.textContent = error.message; }
			finally { open.disabled = false; }
		};
	},

	refreshExperiencePayloadPanel: function (card) {
		var panel = document.getElementById("forge-experience-payload-panel");
		var list = document.getElementById("forge-experience-payload-list");
		var count = document.getElementById("forge-experience-payload-count");
		if (!panel || !list || !count) return;

		var plugin = this.GetCurrentTemplatePluginForSave();
		var supportsPayload = Boolean(plugin && typeof plugin.GetPayloadAssets === "function");
		panel.hidden = !supportsPayload;
		this.RenderLibraryModelPicker(card, supportsPayload ? plugin : null);
		if (!supportsPayload) {
			list.replaceChildren();
			count.textContent = "0";
			return;
		}

		// Only show authored payload entries. Save assets also include artwork.
		var assets;
		try {
			assets = plugin.GetPayloadAssets(card);
			if (!Array.isArray(assets)) {
				throw new Error("GetPayloadAssets must return an array");
			}
		} catch (error) {
			console.error("[Forge] Payload listing failed", error);
			list.textContent = "Unable to read card payload: " + error.message;
			return;
		}
		list.replaceChildren();
		count.textContent = String(assets.length);
		if (!assets.length) {
			var empty = document.createElement("p");
			empty.textContent = "No payload assets assigned.";
			list.appendChild(empty);
			return;
		}

		for (var index = 0; index < assets.length; index++) {
			var asset = assets[index] || {};
			var row = document.createElement("div");
			row.setAttribute("role", "listitem");
			row.className = "forge-payload-asset";
			var label = document.createElement("span");
			label.textContent = String(asset.path || asset.name || asset.id || asset.url || "Asset " + (index + 1));
			label.title = label.textContent;
			row.appendChild(label);

			// Asset operations are owned by the template plugin. Never delete an
			// entry from the DOM alone: that would leave the saved JPEG unchanged.
			var menu = document.createElement("details");
			menu.className = "forge-payload-asset-menu";
			var toggle = document.createElement("summary");
			toggle.textContent = "⋯";
			toggle.setAttribute("aria-label", "Actions for " + label.textContent);
			menu.appendChild(toggle);

			// Present compatible editors as actual selectable menu items. A prompt
			// cannot represent unavailable editors as disabled choices.
			var edit = document.createElement("button");
			edit.type = "button";
			edit.textContent = "Edit In…";
			var canEdit = Boolean(plugin &&
				typeof plugin.EditCardAssetIn === "function" &&
				(typeof plugin.GetCompatibleEditors === "function" ||
					typeof plugin.GetCompatibleAssetEditors === "function"));
			edit.disabled = !canEdit;
			edit.title = canEdit ? "Show compatible editors" : "No editor integration is available for this template.";
			menu.appendChild(edit);

			var editorChoices = document.createElement("div");
			editorChoices.className = "forge-payload-editor-choices";
			editorChoices.hidden = true;
			menu.appendChild(editorChoices);

			if (canEdit) {
				edit.addEventListener("click", (function (assetDefinition, choices, actionMenu) {
					return async function () {
						if (!choices.hidden) {
							choices.hidden = true;
							return;
						}
						choices.replaceChildren();
						try {
							var discoverEditors = plugin.GetCompatibleEditors || plugin.GetCompatibleAssetEditors;
							var editors = await discoverEditors.call(plugin, assetDefinition);
							if (!Array.isArray(editors)) {
								throw new Error("Editor discovery returned an invalid result");
							}
							if (!editors.length) {
								var message = document.createElement("span");
								message.textContent = "No compatible editors";
								choices.appendChild(message);
							}
							for (var editor of editors) {
								if (!editor || !editor.name) continue;
								var option = document.createElement("button");
								option.type = "button";
								option.textContent = editor.name + (editor.installed === true ? "" : " (not installed)");
								option.disabled = editor.installed !== true;
								if (!option.disabled) {
									option.addEventListener("click", (function (selectedEditor) {
										return async function () {
											try {
												await plugin.EditCardAssetIn(assetDefinition, selectedEditor, this);
												choices.hidden = true;
												actionMenu.open = false;
											} catch (error) {
												console.error("[Forge] Edit In failed", error);
												window.alert("Could not open editor: " + error.message);
											}
										}.bind(this);
									})(editor));
								}
								choices.appendChild(option);
							}
						} catch (error) {
							console.error("[Forge] Compatible editor lookup failed", error);
							var failure = document.createElement("span");
							failure.textContent = "Unable to load editors: " + error.message;
							choices.appendChild(failure);
						}
						choices.hidden = false;
					};
				})(asset, editorChoices, menu).bind(this));
			}

			var remove = document.createElement("button");
			remove.type = "button";
			remove.textContent = "Remove…";
			var isCollectionPayload = this.GetExperiencePayloadAssets(card).some(function (entry) {
				return entry.id === asset.id && entry.path === asset.path;
			});
			remove.disabled = !(isCollectionPayload || (plugin && typeof plugin.RemoveCardAsset === "function"));
			remove.title = remove.disabled ? "This template does not support removing this asset." : "Remove from card payload";
			if (!remove.disabled) {
				remove.addEventListener("click", (function (assetDefinition) {
					return async function () {
						var name = String(assetDefinition.path || assetDefinition.name || assetDefinition.id || "this asset");
						if (!window.confirm("Remove " + name + " from this card's payload?")) return;
						try {
							var isOwnedPayload = this.GetExperiencePayloadAssets(card).some(function (entry) {
								return entry.id === assetDefinition.id && entry.path === assetDefinition.path;
							});
							var removed = isOwnedPayload
								? this.RemoveExperiencePayloadAsset(assetDefinition, card)
								: await plugin.RemoveCardAsset(assetDefinition, metadata, card);
							if (removed === false) {
								throw new Error("The template rejected removal of this asset.");
							}

							// Removal changes the card's saved payload, not just its UI.
							// Keep the live card metadata and dirty state in sync with Save.
							if (card) {
								card.json_string = JSON.stringify(card.metadata || {});
							}
							this.controlCardDirty = true;
							this.refreshExperiencePayloadPanel(card);
						} catch (error) {
							console.error("[Forge] Payload removal failed", error);
							window.alert("Could not remove payload asset: " + error.message);
						}
					}.bind(this);
				}).call(this, asset));
			}
			menu.appendChild(remove);
			row.appendChild(menu);
			list.appendChild(row);
		}
	},

	renderPanelForCard: async function (card) {
		if (!this._controlsHost || !this.panelRenderer) return;

		var currentCard = card || this.ensureDraftControlCard();
		if (!currentCard.metadata || typeof currentCard.metadata !== "object") currentCard.metadata = {};

		var requestId = ++this._panelRenderRequestId;
		// Forge's selected template is authoritative. A Collection card's metadata must not
		// decide which plugin JS or generative_models.json this render uses.
		var templateId = String(this.gCinter.gCurrentTemplateName || currentCard.metadata.template_name || currentCard.metadata.template || currentCard.metadata.template_id || currentCard.metadata.templateId || "").trim();
		if (templateId) {
			this.gCinter.gCurrentTemplateName = templateId;
			currentCard.metadata.template_name = templateId;
			currentCard.metadata.template = templateId;
			currentCard.metadata.template_id = templateId;
			currentCard.metadata.templateId = templateId;
		}

		await this.ensureTemplateHostPluginLoaded(templateId);
		if (requestId !== this._panelRenderRequestId) return;
		await this.ensureTemplateForgeStyles(templateId);
		if (requestId !== this._panelRenderRequestId) return;
		this.renderTemplateActionBar();
		this.updateStaticForgeUIForTemplate();

		var templateJson = await this.fetchTemplateJson(templateId, currentCard);
		if (requestId !== this._panelRenderRequestId) return;
		if (!templateJson) { this.renderEmptyPanel(); return; }

		var hostConfig = this.getTemplateHostConfig(templateId);
		if (hostConfig && typeof hostConfig.prepareCinterUI === "function") {
			try {
				await hostConfig.prepareCinterUI(currentCard.metadata, this);
			} catch (error) {
				console.error("[Forge][FATAL] prepareCinterUI failed", error);
				throw error;
			}
			if (requestId !== this._panelRenderRequestId) return;
		}

		templateJson = await this.ensureTemplateCinterUISources(templateId, templateJson);
		if (requestId !== this._panelRenderRequestId) return;

		var panelTemplateJson = this.buildForgePanelTemplateJson(templateJson);

		var resolvedValues = this.gCinter.controlCardIO.BuildPanelValuesForTemplate(panelTemplateJson, currentCard.metadata, this.dataBinder);
		if (this.dataBinder) {
			this.dataBinder.setPayload(currentCard.metadata);
			this.dataBinder.setSchema(panelTemplateJson);
			Object.assign(currentCard.metadata, this.dataBinder.getUIValues(), resolvedValues);
		} else {
			Object.assign(currentCard.metadata, resolvedValues);
		}
		currentCard.metadata = this.gCinter.controlCardIO.NormalizeLegacyCardMetadata(currentCard.metadata, {});
		currentCard.json_string = JSON.stringify(currentCard.metadata || {});

		this.panelRenderer.setHost(this._controlsHost);
		// Bind PanelRenderer directly to the live card metadata. Do not hand it a
		// clone; clones desync the main prompt, property panel, render, and save.
		this.panelRenderer.setValues(currentCard.metadata);
		this.panelRenderer.hydrateDefaults(panelTemplateJson);
		this.panelRenderer.setSchema(panelTemplateJson);
		this.panelRenderer.render();
		this.hideForgeHiddenPanelSections();
		this.enhanceForgeInlineControls();
		this.gCinter.controlCardIO.HydrateRenderedControlsFromPayload(this._controlsHost, currentCard.metadata, this.panelRenderer, this.dataBinder);
		this.enhanceForgeInlineControls();
		this.hideForgeHiddenPanelSections();
		this.enhanceForgeInlineControls();
		this.updateStaticForgeUIForTemplate();
		this.bindSaveMenuInteractions();
        this.updateNativeModelOptions();

		// The selected card can change without remounting Forge. Refresh the
		// payload after the template has prepared its live asset definitions.
		this.refreshExperiencePayloadPanel(currentCard);
		this.updateForgeCollectionBrowserAction();

		var self = this;
		requestAnimationFrame(function () {
			self.SyncHiddenGenerateFields(document);
			self.refreshSourceImagePreviewFromState();
			if (!self._suppressPanelAutoPreview) self.UpdateGenViewers();
			else console.log("[Forge] panel auto preview suppressed during Forge enter");
		});
	},

	onMetaChanged: function (eventInfo) {
		var currentCard = this.ensureDraftControlCard();
		if (!currentCard.metadata || typeof currentCard.metadata !== "object") currentCard.metadata = {};

		function getEventType(info) {
			return String((info && (info.eventType || info.type || (info.event && info.event.type))) || "").toLowerCase();
		}

		function isLiveEdit(info) {
			var type = getEventType(info);
			return type === "input" || type === "paste" || type === "keyup" || type === "keydown";
		}

		// Live typing/paste must not update metadata or render.
		// Commit events fall through the exact same generic path for every field.
		if (isLiveEdit(eventInfo)) return false;

		var eventId = String(eventInfo && eventInfo.id || "");
		var eventValue = String(eventInfo && eventInfo.value || "").trim();

		// Model and style controls are declarative projections of CinterSteam data.
		// Handle them here from the exact committed row and do not send them through
		// the template plugin's generic metadata mutator.
		if (eventId === "model-select" || eventId === "model_preset" || eventId === "model-preset") {
			var modelRows = this.gCinter && this.gCinter.cinteruiSources ? this.gCinter.cinteruiSources.generative_models : null;
			var selectedModel = this.getSelectableForgeMenuRows(modelRows).find(function (row) {
				return String(row.value || row.id || "") === eventValue;
			});
			if (!selectedModel) throw new Error("Selected Forge model is not present in the committed CinterSteam menu: " + eventValue);
			this.applyForgeModelSelection(currentCard, selectedModel);
			this.setLegacyVisibleFieldValue("model-select", eventValue);
			return this.loadForgeStyleMenu(selectedModel, true).then((styles) => {
				this.normalizeForgeStyleSelection(currentCard, styles);
				currentCard.json_string = JSON.stringify(currentCard.metadata || {});
				this.refreshForgeSelectControl("style_presets", currentCard.metadata.style_preset);
				this.SyncHiddenGenerateFields(document);
				return this.queueDraftPreviewRefresh(0);
			});
		}

		if (eventId === "style-select" || eventId === "style_preset" || eventId === "style-preset") {
			var styleRows = this.gCinter && this.gCinter.cinteruiSources ? this.gCinter.cinteruiSources.style_presets : null;
			var selectedStyle = this.getSelectableForgeMenuRows(styleRows).find(function (row) {
				return String(row.value || row.id || "") === eventValue;
			});
			if (!selectedStyle) throw new Error("Selected Forge style is not present in the committed CinterSteam menu: " + eventValue);
			this.applyForgeStyleSelection(currentCard, selectedStyle);
			currentCard.json_string = JSON.stringify(currentCard.metadata || {});
			this.SyncHiddenGenerateFields(document);
			return this.queueDraftPreviewRefresh(0);
		}

		this.gCinter.controlCardIO.ApplyPanelChangeToMetadata(currentCard.metadata, eventInfo);

		/*
		Template-owned controls may have a storage/display contract that generic
		metadata assignment cannot know.  Always give the active template plugin
		the committed change after the generic field is recorded.  CraftMaster, for
		example, must translate the visible World/Dimension controls into its
		canonical craftmaster_world_name/craftmaster_dimension fields and update
		the native selection before preview or generation.
		*/
		var activePlugin = this.GetCurrentTemplatePlugin ? this.GetCurrentTemplatePlugin() : null;
		if (activePlugin && typeof activePlugin.ApplyPanelChange === "function") {
			var pluginMetadata = activePlugin.ApplyPanelChange(eventInfo, currentCard.metadata, this);
			if (pluginMetadata && typeof pluginMetadata === "object") {
				currentCard.metadata = pluginMetadata;
			}
		}

		if (eventId === "prompt" || eventId === "prompt_text") {
			this.setLegacyVisibleFieldValue("prompt-textarea-input", eventValue);
		}
		if (eventId === "title" || eventId === "card_title") {
			this.setLegacyVisibleFieldValue("title-descriptor", eventValue);
		}
		if (eventId === "avoid_prompt" || eventId === "negative_prompt") {
			this.setLegacyVisibleFieldValue("avoid-text-input", eventValue);
		}

		currentCard.json_string = JSON.stringify(currentCard.metadata || {});
		this.SyncHiddenGenerateFields(document);

		// Every committed panel field can affect a text binding, row width, ellipsis,
		// or plugin-derived value. Re-render from scratch after every commit.
		return this.queueDraftPreviewRefresh(0);
	},

	onPanelAction: function (eventInfo) {
		var actionId = String(
			(eventInfo && eventInfo.ctrl && (eventInfo.ctrl.action || eventInfo.ctrl.id)) ||
			(eventInfo && eventInfo.id) ||
			""
		).trim().toLowerCase();

		if (actionId === "generate-title" || actionId === "title-generate") {
			return this.GenerateTitle(eventInfo.element);
		}
		if (actionId === "generate-prompt" || actionId === "prompt-generate") {
			return this.GenerateRandomPrompt(eventInfo.element);
		}
		if (actionId === "clear-prompt") {
			return this.ClearPrompt(eventInfo.element);
		}

		console.log("[Forge] action:", actionId, eventInfo);
		return false;
	},

	bindCollectionBrowserDialog: function () {
		var ws = document.getElementById("forge-wrapper");
		if (!ws) return;
		if (typeof CollectionBrowser !== "function") return;
		if (this.collectionBrowser) {
			this.collectionBrowser.bind();
			if (this.collectionBrowser.applyButton) {
				this.updateForgeCollectionBrowserAction();
			}
			return;
		}

		this.collectionBrowser = new CollectionBrowser({
			workspace: "forge",
			workspaceRoot: ws,
			cinter: this.gCinter,
			viewerServiceBase: this.viewerServiceBase,
			selectors: {
				dialog: '#CollectionBrowser, [data-component="collection-browser"]',
				openButton: '[data-forge-open-collection-browser][data-collection-browser-open]',
				closeButton: '[data-collection-browser-close]',
				applyButton: '[data-collection-browser-apply]'
			},
			getTemplateList: () => {
				if (this.gCinter && typeof this.gCinter.GetTemplatePluginsForWorkspace === "function") {
					return this.gCinter.GetTemplatePluginsForWorkspace("forge");
				}
				return (this.gCinter && Array.isArray(this.gCinter.gTemplateList)) ? this.gCinter.gTemplateList : [];
			},
			fetchTemplateJson: (templateId) => this.fetchTemplateJsonForBrowser(templateId),
			buildAssetRows: (card) => this.buildCollectionBrowserAssetRows(card),
			resolveSelectOptions: (source, ctrl, values, schema) => {
				var runtimeSource = this.gCinter && this.gCinter.cinteruiSources && this.gCinter.cinteruiSources[source];
				if (Array.isArray(runtimeSource)) return runtimeSource;
				var schemaSource = schema && schema.cinterui && schema.cinterui.sources && schema.cinterui.sources[source];
				if (Array.isArray(schemaSource)) return schemaSource;
				return [];
			},
			onApplyCard: (cardData) => this.applyCollectionBrowserCard(cardData)
		});
		this.collectionBrowser.bind();
		// The opening control determines the Collection action. The template plugin
		// owns the meaning of that action; Forge only forwards the context.
		ws.querySelectorAll('[data-collection-browser-open]').forEach((button) => {
			if (button.__forgeCollectionContextBound) return;
			button.__forgeCollectionContextBound = true;
			button.addEventListener('click', () => {
				this._collectionSelectionContext = button.getAttribute('data-collection-target') || 'canvas';
				this.updateForgeCollectionBrowserAction();
			}, true);
		});

		this.updateForgeCollectionBrowserAction();
	},


	updateForgeCollectionBrowserAction: function () {
		if (!this.collectionBrowser || !this.collectionBrowser.applyButton) return;
		var plugin = this.GetCurrentTemplatePlugin();
		var action = plugin && typeof plugin.GetCollectionAction === "function"
			? plugin.GetCollectionAction(this._collectionSelectionContext || "canvas") : null;
		this.collectionBrowser.applyButton.textContent = action === "thumbnail"
			? "Set Thumbnail" : action === "payload" ? "Add to Payload" : "Load Into Forge";
	},

	fetchTemplateJsonForBrowser: function (templateId) {
		return this.fetchTemplateJson(templateId, null);
	},

	applyCollectionBrowserCard: async function (cardData) {
		if (!cardData) return;
		var collectionPlugin = this.GetCurrentTemplatePlugin();
		var collectionAction = collectionPlugin && typeof collectionPlugin.GetCollectionAction === "function"
			? collectionPlugin.GetCollectionAction(this._collectionSelectionContext || "canvas") : null;
		if (collectionAction === "thumbnail") {
			var thumbnailCard = this.gCinter && this.gCinter.gCurrentControlCard;
			if (!thumbnailCard) throw new Error("No active card for thumbnail selection");
			var changed = collectionPlugin.SetThumbnailFromCollection(this, cardData, thumbnailCard);
			if (changed) {
				this.controlCardDirty = true;
				this.refreshSourceImagePreviewFromState();
			}
			return changed;
		}
		if (collectionAction === "payload") {
			var plugin = collectionPlugin;
			try {
				var currentCard = this.gCinter.gCurrentControlCard;
				if (!plugin || typeof plugin.AddCardAssetFromCollection !== "function") {
					throw new Error("The registered template plugin does not support collection payloads");
				}
				var result = await plugin.AddCardAssetFromCollection(this, cardData, currentCard);
				if (result === false) throw new Error("The template rejected the selected asset.");
				if (currentCard) {
					currentCard.json_string = JSON.stringify(currentCard.metadata || {});
				}
				this.controlCardDirty = true;
				this.refreshExperiencePayloadPanel(currentCard);
				return true;
			} catch (error) {
				console.error("[Forge] Collection asset addition failed", error);
				window.alert("Could not add asset to payload: " + error.message);
				return false;
			}
		}
		var metadata = cardData && cardData.metadata && typeof cardData.metadata === "object" ? cardData.metadata : {};
		var uciString = String(metadata.uci || "").trim();
		if (!uciString) {
			this.gCinter.gCurrentControlCard = cardData;
			this.controlCardDirty = true;
			this.FillOptions();
			return;
		}

		try {
			var uci = new UCI(uciString);
			this.loadCardFromURL(uci.getURL(this.viewerServiceBase), 'browser');
		} catch (_) {
			this.gCinter.gCurrentControlCard = cardData;
			this.controlCardDirty = true;
			this.FillOptions();
		}
	},

	bindSourceCardPicker: function () {
		var ws = document.getElementById("forge-wrapper");
		if (!ws) return;
		if (typeof SourceCardPicker !== "function") return;
		if (this.sourceCardPicker) {
			this.sourceCardPicker.bind();
			return;
		}

		this.sourceCardPicker = new SourceCardPicker({
			workspace: "forge",
			workspaceRoot: ws,
			cinter: this.gCinter,
			initialScope: "control",
			onApplySelected: (entries) => this.commitSourceCardPickerSelection(entries)
		});
		this.sourceCardPicker.bind();
	},

	commitSourceCardPickerSelection: function (entries) {
		entries = Array.isArray(entries) ? entries.slice() : [];
		this.selectedSourceCards = entries;
		this.renderSourceCardPickerResults(entries);
		this.updateSourceCardPickerSummaryBadge(entries.length);
		this.applySourceCardSelectionToDraft(entries);

		try {
			document.dispatchEvent(new CustomEvent("forge:source-cards-selected", {
				detail: {
					source: "forge.source-card-picker",
					selectedEntries: entries,
					selectedCount: entries.length
				}
			}));
		} catch (_) { }

		if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") {
			this.gCinter.UpdateStatusBar("Added " + entries.length + " source card" + (entries.length === 1 ? "" : "s") + " to Forge.", {
				origin: "Forge.SourceCardPicker",
				state: "info"
			});
		}
	},

	getSourceCardEntryKind: function (entry) {
		entry = entry || {};
		var scope = String(entry.scope || "").toLowerCase();
		if (scope === "source-image") return "source-image";
		if (scope === "control") return "control";

		try {
			var parsed = new UCI(String(entry.uci || entry.base || ""));
			if (parsed && parsed.type_code === "SRCI") return "source-image";
			if (parsed && parsed.type_code === "CRTL") return "control";
		} catch (_) { }
		return scope || "source-card";
	},

	getFirstSelectedSourceImageEntry: function (entries) {
		entries = Array.isArray(entries) ? entries : [];
		for (var i = 0; i < entries.length; i++) {
			if (this.getSourceCardEntryKind(entries[i]) === "source-image") return entries[i];
		}
		return null;
	},

	applySourceCardSelectionToDraft: function (entries) {
		var card = this.ensureDraftControlCard ? this.ensureDraftControlCard() : null;
		var compactEntries = entries.map((entry) => this.compactSourceCardPickerEntry(entry));
		var controlCards = compactEntries.filter((entry) => entry.kind === "control");
		var sourceImageCards = compactEntries.filter((entry) => entry.kind === "source-image");

		if (card) {
			card.metadata = card.metadata || {};
			card.metadata.selected_source_cards = compactEntries;
			card.metadata.source_control_cards = controlCards;
			card.metadata.source_image_cards = sourceImageCards;
		}

		var sourceImage = this.getFirstSelectedSourceImageEntry(entries);
		if (sourceImage) {
			this.applySourceImageCardEntry(sourceImage, card);
		} else if (card) {
			try { card.json_string = JSON.stringify(card.metadata || {}); } catch (_) { }
		}

		this.SyncHiddenGenerateFields(document);
	},

	compactSourceCardPickerEntry: function (entry) {
		entry = entry || {};
		return {
			kind: this.getSourceCardEntryKind(entry),
			scope: entry.scope || "",
			parent: entry.parent || "",
			folder: entry.folder || "",
			file: entry.file || "",
			uci: entry.uci || entry.base || "",
			title: entry.title || entry.uci || entry.file || "",
			image_url: entry.imageUrl || entry.cardUrl || ""
		};
	},

	applySourceImageCardEntry: function (entry, card) {
		entry = entry || {};
		var uri = String(entry.uci || entry.base || entry.file || "").trim();
		var explicitUrl = String(entry.imageUrl || entry.cardUrl || "").trim();
		if (!uri) return false;

		var fields = [
			document.querySelector("#source-image-uri"),
			document.querySelector('[name="source_image_uri"]'),
			document.querySelector("#source-image-id, [name='source_image_id']")
		];
		for (var i = 0; i < fields.length; i++) {
			if (!fields[i]) continue;
			fields[i].value = uri;
			try {
				fields[i].dispatchEvent(new Event("input", { bubbles: true }));
				fields[i].dispatchEvent(new Event("change", { bubbles: true }));
			} catch (_) { }
		}

		if (card) {
			card.metadata = card.metadata || {};
			card.metadata.source_image_uri = uri;
			card.metadata.source_image_id = uri;
			card.metadata.source_image_url = explicitUrl;
			card.metadata.source_image_card = this.compactSourceCardPickerEntry(entry);
			card.source_image_uri = uri;
			card.source_image_id = uri;
			card.source_image_url = explicitUrl;
			try { card.json_string = JSON.stringify(card.metadata || {}); } catch (_) { }
		}

		this._sourceCardPickerAppliedSourceUri = uri;
		var root = this.getSourceImageUploaderRoot();
		if (root) {
			root.setAttribute("data-source-image-uri", uri);
			root.setAttribute("data-source-image-id", uri);
			root.setAttribute("data-source-card-picker-source-uri", uri);
		}
		this.setSourceImagePreview(uri, explicitUrl);
		return true;
	},

	renderSourceCardPickerResults: function (entries) {
		var host = this.getSourceImageResultHost();
		if (!host) return false;

		var existing = host.querySelectorAll("[data-forge-selected-source-card]");
		for (var i = 0; i < existing.length; i++) existing[i].remove();

		if (!entries.length) {
			host.removeAttribute("data-has-source-cards");
			return true;
		}

		for (var j = 0; j < entries.length; j++) {
			host.appendChild(this.createSourceCardPickerResultNode(entries[j]));
		}
		host.style.display = "flex";
		host.setAttribute("data-has-source-cards", "true");
		return true;
	},

	updateSourceCardPickerSummaryBadge: function (count) {
		count = Number(count) || 0;
		var badge = document.querySelector("[data-source-card-summary-badge]");
		if (!badge) return;
		badge.textContent = String(count);
		badge.hidden = count < 1;
		badge.setAttribute("aria-hidden", count < 1 ? "true" : "false");
		badge.setAttribute("data-count", String(count));
	},

	createSourceCardPickerResultNode: function (entry) {
		entry = entry || {};
		var node = document.createElement("div");
		node.className = "forge-source-card-result";
		node.setAttribute("data-forge-selected-source-card", "");
		node.setAttribute("data-source-card-kind", this.getSourceCardEntryKind(entry));
		node.setAttribute("data-source-card-uci", entry.uci || entry.base || "");

		if (entry.imageUrl || entry.cardUrl) {
			var img = document.createElement("img");
			img.alt = entry.title || entry.uci || "Selected source card";
			img.src = entry.imageUrl || entry.cardUrl;
			node.appendChild(img);
		}

		var body = document.createElement("div");
		body.className = "forge-source-card-result__body";
		var title = document.createElement("div");
		title.className = "forge-source-card-result__title";
		title.textContent = entry.title || entry.uci || entry.file || "Source card";
		body.appendChild(title);

		var meta = document.createElement("div");
		meta.className = "forge-source-card-result__meta";
		meta.textContent = this.getSourceCardEntryKind(entry) + (entry.uci ? " - " + entry.uci : "");
		body.appendChild(meta);
		node.appendChild(body);

		var remove = document.createElement("button");
		remove.type = "button";
		remove.className = "forge-source-card-result__remove";
		remove.setAttribute("aria-label", "Remove selected card");
		remove.setAttribute("title", "Remove selected card");
		remove.innerHTML = this.getForgeInlineIconMarkup("xmark");
		remove.addEventListener("click", (event) => {
			try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
			this.removeSourceCardPickerEntry(entry);
		});
		node.appendChild(remove);
		return node;
	},

	removeSourceCardPickerEntry: function (entry) {
		entry = entry || {};
		var targetUci = String(entry.uci || entry.base || "").trim();
		this.selectedSourceCards = (this.selectedSourceCards || []).filter(function (candidate) {
			return String((candidate && (candidate.uci || candidate.base)) || "").trim() !== targetUci;
		});
		this.renderSourceCardPickerResults(this.selectedSourceCards);
		this.updateSourceCardPickerSummaryBadge(this.selectedSourceCards.length);
		this.applySourceCardSelectionToDraft(this.selectedSourceCards);
		if (this.sourceCardPicker && typeof this.sourceCardPicker.removeEntry === "function") {
			this.sourceCardPicker.removeEntry(entry);
		}
	},

	buildCollectionBrowserAssetRows: function (card) {
		if (!card) return [];

		function toSizeLabel(value) {
			if (value == null) return "";
			if (typeof Blob !== "undefined" && value instanceof Blob) return value.size + " bytes";
			if (value && typeof value.byteLength === "number") return value.byteLength + " bytes";
			if (typeof value === "string") return value.length + " chars";
			if (Array.isArray(value)) return value.length + " items";
			return "";
		}

		var rows = [];
		if (card.json_string) rows.push({ name: "json_string", detail: toSizeLabel(card.json_string) });
		if (card.art_original) rows.push({ name: "art_original", detail: toSizeLabel(card.art_original) });
		if (card.source_image) rows.push({ name: "source_image", detail: toSizeLabel(card.source_image) });
		if (card.metadata) rows.push({ name: "metadata", detail: Object.keys(card.metadata).length + " keys" });

		var knownKeys = {
			json_string: true,
			art_original: true,
			source_image: true,
			metadata: true,
			dataUrl: true
		};

		for (var key in card) {
			if (!Object.prototype.hasOwnProperty.call(card, key)) continue;
			if (knownKeys[key]) continue;
			var value = card[key];
			if (value == null) continue;
			rows.push({ name: key, detail: toSizeLabel(value) });
		}

		return rows;
	},

	GetCurrentForgeSessionMode: function () {
		var session = this.gCinter && typeof this.gCinter.GetCurrentForgeSession === "function" ? this.gCinter.GetCurrentForgeSession() : null;
		return session && session.cardType ? String(session.cardType) : "";
	},

	IsCraftMasterForgeSession: function () {
		// Compatibility shim only. Forge no longer branches on CraftMaster.
		return false;
	},

	NormalizeForgeTemplateName: function (templateName) {
		var name = String(templateName || "").trim();
		if (name.indexOf("AICTRLCT") === 0) {
			name = "AICTRL" + name.substring(8);
		}
		return name;
	},

	GetTemplateKindForTemplateName: function (templateName) {
		var state = this.GetApplicationState();
		if (!state || typeof state.GetTemplateKindForTemplateName !== "function") {
			throw new Error("Forge session registry is unavailable for template classification");
		}
		return state.GetTemplateKindForTemplateName(this.NormalizeForgeTemplateName(templateName));
	},

	GetTemplateKindForCard: function (card) {
		card = card || (this.gCinter && this.gCinter.gCurrentControlCard) || null;
		var metadata = card && card.metadata && typeof card.metadata === "object" ? card.metadata : {};
		var state = this.GetApplicationState();
		if (card && state && typeof state.GetCardTypeForCard === "function") {
			return state.GetCardTypeForCard(card, "");
		}
		var templateName = metadata.template_name || metadata.template || metadata.template_id || metadata.templateId ||
			(card && (card.template_name || card.template || card.template_id || card.templateId)) ||
			(this.gCinter && this.gCinter.gCurrentTemplateName) || "";
		var templateKind = this.GetTemplateKindForTemplateName(templateName);
		if (templateKind) return templateKind;
		if (this.gCinter && typeof this.gCinter.GetCurrentForgeCardType === "function") return this.gCinter.GetCurrentForgeCardType(card);
		return "aictrl-full";
	},

	GetCollectionSelectedCardForKind: function (kind) {
		var state = this.GetApplicationState();
		if (!state) return null;
		return state.getSelectedCard(kind || state.getCurrentCardType(this.gCinter && this.gCinter.gCurrentControlCard));
	},

	GetCurrentForgeTemplateKind: function () {
		var session = this.gCinter && typeof this.gCinter.GetCurrentForgeSession === "function" ? this.gCinter.GetCurrentForgeSession() : null;
		if (session && session.cardType) return String(session.cardType);
		return this.GetTemplateKindForCard(this.gCinter && this.gCinter.gCurrentControlCard);
	},

	GetDefaultTemplateNameForKind: function (kind) {
		var state = this.GetApplicationState();
		if (!state || typeof state.GetDefaultTemplateForType !== "function") {
			throw new Error("Forge session registry is unavailable for default template selection");
		}
		return state.GetDefaultTemplateForType(kind);
	},

	GetLockedTemplateNameForCurrentSession: function () {
		var session = this.gCinter && typeof this.gCinter.GetCurrentForgeSession === "function" ? this.gCinter.GetCurrentForgeSession() : null;
		return session && session.templateName ? this.NormalizeForgeTemplateName(session.templateName) : "";
	},

	GetPreferredTemplateNameForCurrentSession: function (descriptors) {
		var kind = this.GetCurrentForgeTemplateKind();
		var card = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
		var metadata = card && card.metadata && typeof card.metadata === "object" ? card.metadata : {};
		var state = this.GetApplicationState();
		var collectionTemplates = state ? state.selectedTemplatesByType : null;
		var candidates = [
			this.GetLockedTemplateNameForCurrentSession(),
			collectionTemplates && collectionTemplates[kind],
			metadata.template_name,
			metadata.template,
			metadata.template_id,
			metadata.templateId,
			card && card.template_name,
			card && card.template,
			this.gCinter && this.gCinter.gCurrentTemplateName
		];

		function hasDescriptor(name) {
			name = String(name || "").trim();
			if (!name) return false;
			for (var i = 0; descriptors && i < descriptors.length; i++) {
				if (String(descriptors[i] && descriptors[i].templateName || "").trim() === name) return true;
			}
			return false;
		}

		for (var c = 0; c < candidates.length; c++) {
			var candidate = this.NormalizeForgeTemplateName(candidates[c]);
			if (!candidate) continue;
			if (this.GetTemplateKindForTemplateName(candidate) !== kind) continue;
			if (!descriptors || !descriptors.length || hasDescriptor(candidate)) return candidate;
		}

		if (descriptors && descriptors.length) {
			return String(descriptors[0] && descriptors[0].templateName || "").trim();
		}

		return this.GetDefaultTemplateNameForKind(kind);
	},

	ApplyForgeSessionTemplateLock: function () {
		var cinter = this.gCinter || window.Cinter || null;
		var session = cinter && typeof cinter.GetCurrentForgeSession === "function" ? cinter.GetCurrentForgeSession() : null;
		var card = session && session.card ? session.card : (cinter && cinter.gCurrentControlCard ? cinter.gCurrentControlCard : this.ensureDraftControlCard());
		if (!session && cinter && typeof cinter.BeginForgeSession === "function") {
			session = cinter.BeginForgeSession({ source: "forge-enter", card: card, locked: true });
			if (session && session.card) card = session.card;
		}

		var kind = session && session.cardType ? String(session.cardType) : this.GetTemplateKindForCard(card);
		var selectedTemplate = session && session.templateName ? session.templateName : "";
		if (cinter && typeof cinter.ResolveTemplateForForgeSession === "function") {
			selectedTemplate = cinter.ResolveTemplateForForgeSession(card, selectedTemplate);
		}
		if (!selectedTemplate) selectedTemplate = this.GetDefaultTemplateNameForKind(kind);

		if (cinter && typeof cinter.PrepareCardForForgeSession === "function") {
			cinter.PrepareCardForForgeSession(card, { cardType: kind, templateName: selectedTemplate });
		}
		if (cinter) {
			cinter.gCurrentControlCard = card;
			cinter.gCurrentTemplateName = selectedTemplate;
		}
		try { console.log("[Forge.Session] ApplyTemplateLock", { cardType: kind, templateName: selectedTemplate }); } catch (_) { }
		return selectedTemplate;
	},

	IsTemplateAllowedInCurrentForgeSession: function (templateName) {
		var kind = this.GetCurrentForgeTemplateKind();
		return this.GetTemplateKindForTemplateName(templateName) === kind;
	},

	GetTemplatePluginOptions: function (options) {
		if (!this.gCinter || typeof this.gCinter.GetTemplatePluginsForWorkspace !== "function") {
			return [];
		}

		var descriptors = this.gCinter.GetTemplatePluginsForWorkspace("forge") || [];
		var kind = this.GetCurrentForgeTemplateKind();
		var self = this;
		var filtered = descriptors.filter(function (descriptor) {
			return self.GetTemplateKindForTemplateName(descriptor && descriptor.templateName) === kind;
		});

		if (filtered.length || (options && options.noFallback === true)) return filtered;

		var fallbackName = this.GetDefaultTemplateNameForKind(kind);
		var descriptor = this.gCinter.GetTemplatePluginDescriptorByName
			? this.gCinter.GetTemplatePluginDescriptorByName(fallbackName, "forge")
			: null;
		return descriptor ? [descriptor] : [{
			templateName: fallbackName,
			label: fallbackName,
			description: fallbackName + " template",
			id: fallbackName
		}];
	},

	SyncTemplateDescriptorField: function (selectElement) {
		var select = selectElement || document.getElementById("template-select");
		var descriptorInput = document.getElementById("template-descriptor");
		if (!select || !descriptorInput) return;

		var option = select.options && select.selectedIndex >= 0
			? select.options[select.selectedIndex]
			: null;
		descriptorInput.value = option ? String(option.getAttribute("data-desc") || "") : "";
	},

	EnsureTemplatePluginOption: function (templateName) {
		var select = document.getElementById("template-select");
		if (!select) return null;

		var normalizedName = String(templateName || "").trim();
		if (!normalizedName) return null;

		var descriptor = this.gCinter && typeof this.gCinter.GetTemplatePluginDescriptorByName === "function"
			? this.gCinter.GetTemplatePluginDescriptorByName(normalizedName, "forge")
			: null;
		var canonicalName = descriptor && descriptor.templateName
			? String(descriptor.templateName).trim()
			: normalizedName;

		for (var i = 0; i < select.options.length; i++) {
			var optionValue = String(select.options[i].value || "").trim();
			if (optionValue === normalizedName || optionValue === canonicalName) {
				return select.options[i];
			}
		}

		var option = document.createElement("option");
		option.value = canonicalName;
		option.textContent = descriptor && descriptor.label ? descriptor.label : canonicalName;
		option.setAttribute("data-file", canonicalName);
		option.setAttribute("data-desc", descriptor && descriptor.description ? descriptor.description : "");
		select.appendChild(option);
		return option;
	},

	PopulateTemplatePluginMenu: function () {
		var select = document.getElementById("template-select");
		if (!select) return;

		var descriptors = this.GetTemplatePluginOptions();
		var currentValue = String(
			(this.gCinter && this.gCinter.gCurrentTemplateName) ||
			select.value ||
			""
		).trim();

		if (!descriptors.length) {
			if (currentValue) this.EnsureTemplatePluginOption(currentValue);
			this.SyncTemplateDescriptorField(select);
			return;
		}

		select.innerHTML = "";

		for (var i = 0; i < descriptors.length; i++) {
			var descriptor = descriptors[i];
			var option = document.createElement("option");
			option.value = descriptor.templateName;
			option.textContent = descriptor.label || descriptor.templateName;
			option.title = descriptor.description || "";
			option.setAttribute("data-file", descriptor.templateName);
			option.setAttribute("data-desc", descriptor.description || "");
			option.setAttribute("data-plugin-id", descriptor.id || descriptor.templateName);
			select.appendChild(option);
		}

		currentValue = this.ApplyForgeSessionTemplateLock() || currentValue;
		this.EnsureTemplatePluginOption(currentValue);
		if (currentValue) select.value = currentValue;

		if (!currentValue && select.options.length) {
			select.selectedIndex = 0;
			currentValue = String(select.value || "").trim();
		}

		select.disabled = select.options.length <= 1;
		select.setAttribute("data-forge-template-kind-locked", this.GetCurrentForgeTemplateKind());
		select.title = select.options.length <= 1
			? "Template family is locked for this Forge session. Start a different card type from Collection to change modes."
			: "Template menu is filtered to the current card type for this Forge session.";

		if (currentValue) {
			this.gCinter.gCurrentTemplateName = currentValue;
		}
		this.SyncTemplateDescriptorField(select);
	},

	UpdateGenViewers: function (callback) {
		const self = this;

		setTimeout(() => {
			const self2 = self;
			self.panelMode = "card";
			self.canvasMode = "artwork";

			const template_url = self.buildTemplateSource(self.gCinter && self.gCinter.gCurrentControlCard, self.gCinter.gCurrentTemplateName);
			const cc = self.gCinter && self.gCinter.gCurrentControlCard;

			if (cc && cc.art_original && (!cc.artDataUrl || !String(cc.artDataUrl).startsWith("data:"))) {
				self.ensureArtDataUrl(cc, () => self.UpdateGenViewers(callback));
				return;
			}

			const shouldUseProgress = (self.waitingForProgress === true || self.isGenerating === true);
			const artworkUrl = self.getActiveArtworkRenderUrl("./Assets/Images/ArtworkPlaceHolder.png", shouldUseProgress);

			var renderArtwork = artworkUrl;
			try {
				var templateName = String(self.gCinter && self.gCinter.gCurrentTemplateName || "").trim();
				var plugin = templateName && self.gCinter && typeof self.gCinter.GetCinterForgePlugin === "function"
					? self.gCinter.GetCinterForgePlugin(templateName)
					: null;
				if (plugin && typeof plugin.GetRenderAssetList === "function") {
					var progressArtworkUrl = shouldUseProgress ? artworkUrl : "";
					var assetList = plugin.GetRenderAssetList(progressArtworkUrl, cc && cc.metadata ? cc.metadata : {}, cc);

					/*
					Panel rendering needs two different values:
					- image_url is the primary single-artwork image for normal templates.
					- assets is the deterministic multi-asset list for templates that bind
					  named artwork layers.

					Do not clear image_url just because we are not in progress mode. AICTRL
					still needs that primary artwork URL for normal Forge card rendering.
					CraftMaster ignores the primary image for card-layer binding and uses
					its asset map instead, while progressArtworkUrl is still passed into
					GetRenderAssetList so progress images replace only the active dimension.
					*/
					renderArtwork = {
						image_url: artworkUrl,
						progress_url: progressArtworkUrl,
						assets: assetList
					};
				}
			} catch (e) {
				console.warn("[Forge] failed to build template artwork payload", e);
				renderArtwork = artworkUrl;
			}

			self.RenderGeneratePanelCard(
				template_url,
				(jpegData) => { self2.ControlCardRenderer(jpegData, callback); },
				renderArtwork,
				false
			);
		}, 5);

		return false;
	},


	ControlCardRenderer(jpeg_data, callback) {
		if (typeof jpeg_data === "string" && jpeg_data.indexOf("data:image/") === 0) {
			this._lastPanelCardJpegData = jpeg_data;
		}
		var template_url = this.buildTemplateSource(this.gCinter && this.gCinter.gCurrentControlCard, this.gCinter.gCurrentTemplateName);
		var self2 = this;

		this.canvasMode = "artwork";
		this.panelMode = "card";

		const cc = this.gCinter && this.gCinter.gCurrentControlCard;
		const rerun = () => self2.ControlCardRenderer(jpeg_data, callback);

		if (cc && cc.art_original && (!cc.artDataUrl || !String(cc.artDataUrl).startsWith("data:"))) {
			this.ensureArtDataUrl(cc, rerun);
			return;
		}

		const shouldUseProgress = (this.waitingForProgress === true || this.isGenerating === true);
		const artworkUrl = this.getActiveArtworkRenderUrl("./Assets/Images/ArtworkPlaceHolder.png", shouldUseProgress);

		var renderArtwork = artworkUrl;
		try {
			var templateName = String(this.gCinter && this.gCinter.gCurrentTemplateName || "").trim();
			var plugin = templateName && this.gCinter && typeof this.gCinter.GetCinterForgePlugin === "function"
				? this.gCinter.GetCinterForgePlugin(templateName)
				: null;
			if (plugin && typeof plugin.GetRenderAssetList === "function") {
				var progressArtworkUrl = shouldUseProgress ? artworkUrl : "";
				var assetList = plugin.GetRenderAssetList(progressArtworkUrl, cc && cc.metadata ? cc.metadata : {}, cc);

				/*
				Canvas rendering must receive the same deterministic asset payload as
				panel rendering. CraftMaster map progress is a per-layer override, not
				a replacement for the whole template/card.
				*/
				renderArtwork = {
					image_url: artworkUrl,
					progress_url: progressArtworkUrl,
					assets: assetList
				};
			}
		} catch (e) {
			console.warn("[Forge] failed to build canvas template artwork payload", e);
			renderArtwork = artworkUrl;
		}

		this.RenderGenerateCanvasCard(
			template_url,
			(jpegData) => { self2.CanvasCardRenderer(jpeg_data, jpegData, callback); },
			renderArtwork,
			false
		);
	},


	CanvasCardRenderer(jpeg_data, JPEGData, callback) {
		if (typeof jpeg_data === "string" && jpeg_data.indexOf("data:image/") === 0) {
			this._lastPanelCardJpegData = jpeg_data;
		}
		if (typeof JPEGData === "string" && JPEGData.indexOf("data:image/") === 0) {
			this._lastCanvasArtworkJpegData = JPEGData;
		}
		//Draw the canvas view
		if (callback != undefined) {
			callback(jpeg_data, JPEGData)
		}
	},
	UpdatePromptArea: function () {

		const self = this;
		this.setSubmitState('idle');
		this.ensureSubmitButton();

		if (!this.__generateStateBound) {
			document.addEventListener('generate:state', function (event) {
				if (!event || !event.detail) return;
				var phase = event.detail.phase;
				if (phase === 'start') {
					self.setSubmitState('busy');
				} else if (phase === 'complete' || phase === 'error' || phase === 'cancelled') {
					self.setSubmitState('idle');
				}
			}, false);
			this.__generateStateBound = true;
		}
		// const form = document.getElementById('prompt-form');
		// if (form && !form.__genSubmitBound) {
		// 	form.addEventListener('submit', function (e) {
		// 		try { e.preventDefault(); } catch (_) { }
		// 		// self.SyncHiddenGenerateFields(document);
		// 		// self.GenerateImage(form);
		// 		return false;
		// 	});
		// 	form.__genSubmitBound = true;
		// }

	},

	// ------------------------------------------------------------
	// Source image / img2img drop target preview
	// ------------------------------------------------------------
	getSourceImageUploaderRoot: function () {
		return document.querySelector('[data-dropUploader-name="imageSource"]') ||
			document.querySelector('[data-dropuploader-name="imageSource"]') ||
			document.querySelector('#imageSource') ||
			document.querySelector('[data-source-image-drop-target]') ||
			document.getElementById('forge-panel-drop-uploader');
	},

	getSourceImageResultHost: function () {
		var root = this.getSourceImageUploaderRoot();
		if (!root) return null;
		return root.querySelector('[data-dropUploader-resultImages]') ||
			root.querySelector('[data-dropuploader-resultimages]') ||
			root.querySelector('.resultImageWrapper') ||
			root.querySelector('.results') ||
			root;
	},

	getSourceImageField: function () {
		return document.getElementById('source-image-uri') ||
			document.querySelector('[name="source_image_uri"]') ||
			document.querySelector('[name="source-image-uri"]');
	},

	clearSourceImageFields: function () {
		var selectors = [
			'#source-image-uri', '#source_image_uri', '#source-image-id', '#source_image_id',
			'[name="source_image_uri"]', '[name="source-image-uri"]',
			'[name="source_image_id"]', '[name="source-image-id"]',
			'[name="image_url"]', '[name="init_image"]'
		];
		var seen = [];
		for (var i = 0; i < selectors.length; i++) {
			var nodes = [];
			try { nodes = document.querySelectorAll(selectors[i]); } catch (_) { nodes = []; }
			for (var j = 0; j < nodes.length; j++) {
				var el = nodes[j];
				if (!el || seen.indexOf(el) >= 0) continue;
				seen.push(el);
				if ('value' in el) el.value = '';
				try { el.removeAttribute('value'); } catch (_) { }
				try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) { }
				try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) { }
			}
		}
		return seen.length;
	},

	normalizeSourceImageUri: function (value) {
		var text = String(value || '').trim();
		if (!text || text === 'undefined' || text === 'null') return '';
		return text;
	},

	buildSourceImagePreviewUrl: function (uri) {
		var text = this.normalizeSourceImageUri(uri);
		if (!text) return '';
		if (/^(data:|blob:|https?:\/\/|file:\/\/)/i.test(text)) return text;
		var parts = text.split('/').filter(function (part) { return !!part; }).map(function (part) { return encodeURIComponent(part); });
		return this.viewerServiceBase.replace(/\/+$/, '') + '/user?/Scans/' + parts.join('/');
	},

	ensureSourceImagePreviewNode: function () {
		var host = this.getSourceImageResultHost();
		if (!host) return null;
		var node = host.querySelector('[data-source-image-preview]');
		if (!node) {
			node = document.createElement('button');
			node.type = 'button';
			node.setAttribute('data-source-image-preview', '');
			node.title = 'Click to clear source image';
			node.style.cssText = 'display:none; width:100%; border:0; padding:0; margin:0; background:transparent; cursor:pointer;';
			var img = document.createElement('img');
			img.alt = 'Source image';
			img.setAttribute('data-source-image-preview-img', '');
			img.style.cssText = 'display:block; max-width:100%; width:100%; height:auto; object-fit:contain; border-radius:8px;';
			node.appendChild(img);
			host.appendChild(node);
		}
		if (!node.__sourceImageClearBound) {
			node.__sourceImageClearBound = true;
			node.addEventListener('click', (event) => {
				try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
				return this.clearSourceImagePreview();
			}, true);
		}
		return node;
	},

	setSourceImagePreview: function (uri, explicitUrl) {
		var normalizedUri = this.normalizeSourceImageUri(uri);
		var url = String(explicitUrl || '').trim() || this.buildSourceImagePreviewUrl(normalizedUri);
		var node = this.ensureSourceImagePreviewNode();
		var host = this.getSourceImageResultHost();

		if (!normalizedUri && !url) {
			if (node) {
				var oldImg = node.querySelector('[data-source-image-preview-img]');
				if (oldImg) oldImg.removeAttribute('src');
				node.style.display = 'none';
				node.setAttribute('data-has-source-image', 'false');
			}
			if (host) host.setAttribute('data-has-source-image', 'false');
			return false;
		}

		if (!node) return false;
		var img = node.querySelector('[data-source-image-preview-img]');
		if (img && url) {
			img.src = url;
			img.onerror = function () {
				try { node.style.display = 'none'; } catch (_) { }
			};
		}
		node.style.display = 'block';
		node.setAttribute('data-source-image-uri', normalizedUri);
		node.setAttribute('data-has-source-image', 'true');
		if (host) host.setAttribute('data-has-source-image', 'true');
		return true;
	},

	bindSourceImagePreviewClear: function () {
		var host = this.getSourceImageResultHost();
		if (!host || host.__sourceImageClearDelegated) return;
		host.__sourceImageClearDelegated = true;
		host.addEventListener('click', (event) => {
			var target = event && event.target ? event.target : null;
			if (!target) return;
			var imgLike = target.closest ? target.closest('[data-source-image-preview], [data-dropUploader-resultImages] img, .resultImageWrapper img') : null;
			if (!imgLike || !host.contains(imgLike)) return;
			try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
			return this.clearSourceImagePreview();
		}, true);
	},

	refreshSourceImagePreviewFromState: function () {
		this.bindSourceImagePreviewClear();
		var card = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
		var metadata = card && card.metadata ? card.metadata : {};
		var field = this.getSourceImageField();
		var uri = this.normalizeSourceImageUri(
			(field && field.value) ||
			metadata.source_image_uri ||
			(card && card.source_image_uri) ||
			''
		);
		var explicit = this.normalizeSourceImageUri(
			(card && card.source_image_url) ||
			metadata.source_image_art_url ||
			metadata.sourceImageArtUrl ||
			metadata.source_image_url ||
			metadata.sourceImageUrl ||
			''
		);
		return this.setSourceImagePreview(uri, explicit);
	},

	clearSourceImagePreview: function () {
		this.clearSourceImageFields();

		var card = this.ensureDraftControlCard ? this.ensureDraftControlCard() : null;
		if (card) {
			card.metadata = card.metadata || {};
			delete card.metadata.source_image_uri;
			delete card.metadata.source_image_id;
			delete card.metadata.source_image;
			delete card.metadata.source_image_url;
			delete card.metadata.image_url;
			delete card.metadata.init_image;
			delete card.metadata.input_image_name;
			delete card.metadata.input_image_date;
			delete card.source_image_uri;
			delete card.source_image_id;
			delete card.source_image_url;
			delete card.source_image;
			try { card.json_string = JSON.stringify(card.metadata || {}); } catch (_) { }
		}

		try {
			if (window.DropUploader && typeof DropUploader.clear === 'function') {
				DropUploader.clear('[data-dropUploader-name="imageSource"]');
			}
		} catch (_) { }

		try {
			var root = this.getSourceImageUploaderRoot && this.getSourceImageUploaderRoot();
			if (root) {
				root.removeAttribute('data-source-image-uri');
				root.removeAttribute('data-source-image-id');
				root.querySelectorAll('[data-dropUploader-resultImages], [data-dropuploader-resultimages], .resultImageWrapper, .results').forEach(function (node) {
					node.innerHTML = '';
					node.style.display = 'none';
				});
			}
		} catch (_) { }

		var host = this.getSourceImageResultHost();
		if (host) {
			var previews = host.querySelectorAll('[data-source-image-preview], img');
			for (var i = 0; i < previews.length; i++) {
				if (previews[i].hasAttribute && previews[i].hasAttribute('data-source-image-preview')) previews[i].style.display = 'none';
				else if (previews[i].closest && previews[i].closest('[data-source-image-preview]')) continue;
			}
			host.setAttribute('data-has-source-image', 'false');
		}

		this.setSourceImagePreview('', '');
		this.SyncHiddenGenerateFields(document);
		this.UpdateGenViewers();
		return false;
	},

	UpdateControlNet: function () {

		const self = this;
		this.bindSourceImagePreviewClear();
		this.refreshSourceImagePreviewFromState();
		if (!this.__duListenerAttached) {
			(function listenForUploaderResults() {
				function cleanSourceUri(value) {
					var text = String(value || '').trim();
					if (!text || text === 'undefined' || text === 'null') return '';
					if (/^(data:|blob:)/i.test(text)) return '';
					try { text = decodeURIComponent(text); } catch (_) { }
					var scansMatch = /(?:^|[\\/])Scans[\\/]+(.+)$/i.exec(text);
					if (scansMatch && scansMatch[1]) text = scansMatch[1];
					if (/^(https?:|file:)/i.test(text)) {
						try {
							var u = new URL(text, window.location.href);
							var path = decodeURIComponent(u.pathname || '').replace(/\\/g, '/');
							var m = /(?:^|\/)Scans\/(.+)$/i.exec(path);
							if (m && m[1]) return m[1].replace(/^\/+/, '');
						} catch (_) { }
						return '';
					}
					return text.replace(/^Scans[\\/]+/i, '').replace(/^\/+/, '');
				}

				function firstUri() {
					for (var i = 0; i < arguments.length; i++) {
						var uri = cleanSourceUri(arguments[i]);
						if (uri && uri !== 'imageSource' && uri !== 'cnImageSource') return uri;
					}
					return '';
				}

				function commitSourceImage(d) {
					d = d || {};
					var info = d.file_info || d.fileInfo || {};
					var componentName = String(d.component || d.componentName || d.dropUploaderName || d.dropUploader || d.uploader || '').trim();
					if (!componentName && (d.name === 'imageSource' || d.name === 'cnImageSource')) componentName = d.name;
					if (!componentName && info && (info.component || info.dropUploaderName || info.uploader)) {
						componentName = String(info.component || info.dropUploaderName || info.uploader || '').trim();
					}
					var uri = firstUri(
						d.scan_uci, d.scanUci, d.scanUCI, d.source_image_uri, d.sourceImageUri, d.source_image_id, d.sourceImageId,
						d.scansPath, d.scanPath, d.scan_path, d.itemId, d.item_id, d.path, d.fileName, d.file_name,
						info.scan_uci, info.scanUci, info.scanUCI, info.source_image_uri, info.sourceImageUri, info.scansPath, info.scanPath, info.scan_path, info.itemId, info.item_id, info.path, info.fileName, info.file_name,
						d.name, info.name, d.url, d.src, info.url, info.src
					);
					if (!uri) return false;

					try {
						if (window.Cinter) {
							window.Cinter.gLastImportedSourceImage = Object.assign({}, window.Cinter.gLastImportedSourceImage || {}, {
								source_image_uri: uri,
								source_image_id: uri,
								scansPath: uri,
								raw: d,
								createdAt: Date.now()
							});
						}
					} catch (_) { }

					if (componentName === 'cnImageSource') {
						const cnHidden = document.querySelector('#controlnet-image-uri');
						if (cnHidden) cnHidden.value = uri;
						return true;
					}

					const srcHidden = document.querySelector('#source-image-uri');
					const srcHiddenName = document.querySelector('[name="source_image_uri"]');
					const srcIdHidden = document.querySelector('#source-image-id, [name="source_image_id"]');
					[srcHidden, srcHiddenName, srcIdHidden].forEach(function (el) {
						if (!el) return;
						el.value = uri;
						try {
							el.dispatchEvent(new Event('input', { bubbles: true }));
							el.dispatchEvent(new Event('change', { bubbles: true }));
						} catch (_) { }
					});

					const card = self.ensureDraftControlCard ? self.ensureDraftControlCard() : null;
					if (card) {
						card.metadata = card.metadata || {};
						card.metadata.source_image_uri = uri;
						card.metadata.source_image_id = uri;
						card.source_image_uri = uri;
						card.source_image_id = uri;
						if (d.dataUrl || d.dataURL || d.url || d.src || info.dataUrl || info.dataURL || info.url || info.src) {
							card.source_image_url = d.dataUrl || d.dataURL || d.url || d.src || info.dataUrl || info.dataURL || info.url || info.src;
						}
						try { card.json_string = JSON.stringify(card.metadata || {}); } catch (_) { }
					}

					try {
						var plugin = self.GetCurrentTemplatePlugin ? self.GetCurrentTemplatePlugin() : null;
						if (plugin && typeof plugin.OnSourceImageChanged === 'function') {
							plugin.OnSourceImageChanged(self, { uri: uri, id: uri, raw: d }, card);
						}
					} catch (e) {
						console.warn('[Forge] OnSourceImageChanged failed', e);
					}

					self.refreshSourceImagePreviewFromState();
					self.SyncHiddenGenerateFields(document);
					return true;
				}

				function handleSourceImageEvent(e) {
					const d = e && e.detail ? e.detail : {};
					commitSourceImage(d);
					if (d.ocr && typeof d.text === 'string') {
						// Optional: stash OCR text somewhere if needed
					}
				}

				document.addEventListener('dropuploader:result', handleSourceImageEvent, { passive: true });
				document.addEventListener('dropuploader:load-card', handleSourceImageEvent, { passive: true });
				document.addEventListener('cinter:file-imported', handleSourceImageEvent, { passive: true });
			})();
			this.__duListenerAttached = true;
		}
	},

	HandleSourceFileImported: function (fileInfo, file, text, words, lines, paragraphs) {
		/*
		Generic Forge import delegation. Forge does not know Experience/AICTRL/etc.
		The active template plugin may consume a dropped file and update its own
		draft metadata/assets. Returning true prevents Cinter's default source-card
		import from running a second time.
		*/
		try {
			var plugin = this.GetCurrentTemplatePlugin ? this.GetCurrentTemplatePlugin() : null;
			if (plugin && typeof plugin.HandleSourceFileImported === "function") {
				return plugin.HandleSourceFileImported(this, fileInfo || {}, file, text, words, lines, paragraphs) === true;
			}
		} catch (e) {
			console.warn("[Forge] plugin HandleSourceFileImported failed", e);
		}
		return false;
	},

    // Acquisition is distinct from the installed-model manifest. A pending
    // model is a menu action/status, never a selectable inference model.
    updateNativeModelOptions: function () {
        if (window.CINTERFORGE_HOST_MODE !== "Terminal" || !this._forgeWorkspaceActive) return;
        const source = 'select[data-cinterui-source="generative_models"], select[data-source="generative_models"]';
        for (const select of document.querySelectorAll(source)) {
            const selected = select.value;
            select.querySelectorAll('[data-native-model-action]').forEach(option => option.remove());
            const installedOptions = Array.from(select.options).filter(option => !option.disabled);
            if (!installedOptions.length) {
                const placeholder = new Option("No installed models", "");
                placeholder.disabled = true;
                placeholder.dataset.nativeModelAction = "placeholder";
                select.add(placeholder, 0);
            }
            const add = (value, label, disabled, title) => {
                const option = new Option(label, value);
                option.dataset.nativeModelAction = value;
                option.disabled = disabled;
                if (title) option.title = title;
                select.add(option, installedOptions.length ? 0 : 1);
            };
            if (this._nativeModelStatusError) {
                add("__forge_model_status__", "Model download status unavailable · Retry", false, this._nativeModelStatusError);
            } else if (!this._nativeModelStatus) {
                add("__forge_model_status__", "Checking image generation models…", true);
            } else for (const model of this._nativeModelStatus) {
                if (model.installed && installedOptions.some(option => option.value === model.id)) continue;
                const job = model.job || {};
                const running = job.state === "running";
                const total = job.total_bytes, done = job.downloaded_bytes;
                const progress = Number.isFinite(total) && total > 0 && Number.isFinite(done)
                    ? (done === total ? "100% · Verifying…" : Math.floor(100 * done / total) + "% · " + (done / 1048576).toFixed(0) + "/" + (total / 1048576).toFixed(0) + " MB")
                    : "Preparing download…";
                const label = model.name + " · " + (model.installed ? "Installed · refreshing…" : running ? progress : job.state === "failed" ? "Download failed · Retry" : "Download");
                add("__forge_acquire__" + model.id, label, running || model.installed, job.message);
            }
            // Restore the real selection after rebuilding status options.
            const prior = installedOptions.find(option => option.value === selected) || installedOptions[0];
            select.value = prior ? prior.value : "";
            if (!select._forgeNativeModelActionBound) {
                select._forgeNativeModelActionBound = true;
                select.addEventListener("change", event => {
                    const option = select.selectedOptions[0];
                    if (!option || !option.dataset.nativeModelAction) return;
                    event.stopImmediatePropagation();
                    const action = option.dataset.nativeModelAction;
                    const card = this.gCinter.gCurrentControlCard;
                    const previous = card && card.metadata && (card.metadata.model_preset || card.metadata.model_id);
                    const real = Array.from(select.options).filter(item => !item.dataset.nativeModelAction && !item.disabled);
                    select.value = (real.find(item => item.value === previous) || real[0] || {}).value || "";
                    if (action === "__forge_model_status__") this._loadNativeForgeModels && this._loadNativeForgeModels();
                    else if (action.startsWith("__forge_acquire__")) this._loadNativeForgeModels && this._loadNativeForgeModels(action.slice("__forge_acquire__".length));
                }, true);
            }
        }
    },

    bindNativeModelManager: function () {
        if (window.CINTERFORGE_HOST_MODE !== "Terminal") return;
        const panel = document.getElementById("forge-native-model-manager");
        if (panel) panel.hidden = false;
        const list = panel && panel.querySelector("#forge-native-model-list");
        const status = panel && panel.querySelector("#forge-native-model-status");
        const url = "/card-service/native/forge-models";
        const token = this._forgeEnterToken;
        const current = () => this._forgeWorkspaceActive && token === this._forgeEnterToken;
        this._nativeModelStatus = null;
        this._nativeModelStatusError = "";
        let busy = false, timer = null, autoChecked = false;
        const report = error => {
            if (current()) {
                this._nativeModelStatusError = String(error && error.message || error);
                if (status) status.textContent = this._nativeModelStatusError;
                this.updateNativeModelOptions();
            }
            console.error("[Forge.ModelAcquisition]", error);
        };
        const request = async modelId => {
            const response = await fetch(url, modelId ? {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({model_id: modelId})} : {cache: "no-store"});
            const data = await response.json();
            if (!response.ok || !data.ok || !Array.isArray(data.models)) throw new Error(data.error || "Model acquisition HTTP " + response.status);
            return data.models;
        };
        const load = async modelId => {
            if (!current() || busy) return;
            clearTimeout(timer);
            busy = true;
            try {
                let models = await request(modelId);
                if (!current()) return;
                // Automatically initiate only the default native generation
                // model, once on entry. Failed jobs require an explicit retry.
                if (!autoChecked) {
                    autoChecked = true;
                    const defaultModel = models.find(model => model.id === "mitsua-diffusion-one");
                    if (defaultModel && !defaultModel.installed && !(defaultModel.job || {}).state) {
                        this._nativeModelStatus = models;
                        this.updateNativeModelOptions();
                        models = await request(defaultModel.id);
                    }
                }
                if (!current()) return;
                this._nativeModelStatus = models;
                this._nativeModelStatusError = "";
                this.updateNativeModelOptions();
                if (list) list.replaceChildren();
                let running = false;
                for (const model of models) {
                    const job = model.job || {};
                    running = running || job.state === "running";
                    if (list) {
                        const row = document.createElement("div");
                        row.setAttribute("role", "listitem");
                        const label = document.createElement("p");
                        label.textContent = model.name;
                        const button = document.createElement("button");
                        button.type = "button";
                        button.disabled = model.installed || job.state === "running";
                        button.textContent = model.installed ? "Installed" : job.state === "running" ? "Downloading…" : job.state === "failed" ? "Retry" : "Download";
                        button.addEventListener("click", () => load(model.id));
                        row.append(label, button);
                        if (job.message) {
                            const message = document.createElement("p");
                            message.textContent = job.message;
                            row.appendChild(message);
                        }
                        list.appendChild(row);
                    }
                    if (model.installed) {
                        const installedRows = this.gCinter.cinteruiSources && this.gCinter.cinteruiSources.generative_models || [];
                        if (!installedRows.some(row => row.id === model.id)) {
                            await this.getForgeInstalledContentService().refreshAfterNativeModelInstall();
                            if (!current()) return;
                            await this.RefreshInstalledFeatureMenus(false);
                            if (!current()) return;
                            const rows = this.gCinter.cinteruiSources && this.gCinter.cinteruiSources.generative_models || [];
                            if (!rows.some(row => row.id === model.id)) throw new Error("Downloaded model not yet present in installed inventory; retry status refresh");
                        }
                        if (status) status.textContent = "Model available in the generation menu.";
                    }
                }
                this.updateNativeModelOptions();
                if (running && current()) timer = setTimeout(() => load(), 1000);
            } catch (error) { report(error); }
            finally { busy = false; }
        };
        this._loadNativeForgeModels = load;
        load();
    },

	getForgeInstalledContentService: function () {
		var service = window.CinterForgeSteam && window.CinterForgeSteam.installedContent;
		if (!service || typeof service.getMenu !== "function") {
			throw new Error("CinterSteam installedContent.getMenu is unavailable.");
		}
		return service;
	},

	getSelectableForgeMenuRows: function (rows) {
		if (!Array.isArray(rows)) throw new Error("Forge menu data must be an array.");
		return rows.filter(function (row) {
			row = row || {};
			if (String(row.is_group_header || "") === "true") return false;
			if (String(row.disabled || "") === "true") return false;
			if (row.action || row.dataset_action) return false;
			return String(row.value || row.id || "").trim() !== "";
		});
	},

	commitForgeMenuSource: function (sourceId, rows) {
		sourceId = String(sourceId || "").trim();
		if (sourceId !== "generative_models" && sourceId !== "style_presets") {
			throw new Error("Invalid Forge menu source: " + sourceId);
		}
		if (!Array.isArray(rows)) throw new Error("Forge menu source '" + sourceId + "' must be an array.");

		var committed = rows.map(function (row) {
			if (!row || typeof row !== "object" || Array.isArray(row)) {
				throw new Error("Forge menu source '" + sourceId + "' contains a non-object row.");
			}
			return Object.assign({}, row);
		});
		if (!this.getSelectableForgeMenuRows(committed).length && !(window.CINTERFORGE_HOST_MODE === "Terminal" && sourceId === "generative_models")) {
			throw new Error("Forge menu source '" + sourceId + "' contains no selectable rows.");
		}

		this.gCinter.cinteruiSources = this.gCinter.cinteruiSources || {};
		Object.keys(this.gCinter.cinteruiSources).forEach((key) => {
			if (key !== sourceId && key.endsWith("::" + sourceId)) delete this.gCinter.cinteruiSources[key];
		});
		this.gCinter.cinteruiSources[sourceId] = committed;
		console.info("[Forge.Menu] committed", { source: sourceId, rows: committed.length, selectable: this.getSelectableForgeMenuRows(committed).length });
		return committed;
	},

	refreshForgeSelectControl: function (sourceId, selectedValue) {
		var rows = this.gCinter && this.gCinter.cinteruiSources ? this.gCinter.cinteruiSources[sourceId] : null;
		if (!Array.isArray(rows)) throw new Error("Forge select source is not loaded: " + sourceId);
		var selectors = [
			'select[data-cinterui-source="' + sourceId + '"]',
			'select[data-source="' + sourceId + '"]'
		].join(',');
		var selects = Array.from(document.querySelectorAll(selectors));
		if (!selects.length) throw new Error("Forge select control is missing for source: " + sourceId);
		selects.forEach((select) => {
			while (select.firstChild) select.removeChild(select.firstChild);
			rows.forEach((row) => {
				var option = document.createElement("option");
				option.value = String(row.value === undefined || row.value === null ? "" : row.value);
				option.textContent = String(row.label === undefined || row.label === null ? option.value : row.label);
				if (this.panelRenderer && typeof this.panelRenderer._setOptionMetadata === "function") {
					this.panelRenderer._setOptionMetadata(option, row);
				}
				select.appendChild(option);
			});
			select.value = String(selectedValue || "");
		});
		return selects;
	},

	loadForgeModelMenu: function (force) {
		return this.getForgeInstalledContentService().getMenu({
			type: "forge-models",
			workspace: "Forge"
		}, force === true).then((rows) => this.commitForgeMenuSource("generative_models", rows));
	},

	resolveSelectedForgeModelRow: function (card, modelRows) {
		var selectable = this.getSelectableForgeMenuRows(modelRows);
		var metadata = (card && card.metadata) || {};
		var wanted = String(metadata.model_id || metadata.model_preset || metadata.model_name || "").trim();
		var selected = selectable.find(function (row) {
			return wanted && [row.value, row.id, row.manifest_model_id, row.logical_model_id, row.name, row.label]
				.some(function (value) { return String(value || "") === wanted; });
		}) || selectable[0];
		if (!selected) throw new Error("No selectable Forge model row is available.");
		return selected;
	},

	applyForgeModelSelection: function (card, modelRow) {
		if (!card || !modelRow) throw new Error("Forge model selection requires a card and model row.");
		card.metadata = card.metadata || {};
		this.applyGenerativeModelSelectionToMetadata(card.metadata, modelRow);
		card.metadata.model_preset = String(modelRow.value || modelRow.id || "");
		card.metadata.model_id = String(modelRow.id || modelRow.value || "");
		card.metadata.model_name = String(modelRow.name || modelRow.label || card.metadata.model_id);
		return modelRow;
	},

	loadForgeStyleMenu: function (modelRow, force) {
		if (!modelRow) throw new Error("Forge style menu requires a selected model row.");
		var selectedBaseModelId = String(
			modelRow.manifest_model_id || modelRow.manifestModelId || modelRow.id || modelRow.value || ""
		).trim();
		if (!selectedBaseModelId) throw new Error("Selected Forge model row is missing its authoritative manifest id.");
		return this.getForgeInstalledContentService().getMenu({
			type: "forge-loras",
			workspace: "Forge",
			selectedBaseModelId: selectedBaseModelId
		}, force === true).then((rows) => this.commitForgeMenuSource("style_presets", rows));
	},

	resolveAuthoritativeForgeModelRowForSubmit: async function (modelValue) {
		modelValue = String(modelValue || "").trim();
		if (!modelValue) throw new Error("Forge Generate requires a selected model id.");

		var service = this.getForgeInstalledContentService();
		if (!service || typeof service.loadModelManifest !== "function") {
			throw new Error("CinterSteam installedContent.loadModelManifest is unavailable.");
		}

		var manifest = await service.loadModelManifest({}, false);
		var matches = [];
		(manifest && Array.isArray(manifest.buckets) ? manifest.buckets : []).forEach(function (bucket) {
			(Array.isArray(bucket && bucket.models) ? bucket.models : []).forEach(function (row) {
				row = row || {};
				if (String(row.selection_kind || "") !== "sd_model") return;
				var ids = [row.id, row.value, row.manifest_model_id, row.logical_model_id]
					.map(function (value) { return String(value || "").trim(); })
					.filter(Boolean);
				if (ids.indexOf(modelValue) >= 0) matches.push(row);
			});
		});

		if (matches.length !== 1) {
			throw new Error("CinterSteam authoritative model manifest resolved " + matches.length +
				" rows for selected model id: " + modelValue);
		}

		var row = Object.assign({}, matches[0]);
		var runtime = String(row.model_runtime || "").trim().toLowerCase();
		var filePath = String(row.model_file_path || "").trim();
		if (runtime === "diffusers-single-file") {
			if (!filePath) throw new Error("Authoritative single-file model row is missing model_file_path: " + modelValue);
			if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(filePath) || /^Builds[\\/]DLC[\\/]Models[\\/]/i.test(filePath)) {
				throw new Error("Authoritative model_file_path must be Models-relative: " + filePath);
			}
		}
		return row;
	},

	rebuildForgeGenerationModelContractFromCurrentSelections: function (card, doc, authoritativeModelRow) {
		if (!card) throw new Error("Forge generation contract rebuild requires a current card.");
		doc = (doc && typeof doc.querySelector === "function") ? doc : document;
		card.metadata = card.metadata || {};

		var modelRows = this.gCinter && this.gCinter.cinteruiSources ? this.gCinter.cinteruiSources.generative_models : null;
		var styleRows = this.gCinter && this.gCinter.cinteruiSources ? this.gCinter.cinteruiSources.style_presets : null;
		if (!Array.isArray(modelRows)) throw new Error("Forge generation model menu is not loaded.");
		if (!Array.isArray(styleRows)) throw new Error("Forge generation LoRA menu is not loaded.");

		function selectedValue(selectors) {
			for (var i = 0; i < selectors.length; i++) {
				var el = doc.querySelector(selectors[i]);
				if (el && String(el.value || "").trim()) return String(el.value).trim();
			}
			return "";
		}

		var modelValue = selectedValue([
			"#model-select", "#model_preset", "#model-preset",
			'select[data-cinterui-source="generative_models"]',
			'select[data-source="generative_models"]'
		]);
		var styleValue = selectedValue([
			"#style-select", "#style_preset", "#style-preset",
			'select[data-cinterui-source="style_presets"]',
			'select[data-source="style_presets"]'
		]) || "Base";

		var selectedModel = this.getSelectableForgeMenuRows(modelRows).find(function (row) {
			return [row.value, row.id, row.manifest_model_id, row.logical_model_id]
				.some(function (value) { return String(value || "").trim() === modelValue; });
		});
		if (!selectedModel) throw new Error("Current Forge model selection is not present in CinterSteam's committed menu: " + modelValue);
		if (authoritativeModelRow) {
			var authoritativeId = String(authoritativeModelRow.id || authoritativeModelRow.value || "").trim();
			var selectedId = String(selectedModel.manifest_model_id || selectedModel.id || selectedModel.value || "").trim();
			if (!authoritativeId || authoritativeId !== selectedId) {
				throw new Error("Authoritative CinterSteam model row does not match the selected model: selected=" +
					selectedId + " authoritative=" + authoritativeId);
			}
			selectedModel = Object.assign({}, selectedModel, authoritativeModelRow, {
				manifest_model_id: authoritativeId,
				value: selectedModel.value || authoritativeId
			});
		}

		var selectedStyle = this.getSelectableForgeMenuRows(styleRows).find(function (row) {
			return String(row.value || row.id || "").trim() === styleValue;
		});
		if (!selectedStyle) throw new Error("Current Forge LoRA selection is not present in CinterSteam's committed menu: " + styleValue);

		var metadata = card.metadata;
		[
			"model_preset", "model_id", "model_name", "model_runtime", "model_family", "model_path",
			"model_file_path", "model_original_config_path", "model_onnx_dir", "model_baked_diffusers_dir",
			"model_base_model_id", "model_base_path",
			"sd_model_preset", "sd_model_id", "sd_model_name", "sd_model_runtime", "sd_model_family",
			"sd_model_path", "sd_model_file_path", "sd_model_original_config_path", "sd_model_onnx_dir",
			"sd_model_baked_diffusers_dir", "sd_model_base_path",
			"style_preset", "style_preset_id", "style_name", "style_description",
			"style_lora_preset", "style_lora_id", "style_lora_name", "style_lora_path",
			"style_lora_prompt_key", "style_lora_descriptor_token", "style_lora_base_model_id",
			"style_lora_base_path", "lora_path", "model_lora_model_id", "model_lora_path", "model_loras_json"
		].forEach(function (key) { delete metadata[key]; });

		this.applyForgeModelSelection(card, selectedModel);
		this.applyForgeStyleSelection(card, selectedStyle);

		var isLora = String(selectedStyle.selection_kind || "") === "style_lora";
		if (isLora) {
			var selectedBaseId = String(
				selectedModel.manifest_model_id || selectedModel.manifestModelId || selectedModel.id || selectedModel.value || ""
			).trim();
			var declaredBaseId = String(
				selectedStyle.model_base_model_id || selectedStyle.modelBaseModelId ||
				selectedStyle.base_model_id || selectedStyle.baseModelId || ""
			).trim();
			if (!declaredBaseId || declaredBaseId !== selectedBaseId) {
				throw new Error("Selected LoRA is not bound to the selected base model: lora=" +
					String(selectedStyle.id || selectedStyle.value || "") +
					" declared_base=" + declaredBaseId + " selected_base=" + selectedBaseId);
			}
		}

		card.json_string = JSON.stringify(metadata);
		return { model: selectedModel, style: selectedStyle };
	},

	applyForgeStyleSelection: function (card, styleRow) {
		if (!card || !styleRow) throw new Error("Forge style selection requires a card and style row.");
		card.metadata = card.metadata || {};
		var value = String(styleRow.value || styleRow.id || "").trim();
		if (!value) throw new Error("Forge style row is missing value/id.");
		var isBase = value === "Base" || String(styleRow.selection_kind || "") === "style_base";
		card.metadata.style_preset = isBase ? "Base" : value;
		card.metadata.style_preset_id = isBase ? "Base" : value;
		card.metadata.style_name = isBase ? "Base" : String(styleRow.label || styleRow.name || value);
		card.metadata.style_description = isBase ? "" : String(styleRow.descriptor || styleRow.desc || "");
		var isLora = String(styleRow.selection_kind || "") === "style_lora";
		card.metadata.style_lora_preset = isBase ? "none" : value;
		card.metadata.style_lora_id = isBase ? "none" : (isLora ? String(styleRow.manifest_model_id || styleRow.id || value) : "");
		card.metadata.style_lora_name = isBase ? "No LoRA" : card.metadata.style_name;
		card.metadata.style_lora_path = isLora ? String(styleRow.lora_path || styleRow.model_file_path || "") : "";
		card.metadata.style_lora_prompt_key = "";
		card.metadata.style_lora_descriptor_token = "";
		card.metadata.style_lora_base_model_id = isLora ? String(styleRow.base_model_id || "") : "";
		card.metadata.style_lora_base_path = isLora ? String(styleRow.base_path || "") : "";
		card.metadata.lora_path = card.metadata.style_lora_path;
		card.metadata.model_lora_model_id = card.metadata.style_lora_id === "none" ? "" : card.metadata.style_lora_id;
		card.metadata.model_lora_path = card.metadata.style_lora_path;
		card.metadata.model_loras_json = "";
		return styleRow;
	},

	normalizeForgeStyleSelection: function (card, styleRows) {
		card.metadata = card.metadata || {};
		var selectable = this.getSelectableForgeMenuRows(styleRows);
		var wanted = String(card.metadata.style_preset || "Base");
		var selected = selectable.find(function (row) {
			return String(row.value || row.id || "") === wanted;
		}) || selectable[0];
		if (!selected) throw new Error("No selectable Forge style row is available.");
		this.applyForgeStyleSelection(card, selected);
		return selected;
	},

	RefreshForgeStyleMenuForSelectedModel: function (card, force) {
		var models = this.gCinter && this.gCinter.cinteruiSources ? this.gCinter.cinteruiSources.generative_models : null;
		if (!Array.isArray(models)) return Promise.reject(new Error("Forge model menu has not been loaded."));
		var selectedModel = this.applyForgeModelSelection(card, this.resolveSelectedForgeModelRow(card, models));
		return this.loadForgeStyleMenu(selectedModel, force === true).then((styles) => {
			this.normalizeForgeStyleSelection(card, styles);
			card.json_string = JSON.stringify(card.metadata || {});
			this.refreshForgeSelectControl("style_presets", card.metadata.style_preset);
			this.SyncHiddenGenerateFields(document);
			return true;
		});
	},

	loadInstalledFeatureMenuData: function (force) {
		var card = (this.gCinter && this.gCinter.gCurrentControlCard) ? this.gCinter.gCurrentControlCard : this.ensureDraftControlCard();
		var selectedModel = null;
		return this.loadForgeModelMenu(force === true).then((models) => {
			if (window.CINTERFORGE_HOST_MODE === "Terminal" && !this.getSelectableForgeMenuRows(models).length) {
                this.gCinter.cinteruiSources.style_presets = [];
                return [];
            }
			selectedModel = this.applyForgeModelSelection(card, this.resolveSelectedForgeModelRow(card, models));
			return this.loadForgeStyleMenu(selectedModel, force === true);
		}).then((styles) => {
			if (selectedModel) this.normalizeForgeStyleSelection(card, styles);
			card.json_string = JSON.stringify(card.metadata || {});
			this._forgeInventoryRefreshPending = false;
			return { card: card, model: selectedModel, styles: styles };
		});
	},

	RefreshInstalledFeatureMenus: function (force) {
		var refreshId = (this._featureMenuRefreshTraceId || 0) + 1;
		this._featureMenuRefreshTraceId = refreshId;
		console.info("[Forge.Menu] refresh", { id: refreshId, force: force === true, active: this._forgeWorkspaceActive === true });

		return this.loadInstalledFeatureMenuData(force === true).then((result) => {
			if (refreshId !== this._featureMenuRefreshTraceId) return false;
			// Data refresh is valid globally; DOM mutation is valid only while Forge
			// is active and its controls already exist. Never render a panel here.
			if (!this._forgeWorkspaceActive) return true;
			var hasControls = document.querySelector('select[data-cinterui-source="generative_models"], select[data-source="generative_models"]') !== null;
			if (!hasControls) return true;

			var card = result.card;
			this.refreshForgeSelectControl("generative_models", card.metadata.model_preset || card.metadata.model_id);
			if (document.querySelector('select[data-cinterui-source="style_presets"], select[data-source="style_presets"]')) this.refreshForgeSelectControl("style_presets", card.metadata.style_preset);
            this.updateNativeModelOptions();
			this.SyncHiddenGenerateFields(document);
			console.info("[Forge.Menu] incremental inventory refresh committed", {
				id: refreshId,
				model: card.metadata.model_id || "",
				style: card.metadata.style_preset || ""
			});
			return true;
		}).catch((error) => {
			console.error("[Forge][FATAL] installed model/style menu refresh failed", error);
			throw error;
		});
	},

	// Drawer toggles for left/right sidebars using grid class modifiers.
	// Mirrors the immediate class-toggle pattern used by Template/Lobby/Research.
	bindDrawerToggles: function () {
		var ws = document.getElementById('forge-wrapper');
		if (!ws) return;
		var self = this;

		function bind(btn, side) {
			if (!btn || btn.__genToggleBound) return;
			btn.__genToggleBound = true;
			btn.addEventListener('click', function (e) {
				try { e.preventDefault(); } catch (_) { }
				var cls = side === 'left' ? 'ws--no-left' : 'ws--no-right';
				var willOpen = ws.classList.contains(cls);
				var drawerId = btn.getAttribute('data-controls-drawer') || btn.getAttribute('aria-controls') || self.drawerIdForSide(side);
				var drawer = self.getDrawerElement(ws, side, drawerId);
				ws.classList.toggle(cls);
				btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
				try { if (drawer) drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true'); } catch (_) { }
			});
		}

		var btnLeft = ws.querySelector('[data-gen-toolbar] [data-toggle="left"]');
		var btnRight = ws.querySelector('[data-gen-toolbar] [data-toggle="right"]');
		bind(btnLeft, 'left');
		bind(btnRight, 'right');
	},

	// Ensure aria-expanded (buttons) and aria-hidden (drawers) reflect initial classes.
	syncDrawerAriaFromClasses: function () {
		var ws = document.getElementById('forge-wrapper');
		if (!ws) return;
		var leftClosed = ws.classList.contains('ws--no-left');
		var rightClosed = ws.classList.contains('ws--no-right');

		var leftBtn = ws.querySelector('[data-gen-toolbar] [data-toggle="left"]');
		var rightBtn = ws.querySelector('[data-gen-toolbar] [data-toggle="right"]');
		var leftDrawer = this.getDrawerElement(ws, 'left', 'left-drawer');
		var rightDrawer = this.getDrawerElement(ws, 'right', 'right-drawer');

		try { if (leftBtn) leftBtn.setAttribute('aria-expanded', leftClosed ? 'false' : 'true'); } catch (_) { }
		try { if (rightBtn) rightBtn.setAttribute('aria-expanded', rightClosed ? 'false' : 'true'); } catch (_) { }
		try { if (leftDrawer) leftDrawer.setAttribute('aria-hidden', leftClosed ? 'true' : 'false'); } catch (_) { }
		try { if (rightDrawer) rightDrawer.setAttribute('aria-hidden', rightClosed ? 'true' : 'false'); } catch (_) { }
	},


	PopulateUI: function () {
		this.gCinter.ShowHTML();
		this.bindSaveMenuInteractions();

		// Installed feature menus are refreshed once by the workspace enter path.
		// PopulateUI must not start competing refreshes while the panel is rendering.
		var self = this;

		// Bind canvas toolbar drawer toggles (left/right)
		this.bindDrawerToggles();
		// Sync initial ARIA state from any preset classes (ws--no-left/right)
		this.syncDrawerAriaFromClasses();

		//Images
		this.UpdateGenViewers(() => {

			//Prompt
			this.UpdatePromptArea()

			//Controlnet
			this.UpdateControlNet()


			// Style descriptor manual edits
			this.bindStyleDescriptorInput()
			this.bindDraftPreviewInputs()
			this.syncSaveActionState()
		})

	},
	FillOptions: function () {

		var self = this
		var doc = document
		// this.uiChecker = setInterval(() => {
		if (self.gCinter.gCurrentControlCardUCI != null && self.controlCardDirty && self.gCinter.batchMode == false) {
			var self2 = self
			var cardData = self.gCinter.gCurrentControlCard

			/*
			A newly-created/draft control card has metadata and a UCI before it has
			an encoded JPEG image/blob.  Passing that draft through EXIF.getData
			throws inside exif.min.js and aborts Forge initialization, which also
			prevents later installed-inventory events from rebuilding the menu.
			Only decode cards that actually came from a JPEG; drafts use the normal
			render path below.
			*/
			var hasDecodableCardPayload = cardData && cardData.img && typeof cardData.img === 'object' &&
				cardData.file && typeof cardData.file === 'object' && typeof cardData.file.slice === 'function';
			if (hasDecodableCardPayload && typeof self.gCinter.LoadCinterCardFromMemory === 'function') {
				self.gCinter.LoadCinterCardFromMemory(cardData.img, cardData.file, (controlData) => {
					var props = {};
					try { props = JSON.parse((controlData && controlData.json_string) || '{}'); } catch (_) { props = {}; }

					self2.applyCardProperties(props, controlData || {});
					self2.resultDataUrl = cardData.dataUrl
					self2.controlCardDirty = false
					self.SyncHiddenGenerateFields(document)
					self2.PopulateUI()
				})
				return;
			}

			console.log('[Forge] dirty draft has no encoded card payload; rendering from metadata');
		}

		{
			self.renderPanelForCard(self.ensureDraftControlCard());
			self.SyncHiddenGenerateFields(document);
			self.UpdateGenViewers(() => {
				self.controlCardDirty = false;

				self.SyncHiddenGenerateFields(document);
				self.PopulateUI()
			})
		}

	},

	//Public
	HandleEvent: function (cinter, e) {
		if (!e) return false;
		// Command/Ctrl + Enter → submit Generate form (dispatcher-driven)
		if (e.type === 'keydown') {
			var isEnter = (e.key === 'Enter') || (e.keyCode === 13);
			var hasCmd = !!(e.metaKey || e.ctrlKey);
			if (isEnter && hasCmd) {
				try { e.preventDefault && e.preventDefault(); } catch (_) { }
				try { e.stopPropagation && e.stopPropagation(); } catch (_) { }
				var form = document.getElementById('prompt-form');
				if (form) {
					if (typeof form.requestSubmit === 'function') { form.requestSubmit(); }
					else { form.submit(); }
				}
				return false;
			}
		}

		if (this.gCinter.IsHostedBrowser?.()) {
			if (e.type === 'enter') {
				this.gCinter.ShowHTML();
				this.bindDrawerToggles(); this.syncDrawerAriaFromClasses();
				const prompt = document.querySelector('[data-gen-prompt]');
				if (prompt) prompt.hidden = true;
				const root = document.getElementById('forge-wrapper');
				// Keep the authored Forge panels and canvas. Until the shared
				// Experience Card data path is available, don't offer native actions.
				root?.querySelectorAll('button:not([data-toggle]), select, input, textarea, details[data-forge-save-menu]').forEach(control => { control.inert = true; });
				const title = root?.querySelector('.forge-drawer__header .panel-label');
				if (title) title.textContent = 'Forge · Experience Cards';
				this.gCinter.UpdateStatusBar('Experience Card access requires the synchronized Collection; not connected yet.');
				return true;
			}
			return false;
		}
		if (e.type == "enter") {
			this._forgeWorkspaceActive = true;
			this.instacardViewer = null
			this.instacardCanvasViewer = null
			this.gCinter.ShowHTML();
			this.bindDrawerToggles();
			this.syncDrawerAriaFromClasses();
			this.InitializeWorkspace();
			var self = this;
			setTimeout(function () {
				try {
					var promptField = self.getRenderedControlElement('prompt') || document.getElementById('prompt-textarea-input');
					if (promptField) {
						promptField.focus();
						var length = typeof promptField.value === "string" ? promptField.value.length : 0;
						if (typeof promptField.setSelectionRange === "function") {
							promptField.setSelectionRange(length, length);
						}
					}
				} catch (focusErr) {
					console.warn("ForgeWorkspace: unable to focus prompt field", focusErr);
				}
			}, 0);
		} else if (e.type === "exit") {
			this.teardownWorkspace();
		}

		return false;
	},

	UpdateCurrentWorkspace: function (commandDict) {
		this.controlCardDirty = false
		this.FillOptions()
	},
	//Public
	BuildAIImageStartCommand: function () {
		return "";
	},
	CanHandleCommand: function (commandName) {
		var command = String(commandName || "");
		return command === "toggle-left-drawer" || command === "toggle-right-drawer";
	},
	GetKeybindingContext: function () {
		return {
			workspace: "Forge",
			commands: [
				"toggle-left-drawer",
				"toggle-right-drawer"
			],
			capabilities: {
				leftDrawer: true,
				rightDrawer: true
			}
		};
	},
	HandleCommand: function (commandDict, commandEvent) {
		var command = String(
			(commandDict && (commandDict.name || commandDict.action || commandDict.value)) || ""
		);
		if (command === "toggle-left-drawer") return this.toggleDrawer("left");
		if (command === "toggle-right-drawer") return this.toggleDrawer("right");

		var action = commandDict && commandDict.dataset && commandDict.dataset.action ? String(commandDict.dataset.action) : "";
		if (action === "generate-prompt" || action === "prompt-generate") {
			return this.GenerateRandomPrompt(commandDict);
		} else if (action === "clear-prompt" || action === "prompt-clear") {
			return this.ClearPrompt(commandDict);
		} else if (action === "generate-title" || action === "title-generate") {
			return this.GenerateTitle(commandDict);
		} else if (action === "seed-randomize" || action === "seed-lock") {
			return this.ToggleRandom(commandDict);
		} else if (action === "save-to-collection") {
			try { console.log("[Forge.Save] HandleCommand save-to-collection"); } catch (_) { }
			return this.SaveCurrentCardToCollection();
		} else if (action === "save-artwork-as") {
			return this.ExportCurrentControlCard({ name: "jpeg-export" });
		} else if (commandDict.name == "style") {
			return this.UpdateStylePrompt(commandDict)
		} else if (commandDict.id == "model-select") {
			return this.ModelSelected(commandDict)
		} else if (commandDict.name == "generate-image" || commandDict.name == "prompt-submit-button") {
			var shiftGenerateMap = !!(commandEvent && commandEvent.shiftKey);
			if (!shiftGenerateMap && commandDict && commandDict.dataset) {
				shiftGenerateMap = commandDict.dataset.shiftClick === "1";
			}
			if (commandDict && commandDict.dataset) delete commandDict.dataset.shiftClick;

			var currentTemplateName = String(this.gCinter && this.gCinter.gCurrentTemplateName || "").trim();
			if (shiftGenerateMap && currentTemplateName.indexOf("CRAFTMASTER-World") === 0) {
				if (window.confirm("Update All Minecraft Maps?")) {
					return this.StartCraftMasterUpdateAll();
				}
				return false;
			}

			const form = document.getElementById('prompt-form');
			return this.StartPrimaryTemplateOperation(form);
		} else if (commandDict.title == "Generate Title") {
			return this.GenerateTitle(commandDict)
		} else if (commandDict.title == "Generate Prompt") {
			return this.GenerateRandomPrompt(commandDict)
		} else if (commandDict.title == "Clear Prompt") {
			return this.ClearPrompt(commandDict)
		} else if (commandDict.name == 'jpeg-export') {
			return this.ExportCurrentControlCard(commandDict)
		} else if (commandDict.name == 'uci-export') {
			return this.ExportCurrentControlCard(commandDict)
		} else if (commandDict.name == 'aictrl-export') {
			return this.ExportCurrentControlCard(commandDict)
		} else if (commandDict.name == 'template') {
			return this.UpdateTemplate(commandDict)
		} else if (commandDict.name == 'seed-randomize') {
			return this.ToggleRandom(commandDict)
		} else if (commandDict.name == "Swap Views") {
			return this.SwapViews(commandDict)
		} else {
			console.log("ForgeWorkspace HandleCommand " + commandDict.value)
		}
		return false
	},

	buildSaveDataForCurrentCard: function (saveIntent) {
		var currentCard = this.syncCurrentCardMetadataFromPanel();
		if (!currentCard) return null;

		var metadata = Object.assign({}, (currentCard.metadata && typeof currentCard.metadata === "object") ? currentCard.metadata : currentCard);
		var inheritedIntent = String(
			saveIntent ||
			currentCard.save_intent ||
			metadata.save_intent ||
			"auto"
		).trim().toLowerCase();
		var inheritedSourceUci = String(
			currentCard.source_uci ||
			metadata.source_uci ||
			metadata.base_uci ||
			metadata.original_uci ||
			""
		).trim();
		var activeUciString = (this.gCinter && this.gCinter.gCurrentControlCardUCI && this.gCinter.gCurrentControlCardUCI.getCardUCIString)
			? String(this.gCinter.gCurrentControlCardUCI.getCardUCIString() || "").trim()
			: "";


		var saveData = this.gCinter.controlCardIO.BuildEditableCardSaveData(currentCard, {
			metadata: metadata,
			saveIntent: inheritedIntent,
			currentUci: activeUciString,
			sourceUci: inheritedSourceUci,
			templateName: String(this.gCinter.gCurrentTemplateName || metadata.template_name || metadata.template || "").trim(),
			defaultDate: this.gCinter.controlCardIO.GetLocalISODateString(),
			defaultSteamName: (this.gCinter && this.gCinter.gSteamUser) ? this.gCinter.gSteamUser : "",
			defaultMachineName: (this.gCinter && this.gCinter.gMachineName) ? this.gCinter.gMachineName : "",
			defaultPoweredBy: "Powered by CinterForge",
			// Plugin save hooks may provide an explicit rendered artwork blob.
			// Forge does not know why a plugin wants to override or suppress inherited
			// artwork; it only honors the generic save contract.
			artOriginal: this.ResolveArtOriginalForSave(currentCard, metadata)
		});

		var plugin = this.GetCurrentTemplatePluginForSave();
		if (plugin && typeof plugin.PrepareSaveMetadata === "function") {
			try {
				saveData = plugin.PrepareSaveMetadata(this, saveData, currentCard) || saveData;
			} catch (e) {
				console.error("[Forge][FATAL] PrepareSaveMetadata failed", e);
				throw e;
			}
		}

		// Final authority is the active Forge template, not stale metadata copied
		// from a previously selected Collection/CraftMaster card.
		saveData = this.NormalizeSaveDataForActiveTemplate(saveData, currentCard) || saveData;
		return saveData;
	},

	NormalizeSaveDataForActiveTemplate: function (saveData, currentCard) {
		if (!saveData) return saveData;
		var metadata = saveData.metadata && typeof saveData.metadata === "object" ? saveData.metadata : saveData;
		// The saved card owns its template identity. The active UI selection is
		// only a default for a new card with no persisted template.
		var templateName = String(
			metadata.template_name || metadata.template || metadata.template_id || metadata.templateId ||
			saveData.template_name || saveData.template || saveData.template_id || saveData.templateId ||
			(this.gCinter && this.gCinter.gCurrentTemplateName) ||
			""
		).trim();

		if (templateName.indexOf("AICTRLCT") === 0) {
			templateName = "AICTRL" + templateName.substring(8);
		}

		if (templateName) {
			saveData.template_name = templateName;
			saveData.template = templateName;
			saveData.template_id = templateName;
			saveData.templateId = templateName;
			metadata.template_name = templateName;
			metadata.template = templateName;
			metadata.template_id = templateName;
			metadata.templateId = templateName;
		}

		if (templateName.indexOf("AICTRL-Full-") === 0) {
			var controlFolder = templateName.substring("AICTRL-Full-".length) || "Gold";
			saveData.card_category = "Control";
			saveData.card_section = "Control";
			saveData.card_folder = controlFolder;
			saveData.cf_card_type = "control-card";
			saveData.kind = "control";
			metadata.card_category = "Control";
			metadata.card_section = "Control";
			metadata.card_folder = controlFolder;
			metadata.cf_card_type = "control-card";
			metadata.kind = "control";
		}


		if (currentCard) {
			currentCard.metadata = metadata;
			currentCard.template_name = metadata.template_name;
			currentCard.card_category = metadata.card_category;
			currentCard.cf_card_type = metadata.cf_card_type;
			try { currentCard.json_string = JSON.stringify(metadata || {}); } catch (_) { }
		}
		return saveData;
	},

	renderCurrentCardForSave: function () {
		var self = this;
		return new Promise(function (resolve, reject) {
			var currentCard = self.gCinter && self.gCinter.gCurrentControlCard ? self.gCinter.gCurrentControlCard : null;
			if (!currentCard) {
				reject(new Error("No current control card to save."));
				return;
			}

			/*
			Final save must render a fresh PANEL/CARD compositor pass.

			Windows/CEF/WebGL can intermittently report compositor completion before
			the GPU/canvas readback is actually valid.  That produces a tiny, black
			5KB-ish JPEG even though the previous/next render works.  Mac usually
			flushes fast enough that the race is not visible, but the save path must
			not depend on that timing.

			Do not call UpdateGenViewers() here: that UI path also renders the artwork
			canvas and invokes a shared callback chain, which can hand back the wrong
			image.  Instead, retry the same direct panel compositor render after a
			frame flush only when the result is missing or blank.
			*/
			var artBlob = currentCard.__saveArtworkOriginalBlob || currentCard.art_original || self._finalImageBlob || null;
			if (artBlob instanceof Blob && artBlob.size) {
				try { revokeArtObjectUrl(currentCard); } catch (_) { }
				currentCard.art_original = artBlob;
			}

			function isCardJpeg(value) {
				return typeof value === "string" && value.indexOf("data:image/") === 0 && value.length > 128;
			}

			function restoreState(oldWaiting, oldGenerating, oldPanelMode, oldCanvasMode) {
				self.waitingForProgress = oldWaiting;
				self.isGenerating = oldGenerating;
				self.panelMode = oldPanelMode;
				self.canvasMode = oldCanvasMode;
			}

			function waitForCompositorFlush(callback) {
				try {
					requestAnimationFrame(function () {
						requestAnimationFrame(function () {
							setTimeout(callback, 50);
						});
					});
				} catch (_) {
					setTimeout(callback, 100);
				}
			}

			function buildFinalRenderArtwork(artworkUrl) {
				var renderArtwork = artworkUrl;
				try {
					var templateName = String(self.gCinter && self.gCinter.gCurrentTemplateName || "").trim();
					var plugin = templateName && self.gCinter && typeof self.gCinter.GetCinterForgePlugin === "function"
						? self.gCinter.GetCinterForgePlugin(templateName)
						: null;
					if (plugin && typeof plugin.GetRenderAssetList === "function") {
						var assetList = plugin.GetRenderAssetList("", currentCard && currentCard.metadata ? currentCard.metadata : {}, currentCard);
						renderArtwork = {
							image_url: artworkUrl,
							progress_url: "",
							assets: assetList
						};
					}
				} catch (e) {
					console.warn("[Forge] failed to build final save artwork payload", e);
					renderArtwork = artworkUrl;
				}
				return renderArtwork;
			}

			function renderNow() {
				var maxAttempts = 3;
				var settled = false;

				function attemptRender(attempt) {
					if (settled) return;

					var oldWaiting = self.waitingForProgress;
					var oldGenerating = self.isGenerating;
					var oldPanelMode = self.panelMode;
					var oldCanvasMode = self.canvasMode;
					var completed = false;

					/* Force final card artwork, not progress state. */
					self.waitingForProgress = false;
					self.isGenerating = false;
					self.panelMode = "card";
					self.canvasMode = "artwork";

					var template_url = self.buildTemplateSource(self.gCinter && self.gCinter.gCurrentControlCard, self.gCinter.gCurrentTemplateName);
					var artworkUrl = self.getActiveArtworkRenderUrl("./Assets/Images/ArtworkPlaceHolder.png", false);
					var renderArtwork = buildFinalRenderArtwork(artworkUrl);

					var timer = setTimeout(function () {
						if (completed || settled) return;
						completed = true;
						restoreState(oldWaiting, oldGenerating, oldPanelMode, oldCanvasMode);

						if (attempt < maxAttempts) {
							console.warn("[Forge] final save compositor timed out; retrying", {
								attempt: attempt,
								nextAttempt: attempt + 1,
								template: template_url || ""
							});
							waitForCompositorFlush(function () { attemptRender(attempt + 1); });
							return;
						}

						settled = true;
						reject(new Error("Timed out rendering final card in browser compositor."));
					}, 15000);

					self.RenderGeneratePanelCard(template_url, function (panelJpegData) {
						if (completed || settled) return;
						completed = true;
						clearTimeout(timer);
						restoreState(oldWaiting, oldGenerating, oldPanelMode, oldCanvasMode);

						var descriptor = self.DescribeRenderedJpegValue ? self.DescribeRenderedJpegValue(panelJpegData) : typeof panelJpegData;

						function retryOrReject(reason) {
							if (attempt < maxAttempts) {
								console.warn("[Forge] final save compositor produced invalid JPEG; retrying", {
									reason: reason,
									attempt: attempt,
									nextAttempt: attempt + 1,
									panel: descriptor,
									template: template_url || ""
								});
								waitForCompositorFlush(function () { attemptRender(attempt + 1); });
								return;
							}

							settled = true;
							reject(new Error(reason + ". panel=" + descriptor));
						}

						if (!isCardJpeg(panelJpegData)) {
							retryOrReject("Final panel compositor returned no card JPEG");
							return;
						}

						Promise.resolve(
							self.IsLikelyBlankImageDataUrl ? self.IsLikelyBlankImageDataUrl(panelJpegData) : false
						).then(function (isBlank) {
							if (settled) return;

							if (isBlank) {
								var lastPanelJpeg = self._lastPanelCardJpegData || "";
								if (isCardJpeg(lastPanelJpeg) && lastPanelJpeg !== panelJpegData) {
									Promise.resolve(self.IsLikelyBlankImageDataUrl ? self.IsLikelyBlankImageDataUrl(lastPanelJpeg) : false).then(function (lastIsBlank) {
										if (settled) return;
										if (!lastIsBlank) {
											console.warn("[Forge] final save compositor returned blank JPEG; using last non-blank panel render", {
												attempt: attempt,
												panel: descriptor,
												lastPanel: self.DescribeRenderedJpegValue ? self.DescribeRenderedJpegValue(lastPanelJpeg) : typeof lastPanelJpeg
											});
											settled = true;
											resolve(lastPanelJpeg);
											return;
										}
										retryOrReject("Browser compositor produced a blank final card JPEG");
									}).catch(function () {
										retryOrReject("Browser compositor produced a blank final card JPEG");
									});
									return;
								}

								retryOrReject("Browser compositor produced a blank final card JPEG");
								return;
							}

							console.log("[Forge] final save using direct panel compositor JPEG", {
								source: "direct-panel-render",
								bytes: panelJpegData.length,
								attempt: attempt,
								template: template_url || ""
							});
							settled = true;
							resolve(panelJpegData);
						}).catch(function (blankCheckError) {
							console.warn("[Forge] final save blank-check failed; accepting non-empty compositor JPEG", blankCheckError);
							console.log("[Forge] final save using direct panel compositor JPEG", {
								source: "direct-panel-render",
								bytes: panelJpegData.length,
								attempt: attempt,
								template: template_url || ""
							});
							settled = true;
							resolve(panelJpegData);
						});
					}, renderArtwork, false);
				}

				attemptRender(1);
			}

			if (currentCard.art_original instanceof Blob && (!currentCard.artDataUrl || !String(currentCard.artDataUrl).startsWith("data:"))) {
				self.ensureArtDataUrl(currentCard, renderNow);
				return;
			}

			renderNow();
		});
	},

	GetCurrentTemplatePluginForSave: function () {
		// The card being edited owns its template identity. A previously selected
		// template must never redirect Save to another assistant's plugin.
		var cinter = this.gCinter;
		var card = cinter && cinter.gCurrentControlCard;
		var metadata = card && card.metadata || {};
		var templateName = String(
			metadata.template_name || metadata.template ||
			(card && card.template_name) || (cinter && cinter.gCurrentTemplateName) || ""
		).trim();
		if (!templateName || !cinter || typeof cinter.GetCinterForgePlugin !== "function") {
			throw new Error("Forge Save requires a registered template plugin");
		}
		var plugin = cinter.GetCinterForgePlugin(templateName);
		if (!plugin) {
			throw new Error("Forge Save plugin is not registered: " + templateName);
		}
		return plugin;
	},

	FetchCardAssetBlob: function (assetDef) {
		var self = this;
		return new Promise(function (resolve) {
			assetDef = assetDef || {};
			var blob = assetDef.blob || assetDef.file || assetDef.data || null;
			if (blob instanceof Blob) {
				resolve(Object.assign({}, assetDef, { blob: blob, mime: assetDef.mime || blob.type || "application/octet-stream" }));
				return;
			}

			var url = String(assetDef.url || assetDef.href || "").trim();
			if (!url) {
				resolve(null);
				return;
			}

			var fetchUrl = self.AbsoluteTemplateOperationURL ? self.AbsoluteTemplateOperationURL(url) : url;
			fetch(fetchUrl + (fetchUrl.indexOf("?") >= 0 ? "&" : "?") + "_=" + Date.now(), { cache: "no-store" })
				.then(function (response) {
					if (!response || !response.ok) {
						try { console.warn("[Forge.Save] card asset fetch failed", { status: response && response.status, url: fetchUrl, required: assetDef.required !== false, path: assetDef.path || assetDef.id || "" }); } catch (_) { }
						return null;
					}
					return response.blob();
				})
				.then(function (fetchedBlob) {
					if (!fetchedBlob || !fetchedBlob.size) {
						resolve(null);
						return;
					}
					var expectedMime = String(assetDef.mime || "").toLowerCase();
					var fetchedMime = String(fetchedBlob.type || "").toLowerCase();
					if (expectedMime.indexOf("image/") === 0 && fetchedMime && fetchedMime.indexOf("image/") !== 0) {
						resolve(null);
						return;
					}
					resolve(Object.assign({}, assetDef, {
						blob: fetchedBlob,
						mime: assetDef.mime || fetchedBlob.type || "application/octet-stream"
					}));
				})
				.catch(function (error) {
					try { console.warn("[Forge.Save] card asset fetch threw", { error: String(error && error.message || error), url: fetchUrl, required: assetDef.required !== false, path: assetDef.path || assetDef.id || "" }); } catch (_) { }
					resolve(null);
				});
		});
	},

	PrepareGeneratePayloadWithPlugin: function (formJSON, formElement) {
		var payload = Object.assign({}, formJSON || {});
		var plugin = this.GetCurrentTemplatePlugin();
		var cfg = this.GetCurrentTemplateHostConfig ? this.GetCurrentTemplateHostConfig() : null;
		var hook = null;
		if (cfg && typeof cfg.prepareGeneratePayload === "function") hook = cfg.prepareGeneratePayload;
		else if (plugin && typeof plugin.PrepareGeneratePayload === "function") hook = plugin.PrepareGeneratePayload.bind(plugin);
		if (hook) {
			try {
				payload = hook(payload, this, document) || payload;
			} catch (e) {
				console.warn("[Forge] prepareGeneratePayload failed", e);
			}
		}
		return payload;
	},

	NotifyTemplatePluginCardSaved: function (saveData, savedPath, cardAssets) {
		var plugin = this.GetCurrentTemplatePluginForSave ? this.GetCurrentTemplatePluginForSave() : this.GetCurrentTemplatePlugin();
		if (plugin && typeof plugin.OnCardSaveComplete === "function") {
			try {
				plugin.OnCardSaveComplete(this, saveData || {}, savedPath || "", cardAssets || []);
			} catch (e) {
				console.warn("[Forge] OnCardSaveComplete failed", e);
			}
		}
	},


	GetGeneratedDepthAssetDefsForSave: function () {
		var base = this.viewerServiceBase || (this.gCinter && typeof this.gCinter.GetViewerServiceBase === "function" ? this.gCinter.GetViewerServiceBase() : "");
		if (!base) return [];
		base = String(base).replace(/\/$/, "");

		return [
			{
				id: "current_image_depth_uint16",
				path: "assets/depth/current_image_depth_uint16.png",
				name: "current_image_depth_uint16.png",
				mime: "image/png",
				kind: "image",
				type: "depth_uint16_png",
				role: "depth-map",
				url: base + (window.CINTERFORGE_DESKTOP_HOST === true ? "/native/forge-image?" : "/aistep?") + "current_image_depth_uint16.png",
				optional: true,
				metadata: { source: "Depth Anything V2", near_is_high: true }
			},
			{
				id: "current_image_depth_preview",
				path: "assets/depth/current_image_depth_preview.jpg",
				name: "current_image_depth_preview.jpg",
				mime: "image/jpeg",
				kind: "image",
				type: "depth_preview_jpg",
				role: "depth-preview",
				url: base + (window.CINTERFORGE_DESKTOP_HOST === true ? "/native/forge-image?" : "/aistep?") + "current_image_depth_preview.jpg",
				optional: true,
				metadata: { source: "Depth Anything V2", near_is_high: true }
			}
		];
	},

	BuildCardAssetsForSave: async function (saveData) {
		var plugin = this.GetCurrentTemplatePluginForSave();
		var card = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
		var metadata = (saveData && saveData.metadata && typeof saveData.metadata === "object")
			? saveData.metadata
			: ((card && card.metadata) ? card.metadata : (saveData || {}));
		var assetDefs = [];

		if (plugin && typeof plugin.GetCardAssetsForSave === "function") {
			try {
				// Plugins may resolve their own assets asynchronously. Await the
				// registered plugin rather than treating a Promise as an empty list.
				assetDefs = await plugin.GetCardAssetsForSave(this, metadata, card) || [];
			} catch (e) {
				console.error("[Forge][FATAL] GetCardAssetsForSave failed", e);
				throw e;
			}
		}

		if (!Array.isArray(assetDefs)) {
			throw new Error("Registered plugin GetCardAssetsForSave must return an array");
		}
		assetDefs = assetDefs.concat(this.GetGeneratedDepthAssetDefsForSave());
		if (!assetDefs.length) return [];

		// Card payload entries must have stable, unique portable identities.
		// Silently accepting duplicates makes the saved card ambiguous on reload.
		var seenAssetPaths = new Set();
		for (var assetIndex = 0; assetIndex < assetDefs.length; assetIndex++) {
			var saveAsset = assetDefs[assetIndex];
			var savePath = String(saveAsset && (saveAsset.path || saveAsset.id) || "").trim();
			if (!savePath || savePath.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(savePath) || savePath.split("/").includes("..")) {
				throw new Error("Invalid portable card asset path: " + savePath);
			}
			if (seenAssetPaths.has(savePath)) {
				throw new Error("Duplicate card asset path: " + savePath);
			}
			seenAssetPaths.add(savePath);
		}

		var out = [];
		for (var i = 0; i < assetDefs.length; i++) {
			var assetDef = assetDefs[i] || {};
			// Plugins may supply freshly created card bytes directly. Do not fetch
			// a remote URL when the authoritative local JPEG is already available.
			var directBlob = assetDef.blob instanceof Blob && assetDef.blob.size ? assetDef.blob : null;
			var cachedBlob = this._experienceAssetBlobCache && this._experienceAssetBlobCache.get(assetDef.path || assetDef.id);
			var localBlob = directBlob || (cachedBlob instanceof Blob && cachedBlob.size ? cachedBlob : null);
			var resolved = localBlob ? Object.assign({}, assetDef, { blob: localBlob }) : await this.FetchCardAssetBlob(assetDef);
			if (resolved && resolved.blob instanceof Blob && resolved.blob.size) {
				out.push(resolved);
				continue;
			}

			if (assetDef.required === false || assetDef.optional === true) {
				console.warn("[Forge.Save] optional plugin save asset did not resolve; skipping", { path: assetDef.path || assetDef.id || "", url: assetDef.url || assetDef.src || "" });
				continue;
			}

			console.error("[Forge][FATAL] required plugin save asset did not resolve", assetDef);
			throw new Error("[Forge][FATAL] required plugin save asset did not resolve: " + String((assetDef && (assetDef.path || assetDef.url || assetDef.id)) || i));
		}
		return out;
	},


	BlobToDataUrl: function (blob) {
		return new Promise(function (resolve) {
			if (!(blob instanceof Blob) || !blob.size) {
				resolve("");
				return;
			}
			var reader = new FileReader();
			reader.onloadend = function () {
				resolve(typeof reader.result === "string" ? reader.result : "");
			};
			reader.onerror = function () { resolve(""); };
			reader.readAsDataURL(blob);
		});
	},

	DescribeRenderedJpegValue: function (value) {
		try {
			if (typeof value === "string") {
				return "string len=" + value.length + " prefix=" + value.substring(0, 32);
			}
			if (value instanceof Blob) {
				return "Blob type=" + String(value.type || "") + " size=" + String(value.size || 0);
			}
			if (value instanceof ArrayBuffer) {
				return "ArrayBuffer byteLength=" + String(value.byteLength || 0);
			}
			if (value && value.buffer instanceof ArrayBuffer) {
				return Object.prototype.toString.call(value) + " byteLength=" + String(value.byteLength || 0);
			}
			return Object.prototype.toString.call(value);
		} catch (_) {
			return "<uninspectable>";
		}
	},

	NormalizeRenderedJpegDataUrl: function (value) {
		var self = this;
		return new Promise(function (resolve) {
			try {
				if (typeof value === "string" && value.indexOf("data:image/") === 0 && value.length > 128) {
					resolve(value);
					return;
				}

				if (value instanceof Blob && value.size > 0) {
					var reader = new FileReader();
					reader.onloadend = function () {
						var dataUrl = typeof reader.result === "string" ? reader.result : "";
						resolve(dataUrl.indexOf("data:image/") === 0 && dataUrl.length > 128 ? dataUrl : "");
					};
					reader.onerror = function () { resolve(""); };
					reader.readAsDataURL(value);
					return;
				}

				resolve("");
			} catch (e) {
				console.warn("[Forge] NormalizeRenderedJpegDataUrl failed", self.DescribeRenderedJpegValue(value), e);
				resolve("");
			}
		});
	},

	IsLikelyBlankImageDataUrl: function (dataUrl) {
		return new Promise(function (resolve) {
			var src = String(dataUrl || "");
			if (!src || src.indexOf("data:image/") !== 0) {
				resolve(false);
				return;
			}
			var img = new Image();
			img.onload = function () {
				try {
					var w = img.naturalWidth || img.width || 0;
					var h = img.naturalHeight || img.height || 0;
					if (!w || !h) { resolve(true); return; }

					var canvas = document.createElement("canvas");
					var sampleW = Math.min(64, w);
					var sampleH = Math.min(64, h);
					canvas.width = sampleW;
					canvas.height = sampleH;
					var ctx = canvas.getContext("2d");
					if (!ctx) { resolve(false); return; }
					ctx.drawImage(img, 0, 0, sampleW, sampleH);
					var pixels = ctx.getImageData(0, 0, sampleW, sampleH).data;
					var maxChannel = 0;
					var minChannel = 255;
					var litPixels = 0;
					for (var i = 0; i < pixels.length; i += 4) {
						var r = pixels[i] || 0;
						var g = pixels[i + 1] || 0;
						var b = pixels[i + 2] || 0;
						var a = pixels[i + 3];
						if (a === 0) continue;
						maxChannel = Math.max(maxChannel, r, g, b);
						minChannel = Math.min(minChannel, r, g, b);
						if (r > 12 || g > 12 || b > 12) litPixels++;
					}
					resolve(maxChannel <= 8 && litPixels === 0 && (maxChannel - minChannel) <= 8);
				} catch (e) {
					console.warn("[Forge] blank-image check failed", e);
					resolve(false);
				}
			};
			img.onerror = function () { resolve(false); };
			img.src = src;
		});
	},

	ShouldInheritCardArtworkForSave: function (currentCard, metadata) {
		var plugin = this.GetCurrentTemplatePluginForSave();
		if (!plugin || typeof plugin.ShouldInheritCardArtworkForSave !== "function") return true;
		try {
			return plugin.ShouldInheritCardArtworkForSave(this, metadata || (currentCard && currentCard.metadata) || {}, currentCard) !== false;
		} catch (e) {
			console.warn("[Forge] ShouldInheritCardArtworkForSave failed", e);
			return true;
		}
	},

	ShouldUseCardAssetAsLegacyArtworkFallback: function (saveData, cardAssets) {
		var plugin = this.GetCurrentTemplatePluginForSave();
		if (!plugin || typeof plugin.ShouldUseCardAssetAsLegacyArtworkFallback !== "function") return true;
		try {
			var card = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
			var metadata = (card && card.metadata) ? card.metadata : (saveData && saveData.metadata ? saveData.metadata : saveData || {});
			return plugin.ShouldUseCardAssetAsLegacyArtworkFallback(this, metadata, card, saveData, cardAssets || []) !== false;
		} catch (e) {
			console.warn("[Forge] ShouldUseCardAssetAsLegacyArtworkFallback failed", e);
			return true;
		}
	},

	ResolveArtOriginalForSave: function (currentCard, metadata) {
		if (currentCard && currentCard.__saveArtworkOriginalBlob instanceof Blob && currentCard.__saveArtworkOriginalBlob.size) {
			return currentCard.__saveArtworkOriginalBlob;
		}

		if (this.ShouldInheritCardArtworkForSave(currentCard, metadata) === false) {
			return null;
		}

		return (currentCard && currentCard.art_original) || this._finalImageBlob || null;
	},

	GetTemplateArtworkForSave: async function (currentCard) {
		var plugin = this.GetCurrentTemplatePluginForSave();
		if (!plugin || typeof plugin.GetCardArtworkBlobForSave !== "function") return null;

		try {
			var metadata = currentCard && currentCard.metadata ? currentCard.metadata : {};
			var artwork = await plugin.GetCardArtworkBlobForSave(this, metadata, currentCard);
			if (artwork instanceof Blob && artwork.size) return artwork;

			if (typeof artwork === "string" && artwork.indexOf("data:image/") === 0) {
				return await fetch(artwork).then(function (r) { return r.blob(); });
			}
		} catch (e) {
			console.warn("[Forge] GetCardArtworkBlobForSave failed", e);
		}
		return null;
	},

	EnsureFinalArtworkForSave: async function () {
		var currentCard = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
		if (!currentCard) return null;

		currentCard.__saveArtworkOriginalBlob = null;
		currentCard.__saveArtworkOriginalDataUrl = "";

		var pluginArtwork = await this.GetTemplateArtworkForSave(currentCard);
		if (pluginArtwork instanceof Blob && pluginArtwork.size) {
			var pluginArtworkDataUrl = await this.BlobToDataUrl(pluginArtwork);
			currentCard.__saveArtworkOriginalBlob = pluginArtwork;
			currentCard.__saveArtworkOriginalDataUrl = pluginArtworkDataUrl;

			// The plugin-provided save artwork is authoritative for this save.
			// Replace the loaded card's inherited/stale artwork immediately so the
			// final card render, BuildEditableCardSaveData, and SaveCardWithMetadata
			// all see the same current artwork blob.
			try { revokeArtObjectUrl(currentCard); } catch (_) { }
			currentCard.art_original = pluginArtwork;
			currentCard.artDataUrl = pluginArtworkDataUrl;
			return pluginArtwork;
		}

		if (this.ShouldInheritCardArtworkForSave(currentCard, currentCard.metadata || {}) === false) {
			return null;
		}

		if (currentCard.art_original instanceof Blob && currentCard.art_original.size) {
			return currentCard.art_original;
		}

		if (!(this._finalImageBlob instanceof Blob) || !this._finalImageBlob.size) {
			try {
				this._finalImageBlob = await this.FetchFinalImageBlob();
			} catch (e) {
				console.warn("[Forge] FetchFinalImageBlob failed during save", e);
			}
		}

		if (this._finalImageBlob instanceof Blob && this._finalImageBlob.size) {
			currentCard.art_original = this._finalImageBlob;
			if (!currentCard.artDataUrl || String(currentCard.artDataUrl).indexOf("data:image/") !== 0) {
				currentCard.artDataUrl = await this.BlobToDataUrl(this._finalImageBlob);
			}
			return this._finalImageBlob;
		}

		return null;
	},

	SaveCurrentCardToCollection: async function () {
		try {
			try { console.log("[Forge.Save] begin", { templateName: this.gCinter.gCurrentTemplateName }); } catch (_) { }

			var activeTemplateName = String((this.gCinter && this.gCinter.gCurrentTemplateName) || "").trim();
			try { console.log("[Forge.Save] begin", { templateName: activeTemplateName, session: this.gCinter && this.gCinter.GetCurrentForgeSession ? this.gCinter.GetCurrentForgeSession() : null }); } catch (_) { }
			this.SyncHiddenGenerateFields(document);
			try { console.log("[Forge.Save] hidden fields synced"); } catch (_) { }
			await this.EnsureFinalArtworkForSave();
			try { console.log("[Forge.Save] final artwork ensured", { hasCurrentCard: !!(this.gCinter && this.gCinter.gCurrentControlCard), hasArtOriginal: !!(this.gCinter && this.gCinter.gCurrentControlCard && this.gCinter.gCurrentControlCard.art_original) }); } catch (_) { }
			var saveData = this.buildSaveDataForCurrentCard();
			try { console.log("[Forge.Save] saveData built", { uci: saveData && saveData.uci, category: saveData && saveData.card_category, type: saveData && saveData.cf_card_type, template: saveData && (saveData.template_name || saveData.template), folder: saveData && saveData.card_folder, section: saveData && saveData.card_section }); } catch (_) { }
			if (!saveData) {
				this.gCinter.UpdateStatusBar("No card to save.", {
					origin: "forge.save.collection",
					state: "warning"
				});
				return false;
			}
			var cardAssets = await this.BuildCardAssetsForSave(saveData);
			try { console.log("[Forge.Save] card assets built", { count: cardAssets ? cardAssets.length : 0 }); } catch (_) { }
			if (cardAssets && cardAssets.length) {
				saveData.card_assets = cardAssets;

				// writeEXIF still needs an artwork block for legacy card readers.
				// Plugins can opt out when their saved assets are source material rather
				// than the rendered artwork that should represent the card.
				if (!(saveData.art_original instanceof Blob) && this.ShouldUseCardAssetAsLegacyArtworkFallback(saveData, cardAssets) !== false) {
					for (var assetIndex = 0; assetIndex < cardAssets.length; assetIndex++) {
						var candidateAsset = cardAssets[assetIndex];
						if (candidateAsset && candidateAsset.blob instanceof Blob && String(candidateAsset.mime || candidateAsset.blob.type || "").indexOf("image/") === 0) {
							saveData.art_original = candidateAsset.blob;
							break;
						}
					}
				}
			}
			var preparedSaveData = await this.gCinter.PrepareSaveRequest(saveData);
			try { console.log("[Forge.Save] save request prepared", { uci: preparedSaveData && preparedSaveData.uci, uci_type_code: preparedSaveData && preparedSaveData.uci_type_code, category: preparedSaveData && preparedSaveData.card_category, template: preparedSaveData && (preparedSaveData.template_name || preparedSaveData.template) }); } catch (_) { }
			this.ApplyUCIToCurrentCardAndUI(preparedSaveData.uci);
			preparedSaveData.number = (this.gCinter.GetCurrentUCI && this.gCinter.GetCurrentUCI()) ? String(this.gCinter.GetCurrentUCI().number || preparedSaveData.number || "") : (preparedSaveData.number || "");
			var jpeg_data = await this.renderCurrentCardForSave();
			try { console.log("[Forge.Save] card rendered", { jpeg: this.DescribeRenderedJpegValue ? this.DescribeRenderedJpegValue(jpeg_data) : typeof jpeg_data }); } catch (_) { }
			if (await this.IsLikelyBlankImageDataUrl(jpeg_data)) {
				throw new Error("Browser compositor produced a blank card JPEG; refusing to save black card.");
			}
			var savedPath = await this.gCinter.SaveCardWithMetadataAsync(preparedSaveData, jpeg_data);
			try { console.log("[Forge.Save] saved", { savedPath: savedPath, uci: preparedSaveData && preparedSaveData.uci }); } catch (_) { }
			this.NotifyTemplatePluginCardSaved(preparedSaveData, savedPath, cardAssets || []);
			this.RememberSavedForgeCardForCollection(preparedSaveData, savedPath);
			this.ImageSaved(preparedSaveData.uci, savedPath);
		} catch (e) {
			console.error("SaveCurrentCardToCollection failed", e);
			var message = String(e && e.message ? e.message : e || "unknown error");
			this.gCinter.UpdateStatusBar("Save failed: " + message, {
				origin: "forge.save.collection",
				state: "error"
			});
		}
		return false;
	},

	loadCardFromURL: function (imageUrl, source) {
		const self = this;

		this.gCinter.DownloadCard(imageUrl, null, (cb_data, dataURL, img, file) => {
			self.gCinter.LoadCinterCardFromMemory(img, file, (cardData) => {

				// revoke old art url when switching cards
				if (self.gCinter.gCurrentControlCard && self.gCinter.gCurrentControlCard !== cardData) {
					revokeArtObjectUrl(self.gCinter.gCurrentControlCard);
				}

				// basic wiring
				cardData.file = file;
				cardData.img = img;

				// parse metadata once
				let metadata = {};
				try { metadata = JSON.parse(cardData.json_string); }
				catch (e) { console.warn("[Generate] failed to parse card metadata", e); }
				cardData.metadata = metadata;

				// The loaded card determines the Forge template kind for this session,
				// but state is owned by Cinter.ApplicationState rather than scattered globals.
				var appState = self.GetApplicationState ? self.GetApplicationState() : ((self.gCinter && typeof self.gCinter.GetApplicationState === "function") ? self.gCinter.GetApplicationState() : null);
				var activeKind = appState ? appState.getCardTypeForCard(cardData) : (self.GetTemplateKindForCard ? self.GetTemplateKindForCard(cardData) : "aictrl-full");
				// A loaded card owns its template identity. Do not replace it with the
				// previously selected session template before plugin reconstruction.
				if (!appState || typeof appState.ResolveTemplateForCard !== "function") {
					throw new Error("Forge cannot load card: application session registry is unavailable");
				}
				var activeTemplateName = appState.ResolveTemplateForCard(cardData, activeKind);
				if (!activeTemplateName) {
					throw new Error("Forge cannot resolve the saved card template");
				}
				activeTemplateName = self.NormalizeForgeTemplateName ? self.NormalizeForgeTemplateName(activeTemplateName) : activeTemplateName;
				if (appState) appState.rememberSelectedCard(cardData, activeKind, "", activeTemplateName);
				else self.gCinter.gCurrentTemplateName = activeTemplateName;
				self.canvasMode = "artwork";
				self.panelMode = "card";

				// set current card
				self.gCinter.gCurrentControlCard = cardData;
				self.activeControlCardSource = source || null;
				self.gCinter.gCurrentControlCardUCI = metadata.uci ? new UCI(metadata.uci) : null;
				self.applyCardProperties(metadata, cardData);

				// ensure a stable blob url exists (creates once)
				getOrCreateArtObjectUrl(cardData);

				// keep resultDataUrl as the CONTROL CARD image if you already had it
				// (don’t force it to the art image)
				self.resultDataUrl = (typeof dataURL === "string" && dataURL.startsWith("data:")) ? dataURL : self.resultDataUrl;

				self.controlCardDirty = true;

				self.EnsureCurrentTemplateLoaded({ forceReload: true }).then(function () {
					return self.RefreshCurrentTemplatePluginForCard ? self.RefreshCurrentTemplatePluginForCard(cardData) : Promise.resolve();
				}).then(function () {
					self.renderPanelForCard(cardData);
					self.UpdateGenViewers(() => {
						self.controlCardDirty = false;
						self.SyncHiddenGenerateFields(document);
						self.PopulateUI();
						self.setImportedControlCardClearState();
						self.ForceReselectCurrentTemplate("forge-load-card-" + String(source || ""), 50);
					});
				}).catch(function (error) {
					console.error("[Forge][FATAL] Saved card plugin initialization failed", error);
					self.controlCardDirty = true;
					if (typeof self.ShowError === "function") self.ShowError(error.message || String(error));
				});
			});
		});

		return false;
	},




	applyCardProperties: function (props, cardData) {
		if (!props || typeof props !== "object") {
			return;
		}

		var doc = document;
		if (!doc) return;

		var currentCard = cardData || this.ensureDraftControlCard();
		if (!currentCard.metadata || typeof currentCard.metadata !== "object") {
			currentCard.metadata = Object.assign({}, props);
		} else {
			currentCard.metadata = Object.assign({}, currentCard.metadata, props);
		}

		function setInputValue(id, value) {
			if (value === undefined || value === null) return false;
			var el = doc.getElementById(id);
			if (!el) return false;
			el.value = value;
			return true;
		}

		function setCheckedValue(id, value) {
			if (value === undefined || value === null) return false;
			var el = doc.getElementById(id);
			if (!el) return false;
			el.checked = (value === true || value === "true" || value === "1" || value === 1);
			return true;
		}

		if (props.prompt || props.prompt_text) {
			setInputValue("prompt-textarea-input", props.prompt || props.prompt_text);
		}

		if (props.template_name) {
			var propertyTemplateName = this.GetLockedTemplateNameForCurrentSession() || props.template_name;
			this.EnsureTemplatePluginOption(propertyTemplateName);
			setInputValue("template-select", propertyTemplateName);
			this.gCinter.gCurrentTemplateName = propertyTemplateName;

			if (this.gCinter.gCurrentTemplateName.includes("AICTRLCT")) {
				this.gCinter.gCurrentTemplateName = "AICTRL" + this.gCinter.gCurrentTemplateName.substring(8);
			}
			this.SyncTemplateDescriptorField();
		}

		if (props.seed_randomize !== undefined) {
			// We just loaded a prompt. Make user override.
			setInputValue("seed-randomize-hidden", props.seed_randomize);
			setCheckedValue("seed-randomize", props.seed_randomize);
		}

		var sourceImageField = doc.getElementById("source-image-uri");
		if (cardData && cardData.source_image_url) {
			console.log("New droploader image");
			if (sourceImageField) sourceImageField.value = props.source_image_uri || "";
			if (window.DropUploader && typeof DropUploader.setFromDataUrl === "function") {
				DropUploader.setFromDataUrl(cardData.source_image_url, {
					component: '[data-dropUploader-name="imageSource"]',
					name: props.source_image_uri || "",
					mime: "image/jpg",
					replace: false
				});
			}
		} else {
			// Preserve the serialized source_image_uri property even when the card
			// does not embed a source-image blob.  Older cards loaded this field from
			// metadata only, and clearing it here made newly-saved cards appear to
			// lose their properties on reload.
			if (sourceImageField && props.source_image_uri !== undefined && props.source_image_uri !== null) {
				sourceImageField.value = props.source_image_uri || "";
			}
			if (!props.source_image_uri && window.DropUploader && typeof DropUploader.clear === "function") {
				DropUploader.clear('[data-dropUploader-name="imageSource"]');
			}
		}

		this.refreshSourceImagePreviewFromState();

		try {
			currentCard.json_string = JSON.stringify(currentCard.metadata || {});
		} catch (_) { }

		this.renderPanelForCard(currentCard);
	},

	buildTemplateCardUrl: function (templateName) {
		var name = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		if (!name) return "";
		if (this.gCinter && typeof this.gCinter.BuildTemplateCardUrl === "function") {
			return this.gCinter.BuildTemplateCardUrl(name);
		}
		return this.templateBaseURL + encodeURIComponent(name) + ".jpg";
	},

	buildTemplateUrl: function (templateName) {
		return this.buildTemplateCardUrl(templateName);
	},

	buildTemplateSource: function (cardData, templateName) {
		var name = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		if (!name && cardData && cardData.metadata) {
			name = String(cardData.metadata.template_name || cardData.metadata.template || cardData.metadata.template_id || cardData.metadata.templateId || "").trim();
		}
		if (!name) return "";
		return "template-card://" + name;
	},

	decodeTemplateDataUrlText: function (dataUrl) {
		if (!dataUrl || typeof dataUrl !== "string") return "";
		var comma = dataUrl.indexOf(",");
		if (comma < 0) return "";
		var header = dataUrl.substring(0, comma).toLowerCase();
		var body = dataUrl.substring(comma + 1);
		try {
			if (header.indexOf(";base64") >= 0) {
				var binary = atob(body);
				var bytes = new Uint8Array(binary.length);
				for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
				return new TextDecoder("utf-8").decode(bytes);
			}
			return decodeURIComponent(body);
		} catch (error) {
			console.warn("[Forge] failed to decode embedded template asset", error);
			return "";
		}
	},

	findTemplateBundleAsset: function (bundle, assetName) {
		if (!bundle || !assetName) return null;
		var name = String(assetName || "").trim();
		var normalized = name.replace(/^\.\//, "");
		var baseName = normalized.split("/").pop();
		var candidates = [name, normalized, baseName];

		var assetEntries = bundle.assetEntries || bundle.asset_entries || (bundle.package && (bundle.package.assetEntries || bundle.package.asset_entries)) || {};
		for (var i = 0; i < candidates.length; i++) {
			if (candidates[i] && assetEntries[candidates[i]]) return assetEntries[candidates[i]];
		}
		var entryKeys = Object.keys(assetEntries || {});
		for (var ei = 0; ei < entryKeys.length; ei++) {
			var entryKey = String(entryKeys[ei] || "").trim();
			if (!entryKey) continue;
			var entryNorm = entryKey.replace(/^\.\//, "");
			for (var ec = 0; ec < candidates.length; ec++) {
				var candidate = String(candidates[ec] || "").trim();
				if (!candidate) continue;
				if (entryNorm === candidate) return assetEntries[entryKeys[ei]];
				if (entryNorm.endsWith("/" + candidate)) return assetEntries[entryKeys[ei]];
			}
		}

		var assets = bundle.assets || bundle.assetMap || bundle.asset_map || (bundle.package && (bundle.package.assetMap || bundle.package.asset_map)) || {};
		for (var j = 0; j < candidates.length; j++) {
			if (candidates[j] && assets[candidates[j]]) return { dataUrl: assets[candidates[j]] };
		}
		var assetKeys = Object.keys(assets || {});
		for (var ai = 0; ai < assetKeys.length; ai++) {
			var assetKey = String(assetKeys[ai] || "").trim();
			if (!assetKey) continue;
			var assetNorm = assetKey.replace(/^\.\//, "");
			for (var ac = 0; ac < candidates.length; ac++) {
				var target = String(candidates[ac] || "").trim();
				if (!target) continue;
				if (assetNorm === target || assetNorm.endsWith("/" + target)) {
					return { dataUrl: assets[assetKeys[ai]] };
				}
			}
		}

		return null;
	},

	getTemplateBundleAssetText: function (bundle, assetName) {
		var asset = this.findTemplateBundleAsset(bundle, assetName);
		if (!asset) return "";
		if (typeof asset === "string") {
			return asset.indexOf("data:") === 0 ? this.decodeTemplateDataUrlText(asset) : asset;
		}
		if (typeof asset.text === "string") return asset.text;
		if (typeof asset.data === "string") return asset.data;
		if (typeof asset.dataUrl === "string") return this.decodeTemplateDataUrlText(asset.dataUrl);
		if (typeof asset.dataURL === "string") return this.decodeTemplateDataUrlText(asset.dataURL);
		return "";
	},

	getTemplateBundleAssetJSON: function (bundle, assetName) {
		var text = this.getTemplateBundleAssetText(bundle, assetName);
		if (!text) return null;
		try {
			return JSON.parse(text);
		} catch (error) {
			console.warn("[Forge] failed to parse embedded template JSON asset", assetName, error);
			return null;
		}
	},

	getTemplateDefinitionFromBundle: function (templateName, bundle) {
		if (!bundle || !bundle.svgSource) {
			throw new Error("SVG template bundle required: " + templateName);
		}
		if (!bundle.template) {
			throw new Error("SVG template missing embedded CinterUI panel: " + templateName);
		}
		return bundle.template;
	},
	EnsureDefaultTemplateSelected: function () {
		var select = document.getElementById("template-select");
		if (!select || !select.options || select.options.length === 0) return "";

		var lockedTemplate = this.ApplyForgeSessionTemplateLock();
		if (lockedTemplate) {
			this.EnsureTemplatePluginOption(lockedTemplate);
			select.value = lockedTemplate;
			select.disabled = select.options.length <= 1;
			select.setAttribute("data-forge-template-kind-locked", this.GetCurrentForgeTemplateKind());
			this.SyncTemplateDescriptorField(select);
			return lockedTemplate;
		}

		var current = String(this.gCinter.gCurrentTemplateName || "").trim();
		if (current) {
			for (var i = 0; i < select.options.length; i++) {
				if (select.options[i].value === current) {
					select.selectedIndex = i;
					return current;
				}
			}
		}

		var preferred = "AICTRL-Full-Purple";
		for (var p = 0; p < select.options.length; p++) {
			if (select.options[p].value === preferred) {
				select.selectedIndex = p;
				this.gCinter.gCurrentTemplateName = preferred;
				return preferred;
			}
		}

		select.selectedIndex = 0;
		this.gCinter.gCurrentTemplateName = String(select.options[0].value || "").trim();
		return this.gCinter.gCurrentTemplateName;
	},

	/*
	Ensure Forge has an active template package loaded from the template card.
	This is intentionally generic host behavior: Forge loads plugin/runtime assets
	declared by the selected template, but the AI/CraftMaster semantics remain in
	the plugin code. Saved/Collection cards must not choose the runtime template.
	*/
	EnsureCurrentTemplateLoaded: function (options) {
		var opts = options || {};
		var templateName = String(this.gCinter && this.gCinter.gCurrentTemplateName || "").trim();
		if (!templateName) templateName = this.EnsureDefaultTemplateSelected();
		if (!templateName) return Promise.resolve(null);

		this.gCinter.gCurrentTemplateName = templateName;
		var select = document.getElementById("template-select");
		if (select && select.value !== templateName) {
			try { select.value = templateName; } catch (_) { }
		}

		if (opts.forceReload === true) {
			this.invalidateTemplateRuntimeAssets(templateName);
		}

		return this.loadTemplateCardBundle(templateName, opts.forceReload === true)
			.then((bundle) => {
				return this.ensureTemplateHostPluginLoaded(templateName).then(() => bundle);
			})
			.then((bundle) => {
				var templateJson = bundle && (bundle.template || this.getTemplateDefinitionFromBundle(templateName, bundle));
				if (!templateJson) return bundle;
				var hostConfig = this.getTemplateHostConfig(templateName);
				var currentCard = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
				var metadata = currentCard && currentCard.metadata ? currentCard.metadata : {};
				var prepare = (hostConfig && typeof hostConfig.prepareCinterUI === "function")
					? Promise.resolve().then(() => hostConfig.prepareCinterUI(metadata, this))
					: Promise.resolve();
				return prepare
					.then(() => this.loadTemplateJsonIncludes(templateName, templateJson))
					.then((expandedJson) => this.ensureTemplateCinterUISources(templateName, expandedJson))
					.then(() => bundle);
			})
			.catch((error) => {
				console.error("[Forge][FATAL] EnsureCurrentTemplateLoaded failed", templateName, error);
				throw error;
			});
	},

	registerTemplateCardBundle: function (templateName, bundle) {
		if (!bundle) return bundle;
		var runtimeTemplateName = String(templateName || bundle.templateName || "").trim();
		if (!runtimeTemplateName) return bundle;

		var cacheKey = "template-card://" + runtimeTemplateName;
		bundle.cacheKey = cacheKey;
		bundle.templateName = runtimeTemplateName;
		bundle.remoteUrl = null;

		this.gCinter.templateSourceBundles = this.gCinter.templateSourceBundles || {};
		this.gCinter.templateSourceBundles[cacheKey] = bundle;
		this.gCinter.templateSourceBundles[runtimeTemplateName] = bundle;

		if (typeof this.gCinter.RegisterTemplateSourceBundle === "function") {
			this.gCinter.RegisterTemplateSourceBundle(cacheKey, bundle);
			this.gCinter.RegisterTemplateSourceBundle(runtimeTemplateName, bundle);
		} else if (typeof this.gCinter.GetRegisteredTemplateSourceBundle !== "function") {
			this.gCinter.GetRegisteredTemplateSourceBundle = function (key) {
				return this.templateSourceBundles ? this.templateSourceBundles[key] : null;
			};
		}

		return bundle;
	},

	/*
	Loads the template-card bundle for Forge.

	Forge keeps a local promise cache to avoid duplicate in-flight loads, but the
	decoded source bundle is registered with Cinter so Collection can resolve the
	same template schema later without building a second loader path.
	*/
	loadTemplateCardBundle: function (templateName, forceReload) {
		var runtimeTemplateName = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		if (!runtimeTemplateName) return Promise.reject(new Error("SVG template name required"));

		this._templateCardBundleCache = this._templateCardBundleCache || {};
		if (forceReload === true) {
			delete this._templateCardBundleCache[runtimeTemplateName];
			if (this.gCinter && this.gCinter.templateSourceBundles) {
				delete this.gCinter.templateSourceBundles[runtimeTemplateName];
				delete this.gCinter.templateSourceBundles["template-card://" + runtimeTemplateName];
			}
		}
		if (this._templateCardBundleCache[runtimeTemplateName]) {
			return this._templateCardBundleCache[runtimeTemplateName];
		}

		var existing = null;
		if (this.gCinter && typeof this.gCinter.GetRegisteredTemplateSourceBundle === "function") {
			existing = this.gCinter.GetRegisteredTemplateSourceBundle("template-card://" + runtimeTemplateName) ||
				this.gCinter.GetRegisteredTemplateSourceBundle(runtimeTemplateName);
		}
		if (!existing && this.gCinter && this.gCinter.templateSourceBundles) {
			existing = this.gCinter.templateSourceBundles["template-card://" + runtimeTemplateName] ||
				this.gCinter.templateSourceBundles[runtimeTemplateName];
		}
		if (existing && existing.svgSource) {
			this.registerTemplateCardBundle(runtimeTemplateName, existing);
			this._templateCardBundleCache[runtimeTemplateName] = Promise.resolve(existing);
			return this._templateCardBundleCache[runtimeTemplateName];
		}

		var cardUrl = this.buildTemplateCardUrl(runtimeTemplateName);
		if (!cardUrl) return Promise.reject(new Error("Missing template Card URL: " + runtimeTemplateName));

		var request = new Promise((resolve, reject) => {
			this.gCinter.DownloadItem(cardUrl, cardUrl, "blob", (blob) => {
				if (!blob) {
					console.warn("[Forge] template card download returned empty blob", runtimeTemplateName, cardUrl);
					reject(new Error("Cannot load SVG template Card: " + runtimeTemplateName));
					return;
				}

				var objectUrl = URL.createObjectURL(blob);
				var img = new Image();

				img.onload = () => {
					try {
						const cardIO = this.gCinter.GetCardIO();
						cardIO.LoadCinterCardFromMemory(img, blob, (cardData) => {
							try { URL.revokeObjectURL(objectUrl); } catch (_) { }

							if (!cardData) {
								console.warn("[Forge] template card extraction failed", runtimeTemplateName);
								reject(new Error("Cannot load SVG template Card: " + runtimeTemplateName));
								return;
							}

							try {
								const bundle = cardIO.GetSVGTemplateBundle(cardData, runtimeTemplateName);
								bundle.cardUrl = cardUrl;
								resolve(this.registerTemplateCardBundle(runtimeTemplateName, bundle));
							} catch (error) {
								console.error("[Forge] SVG template extraction failed", runtimeTemplateName, error);
								reject(error);
							}

						});
					} catch (error) {
						console.error("[Forge] template card extraction threw", runtimeTemplateName, error);
						URL.revokeObjectURL(objectUrl);
						reject(error);
					}
				};

				img.onerror = () => {
					console.warn("[Forge] template card image decode failed", runtimeTemplateName, cardUrl);
					try { URL.revokeObjectURL(objectUrl); } catch (_) { }
					reject(new Error("Cannot load SVG template Card: " + runtimeTemplateName));
				};

				img.src = objectUrl;
			});
		});

		this._templateCardBundleCache[runtimeTemplateName] = request;
		return request;
	},

	getTemplateRuntimeScriptText: function (templateName, bundle) {
		var runtimeTemplateName = String(templateName || this.gCinter.gCurrentTemplateName || "").trim();
		if (!runtimeTemplateName || !bundle) return "";

		var candidates = [
			runtimeTemplateName + ".js",
			"./" + runtimeTemplateName + ".js"
		];

		if (runtimeTemplateName.indexOf("AICTRL-Full-") === 0) {
			candidates.push("AICTRL-Full.js");
			candidates.push("./AICTRL-Full.js");
		}

		for (var i = 0; i < candidates.length; i++) {
			var text = this.getTemplateBundleAssetText(bundle, candidates[i]);
			if (text) return text;
		}

		return "";
	},

	fetchCardMetadata: function (url) {
		if (!url) {
			return Promise.resolve(null);
		}
		return fetch(url, { cache: "no-cache" })
			.then(function (resp) {
				if (!resp.ok) {
					throw new Error("Metadata request failed: " + resp.status);
				}
				return resp.json();
			})
			.catch(function (err) {
				console.warn("[Generate] Unable to load card metadata", err);
				return null;
			});
	},

	_readCardElementAttr: function (element, keySuffix) {
		if (!element || !keySuffix) {
			return '';
		}
		var dataset = element.dataset || {};
		var camelKey = 'cardInfo' + keySuffix.charAt(0).toUpperCase() + keySuffix.slice(1);
		if (dataset[camelKey]) {
			return dataset[camelKey];
		}
		var hexKey = keySuffix.replace(/([A-Z])/g, function (m) { return '-' + m.toLowerCase(); }).toLowerCase();
		var candidates = [
			'data-cardInfo-' + keySuffix,
			'data-cardinfo-' + keySuffix,
			'data-cardInfo-' + hexKey,
			'data-cardinfo-' + hexKey
		];
		for (var i = 0; i < candidates.length; i++) {
			var value = element.getAttribute(candidates[i]);
			if (value) {
				return value;
			}
		}
		return '';
	},

	//Public
	UpdateStylePrompt: function (optionSelected) {
		//console.log("ForgeWorkspace HandleCommand " + optionSelected.value)
		try {
			var sel = document.getElementById('style-select');
			var input = document.getElementById('style-descriptor');
			if (!sel || !input) return false;

			var opt = optionSelected && optionSelected.tagName === 'OPTION'
				? optionSelected
				: (sel.selectedOptions && sel.selectedOptions[0]);

			var desc = (opt && opt.dataset && opt.dataset.desc) || '';
			input.value = desc;
		} catch (_) { /* no-op */ }
		return false
	},

	//Public
	ModelSelected: function (optionSelected) {
		try {
			var input = document.getElementById('style-descriptor');
			var opt = optionSelected && optionSelected.tagName === 'OPTION'
				? optionSelected
				: (optionSelected.selectedOptions && optionSelected.selectedOptions[0]);
			var data = opt && opt.dataset ? opt.dataset : {};

			var promptKey = data.promptKey || data.prompt_key || '';
			var fileName = data.fileName || data.file_name || '';
			var promptInjection = data.promptInjection || data.prompt_injection || '';

			if (input && promptKey && fileName) {
				var sign = promptInjection === '-' ? '-1.0' : '+1.0';
				input.value = "[ " + promptKey + sign + "|" + fileName + " ]";
			}

			this.SyncHiddenGenerateFields(document);
		} catch (e) {
			console.warn("[Forge] ModelSelected failed", e);
		}
		return false
	},

	bindStyleDescriptorInput: function () {
		var input = document.getElementById('style-descriptor');
		var select = document.getElementById('style-select');
		if (!input || !select || input.__styleBind) return;

		var getOptions = function () { return select.querySelectorAll('option'); };
		var findMatch = function (value) {
			var norm = (value || '').trim().toLowerCase();
			if (!norm) return null;
			var opts = getOptions();
			for (var i = 0; i < opts.length; i++) {
				var desc = (opts[i].dataset && opts[i].dataset.desc) || '';
				if (desc && desc.trim().toLowerCase() === norm) {
					return opts[i];
				}
			}
			return null;
		};
		var customOption = select.querySelector('option[value="custom"]');

		input.addEventListener('input', function () {
			try {
				var match = findMatch(input.value);
				if (match) {
					select.value = match.value;
				} else if (customOption) {
					select.value = customOption.value;
				}
			} catch (_) { /* no-op */ }
		});
		input.__styleBind = true;
	},

	/*
	Returns the mutable card object currently being edited in Forge.

	For loaded cards, this is the card supplied by ApplicationState.  For new cards,
	Forge creates/maintains a draft card with metadata that the panel renderer can
	bind by reference.  Plugins should update this card through metadata and host
	callbacks, not by storing a separate card object.
	*/
	ensureDraftControlCard: function () {
		if (!this.gCinter.gCurrentControlCard || typeof this.gCinter.gCurrentControlCard !== "object") {
			this.gCinter.gCurrentControlCard = {
				metadata: {},
				json_string: "{}"
			};
		}
		if (!this.gCinter.gCurrentControlCard.metadata || typeof this.gCinter.gCurrentControlCard.metadata !== "object") {
			this.gCinter.gCurrentControlCard.metadata = {};
		}
		return this.gCinter.gCurrentControlCard;
	},

	applyDraftMetadataFromUI: function () {
		return this.syncCurrentCardMetadataFromPanel();
	},

	queueDraftPreviewRefresh: function (delayMs) {
		var self = this;
		try {
			if (this._draftPreviewTimer) {
				clearTimeout(this._draftPreviewTimer);
			}
		} catch (_) { }
		var delay = Number(delayMs);
		if (!isFinite(delay) || delay < 0) delay = 250;
		this._draftPreviewTimer = setTimeout(function () {
			self._draftPreviewTimer = null;
			self.controlCardDirty = true;
			self.applyDraftMetadataFromUI();
			self.SyncHiddenGenerateFields(document);
			self.UpdateGenViewers(function () {
				self.controlCardDirty = false;
				self.syncSaveActionState();
			});
		}, delay);
		return false;
	},

	syncTextOnlyNoPreview: function (kind, value) {
		var text = value == null ? "" : String(value);
		if (kind === "title" || kind === "prompt") {
			this.syncPromptTitleFieldsFrom(kind, text);
		} else if (kind === "avoid") {
			var card = this.ensureDraftControlCard();
			card.metadata = card.metadata || {};
			card.metadata.avoid_text = text;
			card.metadata.avoid_prompt = text;
			try { card.json_string = JSON.stringify(card.metadata || {}); } catch (_) { }
			var avoid = document.getElementById("avoid-text");
			if (avoid) avoid.value = text;
		}

		// Keep only the direct hidden text fields current while typing/pasting.
		// Full model/plugin hidden-field sync happens on Generate submit.
		if (kind === "prompt") {
			var promptHidden = document.getElementById("prompt-text");
			if (promptHidden) promptHidden.value = text;
		} else if (kind === "title") {
			var titleHidden = document.getElementById("card-title");
			if (titleHidden) titleHidden.value = text;
		} else if (kind === "avoid") {
			var avoidHidden = document.getElementById("avoid-text");
			if (avoidHidden) avoidHidden.value = text;
		}
		return false;
	},

	bindDraftPreviewInputs: function () {
		var self = this;

		function bindLiveText(id, kind) {
			var el = document.getElementById(id);
			if (!el) return;

			// The main textarea is shared by normal prompt mode and plugin-declared
			// prompt-title mode.  A listener installed in one mode must not keep
			// committing with the old meaning after switching templates.
			el.__forgeLiveTextKind = kind;
			if (el.__forgeLiveTextSafeBound) return;

			// Live typing/paste must do *nothing* expensive.  Do not mirror to other
			// controls, do not touch card metadata, do not run hidden-field sync, and
			// do not render previews.  Generate submit reads the visible fields and
			// performs the full sync once.
			var liveHandler = function (event) {
				// Do not allow broad legacy input delegates to render while typing.
				// The value still changes in the field; blur/change commits it once.
				try { event.stopImmediatePropagation(); } catch (_) { }
				return true;
			};

			// Commit only when focus leaves / value is committed.  This keeps the
			// side panel eventually current without making paste/typing block.
			var commitHandler = function () {
				var activeKind = el.__forgeLiveTextKind || kind;
				self.syncTextOnlyNoPreview(activeKind, el.value);
				return self.queueDraftPreviewRefresh(0);
			};

			el.addEventListener("input", liveHandler, true);
			el.addEventListener("paste", liveHandler, true);
			el.addEventListener("change", commitHandler);
			el.addEventListener("blur", commitHandler);
			el.__forgeLiveTextSafeBound = true;
		}

		var promptTitleMode = this.isPromptTitleModeActive ? this.isPromptTitleModeActive() : false;

		bindLiveText("prompt-textarea-input", promptTitleMode ? "title" : "prompt");
		bindLiveText("prompt", "prompt");
		bindLiveText("title-descriptor", "title");
		bindLiveText("card-title", "title");
		bindLiveText("title", "title");
		bindLiveText("avoid-text-input", "avoid");
		bindLiveText("avoid_prompt", "avoid");
		bindLiveText("negative_prompt", "avoid");

		var bind = function (id, eventName) {
			var el = document.getElementById(id);
			if (!el) return;
			el.addEventListener(eventName, function () {
				return self.queueDraftPreviewRefresh();
			});
		};

		[
			"style-descriptor",
			"seed-input",
			"steps-range",
			"match-range",
			"source-strength-input",
			"source-image-uri",
			"controlnet-image-uri"
		].forEach(function (id) {
			bind(id, "input");
			bind(id, "change");
		});

		[
			"template-select",
			"style-select",
			"model-select"
		].forEach(function (id) {
			bind(id, "change");
		});

		this._draftPreviewInputsBound = true;
	},



	getDefaultCinterUIOptionByKind: function (sourceId, kind) {
		var options = (this.gCinter && this.gCinter.cinteruiSources) ? this.gCinter.cinteruiSources[sourceId] : null;
		if (!Array.isArray(options)) return null;
		for (var i = 0; i < options.length; i++) {
			var option = options[i] || {};
			if (String(option.is_group_header || "") === "true") continue;
			if (String(option.selection_kind || "") === kind && String(option.default || "") === "true") return option;
		}
		return null;
	},

	findCinterUIOptionByKindAndValue: function (sourceId, kind, value) {
		var text = String(value || "").replace(/^✓\s*/, "").trim();
		if (!text) return this.getDefaultCinterUIOptionByKind(sourceId, kind);

		var options = (this.gCinter && this.gCinter.cinteruiSources) ? this.gCinter.cinteruiSources[sourceId] : null;
		if (!Array.isArray(options)) return null;

		for (var i = 0; i < options.length; i++) {
			var option = options[i] || {};
			if (String(option.is_group_header || "") === "true") continue;
			if (String(option.selection_kind || "") !== kind) continue;
			if (String(option.value || "") === text) return option;
			if (String(option.id || "") === text) return option;
		}

		return this.getDefaultCinterUIOptionByKind(sourceId, kind);
	},

	applyGenerativeModelSelectionToMetadata: function (metadata, option) {
		if (!metadata || !option) return metadata;
		if (String(option.is_group_header || "") === "true" || String(option.disabled || "") === "true") return metadata;

		var kind = String(option.selection_kind || "");
		if (kind === "sd_model") {
			metadata.sd_model_preset = option.value || option.id || option.name || "";
			metadata.sd_model_id = option.id || option.value || "";
			metadata.sd_model_name = option.name || option.label || "";
			metadata.sd_model_runtime = option.model_runtime || "";
			metadata.sd_model_family = option.model_family || "";
			metadata.sd_model_path = option.model_path || "";
			metadata.sd_model_file_path = option.model_file_path || "";
			metadata.sd_model_original_config_path = option.model_original_config_path || "";
			metadata.sd_model_onnx_dir = option.onnx_dir || "";
			metadata.sd_model_baked_diffusers_dir = option.baked_diffusers_dir || "";
			metadata.sd_model_base_path = option.base_path || "";
			metadata.model_preset = metadata.sd_model_preset;
			metadata.model_id = metadata.sd_model_id;
			metadata.model_name = metadata.sd_model_name;
			metadata.model_runtime = metadata.sd_model_runtime;
			metadata.model_family = metadata.sd_model_family;
			metadata.model_path = metadata.sd_model_path;
			metadata.model_file_path = metadata.sd_model_file_path;
			metadata.model_original_config_path = metadata.sd_model_original_config_path;
			metadata.model_onnx_dir = metadata.sd_model_onnx_dir;
			metadata.model_baked_diffusers_dir = metadata.sd_model_baked_diffusers_dir;
		} else if (kind === "llm") {
			metadata.llm_model_preset = option.value || option.id || option.name || "";
			metadata.llm_model_id = option.id || option.value || "";
			metadata.llm_model_name = option.name || option.label || "";
			metadata.llm_model_runtime = option.model_runtime || "";
			metadata.llm_model_path = option.model_file_path || option.model_path || "";
		} else if (kind === "style_lora") {
			metadata.style_lora_preset = option.value || option.id || option.name || "";
			metadata.style_lora_id = option.id || option.value || "";
			metadata.style_lora_name = option.name || option.label || "";
			metadata.style_lora_path = option.lora_path || option.model_file_path || "";
			metadata.style_lora_prompt_key = option.prompt_key || option.descriptor_token || "";
			metadata.style_lora_descriptor_token = option.descriptor_token || "";
			metadata.style_lora_base_model_id = option.base_model_id || option.baseModelId || option.model_base_model_id || option.modelBaseModelId || "";
			if (metadata.style_lora_base_model_id === metadata.style_lora_id) metadata.style_lora_base_model_id = "";
			metadata.style_lora_base_path = option.base_path || option.basePath || "";
			metadata.lora_path = metadata.style_lora_path;
			metadata.model_lora_model_id = metadata.style_lora_id;
			metadata.model_lora_path = metadata.style_lora_path;

			/*
			A LoRA selection never changes the selected base model. The style menu
			is already filtered by CinterSteam for the current base model, so the
			base model metadata remains authoritative and untouched here.
			*/
		}
		return metadata;
	},


	//Public
	SyncHiddenGenerateFields: function (doc) {
		doc = (doc && typeof doc.getElementById === "function") ? doc : document;
		var currentCard = this.syncCurrentCardMetadataFromPanel();
		if (this.panelRenderer && currentCard && currentCard.metadata) {
			this.panelRenderer.setValues(currentCard.metadata);
		}

		var config = this.getTemplateHostConfig(this.gCinter && this.gCinter.gCurrentTemplateName);
		if (config && typeof config.syncGenerateFields === "function") {
			try {
				return config.syncGenerateFields(this, doc);
			} catch (e) {
				console.warn("[Forge] syncGenerateFields failed", e);
			}
		}
		return currentCard;
	},

	//Private
	StartImageProgress: function () {
		var self = this;
		var counter = 0;
		var cancelled = false;
		var statusToken = "forge.generate.image";

		// allow CancelGeneration to stop these loops cleanly
		this.__cancelProgressPolling = function () { cancelled = true; };

		function stepNameFromCounter(n) {
			// backend expects "0000", "0005", "0010", etc
			return String(n).padStart(4, '0');
		}

		function getJpegBlob(stepName, cb) {
			// IMPORTANT: hit the progress server (20380)
			// cache-bust to avoid any caching weirdness
			var url = self.viewerServiceBase + "/aistep?" + stepName + "&_=" + Date.now();

			var xhr = new XMLHttpRequest();
			xhr.open("GET", url, true);
			xhr.responseType = "blob";
			xhr.timeout = 30000;

			xhr.onload = function () {
				// We ONLY accept image/jpeg. Anything else => "not ready"
				if (xhr.status >= 200 && xhr.status < 300 && xhr.response instanceof Blob) {
					var b = xhr.response;
					if (b.type === "image/jpeg" && b.size > 0) {
						return cb(b);
					}
				}
				cb(null);
			};
			xhr.onerror = xhr.ontimeout = function () { cb(null); };
			xhr.send();
		}

		function renderBlobToViewers(blob, isFinal, doneCb) {
			var reader = new FileReader();
			var self2 = self
			self._lastProgressBlob = blob;

			reader.onloadend = function () {
				self.setProgressPreviewDataUrl(reader.result, { source: "ai" });
				if (isFinal) {
					self.resultDataUrl = reader.result;
				}
				if (self._progressObjectUrl) {
					URL.revokeObjectURL(self._progressObjectUrl);
					self._progressObjectUrl = null;
				}

				self._progressObjectUrl = URL.createObjectURL(blob);

				try {
					if (parent.uxpHost != undefined) {
						parent.uxpHost.postMessage(JSON.stringify({ key: 'aiImageStore', value: self.getProgressPreviewDataUrl() }));
					}
				} catch (_) { }

				// Update BOTH viewers through the same render-selection path used by Forge.
				self2.isGenerating = true;
				self2.waitingForProgress = false;

				self2.UpdateGenViewers(function (panelJpegData) {
					if (doneCb) doneCb(panelJpegData || null);
				});
			};
			reader.readAsDataURL(blob);
		}

		function pollNextStep() {
			if (cancelled) return;

			// If we've reached or passed last step, switch to final image polling.
			if (counter >= self.gTotalSteps) {
				//No more pollFinal
				try {
					self.gCinter.UpdateStatusBar("Finalizing generated image...", {
						mode: "task",
						origin: "forge.generate.image",
						state: "loading",
						token: statusToken
					});
				} catch (_) { }

				getJpegBlob("current_image", function (blob) {
					if (blob) {
						self._finalImageBlob = blob
						renderBlobToViewers(blob, true, function () {
							self.CompleteImage()
						})
						return
					} else {
						setTimeout(pollNextStep, 1000);
					}
				})
				return
			}

			var stepName = stepNameFromCounter(counter);

			getJpegBlob(stepName, function (blob) {
				if (cancelled) return;

				if (blob) {
					self.gCinter.UpdateStatusBar("Step " + counter + " of " + self.gTotalSteps, {
						mode: "task",
						origin: "forge.generate.image",
						state: "loading",
						token: statusToken
					});

					renderBlobToViewers(blob, false, function () {
						counter += 2;
						if (counter >= self.gTotalSteps) {
							counter = self.gTotalSteps
						}
						setTimeout(pollNextStep, 2000);
					});
				} else {
					// not ready yet -> retry same step
					setTimeout(pollNextStep, 1000);
				}
			});
		}

		setTimeout(pollNextStep, 300);
		return false;
	},

	BuildSavedCardUrlFromResponse: function (savedPath, uci_string) {
		var path = String(savedPath || "").trim();
		if (path && /^https?:\/\//i.test(path)) return path;
		if (path) {
			path = path.replace(/\\/g, "/");
			var marker = "/Cards/";
			var idx = path.indexOf(marker);
			if (idx >= 0) {
				var rel = path.substring(idx + 1).replace(/^\/+/, "");
				return this.viewerServiceBase + "/user?/" + rel.split("/").map(encodeURIComponent).join("/");
			}
		}
		try {
			if (uci_string) return new UCI(String(uci_string)).getURL(this.viewerServiceBase);
			if (this.gCinter && this.gCinter.gCurrentControlCardUCI && this.gCinter.gCurrentControlCardUCI.getURL) {
				return this.gCinter.gCurrentControlCardUCI.getURL(this.viewerServiceBase);
			}
		} catch (_) { }
		return "";
	},

	RememberSavedForgeCardForCollection: function (saveData, savedPath) {
		try {
			var state = this.GetApplicationState ? this.GetApplicationState() : ((this.gCinter && this.gCinter.GetApplicationState) ? this.gCinter.GetApplicationState() : null);
			if (!state || !saveData) return;
			var card = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : { metadata: {} };
			card.metadata = Object.assign({}, card.metadata || {}, saveData.metadata || {}, saveData || {});
			card.saved_path = savedPath || "";
			var savedFile = String(savedPath || "").split(/[\\/]/).pop();
			if (!savedFile && saveData.uci) savedFile = String(saveData.uci) + ".jpg";
			card.file = savedFile;
			card.name = savedFile;
			card.uci = saveData.uci || card.uci || "";
			card.folder = "";
			if (saveData.uci && this.gCinter && this.gCinter.controlCardIO && typeof this.gCinter.controlCardIO.ParseGeneratedUCI === "function") {
				try {
					var parsedUci = this.gCinter.controlCardIO.ParseGeneratedUCI(saveData.uci);
					card.folder = parsedUci.publisher + "/" + parsedUci.typeCode + "/" + parsedUci.date;
				} catch (_) { }
			}
			// Card classification belongs to the shared application state registry.
			var kind = state.GetCardTypeForCard
				? state.GetCardTypeForCard(card, saveData.cf_card_type || "")
				: (saveData.cf_card_type || "");
			var templateName = saveData.template_name || (saveData.metadata && saveData.metadata.template_name) || this.gCinter.gCurrentTemplateName;
			if (this.gCinter && typeof this.gCinter.RememberSelectedApplicationCard === "function") {
				this.gCinter.RememberSelectedApplicationCard(card, { cardType: kind, templateName: templateName, uci: saveData.uci || "", source: "forge-save" });
			} else if (state.RememberSelectedCard) {
				state.RememberSelectedCard(card, { cardType: kind, templateName: templateName, uci: saveData.uci || "" });
			}
		} catch (e) {
			console.warn("[Forge] failed to remember saved card for Collection", e);
		}
	},

	ImageSaved: function (uci_string, savedPath) {
		this.isGenerating = false;
		this.waitingForProgress = false;
		this._progressDataUrl = null;
		this._templateOperationProgressDataUrl = null;
		this._activeProgressDataUrl = null;
		this._activeTemplateOperation = null;
		this._lastProgressBlob = null;
		this.emitGenerateState('done');
		this.setSubmitState('idle');

		try { if (this.StopTemplateOperationProgress) this.StopTemplateOperationProgress(); } catch (_) { }
		try { if (this.__cancelProgressPolling) this.__cancelProgressPolling(); } catch (_) { }
		this.__cancelProgressPolling = null;
		if (this._progressObjectUrl) {
			try { URL.revokeObjectURL(this._progressObjectUrl); } catch (_) { }
			this._progressObjectUrl = null;
		}

		try { this.gCinter.SetUCI(uci_string); } catch (_) { }
		try {
			this.gCinter.UpdateStatusBar("", {
				mode: "task",
				clear: true,
				token: "forge.generate.image"
			});
			this.gCinter.UpdateStatusBar(savedPath ? ("Image Generation Complete: " + savedPath) : "Image Generation Complete!", {
				origin: "forge.generate.image",
				state: "complete"
			});
		} catch (_) {
			this.gCinter.UpdateStatus(savedPath ? ("Image Generation Complete: " + savedPath) : "Image Generation Complete!");
		}

		// Save is complete here. Do not teardown Forge, do not reload the saved JPEG,
		// and do not switch workspaces. Reloading the just-saved card re-enters the
		// template/panel render path and can flood the app with repeated render errors.
		if (this.gCinter.batchMode) {
			this.ContinueAutomation();
		}
	},
	localISODateString: function (d = new Date()) {
		const y = d.getFullYear();
		const m = String(d.getMonth() + 1).padStart(2, "0");
		const day = String(d.getDate()).padStart(2, "0");
		return `${y}-${m}-${day}`;
	},
	FetchFinalImageBlob: function () {
		var self = this;
		return new Promise(function (resolve) {
			try {
				var url = self.viewerServiceBase + "/aistep?current_image&_=" + Date.now();
				var xhr = new XMLHttpRequest();
				xhr.open("GET", url, true);
				xhr.responseType = "blob";
				xhr.timeout = 30000;
				xhr.onload = function () {
					if (xhr.status >= 200 && xhr.status < 300 && xhr.response instanceof Blob) {
						var blob = xhr.response;
						if (blob.type === "image/jpeg" && blob.size > 0) {
							resolve(blob);
							return;
						}
					}
					resolve(null);
				};
				xhr.onerror = xhr.ontimeout = function () { resolve(null); };
				xhr.send();
			} catch (_) {
				resolve(null);
			}
		});
	},

	CompleteImage: async function () {
		if (this._completeImageInFlight === true) {
			console.log("CompleteImage already in flight; ignoring duplicate call.");
			return false;
		}
		this._completeImageInFlight = true;

		console.log("Image complete. Preparing final rendered card save.");
		try {
			this.gCinter.UpdateStatusBar("Saving generated card...", {
				mode: "task",
				origin: "forge.generate.image",
				state: "loading",
				token: "forge.generate.image"
			});
		} catch (_) { }
		try {
			document.dispatchEvent(new CustomEvent('generate:state', { detail: { phase: 'complete' } }));
		} catch (_) { }

		try {
			if (!this._finalImageBlob) {
				console.log("CompleteImage missing cached final blob; fetching /aistep?current_image.");
				this._finalImageBlob = await this.FetchFinalImageBlob();
			}

			if (!(this._finalImageBlob instanceof Blob) || !this._finalImageBlob.size) {
				throw new Error("CompleteImage could not load final current_image.jpg; refusing to save an empty card.");
			}

			this.SyncHiddenGenerateFields(document);
			var currentCard = this.syncCurrentCardMetadataFromPanel();
			if (!currentCard) throw new Error("No current control card to complete/save.");

			/*
			The generated image must be attached to the card before reserving UCI and
			rendering.  Also revoke any old object URL so getCurrentArtworkRenderUrl()
			cannot reuse a stale/black artwork URL from an earlier card.
			*/
			try { revokeArtObjectUrl(currentCard); } catch (_) { }
			currentCard.art_original = this._finalImageBlob;
			currentCard.artDataUrl = await this.BlobToDataUrl(this._finalImageBlob);
			currentCard.save_intent = "new-card";
			this.clearProgressPreview();

			var saveData = this.buildSaveDataForCurrentCard("new-card");
			if (!saveData) throw new Error("Could not build save data for completed image.");

			var cardAssets = await this.BuildCardAssetsForSave(saveData);
			if (cardAssets && cardAssets.length) {
				saveData.card_assets = cardAssets;
			}

			/* Reserve exactly once, then apply that UCI/number before browser render. */
			var preparedSaveData = await this.gCinter.PrepareSaveRequest(saveData);
			try { console.log("[Forge.Save] save request prepared", { uci: preparedSaveData && preparedSaveData.uci, uci_type_code: preparedSaveData && preparedSaveData.uci_type_code, category: preparedSaveData && preparedSaveData.card_category, template: preparedSaveData && (preparedSaveData.template_name || preparedSaveData.template) }); } catch (_) { }
			this.ApplyUCIToCurrentCardAndUI(preparedSaveData.uci);
			preparedSaveData.number = (this.gCinter.GetCurrentUCI && this.gCinter.GetCurrentUCI())
				? String(this.gCinter.GetCurrentUCI().number || preparedSaveData.number || "")
				: (preparedSaveData.number || "");

			/* Render the final card face from the live front-end compositor. */
			var jpeg_data = await this.renderCurrentCardForSave();
			try { console.log("[Forge.Save] card rendered", { jpeg: this.DescribeRenderedJpegValue ? this.DescribeRenderedJpegValue(jpeg_data) : typeof jpeg_data }); } catch (_) { }
			/*
			renderCurrentCardForSave validates the compositor output and retries
			blank/tiny Windows readbacks before resolving.  Keep save simple here
			so the validated retry result is not rejected a second time.
			*/

			var savedPath = await this.gCinter.SaveCardWithMetadataAsync(preparedSaveData, jpeg_data);
			try { console.log("[Forge.Save] saved", { savedPath: savedPath, uci: preparedSaveData && preparedSaveData.uci }); } catch (_) { }
			this.NotifyTemplatePluginCardSaved(preparedSaveData, savedPath, cardAssets || []);
			this.RememberSavedForgeCardForCollection(preparedSaveData, savedPath);
			this.ImageSaved(preparedSaveData.uci, savedPath);
			this._completeImageInFlight = false;
			return true;

		} catch (e) {
			console.error("CompleteImage failed", e);
			try { this.emitGenerateState('error'); } catch (_) { }
			try {
				this.gCinter.UpdateStatusBar("", {
					mode: "task",
					clear: true,
					token: "forge.generate.image"
				});
				this.gCinter.UpdateStatusBar("Save failed: " + String(e && e.message ? e.message : e), {
					origin: "forge.generate.image",
					state: "error"
				});
			} catch (_) { }
			this.setSubmitState('idle');
			this._completeImageInFlight = false;
			return false;
		}
	},
	GenerateTitle: function (element) {
		// CINTERFORGE_PLUGIN_TEXT_ACTION_DELEGATE
		// AI-specific title generation belongs to the template plugin when present.
		var plugin = this.GetCurrentTemplatePlugin ? this.GetCurrentTemplatePlugin() : null;
		if (plugin && typeof plugin.GenerateTitle === "function") {
			try {
				return plugin.GenerateTitle(this, element);
			} catch (e) {
				console.error("[Forge] plugin GenerateTitle failed", e);
				try { this.gCinter.UpdateStatusBar("Generate title failed: " + String(e.message || e)); } catch (_) { }
				return false;
			}
		}

		this.gCinter.UpdateStatusBar("I'm thinking of a name...", { origin: "generate.GenerateTitle", state: "thinking" })
		var promptField = this.getRenderedControlElement("prompt") || document.getElementById("prompt-textarea-input")
		var prompt = promptField ? promptField.value : ""
		console.log("Generating a title from " + prompt)
		var url = this.viewerServiceBase + "/title?" + encodeURIComponent(prompt)
		var self = this
		var gDoc = document
		this.gCinter.DownloadItem(url, null, 'text', (response_in, path_written, url_retrieved) => {
			let response = response_in.trim();
			// Remove surrounding quotes if present
			if ((response.startsWith('"') && response.endsWith('"')) || (response.startsWith("'") && response.endsWith("'"))) {
				response = response.slice(1, -1).trim();
			}
			console.log("Generated a title: " + response)
			if (!self.setRenderedControlValue("title", response)) {
				var legacyTitle = gDoc.getElementById("title-descriptor");
				if (legacyTitle) legacyTitle.value = response;
			}
			self.gCinter.UpdateStatusBar(response)
			self.controlCardDirty = true
			self.SyncHiddenGenerateFields(gDoc);
			self.UpdateGenViewers(() => {
				self.controlCardDirty = false;
				self.PopulateUI()
			})
		});

		return false

	},

	//Private
	StartDownloadProgress: function () {
		// Deprecated: model downloads are handled by DLC/installers now.
		// Image generation progress is driven only by /aistep step images and current_image.jpg.
		return this.StartImageProgress();
	},

	InitializeControlCardViewer: function (callback) {
		var container = document.getElementById("PromptCardViewer");
		if (container != undefined) {
			if (this.instacardViewer == null) {
				this.instacardViewer = new Cinter3D(this.gCinter);
			}
			var canvas = container.querySelector("#renderCanvasPrompt");
			if (canvas) canvas.style.display = 'initial';

			this.gCinter.UpdateStatus("Initializing Card Viewer...");
			var gltfURL = "./Assets/3D/Card/Card.gltf";
			var binURL = "./Assets/3D/Card/card.bin";
			var templateName = String(this.gCinter.gCurrentTemplateName || "").trim();

			this.loadTemplateCardBundle(templateName).then(() => {
				this.instacardViewer.initialize(container, gltfURL, binURL, templateName, () => {
					this.panelMode = "card";
					if (this.instacardViewer && this.instacardViewer.engine) {
						this.instacardViewer.engine.resize();
					}
					if (callback) callback();
				});
			});
		}
		return false;
	},

	InitializeGenerateCanvasViewer: function (callback) {
		var container = document.getElementById("ForgeCardViewer");
		if (container != undefined) {
			if (this.instacardCanvasViewer == null) {
				this.instacardCanvasViewer = new Cinter3D(this.gCinter);
			}
			this.gCinter.UpdateStatus("Initializing Canvas Viewer...");
			var gltfURL = "./Assets/3D/Card/Card.gltf";
			var binURL = "./Assets/3D/Card/card.bin";
			var templateName = String(this.gCinter.gCurrentTemplateName || "").trim();

			this.loadTemplateCardBundle(templateName).then(() => {
				this.instacardCanvasViewer.initialize(container, gltfURL, binURL, templateName, () => {
					this.canvasMode = "artwork";
					if (this.instacardCanvasViewer && this.instacardCanvasViewer.engine) {
						/*
						Do not force Babylon's resize() here for Forge canvas view.
						The resize path writes inline width/height on #renderCanvasForge,
						which overrides CSS-driven layout and can push the prompt area out
						of viewport. Forge canvas sizing is CSS-owned by [data-gen-view] and
						#ForgeCardViewer so the canvas fills remaining workspace space.
						*/
						// this.instacardCanvasViewer.engine.resize();
					}

					var forgeCanvas = container.querySelector("#renderCanvasForge");
					if (forgeCanvas && forgeCanvas.style) {
						forgeCanvas.style.removeProperty("width");
						forgeCanvas.style.removeProperty("height");
					}

					if (callback) callback();
				});
			});
		}
		return false;
	},

	ensureTemplateBundleForRender: function (card_url, done) {
		var source = String(card_url || "").trim();
		if (!source || source.indexOf("template-card://") !== 0) {
			if (done) done();
			return;
		}

		var templateName = source.substring("template-card://".length).trim();
		if (!templateName) {
			if (done) done();
			return;
		}

		this.loadTemplateCardBundle(templateName).then((bundle) => {
			if (!bundle) {
				console.warn("[Forge] render requested template-card source, but bundle did not load", templateName);
			}
			if (done) done(bundle || null);
		}).catch((error) => {
			console.warn("[Forge] render template-card bundle preload failed", templateName, error);
			if (done) done(null);
		});
	},

	getCurrentArtworkRenderUrl: function (fallbackUrl) {
		var currentCard = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;

		var isLikelyUciPath = function (value) {
			var text = String(value || "").trim();
			return text.indexOf("#") >= 0 && !/^data:image\//i.test(text) && !/^blob:/i.test(text) && !/^https?:\/\//i.test(text) && text.indexOf("/") < 0;
		};


		if (currentCard && currentCard.__saveArtworkOriginalDataUrl && String(currentCard.__saveArtworkOriginalDataUrl).startsWith("data:")) {
			return currentCard.__saveArtworkOriginalDataUrl;
		}

		if (currentCard && currentCard.art_original instanceof Blob) {
			var objectUrl = getOrCreateArtObjectUrl(currentCard);
			if (objectUrl) return objectUrl;
		}

		if (currentCard && currentCard.artDataUrl && String(currentCard.artDataUrl).startsWith("data:")) {
			return currentCard.artDataUrl;
		}

		if (this._finalImageBlob instanceof Blob) {
			if (this._finalArtworkObjectUrl) {
				try { URL.revokeObjectURL(this._finalArtworkObjectUrl); } catch (_) { }
			}
			this._finalArtworkObjectUrl = URL.createObjectURL(this._finalImageBlob);
			return this._finalArtworkObjectUrl;
		}

		/*
		Never fall back to resultDataUrl here. In Forge that value may be a
		full rendered card preview, not raw artwork, and feeding it back into
		template rendering causes the previous card to become the artwork.
		*/
		return fallbackUrl || "./Assets/Images/ArtworkPlaceHolder.png";
	},

	/*
	Renders the small card preview/panel card.

	The active template plugin controls plugin-specific placement/orientation.
	Forge is responsible for selecting the correct template source and issuing the
	render request; it should not contain Character/Map/AIControl-specific camera
	or asset rules.
	*/
	RenderGeneratePanelCard: function (card_url, callback_i, image_url, forceReload) {
		var self = this;
		this.ensureTemplateBundleForRender(card_url, function (templateBundle) {
			const needsReload = self.primeTemplateOnce(card_url);
			const reload = !!forceReload || needsReload;
			const templateSource = templateBundle || card_url;

			console.log("[RenderGeneratePanelCard]", {
				card_url,
				template_source_type: templateBundle ? "bundle" : typeof card_url,
				mode: "card",
				image_url,
				image_url_type: typeof image_url,
				reload
			});

			if (self.instacardViewer != null) {
				self.panelMode = "card";
				var callback = callback_i;
				self.instacardViewer.Load(templateSource, image_url, (artwork_image) => {
					self.instacardViewer.Render("card", artwork_image, (jpeg_data) => {
						self.NormalizeRenderedJpegDataUrl(jpeg_data).then(function (dataUrl) {
							if (dataUrl) {
								self._lastPanelCardJpegData = dataUrl;
								self._lastRenderedCardTemplateURL = card_url || "";
								self._lastRenderedArtworkURL = (typeof image_url === "string") ? image_url : ((image_url && (image_url.image_url || image_url.progress_url)) || "");
							} else {
								console.error("[Forge] panel card render produced no JPEG data URL", {
									value: self.DescribeRenderedJpegValue(jpeg_data),
									template: card_url || "",
									artwork: (typeof image_url === "string") ? image_url : ((image_url && (image_url.image_url || image_url.progress_url)) || "")
								});
							}
							if (callback) callback(dataUrl || null);
						});
					});
				});
			}
		});
		return false;
	},

	RenderGenerateCanvasCard: function (card_url, callback, image_url, forceReload) {
		var self = this;

		this.ensureTemplateBundleForRender(card_url, function (templateBundle) {
			const needsReload = self.primeTemplateOnce(card_url);
			const reload = !!forceReload || needsReload;
			const templateSource = templateBundle || card_url;

			/*
			CANVAS CONTRACT (FINAL):
	
			- Forge ALWAYS passes object (asset bundle or progress object)
			- Viewer extracts correct string URL
			- NO FALLBACKS HERE
			*/

			var artworkPayload = image_url;

			console.log("[RenderGenerateCanvasCard]", {
				card_url,
				mode: "artwork",
				image_url: artworkPayload,
				type: typeof artworkPayload,
				reload
			});

			if (self.instacardCanvasViewer != null) {
				self.canvasMode = "artwork";

				self.instacardCanvasViewer.Load(templateSource, artworkPayload, (artwork_image) => {
					self.instacardCanvasViewer.Render("artwork", artwork_image, (jpeg_data) => {
						self.NormalizeRenderedJpegDataUrl(jpeg_data).then(function (dataUrl) {
							if (dataUrl) {
								self._lastCanvasArtworkJpegData = dataUrl;
							}
							if (callback) callback(dataUrl || null);
						});
					});
				});
			}
		});

		return false;
	},

	//Public
	CancelGeneration: function () {
        if (window.CINTERFORGE_DESKTOP_HOST === true) {
            if (this._nativeForgeJobID) this.NativeForgeGenerationRequest({action: "cancel", job_id: this._nativeForgeJobID}).catch(error => this.gCinter.UpdateStatusBar(String(error), {state: "error"}));
            return false;
        }
		try { if (this.__cancelProgressPolling) this.__cancelProgressPolling(); } catch (_) { }

		var xhr = new XMLHttpRequest();
		var url = this.viewerServiceBase + "/cancel?cancel";
		this.gTotalSteps = 0;

		var self = this;
		xhr.open('GET', url);
		xhr.onload = function () {
			self.gCinter.UpdateStatusBar("", {
				mode: "task",
				clear: true,
				token: "forge.generate.image"
			});
			self.gCinter.UpdateStatusBar("Generation Cancelled", {
				origin: "forge.generate.image",
				state: "warning"
			});
			try { self.emitGenerateState('cancelled'); } catch (_) { }
			self.setSubmitState('idle');
		};
		xhr.onerror = function () {
			try {
				self.gCinter.UpdateStatusBar("", {
					mode: "task",
					clear: true,
					token: "forge.generate.image"
				});
				self.gCinter.UpdateStatusBar("Generation cancel failed", {
					origin: "forge.generate.image",
					state: "error"
				});
			} catch (_) { }
			self.emitGenerateState('error');
			self.setSubmitState('idle');
		};
		xhr.send();
		return false;
	},
	StartAutomation: function () {

		if (!this.gCinter || !this.gCinter.gCurrentControlCardUCI) return false;
		if (!this.automationArray || !this.automationArray.length) return false;
		if (this.automationIndex >= this.automationArray.length) return false;

		// Helper: safely get a row as array of strings
		const rowAt = (idx) => {
			const r = this.automationArray[idx];
			if (!Array.isArray(r)) return null;
			// normalize to strings (Papa can return numbers)
			return r.map(v => (v == null ? "" : String(v)));
		};

		// If this is a new set, parse the set header + column header rows
		if (this.curretSetCardIndex >= this.curretSetCardCount) {
			const header = rowAt(this.automationIndex);
			if (!header || header.length < 3) {
				console.warn("[Automation] Missing/invalid set header row at", this.automationIndex, header);
				return false;
			}

			this.currentAutomationSetName = header[0] || "";
			this.currentAutomationSetCode = header[1] || "";
			this.curretSetCardCount = Number(header[2] || 0);
			this.curretSetCardIndex = 0;

			this.generateColumnHeaders = {};
			this.exportColumnHeaders = {};
			this.promptTargets = {};

			this.automationIndex++;

			const colRow = rowAt(this.automationIndex);
			if (!colRow) {
				console.warn("[Automation] Missing column header row at", this.automationIndex);
				return false;
			}

			// Build maps:
			// - generateColumnHeaders: base column name -> index
			// - exportColumnHeaders: export name -> index (from "Base (Export)")
			// - promptTargets: "<Base>" -> export name
			for (let i = 0; i < colRow.length; i++) {
				const raw = (colRow[i] || "").trim();
				if (!raw) continue;

				// Always map raw header to index too (in case you reference exact text)
				this.generateColumnHeaders[raw] = i;
			}

			this.automationIndex++;
		}


		this.HydrateUIFromAutomation()
	},

	ContinueAutomation: function () {
		const doc = document;

		// advance FIRST (so Hydrate reads the row we're about to generate)
		this.automationIndex++;
		this.curretSetCardIndex++;

		// if we hit end, don't try to hydrate a non-row
		if (this.automationIndex >= this.automationArray.length) return false;

		this.HydrateUIFromAutomation()
		this.SyncHiddenGenerateFields(document)

		var self = this
		this.UpdateGenViewers(() => {
			self.GenerateImage(doc.getElementById('prompt-form'), true);
		}
		)
		return false;
	},

	HydrateUIFromAutomation: function () {
		// Identity (keep using existing UCI)
		const rowAt = (idx) => {
			const r = this.automationArray[idx];
			if (!Array.isArray(r)) return null;
			return r.map(v => (v == null ? "" : String(v)));
		};

		// Use cached row if it matches current index, otherwise re-read
		let dataArray = rowAt(this.automationIndex);
		if (!dataArray) {
			console.warn("[Automation] Missing data row at", this.automationIndex);
			return false;
		}

		const doc = document;
		const set = (id, v) => {
			const el = doc.getElementById(id);
			if (el) el.value = (v ?? '');
		};

		const get = (name) => {
			const idx = this.generateColumnHeaders[name];
			return (idx != null) ? (dataArray[idx] || "") : "";
		};


		set('prompt-textarea-input', get("Prompt"));
		set('prompt-text', get("Prompt"));
		set('title-descriptor', get("Title"));

		set('steps-range', get("Steps"));

		set('match-range', get("Match"));

		set('avoid-text-input', get("Avoid"));
		set('model-name', get("Type"));
		set('style-name', get("Style"));
		set('style-select', get("Style"));
		set('style-preset', get("Style"));
		set('style-description', get("LoRAs")); //Must contain LoRA stuff
		this.EnsureTemplatePluginOption(get("Template"));
		set("template-select", get("Template"));
		this.SyncTemplateDescriptorField();


		var matchValue = doc.getElementById("match-value");
		if (matchValue) matchValue.textContent = get("Match");

		var stepsValue = doc.getElementById("steps-value");
		if (stepsValue) stepsValue.textContent = get("Steps");

		set('seed-input', String(Math.round(Math.random() * 4000000)));
		this.gCinter.gCurrentTemplateName = get("Template");
		if (this.gCinter.gCurrentTemplateName.includes("AICTRLCT")) {
			this.gCinter.gCurrentTemplateName = "AICTRL" + this.gCinter.gCurrentTemplateName.substring(8)
		}
		return false;
	},

	showGeneratingPlaceholder: function () {
		// Use whatever placeholder you want (local asset is best — no backend hit)
		const placeholder = "./Assets/Images/ArtworkPlaceHolder.png";

		// Mark state so the rest of your code behaves “generating”
		this.waitingForProgress = true;
		this.isGenerating = true;

		// IMPORTANT: do NOT force reload; do NOT loop
		const template_url = this.buildTemplateSource(this.gCinter && this.gCinter.gCurrentControlCard, this.gCinter.gCurrentTemplateName);
		var self = this
		if (this.panelMode === "card") {
			this.RenderGeneratePanelCard(
				template_url,
				(jpegData) => { /* ignore */
					self.RenderGenerateCanvasCard(
						template_url,
						(jpegData) => { /* ignore */ },
						placeholder,
						false
					);
				},
				placeholder,
				false
			);
		} else {

		}
	},
	StartPreProgressProgress: function () {
		const self = this;

		if (self.waitingForProgress === false) return false;

		self.UpdateGenViewers(() => {
			if (self.waitingForProgress === true) {
				setTimeout(() => self.StartPreProgressProgress(), 1000);
			}
		});

		return false;
	},

	NativeForgeGenerationRequest: async function (body) {
        const response = await fetch(this.viewerServiceBase + "/native/forge-generation", body ? {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)} : {cache: "no-store"});
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error || "Native Forge HTTP " + response.status);
        return data.job;
    },

    StartNativeForgeGeneration: async function (form) {
        let job = await this.NativeForgeGenerationRequest(form);
        this._nativeForgeJobID = job.id;
        let previewIndex = -1;
        try {
            while (job.state === "running") {
                this.gCinter.UpdateStatusBar("Mitsua: " + (job.step || 0) + "/" + job.steps + " · " + job.message, {mode: "task", token: "forge.generate.image", state: "loading"});
                const index = Math.floor(((job.step || 0) - 1) / 2);
                if (index >= 0 && index !== previewIndex) {
                    const response = await fetch(this.viewerServiceBase + '/native/forge-image?preview&job_id=' + encodeURIComponent(job.id), {cache: 'no-store'});
                    if (response.ok) {
                        const blob = await response.blob();
                        const dataUrl = await new Promise((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () => resolve(reader.result);
                            reader.onerror = reject;
                            reader.readAsDataURL(blob);
                        });
                        this.setProgressPreviewDataUrl(dataUrl, {source: 'native-generation'});
                        this.waitingForProgress = true;
                        this.UpdateGenViewers();
                        previewIndex = index;
                    } else if (response.status !== 404) {
                        throw new Error('Native generation preview HTTP ' + response.status);
                    }
                }
                await new Promise(resolve => setTimeout(resolve, 1000));
                job = await this.NativeForgeGenerationRequest();
                if (job.id !== this._nativeForgeJobID) throw new Error("Generation job changed unexpectedly");
            }
            if (job.state === "cancelled") {
                this.emitGenerateState('cancelled');
                this.setSubmitState('idle');
                this.gCinter.UpdateStatusBar("Generation cancelled", {token: "forge.generate.image", state: "warning"});
                return;
            }
            if (job.state !== "complete") throw new Error(job.message || "Native generation failed");
            const response = await fetch(this.viewerServiceBase + "/native/forge-image?current_image", {cache: "no-store"});
            if (!response.ok) throw new Error("Native generated image HTTP " + response.status);
            this._finalImageBlob = await response.blob();
            await this.CompleteImage();
        } finally {
            this._nativeForgeJobID = null;
            this.waitingForProgress = false;
            window.__imageLaunchInFlight = false;
        }
    },

	GenerateImage: async function (oFormElement, isContinue) {

		if (document.getElementById('seed-randomize-hidden').value == "1") {
			const seed_control = document.getElementById('seed-input');
			if (seed_control) {
				seed_control.value = String(Math.round(Math.random() * 4000000))
				document.getElementById("seed-value").value = seed_control.value
			}
		}

		const self = this;
		if (this.isGenerating && !isContinue) {
			this.CancelGeneration()
			this.gCinter.batchMode = false
			return false;
		}
		this.clearProgressPreview();
		this._finalImageBlob = null;
		this.setSubmitState('busy');
		this.emitGenerateState('start');
		try {
			this.gCinter.UpdateStatusBar("Starting image generation...", {
				mode: "task",
				origin: "forge.generate.image",
				state: "loading",
				token: "forge.generate.image"
			});
		} catch (_) { }
		var previousUciString = (this.gCinter && this.gCinter.gCurrentControlCardUCI && this.gCinter.gCurrentControlCardUCI.getCardUCIString)
			? String(this.gCinter.gCurrentControlCardUCI.getCardUCIString() || "").trim()
			: "";

		try {
			gDocument = document
			this.gCinter.imageComplete = false
			this.applyDraftMetadataFromUI()
			var generateCard = this.ensureDraftControlCard();
			var modelSelect = document.querySelector("#model-select, #model_preset, #model-preset, select[data-cinterui-source='generative_models'], select[data-source='generative_models']");
			var selectedModelValue = modelSelect ? String(modelSelect.value || "").trim() : "";
			var authoritativeModelRow = await this.resolveAuthoritativeForgeModelRowForSubmit(selectedModelValue);
			this.rebuildForgeGenerationModelContractFromCurrentSelections(generateCard, document, authoritativeModelRow);
			this.SyncHiddenGenerateFields(document)

			// Template plugins may own non-SD actions that live in the model menu.
			// Run this hook before AICTRL payload preparation/UCI allocation so image
			// operations cannot fall through into normal prompt-to-image generation.
			try {
				var preFormData = new FormData(oFormElement);
				var preFormJSON = Object.fromEntries(preFormData.entries());
				var plugin = this.GetCurrentTemplatePlugin ? this.GetCurrentTemplatePlugin() : null;
				var cfg = this.GetCurrentTemplateHostConfig ? this.GetCurrentTemplateHostConfig() : null;
				var handled = false;
				if (cfg && typeof cfg.handleGenerate === "function") handled = cfg.handleGenerate(this, preFormJSON, oFormElement) === true;
				else if (plugin && typeof plugin.HandleGenerateRequest === "function") handled = plugin.HandleGenerateRequest(this, preFormJSON, oFormElement) === true;
				if (handled) return false;
			} catch (pluginGenerateError) {
				console.warn("[Generate] plugin generate hook failed; blocking SD fallthrough", pluginGenerateError);
				return false;
			}

			var allocatedUci = await this.gCinter.GenerateUCI()
			this.ApplyUCIToCurrentCardAndUI(allocatedUci);


			if (this.gCinter.batchMode && !isContinue) {
				this.StartAutomation()
			}

			this.SyncHiddenGenerateFields(document)

			this.gTotalSteps = Number(document.getElementById("steps-amount").value)

			//console.log(gTotalSteps)
			var formData = new FormData(oFormElement)

			// The original single-file config path is part of the selected model
			// contract, but older templates do not declare a hidden form control for
			// it.  FormData therefore cannot be the authority for this field.  Add it
			// directly from the atomically rebuilt current-card contract immediately
			// before serialization.
			var submitModelMetadata = generateCard && generateCard.metadata ? generateCard.metadata : {};
			var submitOriginalConfigPath = String(
				submitModelMetadata.sd_model_original_config_path ||
				submitModelMetadata.model_original_config_path ||
				""
			).trim();
			var submitModelRuntime = String(
				submitModelMetadata.sd_model_runtime || submitModelMetadata.model_runtime || ""
			).trim().toLowerCase();
			var submitModelFamily = String(
				submitModelMetadata.sd_model_family || submitModelMetadata.model_family || ""
			).trim().toLowerCase();

			if (submitModelRuntime === "diffusers-single-file" && submitModelFamily === "sd15" && !submitOriginalConfigPath) {
				throw new Error("Selected SD 1.5 single-file model is missing model_original_config_path at Generate submission.");
			}
			if (submitOriginalConfigPath) {
				formData.set("sd_model_original_config_path", submitOriginalConfigPath);
				formData.set("model_original_config_path", submitOriginalConfigPath);
			}

			var formJSON = Object.fromEntries(formData.entries())
			formJSON = this.PrepareGeneratePayloadWithPlugin(formJSON, oFormElement)

			// Template/plugin preparation may replace the payload object.  The selected
			// base-model contract is authoritative and must survive that hook unchanged.
			// Reassert the config path at the final serialization boundary rather than
			// trusting every plugin implementation to preserve newly added fields.
			if (submitOriginalConfigPath) {
				formJSON.sd_model_original_config_path = submitOriginalConfigPath;
				formJSON.model_original_config_path = submitOriginalConfigPath;
			}
			if (submitModelRuntime === "diffusers-single-file" && submitModelFamily === "sd15" &&
				!String(formJSON.model_original_config_path || formJSON.sd_model_original_config_path || "").trim()) {
				throw new Error("Selected SD 1.5 single-file model lost model_original_config_path during plugin payload preparation.");
			}

			var formJSONString = JSON.stringify(formJSON)
			var currentCard = this.ensureDraftControlCard();
			currentCard.generation_payload = Object.assign({}, formJSON);
			currentCard.uci = this.gCinter && this.gCinter.gCurrentControlCardUCI && this.gCinter.gCurrentControlCardUCI.getCardUCIString
				? this.gCinter.gCurrentControlCardUCI.getCardUCIString()
				: (currentCard.uci || "");
			currentCard.date = currentCard.date || this.localISODateString();

			console.log("GenerateImage: " + formJSONString)

			const cmd = "/image?" + encodeURIComponent(formJSONString);

			function launchSucceeded(resp) {
				// We EXPECT "accepted" first. That's success for launching.
				// Don't wait for "done" (that’s not the image result anyway).
				window.__imageLaunchInFlight = false;
				console.log("[GenerateImage] launch response:", resp);
			}

			function launchFailed(e) {
				window.__imageLaunchInFlight = false;
				console.error("[GenerateImage] /image launch failed:", e);
				if (previousUciString) {
					self.gCinter.gCurrentControlCardUCI = new UCI(previousUciString);
				}
				try { self.emitGenerateState('error'); } catch (_) { }
				try {
					self.gCinter.UpdateStatusBar("", {
						mode: "task",
						clear: true,
						token: "forge.generate.image"
					});
					self.gCinter.UpdateStatusBar("Image generation failed to start: " + String(e && e.message ? e.message : e), {
						origin: "forge.generate.image",
						state: "error"
					});
				} catch (_) { }
				self.setSubmitState('idle');
			}

			window.__imageLaunchInFlight = true;
			this.waitingForProgress = true
			this.showGeneratingPlaceholder()

            if (window.CINTERFORGE_DESKTOP_HOST === true) {
                await this.StartNativeForgeGeneration(formJSON);
                return false;
            }
			self.RunCinterCommand(
				cmd,
				{ timeoutMs: 15000, acceptedTimeoutMs: 120000, resolveOnAccepted: true }
			)
				.then(launchSucceeded)
				.catch(launchFailed);

			setTimeout(function () {
				console.log("Starting image progress...")
				self.StartImageProgress()
				console.log("Image progress started")
			}, 500);
		}
		catch (e) {
			console.error('[GenerateImage] EXCEPTION', e);
			if (previousUciString) {
				this.gCinter.gCurrentControlCardUCI = new UCI(previousUciString);
			}
			alert('[GenerateImage] ' + (e && e.message ? e.message : e));
			try { this.emitGenerateState('error'); } catch (_) { }
			try {
				this.gCinter.UpdateStatusBar("", {
					mode: "task",
					clear: true,
					token: "forge.generate.image"
				});
				this.gCinter.UpdateStatusBar("Image generation failed: " + String(e && e.message ? e.message : e), {
					origin: "forge.generate.image",
					state: "error"
				});
			} catch (_) { }
			this.setSubmitState('idle');
		}

		return false
	},

	UpdateTemplate: function (templateElement) {
		var selectedTemplate = templateElement.options[templateElement.selectedIndex];
		var templateName = String(selectedTemplate.value || "").trim();

		if (!this.IsTemplateAllowedInCurrentForgeSession(templateName)) {
			var lockedTemplate = this.ApplyForgeSessionTemplateLock() || this.GetLockedTemplateNameForCurrentSession();
			if (templateElement) {
				this.EnsureTemplatePluginOption(lockedTemplate);
				templateElement.value = lockedTemplate;
				templateElement.disabled = templateElement.options.length <= 1;
			}
			this.gCinter.UpdateStatusBar("Template menu is locked to the current card type. Start a different card type from Collection to change modes.", {
				origin: "forge.template.lock",
				state: "info"
			});
			this.renderPanelForCard(this.ensureDraftControlCard());
			this.UpdateGenViewers();
			return false;
		}

		this.gCinter.UpdateStatus("UpdateTemplate " + templateName);

		this.gCinter.gCurrentTemplateName = templateName;
		this.SyncTemplateDescriptorField(templateElement);

		if (this.gCinter.gCurrentTemplateName.includes("AICTRLCT")) {
			this.gCinter.gCurrentTemplateName = "AICTRL" + this.gCinter.gCurrentTemplateName.substring(8);
		}

		this.invalidateTemplateRuntimeAssets(this.gCinter.gCurrentTemplateName);

		if (this._templateCache) {
			delete this._templateCache[this.gCinter.gCurrentTemplateName];
		}

		var currentCard = this.ensureDraftControlCard();
		currentCard.metadata.template_name = this.gCinter.gCurrentTemplateName;
		currentCard.metadata.template = this.gCinter.gCurrentTemplateName;
		currentCard.metadata.template_id = this.gCinter.gCurrentTemplateName;
		currentCard.metadata.templateId = this.gCinter.gCurrentTemplateName;

		currentCard.json_string = JSON.stringify(currentCard.metadata || {});

		this.controlCardDirty = true;
		this.EnsureCurrentTemplateLoaded({ forceReload: true }).then(() => {
			return this.RefreshCurrentTemplatePluginForCard ? this.RefreshCurrentTemplatePluginForCard(currentCard) : Promise.resolve();
		}).then(() => {
			this.renderPanelForCard(currentCard);
			this.UpdateGenViewers();
		});

		return false;
	},


	RefreshCurrentTemplatePluginForCard: async function (card) {
		var templateName = String((this.gCinter && this.gCinter.gCurrentTemplateName) || "").trim();
		var hostConfig = this.getTemplateHostConfig(templateName);
		if (!hostConfig) {
			throw new Error("Forge cannot refresh card: no registered host for " + templateName);
		}

		var metadata = card && card.metadata ? card.metadata : {};
		var refresh = typeof hostConfig.refreshForCard === "function"
			? hostConfig.refreshForCard
			: hostConfig.prepareCinterUI;
		if (typeof refresh !== "function") return;

		// A failed plugin refresh must not be reported as a successful card load.
		// Keep the timeout as an error, rather than silently continuing with stale UI.
		var timeoutHandle;
		try {
			await Promise.race([
				Promise.resolve().then(() => refresh(metadata, this, card)),
				new Promise(function (resolve, reject) {
					timeoutHandle = setTimeout(function () {
						reject(new Error("Forge plugin refresh timed out: " + templateName));
					}, 5000);
				})
			]);
		} finally {
			clearTimeout(timeoutHandle);
		}
	},

	ForceReselectCurrentTemplate: function (reason, delayMs) {
		var self = this;
		var delay = (delayMs === undefined || delayMs === null) ? 0 : Number(delayMs);
		if (!isFinite(delay) || delay < 0) delay = 0;

		setTimeout(function () {
			try {
				var select = document.getElementById("template-select");
				if (!select) {
					console.warn("[Forge] force template reselect skipped; #template-select missing", reason || "");
					return;
				}

				var templateName = String(self.gCinter && self.gCinter.gCurrentTemplateName || select.value || "").trim();
				if (!templateName) templateName = self.EnsureDefaultTemplateSelected ? self.EnsureDefaultTemplateSelected() : "";
				if (!templateName) return;

				if (typeof self.EnsureTemplatePluginOption === "function") {
					try { self.EnsureTemplatePluginOption(templateName); } catch (_) { }
				}

				var foundIndex = -1;
				for (var i = 0; select.options && i < select.options.length; i++) {
					if (String(select.options[i].value || "") === templateName) {
						foundIndex = i;
						break;
					}
				}
				if (foundIndex >= 0) select.selectedIndex = foundIndex;
				select.value = templateName;
				if (self.gCinter) self.gCinter.gCurrentTemplateName = templateName;
				if (typeof self.SyncTemplateDescriptorField === "function") self.SyncTemplateDescriptorField(select);

				// This intentionally sends the same path as the template popup selection.
				// Programmatic dispatch runs even when the value did not change, which is
				// what we need when Forge re-enters or a save left the viewers stale.
				select.setAttribute("data-force-template-reselect", String(reason || "force"));
				var dispatched = false;
				try {
					dispatched = select.dispatchEvent(new Event("change", { bubbles: true }));
				} catch (_) {
					dispatched = false;
				}
				select.removeAttribute("data-force-template-reselect");

				// Fallback for environments where the inline onchange handler was not wired.
				if (dispatched === false || !select.onchange) {
					self.UpdateTemplate(select);
				}
				console.log("[Forge] forced template reselect", { template: templateName, reason: reason || "" });
			} catch (e) {
				console.warn("[Forge] force template reselect failed", reason || "", e);
			}
		}, delay);
		return false;
	},

	SwapViews: function (buttonElement) {
		// Keep Forge deterministic: right card viewer is always card, center canvas is always artwork.
		this.canvasMode = "artwork";
		this.panelMode = "card";
		this.FillOptions();
		return false;
	},

	ClearPrompt: function () {
		var promptElement = this.getRenderedControlElement("prompt") || document.getElementById("prompt-textarea-input")
		if (promptElement != undefined) {
			promptElement.value = ""
			promptElement.dispatchEvent(new Event("input", { bubbles: true }));
			promptElement.dispatchEvent(new Event("change", { bubbles: true }));
		}
		this.setLegacyVisibleFieldValue("prompt-textarea-input", "");
		return false
	},
	ToggleRandom: function (element) {
		this.gCinter.UpdateStatus("Toggle Random")
		var hidden = document.getElementById('seed-randomize-hidden');
		if (hidden) hidden.value = element && element.checked ? '0' : '1';
		this.enhanceForgeInlineControls();
		return false
	},
	StartCraftMasterUpdateAll: function () {
		var self = this;
		var statusToken = "forge.craftmaster.update-all";
		if (this._craftMasterUpdateAllRunning) {
			try {
				this.gCinter.UpdateStatusBar("CraftMaster Update All is already running.", {
					origin: "forge.craftmaster.update-all",
					state: "warning"
				});
			} catch (_) { }
			return false;
		}

		this._craftMasterUpdateAllRunning = true;

		function payloadOf(response) {
			return response && response.result ? response.result : (response || {});
		}

		function setStatus(text, state) {
			try {
				state = state || "loading";
				if (state === "loading" || state === "thinking") {
					self.gCinter.UpdateStatusBar(text, {
						mode: "task",
						origin: "forge.craftmaster.update-all",
						state: state,
						token: statusToken
					});
					return;
				}
				self.gCinter.UpdateStatusBar("", {
					mode: "task",
					clear: true,
					token: statusToken
				});
				self.gCinter.UpdateStatusBar(text, {
					origin: "forge.craftmaster.update-all",
					state: state
				});
			} catch (_) { }
		}

		function finishWithError(error) {
			self._craftMasterUpdateAllRunning = false;
			var message = String(error && (error.message || error.error) || error || "Unknown error");
			console.error("[Forge] CraftMaster Update All failed", error);
			setStatus("CraftMaster Update All failed: " + message, "error");
		}

		function waitForCurrentWorld(worldName, worldIndex, worldCount) {
			return new Promise(function (resolve, reject) {
				var sawRunning = false;
				var lastVisualProgressKey = "";
				var lastVisualRefreshAt = 0;
				function poll() {
					self.RunCinterCommand("/craftmaster/MCMapRenderStatus", { timeoutMs: 15000 }).then(function (response) {
						var status = payloadOf(response);
						if (status && status.ok === false) throw new Error(status.error || "Map-render status failed");
						if (status.running === true) sawRunning = true;

						var dimension = String(status.dimension || "").trim();
						var percent = Number(status.percent_complete || 0);
						var detail = "CraftMaster Update All: " + worldName;
						if (dimension) detail += " / " + dimension;
						detail += " — world " + (worldIndex + 1) + "/" + worldCount;
						if (percent > 0 && percent < 100) detail += " — " + percent.toFixed(1) + "%";
						setStatus(detail, "loading");

						/*
						Update All already publishes the progressively flushed map URL in its
						status payload.  Refresh that image through Forge's existing progress
						render path; do not change world selection or renderer behavior.
						*/
						var worldMapURL = String(status.world_map_url || "").trim();
						var visualProgressKey = worldMapURL + "|" + String(status.chunks_completed || 0);
						var now = Date.now();
						if (worldMapURL && status.running === true &&
							visualProgressKey !== lastVisualProgressKey &&
							(now - lastVisualRefreshAt) >= 2000) {
							lastVisualProgressKey = visualProgressKey;
							lastVisualRefreshAt = now;
							self.RenderTemplateOperationImage(worldMapURL, { source: "craftmaster-update-all" });
						}

						if (sawRunning && status.done === true && status.running !== true) {
							if (status.complete === false || status.state === "failed" || status.state === "cancelled") {
								reject(new Error("Map rendering failed for " + worldName + (dimension ? " / " + dimension : "")));
								return;
							}
							resolve();
							return;
						}
						setTimeout(poll, 1000);
					}).catch(reject);
				}
				setTimeout(poll, 250);
			});
		}

		function renderWorld(worldName, worldIndex, worldCount) {
			setStatus("CraftMaster Update All: starting " + worldName + " — world " + (worldIndex + 1) + "/" + worldCount, "loading");
			var command = "/craftmaster/MCGenerateMap=" + encodeURIComponent(worldName) + "&dim=Overworld";
			return self.RunCinterCommand(command, {
				timeoutMs: 15000,
				acceptedTimeoutMs: 15000,
				resolveOnAccepted: true
			}).then(function (response) {
				var result = payloadOf(response);
				if (result && result.ok === false) throw new Error(result.error || ("Render was rejected for " + worldName));
				return waitForCurrentWorld(worldName, worldIndex, worldCount);
			});
		}

		setStatus("CraftMaster Update All: loading Java worlds…", "loading");
		var base = this.viewerServiceBase || (this.gCinter && typeof this.gCinter.GetViewerServiceBase === "function" ? this.gCinter.GetViewerServiceBase() : "");
		if (!base) {
			finishWithError(new Error("Missing viewer service base"));
			return false;
		}

		fetch(String(base).replace(/\/$/, "") + "/user?/CraftMaster/Worlds.json", {
			method: "GET",
			cache: "no-store"
		}).then(function (response) {
			if (!response.ok) throw new Error("Unable to read CraftMaster Worlds.json: " + response.status);
			return response.json();
		}).then(function (data) {
			var records = data && Array.isArray(data.worlds) ? data.worlds : [];
			var worldNames = records.filter(function (record) {
				return record && String(record.format || "").toLowerCase() === "java" && String(record.name || record.folder_name || "").trim();
			}).map(function (record) {
				return String(record.name || record.folder_name || "").trim();
			});

			worldNames = worldNames.filter(function (name, index, all) { return all.indexOf(name) === index; });
			if (!worldNames.length) throw new Error("No Java worlds were found");

			var sequence = Promise.resolve();
			worldNames.forEach(function (worldName, worldIndex) {
				sequence = sequence.then(function () {
					return renderWorld(worldName, worldIndex, worldNames.length);
				});
			});
			return sequence.then(function () { return worldNames.length; });
		}).then(function (worldCount) {
			self._craftMasterUpdateAllRunning = false;
			setStatus("CraftMaster Update All completed: " + worldCount + "/" + worldCount + " worlds.", "success");
		}).catch(finishWithError);

		return false;
	},

	GenerateRandomPrompt: function () {
		// CINTERFORGE_PLUGIN_TEXT_ACTION_DELEGATE
		// AI-specific prompt generation belongs to the template plugin when present.
		var plugin = this.GetCurrentTemplatePlugin ? this.GetCurrentTemplatePlugin() : null;
		if (plugin && typeof plugin.GenerateRandomPrompt === "function") {
			try {
				return plugin.GenerateRandomPrompt(this);
			} catch (e) {
				console.error("[Forge] plugin GenerateRandomPrompt failed", e);
				try { this.gCinter.UpdateStatusBar("Generate prompt failed: " + String(e.message || e)); } catch (_) { }
				return false;
			}
		}

		var themes = [
			"Neon Wasteland",
			"Mecha Frontier",
			"Crystalpunk",
			"Forgotten Gods",
			"Cyber Ruins",
			"Quantum Rift",
			"Blood Circuit",
			"Dreamforge",
			"Voidwalker",
			"Solar Reign",
			"Echo City",
			"Iron Horizon",
			"Aetherfall",
			"Shadow Nexus"
		]
		var self = this
		var gDoc = document
		var theme = themes[Math.round(Math.random() * (themes.length - 1))]
		var prompt = "Generate a Stable Diffusion Prompt with a " + theme + " theme that is less than 50 tokens long. Output the final prompt, and do not include any text before or after the prompt, like 'Generate a Stable Diffusion Prompt with a Dreamforge theme:' or 'Stable Diffusion prompt: ' "
		var url = this.viewerServiceBase + "/chat?" + encodeURIComponent(prompt)
		console.log("GenerateRandomPrompt: " + prompt)
		this.gCinter.DownloadItem(url, null, 'text', (response_in, path_written, url_retrieved) => {
			let response = response_in.trim();
			// Remove surrounding quotes if present
			if ((response.startsWith('"') && response.endsWith('"')) || (response.startsWith("'") && response.endsWith("'"))) {
				response = response.slice(1, -1).trim();
			}
			// promptElement.value = xhr2.responseText

			console.log("GenerateRandomPrompt Result: " + response)
			if (!self.setRenderedControlValue("prompt", response)) {
				var legacyPrompt = gDoc.getElementById("prompt-textarea-input");
				if (legacyPrompt) legacyPrompt.value = response;
			}
			self.setLegacyVisibleFieldValue("prompt-textarea-input", response);
			self.gCinter.UpdateStatusBar(response)
			self.controlCardDirty = true
			self.SyncHiddenGenerateFields(gDoc);
			self.UpdateGenViewers(() => {
				self.controlCardDirty = false;
				self.PopulateUI()
			})
		})
		return false
	},



	// ------------------------------------------------------------
	// ExportCurrentControlCard (ONLY the two branches shown)
	// ------------------------------------------------------------
	ExportCurrentControlCard: function (commandDict) {
		const uci = this.gCinter.GetCurrentUCI();
		const saveType = commandDict && commandDict.name;
		if (!uci || !saveType) return false;

		const suggestedName = (uci.getCardUCIString ? uci.getCardUCIString() : String(uci)) + ".jpg";
		const sourceUrl = uci.getURL ? uci.getURL(this.viewerServiceBase) : "";
		if (!sourceUrl) return false;

		// jpeg-export = ARTWORK (art_original)
		if (saveType === "jpeg-export") {
			const ensureArtBlob = (cb) => {
				if (this.gCinter.gCurrentControlCard && this.gCinter.gCurrentControlCard.art_original) {
					return cb(this.gCinter.gCurrentControlCard.art_original);
				}
				this.gCinter.DownloadCard(sourceUrl, null, (cb_data, dataURL, img, file) => {
					this.gCinter.LoadCinterCardFromMemory(img, file, (cardData) => cb(cardData.art_original));
				});
			};

			ensureArtBlob((artBlob) => {
				saveExportTemp(artBlob, suggestedName)
					.then((tempPath) => showDialog({ kind: "file", suggestedName, sourcePath: tempPath }))
					.then((resp) => this.gCinter.UpdateStatusBar(resp && resp.ok ? "Exported" : "Export cancelled"))
					.catch((e) => { console.warn("jpeg-export failed", e); this.gCinter.UpdateStatusBar("Export failed"); });
			});

			return false;
		}

		if (saveType === "aictrl-export") {
			this.gCinter.DownloadCard(sourceUrl, null, (cb_data, dataURL, img, file) => {
				// IMPORTANT: cb_data might be bytes OR a dataURL depending on your pipeline.
				// normalizeToJpegBlob handles both.
				saveExportTemp(cb_data || dataURL, suggestedName)
					.then((tempPath) => showDialog({ kind: "file", suggestedName, sourcePath: tempPath }))
					.then((resp) => this.gCinter.UpdateStatusBar(resp && resp.ok ? "Exported" : "Export cancelled"))
					.catch((e) => { console.warn("aictrl-export failed", e); this.gCinter.UpdateStatusBar("Export failed"); });
			});

			return false;
		}

		console.warn("Unknown export type:", saveType);
		return false;
	},

	GetCardProperty: function (cinter3D, propertyName) {
		const key = String(propertyName || "").trim();
		const currentCard = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
		const metadata = currentCard && currentCard.metadata ? currentCard.metadata : null;

		if (metadata && this.gCinter && this.gCinter.controlCardIO && typeof this.gCinter.controlCardIO.ResolvePayloadValueForControl === "function") {
			const resolved = this.gCinter.controlCardIO.ResolvePayloadValueForControl(metadata, key, key, null, null);
			if (resolved !== undefined && resolved !== null && String(resolved).trim().length) {
				return String(resolved);
			}
		}

		// 1) Prefer meta bag (this is what your template bindings point at: meta.*)
		const meta = (this.gCardMeta || this.meta || this.currentMeta || this.gMeta || null);

		const metaGet = (k) => {
			if (!meta) return "";
			const v = meta[k];
			return (v == null) ? "" : String(v);
		};

		const read = (...ids) => {
			for (const id of ids) {
				const el = document.getElementById(id);
				if (!el) continue;
				if ("value" in el) {
					const v = el.value;
					if (v != null && String(v).length) return String(v);
				}
				const t = el.textContent;
				if (t != null && String(t).trim().length) return String(t).trim();
			}
			return "";
		};

		// --- FIX THESE THREE ---
		if (key === "machine_name") return metaGet("machine-name") || read("machine_name", "machine-name") || (this.gCinter.gMachineName || "");
		if (key === "steam_name") return metaGet("steam-user-name") || read("steam_user_name", "steam-user-name") || (this.gCinter.gSteamUser || "");
		if (key === "number") return (this.gCinter.GetCurrentUCI?.()?.number || "") || metaGet("number") || read("number", "card-number") || "";


		// shared identity
		if (key === "powered_by") return read("powered-by", "powered_by") || "Powered by CinterForge";
		if (key === "uci") return (this.gCinter.GetCurrentUCI?.()?.getCardUCIString?.() || read("uci", "uci-value") || "");
		if (key === "number") return (this.gCinter.GetCurrentUCI?.()?.number || read("number", "card-number") || "");

		// front view
		if (key === "title") return read("title-descriptor", "title", "meta-title");
		if (key === "prompt") return read("prompt-text", "prompt", "meta-prompt");

		// model / style selects
		if (key === "model_preset") return read("model-name", "model-preset", "model_preset");
		if (key === "style_preset") return read("style-name", "style-preset", "style_preset", "style-presets");

		// generation sliders
		if (key === "seed_value") return read("seed-value", "seed_value");
		if (key === "steps_amount") return read("steps-amount", "steps_amount");
		if (key === "match_amount") return read("match-amount", "match_amount");

		// back view (only if you wire these ids in your UI)
		if (key === "width") return read("width", "gen-width");
		if (key === "height") return read("height", "gen-height");
		if (key === "image_strength_value") return read("image-strength", "image_strength_value");
		if (key === "avoid_prompt") return read("avoid-prompt", "avoid_prompt");

		// controlnet view (only if you wire these ids in your UI)
		if (key === "control_weight_value") return read("control-weight", "control_weight_value");
		if (key === "start") return read("control-start", "start");
		if (key === "end") return read("control-end", "end");

		return "";
	}



}
