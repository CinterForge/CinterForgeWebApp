/*

IdentifireWorkspace - Class that governs the Identifire workspace.

*/


IdentifireWorkspace = function () {
};

IdentifireWorkspace.prototype = {

	constructor: IdentifireWorkspace,

	init: function (cinter, properties, callback) {
		this.properties = properties
		this.gCinter = cinter
		this.gCinter.GetCardIO();
		this.instacardViewerL = null
		this.instacardViewerR = null
		this.templateName = "Place"
		this.ucRegPlaceholderSrc = ''; //  UCReg reference image source.
		this.handleLoadRequest = this.handleLoadRequest.bind(this);
		this.loadListenerAttached = false;
		this._pendingRenders = new Map(); // viewer -> {card_url, image_url, tries}
		this.serviceHost = (window.location && window.location.hostname) ? window.location.hostname : "127.0.0.1";
		this.viewerServiceBase = this.gCinter.GetViewerServiceBase()
		this._templateCardBundleCache = {};
		this.scanTemplateName = "SOURCE-Timestamp";
		this.registryTemplateName = (this.gCinter && this.gCinter.GetDefaultIdentifirePlugin && this.gCinter.GetDefaultIdentifirePlugin() || {}).template_name || "";
		this.currentIdentifirePlugin = (this.gCinter && this.gCinter.GetCurrentIdentifirePlugin) ? this.gCinter.GetCurrentIdentifirePlugin() : null;
		this.lastSourceImportResult = null;
		this.lastIdentifiedCardResult = null;
		this.currentRecognitionResult = null;
		this.currentRecognitionCandidates = [];
		this._identifireSelectorMode = 'universe';
		this._identifireOCRCandidateUCIs = [];
		this.lastImageData = null;
		this._boundSourceCardReadyHandler = null;
		this._templatePanelCache = {};
		this._controlsHost = null;
		this._panelRenderRequestId = 0;
		this.dataBinder = (typeof CardDataBinder === "function") ? new CardDataBinder({ enableDeepKeyFallback: true }) : null;
		this.panelRenderer = (typeof PanelRenderer === "function") ? new PanelRenderer({
			workspace: "identifire",
			values: {},
			resolveSelectOptions: (source, ctrl, values, schema) => this.ResolveIdentifireSelectOptions(source, ctrl, values, schema),
			onChange: (eventInfo) => this.OnIdentifireTemplatePanelChanged(eventInfo),
			onAction: (eventInfo) => this.OnIdentifireTemplatePanelAction(eventInfo)
		}) : null;
		if (cinter.IsHostedBrowser?.()) { callback(); return; }
		this.EnsureIdentifireRenderPlugins && this.EnsureIdentifireRenderPlugins();
		if (!this._boundInstalledPluginsChangedHandler) {
			this._boundInstalledPluginsChangedHandler = (evt) => {
				if (this.gCinter.gCurrentWorkspace !== 'Identifire') return;
				var installed = this.GetInstalledIdentifirePlugins ? this.GetInstalledIdentifirePlugins() : [];
				var current = this.GetCurrentIdentifirePlugin ? this.GetCurrentIdentifirePlugin() : null;
				var currentId = current && current.plugin_id ? String(current.plugin_id) : '';
				var stillInstalled = installed.some(function (plugin) { return String((plugin || {}).plugin_id || '') === currentId; });
				this.PopulateIdentifirePluginPicker && this.PopulateIdentifirePluginPicker();
				if (!stillInstalled && installed.length) {
					this.currentIdentifirePlugin = this.gCinter && typeof this.gCinter.SetCurrentIdentifirePlugin === 'function' ? this.gCinter.SetCurrentIdentifirePlugin(installed[0].plugin_id) : installed[0];
					this.SetIdentifireMode && this.SetIdentifireMode(this.currentIdentifirePlugin.plugin_id, { loadRegistry: true, selectDefault: true });
				} else if (!installed.length) {
					this.currentIdentifirePlugin = null;
					this.SetTemplatePropertiesEmpty && this.SetTemplatePropertiesEmpty('No Identifire recognizer is installed.');
				}
				console.log('[Identifire] installed plugin menu refreshed', installed.map(function (plugin) { return String((plugin || {}).plugin_id || ''); }));
			};
			document.addEventListener('cinter:native-feature-inventory-changed', this._boundInstalledPluginsChangedHandler, false);
		}
		if (!this._boundRegistryDataLoadedHandler) {
			this._boundRegistryDataLoadedHandler = (evt) => {
				if (this.gCinter.gCurrentWorkspace !== 'Identifire') return;
				var plugin = this.GetCurrentIdentifirePlugin ? this.GetCurrentIdentifirePlugin() : null;
				var publisher = plugin && plugin.publisher_code ? String(plugin.publisher_code).toUpperCase() : '';
				if (!publisher) return;
				var isReady = this.FirstRegistryUCIForPublisher && this.FirstRegistryUCIForPublisher(publisher);
				if (!isReady) return;
				this.ScheduleIdentifireRegistryRefresh && this.ScheduleIdentifireRegistryRefresh('registry-data-loaded');
			};
			document.addEventListener('cinter:registry-data-loaded', this._boundRegistryDataLoadedHandler, false);
			document.addEventListener('cinter:registry-data-invalidated', () => {
				this.SetTemplatePropertiesEmpty && this.SetTemplatePropertiesEmpty('Loading registry data…');
			}, false);
		}
		callback()
	},
	ResolveTemplatePluginName: function (workspaceName, fallbackName) {
		if (this.gCinter && typeof this.gCinter.ResolveTemplatePluginName === "function") {
			return this.gCinter.ResolveTemplatePluginName(workspaceName, fallbackName, fallbackName);
		}
		return fallbackName;
	},
	EnsureIdentifireRenderPlugins: function () {
		/*
		Identifire does not own publisher-specific render plugin lists.  Cinter loads
		template plugin scripts during app startup; those scripts register both their
		render plugin and their Identifire contract.  This method is only a defensive
		bridge for load-order races: it registers constructors that are already loaded
		and listed by plugin contracts, without naming specific publishers here.
		*/
		if (!this.gCinter || typeof this.gCinter.RegisterCinterForgePlugin !== 'function' || this.gCinter.IsHostedBrowser?.()) return;

		var cinter = this.gCinter;
		var global = (function () { return this; }).call();
		function clean(value) { return String(value || '').trim(); }

		try { cinter.EnsureIdentifirePluginContractsRegistered && cinter.EnsureIdentifirePluginContractsRegistered(); }
		catch (e) { console.warn('[Identifire] plugin contract scan failed', e); }

		function getExactRegisteredPlugin(pluginName) {
			var key = cinter.NormalizeTemplateName ? cinter.NormalizeTemplateName(pluginName) : clean(pluginName);
			return key && cinter.gPlugins ? (cinter.gPlugins[key] || null) : null;
		}

		function registerConcreteIfLoaded(pluginName, ctorName) {
			pluginName = clean(pluginName);
			ctorName = clean(ctorName);
			if (!pluginName || !ctorName) return null;

			var existing = getExactRegisteredPlugin(pluginName);
			if (existing && existing.__identifirePluginProxy !== true) return existing;

			var Ctor = global[ctorName];
			if (typeof Ctor !== 'function') return null;
			try {
				var plugin = new Ctor(cinter);
				cinter.RegisterCinterForgePlugin(pluginName, plugin);
				return plugin;
			} catch (e) {
				console.warn('[Identifire] failed to instantiate render plugin constructor', { pluginName: pluginName, ctorName: ctorName, error: e });
				return existing || null;
			}
		}

		/* SOURCE cards are scan/import cards, not a publisher. */
		registerConcreteIfLoaded(this.scanTemplateName || 'SOURCE-Timestamp', 'SourceCardPlugin');

		var plugins = cinter.GetIdentifirePlugins ? cinter.GetIdentifirePlugins() : [];
		for (var i = 0; i < plugins.length; i++) {
			var contract = plugins[i] || {};
			var templateName = clean(contract.template_name || contract.template || contract.plugin_id || contract.id);
			if (!templateName) continue;
			if (getExactRegisteredPlugin(templateName)) continue;
			registerConcreteIfLoaded(templateName, clean(contract.render_constructor || contract.plugin_constructor || 'UCRegPlugin'));
		}
	},

	EnsureIdentifireTemplatePluginLoaded: function (templateName) {
		templateName = this.NormalizeTemplateName ? this.NormalizeTemplateName(templateName || '') : String(templateName || '').trim();
		if (!templateName || !this.gCinter) return Promise.resolve(null);

		this.EnsureIdentifireRenderPlugins && this.EnsureIdentifireRenderPlugins();
		if (this.gCinter.GetCinterForgePlugin && this.gCinter.GetCinterForgePlugin(templateName)) {
			return Promise.resolve(this.gCinter.GetCinterForgePlugin(templateName));
		}

		if (typeof this.gCinter.EnsureTemplateHostPluginLoaded === 'function') {
			var self = this;
			return this.gCinter.EnsureTemplateHostPluginLoaded(templateName).then(function (plugin) {
				self.EnsureIdentifireRenderPlugins && self.EnsureIdentifireRenderPlugins();
				var registered = self.gCinter && self.gCinter.GetCinterForgePlugin ? self.gCinter.GetCinterForgePlugin(templateName) : null;
				if (!registered && !plugin) {
					console.warn('[Identifire] template host plugin still unavailable after load', { templateName: templateName });
				}
				return registered || plugin || null;
			}).catch(function (e) {
				console.warn('[Identifire] template host plugin load failed', { templateName: templateName, error: e && e.message ? e.message : String(e) });
				return null;
			});
		}

		return Promise.resolve(null);
	},

	NormalizeTemplateName: function (templateName) { var name = String(templateName || "").trim(); if (name.indexOf("AICTRLCT") >= 0) name = "AICTRL" + name.substring(8); return name; },
	BuildTemplateUrl: function (templateName) { var name = this.NormalizeTemplateName(templateName); return name ? ("template-card://" + name) : ""; },
	BuildTemplateCardUrl: function (templateName) {
		var name = this.NormalizeTemplateName(templateName);
		if (!name) return "";
		// Identifire should not carry its own template-card URL policy. Runtime
		// template cards are installed/hydrated through CinterFileIO, so delegate to
		// Cinter when available and keep the legacy URL only as a last-resort browser
		// path shape for older hosts.
		if (this.gCinter && typeof this.gCinter.BuildTemplateCardUrl === "function") {
			return this.gCinter.BuildTemplateCardUrl(name);
		}
		return this.viewerServiceBase.replace(/\/+$/, "") + "/user?/Templates/" + encodeURIComponent(name) + ".jpg";
	},
	RegisterTemplateCardBundle: function (templateName, bundle) {
		if (!bundle) return bundle;
		var name = this.NormalizeTemplateName(templateName || bundle.templateName || bundle.name || "");
		if (!name) return bundle;
		var key = "template-card://" + name;
		bundle.cacheKey = key;
		bundle.templateName = name;
		bundle.remoteUrl = null;
		this.gCinter.templateSourceBundles = this.gCinter.templateSourceBundles || {};
		this.gCinter.templateSourceBundles[key] = bundle;
		this.gCinter.templateSourceBundles[name] = bundle;
		if (typeof this.gCinter.RegisterTemplateSourceBundle === "function") {
			this.gCinter.RegisterTemplateSourceBundle(key, bundle);
			this.gCinter.RegisterTemplateSourceBundle(name, bundle);
		}
		return bundle;
	},
	LoadTemplateCardBundle: function (templateName, forceReload) {
		var name = this.NormalizeTemplateName(templateName);
		if (!name) return Promise.resolve(null);
		if (this.gCinter && typeof this.gCinter.LoadTemplateCardBundle === "function") {
			return this.gCinter.LoadTemplateCardBundle(name, forceReload === true).then((bundle) => {
				if (bundle) this.RegisterTemplateCardBundle(name, bundle);
				else console.warn('[Identifire] shared template bundle unavailable', name);
				return bundle || null;
			});
		}
		this._templateCardBundleCache = this._templateCardBundleCache || {};
		if (forceReload === true) {
			delete this._templateCardBundleCache[name];
			if (this.gCinter && this.gCinter.templateSourceBundles) {
				delete this.gCinter.templateSourceBundles[name];
				delete this.gCinter.templateSourceBundles["template-card://" + name];
			}
		}
		if (this._templateCardBundleCache[name]) return this._templateCardBundleCache[name];
		var existing = this.gCinter && this.gCinter.GetRegisteredTemplateSourceBundle ?
			(this.gCinter.GetRegisteredTemplateSourceBundle("template-card://" + name) || this.gCinter.GetRegisteredTemplateSourceBundle(name)) : null;
		if (!existing && this.gCinter && this.gCinter.templateSourceBundles) {
			existing = this.gCinter.templateSourceBundles["template-card://" + name] || this.gCinter.templateSourceBundles[name];
		}
		if (existing) {
			this.RegisterTemplateCardBundle(name, existing);
			this._templateCardBundleCache[name] = Promise.resolve(existing);
			return this._templateCardBundleCache[name];
		}

		var cardUrl = this.BuildTemplateCardUrl(name);
		var self = this;
		var request = new Promise(function (resolve) {
			var finish = function (bundle) {
				if (bundle) self.RegisterTemplateCardBundle(name, bundle);
				else console.warn('[Identifire] template card bundle unavailable', name, cardUrl);
				resolve(bundle || null);
			};
			var loadCardBlob = function (blob) {
				if (!blob) { finish(null); return; }
				var objectUrl = URL.createObjectURL(blob);
				var img = new Image();
				img.onload = function () {
					try {
						var io = self.gCinter.controlCardIO || self.gCinter;
						var loadFromMemory = io && typeof io.LoadCinterCardFromMemory === 'function' ? io.LoadCinterCardFromMemory.bind(io) :
							(self.gCinter && typeof self.gCinter.LoadCinterCardFromMemory === 'function' ? self.gCinter.LoadCinterCardFromMemory.bind(self.gCinter) : null);
						if (!loadFromMemory) { try { URL.revokeObjectURL(objectUrl); } catch (_) { } finish(null); return; }
						loadFromMemory(img, blob, function (cardData) {
							try { URL.revokeObjectURL(objectUrl); } catch (_) { }
							var cardIO = self.gCinter.controlCardIO || self.gCinter;
							var bundle = null;
							if (cardIO && typeof cardIO.GetCardPackageBundle === 'function') bundle = cardIO.GetCardPackageBundle(cardData);
							if (!bundle && cardIO && typeof cardIO.GetEmbeddedTemplateBundle === 'function') bundle = cardIO.GetEmbeddedTemplateBundle(cardData);
							if (!bundle && cardData && cardData.templateBundle) bundle = cardData.templateBundle;
							if (!bundle && cardData && cardData.package) bundle = { package: cardData.package, assetEntries: cardData.assetEntries || cardData.asset_entries || {}, assets: cardData.assets || cardData.assetMap || cardData.asset_map || {} };
							if (bundle) {
								bundle.card = cardData;
								bundle.cardUrl = cardUrl;
								bundle.templateName = name;
								if (!bundle.template && self.gCinter && typeof self.gCinter.GetTemplateDefinitionFromBundle === 'function') {
									bundle.template = self.gCinter.GetTemplateDefinitionFromBundle(name, bundle) || null;
								}
							}
							finish(bundle);
						});
					} catch (e) { try { URL.revokeObjectURL(objectUrl); } catch (_) { } console.warn('[Identifire] template extraction failed', name, e); finish(null); }
				};
				img.onerror = function () { try { URL.revokeObjectURL(objectUrl); } catch (_) { } finish(null); };
				img.src = objectUrl;
			};
			if (self.gCinter && typeof self.gCinter.DownloadItem === 'function') {
				self.gCinter.DownloadItem(cardUrl, cardUrl, 'blob', function (blob) { loadCardBlob(blob); });
			} else if (self.gCinter && typeof self.gCinter.DownloadCard === 'function') {
				self.gCinter.DownloadCard(cardUrl, null, function (cbData, dataURL, img, file) { loadCardBlob(file || cbData || null); });
			} else finish(null);
		});
		this._templateCardBundleCache[name] = request;
		return request;
	},
	InitializeViewers: function (callback) {
		var self = this;
		var done = function () { if (callback) callback(); };
		if (this.instacardViewerL == null) {
			this.InitializeScanViewer(function () {
				if (self.instacardViewerR == null) self.InitializeUCRegViewer(done);
				else done();
			});
			return;
		}
		if (this.instacardViewerR == null) {
			this.InitializeUCRegViewer(done);
			return;
		}
		done();
	},
	ResolveRegistryTemplateName: function () {
		var name = this.NormalizeTemplateName(this.registryTemplateName || (this.GetIdentifireTemplateName && this.GetIdentifireTemplateName()) || "");
		if (name) return name;
		try {
			var plugins = this.GetInstalledIdentifirePlugins ? this.GetInstalledIdentifirePlugins() : [];
			for (var i = 0; i < plugins.length; i++) {
				name = this.NormalizeTemplateName(plugins[i] && (plugins[i].template_name || plugins[i].registry_template || plugins[i].templateName) || "");
				if (name) return name;
			}
		} catch (_) { }
		return "";
	},
	InitializeUCRegViewer: function (viewerTarget, callback) {
		if (typeof viewerTarget === "function" && callback === undefined) { callback = viewerTarget; viewerTarget = null; }
		var canvasEl = document.getElementById("ViewerUCRegCard");
		if (canvasEl != undefined) {
			this.EnsureIdentifireRenderPlugins && this.EnsureIdentifireRenderPlugins();
			this.instacardViewerR = new Cinter3D(this.gCinter);
			this.gCinter.UpdateStatus("Initializing UCReg Viewer...");
			var gltfURL = "./Assets/3D/Card/Card.gltf";
			var binURL = "./Assets/3D/Card/card.bin";
			var registryTemplate = this.ResolveRegistryTemplateName();
			var self = this;
			if (!registryTemplate) {
				console.warn('[Identifire] registry viewer initialization deferred; no installed registry template is selected');
				this.instacardViewerR.initialize(canvasEl, gltfURL, binURL, "", callback);
				return this.instacardViewerR;
			}
			this.registryTemplateName = registryTemplate;
			this._activeRegistryViewerTemplate = registryTemplate;
			var viewer = this.instacardViewerR;
			this.LoadTemplateCardBundle(registryTemplate).then(async function (bundle) {
				if (!bundle) throw new Error('registry template bundle unavailable: ' + registryTemplate);
				if (self.gCinter.IsHostedBrowser?.()) {
					if (!await self.EnsureIdentifireTemplatePluginLoaded(registryTemplate)) throw new Error('Missing renderer: '+registryTemplate);
					if (viewer !== self.instacardViewerR) { if(callback) callback(); return; }
				}
				self.ApplyIdentifireViewerTemplateAspect && self.ApplyIdentifireViewerTemplateAspect('right', registryTemplate);
				self.instacardViewerR.initialize(canvasEl, gltfURL, binURL, registryTemplate, callback);
			}).catch(function (error) {
				console.warn('[Identifire] registry viewer template initialization failed', registryTemplate, error);
				if (self.gCinter.IsHostedBrowser?.()) {
                    if (viewer === self.instacardViewerR) { viewer.destroy?.(); self.instacardViewerR = null; self.gCinter.UpdateStatusBar('Identifire: '+error.message,{state:'error'}); }
                    if (callback) callback();
                } else self.instacardViewerR.initialize(canvasEl, gltfURL, binURL, "", callback);
			});
			return this.instacardViewerR;
		}
		return undefined;
	},
	InitializeScanViewer: function (callback) {
		var canvasEl = document.getElementById("ViewerScannedCard");
		if (canvasEl != undefined) {
			this.EnsureIdentifireRenderPlugins && this.EnsureIdentifireRenderPlugins();
			this.instacardViewerL = new Cinter3D(this.gCinter);
			this.gCinter.UpdateStatus("Initializing Scan Viewer...");
			var gltfURL = "./Assets/3D/Card/Card.gltf";
			var binURL = "./Assets/3D/Card/card.bin";
			var self = this;
			var viewer = this.instacardViewerL;
			this.LoadTemplateCardBundle("SOURCE-Timestamp").then(async function (bundle) {
                if (!bundle) throw new Error('Missing SOURCE-Timestamp template bundle');
                if (self.gCinter.IsHostedBrowser?.()) {
                    if (!await self.EnsureIdentifireTemplatePluginLoaded('SOURCE-Timestamp')) throw new Error('Missing SOURCE-Timestamp renderer');
                    if (viewer !== self.instacardViewerL) { if(callback) callback(); return; }
                }
				self.ApplyIdentifireViewerTemplateAspect && self.ApplyIdentifireViewerTemplateAspect('left', "SOURCE-Timestamp");
				self.instacardViewerL.initialize(canvasEl, gltfURL, binURL, "SOURCE-Timestamp", callback);
			}).catch(function (error) {
                if (self.instacardViewerL === viewer) { viewer.destroy?.(); self.instacardViewerL = null; }
                console.error('[Identifire] Scan viewer initialization failed', error);
                self.gCinter.UpdateStatusBar('Identifire initialization failed: ' + error.message, {state: 'error'});
				if (self.gCinter.IsHostedBrowser?.() && callback) callback();
            });
			return this.instacardViewerL;
		}
		return undefined;
	},
	getViewerSide: function (viewer) {
		if (!viewer) return 'unknown';
		return (viewer === this.instacardViewerL) ? 'left' : (viewer === this.instacardViewerR) ? 'right' : 'unknown';
	},




	// Draws a set of bounding boxes on the canvas
	addBoundingBoxes: function (items, color) {
		ctx.strokeStyle = color;
		ctx.lineWidth = 2;
		items.forEach(item => {
			const { x0, y0, x1, y1 } = item.bbox;
			const width = x1 - x0;
			const height = y1 - y0;
			//Create a box of this color
			// ctx.strokeRect(x0, y0, width, height);
			console.log(`Box: ${word.text}, Bounding Box: (${x0}, ${y0}) to (${x1}, ${y1})`);
		});
	},

	// Displays recognized text, organized by paragraphs
	addText: function (words, color) {
		ctx.strokeStyle = color;
		words.forEach(word => {
			const { x0, y0, x1, y1 } = word.bbox;
			console.log(`Word: ${word.text}, Bounding Box: (${x0}, ${y0}) to (${x1}, ${y1})`);
			// Use these coordinates to draw a box on a canvas
		});
	},

	EnsureViewersReady: function () {
		var self = this;
		if (this._viewerInitPromise) return this._viewerInitPromise;
		if (this.instacardViewerL && this.instacardViewerR) return Promise.resolve(true);
		this._viewerInitPromise = new Promise(function (resolve) {
			try {
				self.InitializeViewers(function () { resolve(!!(self.instacardViewerL && self.instacardViewerR)); });
			} catch (e) {
				console.warn('[Identifire] viewer initialization failed', e);
				resolve(false);
			}
		}).finally(function () { self._viewerInitPromise = null; });
		return this._viewerInitPromise;
	},

	ResetRegistryViewerForTemplate: function (templateName) {
		var nextTemplate = this.NormalizeTemplateName(templateName || this.registryTemplateName || (this.GetIdentifireTemplateName && this.GetIdentifireTemplateName()) || "");
		if (!nextTemplate) return;
		if (this._activeRegistryViewerTemplate === nextTemplate && this.instacardViewerR) return;
		this.registryTemplateName = nextTemplate;
		try {
			if (this.instacardViewerR && this.instacardViewerR.engine && typeof this.instacardViewerR.engine.dispose === "function") {
				this.instacardViewerR.engine.dispose();
			}
		} catch (e) {
			console.warn("[Identifire] failed disposing old registry viewer", e);
		}
		this.instacardViewerR = null;
		this._viewerInitPromise = null;
		this._activeRegistryViewerTemplate = "";
	},


	GetTemplateDocumentAspect: function (templateName) {
		templateName = this.NormalizeTemplateName(templateName || '');
		if (!templateName || !this.gCinter || !this.gCinter.templateCache) return 2.5 / 3.5;
		var keys = [this.BuildTemplateUrl ? this.BuildTemplateUrl(templateName) : ('template-card://' + templateName), templateName];
		for (var i = 0; i < keys.length; i++) {
			var t = this.gCinter.templateCache[keys[i]];
			if (!t) continue;
			var w = Number(t.width || (t.document && (t.document.right - t.document.left)) || 0);
			var h = Number(t.height || (t.document && (t.document.bottom - t.document.top)) || 0);
			if (w > 0 && h > 0) return w / h;
		}
		return 2.5 / 3.5;
	},

	ApplyIdentifireViewerTemplateAspect: function (side, templateName) {
		/*
		Identifire no longer changes DOM/canvas aspect ratios here.  The
		SOURCE/UCREG/Workshop templates are taller than a plain card because
		they include a slab/header, and that aspect is now handled in the
		card render/display surface itself.  Touching CSS aspect ratios here
		fights Babylon's canvas sizing and can clip the initial/placeholder
		render before a real card image is applied.
		*/
		try {
			var viewer = side === 'right' ? this.instacardViewerR : this.instacardViewerL;
			setTimeout(function () {
				try { if (viewer && viewer.engine && typeof viewer.engine.resize === 'function') viewer.engine.resize(); } catch (_) { }
			}, 0);
			try { console.log('[Identifire] viewer template aspect delegated to card surface', { side: side, templateName: templateName }); } catch (_) { }
		} catch (e) {
			console.warn('[Identifire] failed resizing delegated viewer', { side: side, templateName: templateName, error: e && e.message ? e.message : String(e) });
		}
	},


	GetImageSourceForRender: function (imageData) {
		// Back-compatible alias: Identifire's primary renderable source is now the
		// cropped card image.  Use GetRawImageSourceForRender for the left/raw viewer.
		return this.GetCroppedImageSourceForRender ? this.GetCroppedImageSourceForRender(imageData) : null;
	},

	GetRawImageSourceForRender: function (imageData) {
		if (!imageData) return null;
		return imageData.originalFile || imageData.original_file || imageData.sourceFile || imageData.rawFile || imageData.file || imageData.originalDataUrl || imageData.original_source_image_uri || imageData.dataUrl || imageData.dataURL || imageData.url || null;
	},

	GetCroppedImageSourceForRender: function (imageData) {
		if (!imageData) return null;
		return imageData.croppedFile || imageData.cropped_file || imageData.cardCropFile || imageData.cropFile || imageData.ocrImageDataUrl || imageData.ocr_image_uri || imageData.file || imageData.dataUrl || imageData.dataURL || imageData.url || null;
	},

	GetFallbackArtworkPlaceholderSource: function (templateName) {
		templateName = this.NormalizeTemplateName(templateName || this.registryTemplateName || this.scanTemplateName || 'SOURCE-Timestamp');
		this._identifirePlaceholderObjectUrls = this._identifirePlaceholderObjectUrls || {};
		try {
			var bundle = null;
			if (this.gCinter && typeof this.gCinter.GetRegisteredTemplateSourceBundle === 'function') {
				bundle = this.gCinter.GetRegisteredTemplateSourceBundle('template-card://' + templateName) || this.gCinter.GetRegisteredTemplateSourceBundle(templateName);
			}
			if (!bundle && this.gCinter && this.gCinter.templateSourceBundles) bundle = this.gCinter.templateSourceBundles['template-card://' + templateName] || this.gCinter.templateSourceBundles[templateName];
			var assets = bundle && (bundle.assets || bundle.assetMap || bundle.asset_map || {});
			var entries = bundle && (bundle.assetEntries || bundle.asset_entries || {});
			var keys = [];
			Object.keys(assets || {}).forEach(function (k) { keys.push(k); });
			Object.keys(entries || {}).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
			for (var i = 0; i < keys.length; i++) {
				var key = String(keys[i] || '');
				if (!/artwork\s*place\s*holder|artworkplaceholder|artwork_placeholder|artwork-place-holder|artwork-placeholder/i.test(key)) continue;
				var candidate = assets[key] || (entries[key] && (entries[key].blob || entries[key].data || entries[key].file)) || null;
				if (candidate instanceof Blob && candidate.size) {
					var cacheKey = templateName + '::' + key;
					if (!this._identifirePlaceholderObjectUrls[cacheKey]) this._identifirePlaceholderObjectUrls[cacheKey] = URL.createObjectURL(candidate);
					return this._identifirePlaceholderObjectUrls[cacheKey];
				}
			}
		} catch (e) {
			console.warn('[Identifire] template artwork placeholder lookup failed', templateName, e);
		}
		return './Assets/Images/ArtworkPlaceHolder.png';
	},

	GetRenderableImageSource: function (imageSource) {
		if (!imageSource) return null;
		if (imageSource instanceof Blob) {
			try {
				if (!imageSource.__identifireObjectUrl) imageSource.__identifireObjectUrl = URL.createObjectURL(imageSource);
				return imageSource.__identifireObjectUrl;
			} catch (e) {
				console.warn('[Identifire] failed creating render URL for image blob', e);
				return null;
			}
		}
		return imageSource;
	},

	ApplySourceImportResultToImageData: function (imageData, result) {
		if (!imageData || !result) return imageData;
		// Source-card import results are not allowed to replace the Stage 1
		// canonical crop used by the UCREG card/recognition path.  Identifire
		// keeps the original scan as imageData.file/originalFile so the SOURCE
		// card represents the source artifact.  The cropped/rectified image is
		// stored separately and used only for UCREG/final OCR.
		if (result.cropped_source_blob instanceof Blob) {
			imageData.sourceCardArtworkFile = result.cropped_source_blob;
			if (!(imageData.croppedFile instanceof Blob) && result.cropped_source_blob.__cinterforgeCrop) {
				imageData.croppedFile = result.cropped_source_blob;
				imageData.crop_rect = result.cropped_source_blob.__cinterforgeCrop || imageData.crop_rect || null;
			}
		}
		return imageData;
	},

	RenderSourcePreview: function (imageData) {
		var self = this;
		var sourceImage = this.GetRenderableImageSource(this.GetRawImageSourceForRender(imageData) || this.GetFallbackArtworkPlaceholderSource('SOURCE-Timestamp'));
		if (!sourceImage) return Promise.resolve(false);
		return this.EnsureViewersReady().then(function () {
			if (!self.instacardViewerL) return false;
			var sourceTemplateName = 'SOURCE-Timestamp';
			return self.LoadTemplateCardBundle(sourceTemplateName).then(function () {
				return self.EnsureIdentifireTemplatePluginLoaded(sourceTemplateName);
			}).then(function () {
				self.ApplyIdentifireViewerTemplateAspect && self.ApplyIdentifireViewerTemplateAspect('left', sourceTemplateName);
				var templateSource = self.BuildTemplateUrl(sourceTemplateName);
				return new Promise(function (resolve) {
					try {
						self.instacardViewerL.Load(templateSource, sourceImage, function (artworkImage) {
							try {
								self.instacardViewerL.Render('card', artworkImage, { identifire: true, viewerSide: 'left', templateName: sourceTemplateName, stabilizeCamera: true, identifireCameraFacing: true, artworkFitMode: 'contain', artworkTargetAspect: 2.5 / 3.5, artworkFillStyle: '#050505' }, function () { resolve(true); });
							} catch (renderError) {
								console.warn('[Identifire] source viewer render failed', renderError);
								resolve(false);
							}
						});
					} catch (loadError) {
						console.warn('[Identifire] source viewer load failed', loadError);
						resolve(false);
					}
				});
			});
		});
	},

	UpdateRegistryReferenceImage: function (recognition) {
		var img = document.querySelector('[data-identifire-registry-reference-image]');
		if (!img) return '';
		var refUrl = '';
		try {
			refUrl = String((recognition && (recognition.image_url || recognition.cropped_image_url)) || '');
			if ((!refUrl || !/^https?:|^data:image|^blob:/i.test(refUrl)) && recognition && recognition.uci && this.GetRegistryArtworkURLForUCIString) {
				refUrl = this.GetRegistryArtworkURLForUCIString(recognition.uci) || refUrl;
			}
		} catch (_) { refUrl = ''; }
		if (!refUrl) refUrl = this.GetFallbackArtworkPlaceholderSource(this.registryTemplateName || (this.GetIdentifireTemplateName && this.GetIdentifireTemplateName()) || '');
		img.src = refUrl;
		img.alt = recognition && recognition.name ? ('Registry reference: ' + recognition.name) : 'Registry reference image';
		return refUrl;
	},

	GetIdentifirePublisherBorderFillStyle: function (pluginOrPublisher) {
		var text = '';
		try {
			if (typeof pluginOrPublisher === 'string') text = pluginOrPublisher;
			else if (pluginOrPublisher) text = [pluginOrPublisher.plugin_id, pluginOrPublisher.publisher_code, pluginOrPublisher.uci_type_code, pluginOrPublisher.template_name, pluginOrPublisher.card_game_name].join('\n');
			else {
				var plugin = this.GetCurrentIdentifirePlugin ? (this.GetCurrentIdentifirePlugin() || {}) : {};
				text = [plugin.plugin_id, plugin.publisher_code, plugin.uci_type_code, plugin.template_name, plugin.card_game_name].join('\n');
			}
		} catch (_) { text = ''; }
		text = String(text || '').toLowerCase();
		if (text.indexOf('ptcg') >= 0 || text.indexOf('pokemon') >= 0 || text.indexOf('pokemn') >= 0) return '#f4d12f';
		if (text.indexOf('ygdb') >= 0 || text.indexOf('yugioh') >= 0 || text.indexOf('konami') >= 0 || text.indexOf('yu-gi') >= 0) return '#111a35';
		return '#050505';
	},

	BuildIdentifireRegistryCardURL: function (recognition) {
		var uci = String((recognition && recognition.uci) || '').trim();
		if (!uci) return '';
		if (this.gCinter && typeof this.gCinter.BuildRegistryCardURL === 'function') return this.gCinter.BuildRegistryCardURL(uci);
		return 'https://ucreg.io/reg/cards/' + encodeURIComponent(uci);
	},

	BuildIdentifireRegistryJSONURL: function (recognition) {
		var uci = String((recognition && recognition.uci) || '').trim();
		if (!uci) return '';
		if (this.gCinter && typeof this.gCinter.BuildRegistryCardJSONURL === 'function') return this.gCinter.BuildRegistryCardJSONURL(uci);
		return 'https://json.ucreg.io/uci/' + encodeURIComponent(uci) + '.json';
	},

	EnsureIdentifireQRCodeImageElement: function (recognition) {
		var self = this;
		var url = this.BuildIdentifireRegistryJSONURL ? this.BuildIdentifireRegistryJSONURL(recognition) : (this.BuildIdentifireRegistryCardURL ? this.BuildIdentifireRegistryCardURL(recognition) : '');
		if (!url || !this.gCinter || typeof this.gCinter.CreateQRCodeBlobAsync !== 'function') return Promise.resolve(null);
		this._identifireQrImageCache = this._identifireQrImageCache || {};
		if (this._identifireQrImageCache[url]) return Promise.resolve(this._identifireQrImageCache[url]);
		var qrBlobPromise = this.gCinter.CreateQRCodeBlobAsync(url, { size: 512 });
		return qrBlobPromise.then(function (blob) {
			if (!(blob instanceof Blob) || !blob.size) return null;
			return self.gCinter.BlobToImageElementAsync(blob).then(function (img) {
				self._identifireQrImageCache[url] = img;
				try { console.log('[Identifire.QR] registry QR ready', { url: url, width: img && img.width, height: img && img.height }); } catch (_) { }
				return img;
			});
		}).catch(function (e) {
			console.warn('[Identifire.QR] registry QR generation failed', { url: url, error: e && e.message ? e.message : String(e) });
			return null;
		});
	},

	BuildIdentifireRenderMetadata: function (recognition) {
		var values = this.BuildIdentifirePanelValues ? this.BuildIdentifirePanelValues(recognition || this.currentRecognitionResult || {}) : {};
		Object.assign(values, this._identifirePanelValues || {});
		var registryUrl = this.BuildIdentifireRegistryCardURL ? this.BuildIdentifireRegistryCardURL(recognition || this.currentRecognitionResult || {}) : '';
		var registryJsonUrl = this.BuildIdentifireRegistryJSONURL ? this.BuildIdentifireRegistryJSONURL(recognition || this.currentRecognitionResult || {}) : '';
		if (registryUrl) values.registry_url = registryUrl;
		if (registryJsonUrl) {
			values.registry_json_url = registryJsonUrl;
			values.identifire_qr_url = registryJsonUrl;
			values.qr_text = registryJsonUrl;
		}
		return values;
	},

	RenderRegistryPreview: function (recognition, croppedImageSource) {
		var self = this;
		this.UpdateRegistryReferenceImage && this.UpdateRegistryReferenceImage(recognition);
		var registryTemplateName = this.ResolveRegistryTemplateName ? this.ResolveRegistryTemplateName() : (this.registryTemplateName || (this.GetIdentifireTemplateName && this.GetIdentifireTemplateName()) || '');
		if (!registryTemplateName) { console.warn('[Identifire] registry preview skipped; no installed registry template'); return Promise.resolve(false); }
		var previewToken = (this._registryPreviewToken = (this._registryPreviewToken || 0) + 1);
		var croppedImage = this.GetRenderableImageSource(croppedImageSource || this.GetCroppedImageSourceForRender(this.lastImageData) || this.GetFallbackArtworkPlaceholderSource(registryTemplateName));
		if (!croppedImage) return Promise.resolve(false);
		this.ResetRegistryViewerForTemplate && this.ResetRegistryViewerForTemplate(registryTemplateName);
		var metadata = this.BuildIdentifireRenderMetadata ? this.BuildIdentifireRenderMetadata(recognition || this.currentRecognitionResult || {}) : {};
		var fillStyle = this.GetIdentifirePublisherBorderFillStyle ? this.GetIdentifirePublisherBorderFillStyle((recognition && recognition.plugin) || this.GetCurrentIdentifirePlugin()) : '#050505';
		return this.EnsureIdentifireQRCodeImageElement(recognition || this.currentRecognitionResult || {}).then(function (qrImage) {
			return self.EnsureViewersReady().then(function () {
				if (previewToken !== self._registryPreviewToken) return false;
				if (!self.instacardViewerR) return false;
				registryTemplateName = self.ResolveRegistryTemplateName ? self.ResolveRegistryTemplateName() : (self.registryTemplateName || registryTemplateName || '');
				if (!registryTemplateName) return false;
				return self.LoadTemplateCardBundle(registryTemplateName).then(function () {
					return self.EnsureIdentifireTemplatePluginLoaded(registryTemplateName);
				}).then(function () {
					self.ApplyIdentifireViewerTemplateAspect && self.ApplyIdentifireViewerTemplateAspect('right', registryTemplateName);
					var templateSource = self.BuildTemplateUrl(registryTemplateName);
					return new Promise(function (resolve) {
						try {
							self.instacardViewerR.Load(templateSource, croppedImage, function (artworkImage) {
								if (previewToken !== self._registryPreviewToken) { resolve(false); return; }
								try {
									var bindings = {
										identifire: true,
										viewerSide: 'right',
										templateName: registryTemplateName,
										registryUci: recognition && recognition.uci,
										stabilizeCamera: true,
										identifireCameraFacing: true,
										artworkFitMode: 'contain',
										artworkFillStyle: fillStyle,
										artworkTargetAspect: 2.5 / 3.5,
										metadata: metadata,
										assetMap: {},
										allowArtworkFallback: true
									};
									if (qrImage) bindings.assetMap.QRCode = qrImage;
									self.instacardViewerR.Render('card', artworkImage, bindings, function () { resolve(true); });
								} catch (renderError) {
									console.warn('[Identifire] registry/crop viewer render failed', renderError);
									resolve(false);
								}
							});
						} catch (loadError) {
							console.warn('[Identifire] registry/crop viewer load failed', loadError);
							resolve(false);
						}
					});
				});
			});
		});
	},

	UpdateViewers: function (imageData, uci_string, recognition) {
		var rawImage = this.GetRawImageSourceForRender(imageData);
		var croppedImage = this.GetCroppedImageSourceForRender(imageData);
		if (recognition && recognition.plugin && recognition.plugin.template_name) this.registryTemplateName = recognition.plugin.template_name;
		this.RenderSourcePreview(imageData || this.lastImageData || null);
		this.RenderRegistryPreview(recognition || this.currentRecognitionResult || null, croppedImage || rawImage);
		return {
			leftInitialized: !!this.instacardViewerL,
			rightInitialized: !!this.instacardViewerR,
			card: uci_string || (recognition && recognition.uci) || '',
			image: croppedImage || rawImage || ''
		};
	},
	ClearIdentifireModeSelectionState: function (reason) {
		this._registryPreviewToken = (this._registryPreviewToken || 0) + 1;
		this.currentRecognitionResult = null;
		this.currentRecognitionCandidates = [];
		this._identifireOCRCandidateUCIs = [];
		this._identifireSelectorMode = 'universe';
		this._identifirePanelValues = {};
		this._identifireSelectorSearchQueries = {};
		this._identifireSelectorMaps = {};
		this._identifireSelectorLabels = {};
		this._identifireSelectorCurrentLabels = {};
		this._identifireSelectorSelectedUci = '';
		this._identifireSelectorRegistry = null;
		if (this.panelRenderer && this.panelRenderer.values) this.panelRenderer.values = {};

		// The Identifire sources are global Cinter UI source keys.  On publisher/template
		// switches, clear the unscoped and known scoped selector sources so the next
		// render cannot briefly reuse Magic options while Pokémon/Yu-Gi-Oh is loading.
		try {
			var sources = this.gCinter && this.gCinter.cinteruiSources;
			if (sources) {
				var sourceIds = ['publishers', 'publisher', 'types', 'type', 'type_names', 'registry_types', 'year', 'years', 'year_names', 'set_names', 'set_name', 'sets', 'set', 'card_names', 'card_name', 'cards', 'card', 'names', 'name'];
				var plugins = this.gCinter && typeof this.gCinter.GetIdentifirePlugins === 'function' ? this.gCinter.GetIdentifirePlugins() : [];
				var templateIds = plugins.map(function (plugin) { return String(plugin.template_name || plugin.template || plugin.plugin_id || '').trim(); }).filter(Boolean);
				for (var i = 0; i < sourceIds.length; i++) delete sources[sourceIds[i]];
				for (var t = 0; t < templateIds.length; t++) {
					for (var j = 0; j < sourceIds.length; j++) delete sources[templateIds[t] + '::' + sourceIds[j]];
				}
			}
		} catch (_) { }
		try { console.log('[Identifire] mode state cleared', { reason: reason || 'mode-switch' }); } catch (_) { }
	},

	SetIdentifireMode: function (pluginOrMode, options) {
		options = options || {};
		var previousPlugin = this.currentIdentifirePlugin || (this.gCinter && this.gCinter.GetCurrentIdentifirePlugin ? this.gCinter.GetCurrentIdentifirePlugin() : null);
		previousPlugin = this.SanitizeIdentifireRegistryPlugin ? this.SanitizeIdentifireRegistryPlugin(previousPlugin) : previousPlugin;
		var previousPluginId = previousPlugin && previousPlugin.plugin_id ? String(previousPlugin.plugin_id) : '';
		var previousPublisher = previousPlugin && previousPlugin.publisher_code ? String(previousPlugin.publisher_code).toUpperCase() : '';
		var previousTemplateName = previousPlugin ? String(previousPlugin.template_name || previousPlugin.template || previousPlugin.plugin_id || this.registryTemplateName || '') : String(this.registryTemplateName || '');

		var requestedMode = pluginOrMode || (this.gCinter && this.gCinter.GetDefaultIdentifirePluginId ? this.gCinter.GetDefaultIdentifirePluginId() : '');
		var plugin = null;
		try {
			plugin = this.gCinter && this.gCinter.SetCurrentIdentifirePlugin ? this.gCinter.SetCurrentIdentifirePlugin(requestedMode) : null;
		} catch (e) {
			console.warn('[Identifire] failed to set mode', requestedMode, e);
		}
		this.currentIdentifirePlugin = this.SanitizeIdentifireRegistryPlugin ? this.SanitizeIdentifireRegistryPlugin(plugin) : plugin;
		if (this.currentIdentifirePlugin) {
			var nextPluginId = String(this.currentIdentifirePlugin.plugin_id || requestedMode || '').trim();
			var nextPublisher = this.currentIdentifirePlugin.publisher_code ? String(this.currentIdentifirePlugin.publisher_code).toUpperCase() : '';
			var nextRegistryTemplateName = String(this.currentIdentifirePlugin.template_name || this.currentIdentifirePlugin.template || this.currentIdentifirePlugin.plugin_id || this.registryTemplateName || '').trim();
			var publisherChanged = !!(previousPublisher && nextPublisher && previousPublisher !== nextPublisher);
			var pluginChanged = !!(previousPluginId && nextPluginId && previousPluginId !== nextPluginId);
			var templateChanged = !!(nextRegistryTemplateName && nextRegistryTemplateName !== this.registryTemplateName);

			if (this.gCinter.IsHostedBrowser?.() && (publisherChanged || pluginChanged || templateChanged)) this._browserScanEpoch = (this._browserScanEpoch || 0) + 1;
			if (publisherChanged || pluginChanged || templateChanged || options.selectDefault === true) {
				this.ClearIdentifireModeSelectionState && this.ClearIdentifireModeSelectionState(publisherChanged ? 'publisher-switch' : (pluginChanged ? 'plugin-switch' : (templateChanged ? 'template-switch' : 'select-default')));
			}
			if (templateChanged || pluginChanged) this.ResetRegistryViewerForTemplate && this.ResetRegistryViewerForTemplate(nextRegistryTemplateName);
			this.registryTemplateName = nextRegistryTemplateName || this.registryTemplateName || '';
			this.UpdateIdentifireModeUI && this.UpdateIdentifireModeUI();
			if (this._lastLoggedIdentifirePluginId !== nextPluginId) {
				this._lastLoggedIdentifirePluginId = nextPluginId;
				console.log('[Identifire] mode', nextPluginId, this.currentIdentifirePlugin.display_name || this.currentIdentifirePlugin.card_game_name || '');
			}
			if (options.loadRegistry !== false) {
				var self = this;
				var pluginAtSwitch = Object.assign({}, this.currentIdentifirePlugin);
				var switchToken = (this._identifireModeSwitchToken || 0) + 1;
				this._identifireModeSwitchToken = switchToken;
				this.WaitForIdentifireRegistryReady && this.WaitForIdentifireRegistryReady(pluginAtSwitch.publisher_code, {
					force: options.forceRegistry === true,
					load_recognition: true,
					unload_others: true,
					reason: 'Identifire mode selected'
				}).then(function () {
					if (switchToken !== self._identifireModeSwitchToken) {
						try { console.log('[Identifire] ignored stale mode load', { requested: pluginAtSwitch.plugin_id, active: self.currentIdentifirePlugin && self.currentIdentifirePlugin.plugin_id }); } catch (_) { }
						return;
					}
					var activePluginId = self.currentIdentifirePlugin && self.currentIdentifirePlugin.plugin_id ? String(self.currentIdentifirePlugin.plugin_id) : '';
					if (pluginAtSwitch.plugin_id && activePluginId && pluginAtSwitch.plugin_id !== activePluginId) return;
					var pub = pluginAtSwitch.publisher_code ? String(pluginAtSwitch.publisher_code).toUpperCase() : '';
					try { self.WarmDesktopRecognitionQuickIndex && self.WarmDesktopRecognitionQuickIndex(pub, pluginAtSwitch); } catch (e) { console.warn('[Identifire] quick-index warm failed', e); }
					var currentPub = '';
					try { currentPub = self.currentRecognitionResult && self.currentRecognitionResult.uci ? String(new UCI(self.currentRecognitionResult.uci).publisher).toUpperCase() : ''; } catch (_) { currentPub = ''; }
					if (options.selectDefault === true || !currentPub || currentPub !== pub) {
						var first = self.FirstRegistryUCIForPublisher ? self.FirstRegistryUCIForPublisher(pub) : '';
						if (first) {
							// A publisher switch replaces the Babylon viewer.  Initialize the new
							// viewer and hydrate its template before issuing the first card render;
							// otherwise that first render can land on the disposed previous engine.
							var templateName = String(pluginAtSwitch.template_name || pluginAtSwitch.template || pluginAtSwitch.plugin_id || '').trim();
							Promise.resolve(self.LoadTemplateCardBundle ? self.LoadTemplateCardBundle(templateName) : true)
								.then(function () { return self.EnsureViewersReady ? self.EnsureViewersReady() : true; })
								.then(function () {
									if (switchToken !== self._identifireModeSwitchToken || (self.gCinter.IsHostedBrowser?.() && self.lastImageData)) return;
									self.SelectRegistryUCIForIdentifire(first, { render: true, updatePanel: true });
								});
						} else self.RenderTemplatePropertiesPanel && self.RenderTemplatePropertiesPanel(self.currentRecognitionResult || {});
					}
				});
			} else {
				this.RenderTemplatePropertiesPanel && this.RenderTemplatePropertiesPanel(this.currentRecognitionResult || {});
			}
		}
		return this.currentIdentifirePlugin;
	},
	SanitizeIdentifireRegistryPlugin: function (plugin) {
		if (!plugin || typeof plugin !== 'object') return plugin || null;
		var out = Object.assign({}, plugin);

		/*
		Windows desktop registry loading must not be driven from template/web asset
		paths such as Assets/Registry/WIZCST.zip.  Those paths are only meaningful
		inside embedded template-card bundles.  Runtime registry loading should be
		derived from publisher_code + registry_archive by the Cinter registry loader
		so it lands in the platform registry cache, not under the app Assets folder.
		*/
		var assetPath = String(out.registry_asset_path || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
		if (/^Assets\/Registry\//i.test(assetPath)) {
			out.embedded_registry_asset_path = out.registry_asset_path;
			delete out.registry_asset_path;
		}

		var publisher = String(out.publisher_code || '').trim().toUpperCase();
		if (!out.registry_archive && publisher) out.registry_archive = publisher + '.zip';
		return out;
	},

	GetCurrentIdentifirePlugin: function () {
		if (this.gCinter && typeof this.gCinter.GetCurrentIdentifirePlugin === "function") {
			this.currentIdentifirePlugin = this.gCinter.GetCurrentIdentifirePlugin();
		}
		if (this.currentIdentifirePlugin && this.SanitizeIdentifireRegistryPlugin) {
			this.currentIdentifirePlugin = this.SanitizeIdentifireRegistryPlugin(this.currentIdentifirePlugin);
		}
		return this.currentIdentifirePlugin || null;
	},
	HandleSourceFileImported: function (file_info, file, text, words, lines, paragraphs) {
		if (!file_info || !file) return false;
		var classification = this.gCinter && this.gCinter.ClassifySourceAsset ? this.gCinter.ClassifySourceAsset(file_info, file) : null;
		if (!classification || classification.family !== "image") return false;
		// Do not reset to the default Magic plugin on import.  The user may have
		// selected Pokémon or Yu-Gi-Oh immediately before choosing/scanning the file.
		// Recognition must stay locked to the active Identifire mode.
		var activePlugin = this.GetCurrentIdentifirePlugin ? this.GetCurrentIdentifirePlugin() : null;
		if (!this.gCinter.IsHostedBrowser?.()) this.SetIdentifireMode(activePlugin && activePlugin.plugin_id ? activePlugin.plugin_id : null, { loadRegistry: true });

		var imageData = {
			file_info: file_info,
			file: file,
			originalFile: file,
			originalDataUrl: file_info.original_source_image_uri || file_info.originalDataUrl || file_info.source_image_uri || '',
			ocrImageDataUrl: file_info.ocr_image_uri || file_info.ocrDataUrl || '',
			text: text || file_info.ocr_text || "",
			words: words || file_info.ocr_words || [],
			lines: lines || file_info.ocr_lines || [],
			paragraphs: paragraphs || file_info.ocr_paragraphs || []
		};
		var self = this;
		imageData.is_card_back = this.IsLikelyCardBackImageData ? this.IsLikelyCardBackImageData(imageData) : false;
		this.lastImageData = imageData;

		// Scanner beds are not reliable single-color backgrounds, and card borders
		// differ by publisher/product.  Do a small OCR-guided crop prep first: use
		// low/medium-res OCR only to choose coarse orientation and seed the crop box,
		// then run the real recognition OCR later on the final crop.  Do not let this
		// light OCR become recognition text.
		// The SOURCE card is the source artifact.  Save/preserve the original image
		// first, then run Stage 1 from the SOURCE card's in-memory original-source
		// asset blob.  Do not re-read from disk and do not use a pre-cropped image
		// as the SOURCE artwork.
		if (!self.gCinter.IsHostedBrowser?.()) self.RenderSourcePreview && self.RenderSourcePreview(imageData);

		function sourceBlobFromSourceCardResult(result) {
			if (result) {
				if (result.original_source_blob instanceof Blob && result.original_source_blob.size) return result.original_source_blob;
				if (result.source_payload_blob instanceof Blob && result.source_payload_blob.size) return result.source_payload_blob;
				if (result.source_asset_blob instanceof Blob && result.source_asset_blob.size) return result.source_asset_blob;
				if (result.source_artwork_blob instanceof Blob && result.source_artwork_blob.size) return result.source_artwork_blob;
			}
			// This is only a same-turn in-memory fallback. It is still the original
			// selected source bytes, not a path/drive re-read and not a crop.
			return imageData.originalFile instanceof Blob ? imageData.originalFile : file;
		}


		var key = String(file_info.path || file_info.filePath || file_info.absolutePath || file_info.webkitRelativePath || file_info.name || "") + ":" + String(file && file.size || "");
		if (this._activeSourceImportKey === key) {
			return true;
		}
		this._activeSourceImportKey = key;

		var originalSourceBlob = imageData.originalFile instanceof Blob ? imageData.originalFile : file;
		if (this.gCinter.IsHostedBrowser?.()) {
			// SOURCE Card persistence requires a Collection. Keep original bytes in memory,
			// but run the SAME cleanup/OCR/recognition entry point and template viewers.
			this.gCinter.importedImages[file_info.name] = imageData;
			this.RunBrowserScan(imageData);
			this._activeSourceImportKey = "";
			return true;
		}

		self.gCinter.CreateOrReuseSourceCardFromFile(file_info, originalSourceBlob, {
			workspace: "Identifire",
			identifirePlugin: self.GetCurrentIdentifirePlugin(),
			// Stage 1 OCR is locator-only. Do not save it as recognition text.
			textBoxes: [],
			words: [],
			lines: [],
			paragraphs: [],
			ocrText: '',
			// SOURCE cards show and preserve the original scan as the artwork/payload.
			preserveOriginalArtwork: true,
			fillStyle: self.GetIdentifirePublisherBorderFillStyle ? self.GetIdentifirePublisherBorderFillStyle() : '#050505',
			outerBorderPixels: 20
		}).then(function (result) {
			if (!result || result.ok === false) {
				console.warn("[Identifire] SRCI source import failed", result);
				return null;
			}
			self.lastSourceImportResult = result;
			self.ApplySourceImportResultToImageData && self.ApplySourceImportResultToImageData(imageData, result);
			self.RenderSourcePreview && self.RenderSourcePreview(imageData);
			self.UpdateIdentifireModeUI && self.UpdateIdentifireModeUI();
			try { document.dispatchEvent(new CustomEvent("identifire:source-card-ready", { detail: result })); } catch (_) { }
			var sourceAssetBlob = sourceBlobFromSourceCardResult(result);
			if (typeof self.RunIdentifireNativePipeline !== "function") throw new Error("Identifire native pipeline is unavailable.");
			return self.RunIdentifireNativePipeline(sourceAssetBlob, imageData, {
				sourceResult: result,
				render: true,
				showWorkspace: false,
				onStage: function (stage) {
					if (self.gCinter && self.gCinter.UpdateStatusBar) {
						self.gCinter.UpdateStatusBar("Identifire — " + stage, { origin: "Identifire.Pipeline", state: "loading" });
					}
				}
			}).then(function (pipelineResult) {
				return pipelineResult && pipelineResult.recognition ? pipelineResult.recognition : result;
			}).catch(function (e) {
				imageData.stage1_error = String(e && e.message || e || "Identifire pipeline failed");
				imageData._needsCanonicalOcr = false;
				console.warn("[Identifire.Pipeline] source import pipeline failed; keeping original SOURCE scan", e);
				self.RenderSourcePreview && self.RenderSourcePreview(imageData);
				return result;
			});
		}).catch(function (e) {
			console.warn("[Identifire] SRCI source import failed", e);
		}).finally(function () {
			if (self._activeSourceImportKey === key) self._activeSourceImportKey = "";
		});
		return true;
	},
	RunBrowserScan: function (imageData) {
		var self = this;
		var enterToken = this._workspaceEnterToken;
		var selection = this._browserScanEpoch = (this._browserScanEpoch || 0) + 1;
		var current = () => enterToken === self._workspaceEnterToken && selection === self._browserScanEpoch;
		this.lastImageData = imageData;
		this.ClearIdentifireModeSelectionState('browser scan');
		this._panelRenderRequestId++;
		this.UpdateIdentifireModeUI();
		this.SetTemplatePropertiesEmpty('Preparing scan…');
		var run = async function () {
			if (!current()) return;
			var plugin = self.GetCurrentIdentifirePlugin();
			if (!plugin) throw new Error('Choose a supported Card Type');
			var ready = await self.WaitForIdentifireRegistryReady(plugin.publisher_code, {reason:'Identifire scan'});
			if (!current()) return;
			if (!ready || !ready.ok) throw new Error(ready?.error || 'Registry unavailable');
			await self.RunIdentifireNativePipeline(imageData.originalFile || imageData.file, imageData, {
				render:true, showWorkspace:false, isCurrent:current,
				onStage:stage=>{if(current()) self.gCinter.UpdateStatusBar('Identifire — '+stage,{origin:'Identifire.Pipeline',state:'loading'});}
			});
		};
		// Serialize scans and selection changes; stale scans must not replace the active Card.
		this._browserScanQueue = Promise.resolve(this._browserScanQueue).catch(()=>{}).then(run).catch(error=>{
			if (!current()) return;
			self.currentRecognitionResult = null;
			self.currentRecognitionCandidates = [];
			self._identifireOCRCandidateUCIs = [];
			self.SetTemplatePropertiesEmpty('Identifire: '+error.message);
			self.gCinter.UpdateStatusBar('Identifire: '+error.message,{origin:'Identifire.Pipeline',state:'error'});
			console.error('[Identifire.Pipeline]',error);
		});
		return this._browserScanQueue;
	},

	ScheduleIdentifireRegistryRefresh: function (reason) {
		if (this._identifireRegistryRefreshTimer) clearTimeout(this._identifireRegistryRefreshTimer);
		if (this.gCinter.IsHostedBrowser?.() && this.lastImageData) return;
		this._identifireRegistryRefreshTimer = setTimeout(() => {
			this._identifireRegistryRefreshTimer = null;
			if (this.gCinter.IsHostedBrowser?.() && this.lastImageData) return;
			var plugin = this.GetCurrentIdentifirePlugin ? (this.GetCurrentIdentifirePlugin() || {}) : {};
			var publisher = String(plugin.publisher_code || '').toUpperCase();
			var first = publisher && this.FirstRegistryUCIForPublisher ? this.FirstRegistryUCIForPublisher(publisher) : '';
			if (!first) {
				this.WaitForIdentifireRegistryReady && this.WaitForIdentifireRegistryReady(publisher, { reason: reason || 'scheduled refresh' });
				return;
			}
			this.BuildIdentifireUniverseSources && this.BuildIdentifireUniverseSources(this.currentRecognitionResult || {});
			if (!this.currentRecognitionResult || !this.currentRecognitionResult.uci) {
				this.SelectRegistryUCIForIdentifire(first, { render: true, updatePanel: false });
			}
			this.RenderTemplatePropertiesPanel && this.RenderTemplatePropertiesPanel(this.currentRecognitionResult || {});
		}, 100);
	},

	WaitForIdentifireRegistryReady: function (publisherCode, options) {
		options = options || {};
		publisherCode = String(publisherCode || (this.GetCurrentIdentifirePlugin() || {}).publisher_code || '').toUpperCase();
		if (!publisherCode) return Promise.resolve({ ok: false, error: 'missing publisher' });
		if (this.FirstRegistryUCIForPublisher && this.FirstRegistryUCIForPublisher(publisherCode)) {
			return Promise.resolve({ ok: true, publisher_code: publisherCode });
		}
		if (this._identifireRegistryReadyPromise && this._identifireRegistryReadyPublisher === publisherCode) return this._identifireRegistryReadyPromise;
		var self = this;
		if (this.SetTemplatePropertiesEmpty) this.SetTemplatePropertiesEmpty('Loading registry data…');
		var loader = this.gCinter && (this.gCinter.LoadIdentifirePluginRegistry || this.gCinter.EnsureRegistryReadyForPublisher || this.gCinter.EnsurePluginRegistryDataLoaded);
		if (!loader) return Promise.resolve({ ok: false, error: 'registry loader unavailable' });
		this._identifireRegistryReadyPublisher = publisherCode;
		var promise;
		var registryOptions = { retry: false, force: options.force === true, load_recognition: true, unload_others: true, reason: options.reason || 'Identifire waiting for registry' };
		var plugin = (this.GetPluginForPublisher && this.GetPluginForPublisher(publisherCode)) || (this.GetCurrentIdentifirePlugin && this.GetCurrentIdentifirePlugin()) || null;
		plugin = this.SanitizeIdentifireRegistryPlugin ? this.SanitizeIdentifireRegistryPlugin(plugin) : plugin;

		// Prefer the plugin-aware loader so Windows does not resolve stale
		// registry_asset_path values like Assets/Registry/*.zip as local files.
		if (this.gCinter.LoadIdentifirePluginRegistry && plugin && plugin.publisher_code) {
			promise = this.gCinter.LoadIdentifirePluginRegistry(plugin, null, registryOptions);
		} else if (this.gCinter.EnsureRegistryReadyForPublisher) {
			promise = this.gCinter.EnsureRegistryReadyForPublisher(publisherCode, registryOptions);
		} else {
			promise = this.gCinter.EnsurePluginRegistryDataLoaded(null, Object.assign({ publisher_code: publisherCode }, registryOptions));
		}
		this._identifireRegistryReadyPromise = Promise.resolve(promise).then(function (result) {
			self._identifireRegistryReadyPromise = null;
			var first = self.FirstRegistryUCIForPublisher ? self.FirstRegistryUCIForPublisher(publisherCode) : '';
			if (first) {
				self.ScheduleIdentifireRegistryRefresh && self.ScheduleIdentifireRegistryRefresh('registry ready');
				return { ok: true, publisher_code: publisherCode, first_uci: first, result: result };
			}
			var message = result && result.error ? String(result.error) : 'Registry data could not be loaded.';
			self.SetTemplatePropertiesEmpty && self.SetTemplatePropertiesEmpty(message);
			console.warn('[Identifire] registry unavailable', { publisher_code: publisherCode, result: result });
			return { ok: false, retryable: !!(result && result.retryable), publisher_code: publisherCode, result: result, error: message };
		}).catch(function (e) {
			self._identifireRegistryReadyPromise = null;
			console.warn('[Identifire] registry ready wait failed', publisherCode, e);
			return { ok: false, error: String(e), publisher_code: publisherCode };
		});
		return this._identifireRegistryReadyPromise;
	},

	GetInstalledIdentifirePlugins: function () {
		if (this.gCinter.IsHostedBrowser?.()) return this.gCinter.GetAvailableIdentifireRecognizers();
		return this.gCinter && typeof this.gCinter.GetInstalledIdentifirePlugins === 'function'
			? this.gCinter.GetInstalledIdentifirePlugins() : [];
	},

	// Terminal's authenticated HTTP runtime replaces the retired native Steam
	// message host. Keep the existing Steam adapter for optional Steam builds.
	RequestNativeIdentifire: function (operation, payload) {
		if (window.CINTERFORGE_HOST_MODE === 'Terminal') {
			return fetch('/card-service/identifire/native-operation', {
				method: 'POST', cache: 'no-store', headers: {'Content-Type': 'application/json'},
				body: JSON.stringify(Object.assign({}, payload, {operation: operation}))
			}).then(async function (response) {
				var result = await response.json();
				if (!response.ok || !result || result.ok !== true) throw new Error((result && result.error) || ('Identifire HTTP ' + response.status));
				return result;
			});
		}
		if (!(window.CinterBridge && CinterBridge.enabled && typeof CinterBridge.request === 'function')) {
			return Promise.reject(new Error('Native C++ Identifire bridge is unavailable'));
		}
		return CinterBridge.request('craftmaster.card.' + operation, payload, {timeoutMs: 30000, acceptedTimeoutMs: 30000});
	},

	FillOptions: function () {
		this.gCinter.ShowHTML();
		this.BindIdentifireControls();
		this.MountTemplatePropertiesPanel();
		var self = this;
		var installedService = window.CinterForgeSteam && window.CinterForgeSteam.installedContent;
		var manifestReady = this.gCinter.IsHostedBrowser?.() ? Promise.resolve({ok:true}) : (installedService && typeof installedService.loadManifest === 'function')
			? installedService.loadManifest(false)
			: Promise.reject(new Error('Installed-content service is unavailable'));
		var enterToken = this._workspaceEnterToken;
		return Promise.resolve(manifestReady).then(function (inventory) {
			if (enterToken !== self._workspaceEnterToken) return false;
			if (!inventory || inventory.ok === false) throw new Error((inventory && inventory.error) || 'Installed Pack inventory unavailable');
			self.PopulateIdentifirePluginPicker();
			var installed = self.GetInstalledIdentifirePlugins ? self.GetInstalledIdentifirePlugins() : [];
			var current = self.GetCurrentIdentifirePlugin ? self.GetCurrentIdentifirePlugin() : null;
			var currentId = current && current.plugin_id ? String(current.plugin_id) : '';
			var selected = installed.find(function (candidate) { return String((candidate || {}).plugin_id || '') === currentId; }) || installed[0] || null;
			var plugin = selected ? self.SetIdentifireMode(selected.plugin_id, { loadRegistry: false, selectDefault: true }) : null;
			if (!plugin) self.currentIdentifirePlugin = null;
			self.UpdateIdentifireModeUI();
			if (plugin) return self.SelectAndLoadDefaultIdentifireCard(plugin, { reason: 'Identifire entered', forceRegistry: false });
			self.SetTemplatePropertiesEmpty && self.SetTemplatePropertiesEmpty('No Identifire recognizer is installed. Install an Identifire Pack in Collection.');
			return false;
		}).catch(function (error) {
			if (enterToken !== self._workspaceEnterToken) return false;
			console.error('[Identifire] workspace initialization failed', error);
			self.SetTemplatePropertiesEmpty && self.SetTemplatePropertiesEmpty(String(error.message || error));
			self.gCinter.UpdateStatusBar && self.gCinter.UpdateStatusBar(String(error.message || error), {origin: 'Identifire', state: 'error'});
			return false;
		});
	},

	SelectAndLoadDefaultIdentifireCard: function (plugin, options) {
		options = options || {};
		var self = this;
		plugin = plugin || this.GetCurrentIdentifirePlugin() || {};
		var publisher = String(plugin.publisher_code || '').toUpperCase();
		if (!publisher) return Promise.resolve(false);
		var enterToken = this._workspaceEnterToken;
		return this.WaitForIdentifireRegistryReady(publisher, { reason: options.reason || 'Identifire default load', force: options.forceRegistry === true }).then(function (result) {
			if (enterToken !== self._workspaceEnterToken || !result || !result.ok || (self.GetCurrentIdentifirePlugin() || {}).publisher_code !== publisher || (self.gCinter.IsHostedBrowser?.() && self.lastImageData)) return false;
			var currentPub = '';
			try { currentPub = self.currentRecognitionResult && self.currentRecognitionResult.uci ? String(new UCI(self.currentRecognitionResult.uci).publisher).toUpperCase() : ''; } catch (_) { currentPub = ''; }
			var selected = (currentPub === publisher && self.currentRecognitionResult && self.currentRecognitionResult.uci) ? self.currentRecognitionResult.uci : (self.FirstRegistryUCIForPublisher ? self.FirstRegistryUCIForPublisher(publisher) : '');
			self.BuildIdentifireUniverseSources && self.BuildIdentifireUniverseSources(selected ? { uci: selected } : {});
			if (selected) {
				self.SelectRegistryUCIForIdentifire(selected, { render: true, updatePanel: true });
				return true;
			}
			self.RenderTemplatePropertiesPanel && self.RenderTemplatePropertiesPanel(self.currentRecognitionResult || {});
			return false;
		});
	},
	MountTemplatePropertiesPanel: function () {
		this._controlsHost = document.querySelector('[data-identifire-template-properties]') || document.getElementById('identifire-template-properties');
		if (this._controlsHost && this.panelRenderer && typeof this.panelRenderer.setHost === 'function') {
			this.panelRenderer.setHost(this._controlsHost);
		}
		return this._controlsHost;
	},


	GetIdentifireSelectorMode: function () {
		// Identifire correction UI is always name-primary.
		// Universe keeps its own original Year -> Set -> Name behavior in Universe.js.
		return 'name-primary';
	},
	NormalizeIdentifireSelectorSource: function (source) {
		var s = String(source || '').trim().toLowerCase();
		s = s.replace(/^(select|popup|popups|search)\s*[:.]\s*/i, '');
		s = s.replace(/[\s\-]+/g, '_');
		if (s === 'publisher' || s === 'publishers' || s === 'type' || s === 'types' || s === 'type_names' || s === 'registry_types') return 'publishers';
		if (s === 'year' || s === 'years' || s === 'year_names') return 'year';
		if (s === 'set' || s === 'sets' || s === 'set_name' || s === 'set_names' || s === 'setnames') return 'set_names';
		if (s === 'card' || s === 'cards' || s === 'card_name' || s === 'card_names' || s === 'cardnames' || s === 'name' || s === 'names') return 'card_names';
		return s;
	},

	ResolveIdentifireSelectOptions: function (source, ctrl, values, schema) {
		var rawSourceId = String(source || '').trim();
		var sourceId = this.NormalizeIdentifireSelectorSource ? this.NormalizeIdentifireSelectorSource(rawSourceId) : rawSourceId;
		if (!sourceId) return [];

		// PanelRenderer asks once per control during a render.  The Identifire panel
		// render path already builds the selector sources before calling render(),
		// so avoid rebuilding/searching for every popup.  Only build on demand when
		// the cache is missing.
		if (!(this._identifireSelectorLabels && Array.isArray(this._identifireSelectorLabels[sourceId])) && this.BuildIdentifireUniverseSources) {
			this.BuildIdentifireUniverseSources(this.currentRecognitionResult || {});
		}
		var plugin = this.GetCurrentIdentifirePlugin ? (this.GetCurrentIdentifirePlugin() || {}) : {};
		var templateName = String((schema && (schema.template_name || schema.templateName || schema.name || schema.id)) || plugin.template_name || plugin.plugin_id || '').trim();
		var scopedSourceId = templateName ? (templateName + '::' + sourceId) : '';
		if (scopedSourceId && this.gCinter && this.gCinter.cinteruiSources && Array.isArray(this.gCinter.cinteruiSources[scopedSourceId])) return this.gCinter.cinteruiSources[scopedSourceId];
		if (schema && schema.cinterui && schema.cinterui.sources && Array.isArray(schema.cinterui.sources[sourceId])) return schema.cinterui.sources[sourceId];
		if (this.gCinter && this.gCinter.cinteruiSources && Array.isArray(this.gCinter.cinteruiSources[sourceId])) return this.gCinter.cinteruiSources[sourceId];
		// Last-chance: the Photoshop layer/source may use Universe names directly.
		if (rawSourceId !== sourceId && this.gCinter && this.gCinter.cinteruiSources && Array.isArray(this.gCinter.cinteruiSources[rawSourceId])) return this.gCinter.cinteruiSources[rawSourceId];
		return [];
	},

	GetPluginForPublisher: function (publisherCode) {
		var publisher = String(publisherCode || '').trim().toUpperCase();
		var plugins = this.GetInstalledIdentifirePlugins ? this.GetInstalledIdentifirePlugins() : [];
		for (var i = 0; i < plugins.length; i++) {
			var plugin = plugins[i] || {};
			if (String(plugin.publisher_code || '').trim().toUpperCase() === publisher) return this.SanitizeIdentifireRegistryPlugin ? this.SanitizeIdentifireRegistryPlugin(plugin) : plugin;
		}
		return null;
	},

	GetRegistryRecordForUCIString: function (uciString) {
		if (!uciString || !this.gCinter || !this.gCinter.gUCRegData) return null;
		try {
			var u = new UCI(String(uciString));
			var pub = this.gCinter.gUCRegData[u.publisher];
			return pub && pub.Cards ? (pub.Cards[u.getCardUCIString()] || null) : null;
		} catch (_) { return null; }
	},

	FirstRegistryUCIForPublisher: function (publisherCode) {
		var publisher = String(publisherCode || '').trim().toUpperCase();
		var pub = this.gCinter && this.gCinter.gUCRegData ? this.gCinter.gUCRegData[publisher] : null;
		var index = pub && pub.Cards && Array.isArray(pub.Cards.index) ? pub.Cards.index : [];
		return index.length ? index[0] : '';
	},

	CardDisplayNameForRecord: function (uciString, record) {
		record = record || this.GetRegistryRecordForUCIString(uciString) || {};
		var raw = record.raw || {};
		var parsed = null;
		try { parsed = new UCI(String(uciString)); } catch (_) { parsed = null; }
		var number = this.FirstNonEmpty(record.number, record.card_number, record.set_number, record.collector_number, raw.number, raw.collector_number, parsed && parsed.number);
		var name = this.FirstNonEmpty(record.name, record.card_name, record.title, raw.cardname, raw.name, String(uciString || ''));
		var lang = this.FirstNonEmpty(raw.lang, raw.language, parsed && parsed.language);
		var label = (number ? (number + ' ') : '') + name;
		if (lang) label += ' (' + lang + ')';
		return label;
	},

	SetDisplayNameForRecord: function (uciString, record) {
		record = record || this.GetRegistryRecordForUCIString(uciString) || {};
		var raw = record.raw || {};
		var parsed = null;
		try { parsed = new UCI(String(uciString)); } catch (_) { parsed = null; }
		var setCode = this.FirstNonEmpty(record.set_code, raw.set_code, parsed && parsed.set_code, parsed && parsed.identifier);
		var setName = this.FirstNonEmpty(record.set_name, raw.setname, raw.set_name, raw.set, setCode);
		return setCode ? (setName + ' (' + setCode + ')') : setName;
	},

	GetRegistryArtworkURLForUCIString: function (uciString, record) {
		record = record || this.GetRegistryRecordForUCIString(uciString) || {};
		var raw = record.raw || {};
		var candidates = [
			record.image_url, record.card_uri, record.imageUrl, record.image_uri,
			record.image_large, record.image_normal, record.ImageURL, record.ImageURI,
			raw.imageurl, raw.image_url, raw.imageuri, raw.image_uri, raw.largeimage, raw.large,
			record.image_url_cropped, record.image_uri_cropped, record.image_art_crop, record.CroppedImageURL,
			raw.croppedimageurl, raw.imageartcrop, raw.smallimage, raw.small
		];
		for (var i = 0; i < candidates.length; i++) {
			var url = String(candidates[i] || '').trim();
			if (/^https?:\/\//i.test(url) || /^data:image\//i.test(url) || /^blob:/i.test(url)) return url;
		}
		return '';
	},

	BuildRecognitionResultForRegistryUCI: function (uciString) {
		if (!uciString) return null;
		var parsed = null;
		try { parsed = new UCI(String(uciString)); } catch (_) { return null; }
		var record = this.GetRegistryRecordForUCIString(parsed.getCardUCIString());
		if (!record) return null;
		var raw = record.raw || {};
		var plugin = this.GetPluginForPublisher(parsed.publisher) || this.GetCurrentIdentifirePlugin();
		return {
			ok: true,
			uci: parsed.getCardUCIString(),
			score: 0,
			manual: true,
			plugin: plugin,
			data: record,
			name: String(this.FirstNonEmpty(record.name, record.card_name, record.title, raw.cardname, raw.name, parsed.getCardUCIString())),
			card_type: String(this.FirstNonEmpty(record.card_type, record.type, raw.cardtype, raw.type)),
			set_name: String(this.FirstNonEmpty(record.set_name, raw.setname, raw.set_name, raw.set)),
			image_url: String(this.GetRegistryArtworkURLForUCIString(parsed.getCardUCIString(), record) || ''),
			cropped_image_url: String(this.FirstNonEmpty(record.image_url_cropped, record.image_uri_cropped, record.image_art_crop, raw.croppedimageurl, raw.imageartcrop))
		};
	},

	BuildIdentifireUniverseSources: function (recognition) {
		recognition = recognition || this.currentRecognitionResult || {};
		var plugin = this.GetCurrentIdentifirePlugin ? (this.GetCurrentIdentifirePlugin() || {}) : {};
		var publisher = String(plugin.publisher_code || '').trim().toUpperCase();
		var selectedUci = String((recognition && recognition.uci) || (this.currentRecognitionResult && this.currentRecognitionResult.uci) || '').trim();
		if (!selectedUci && this.gCinter && this.gCinter.gCurrentRegistryUCI && this.gCinter.gCurrentRegistryUCI.getCardUCIString) selectedUci = this.gCinter.gCurrentRegistryUCI.getCardUCIString();
		if (!selectedUci) selectedUci = this.FirstRegistryUCIForPublisher(publisher);

		var selectedParsed = null;
		try { selectedParsed = selectedUci ? new UCI(selectedUci) : null; } catch (_) { selectedParsed = null; }
		if (selectedParsed && selectedParsed.publisher && String(selectedParsed.publisher).toUpperCase() !== publisher) {
			selectedUci = this.FirstRegistryUCIForPublisher(publisher) || '';
			try { selectedParsed = selectedUci ? new UCI(selectedUci) : null; } catch (_) { selectedParsed = null; }
		}

		var pub = this.gCinter && this.gCinter.gUCRegData ? this.gCinter.gUCRegData[publisher] : null;
		var index = pub && pub.Cards && Array.isArray(pub.Cards.index) ? pub.Cards.index : [];
		var maps = { publishers: {}, year: {}, set_names: {}, card_names: {} };
		var labels = { publishers: [], year: [], set_names: [], card_names: [] };
		var currentLabels = { publishers: '', year: '', set_names: '', card_names: '' };
		var nameMap = {}, allSetMap = {}, uciMeta = {}, yearMap = {};
		var self = this;

		function publishSources() {
			var aliasGroups = {
				publishers: ['publishers', 'publisher', 'types', 'type', 'type_names', 'registry_types'],
				year: ['year', 'years', 'year_names'],
				set_names: ['set_names', 'set_name', 'sets', 'set'],
				card_names: ['card_names', 'card_name', 'cards', 'card', 'names', 'name']
			};
			Object.keys(aliasGroups).forEach(function (canonical) {
				for (var ai = 0; ai < aliasGroups[canonical].length; ai++) {
					var alias = aliasGroups[canonical][ai];
					if (alias !== canonical) {
						labels[alias] = labels[canonical];
						maps[alias] = maps[canonical];
					}
				}
			});
			self._identifireSelectorMaps = maps;
			self._identifireSelectorLabels = labels;
			self._identifireSelectorCurrentLabels = currentLabels;
			self._identifireSelectorSelectedUci = selectedUci;
			self._identifireSelectorRegistry = {
				publisher: publisher,
				mode: self.GetIdentifireSelectorMode ? self.GetIdentifireSelectorMode() : 'universe',
				nameMap: nameMap,
				allSetMap: allSetMap,
				uciMeta: uciMeta,
				selectedUci: selectedUci,
				selectedNameKey: selectedNameKey,
				selectedSetCode: selectedSetCode,
				selectedYear: selectedYear
			};
			self.gCinter.cinteruiSources = self.gCinter.cinteruiSources || {};
			var templateName = self.GetIdentifireTemplateName ? self.GetIdentifireTemplateName() : '';
			Object.keys(aliasGroups).forEach(function (canonical) {
				for (var ai = 0; ai < aliasGroups[canonical].length; ai++) {
					var sourceId = aliasGroups[canonical][ai];
					self.gCinter.cinteruiSources[sourceId] = labels[canonical].slice();
					if (templateName) self.gCinter.cinteruiSources[templateName + '::' + sourceId] = labels[canonical].slice();
				}
			});
		}

		var plugins = this.gCinter && typeof this.gCinter.GetIdentifirePlugins === 'function' ? this.gCinter.GetIdentifirePlugins() : [plugin];
		for (var pi = 0; pi < plugins.length; pi++) {
			var p = plugins[pi] || {};
			var pubCode = String(p.publisher_code || '').trim().toUpperCase();
			if (!pubCode) continue;
			var label = String(p.card_game_name || p.display_name || pubCode);
			if (labels.publishers.indexOf(label) < 0) labels.publishers.push(label);
			maps.publishers[label] = 'plugin:' + String(p.plugin_id || pubCode);
			if (pubCode === publisher) currentLabels.publishers = label;
		}
		if (!currentLabels.publishers) currentLabels.publishers = plugin.card_game_name || plugin.display_name || publisher;

		var selectedNameKey = '', selectedSetCode = '', selectedYear = '';
		if (!index.length) {
			labels.year = ['Loading…'];
			labels.set_names = ['Loading…'];
			labels.card_names = ['Loading…'];
			currentLabels.year = labels.year[0];
			currentLabels.set_names = labels.set_names[0];
			currentLabels.card_names = labels.card_names[0];
			publishSources();
			return { selectedUci: '', labels: labels, maps: maps, currentLabels: currentLabels, loading: true, mode: 'loading' };
		}

		function recordYear(uciObj, rec) { return String((uciObj && uciObj.year) || (rec && rec.year) || '').trim(); }
		function recordSetCode(uciObj, rec) { return String((uciObj && (uciObj.set_code || uciObj.identifier)) || (rec && rec.set_code) || '').trim(); }
		function recordRawName(rec, uciString) {
			rec = rec || {};
			var raw = rec.raw || {};
			return String(self.FirstNonEmpty(rec.name, rec.card_name, rec.title, raw.cardname, raw.name, uciString) || '').trim();
		}
		function normalizeNameKey(name) { return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' '); }
		function sortLabels(a, b) { return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' }); }
		function sortYearsDesc(a, b) { return String(b || '').localeCompare(String(a || ''), undefined, { numeric: true, sensitivity: 'base' }); }
		function sortSetEntriesByLabel(a, b) { return sortLabels((a && a.label) || '', (b && b.label) || ''); }
		function addUnique(list, value) { value = String(value || ''); if (value && list.indexOf(value) < 0) list.push(value); }
		function addUniqueOptionLabel(list, mapsObj, preferredLabel, uci) {
			preferredLabel = String(preferredLabel || '').trim();
			uci = String(uci || '').trim();
			if (!preferredLabel || !uci) return '';
			var label = preferredLabel;
			var n = 2;
			while (mapsObj && mapsObj[label] && mapsObj[label] !== uci) {
				label = preferredLabel + ' (' + n + ')';
				n++;
			}
			if (list.indexOf(label) < 0) list.push(label);
			if (mapsObj) mapsObj[label] = uci;
			return label;
		}
		function optionLabelForUCI(uci) {
			var m = uciMeta[uci] || {};
			var u = m.u || null;
			var number = String((u && u.number) || (m.rec && (m.rec.collector_number || m.rec.card_number || m.rec.number)) || '').trim();
			var lang = String((u && u.language) || (m.rec && (m.rec.language || m.rec.lang)) || '').trim();
			var name = String(m.name || uci || '').trim();
			var label = name || uci;
			if (number) label += ' #' + number;
			if (lang) label += ' (' + lang + ')';
			return label;
		}


		this._identifireSelectorRegistryCache = this._identifireSelectorRegistryCache || {};
		var registryCacheKey = publisher + '|' + String(index.length || 0);
		var registryCache = this._identifireSelectorRegistryCache[registryCacheKey] || null;
		if (registryCache && registryCache.indexRef !== index) registryCache = null;
		if (registryCache) {
			nameMap = registryCache.nameMap || {};
			allSetMap = registryCache.allSetMap || {};
			uciMeta = registryCache.uciMeta || {};
			yearMap = registryCache.yearMap || {};
		} else {

			for (var i = 0; i < index.length; i++) {
				var uciString = index[i];
				var u = null;
				try { u = new UCI(uciString); } catch (_) { continue; }
				var rec = pub.Cards[uciString] || {};
				var y = recordYear(u, rec);
				var setCode = recordSetCode(u, rec);
				var rawName = recordRawName(rec, uciString);
				var nameKey = normalizeNameKey(rawName);
				uciMeta[uciString] = { uci: uciString, rec: rec, u: u, year: y, setCode: setCode, name: rawName, nameKey: nameKey };
				if (y && !yearMap[y]) yearMap[y] = { year: y, first: uciString, cards: [] };
				if (y) yearMap[y].cards.push(uciString);
				if (nameKey) {
					if (!nameMap[nameKey]) nameMap[nameKey] = { key: nameKey, label: rawName, first: uciString, cards: [], years: {}, sets: {} };
					nameMap[nameKey].cards.push(uciString);
					if (y) nameMap[nameKey].years[y] = true;
					if (setCode) nameMap[nameKey].sets[setCode] = true;
				}
				if (setCode && !allSetMap[setCode]) allSetMap[setCode] = { code: setCode, first: uciString, label: this.SetDisplayNameForRecord(uciString, rec), years: {}, cards: [], cardsByYear: {}, names: {} };
				if (setCode) {
					allSetMap[setCode].cards.push(uciString);
					if (nameKey) allSetMap[setCode].names[nameKey] = true;
					if (y) {
						allSetMap[setCode].years[y] = true;
						allSetMap[setCode].cardsByYear[y] = allSetMap[setCode].cardsByYear[y] || [];
						allSetMap[setCode].cardsByYear[y].push(uciString);
					}
				}
			}


			this._identifireSelectorRegistryCache[registryCacheKey] = {
				indexRef: index,
				nameMap: nameMap,
				allSetMap: allSetMap,
				uciMeta: uciMeta,
				yearMap: yearMap
			};
		}

		selectedSetCode = selectedParsed ? String(selectedParsed.set_code || selectedParsed.identifier || '') : '';
		selectedYear = selectedParsed ? String(selectedParsed.year || '') : '';
		var selectedMeta = selectedUci && uciMeta[selectedUci] ? uciMeta[selectedUci] : null;
		selectedNameKey = selectedMeta ? selectedMeta.nameKey : '';

		function chooseFromCards(cards, prefs) {
			cards = Array.isArray(cards) ? cards.slice() : [];
			prefs = prefs || {};
			if (!cards.length) return '';
			cards.sort(function (a, b) {
				function score(uci) {
					var m = uciMeta[uci] || {};
					var s = 0;
					if (prefs.nameKey && m.nameKey === prefs.nameKey) s += 10000;
					if (prefs.setCode && m.setCode === prefs.setCode) s += 3000;
					if (prefs.year && String(m.year) === String(prefs.year)) s += 2000;
					if (uci === selectedUci) s += 500;
					return s;
				}
				return score(b) - score(a);
			});
			return cards[0] || '';
		}
		this._identifireChooseFromCards = chooseFromCards;

		function cardsMatching(filter) {
			filter = filter || {};
			var out = [];
			Object.keys(uciMeta).forEach(function (uci) {
				var m = uciMeta[uci] || {};
				if (filter.nameKey && m.nameKey !== filter.nameKey) return;
				if (filter.setCode && m.setCode !== filter.setCode) return;
				if (filter.year && String(m.year) !== String(filter.year)) return;
				out.push(uci);
			});
			return out;
		}

		var selectorCandidates = [];
		var storedOCR = Array.isArray(this._identifireOCRCandidateUCIs) ? this._identifireOCRCandidateUCIs : [];
		var hasScanImageContext = !!(this.lastImageData && (this.lastImageData.croppedFile || this.lastImageData.file || this.lastImageData.blob || this.lastImageData.image || this.lastImageData.source));
		var hasStoredOCRContext = storedOCR.length > 0;
		var recognitionIsManualDefault = !!(recognition && recognition.manual === true && !hasStoredOCRContext && !hasScanImageContext);
		var explicitNameSearch = String((this._identifireSelectorSearchQueries && this._identifireSelectorSearchQueries.card_names) || '').trim();
		for (var oc = 0; oc < storedOCR.length; oc++) if (!recognitionIsManualDefault && uciMeta[String(storedOCR[oc] || '')]) addUnique(selectorCandidates, String(storedOCR[oc] || ''));
		var hasRecognitionCandidateContext = !recognitionIsManualDefault && storedOCR.length > 0;
		if (!recognitionIsManualDefault && Array.isArray(this.currentRecognitionCandidates)) {
			for (var cc = 0; cc < this.currentRecognitionCandidates.length; cc++) {
				var cu = String((this.currentRecognitionCandidates[cc] && this.currentRecognitionCandidates[cc].uci) || '');
				if (uciMeta[cu]) {
					addUnique(selectorCandidates, cu);
					hasRecognitionCandidateContext = true;
				}
			}
		}
		if (selectedUci && uciMeta[selectedUci]) addUnique(selectorCandidates, selectedUci);

		/*
		OCR mode owns the Name popup contents.  A stale/manual search query such as
		Dragon must not cause the selector builder to throw away OCR candidates.
		The search box can still display the OCR-found name, and the user can press
		Search explicitly later; but passive panel rendering must not rerun the
		default search once OCR has identified candidate UCIs.
		*/
		var activeNameSearch = hasRecognitionCandidateContext ? '' : explicitNameSearch;

		// Identifire is always name-primary.  This is intentionally generic:
		// the first popup is the registry item's display/name field, and the
		// remaining selector sources are filtered from the selected name's printings.
		// Universe.js is not involved and keeps its original broad Year -> Set -> Name UI.
		var mode = 'name-primary';
		var seenNameOptions = {};
		function addNameFromUCI(uci) {
			uci = String(uci || '');
			var m = uciMeta[uci];
			if (!m || !m.nameKey) return false;
			var baseLabel = optionLabelForUCI(uci);
			if (!baseLabel) return false;
			// The Name popup is a candidate-card picker, not a unique-name dictionary.
			// Keep duplicate printings visible; if two variants have the same name/number/lang,
			// suffix the label instead of dropping one.
			if (seenNameOptions[uci]) return false;
			seenNameOptions[uci] = true;
			var label = addUniqueOptionLabel(labels.card_names, maps.card_names, baseLabel, uci);
			if (uci === selectedUci) currentLabels.card_names = label;
			return !!label;
		}

		function getNameSearchMatchUCIs(queryText) {
			var query = normalizeNameKey(queryText);
			var compactQuery = String(query || '').replace(/\s+/g, '');
			if (!query || !compactQuery) return [];
			self._identifireNameSearchCache = self._identifireNameSearchCache || {};
			var cacheKey = publisher + '|' + String(index.length || 0) + '|' + query + '|ranked-v3-uci-options';
			if (Array.isArray(self._identifireNameSearchCache[cacheKey])) return self._identifireNameSearchCache[cacheKey].slice();
			var entries = Object.keys(nameMap).map(function (key) { return nameMap[key]; }).filter(Boolean);
			var queryTokens = query.split(/\s+/g).filter(function (tok) { return tok && tok.length >= 4; });
			var ranked = [];
			for (var di = 0; di < entries.length; di++) {
				var entry = entries[di] || {};
				var label = String(entry.label || entry.key || '');
				var labelNorm = normalizeNameKey(label);
				var labelCompact = labelNorm.replace(/\s+/g, '');
				var score = -Infinity;
				if (labelNorm.indexOf(query) >= 0 || labelCompact.indexOf(compactQuery) >= 0) {
					score = (labelNorm.indexOf(query) === 0 || labelCompact.indexOf(compactQuery) === 0) ? 95000 : 85000;
				} else if (self.ScoreIdentifireFreeTextLabel) {
					score = self.ScoreIdentifireFreeTextLabel(queryText, label);
				}
				if (!(score > -Infinity) && queryTokens.length) {
					var tokenHits = 0;
					for (var qt = 0; qt < queryTokens.length; qt++) {
						if (labelNorm.indexOf(queryTokens[qt]) >= 0 || labelCompact.indexOf(queryTokens[qt]) >= 0) tokenHits++;
					}
					if (tokenHits) score = 50000 + tokenHits * 1000 - Math.abs(labelNorm.length - query.length);
				}
				if (!(score > -Infinity)) continue;
				var first = entry.first || (entry.cards && entry.cards[0]) || '';
				if (!first) continue;
				ranked.push({ first: first, score: score, label: label });
			}
			ranked.sort(function (a, b) { return (b.score - a.score) || sortLabels(a.label, b.label); });
			var out = [];
			var seenUci = {};
			for (var ri = 0; ri < ranked.length; ri++) {
				var entryForRank = nameMap[normalizeNameKey(ranked[ri].label)] || null;
				var rankedCards = entryForRank && Array.isArray(entryForRank.cards) && entryForRank.cards.length ? entryForRank.cards.slice() : [ranked[ri].first];
				rankedCards.sort(function (a, b) {
					var ma = uciMeta[a] || {}, mb = uciMeta[b] || {};
					return sortLabels(optionLabelForUCI(a), optionLabelForUCI(b)) || String(a).localeCompare(String(b));
				});
				for (var rc = 0; rc < rankedCards.length; rc++) {
					var u = rankedCards[rc];
					if (!u || seenUci[u]) continue;
					seenUci[u] = true;
					out.push(u);
				}
			}
			self._identifireNameSearchCache[cacheKey] = out.slice();
			try { console.log('[Identifire] name popup search cached', { publisher: publisher, query: queryText, names: out.length }); } catch (_) { }
			return out;
		}

		function addNameSearchMatches(queryText) {
			var matches = getNameSearchMatchUCIs(queryText);
			var added = 0;
			for (var di = 0; di < matches.length; di++) {
				if (addNameFromUCI(matches[di])) added++;
			}
			return added;
		}

		if (hasRecognitionCandidateContext) {
			// OCR/recognition mode: the name popup is the top recognition names in
			// confidence order, then a small generic name-only expansion around the
			// recognized name.  Do not run the default Dragon search in this mode.
			for (var nc = 0; nc < selectorCandidates.length && labels.card_names.length < 10; nc++) addNameFromUCI(selectorCandidates[nc]);
			var recognitionNameSeed = '';
			if (selectorCandidates.length && uciMeta[selectorCandidates[0]]) recognitionNameSeed = uciMeta[selectorCandidates[0]].name || '';
			if (!recognitionNameSeed && selectedMeta) recognitionNameSeed = selectedMeta.name || '';
			if (recognitionNameSeed && labels.card_names.length < 10) {
				var nearbyNameMatches = getNameSearchMatchUCIs(recognitionNameSeed);
				for (var nm = 0; nm < nearbyNameMatches.length && labels.card_names.length < 10; nm++) {
					addNameFromUCI(nearbyNameMatches[nm]);
				}
			}
			if (selectedUci && uciMeta[selectedUci] && !seenNameOptions[selectedUci]) {
				if (labels.card_names.length >= 10) {
					var dropped = labels.card_names.pop();
					if (dropped) {
						var droppedUci = maps.card_names[dropped];
						delete maps.card_names[dropped];
						if (droppedUci) delete seenNameOptions[droppedUci];
					}
				}
				addNameFromUCI(selectedUci);
			}
		} else {
			// No OCR/recognition candidates. Keep this generic and name-only: do not
			// inspect rules/flavor/body text.  Default the panel search to Dragon only
			// when there is no OCR candidate context at all.
			var seedQuery = activeNameSearch || 'Dragon';
			var seededCount = addNameSearchMatches(seedQuery);
			this._identifireSeedSearchLogCache = this._identifireSeedSearchLogCache || {};
			var seedLogKey = publisher + '|' + String(index.length || 0) + '|' + String(seedQuery || '').toLowerCase();
			if (!this._identifireSeedSearchLogCache[seedLogKey]) {
				this._identifireSeedSearchLogCache[seedLogKey] = true;
				try { console.log('[Identifire] name popup seed/search', { publisher: publisher, query: seedQuery, names: seededCount, explicit: !!activeNameSearch }); } catch (_) { }
			}
		}
		if (!labels.card_names.length && index.length) {
			// Last-resort generic fallback: use the selected or first loaded registry item.
			// This guarantees the name-primary popups never start empty.
			addNameFromUCI((selectedUci && uciMeta[selectedUci]) ? selectedUci : index[0]);
		}
		// The selected registry UCI may not be part of the current name search
		// results, e.g. current card is Forest while the default/search query is
		// Dragon.  Never publish a current select value that is absent from its
		// options, because HTML selects display blank in that state.
		if (!currentLabels.card_names && selectedUci && uciMeta[selectedUci]) {
			var selectedOptionLabel = optionLabelForUCI(selectedUci);
			if (selectedOptionLabel && maps.card_names[selectedOptionLabel]) currentLabels.card_names = selectedOptionLabel;
		}
		if ((!currentLabels.card_names || labels.card_names.indexOf(currentLabels.card_names) < 0) && labels.card_names.length) currentLabels.card_names = labels.card_names[0];
		if (currentLabels.card_names && maps.card_names[currentLabels.card_names]) {
			var selectedNameMeta = uciMeta[maps.card_names[currentLabels.card_names]];
			if (selectedNameMeta) {
				selectedNameKey = selectedNameMeta.nameKey || selectedNameKey;
				selectedUci = maps.card_names[currentLabels.card_names] || selectedUci;
				selectedSetCode = selectedNameMeta.setCode || selectedSetCode;
				selectedYear = selectedNameMeta.year || selectedYear;
			}
		}

		var nameCards = selectedNameKey && nameMap[selectedNameKey] ? nameMap[selectedNameKey].cards.slice() : (selectedUci ? [selectedUci] : []);
		if (!nameCards.length && labels.card_names.length && maps.card_names[labels.card_names[0]]) {
			var firstNameCard = maps.card_names[labels.card_names[0]];
			var firstNameMeta = uciMeta[firstNameCard];
			if (firstNameMeta && firstNameMeta.nameKey && nameMap[firstNameMeta.nameKey]) {
				selectedNameKey = firstNameMeta.nameKey;
				nameCards = nameMap[selectedNameKey].cards.slice();
			}
		}

		var setCodes = {};
		for (var ns = 0; ns < nameCards.length; ns++) {
			var nsm = uciMeta[nameCards[ns]];
			if (nsm && nsm.setCode) setCodes[nsm.setCode] = true;
		}
		Object.keys(setCodes).map(function (code) { return allSetMap[code]; }).filter(Boolean).sort(sortSetEntriesByLabel).forEach(function (entry) {
			addUnique(labels.set_names, entry.label);
			var cardsInSetForName = nameCards.filter(function (u) { var m = uciMeta[u] || {}; return m.setCode === entry.code; });
			maps.set_names[entry.label] = chooseFromCards(cardsInSetForName, { nameKey: selectedNameKey, setCode: entry.code, year: selectedYear }) || cardsInSetForName[0] || entry.first;
			if (entry.code === selectedSetCode) currentLabels.set_names = entry.label;
		});
		if (!currentLabels.set_names && labels.set_names.length) currentLabels.set_names = labels.set_names[0];
		if (!selectedSetCode && currentLabels.set_names && maps.set_names[currentLabels.set_names]) {
			var mappedSetMeta = uciMeta[maps.set_names[currentLabels.set_names]];
			selectedSetCode = mappedSetMeta ? mappedSetMeta.setCode : selectedSetCode;
		}

		var years = {};
		for (var ny = 0; ny < nameCards.length; ny++) {
			var ym = uciMeta[nameCards[ny]];
			if (!ym || !ym.year) continue;
			years[ym.year] = true;
		}
		Object.keys(years).sort(sortYearsDesc).forEach(function (y) {
			addUnique(labels.year, y);
			var cardsInYearForName = nameCards.filter(function (u) { var m = uciMeta[u] || {}; return String(m.year || '') === String(y); });
			maps.year[y] = chooseFromCards(cardsInYearForName, { nameKey: selectedNameKey, setCode: selectedSetCode, year: y }) || cardsInYearForName[0] || selectedUci;
		});
		if (selectedYear && labels.year.indexOf(selectedYear) >= 0) currentLabels.year = selectedYear;
		if (!currentLabels.year && labels.year.length) currentLabels.year = labels.year[0];

		publishSources();
		try { console.log('[Identifire] selector sources built', { publisher: publisher, mode: mode, selectedUci: selectedUci, names: labels.card_names.length, years: labels.year.length, sets: labels.set_names.length }); } catch (_) { }
		return { selectedUci: selectedUci, labels: labels, maps: maps, currentLabels: currentLabels, mode: mode };
	},

	CompactIdentifireSearchText: function (value) {
		if (window.CardSearchText && window.CardSearchText.compact) return window.CardSearchText.compact(value);
		return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
	},

	IdentifireSmallEditDistance: function (a, b, maxDistance) {
		if (window.CardSearchText && window.CardSearchText.smallEditDistance) return window.CardSearchText.smallEditDistance(a, b, maxDistance);
		a = String(a || '');
		b = String(b || '');
		maxDistance = maxDistance === undefined ? 3 : Number(maxDistance);
		if (a === b) return 0;
		if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
		var prev = [];
		for (var j = 0; j <= b.length; j++) prev[j] = j;
		for (var i = 1; i <= a.length; i++) {
			var cur = [i];
			var rowMin = cur[0];
			for (var jj = 1; jj <= b.length; jj++) {
				var cost = a.charAt(i - 1) === b.charAt(jj - 1) ? 0 : 1;
				var v = Math.min(prev[jj] + 1, cur[jj - 1] + 1, prev[jj - 1] + cost);
				cur[jj] = v;
				if (v < rowMin) rowMin = v;
			}
			if (rowMin > maxDistance) return maxDistance + 1;
			prev = cur;
		}
		return prev[b.length];
	},

	IdentifireOCRCompactVariants: function (compact) {
		if (window.CardSearchText && window.CardSearchText.compactVariants) return window.CardSearchText.compactVariants(compact);
		compact = this.CompactIdentifireSearchText ? this.CompactIdentifireSearchText(compact) : String(compact || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
		var out = {}, list = [];
		function add(v) { v = String(v || ''); if (!v || out[v]) return; out[v] = true; list.push(v); }
		add(compact);
		add(compact.replace(/0/g, 'o').replace(/1/g, 'l'));
		add(compact.replace(/m/g, 'rn'));
		add(compact.replace(/rn/g, 'm'));
		add(compact.replace(/cl/g, 'd'));
		return list;
	},

	ScoreIdentifireFreeTextLabel: function (query, label) {
		if (window.CardSearchText && window.CardSearchText.scoreLabel) return window.CardSearchText.scoreLabel(query, label);
		var q = this.NormalizeIdentifireSelectorSearchText ? this.NormalizeIdentifireSelectorSearchText(query) : String(query || '').toLowerCase().trim();
		var l = this.NormalizeIdentifireSelectorSearchText ? this.NormalizeIdentifireSelectorSearchText(label) : String(label || '').toLowerCase().trim();
		if (!q || !l) return -Infinity;
		var qc = this.CompactIdentifireSearchText(q), lc = this.CompactIdentifireSearchText(l);
		if (!qc || !lc) return -Infinity;
		if (l === q || lc === qc) return 100000 - l.length;
		if (l.indexOf(q) === 0 || lc.indexOf(qc) === 0) return 90000 - l.length;
		if (l.indexOf(q) >= 0 || lc.indexOf(qc) >= 0) return 70000 - l.length;
		var qparts = q.split(/\s+/g).filter(Boolean);
		var hits = 0;
		for (var i = 0; i < qparts.length; i++) if (l.indexOf(qparts[i]) >= 0) hits++;
		if (hits) return 50000 + hits * 1000 - Math.abs(l.length - q.length);
		if (qc.length >= 4 && lc.length >= 4 && Math.abs(qc.length - lc.length) <= 3) {
			var variants = this.IdentifireOCRCompactVariants ? this.IdentifireOCRCompactVariants(qc) : [qc];
			var bestDist = 99;
			for (var vi = 0; vi < variants.length; vi++) {
				var v = variants[vi];
				if (v === lc) return 88000 - lc.length;
				if (lc.indexOf(v) === 0 || v.indexOf(lc) === 0) return 76000 - Math.abs(lc.length - v.length);
				var d = this.IdentifireSmallEditDistance ? this.IdentifireSmallEditDistance(v, lc, 3) : 99;
				if (d < bestDist) bestDist = d;
			}
			if (bestDist <= 3) return 65000 - bestDist * 4000 - Math.abs(lc.length - qc.length);
		}
		return -Infinity;
	},

	ChooseIdentifireUCIFromCards: function (cards, prefs) {
		cards = Array.isArray(cards) ? cards.slice() : [];
		prefs = prefs || {};
		var reg = this._identifireSelectorRegistry || {};
		var meta = reg.uciMeta || {};
		if (!cards.length) return '';
		var selectedSet = String(prefs.setCode || reg.selectedSetCode || '').trim();
		var selectedYear = String(prefs.year || reg.selectedYear || '').trim();
		function score(uci) {
			var m = meta[uci] || {};
			var s = 0;
			if (selectedSet && String(m.setCode || '') === selectedSet) s += 1000;
			if (selectedYear && String(m.year || '') === selectedYear) s += 500;
			return s;
		}
		cards.sort(function (a, b) { return score(b) - score(a); });
		return cards[0] || '';
	},

	ResolveIdentifireFreeTextSelectionToUCI: function (source, text) {
		text = String(text || '').trim();
		if (!text) return '';
		var reg = this._identifireSelectorRegistry || {};
		var nameMap = reg.nameMap || {};
		var allSetMap = reg.allSetMap || {};
		var uciMeta = reg.uciMeta || {};
		var sourceText = String(source || '').toLowerCase();
		var panelVals = this._identifirePanelValues || {};
		var current = this.currentRecognitionResult || {};
		var currentUci = String(current.uci || reg.selectedUci || '');
		var currentMeta = currentUci && uciMeta[currentUci] ? uciMeta[currentUci] : null;
		var currentNameKey = currentMeta ? currentMeta.nameKey : reg.selectedNameKey;
		var currentSetCode = currentMeta ? currentMeta.setCode : reg.selectedSetCode;
		var currentYear = currentMeta ? currentMeta.year : reg.selectedYear;

		function bestByLabel(mapObj, labelFn) {
			var best = null, bestScore = -Infinity;
			Object.keys(mapObj || {}).forEach(function (key) {
				var entry = mapObj[key];
				var label = labelFn(entry, key);
				var score = this.ScoreIdentifireFreeTextLabel ? this.ScoreIdentifireFreeTextLabel(text, label) : -Infinity;
				if (score > bestScore) { bestScore = score; best = { key: key, entry: entry, score: score, label: label }; }
			}, this);
			return bestScore > -Infinity ? best : null;
		}

		if (sourceText === 'card_names' || sourceText === 'card_name' || sourceText === 'cards' || sourceText === 'name' || sourceText === 'names') {
			if (text.length < 3) return '';
			var bestName = bestByLabel.call(this, nameMap, function (entry) { return entry && entry.label || ''; });
			if (!bestName || !bestName.entry) return '';
			return this.ChooseIdentifireUCIFromCards ? this.ChooseIdentifireUCIFromCards(bestName.entry.cards || [], { setCode: currentSetCode, year: currentYear }) : (bestName.entry.first || '');
		}

		if (sourceText === 'set_names' || sourceText === 'set_name' || sourceText === 'sets' || sourceText === 'set') {
			if (text.length < 2) return '';
			var bestSet = bestByLabel.call(this, allSetMap, function (entry) { return (entry && (entry.label || entry.code)) || ''; });
			if (!bestSet || !bestSet.entry) return '';
			var setCards = (bestSet.entry.cards || []).slice();
			if (currentNameKey) setCards = setCards.filter(function (u) { return uciMeta[u] && uciMeta[u].nameKey === currentNameKey; });
			// Set change should always move to a card for that name/set. Prefer the
			// current year if that printing exists, but let the selected set drive the
			// year popup on re-render when it does not.
			return this.ChooseIdentifireUCIFromCards ? this.ChooseIdentifireUCIFromCards(setCards.length ? setCards : (bestSet.entry.cards || []), { setCode: bestSet.entry.code, year: currentYear }) : (bestSet.entry.first || '');
		}

		if (sourceText === 'year' || sourceText === 'years' || sourceText === 'year_names') {
			var year = (text.match(/\b(19[9][0-9]|20[0-9][0-9])\b/) || [])[1] || '';
			if (!year) return '';
			var cards = Object.keys(uciMeta).filter(function (u) {
				var m = uciMeta[u] || {};
				if (String(m.year || '') !== year) return false;
				if (currentNameKey && m.nameKey !== currentNameKey) return false;
				return true;
			});
			return this.ChooseIdentifireUCIFromCards ? this.ChooseIdentifireUCIFromCards(cards, { year: year, setCode: currentSetCode }) : (cards[0] || '');
		}
		return '';
	},

	ResolveIdentifirePanelSelectionToUCI: function (eventInfo) {
		if (!eventInfo) return '';
		var value = String(eventInfo.value || '').trim();
		if (!value) return '';
		var source = String(eventInfo.source || (eventInfo.ctrl && eventInfo.ctrl.source) || (eventInfo.control && eventInfo.control.source) || '').trim();
		var id = String(eventInfo.id || '').toLowerCase();
		if (!source) {
			if (id.indexOf('publisher') >= 0 || id.indexOf('type') >= 0) source = 'publishers';
			else if (id.indexOf('year') >= 0) source = 'year';
			else if (id.indexOf('set') >= 0) source = 'set_names';
			else if (id.indexOf('name') >= 0 || id.indexOf('card') >= 0) source = 'card_names';
		}
		if (this.NormalizeIdentifireSelectorSource) source = this.NormalizeIdentifireSelectorSource(source);
		var maps = this._identifireSelectorMaps || {};
		if (source && maps[source] && maps[source][value]) return maps[source][value];
		var keys = Object.keys(maps);
		for (var i = 0; i < keys.length; i++) {
			if (maps[keys[i]] && maps[keys[i]][value]) return maps[keys[i]][value];
		}
		// Some renderers return the option value as the UCI itself. Accept that too.
		try { var u = new UCI(value); return u.getCardUCIString(); } catch (_) { }
		var rawText = String((eventInfo && (eventInfo.rawInput || eventInfo.label || eventInfo.value)) || '').trim();
		if (rawText && this.ResolveIdentifireFreeTextSelectionToUCI) {
			var freeTextUci = this.ResolveIdentifireFreeTextSelectionToUCI(source, rawText);
			if (freeTextUci) return freeTextUci;
		}
		return '';
	},

	SelectRegistryUCIForIdentifire: function (uciString, options) {
		options = options || {};
		var previousCandidates = Array.isArray(this.currentRecognitionCandidates) ? this.currentRecognitionCandidates.slice() : [];
		var previousOCRUCIs = Array.isArray(this._identifireOCRCandidateUCIs) ? this._identifireOCRCandidateUCIs.slice() : [];
		var hasScanImageContext = !!(this.lastImageData && (this.lastImageData.croppedFile || this.lastImageData.file || this.lastImageData.blob || this.lastImageData.image || this.lastImageData.source));
		var keepOCRCandidateContext = previousOCRUCIs.length > 0 || (hasScanImageContext && previousCandidates.length > 1);
		var recognition = this.BuildRecognitionResultForRegistryUCI(uciString);
		if (!recognition || !recognition.uci) return false;
		var plugin = recognition.plugin || this.GetCurrentIdentifirePlugin();
		if (plugin && plugin.plugin_id && (!this.currentIdentifirePlugin || this.currentIdentifirePlugin.plugin_id !== plugin.plugin_id)) {
			this.SetIdentifireMode(plugin.plugin_id, { loadRegistry: true });
		}
		this.currentRecognitionResult = recognition;
		if (keepOCRCandidateContext && previousCandidates.length) {
			this.currentRecognitionCandidates = previousCandidates;
		} else {
			this.currentRecognitionCandidates = [recognition];
		}
		if (keepOCRCandidateContext && previousOCRUCIs.length) this._identifireOCRCandidateUCIs = previousOCRUCIs;
		try { this.gCinter.SetCurrentRegistryCard && this.gCinter.SetCurrentRegistryCard(recognition.uci); } catch (_) { }
		this.UpdateIdentifireModeUI && this.UpdateIdentifireModeUI();
		if (options.render !== false) this.RenderRegistryPreview(recognition, this.GetCroppedImageSourceForRender(this.lastImageData) || this.GetRawImageSourceForRender(this.lastImageData));
		if (options.updatePanel !== false) this.RenderTemplatePropertiesPanel(recognition);
		return true;
	},

	GetIdentifireTemplateName: function () {
		var plugin = this.GetCurrentIdentifirePlugin ? (this.GetCurrentIdentifirePlugin() || {}) : {};
		return String(plugin.template_name || plugin.template || plugin.plugin_id || this.registryTemplateName || '').trim();
	},

	SetTemplatePropertiesEmpty: function (message) {
		var host = this.MountTemplatePropertiesPanel();
		if (!host) return;
		host.innerHTML = '';
		var item = document.createElement('div');
		item.className = 'panel-item panel-item--empty';
		item.textContent = message || 'No template properties available.';
		host.appendChild(item);
	},

	ControlLooksVisibleForIdentifire: function (ctrl) {
		if (!ctrl || typeof ctrl !== 'object') return false;
		var type = String(ctrl.type || ctrl.controlType || ctrl.kind || '').trim().toLowerCase();
		var id = String(ctrl.id || ctrl.name || ctrl.key || '').trim().toLowerCase();
		var label = String(ctrl.label || ctrl.title || '').trim().toLowerCase();
		var source = String(ctrl.source || '').trim().toLowerCase();
		var text = [type, id, label, source, String(ctrl.text || '').toLowerCase(), String(ctrl.binding || ctrl.bind || '').toLowerCase()].join('\n');
		var isSearchControl = this.GetIdentifireSearchTargetSource ? !!this.GetIdentifireSearchTargetSource(ctrl) : /search\s*\(\s*search\s*:/i.test(text);
		var isSearchButton = /(^|\b)search($|\b)/i.test([id, label, String(ctrl.text || ''), String(ctrl.name || '')].join(' '));
		// Search(search:<source>) / search:<source> layers are hidden from the card
		// compositor, but must remain visible in the properties panel.  Do this
		// before honoring template hidden/visible flags.
		if (!isSearchControl && (ctrl.hidden === true || ctrl.visible === false)) return false;
		if (type === 'hidden' || type === 'image' || type === 'artwork' || type === 'image-button') return false;
		if (type === 'button' && !isSearchButton && !isSearchControl) return false;
		if (text.indexOf('qrcode') >= 0 || text.indexOf('qr code') >= 0 || text.indexOf('qr-code') >= 0) return false;
		if (text.indexOf('artwork') >= 0 || text.indexOf('background') >= 0) return false;
		return true;
	},

	GetIdentifireSearchTargetSource: function (ctrl) {
		if (!ctrl || typeof ctrl !== 'object') return '';
		var text = [ctrl.id, ctrl.name, ctrl.key, ctrl.label, ctrl.title, ctrl.text, ctrl.type, ctrl.controlType, ctrl.kind, ctrl.source, ctrl.binding, ctrl.bind].join(' ');
		var m = String(text || '').match(/search\s*\(\s*search\s*:\s*([^\)]+)\)/i);
		if (m && m[1]) return this.NormalizeIdentifireSelectorSource ? this.NormalizeIdentifireSelectorSource(m[1]) : String(m[1]).trim();
		m = String(text || '').match(/search\s*:\s*([a-zA-Z0-9_\-]+)/i);
		if (m && m[1]) return this.NormalizeIdentifireSelectorSource ? this.NormalizeIdentifireSelectorSource(m[1]) : String(m[1]).trim();
		return '';
	},

	CloneIdentifireSection: function (section) {
		var clone = Object.assign({}, section || {});
		if (Array.isArray(section && section.controls)) clone.controls = section.controls.slice();
		if (Array.isArray(section && section.sections)) clone.sections = section.sections.slice();
		if (Array.isArray(section && section.children)) clone.children = section.children.slice();
		return clone;
	},

	BuildIdentifirePanelTemplateJson: function (templateJson) {
		if (!templateJson || typeof templateJson !== 'object') return templateJson;
		var clone = Object.assign({}, templateJson);
		var sourceCinterui = templateJson.cinterui || {};
		var sourcePanel = sourceCinterui.panel || {};
		var sourceSections = Array.isArray(sourcePanel.sections) ? sourcePanel.sections : [];
		var filteredSections = [];
		var self = this;
		var searchInserted = false;

		function textForCtrl(ctrl) {
			return [
				ctrl && ctrl.id, ctrl && ctrl.name, ctrl && ctrl.key, ctrl && ctrl.type,
				ctrl && ctrl.controlType, ctrl && ctrl.kind, ctrl && ctrl.source,
				ctrl && ctrl.label, ctrl && ctrl.title, ctrl && ctrl.text,
				ctrl && ctrl.binding, ctrl && ctrl.bind
			].join(' ');
		}

		function explicitSelectorSource(ctrl) {
			var text = textForCtrl(ctrl);
			var m = String(text || '').match(/select\s*:\s*([a-zA-Z0-9_\-]+)/i);
			if (m && m[1]) return self.NormalizeIdentifireSelectorSource ? self.NormalizeIdentifireSelectorSource(m[1]) : String(m[1]).trim();
			return '';
		}

		function selectorSourceFor(ctrl) {
			var searchTarget = self.GetIdentifireSearchTargetSource ? self.GetIdentifireSearchTargetSource(ctrl) : '';
			if (searchTarget) return '';

			// Prefer semantic label/id over stale template source so Set Name cannot
			// accidentally bind to select:card_names. This stays generic: no game names.
			var semanticText = [ctrl && ctrl.id, ctrl && ctrl.name, ctrl && ctrl.key, ctrl && ctrl.label, ctrl && ctrl.title, ctrl && ctrl.text].join(' ').toLowerCase();
			if (/set[_\s-]*name|set_names|setname|sets|\bset\b/.test(semanticText)) return 'set_names';
			if (/year/.test(semanticText)) return 'year';
			if (/publisher|type_names|registry_types|\btype\b/.test(semanticText)) return 'publishers';
			if (/card[_\s-]*name|cardnames|card_names|\bname\b|names/.test(semanticText)) return 'card_names';

			var explicit = explicitSelectorSource(ctrl);
			if (explicit) return explicit;
			var text = textForCtrl(ctrl).toLowerCase();
			if (/set[_\s-]*name|set_names|setname|sets|\bset\b/.test(text)) return 'set_names';
			if (/year/.test(text)) return 'year';
			if (/publisher|type_names|registry_types|\btype\b/.test(text)) return 'publishers';
			if (/card[_\s-]*name|cardnames|card_names|\bname\b|names/.test(text)) return 'card_names';
			return '';
		}

		function isSearchButton(ctrl) {
			var type = String((ctrl && (ctrl.type || ctrl.controlType || ctrl.kind)) || '').toLowerCase();
			var text = [ctrl && ctrl.id, ctrl && ctrl.name, ctrl && ctrl.label, ctrl && ctrl.title, ctrl && ctrl.text].join(' ').toLowerCase();
			return type === 'button' && /(^|\b)search($|\b)/.test(text);
		}

		function orderForIdentifire(ctrl) {
			if (self.GetIdentifireSearchTargetSource && self.GetIdentifireSearchTargetSource(ctrl)) return 5;
			if (isSearchButton(ctrl)) return 6;
			var src = selectorSourceFor(ctrl);
			if (src === 'card_names') return 10;
			if (src === 'set_names') return 20;
			if (src === 'year') return 30;
			if (src === 'publishers') return 40;
			var text = textForCtrl(ctrl).toLowerCase();
			if (/uci/.test(text)) return 90;
			return 60;
		}

		function sectionLooksLikeNonProperty(section) {
			var st = [section && section.id, section && section.name, section && section.key, section && section.title].join(' ').toLowerCase();
			// Template art/background sections are compositor authoring layers, not
			// Identifire correction UI.  Search controls inside those groups must not
			// duplicate the Identity search control.
			return /background|artwork|\bart\b|image/.test(st);
		}

		for (var i = 0; i < sourceSections.length; i++) {
			var section = sourceSections[i];
			if (!section || typeof section !== 'object') continue;
			if (sectionLooksLikeNonProperty(section)) continue;
			var nextSection = this.CloneIdentifireSection(section);
			if (Array.isArray(nextSection.controls)) {
				var hasIdentitySelector = false;
				var searchControlsInSection = [];
				nextSection.controls = nextSection.controls
					.filter(function (ctrl) { return self.ControlLooksVisibleForIdentifire(ctrl); })
					.map(function (ctrl) {
						var c = Object.assign({}, ctrl || {});
						var searchTarget = self.GetIdentifireSearchTargetSource ? self.GetIdentifireSearchTargetSource(c) : '';
						if (searchTarget) {
							if (searchInserted) return null;
							searchInserted = true;
							c.type = 'search';
							c.id = c.id || ('identifire_search_' + searchTarget);
							c.label = c.label || 'Search';
							c.buttonLabel = c.buttonLabel || 'Search';
							c.placeholder = c.placeholder || 'Search names';
							c.source = searchTarget;
							c.identifireSearchTarget = searchTarget;
							searchControlsInSection.push(c);
							return c;
						}
						if (isSearchButton(c)) return null;
						var src = selectorSourceFor(c);
						if (src) {
							hasIdentitySelector = true;
							c.type = 'select';
							c.source = src;
							delete c.searchable;
							delete c.search;
							c.className = c.className || 'style-select';
						}
						return c;
					})
					.filter(Boolean);

				// If the template did not provide a search:card_names layer in the Identity
				// section, add one only once, and only to a section that actually contains
				// the name/set/year correction selectors.
				if (!searchInserted && hasIdentitySelector) {
					nextSection.controls.unshift({
						id: 'identifire_search_card_names',
						label: 'Search',
						type: 'search',
						source: 'card_names',
						identifireSearchTarget: 'card_names',
						placeholder: 'Search names',
						buttonLabel: 'Search'
					});
					searchInserted = true;
				}
				nextSection.controls = nextSection.controls.sort(function (a, b) { return orderForIdentifire(a) - orderForIdentifire(b); });
			}
			if (Array.isArray(nextSection.controls) && nextSection.controls.length) filteredSections.push(nextSection);
		}
		clone.cinterui = Object.assign({}, sourceCinterui, { panel: Object.assign({}, sourcePanel, { sections: filteredSections, reverseControls: false, preserveControlOrder: true }) });
		return clone;
	},

	FirstNonEmpty: function () {
		for (var i = 0; i < arguments.length; i++) {
			var v = arguments[i];
			if (v !== undefined && v !== null && String(v).trim() !== '') return v;
		}
		return '';
	},

	BuildIdentifirePanelValues: function (recognition) {
		recognition = recognition || this.currentRecognitionResult || {};
		var plugin = this.GetCurrentIdentifirePlugin ? (this.GetCurrentIdentifirePlugin() || {}) : {};
		var selectorState = this.BuildIdentifireUniverseSources ? this.BuildIdentifireUniverseSources(recognition) : null;
		var selectorLabels = selectorState && selectorState.currentLabels ? selectorState.currentLabels : {};
		var data = recognition.data || {};
		var raw = data.raw || {};
		var sourceUci = this.lastSourceImportResult && this.lastSourceImportResult.uci ? this.lastSourceImportResult.uci : '';
		var name = this.FirstNonEmpty(recognition.name, data.name, raw.name, raw.cardname, recognition.uci);
		var setName = this.FirstNonEmpty(recognition.set_name, data.set_name, raw.set_name, raw.setname, raw.set);
		var setCode = this.FirstNonEmpty(data.set_code, raw.set_code, raw.setcode, raw.set, data.set);
		var number = this.FirstNonEmpty(data.collector_number, data.number, raw.collector_number, raw.collectornumber, raw.number);
		var year = this.FirstNonEmpty(data.year, raw.year, data.released_at, raw.released_at, raw.releasedat);
		if (String(year).length >= 4) {
			var m = String(year).match(/(19|20)\d{2}/);
			if (m) year = m[0];
		}
		var publisher = this.FirstNonEmpty(plugin.publisher_code, data.publisher_code, raw.publisher_code);
		var values = {
			uci: recognition.uci || '',
			UCI: recognition.uci || '',
			registry_uci: recognition.uci || '',
			source_uci: sourceUci,
			identifire_source_uci: sourceUci,
			publisher: selectorLabels.publishers || publisher,
			publishers: selectorLabels.publishers || publisher,
			publisher_code: publisher,
			year: selectorLabels.year || year,
			years: selectorLabels.year || year,
			set: selectorLabels.set_names || setName || setCode,
			set_code: setCode,
			set_name: selectorLabels.set_names || setName,
			set_names: selectorLabels.set_names || setName,
			number: number,
			card_number: number,
			set_number: number,
			set_numbers: number,
			name: selectorLabels.card_names || name,
			card_name: selectorLabels.card_names || name,
			card_names: selectorLabels.card_names || name,
			title: selectorLabels.card_names || name,
			card_title: selectorLabels.card_names || name,
			card_game_name: plugin.card_game_name || plugin.display_name || '',
			data_source_name: plugin.data_source_name || '',
			identifire_plugin_id: plugin.plugin_id || '',
			identifire_publisher_code: plugin.publisher_code || '',
			identifire_uci_type_code: plugin.uci_type_code || '',
			recognition_score: String(recognition.score || '')
		};
		return values;
	},

	GetCurrentTemplatePanelValues: function () {
		if (!this.panelRenderer || !this.panelRenderer.values) return {};
		return Object.assign({}, this.panelRenderer.values);
	},

	OnIdentifireTemplatePanelChanged: function (eventInfo) {
		if (!eventInfo || !eventInfo.id) return;
		this._identifirePanelValues = this._identifirePanelValues || {};
		this._identifirePanelValues[eventInfo.id] = eventInfo.value;
		if (this.panelRenderer && this.panelRenderer.values) this.panelRenderer.values[eventInfo.id] = eventInfo.value;
		var selectedUci = this.ResolveIdentifirePanelSelectionToUCI ? this.ResolveIdentifirePanelSelectionToUCI(eventInfo) : '';
		if (selectedUci) {
			this._identifirePanelValues = {};
			this.SelectRegistryUCIForIdentifire(selectedUci, { render: true, updatePanel: true });
		}
	},

	FindIdentifireSearchTextForTarget: function (target) {
		target = this.NormalizeIdentifireSelectorSource ? this.NormalizeIdentifireSelectorSource(target || 'card_names') : String(target || 'card_names');
		var values = (this.panelRenderer && this.panelRenderer.values) || this._identifirePanelValues || {};
		var best = '';
		Object.keys(values || {}).forEach(function (key) {
			if (best) return;
			var k = String(key || '').toLowerCase();
			if (k.indexOf('search') >= 0) best = String(values[key] || '').trim();
		});
		return best || (target === 'card_names' ? 'Dragon' : '');
	},

	CountIdentifireNameSearchMatches: function (query) {
		query = String(query || '').trim();
		if (!query) return 0;
		var reg = this._identifireSelectorRegistry || {};
		var nameMap = reg.nameMap || {};
		var q = this.NormalizeIdentifireSelectorSearchText ? this.NormalizeIdentifireSelectorSearchText(query) : query.toLowerCase();
		var qc = String(q || '').replace(/\s+/g, '');
		var count = 0;
		Object.keys(nameMap).forEach(function (key) {
			var entry = nameMap[key] || {};
			var label = this.NormalizeIdentifireSelectorSearchText ? this.NormalizeIdentifireSelectorSearchText(entry.label || key) : String(entry.label || key).toLowerCase();
			var compact = label.replace(/\s+/g, '');
			if ((q && label.indexOf(q) >= 0) || (qc && compact.indexOf(qc) >= 0)) count++;
		}, this);
		return count;
	},

	RunIdentifireSelectorSearch: function (target, query) {
		target = this.NormalizeIdentifireSelectorSource ? this.NormalizeIdentifireSelectorSource(target || 'card_names') : String(target || 'card_names');
		query = String(query || '').trim();
		if (!query && target === 'card_names') query = 'Dragon';
		if (!query) return false;
		if (target !== 'card_names') {
			if (this.gCinter && this.gCinter.UpdateStatusBar) this.gCinter.UpdateStatusBar('Search currently targets names for this template.', { origin: 'Identifire.Search', state: 'info' });
			return false;
		}
		// Ensure the full registry name map exists before counting.
		this.BuildIdentifireUniverseSources && this.BuildIdentifireUniverseSources(this.currentRecognitionResult || {});
		var matches = this.CountIdentifireNameSearchMatches ? this.CountIdentifireNameSearchMatches(query) : 0;
		if (!matches) {
			if (this.gCinter && this.gCinter.UpdateStatusBar) this.gCinter.UpdateStatusBar('No names found for "' + query + '".', { origin: 'Identifire.Search', state: 'warning' });
			return false;
		}
		this._identifireSelectorSearchQueries = this._identifireSelectorSearchQueries || {};
		this._identifireSelectorSearchQueries[target] = query;
		this._identifirePanelValues = {};
		var built = this.BuildIdentifireUniverseSources ? this.BuildIdentifireUniverseSources(this.currentRecognitionResult || {}) : null;
		var labels = (built && built.labels) || this._identifireSelectorLabels || {};
		var maps = (built && built.maps) || this._identifireSelectorMaps || {};
		var firstLabel = labels && Array.isArray(labels.card_names) && labels.card_names.length ? labels.card_names[0] : '';
		var firstUci = firstLabel && maps && maps.card_names ? maps.card_names[firstLabel] : '';
		if (this.gCinter && this.gCinter.UpdateStatusBar) this.gCinter.UpdateStatusBar('Found ' + matches + ' name match' + (matches === 1 ? '' : 'es') + ' for "' + query + '".', { origin: 'Identifire.Search', state: 'success' });
		if (firstUci && this.SelectRegistryUCIForIdentifire) {
			this.SelectRegistryUCIForIdentifire(firstUci, { render: true, updatePanel: true });
		} else {
			this.RenderTemplatePropertiesPanel && this.RenderTemplatePropertiesPanel(this.currentRecognitionResult || {});
		}
		return true;
	},

	OnIdentifireTemplatePanelAction: function (eventInfo) {
		eventInfo = eventInfo || {};
		var ctrl = eventInfo.ctrl || {};
		var target = ctrl.identifireSearchTarget || (this.GetIdentifireSearchTargetSource ? this.GetIdentifireSearchTargetSource(ctrl) : '') || 'card_names';
		var label = String(ctrl.label || ctrl.title || ctrl.name || eventInfo.id || '').toLowerCase();
		if (label.indexOf('search') >= 0 || ctrl.identifireSearchTarget) {
			var query = this.FindIdentifireSearchTextForTarget ? this.FindIdentifireSearchTextForTarget(target) : 'Dragon';
			return this.RunIdentifireSelectorSearch ? this.RunIdentifireSelectorSearch(target, query) : false;
		}
		return false;
	},


	NormalizeIdentifireSelectorSearchText: function (value) {
		if (window.CardSearchText && window.CardSearchText.normalize) return window.CardSearchText.normalize(value);
		return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
	},

	FindBestIdentifireSelectorLabel: function (kind, text, labels) {
		labels = labels || (this._identifireSelectorLabels || {});
		var list = labels && Array.isArray(labels[kind]) ? labels[kind] : [];
		var query = this.NormalizeIdentifireSelectorSearchText ? this.NormalizeIdentifireSelectorSearchText(text) : String(text || '').toLowerCase().trim();
		if (!query || !list.length) return '';
		var qCompact = query.replace(/\s+/g, '');
		var best = '', bestScore = -999999;
		function levLimited(a, b, max) {
			a = String(a || ''); b = String(b || '');
			if (Math.abs(a.length - b.length) > max) return max + 1;
			var prev = [];
			for (var j = 0; j <= b.length; j++) prev[j] = j;
			for (var i = 1; i <= a.length; i++) {
				var cur = [i], rowMin = cur[0];
				for (var j2 = 1; j2 <= b.length; j2++) {
					var cost = a.charAt(i - 1) === b.charAt(j2 - 1) ? 0 : 1;
					cur[j2] = Math.min(prev[j2] + 1, cur[j2 - 1] + 1, prev[j2 - 1] + cost);
					if (cur[j2] < rowMin) rowMin = cur[j2];
				}
				if (rowMin > max) return max + 1;
				prev = cur;
			}
			return prev[b.length];
		}
		for (var i = 0; i < list.length; i++) {
			var label = String(list[i] || '');
			var norm = this.NormalizeIdentifireSelectorSearchText ? this.NormalizeIdentifireSelectorSearchText(label) : label.toLowerCase().trim();
			var compact = norm.replace(/\s+/g, '');
			var score = -1000;
			if (norm === query || compact === qCompact) score = 100000;
			else if (norm.indexOf(query) >= 0) score = 90000 - norm.indexOf(query);
			else if (compact.indexOf(qCompact) >= 0) score = 80000 - compact.indexOf(qCompact);
			else {
				var maxDist = qCompact.length <= 6 ? 1 : (qCompact.length <= 12 ? 2 : 3);
				var dist = levLimited(qCompact, compact, maxDist);
				if (dist <= maxDist) score = 70000 - (dist * 1000) - Math.abs(compact.length - qCompact.length);
			}
			if (score > bestScore) { bestScore = score; best = label; }
		}
		return bestScore > -1000 ? best : '';
	},

	ReorderIdentifirePropertyControlsDOM: function (host) {
		if (!host) return;
		var self = this;
		function kindForText(text) {
			text = String(text || '').toLowerCase();
			if (text.indexOf('name') >= 0 || text.indexOf('card') >= 0) return 'card_names';
			if (text.indexOf('publisher') >= 0 || text.indexOf('type') >= 0) return 'publishers';
			if (text.indexOf('year') >= 0) return 'year';
			if (text.indexOf('set') >= 0) return 'set_names';
			if (text.indexOf('uci') >= 0) return 'uci';
			return '';
		}
		function rowFor(el) {
			var node = el;
			while (node && node !== host) {
				if (node.classList && (node.classList.contains('panel-item') || node.classList.contains('cinterui-panel-row') || node.classList.contains('property-row') || node.hasAttribute('data-panel-control'))) return node;
				node = node.parentElement;
			}
			return el.parentElement && el.parentElement !== host ? el.parentElement : el;
		}
		var controls = Array.from(host.querySelectorAll('select,input,textarea,[data-source],[data-cinterui-source]'));
		var rowsByParent = new Map();
		controls.forEach(function (el) {
			var row = rowFor(el);
			if (!row || row === host || !row.parentElement) return;
			var text = [el.id, el.name, el.getAttribute && el.getAttribute('data-source'), el.getAttribute && el.getAttribute('data-cinterui-source'), el.getAttribute && el.getAttribute('aria-label'), row.textContent].join('\n');
			var kind = kindForText(text);
			if (!kind) return;
			var parent = row.parentElement;
			if (!rowsByParent.has(parent)) rowsByParent.set(parent, []);
			if (!row.__identifireOrderKind) row.__identifireOrderKind = kind;
			var arr = rowsByParent.get(parent);
			if (arr.indexOf(row) < 0) arr.push(row);
		});
		var order = { card_names: 10, publishers: 20, year: 30, set_names: 40, uci: 90 };
		rowsByParent.forEach(function (rows, parent) {
			rows.sort(function (a, b) { return (order[a.__identifireOrderKind] || 80) - (order[b.__identifireOrderKind] || 80); });
			rows.forEach(function (row) { try { parent.appendChild(row); } catch (_) { } });
		});
	},

	HydrateIdentifireSelectorControls: function (host, values) {
		// Keep the real PanelRenderer popups synchronized after any downstream
		// template payload hydration.  Do not inject extra controls or touch Universe.
		if (!host) return false;
		var current = this._identifireSelectorCurrentLabels || {};
		var labels = this._identifireSelectorLabels || {};
		var self = this;
		function setSelectForSource(sourceId, label) {
			sourceId = self.NormalizeIdentifireSelectorSource ? self.NormalizeIdentifireSelectorSource(sourceId) : String(sourceId || '');
			if (!sourceId || !label) return;
			var selects = Array.prototype.slice.call(host.querySelectorAll('select'));
			selects.forEach(function (sel) {
				var src = sel.getAttribute('data-source') || sel.getAttribute('data-cinterui-source') || '';
				if (!src) {
					var text = [sel.id, sel.name, sel.closest && sel.closest('.form-group') ? sel.closest('.form-group').textContent : ''].join(' ').toLowerCase();
					if (/card[_\s-]*name|cardnames|card_names|\bname\b|names/.test(text)) src = 'card_names';
					else if (/set[_\s-]*name|set_names|setname|sets|\bset\b/.test(text)) src = 'set_names';
					else if (/year/.test(text)) src = 'year';
					else if (/publisher|type_names|registry_types|\btype\b/.test(text)) src = 'publishers';
				}
				src = self.NormalizeIdentifireSelectorSource ? self.NormalizeIdentifireSelectorSource(src) : String(src || '');
				if (src !== sourceId) return;
				if (!sel.options || !sel.options.length) {
					var list = Array.isArray(labels[sourceId]) ? labels[sourceId] : [];
					for (var i = 0; i < list.length; i++) {
						var opt = document.createElement('option');
						opt.value = String(list[i]);
						opt.textContent = String(list[i]);
						sel.appendChild(opt);
					}
				}
				sel.value = String(label);
				if (values && sel.id) values[sel.id] = String(label);
				if (self.panelRenderer && self.panelRenderer.values && sel.id) self.panelRenderer.values[sel.id] = String(label);
			});
		}
		setSelectForSource('card_names', current.card_names);
		setSelectForSource('set_names', current.set_names);
		setSelectForSource('year', current.year);
		setSelectForSource('publishers', current.publishers);
		return true;
	},

	ApplyIdentifirePanelControlValues: function (panelJson, values) {
		values = values || {};
		var current = this._identifireSelectorCurrentLabels || {};
		var selectorLabels = this._identifireSelectorLabels || {};
		try {
			panelJson.cinterui = panelJson.cinterui || {};
			panelJson.cinterui.sources = panelJson.cinterui.sources || {};
			['card_names', 'set_names', 'year', 'publishers'].forEach(function (src) {
				if (Array.isArray(selectorLabels[src])) panelJson.cinterui.sources[src] = selectorLabels[src].slice();
			});
		} catch (_) { }
		var self = this;
		function selectorSourceFor(ctrl) {
			var semanticText = [ctrl && ctrl.id, ctrl && ctrl.name, ctrl && ctrl.key, ctrl && ctrl.label, ctrl && ctrl.title, ctrl && ctrl.text].join(' ').toLowerCase();
			if (/set[_\s-]*name|set_names|setname|sets|\bset\b/.test(semanticText)) return 'set_names';
			if (/year/.test(semanticText)) return 'year';
			if (/publisher|type_names|registry_types|\btype\b/.test(semanticText)) return 'publishers';
			if (/card[_\s-]*name|cardnames|card_names|\bname\b|names/.test(semanticText)) return 'card_names';
			var src = ctrl && ctrl.source ? String(ctrl.source) : '';
			if (src && self.NormalizeIdentifireSelectorSource) return self.NormalizeIdentifireSelectorSource(src);
			var text = [ctrl && ctrl.id, ctrl && ctrl.name, ctrl && ctrl.type, ctrl && ctrl.controlType, ctrl && ctrl.kind, ctrl && ctrl.label, ctrl && ctrl.title, ctrl && ctrl.source].join(' ').toLowerCase();
			if (/set[_\s-]*name|set_names|setname|sets|\bset\b/.test(text)) return 'set_names';
			if (/year/.test(text)) return 'year';
			if (/publisher|type_names|registry_types|\btype\b/.test(text)) return 'publishers';
			if (/card[_\s-]*name|cardnames|card_names|\bname\b|names/.test(text)) return 'card_names';
			return '';
		}
		var sections = ((((panelJson || {}).cinterui || {}).panel || {}).sections || []);
		for (var s = 0; s < sections.length; s++) {
			var ctrls = Array.isArray(sections[s] && sections[s].controls) ? sections[s].controls : [];
			for (var i = 0; i < ctrls.length; i++) {
				var c = ctrls[i] || {};
				var id = String(c.id || '');
				if (!id) continue;
				var target = c.identifireSearchTarget || (this.GetIdentifireSearchTargetSource ? this.GetIdentifireSearchTargetSource(c) : '');
				if (target) {
					this._identifireSelectorSearchQueries = this._identifireSelectorSearchQueries || {};
					var hasOCRNames = target === 'card_names' && Array.isArray(this._identifireOCRCandidateUCIs) && this._identifireOCRCandidateUCIs.length > 0;
					if (hasOCRNames && current.card_names) {
						// Show the OCR-found/selected name in the search box, but do not run
						// a registry search.  The Name popup is already populated from OCR
						// candidates in confidence order.
						values[id] = current.card_names;
					} else {
						if (!this._identifireSelectorSearchQueries[target] && target === 'card_names') this._identifireSelectorSearchQueries[target] = 'Dragon';
						values[id] = this._identifireSelectorSearchQueries[target] || '';
					}
					continue;
				}
				var src = selectorSourceFor(c);
				if (src && current[src]) values[id] = current[src];
			}
		}
		return values;
	},

	RenderTemplatePropertiesPanel: function (recognition) {
		var host = this.MountTemplatePropertiesPanel();
		if (!host || !this.panelRenderer) return Promise.resolve(false);
		var plugin = this.GetCurrentIdentifirePlugin ? (this.GetCurrentIdentifirePlugin() || {}) : {};
		var templateName = this.GetIdentifireTemplateName();
		var requestId = ++this._panelRenderRequestId;
		var title = document.querySelector('[data-identifire-template-properties-title]');
		if (title) title.textContent = templateName ? ('Template Properties — ' + templateName) : 'Template Properties';
		if (!templateName || !this.gCinter || typeof this.gCinter.GetTemplateJsonForCard !== 'function') {
			this.SetTemplatePropertiesEmpty('No template properties available for this scan mode.');
			return Promise.resolve(false);
		}
		var publisher = String(plugin.publisher_code || '').toUpperCase();
		if (publisher && this.FirstRegistryUCIForPublisher && !this.FirstRegistryUCIForPublisher(publisher)) {
			this.SetTemplatePropertiesEmpty('Loading registry data…');
			this.WaitForIdentifireRegistryReady && this.WaitForIdentifireRegistryReady(publisher, { reason: 'Identifire properties need registry data' });
			return Promise.resolve(false);
		}
		var selectorState = this.BuildIdentifireUniverseSources ? this.BuildIdentifireUniverseSources(recognition || this.currentRecognitionResult || {}) : null;
		var selectorUci = selectorState && selectorState.selectedUci ? String(selectorState.selectedUci) : '';
		var currentUci = String(((recognition || this.currentRecognitionResult || {}).uci) || '');
		// Name-primary browsing/search should always select a real registry card so
		// all dependent popups, rendered labels, QR code, and phone-load URL move
		// together.  Do this without recursively re-rendering the panel.
		if (selectorUci && selectorUci !== currentUci && this.BuildRecognitionResultForRegistryUCI && !(this.gCinter.IsHostedBrowser?.() && this.lastImageData && !currentUci)) {
			var selectedRecognition = this.BuildRecognitionResultForRegistryUCI(selectorUci);
			if (selectedRecognition && selectedRecognition.uci) {
				var priorCandidates = Array.isArray(this.currentRecognitionCandidates) ? this.currentRecognitionCandidates.slice() : [];
				var priorOCRUCIs = Array.isArray(this._identifireOCRCandidateUCIs) ? this._identifireOCRCandidateUCIs.slice() : [];
				var hasScanImageContextForAutoSelect = !!(this.lastImageData && (this.lastImageData.croppedFile || this.lastImageData.file || this.lastImageData.blob || this.lastImageData.image || this.lastImageData.source));
				var keepOCRCandidateContextForAutoSelect = priorOCRUCIs.length > 0 || (hasScanImageContextForAutoSelect && priorCandidates.length > 1);
				recognition = selectedRecognition;
				this.currentRecognitionResult = selectedRecognition;
				this.currentRecognitionCandidates = (keepOCRCandidateContextForAutoSelect && priorCandidates.length) ? priorCandidates : [selectedRecognition];
				if (keepOCRCandidateContextForAutoSelect && priorOCRUCIs.length) this._identifireOCRCandidateUCIs = priorOCRUCIs;
				try { this.gCinter.SetCurrentRegistryCard && this.gCinter.SetCurrentRegistryCard(selectedRecognition.uci); } catch (_) { }
				try { this.RenderRegistryPreview && this.RenderRegistryPreview(selectedRecognition, this.GetCroppedImageSourceForRender(this.lastImageData) || this.GetRawImageSourceForRender(this.lastImageData)); } catch (e) { console.warn('[Identifire] auto-selected registry preview failed', e); }
				selectorState = this.BuildIdentifireUniverseSources ? this.BuildIdentifireUniverseSources(selectedRecognition) : selectorState;
			}
		}
		var self = this;
		return this.gCinter.GetTemplateJsonForCard(null, templateName).then(function (templateJson) {
			if (requestId !== self._panelRenderRequestId) return false;
			if (!templateJson || !templateJson.cinterui || !templateJson.cinterui.panel) {
				self.SetTemplatePropertiesEmpty('Template has no generated properties panel.');
				return false;
			}
			var panelJson = self.BuildIdentifirePanelTemplateJson(templateJson);
			var sections = (((panelJson || {}).cinterui || {}).panel || {}).sections || [];
			if (!sections.length) {
				self.SetTemplatePropertiesEmpty('Template has no editable identity properties.');
				return false;
			}
			var values = self.BuildIdentifirePanelValues(recognition || self.currentRecognitionResult || {});
			Object.assign(values, self._identifirePanelValues || {});
			if (self.dataBinder) {
				self.dataBinder.setPayload(values);
				self.dataBinder.setSchema(panelJson);
				var resolved = self.gCinter && self.gCinter.controlCardIO && self.gCinter.controlCardIO.BuildPanelValuesForTemplate ? self.gCinter.controlCardIO.BuildPanelValuesForTemplate(panelJson, values, self.dataBinder) : {};
				Object.assign(values, resolved || {});
			}
			if (self.ApplyIdentifirePanelControlValues) self.ApplyIdentifirePanelControlValues(panelJson, values);
			self.panelRenderer.setHost(host);
			self.panelRenderer.setValues(values);
			if (typeof self.panelRenderer.hydrateDefaults === 'function') self.panelRenderer.hydrateDefaults(panelJson);
			self.panelRenderer.setSchema(panelJson);
			self.panelRenderer.render();
			if (self.gCinter && self.gCinter.controlCardIO && typeof self.gCinter.controlCardIO.HydrateRenderedControlsFromPayload === 'function') {
				self.gCinter.controlCardIO.HydrateRenderedControlsFromPayload(host, values, self.panelRenderer, self.dataBinder);
			}
			self.HydrateIdentifireSelectorControls && self.HydrateIdentifireSelectorControls(host, values);
			return true;
		}).catch(function (error) {
			console.warn('[Identifire] template properties render failed', templateName, error);
			self.SetTemplatePropertiesEmpty('Template properties failed to load: ' + (error.message || error));
			return false;
		});
	},

	EnsureIdentifirePanelDOM: function () {
		var root = document.querySelector('[data-identifire-panel-root]');
		if (!root) return null;
		if (!root.__identifireBuilt) {
			root.__identifireBuilt = true;
			root.innerHTML = '';

			var title = document.createElement('div');
			title.className = 'panel-label';
			title.textContent = 'Identifire';
			root.appendChild(title);

			var picker = document.createElement('select');
			picker.setAttribute('data-identifire-plugin-picker', '');
			picker.className = 'pi-select identifire-plugin-picker';
			picker.setAttribute('aria-label', 'Identifire card game');
			picker.style.cssText = 'width:100%;box-sizing:border-box;text-align:center;text-align-last:center;margin:8px 0 10px 0;';
			root.appendChild(picker);

			var refWrap = document.createElement('div');
			refWrap.className = 'identifire-registry-reference';
			refWrap.setAttribute('data-identifire-registry-reference', '');
			refWrap.style.cssText = 'width:100%;display:flex;justify-content:center;align-items:center;margin:4px 0 10px 0;';
			var refImg = document.createElement('img');
			refImg.setAttribute('data-identifire-registry-reference-image', '');
			refImg.className = 'identifire-registry-reference__image';
			refImg.style.cssText = 'max-width:258px;max-height:360px;width:auto;height:auto;object-fit:contain;border-radius:8px;';
			refImg.alt = 'Registry reference image';
			refImg.src = this.GetFallbackArtworkPlaceholderSource(this.registryTemplateName || (this.GetIdentifireTemplateName && this.GetIdentifireTemplateName()) || '');
			refWrap.appendChild(refImg);
			root.appendChild(refWrap);

			var propsLabel = document.createElement('div');
			propsLabel.className = 'panel-group-label';
			propsLabel.textContent = 'Properties';
			root.appendChild(propsLabel);

			var props = document.createElement('div');
			props.id = 'identifire-template-properties';
			props.setAttribute('data-identifire-template-properties', '');
			props.className = 'identifire-template-properties';
			root.appendChild(props);
		}
		return root;
	},

	BindIdentifireControls: function () {
		this.EnsureIdentifirePanelDOM && this.EnsureIdentifirePanelDOM();
		var picker = document.querySelector('[data-identifire-plugin-picker]');
		if (picker && !picker.__identifirePluginPickerBound) {
			picker.__identifirePluginPickerBound = true;
			picker.addEventListener('change', (evt) => {
				var pluginId = evt && evt.target ? evt.target.value : '';
				this.SetIdentifireMode(pluginId, { loadRegistry: true, selectDefault: true, forceRegistry: false });
			});
		}
	},
	PopulateIdentifirePluginPicker: function () {
		this.EnsureIdentifirePanelDOM && this.EnsureIdentifirePanelDOM();
		var picker = document.querySelector('[data-identifire-plugin-picker]');
		if (!picker) return;
		var self = this;
		var plugins = this.GetInstalledIdentifirePlugins ? this.GetInstalledIdentifirePlugins() : [];
		if (!Array.isArray(plugins) || !plugins.length) plugins = [];
		var selected = (this.GetCurrentIdentifirePlugin() || {}).plugin_id || '';
		if (selected && this.gCinter && typeof this.gCinter.IsIdentifirePluginInstalled === 'function' && !this.gCinter.IsIdentifireRecognizerAvailable(selected)) selected = '';
		if (!selected && plugins[0] && plugins[0].plugin_id && this.gCinter && typeof this.gCinter.SetCurrentIdentifirePlugin === 'function') {
			this.currentIdentifirePlugin = this.gCinter.SetCurrentIdentifirePlugin(plugins[0].plugin_id);
			selected = (this.currentIdentifirePlugin || {}).plugin_id || '';
		}
		picker.innerHTML = '';
		picker.disabled = !plugins.length;
		if (!plugins.length) {
			var empty = document.createElement('option');
			empty.textContent = 'No installed recognizers';
			picker.appendChild(empty);
		}
		for (var i = 0; i < plugins.length; i++) {
			var plugin = plugins[i] || {};
			var opt = document.createElement('option');
			opt.value = String(plugin.plugin_id || plugin.id || '');
			opt.textContent = String(plugin.card_game_name || plugin.display_name || opt.value);
			if (opt.value === selected) opt.selected = true;
			picker.appendChild(opt);
		}
	},
	UpdateIdentifireModeUI: function () {
		var plugin = this.GetCurrentIdentifirePlugin() || {};
		var picker = document.querySelector('[data-identifire-plugin-picker]');
		if (picker && plugin.plugin_id && picker.value !== plugin.plugin_id) picker.value = plugin.plugin_id;
		var status = document.querySelector('[data-identifire-mode-status]');
		if (status) status.textContent = '';
		this.UpdateRegistryReferenceImage && this.UpdateRegistryReferenceImage(this.currentRecognitionResult || null);
	},
	HandleEvent: function (cinter, e) {
		if (e == null)
			return;
		if (e.type == "enter") {
			if (this.gCinter.IsHostedBrowser?.()) {
				const root = document.getElementById('identifire-panel-1');
				this.lastImageData = null;
				this.currentRecognitionResult = null;
				this.currentRecognitionCandidates = [];
				this._identifireOCRCandidateUCIs = [];
				const exportArena = root?.querySelector('.export-arena');
				if (exportArena) { exportArena.inert = true; exportArena.setAttribute('aria-disabled','true'); exportArena.title='Local Collection saves require Terminal'; }
				this.EnsureIdentifirePanelDOM();
			}
			var enterToken = this._workspaceEnterToken = (this._workspaceEnterToken || 0) + 1;
			this.bindCanvasHandlers();
			this.gCinter.gUCIMode = "view"
			this.instacardViewerL = null
			this.instacardViewerR = null
			var self = this
			const initialize = callback => this.gCinter.IsHostedBrowser?.() ? this.EnsureViewersReady().then(callback) : this.InitializeViewers(callback);
			initialize(() => {
				if (self._workspaceEnterToken !== enterToken) return;
				if (self.gCinter.IsHostedBrowser?.()) {
					Promise.resolve(self.FillOptions()).then(()=>{
						if (self._workspaceEnterToken === enterToken && !self.lastImageData) self.UpdateViewers(null, '', self.currentRecognitionResult || null);
					}).catch(error=>self.gCinter.UpdateStatusBar('Identifire: '+error.message,{state:'error'}));
				} else {
					self.FillOptions();
					self.UpdateViewers(null, '', self.currentRecognitionResult || null);
				}
			});
		} else if (e.type == "exit") {
			if (this._identifireRegistryRefreshTimer) clearTimeout(this._identifireRegistryRefreshTimer);
			this._panelRenderRequestId++;
			this._browserScanEpoch = (this._browserScanEpoch || 0) + 1;
			this._registryPreviewToken = (this._registryPreviewToken || 0) + 1;
			this._workspaceEnterToken = (this._workspaceEnterToken || 0) + 1;
			this._identifireModeSwitchToken = (this._identifireModeSwitchToken || 0) + 1;
			this.unbindCanvasHandlers();
			if (this.instacardViewerL && typeof this.instacardViewerL.destroy === "function") this.instacardViewerL.destroy();
			else if (this.instacardViewerL && typeof this.instacardViewerL.UnloadScene === "function") this.instacardViewerL.UnloadScene();
			if (this.instacardViewerR && typeof this.instacardViewerR.destroy === "function") this.instacardViewerR.destroy();
			else if (this.instacardViewerR && typeof this.instacardViewerR.UnloadScene === "function") this.instacardViewerR.UnloadScene();
			this.instacardViewerL = null;
			this.instacardViewerR = null;
		}
		return false;
	},

	GetIdentifirePluginForAction: function (action) {
		action = String(action || '').trim();
		if (!action) return null;
		var plugins = this.GetInstalledIdentifirePlugins ? this.GetInstalledIdentifirePlugins() : [];
		for (var i = 0; i < plugins.length; i++) {
			var plugin = plugins[i] || {};
			var actions = [];
			if (plugin.scan_action) actions.push(plugin.scan_action);
			if (Array.isArray(plugin.scan_actions)) actions = actions.concat(plugin.scan_actions);
			for (var a = 0; a < actions.length; a++) if (String(actions[a] || '').trim() === action) return plugin;
		}
		return null;
	},

	HandleCommand: function (commandDict) {
		commandDict = commandDict || {};
		var action = commandDict.dataset && commandDict.dataset.action ? String(commandDict.dataset.action) : String(commandDict.action || commandDict.name || "");
		var actionPlugin = this.GetIdentifirePluginForAction && this.GetIdentifirePluginForAction(action);
		if (actionPlugin) { this.SetIdentifireMode(actionPlugin.plugin_id || actionPlugin.id, { loadRegistry: true, selectDefault: true }); return false; }
		if (action === "identifire-identify-card") { if (this.lastImageData && this.gCinter.IsHostedBrowser?.()) { this.RunBrowserScan(this.lastImageData); return false; } if (this.lastImageData) { this.RecognizeCurrentImage(this.lastImageData, { sourceResult: this.lastSourceImportResult, render: true }); } else if (this.gCinter && this.gCinter.UpdateStatusBar) { this.gCinter.UpdateStatusBar('Drop or select a card image first.', { origin: 'Identifire.Recognize', state: 'info' }); } return false; }
		if (action === "identifire-save-source-card") { return this.SaveSourceCardToCollection(); }
		if (action === "identifire-save-identified-card") { return this.SaveIdentifiedCardToCollection(); }
		if (action === "identifire-save-both") { this.SaveSourceCardToCollection(); return this.SaveIdentifiedCardToCollection(); }
		if (commandDict && (commandDict.name === "export-arena-button")) {
			return this.exportMTGChecklist(commandDict);
		} else if (commandDict.name == "style") {
			// return this.UpdateStylePrompt(commandDict)
		}
		return false;
	},

	SaveSourceCardToCollection: function () {
		if (this.gCinter.IsHostedBrowser?.()) { this.gCinter.UpdateStatusBar('Local Collection saves require Terminal.'); return false; }
		if (this.lastSourceImportResult && this.lastSourceImportResult.ok !== false) {
			var uci = this.lastSourceImportResult.uci || this.lastSourceImportResult.base || '';
			if (this.gCinter && this.gCinter.UpdateStatusBar) this.gCinter.UpdateStatusBar('Source card is already saved' + (uci ? (': ' + uci) : '') + '.', { origin: 'Identifire.Save', state: 'success' });
			return false;
		}
		if (this.gCinter && this.gCinter.UpdateStatusBar) this.gCinter.UpdateStatusBar('Drop a card image first; the cropped SRCI source card will be saved automatically.', { origin: 'Identifire.Save', state: 'info' });
		return false;
	},
	SaveIdentifiedCardToCollection: function () {
		if (this.gCinter.IsHostedBrowser?.()) { this.gCinter.UpdateStatusBar('Local Collection saves require Terminal.'); return false; }
		var self = this;
		var plugin = this.GetCurrentIdentifirePlugin ? this.GetCurrentIdentifirePlugin() : null;
		if (!plugin) {
			if (this.gCinter && this.gCinter.UpdateStatusBar) this.gCinter.UpdateStatusBar('Choose a Card Type before saving.', { origin: 'Identifire.Save', state: 'error' });
			return false;
		}
		var finish = function (recognition) {
			return self.CreateAndSaveIdentifiedRegistryCard(recognition || self.currentRecognitionResult);
		};
		if (this.currentRecognitionResult && this.currentRecognitionResult.uci) {
			finish(this.currentRecognitionResult);
		} else if (this.lastImageData) {
			this.RecognizeCurrentImage(this.lastImageData, { sourceResult: this.lastSourceImportResult, render: true }).then(finish);
		} else {
			if (this.gCinter && this.gCinter.UpdateStatusBar) this.gCinter.UpdateStatusBar('Drop or select a card image first.', { origin: 'Identifire.Save', state: 'info' });
		}
		return false;
	},

	exportMTGChecklist: function (commandDict) {
		console.log("exportMTGChecklist" + JSON.stringify(commandDict))
		CinterBridge.SimpleTextInputDialog({
			title: "Export",
			message: "Enter filename:",
			defaultValue: "ArenaChecklist.csv"
		}).then((res) => {
			if (res.ok) console.log("name:", res.value);
			else console.log("cancelled");
			if (res.ok) {
				alert("Exporting: " + confirm(res.value));
			}
		});




	},
	bindCanvasHandlers: function () {
		if (this.loadListenerAttached) return;

		this.scannedCanvas = document.querySelector('[data-rendercanvas-scannedcard]');
		this.ucRegCanvas = document.querySelector('[data-rendercanvas-ucregcard]');
		if (!this.ucRegPlaceholderSrc && this.ucRegCanvas?.dataset?.placeholderSrc) {
			this.ucRegPlaceholderSrc = this.ucRegCanvas.dataset.placeholderSrc;
		}

		if (this.ucRegPlaceholderSrc) {
			this.drawImageToCanvas(this.ucRegCanvas, this.ucRegPlaceholderSrc);
		}

		document.addEventListener('dropuploader:load-card', this.handleLoadRequest);
		if (!this._boundSourceCardReadyHandler) {
			this._boundSourceCardReadyHandler = (event) => {
				var detail = event && event.detail ? event.detail : {};
				if (detail && detail.ok !== false) {
					this.lastSourceImportResult = detail;
					this.UpdateIdentifireModeUI && this.UpdateIdentifireModeUI();
				}
			};
		}
		document.addEventListener('identifire:source-card-ready', this._boundSourceCardReadyHandler);

		this.loadListenerAttached = true;
	},
	unbindCanvasHandlers: function () {
		if (!this.loadListenerAttached) return;
		document.removeEventListener('dropuploader:load-card', this.handleLoadRequest);
		if (this._boundSourceCardReadyHandler) document.removeEventListener('identifire:source-card-ready', this._boundSourceCardReadyHandler);
		this.loadListenerAttached = false;
	},
	DataUrlToBlob: function (dataUrl) {
		var match = /^data:([^;]+);base64,(.*)$/.exec(String(dataUrl || ""));
		if (!match) return null;

		var mime = match[1] || "image/jpeg";
		var binary = atob(match[2] || "");
		var bytes = new Uint8Array(binary.length);
		for (var i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		return new Blob([bytes], { type: mime });
	},
	BuildImportCardMetadata: function (imageData, uciString) {
		imageData = imageData || {};
		var fileInfo = imageData.file_info || {};
		var fileName = String(fileInfo.name || fileInfo.fileName || fileInfo.file_name || "Imported Image");
		var baseTitle = fileName.replace(/\.[^.]+$/, "") || "Imported Image";
		var templateName = "SOURCE-Timestamp";

		return {
			uci: uciString || "",
			source_uci: uciString || "",
			save_intent: "new-card",
			template_name: templateName,
			template: templateName,
			template_id: templateName,
			card_type: "import-card",
			cardType: "import-card",
			card_category: "Import",
			cardCategory: "Import",
			card_title: baseTitle,
			title: baseTitle,
			description: "Imported from Identifire image well",
			prompt_text: "Imported from Identifire image well",
			source_image_name: fileName,
			source_file_name: fileName,
			recognized_text: String(imageData.text || ""),
			identifire_source: "image-well",
			identifire_scan_template: templateName
		};
	},
	BuildSavedCardURL: function (savedPath) {
		var path = String(savedPath || "").trim();
		if (!path) return "";
		if (/^https?:\/\//i.test(path)) return path;

		path = path.replace(/\\/g, "/");
		var marker = "/CinterForge/";
		var idx = path.indexOf(marker);
		if (idx >= 0) {
			path = path.substring(idx + marker.length);
		}
		path = path.replace(/^\/+/, "");
		if (path.indexOf("Cards/") !== 0) return "";

		return this.viewerServiceBase.replace(/\/+$/, "") + "/user?/" + path.split("/").map(function (part) {
			return encodeURIComponent(part);
		}).join("/");
	},
	LoadSavedImportCard: function (result, fallbackMetadata, callback) {
		var self = this;
		var url = this.BuildSavedCardURL(result && result.savedPath);
		if (!url || !this.gCinter || typeof this.gCinter.DownloadCard !== "function" || typeof this.gCinter.LoadCinterCardFromMemory !== "function") {
			if (callback) callback(null);
			return;
		}

		this.gCinter.DownloadCard(url, null, function (cbData, dataURL, img, file) {
			if (!img || !file) {
				if (callback) callback(null);
				return;
			}

			self.gCinter.LoadCinterCardFromMemory(img, file, function (cardData) {
				cardData = cardData || {};
				cardData.metadata = Object.assign({}, fallbackMetadata || {}, cardData.metadata || {});
				cardData.metadata.template_name = "SOURCE-Timestamp";
				cardData.metadata.template = cardData.metadata.template_name;
				cardData.metadata.template_id = cardData.metadata.template_name;
				cardData.metadata.templateId = cardData.metadata.template_name;
				cardData.metadata.cf_card_type = "import-card";
				cardData.metadata.card_category = "Import";
				cardData.template_name = cardData.metadata.template_name;
				cardData.cf_card_type = "import-card";
				cardData.card_category = "Import";
				cardData.card_image_url = url;
				cardData.card_image_data_url = dataURL || cardData.card_image_data_url || "";
				try { cardData.json_string = JSON.stringify(cardData.metadata || {}); } catch (_) { }

				self.gCinter.gCurrentControlCard = cardData;
				self.gCinter.gCurrentTemplateName = "SOURCE-Timestamp";
				try {
					var uciString = String((result && result.uci) || cardData.metadata.uci || "").trim();
					if (uciString) self.gCinter.gCurrentControlCardUCI = new UCI(uciString);
				} catch (_) { }

				try {
					document.dispatchEvent(new CustomEvent("identifire:import-card-loaded", {
						detail: { result: result, card: cardData, url: url }
					}));
				} catch (_) { }

				if (callback) callback(cardData);
			});
		});
	},
	CreateAndLoadImportCardFromImageData: function (imageData, uciString) {
		var self = this;
		if (!imageData || !imageData.file) return Promise.resolve(null);
		if (!this.gCinter || typeof this.gCinter.CreateCardFromImageAndMetadataAsync !== "function") {
			console.warn("IdentifireWorkspace: Cinter.CreateCardFromImageAndMetadataAsync is unavailable.");
			return Promise.resolve(null);
		}

		var sourceBlob = imageData.file instanceof Blob ? imageData.file : this.DataUrlToBlob(imageData.file);
		if (!(sourceBlob instanceof Blob) || !sourceBlob.size) {
			console.warn("IdentifireWorkspace: image well selection did not produce a usable image blob.");
			return Promise.resolve(null);
		}

		var imageKey = String(imageData.file_info && imageData.file_info.name || "") + ":" + String(sourceBlob.size || 0) + ":" + String(uciString || "");
		var now = Date.now();
		if (this._activeImportCardCreateKey === imageKey || (this._lastImportCardCreateKey === imageKey && now - (this._lastImportCardCreateAt || 0) < 5000)) {
			return this._lastImportCardPromise || Promise.resolve(null);
		}
		this._activeImportCardCreateKey = imageKey;
		this._lastImportCardCreateKey = imageKey;
		this._lastImportCardCreateAt = now;

		var metadata = this.BuildImportCardMetadata(imageData, uciString);
		var request = this.gCinter.CreateCardFromImageAndMetadataAsync({
			cardBlob: sourceBlob,
			templateName: "SOURCE-Timestamp",
			metadata: metadata,
			cardCategory: "Import",
			saveIntent: "new-card",
			renderTemplate: true,
			requireRenderedTemplate: false,
			renderTimeoutMs: 15000
		}).then(function (result) {
			if (!result || result.ok === false) return result || null;

			return new Promise(function (resolve) {
				self.LoadSavedImportCard(result, result.metadata || metadata, function (cardData) {
					console.log("IdentifireWorkspace: IMPORT card created", result);
					try {
						document.dispatchEvent(new CustomEvent("identifire:import-card-created", {
							detail: { result: result, card: cardData, imageData: imageData }
						}));
					} catch (_) { }
					resolve(result);
				});
			});
		}).catch(function (e) {
			console.error("IdentifireWorkspace: IMPORT card creation failed", e);
			return null;
		}).finally(function () {
			if (self._activeImportCardCreateKey === imageKey) self._activeImportCardCreateKey = "";
		});

		this._lastImportCardPromise = request;
		return request;
	},
	IsLikelyCardBackImageData: function (imageData) {
		var text = String((imageData && imageData.text) || '').toLowerCase();
		var words = imageData && Array.isArray(imageData.words) ? imageData.words : [];
		if (!text && words.length) text = words.map(function (w) { return String((w && (w.text || w.word || w.value)) || ''); }).join('\n').toLowerCase();
		var compact = text.replace(/[^a-z0-9]+/g, ' ');
		var hasBackBrand = compact.indexOf('magic') >= 0 || compact.indexOf('deckmaster') >= 0 || compact.indexOf('pokemon') >= 0 || compact.indexOf('pokémon') >= 0 || compact.indexOf('yu gi oh') >= 0 || compact.indexOf('yugioh') >= 0;
		if (!hasBackBrand) return false;
		var count = compact.split(/\s+/).filter(Boolean).length;
		return count <= 12 || compact.indexOf('deckmaster') >= 0 || compact.indexOf('trading card game') >= 0;
	},

	ExtractArtworkBlobFromCinterCardDataUrl: function (dataUrl) {
		var self = this;
		return new Promise(function (resolve) {
			try {
				var blob = self.DataUrlToBlob(dataUrl);
				if (!(blob instanceof Blob) || !blob.size) { resolve(null); return; }
				var objectUrl = URL.createObjectURL(blob);
				var img = new Image();
				img.onload = function () {
					var done = function (value) { try { URL.revokeObjectURL(objectUrl); } catch (_) { } resolve(value || null); };
					try {
						var io = self.gCinter && (self.gCinter.controlCardIO || self.gCinter);
						var loader = io && typeof io.LoadCinterCardFromMemory === 'function' ? io.LoadCinterCardFromMemory.bind(io) : null;
						if (!loader) { done(null); return; }
						loader(img, blob, function (cardData) {
							try {
								if (cardData && cardData.art_original instanceof Blob && cardData.art_original.size) { done(cardData.art_original); return; }
								if (cardData && cardData.card_image_blob instanceof Blob && cardData.card_image_blob.size) { done(cardData.card_image_blob); return; }
							} catch (_) { }
							done(null);
						});
					} catch (e) { done(null); }
				};
				img.onerror = function () { try { URL.revokeObjectURL(objectUrl); } catch (_) { } resolve(null); };
				img.src = objectUrl;
			} catch (_) { resolve(null); }
		});
	},

	handleLoadRequest: function (event) {
		if (!event || !event.detail) return;
		const dataUrl = event.detail.dataUrl || event.detail.dataURL || event.detail.url || event.detail.src || "";
		if (!dataUrl) return;

		var fileDetail = event.detail.file || {};
		var fileName = fileDetail.name || fileDetail.fileName || event.detail.name || event.detail.fileName || event.detail.file_name || event.detail.itemId || "";
		var imageData = this.gCinter.importedImages[fileName];
		if (!imageData && event.detail.name) imageData = this.gCinter.importedImages[event.detail.name];
		if (!imageData && event.detail.fileName) imageData = this.gCinter.importedImages[event.detail.fileName];
		if (!imageData) {
			imageData = {
				file_info: { name: fileName || "Imported Image" },
				file: event.detail.file instanceof Blob ? event.detail.file : dataUrl,
				originalDataUrl: event.detail.originalDataUrl || event.detail.original_source_image_uri || dataUrl,
				ocrImageDataUrl: event.detail.ocrDataUrl || event.detail.ocr_image_uri || '',
				text: event.detail.text || event.detail.ocr_text || "",
				words: event.detail.words || event.detail.ocr_words || [],
				lines: event.detail.lines || event.detail.ocr_lines || [],
				paragraphs: event.detail.paragraphs || event.detail.ocr_paragraphs || []
			};
			this.gCinter.importedImages[imageData.file_info.name] = imageData;
		}

		imageData.file = (event.detail.file instanceof Blob) ? event.detail.file : (imageData.file || dataUrl);
		imageData.originalDataUrl = event.detail.originalDataUrl || event.detail.original_source_image_uri || imageData.originalDataUrl || dataUrl;
		imageData.ocrImageDataUrl = event.detail.ocrDataUrl || event.detail.ocr_image_uri || imageData.ocrImageDataUrl || '';
		imageData.file_info = imageData.file_info || {};
		imageData.file_info.name = imageData.file_info.name || fileName || "Imported Image";

		// Optional 2D preview if present in DOM
		const previewImg = document.querySelector('#scannedCardImage');
		if (previewImg) {
			previewImg.src = dataUrl;
			previewImg.alt = event.detail.itemId || imageData.file_info.name || 'scanned-image';
		}

		var self = this;
		if (this.gCinter.IsHostedBrowser?.()) {
			if (!event.detail.component?.closest('#identifire-panel-1')) return;
			imageData.originalFile = imageData.originalFile || imageData.file;
			this.RunBrowserScan(imageData);
			return;
		}
		var finishLoad = function () {
			imageData.is_card_back = self.IsLikelyCardBackImageData ? self.IsLikelyCardBackImageData(imageData) : false;
			self.lastImageData = imageData;
			if (imageData.file instanceof Blob && self.gCinter && typeof self.gCinter.CropImageBlobToCardAspectAsync === 'function' && !imageData.croppedFile) {
				self.gCinter.CropImageBlobToCardAspectAsync(imageData.file, { aspect: 2.5 / 3.5, maxHeight: 1400, detectCard: true, textBoxes: imageData.words || [], lines: imageData.lines || [], paragraphs: imageData.paragraphs || [], ocrText: imageData.text || '', preserveOriginal: imageData.is_card_back === true, fillStyle: self.GetIdentifirePublisherBorderFillStyle ? self.GetIdentifirePublisherBorderFillStyle() : '#050505', outerBorderPixels: 20 }).then(function (croppedBlob) {
					if (croppedBlob instanceof Blob && croppedBlob.size) imageData.croppedFile = croppedBlob;
					self.RenderSourcePreview && self.RenderSourcePreview(imageData);
				});
			} else {
				self.RenderSourcePreview && self.RenderSourcePreview(imageData);
			}
			if (imageData.is_card_back === true) {
				self.currentRecognitionResult = null;
				self.currentRecognitionCandidates = [];
				self.RenderRegistryPreview && self.RenderRegistryPreview(null, self.GetImageSourceForRender(imageData));
			} else {
				self.RecognizeCurrentImage(imageData, { sourceResult: self.lastSourceImportResult, render: true });
			}
		};
		if (typeof dataUrl === 'string' && dataUrl.indexOf('data:image/') === 0 && this.ExtractArtworkBlobFromCinterCardDataUrl) {
			this.ExtractArtworkBlobFromCinterCardDataUrl(dataUrl).then(function (artBlob) {
				if (artBlob instanceof Blob && artBlob.size) {
					imageData.file = artBlob;
					imageData.croppedFile = artBlob;
				}
				finishLoad();
			});
		} else {
			finishLoad();
		}

		// Saving the SRCI source card is owned by HandleSourceFileImported via Cinter.FileImported.
		// Do not create a second Import/SRCI card from the preview event.
	},
	drawImageToCanvas: function (canvas, src) {
		if (!canvas || !src) return;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		const img = new Image();
		img.onload = () => {
			canvas.width = img.naturalWidth || img.width;
			canvas.height = img.naturalHeight || img.height;
			ctx.clearRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
			canvas.dataset.hasImage = 'true';
		};
		img.onerror = (err) => {
			console.error('IdentifireWorkspace: failed to load image for canvas', err);
		};
		img.src = src;
	},
	GetCardProperty: function (cinter3D, propertyName) {
		if (propertyName == "details") {
			return this.getCurrentDetailText(cinter3D)
		} else if (propertyName == "type") {
			return this.getCurrentTypeLine(cinter3D)
		} else if (propertyName == "name") {
			return this.getCurrentNameText(cinter3D)
		} else if (propertyName == "leftValue") {
			return this.getCurrentValueLeft(cinter3D)
		} else if (propertyName == "centerValue") {
			return this.getCurrentValueCenter(cinter3D)
		} else if (propertyName == "rightValue") {
			return this.getCurrentValueRight(cinter3D)
		} else if (propertyName == "leftLabel") {
			return this.getCurrentLabelLeft(cinter3D)
		} else if (propertyName == "centerLabel") {
			return this.getCurrentLabelCenter(cinter3D)
		} else if (propertyName == "rightLabele") {
			return this.getCurrentLabelRight(cinter3D)
		} else if (propertyName == "rightLabel") {
			return this.getCurrentLabelRight(cinter3D)
		} else if (propertyName == "publisherCode") {
			return this.getUserNameText(cinter3D)
		} else if (propertyName == "setCodeText") {
			return this.getSetCodeText(cinter3D)
		}
	},
	getCurrentDetailText: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "Details Left"
		} else {
			return "Details Right"
		}
	},

	getCurrentTypeLine: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "Type Left"
		} else {
			return "Type Right"
		}
	},

	getCurrentNameText: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "Name Left"
		} else {
			return "Name Right"
		}
	},
	getCurrentLabelLeft: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "L1L"
		} else {
			return "L1R"
		}
	},

	getCurrentLabelCenter: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "L2L"
		} else {
			return "L2R"
		}
	},

	getCurrentLabelRight: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "L3L"
		} else {
			return "L3R"
		}
	},

	getCurrentValueLeft: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "V1L"
		} else {
			return "V1R"
		}
	},

	getCurrentValueCenter: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "V2L"
		} else {
			return "V2R"
		}
	},

	getCurrentValueRight: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "V3L"
		} else {
			return "V3R"
		}
	},

	getSetCodeText: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "Details Left"
		} else {
			return "Details Right"
		}
	},
	getUserNameText: function (cinter3D) {
		if (cinter3D == this.instacardViewerL) {
			return "Details Left"
		} else {
			return "Details Right"
		}
	},

	LoadImageElementFromBlob: function (blob) {
		return new Promise(function (resolve, reject) {
			if (!(blob instanceof Blob) || !blob.size) { reject(new Error('missing image blob')); return; }
			var url = '';
			try {
				url = URL.createObjectURL(blob);
				var img = new Image();
				img.onload = function () { try { URL.revokeObjectURL(url); } catch (_) { } resolve(img); };
				img.onerror = function () { try { URL.revokeObjectURL(url); } catch (_) { } reject(new Error('image load failed')); };
				img.src = url;
			} catch (e) {
				try { if (url) URL.revokeObjectURL(url); } catch (_) { }
				reject(e);
			}
		});
	},

	CanvasToImageBlob: function (canvas, type, quality) {
		return new Promise(function (resolve) {
			try {
				canvas.toBlob(function (blob) { resolve(blob instanceof Blob && blob.size ? blob : null); }, type || 'image/jpeg', quality == null ? 0.92 : quality);
			} catch (_) { resolve(null); }
		});
	},


	PrepareRecognitionOCRBlob: function (blob, label, options) {
		// Do not upscale the canonical crop here. A canvas-enlarged JPEG/PNG can
		// make Tesseract segmentation worse by magnifying blur/compression artifacts.
		// Better OCR resolution must come from a higher-resolution canonical crop or
		// an original-scan ROI, not a post-crop resample.
		return Promise.resolve(blob);
	},


	EstimateScanDeskewAngle: function (blob, options) {
		options = options || {};
		var maxSide = Number(options.maxSide || 760);
		if (!isFinite(maxSide) || maxSide < 240) maxSide = 760;
		return this.LoadImageElementFromBlob(blob).then(function (img) {
			var srcW = img.naturalWidth || img.width || 1;
			var srcH = img.naturalHeight || img.height || 1;
			var scale = Math.min(1, maxSide / Math.max(srcW, srcH));
			var w = Math.max(1, Math.round(srcW * scale));
			var h = Math.max(1, Math.round(srcH * scale));
			var canvas = document.createElement('canvas');
			canvas.width = w;
			canvas.height = h;
			var ctx = canvas.getContext('2d', { willReadFrequently: true });
			if (!ctx) return { angle: 0, confidence: 0, reason: 'no-canvas' };
			ctx.drawImage(img, 0, 0, w, h);
			var data = ctx.getImageData(0, 0, w, h).data;
			function px(x, y) { var i = (y * w + x) * 4; return { r: data[i], g: data[i + 1], b: data[i + 2] }; }
			function lum(p) { return (p.r * 0.299 + p.g * 0.587 + p.b * 0.114); }
			function median(a) { a = a.slice().sort(function (l, r) { return l - r; }); return a.length ? a[Math.floor(a.length / 2)] : 255; }

			// Estimate the scanner background from the corners.  This is a scan/card
			// rotation correction, not a perspective rectifier.  Prefer the card's
			// outside edges over PCA on all foreground pixels; art/text inside the card
			// can otherwise dominate the angle and make the crop slightly crooked.
			var sample = Math.max(3, Math.round(Math.min(w, h) * 0.028));
			var rs = [], gs = [], bs = [];
			function addCorner(cx, cy) {
				for (var yy = 0; yy < sample; yy++) for (var xx = 0; xx < sample; xx++) {
					var x = cx ? (w - 1 - xx) : xx;
					var y = cy ? (h - 1 - yy) : yy;
					var p = px(x, y); rs.push(p.r); gs.push(p.g); bs.push(p.b);
				}
			}
			addCorner(0, 0); addCorner(1, 0); addCorner(0, 1); addCorner(1, 1);
			var br = median(rs), bg = median(gs), bb = median(bs);
			var bgLum = lum({ r: br, g: bg, b: bb });
			var step = Math.max(1, Math.floor(Math.max(w, h) / 700));
			function isForeground(x, y) {
				var q = px(Math.max(0, Math.min(w - 1, x)), Math.max(0, Math.min(h - 1, y)));
				var qLum = lum(q);
				var dc = Math.sqrt((q.r - br) * (q.r - br) + (q.g - bg) * (q.g - bg) + (q.b - bb) * (q.b - bb));
				var sat = Math.max(q.r, q.g, q.b) - Math.min(q.r, q.g, q.b);
				return dc > 38 || Math.abs(qLum - bgLum) > 30 || (bgLum > 188 && qLum < 172) || sat > 78;
			}
			function fitSlope(points, xKey, yKey) {
				var n = points.length;
				if (n < 8) return null;
				var sx = 0, sy = 0, sxx = 0, sxy = 0;
				for (var i = 0; i < n; i++) {
					var x = Number(points[i][xKey] || 0), y = Number(points[i][yKey] || 0);
					sx += x; sy += y; sxx += x * x; sxy += x * y;
				}
				var denom = n * sxx - sx * sx;
				if (Math.abs(denom) < 0.0001) return null;
				return (n * sxy - sx * sy) / denom;
			}
			var leftPts = [], rightPts = [], topPts = [], bottomPts = [];
			var minX = w, maxX = 0, minY = h, maxY = 0, fgRows = 0, fgCols = 0;
			for (var y = 0; y < h; y += step) {
				var lx = -1, rx = -1;
				for (var x = 0; x < w; x += step) {
					if (isForeground(x, y)) { lx = x; break; }
				}
				for (var xr = w - 1; xr >= 0; xr -= step) {
					if (isForeground(xr, y)) { rx = xr; break; }
				}
				if (lx >= 0 && rx >= 0 && rx - lx > w * 0.22) {
					fgRows++;
					leftPts.push({ x: lx, y: y });
					rightPts.push({ x: rx, y: y });
					if (lx < minX) minX = lx; if (rx > maxX) maxX = rx; if (y < minY) minY = y; if (y > maxY) maxY = y;
				}
			}
			for (var x2 = 0; x2 < w; x2 += step) {
				var ty = -1, by = -1;
				for (var y2 = 0; y2 < h; y2 += step) {
					if (isForeground(x2, y2)) { ty = y2; break; }
				}
				for (var yr = h - 1; yr >= 0; yr -= step) {
					if (isForeground(x2, yr)) { by = yr; break; }
				}
				if (ty >= 0 && by >= 0 && by - ty > h * 0.22) {
					fgCols++;
					topPts.push({ x: x2, y: ty });
					bottomPts.push({ x: x2, y: by });
					if (x2 < minX) minX = x2; if (x2 > maxX) maxX = x2; if (ty < minY) minY = ty; if (by > maxY) maxY = by;
				}
			}
			var boxW = Math.max(1, maxX - minX + 1), boxH = Math.max(1, maxY - minY + 1);
			var aspect = boxW / boxH;
			var portraitish = aspect > 0.34 && aspect < 1.18;
			var angleVotes = [];
			function addVote(angle, weight, source) {
				if (!isFinite(angle) || Math.abs(angle) > 14 || weight <= 0) return;
				angleVotes.push({ angle: angle, weight: weight, source: source });
			}
			var leftSlope = fitSlope(leftPts, 'y', 'x');      // dx/dy; vertical edge angle from vertical
			var rightSlope = fitSlope(rightPts, 'y', 'x');
			var topSlope = fitSlope(topPts, 'x', 'y');        // dy/dx; horizontal edge angle from horizontal
			var bottomSlope = fitSlope(bottomPts, 'x', 'y');
			if (leftSlope !== null) addVote(Math.atan(leftSlope) * 180 / Math.PI, Math.min(1, leftPts.length / 120), 'left-edge');
			if (rightSlope !== null) addVote(Math.atan(rightSlope) * 180 / Math.PI, Math.min(1, rightPts.length / 120), 'right-edge');
			if (topSlope !== null) addVote(Math.atan(topSlope) * 180 / Math.PI, Math.min(1, topPts.length / 120), 'top-edge');
			if (bottomSlope !== null) addVote(Math.atan(bottomSlope) * 180 / Math.PI, Math.min(1, bottomPts.length / 120), 'bottom-edge');
			var sw = 0, sa = 0;
			for (var v = 0; v < angleVotes.length; v++) { sw += angleVotes[v].weight; sa += angleVotes[v].angle * angleVotes[v].weight; }
			var angle = sw > 0 ? (sa / sw) : 0;
			var confidence = Math.min(1, sw / 2.25) * (portraitish ? 1 : 0.45);
			if (!isFinite(angle) || Math.abs(angle) > 12 || confidence < 0.12) {
				return { angle: 0, confidence: confidence, reason: 'edge-fit-rejected', rawAngle: angle, aspect: aspect, votes: angleVotes, rows: fgRows, cols: fgCols, sampleScale: scale };
			}
			return { angle: angle, confidence: confidence, reason: 'edge-fit-card-boundary', aspect: aspect, votes: angleVotes, rows: fgRows, cols: fgCols, sampleScale: scale };
		}).catch(function (e) {
			return { angle: 0, confidence: 0, reason: 'estimate-failed', error: e && e.message ? e.message : String(e) };
		});
	},

	RotateImageBlobByDegrees: function (blob, degrees, options) {
		options = options || {};
		var self = this;
		return this.LoadImageElementFromBlob(blob).then(function (img) {
			var angle = Number(degrees || 0);
			if (!isFinite(angle) || Math.abs(angle) < 0.01) return blob;
			var radians = angle * Math.PI / 180;
			var srcW = img.naturalWidth || img.width || 1;
			var srcH = img.naturalHeight || img.height || 1;
			var cos = Math.abs(Math.cos(radians));
			var sin = Math.abs(Math.sin(radians));
			var outW = Math.max(1, Math.ceil(srcW * cos + srcH * sin));
			var outH = Math.max(1, Math.ceil(srcW * sin + srcH * cos));
			var maxSide = Number(options.maxSide || 0);
			var scale = (isFinite(maxSide) && maxSide > 0 && Math.max(outW, outH) > maxSide) ? (maxSide / Math.max(outW, outH)) : 1;
			outW = Math.max(1, Math.round(outW * scale));
			outH = Math.max(1, Math.round(outH * scale));
			var canvas = document.createElement('canvas');
			canvas.width = outW;
			canvas.height = outH;
			var ctx = canvas.getContext('2d');
			if (!ctx) return blob;
			ctx.save();
			ctx.fillStyle = options.fillStyle || '#f8f8f8';
			ctx.fillRect(0, 0, outW, outH);
			ctx.translate(outW * 0.5, outH * 0.5);
			ctx.rotate(radians);
			ctx.drawImage(img, -srcW * scale * 0.5, -srcH * scale * 0.5, srcW * scale, srcH * scale);
			ctx.restore();
			return self.CanvasToImageBlob(canvas, blob.type || 'image/jpeg', 0.94).then(function (rotated) {
				if (rotated instanceof Blob && rotated.size) {
					rotated.__identifireDeskew = Object.assign({}, blob.__identifireDeskew || {}, {
						applied: true,
						rotationDegrees: angle,
						inputWidth: srcW,
						inputHeight: srcH,
						outputWidth: outW,
						outputHeight: outH,
						version: 'identifire-deskew-v1'
					});
					return rotated;
				}
				return blob;
			});
		});
	},



	BuildOCRSeedRectForCanonicalCrop: function (blob, ocr, options) {
		options = options || {};
		if (!(blob instanceof Blob) || !ocr) return Promise.resolve(null);
		var self = this;
		var targetAspect = Number(options.aspect || (2.5 / 3.5));
		if (!isFinite(targetAspect) || targetAspect <= 0) targetAspect = 2.5 / 3.5;
		function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
		function boxText(box) { return String((box && (box.text || box.word || box.value || box.symbol || box.rawText)) || '').trim(); }
		function normalizeBox(box, iw, ih) {
			box = box || {};
			var bb = box.bbox || box.boundingBox || box.bounds || box.rect || box;
			var x0 = Number(bb.x0 != null ? bb.x0 : (bb.left != null ? bb.left : bb.x));
			var y0 = Number(bb.y0 != null ? bb.y0 : (bb.top != null ? bb.top : bb.y));
			var x1 = Number(bb.x1 != null ? bb.x1 : (bb.right != null ? bb.right : (x0 + Number(bb.width || 0))));
			var y1 = Number(bb.y1 != null ? bb.y1 : (bb.bottom != null ? bb.bottom : (y0 + Number(bb.height || 0))));
			if (![x0, y0, x1, y1].every(isFinite)) return null;
			if (Math.max(x0, y0, x1, y1) <= 1.5) { x0 *= iw; x1 *= iw; y0 *= ih; y1 *= ih; }
			if (x1 < x0) { var tx = x0; x0 = x1; x1 = tx; }
			if (y1 < y0) { var ty = y0; y0 = y1; y1 = ty; }
			x0 = clamp(x0, 0, iw); x1 = clamp(x1, 0, iw); y0 = clamp(y0, 0, ih); y1 = clamp(y1, 0, ih);
			var w = x1 - x0, h = y1 - y0;
			if (w < 2 || h < 2 || w * h > iw * ih * 0.45) return null;
			var text = boxText(box);
			var conf = Number(box.confidence != null ? box.confidence : (box.conf != null ? box.conf : 0));
			return { x0: x0, y0: y0, x1: x1, y1: y1, w: w, h: h, area: w * h, text: text, confidence: isFinite(conf) ? conf : 0 };
		}
		return this.GetImageBlobDimensions(blob).then(function (dim) {
			var iw = Number(dim && dim.width || 0), ih = Number(dim && dim.height || 0);
			if (!iw || !ih) return null;
			var raw = [];
			if (Array.isArray(ocr.words)) raw = raw.concat(ocr.words);
			if (Array.isArray(ocr.lines)) raw = raw.concat(ocr.lines);
			if (Array.isArray(ocr.paragraphs)) raw = raw.concat(ocr.paragraphs);
			var boxes = [];
			for (var i = 0; i < raw.length; i++) {
				var b = normalizeBox(raw[i], iw, ih);
				if (!b) continue;
				if (b.area < iw * ih * 0.000012) continue;
				if (b.text && b.text.length < 2 && b.area < iw * ih * 0.00008) continue;
				// Low-confidence OCR is still useful for locating the card, but single tiny
				// specks are not.  This is geometry filtering, not recognition filtering.
				boxes.push(b);
			}
			if (!boxes.length) return null;
			var minX = iw, minY = ih, maxX = 0, maxY = 0, weightedX = 0, weightedY = 0, weightTotal = 0;
			for (var j = 0; j < boxes.length; j++) {
				var bx = boxes[j];
				minX = Math.min(minX, bx.x0); minY = Math.min(minY, bx.y0); maxX = Math.max(maxX, bx.x1); maxY = Math.max(maxY, bx.y1);
				var wt = Math.max(1, Math.sqrt(Math.max(1, bx.area)) * (1 + Math.max(0, bx.confidence) / 150));
				weightedX += ((bx.x0 + bx.x1) * 0.5) * wt;
				weightedY += ((bx.y0 + bx.y1) * 0.5) * wt;
				weightTotal += wt;
			}
			var unionW = Math.max(1, maxX - minX), unionH = Math.max(1, maxY - minY);
			if (unionW < iw * 0.018 && unionH < ih * 0.018) return null;
			var cx = weightTotal ? (weightedX / weightTotal) : ((minX + maxX) * 0.5);
			var cy = weightTotal ? (weightedY / weightTotal) : ((minY + maxY) * 0.5);

			// Stage 1 OCR is only a locator. Grow generously enough to get outside the
			// physical card before local edge/rotation correction. These ratios are not
			// publisher-specific; they assume only that text is inside the card margins.
			var cardWFromText = unionW / 0.55;
			var cardHFromText = unionH / 0.52;
			var cardHFromWidth = cardWFromText / targetAspect;
			var cardWFromHeight = cardHFromText * targetAspect;
			var cardH = Math.max(cardHFromText, cardHFromWidth, ih * 0.58);
			var cardW = cardH * targetAspect;
			if (cardW < cardWFromHeight) { cardW = cardWFromHeight; cardH = cardW / targetAspect; }
			if (cardW < unionW * 1.65) { cardW = unionW * 1.65; cardH = cardW / targetAspect; }
			if (cardH < unionH * 1.75) { cardH = unionH * 1.75; cardW = cardH * targetAspect; }
			var grow = Number(options.growFraction == null ? 0.28 : options.growFraction);
			if (!isFinite(grow) || grow < 0) grow = 0.18;
			cardW *= (1 + grow * 2);
			cardH *= (1 + grow * 2);
			cardW = Math.min(cardW, iw * 0.995);
			cardH = Math.min(cardH, ih * 0.995);
			if (cardW / Math.max(1, cardH) > targetAspect) cardH = Math.min(ih * 0.995, cardW / targetAspect);
			else cardW = Math.min(iw * 0.995, cardH * targetAspect);
			var sx = clamp(cx - cardW * 0.5, 0, Math.max(0, iw - cardW));
			var sy = clamp(cy - cardH * 0.5, 0, Math.max(0, ih - cardH));
			var rect = { sx: Math.round(sx), sy: Math.round(sy), sw: Math.max(1, Math.round(cardW)), sh: Math.max(1, Math.round(cardH)), method: 'ocr-seed-grown', textBoxCount: boxes.length, union: { x0: minX, y0: minY, x1: maxX, y1: maxY, width: unionW, height: unionH } };
			if (self.IsIdentifireStage1LoggingEnabled && self.IsIdentifireStage1LoggingEnabled(options)) { try { console.log('[Identifire.Stage1] OCR seed rect', { image: { width: iw, height: ih }, rect: rect, textBoxes: boxes.length }); } catch (_) { } }
			return rect;
		});
	},


	NormalizeOCRBoxesForBlobImage: function (ocr, iw, ih, options) {
		options = options || {};
		function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
		function cleanText(v) { return String(v == null ? '' : v).trim(); }
		function normalizeBox(box) {
			box = box || {};
			var bb = box.bbox || box.boundingBox || box.bounds || box.rect || box;
			var x0 = Number(bb.x0 != null ? bb.x0 : (bb.left != null ? bb.left : bb.x));
			var y0 = Number(bb.y0 != null ? bb.y0 : (bb.top != null ? bb.top : bb.y));
			var x1 = Number(bb.x1 != null ? bb.x1 : (bb.right != null ? bb.right : (x0 + Number(bb.width || 0))));
			var y1 = Number(bb.y1 != null ? bb.y1 : (bb.bottom != null ? bb.bottom : (y0 + Number(bb.height || 0))));
			if (![x0, y0, x1, y1].every(isFinite)) return null;
			if (Math.max(Math.abs(x0), Math.abs(y0), Math.abs(x1), Math.abs(y1)) <= 1.5) { x0 *= iw; x1 *= iw; y0 *= ih; y1 *= ih; }
			if (x1 < x0) { var tx = x0; x0 = x1; x1 = tx; }
			if (y1 < y0) { var ty = y0; y0 = y1; y1 = ty; }
			x0 = clamp(x0, 0, iw); x1 = clamp(x1, 0, iw); y0 = clamp(y0, 0, ih); y1 = clamp(y1, 0, ih);
			var w = x1 - x0, h = y1 - y0;
			if (w < 2 || h < 2) return null;
			if (w * h > iw * ih * 0.50) return null;
			var text = cleanText(box.text || box.word || box.value || box.rawText || '');
			// Stage 1 locator OCR should be driven by recognized text, not by
			// Tesseract/renderer geometry artifacts such as separator rules, borders,
			// or empty paragraph boxes. This is a generic OCR-quality filter, not a
			// card/game special case.
			if (!/[A-Za-z0-9]/.test(text)) return null;
			var conf = Number(box.confidence != null ? box.confidence : (box.conf != null ? box.conf : 0));
			return { x0: x0, y0: y0, x1: x1, y1: y1, w: w, h: h, area: w * h, text: text, confidence: isFinite(conf) ? conf : 0 };
		}
		var raw = [];
		if (ocr && Array.isArray(ocr.words)) raw = raw.concat(ocr.words);
		if (ocr && Array.isArray(ocr.lines)) raw = raw.concat(ocr.lines);
		if (ocr && Array.isArray(ocr.paragraphs)) raw = raw.concat(ocr.paragraphs);
		var minArea = Number(options.minArea || (iw * ih * 0.000012));
		var boxes = [];
		for (var i = 0; i < raw.length; i++) {
			var b = normalizeBox(raw[i]);
			if (!b) continue;
			if (b.area < minArea) continue;
			if (b.text && b.text.length < 2 && b.area < iw * ih * 0.00008) continue;
			boxes.push(b);
		}
		return boxes;
	},

	BuildOCRLooseSeedRectForScan: function (blob, ocr, options) {
		options = options || {};
		if (!(blob instanceof Blob) || !ocr) return Promise.resolve(null);
		var self = this;
		function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
		return this.GetImageBlobDimensions(blob).then(function (dim) {
			var iw = Number(dim && dim.width || 0), ih = Number(dim && dim.height || 0);
			if (!iw || !ih) return null;
			var boxes = self.NormalizeOCRBoxesForBlobImage ? self.NormalizeOCRBoxesForBlobImage(ocr, iw, ih, options) : [];
			if (!boxes.length) return null;
			var minX = iw, minY = ih, maxX = 0, maxY = 0;
			for (var i = 0; i < boxes.length; i++) {
				var b = boxes[i];
				minX = Math.min(minX, b.x0); minY = Math.min(minY, b.y0); maxX = Math.max(maxX, b.x1); maxY = Math.max(maxY, b.y1);
			}
			var unionW = Math.max(1, maxX - minX), unionH = Math.max(1, maxY - minY);
			if (unionW < iw * 0.018 && unionH < ih * 0.018) return null;
			// Stage 1 rough crop must NOT force card aspect. It is just a generous
			// OCR-seeded work region. For flatbed scans with textured backgrounds,
			// this is much safer than sweeping the whole image for borders/lines.
			var growX = Number(options.growX == null ? 1.05 : options.growX);
			var growY = Number(options.growY == null ? 0.95 : options.growY);
			if (!isFinite(growX) || growX < 0) growX = 0.85;
			if (!isFinite(growY) || growY < 0) growY = 0.85;
			var padX = Math.max(unionW * growX, iw * Number(options.minPadXFraction == null ? 0.055 : options.minPadXFraction));
			var padY = Math.max(unionH * growY, ih * Number(options.minPadYFraction == null ? 0.075 : options.minPadYFraction));
			var sx = clamp(minX - padX, 0, iw - 1);
			var sy = clamp(minY - padY, 0, ih - 1);
			var ex = clamp(maxX + padX, sx + 1, iw);
			var ey = clamp(maxY + padY, sy + 1, ih);
			// Ensure the work window is not tiny. Still no aspect enforcement here.
			var minW = iw * Number(options.minWidthFraction == null ? 0.28 : options.minWidthFraction);
			var minH = ih * Number(options.minHeightFraction == null ? 0.34 : options.minHeightFraction);
			var cx = (sx + ex) * 0.5, cy = (sy + ey) * 0.5;
			var w = Math.max(ex - sx, minW), h = Math.max(ey - sy, minH);
			w = Math.min(w, iw); h = Math.min(h, ih);
			sx = clamp(cx - w * 0.5, 0, Math.max(0, iw - w));
			sy = clamp(cy - h * 0.5, 0, Math.max(0, ih - h));
			var rect = { sx: Math.round(sx), sy: Math.round(sy), sw: Math.max(1, Math.round(w)), sh: Math.max(1, Math.round(h)), method: 'ocr-loose-seed-no-aspect', textBoxCount: boxes.length, union: { x0: minX, y0: minY, x1: maxX, y1: maxY, width: unionW, height: unionH } };
			if (self.IsIdentifireStage1LoggingEnabled && self.IsIdentifireStage1LoggingEnabled(options)) { try { console.log('[Identifire.Stage1] OCR loose seed rect', { image: { width: iw, height: ih }, rect: rect, textBoxes: boxes.length }); } catch (_) { } }
			return rect;
		});
	},


	FillCanvasEdgeBackgroundForIdentifire: function (canvas, fillStyle, options) {
		options = options || {};
		var pixels = Math.max(0, Math.round(Number(options.pixels == null ? 20 : options.pixels)));
		if (!canvas || !canvas.width || !canvas.height || pixels <= 0) return false;
		var ctx = canvas.getContext && canvas.getContext('2d');
		if (!ctx) return false;
		var w = canvas.width, h = canvas.height;
		try {
			var img = ctx.getImageData(0, 0, w, h);
			var data = img.data;
			function rgbAt(x, y) { var i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2]]; }
			function lum(c) { return c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114; }
			var corners = [rgbAt(0, 0), rgbAt(w - 1, 0), rgbAt(0, h - 1), rgbAt(w - 1, h - 1)];
			var avg = [0, 0, 0];
			for (var ci = 0; ci < corners.length; ci++) { avg[0] += corners[ci][0]; avg[1] += corners[ci][1]; avg[2] += corners[ci][2]; }
			avg[0] /= corners.length; avg[1] /= corners.length; avg[2] /= corners.length;
			var maxDelta = 0;
			for (var cj = 0; cj < corners.length; cj++) {
				maxDelta = Math.max(maxDelta, Math.abs(corners[cj][0] - avg[0]), Math.abs(corners[cj][1] - avg[1]), Math.abs(corners[cj][2] - avg[2]));
			}
			// Only fill obvious scanner/background margins. If the crop is tight to a
			// light/gray/white card border, the corner samples will usually not be a
			// uniform scanner background across all corners, so leave it alone.
			if (maxDelta > 24) return false;
			var tolerance = Number(options.tolerance == null ? 34 : options.tolerance);
			var bgLum = lum(avg);
			var edgeCount = 0, bgCount = 0;
			function similarAt(x, y) {
				var i = (y * w + x) * 4;
				var d = Math.max(Math.abs(data[i] - avg[0]), Math.abs(data[i + 1] - avg[1]), Math.abs(data[i + 2] - avg[2]));
				return d <= tolerance;
			}
			var maxP = Math.min(pixels, Math.floor(Math.min(w, h) * 0.08));
			for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
				if (x >= maxP && x < w - maxP && y >= maxP && y < h - maxP) continue;
				edgeCount++;
				if (similarAt(x, y)) bgCount++;
			}
			if (!edgeCount || bgCount / edgeCount < 0.55) return false;
			ctx.save();
			ctx.fillStyle = fillStyle || '#050505';
			// Fill only the outer safety band. This closes small side/top/bottom gaps
			// without flood-filling through a white-bordered card.
			ctx.fillRect(0, 0, w, maxP);
			ctx.fillRect(0, h - maxP, w, maxP);
			ctx.fillRect(0, 0, maxP, h);
			ctx.fillRect(w - maxP, 0, maxP, h);
			ctx.restore();
			return true;
		} catch (e) {
			try { console.warn('[Identifire.Stage1] edge background fill failed', e); } catch (_) { }
			return false;
		}
	},

	CropImageBlobToOCRSeededCardAspect: function (blob, ocr, options) {
		options = options || {};
		if (!(blob instanceof Blob) || !blob.size) return Promise.resolve(blob);
		var self = this;
		var targetAspect = Number(options.aspect || (2.5 / 3.5));
		if (!isFinite(targetAspect) || targetAspect <= 0) targetAspect = 2.5 / 3.5;
		function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
		return this.LoadImageElementFromBlob(blob).then(function (img) {
			var iw = img.naturalWidth || img.width || 0;
			var ih = img.naturalHeight || img.height || 0;
			if (!iw || !ih) return blob;
			var boxes = self.NormalizeOCRBoxesForBlobImage ? self.NormalizeOCRBoxesForBlobImage(ocr || {}, iw, ih, options) : [];
			var minX = iw, minY = ih, maxX = 0, maxY = 0;
			for (var i = 0; i < boxes.length; i++) {
				var b = boxes[i];
				minX = Math.min(minX, b.x0); minY = Math.min(minY, b.y0); maxX = Math.max(maxX, b.x1); maxY = Math.max(maxY, b.y1);
			}
			var hasSeed = boxes.length > 0 && maxX > minX && maxY > minY;
			var rect;
			if (hasSeed) {
				var unionW = Math.max(1, maxX - minX), unionH = Math.max(1, maxY - minY);
				// Final aspect is applied here, and only here. The OCR seed is inside
				// the card, so expand it enough to include borders/art/title/footer.
				var cx = (minX + maxX) * 0.5;
				var cy = (minY + maxY) * 0.5;
				var finalGrowX = Number(options.finalGrowX == null ? 1.28 : options.finalGrowX);
				var finalGrowY = Number(options.finalGrowY == null ? 1.22 : options.finalGrowY);
				if (!isFinite(finalGrowX) || finalGrowX < 1.02) finalGrowX = 1.02;
				if (!isFinite(finalGrowY) || finalGrowY < 1.02) finalGrowY = 1.02;
				var minWF = Number(options.minFinalWidthFraction == null ? 0 : options.minFinalWidthFraction);
				var minHF = Number(options.minFinalHeightFraction == null ? 0 : options.minFinalHeightFraction);
				if (!isFinite(minWF) || minWF < 0) minWF = 0;
				if (!isFinite(minHF) || minHF < 0) minHF = 0;
				var targetW = Math.max(unionW * finalGrowX, iw * minWF);
				var targetH = Math.max(unionH * finalGrowY, targetW / targetAspect, ih * minHF);
				// Apply card aspect exactly once, here.  The final rectangle may grow from
				// the OCR union, but it should not explode just because the local work crop
				// is large.
				targetW = Math.max(targetW, targetH * targetAspect);
				targetH = targetW / targetAspect;
				// If the text union is lower or upper biased, recentre softly toward the
				// image centre. This avoids cropping to a rules-text rectangle while still
				// not doing global edge detection on the scanner bed.
				var centreBlend = Number(options.centerBlend == null ? 0.22 : options.centerBlend);
				if (!isFinite(centreBlend) || centreBlend < 0) centreBlend = 0;
				if (centreBlend > 0.65) centreBlend = 0.65;
				cx = cx * (1 - centreBlend) + (iw * 0.5) * centreBlend;
				cy = cy * (1 - centreBlend) + (ih * 0.5) * centreBlend;
				targetW = Math.min(targetW, iw * Number(options.maxFinalWidthFraction == null ? 0.98 : options.maxFinalWidthFraction));
				targetH = targetW / targetAspect;
				if (targetH > ih * Number(options.maxFinalHeightFraction == null ? 0.98 : options.maxFinalHeightFraction)) {
					targetH = ih * Number(options.maxFinalHeightFraction == null ? 0.98 : options.maxFinalHeightFraction);
					targetW = targetH * targetAspect;
				}
				rect = {
					sx: cx - targetW * 0.5,
					sy: cy - targetH * 0.5,
					sw: targetW,
					sh: targetH,
					method: 'final-ocr-seed-aspect-only',
					textBoxCount: boxes.length,
					union: { x0: minX, y0: minY, x1: maxX, y1: maxY, width: unionW, height: unionH }
				};
			} else {
				var fallbackH = Math.min(ih, Math.max(1, ih * 0.92));
				var fallbackW = Math.min(iw, fallbackH * targetAspect);
				fallbackH = fallbackW / targetAspect;
				rect = { sx: (iw - fallbackW) * 0.5, sy: (ih - fallbackH) * 0.5, sw: fallbackW, sh: fallbackH, method: 'final-centered-aspect-no-ocr-seed', textBoxCount: 0 };
			}
			var sx = rect.sx, sy = rect.sy, sw = rect.sw, sh = rect.sh;
			var maxHeight = Number(options.maxHeight || 1400);
			var scale = (isFinite(maxHeight) && maxHeight > 0 && sh > maxHeight) ? (maxHeight / sh) : 1;
			var outW = Math.max(1, Math.round(sw * scale));
			var outH = Math.max(1, Math.round(sh * scale));
			var canvas = document.createElement('canvas');
			canvas.width = outW;
			canvas.height = outH;
			var ctx = canvas.getContext('2d');
			if (!ctx) return blob;
			ctx.fillStyle = options.fillStyle || '#050505';
			ctx.fillRect(0, 0, outW, outH);
			var isx = clamp(sx, 0, iw), isy = clamp(sy, 0, ih), iex = clamp(sx + sw, 0, iw), iey = clamp(sy + sh, 0, ih);
			var isw = Math.max(0, iex - isx), ish = Math.max(0, iey - isy);
			if (isw > 0 && ish > 0) {
				var dx = (isx - sx) * scale, dy = (isy - sy) * scale;
				ctx.drawImage(img, isx, isy, isw, ish, dx, dy, isw * scale, ish * scale);
			}
			var edgeFillPixels = Number(options.edgeBackgroundFillPixels || options.outerBorderPixels || 0);
			var edgeFillApplied = false;
			if (edgeFillPixels > 0 && self.FillCanvasEdgeBackgroundForIdentifire) {
				edgeFillApplied = self.FillCanvasEdgeBackgroundForIdentifire(canvas, options.fillStyle || '#050505', { pixels: edgeFillPixels });
			}
			return self.CanvasToImageBlob(canvas, blob.type || 'image/jpeg', 0.94).then(function (cropped) {
				if (cropped instanceof Blob && cropped.size) {
					cropped.__cinterforgeCrop = Object.assign({}, rect, { inputWidth: iw, inputHeight: ih, outputWidth: outW, outputHeight: outH, scale: scale, edgeFillApplied: edgeFillApplied, version: 'identifire-final-ocr-seed-aspect-v2' });
					try { console.log('[Identifire.Stage1] final OCR-seeded aspect crop', cropped.__cinterforgeCrop); } catch (_) { }
					return cropped;
				}
				return blob;
			});
		});
	},

	CropImageBlobToRect: function (blob, rect, options) {
		options = options || {};
		if (!(blob instanceof Blob) || !rect) return Promise.resolve(blob);
		var self = this;
		function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
		return this.LoadImageElementFromBlob(blob).then(function (img) {
			var iw = img.naturalWidth || img.width || 0;
			var ih = img.naturalHeight || img.height || 0;
			if (!iw || !ih) return blob;
			var sx = clamp(Math.round(rect.sx || 0), 0, Math.max(0, iw - 1));
			var sy = clamp(Math.round(rect.sy || 0), 0, Math.max(0, ih - 1));
			var sw = clamp(Math.round(rect.sw || iw), 1, iw - sx);
			var sh = clamp(Math.round(rect.sh || ih), 1, ih - sy);
			var maxSide = Number(options.maxSide || 0);
			var scale = (isFinite(maxSide) && maxSide > 0 && Math.max(sw, sh) > maxSide) ? (maxSide / Math.max(sw, sh)) : 1;
			var outW = Math.max(1, Math.round(sw * scale));
			var outH = Math.max(1, Math.round(sh * scale));
			var canvas = document.createElement('canvas');
			canvas.width = outW;
			canvas.height = outH;
			var ctx = canvas.getContext('2d');
			if (!ctx) return blob;
			ctx.fillStyle = options.fillStyle || '#f8f8f8';
			ctx.fillRect(0, 0, outW, outH);
			ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
			return self.CanvasToImageBlob(canvas, blob.type || 'image/jpeg', 0.94).then(function (cropped) {
				if (cropped instanceof Blob && cropped.size) {
					cropped.__identifireRoughCrop = Object.assign({}, rect, { inputWidth: iw, inputHeight: ih, outputWidth: outW, outputHeight: outH, scale: scale, version: 'identifire-rough-ocr-seed-v1' });
					return cropped;
				}
				return blob;
			});
		});
	},


	EnsureOpenCVStage1NormalizerLoaded: function () {
		/*
		OpenCV Stage 1 normalizer is part of the loaded workspace bundle.
		Do not dynamically inject/cache-bust/reload CinterCVCardNormalizer.js here.
		The caller owns loading order; Identifire only validates the object and calls it.
		*/
		var normalizer = null;
		try { normalizer = window.CinterForgeOpenCVCardNormalizer || null; } catch (_) { normalizer = null; }
		if (!normalizer || typeof normalizer.normalizeCardBlob !== 'function') {
			return Promise.reject(new Error('OpenCV Stage 1 requires preloaded window.CinterForgeOpenCVCardNormalizer.normalizeCardBlob'));
		}
		if (this.IsIdentifireStage1LoggingEnabled && this.IsIdentifireStage1LoggingEnabled()) { try { console.log('[Identifire.OpenCVStage1] normalizer preloaded', { version: normalizer.moduleVersion || '' }); } catch (_) { } }
		return Promise.resolve(normalizer);
	},

	IsIdentifireStage1LoggingEnabled: function (options) {
		options = options || {};
		if (options.debugStage1Logging === true || options.stage1Logging === true) return true;
		try {
			if (typeof window !== 'undefined' && window.__IDENTIFIRE_DEBUG_STAGE1 === true) return true;
			var ls = (typeof localStorage !== 'undefined') ? localStorage : null;
			var v = ls ? String(ls.getItem('IdentifireDebugStage1') || '').toLowerCase() : '';
			return v === '1' || v === 'true' || v === 'yes' || v === 'on';
		} catch (_) { return false; }
	},

	RunSharedNativeCardNormalizer: function (blob, ocr, options) {
		options = options || {};
		if (!(blob instanceof Blob) || !blob.size) return Promise.resolve(null);
		if (this.gCinter.IsHostedBrowser?.()) {
			return this.EnsureOpenCVStage1NormalizerLoaded().then(normalizer=>{
				// The bundled OpenCV runtime may still be initializing. Wait only for its existing module.
				return new Promise((resolve,reject)=>{
					const deadline=Date.now()+15000;
					const ready=()=>{
						if(window.cv?.Mat && window.cv?.imread && window.cv?.imshow) resolve();
						else if(Date.now()>=deadline) reject(new Error('OpenCV cleanup runtime did not initialize'));
						else setTimeout(ready,100);
					};ready();
				}).then(async () => {
					// The existing JS normalizer expects an oriented, OCR-grown work crop.
					// C++ accepts a full scan instead. Restore that caller contract here,
					// rather than feeding a full scan into the tighter internal OCR crop.
					const rect = await this.BuildOCRLooseSeedRectForScan(blob, ocr, options);
					if (!rect) throw new Error('Identifire preprocessing failed: no usable OCR locator geometry in the oriented scan');
					const work = await this.CropImageBlobToRect(blob, rect, {maxSide:options.maxSide,fillStyle:this.GetIdentifirePublisherBorderFillStyle()});
					if (!(work instanceof Blob) || !work.size || !work.__identifireRoughCrop) throw new Error('Identifire preprocessing failed: work crop was not produced');
					// OCR coordinates must belong to the actual pixels entering OpenCV.
					// Reacquire geometry after cropping, never use the full-scan boxes here.
					const workOCR = await this.RunTesseractOCRForBlob(work, 'stage1-precanonical-geometry');
					const dim = await this.GetImageBlobDimensions(work);
					if (!this.NormalizeOCRBoxesForBlobImage(workOCR,dim.width,dim.height,options).length) throw new Error('Identifire preprocessing failed: no usable OCR locator geometry in work crop');
					console.log('[Identifire.Stage1] precanonical work crop', {rect:work.__identifireRoughCrop, geometryWords:workOCR.words?.length || 0, geometryLines:workOCR.lines?.length || 0});
					const result = await normalizer.normalizeCardBlob(work,workOCR,Object.assign({},options,{
						inputIsPrecanonicalWorkCrop:true,ocrSourceWidth:dim.width,ocrSourceHeight:dim.height,
						fillStyle:this.GetIdentifirePublisherBorderFillStyle(),outerBorderPixels:20
					}));
					if (result?.__cinterforgeCrop) {
						result.__cinterforgeCrop.precanonicalWorkCrop = work.__identifireRoughCrop;
						console.log('[Identifire.Stage1] cleanup complete', result.__cinterforgeCrop);
					}
					return result;
				});
			});
		}
		if (window.CINTERFORGE_HOST_MODE !== 'Terminal' && !(window.CinterBridge && CinterBridge.enabled && typeof CinterBridge.request === 'function')) {
			return Promise.reject(new Error('Native C++ normalizer is unavailable'));
		}
		var self = this;
		var maxSide = Math.max(720, Math.min(1280, Number(options.maxSide || 1024) || 1024));

		function blobToRGBA(inputBlob) {
			return self.LoadImageElementFromBlob(inputBlob).then(function (img) {
				var iw = img.naturalWidth || img.width || 1;
				var ih = img.naturalHeight || img.height || 1;
				var scale = Math.min(1, maxSide / Math.max(iw, ih));
				var w = Math.max(1, Math.round(iw * scale));
				var h = Math.max(1, Math.round(ih * scale));
				var canvas = document.createElement('canvas');
				canvas.width = w; canvas.height = h;
				var ctx = canvas.getContext('2d', { willReadFrequently: true });
				if (!ctx) throw new Error('2D canvas unavailable for shared native normalization');
				ctx.drawImage(img, 0, 0, w, h);
				var data = ctx.getImageData(0, 0, w, h).data;
				return { width: w, height: h, rgba: new Uint8Array(data.buffer.slice(0)), sourceWidth: iw, sourceHeight: ih };
			});
		}

		function cacheRGBAForNative(image) {
			var url = (window.CINTERFORGE_HOST_MODE === 'Terminal' ? '/card-service' : '') + '/identifire/native-cache?width=' + encodeURIComponent(image.width) + '&height=' + encodeURIComponent(image.height);
			return fetch(url, {
				method: 'POST',
				body: new Blob([image.rgba], { type: 'application/octet-stream' }),
				cache: 'no-store',
				headers: { 'Content-Type': 'application/octet-stream' }
			}).then(function (response) {
				if (!response.ok) throw new Error('native image cache HTTP ' + response.status);
				return response.json();
			}).then(function (result) {
				if (!result || !result.ok || !result.ref) throw new Error(result && result.error ? result.error : 'native image cache returned no ref');
				return result.ref;
			});
		}

		function normalizedTextBoxes(ocrData, w, h) {
			var source = [];
			if (Array.isArray(ocrData && ocrData.lines) && ocrData.lines.length) source = ocrData.lines;
			else if (Array.isArray(ocrData && ocrData.words)) source = ocrData.words;
			var result = [];
			source.forEach(function (item) {
				var b = item && (item.bbox || item.box || item.boundingBox || item.rect) || item || {};
				var x0 = Number(b.x0 != null ? b.x0 : (b.left != null ? b.left : b.x));
				var y0 = Number(b.y0 != null ? b.y0 : (b.top != null ? b.top : b.y));
				var x1 = Number(b.x1 != null ? b.x1 : (b.right != null ? b.right : (x0 + Number(b.width || 0))));
				var y1 = Number(b.y1 != null ? b.y1 : (b.bottom != null ? b.bottom : (y0 + Number(b.height || 0))));
				if (![x0, y0, x1, y1].every(isFinite) || x1 <= x0 || y1 <= y0) return;
				var confidence = Number(item && (item.confidence != null ? item.confidence : item.conf));
				if (!isFinite(confidence)) confidence = 0.75;
				if (confidence > 1) confidence /= 100;
				result.push([
					Math.max(0, Math.min(1, x0 / w)),
					Math.max(0, Math.min(1, y0 / h)),
					Math.max(0, Math.min(1, x1 / w)),
					Math.max(0, Math.min(1, y1 / h)),
					Math.max(0, Math.min(1, confidence))
				]);
			});
			return result;
		}

		function nativeResponseToBlob(response) {
			var nativeResponse = response && response.result && typeof response.result === 'object' ? response.result : response;
			if (!nativeResponse) return Promise.reject(new Error('Shared C++ normalizer returned no response'));
			if (nativeResponse.ok === false) {
				return Promise.reject(new Error(String(nativeResponse.error || ('Shared C++ normalizer failed with status ' + String(nativeResponse.status != null ? nativeResponse.status : 'unknown')))));
			}
			if (!nativeResponse.output_ref) return Promise.reject(new Error('Shared C++ normalizer returned no Progress image ref'));

			return fetch(String(nativeResponse.output_ref), { cache: 'no-store' }).then(function (fileResponse) {
				if (!fileResponse.ok) throw new Error('normalized Progress image HTTP ' + fileResponse.status);
				return fileResponse.blob();
			}).then(function (out) {
				if (out) out.__sharedNativeAB = {
					confidence: nativeResponse.confidence,
					residualDeskew: nativeResponse.residual_deskew,
					roughQuad: nativeResponse.rough_quad || null,
					refinedQuad: nativeResponse.refined_quad || null,
					width: Number(nativeResponse.width || 0),
					height: Number(nativeResponse.height || 0),
					outputRef: nativeResponse.output_ref
				};
				return out || null;
			});
		}

		var started = Date.now();
		var sharedNativeInput = null;
		return blobToRGBA(blob).then(function (image) {
			sharedNativeInput = image;
			try {
				console.log('[Identifire.NativeCPP] input', {
					sourceWidth: image.sourceWidth,
					sourceHeight: image.sourceHeight,
					bridgeWidth: image.width,
					bridgeHeight: image.height,
					bridgeAspect: image.height ? (image.width / image.height) : 0,
					targetAspect: 2.5 / 3.5,
					transport: 'progress-ref'
				});
			} catch (_) { }
			var text = normalizedTextBoxes(ocr || {}, image.width, image.height);
			if (text.length < 2) throw new Error('Shared C++ normalizer requires at least two OCR geometry observations');
			return cacheRGBAForNative(image).then(function (inputRef) {
				image.rgba = null;
				return self.RequestNativeIdentifire('normalize', {
					width: image.width,
					height: image.height,
					input_ref: inputRef,
					text: text
				});
			});
		}).then(function (response) {
			return nativeResponseToBlob(response).then(function (out) {
				if (out) {
					var outputWidth = Number(out.__sharedNativeAB && out.__sharedNativeAB.width || 0);
					var outputHeight = Number(out.__sharedNativeAB && out.__sharedNativeAB.height || 0);
					var outputAspect = outputHeight ? (outputWidth / outputHeight) : 0;
					var targetAspect = 2.5 / 3.5;
					try {
						console.log('[Identifire.NativeCPP] complete', {
							elapsedMs: Date.now() - started,
							inputBytes: blob.size,
							inputSource: sharedNativeInput ? (sharedNativeInput.sourceWidth + 'x' + sharedNativeInput.sourceHeight) : '',
							inputBridge: sharedNativeInput ? (sharedNativeInput.width + 'x' + sharedNativeInput.height) : '',
							outputBytes: out.size,
							output: outputWidth + 'x' + outputHeight,
							outputAspect: outputAspect,
							targetAspect: targetAspect,
							aspectDelta: outputAspect ? (outputAspect - targetAspect) : null,
							meta: out.__sharedNativeAB
						});
					} catch (_) { }
				}
				return out;
			});
		}).catch(function (error) {
			console.error('[Identifire.NativeCPP] failed', error);
			throw error;
		});
	},

	PrepareIdentifireScanForOCRGuidedCrop: function (blob, imageData, options) {
		// Shared scan entry point; desktop C++ or the existing browser OpenCV adapter.
		// JavaScript is deliberately limited to image transport and OCR acquisition:
		// C++ owns the card crop, edge refinement, perspective correction, residual
		// deskew, trimming and final aspect.  Manual Identifire and Automation both
		// enter through this exact method.
		options = options || {};
		if (!(blob instanceof Blob) || !blob.size || !imageData) return Promise.reject(new Error('Identifire native pipeline requires a valid source image'));
		var self = this;
		var fileName = imageData.file_info && (imageData.file_info.name || imageData.file_info.fileName || imageData.file_info.file_name) || '';
		var orientationMaxSide = Math.max(720, Math.min(1200, Number(options.orientationMaxSide || 900) || 900));
		var nativeMaxSide = Math.max(1200, Math.min(2000, Number(options.nativeMaxSide || 1600) || 1600));
		var started = Date.now();

		function resetFinalOCR() {
			imageData.text = '';
			imageData.words = [];
			imageData.lines = [];
			imageData.paragraphs = [];
			imageData.ocr_source = '';
			imageData._needsCanonicalOcr = true;
			imageData.image_signature = null;
			imageData._identifireImageSignaturePromise = null;
		}

		function scoreOCR(ocr, degrees, plugin) {
			var base = self.ScoreOrientationOCRResult ? self.ScoreOrientationOCRResult(ocr || {}, degrees, plugin || {}) : { score: 0 };
			var words = Array.isArray(ocr && ocr.words) ? ocr.words : [];
			var lines = Array.isArray(ocr && ocr.lines) ? ocr.lines : [];
			var nonEmpty = 0;
			for (var i = 0; i < lines.length; ++i) if (String(lines[i] && lines[i].text || '').trim().length >= 2) nonEmpty++;
			return Number(base && base.score || 0) + Math.min(900, words.length * 16 + nonEmpty * 70);
		}

		function orientationCandidates(rotations, index, out, plugin) {
			if (index >= rotations.length) return Promise.resolve(out);
			var degrees = rotations[index];
			return self.RenderImageBlobForOrientationOCR(blob, degrees, { maxSide: orientationMaxSide, region: 'full' }).then(function (candidateBlob) {
				if (!(candidateBlob instanceof Blob) || !candidateBlob.size) return null;
				return self.RunTesseractOCRForBlob(candidateBlob, 'native-orientation-' + degrees, fileName).then(function (ocr) {
					out.push({ rotationDegrees: degrees, score: scoreOCR(ocr || {}, degrees, plugin), ocr: ocr || {} });
				});
			}).then(function () { return orientationCandidates(rotations, index + 1, out, plugin); });
		}

		resetFinalOCR();
		var plugin = this.GetCurrentIdentifirePlugin ? (this.GetCurrentIdentifirePlugin() || {}) : {};
		return self.GetImageBlobDimensions(blob).then(function (sourceDim) {
			var rotations = self.BuildOrientationRotationOrder ? self.BuildOrientationRotationOrder(sourceDim || {}) : [0, 90, 180, 270];
			return orientationCandidates(rotations, 0, [], plugin);
		}).then(function (results) {
			results = (results || []).filter(function (r) { return r && isFinite(r.score); });
			results.sort(function (a, b) { return Number(b.score || 0) - Number(a.score || 0); });
			if (!results.length) throw new Error('Desktop OCR could not establish source orientation');
			var best = results[0];
			var degrees = ((Number(best.rotationDegrees || 0) % 360) + 360) % 360;
			imageData.orientation_correction = { rotationDegrees: degrees, score: Number(best.score || 0), applied: degrees !== 0, source: self.gCinter.IsHostedBrowser?.() ? 'browser-platform-ocr' : 'desktop-platform-ocr' };
			imageData.crop_light_orientation_candidates = results.map(function (r) { return { rotationDegrees: r.rotationDegrees, score: r.score }; });
			console.log('[Identifire.NativePipeline] orientation selected', imageData.orientation_correction);

			// Render one forward-oriented working image.  Unlike the old JS pipeline,
			// do NOT crop or impose card aspect here; the shared C++ normalizer receives
			// the complete oriented image plus OCR geometry, matching the iOS contract.
			return self.RenderImageBlobForOrientationOCR(blob, degrees, { maxSide: nativeMaxSide, region: 'full' }).then(function (orientedBlob) {
				if (!(orientedBlob instanceof Blob) || !orientedBlob.size) throw new Error('Desktop source orientation render failed');
				return self.RunTesseractOCRForBlob(orientedBlob, 'native-geometry-hints', fileName).then(function (geometryOCR) {
					imageData.crop_precanonical_ocr = geometryOCR || {};
					return self.RunSharedNativeCardNormalizer(orientedBlob, geometryOCR || {}, {
						maxSide: nativeMaxSide
					}).then(function (canonicalBlob) {
						if (!(canonicalBlob instanceof Blob) || !canonicalBlob.size) throw new Error('Card normalizer returned no canonical image');
						imageData.stage1_shared_native_blob = canonicalBlob;
						imageData.stage1_shared_native_meta = canonicalBlob.__sharedNativeAB || null;
						imageData.croppedFile = canonicalBlob;
						imageData.canonicalCropFile = canonicalBlob;
						imageData.crop_rect = canonicalBlob.__sharedNativeAB || canonicalBlob.__cinterforgeCrop || null;
						imageData._identifireOrientationChecked = true;
						imageData._identifireStage1CanonicalReady = true;
						resetFinalOCR();
						console.log('[Identifire.NativePipeline] canonical ready', {
							elapsedMs: Date.now() - started,
							orientationDegrees: degrees,
							geometryWords: Array.isArray(geometryOCR && geometryOCR.words) ? geometryOCR.words.length : 0,
							geometryLines: Array.isArray(geometryOCR && geometryOCR.lines) ? geometryOCR.lines.length : 0,
							native: canonicalBlob.__sharedNativeAB || null
						});
						return canonicalBlob;
					});
				});
			});
		});
	},

	RunIdentifireNativePipeline: function (sourceBlob, imageData, options) {
		// Single Desktop production entry point.  Manual imports and canonical-card
		// Automation call this method; there is intentionally no IdentifirePipeline.js
		// implementation anymore.
		options = options || {};
		var self = this;
		var started = Date.now();
		function emit(stage, detail) {
			if (typeof options.onStage === 'function') {
				try { options.onStage(stage, detail || {}); } catch (_) { }
			}
		}
		if (!(sourceBlob instanceof Blob) || !sourceBlob.size) return Promise.reject(new Error('Identifire native pipeline requires source image bytes'));
		imageData = imageData || {};
		imageData.file = imageData.file || sourceBlob;
		imageData.originalFile = imageData.originalFile || sourceBlob;
		self.lastImageData = imageData;
		emit('cleanup', { imageData: imageData });
		var browser = self.gCinter.IsHostedBrowser?.();
		var cleanup = browser && options.render !== false ? Promise.resolve(self.RenderSourcePreview(imageData)).catch(error=>{console.error('[Identifire] source preview failed',error);}).then(()=>self.PrepareIdentifireScanForOCRGuidedCrop(sourceBlob, imageData, options)) : self.PrepareIdentifireScanForOCRGuidedCrop(sourceBlob, imageData, options);
		return cleanup.then(function (canonicalBlob) {
			if (options.isCurrent && !options.isCurrent()) return null;
			imageData.croppedFile = canonicalBlob;
			imageData.canonicalCropFile = canonicalBlob;
			// The Swift reference computes recognition image signals from the final
			// canonical card image before ranking. Do the same here, at the one shared
			// Desktop entry point used by manual Identifire and Automation.
			// Discard any signature inherited from the source/orientation image: after
			// Stage 1 changes croppedFile it is no longer the image being recognized.
			imageData.image_signature = null;
			imageData._identifireImageSignaturePromise = null;
			self.lastImageData = imageData;
			if (options.render !== false && self.RenderRegistryPreview) self.RenderRegistryPreview(self.currentRecognitionResult || null, canonicalBlob);
			emit('corrected', { imageData: imageData, correctedBlob: canonicalBlob, crop: imageData.crop_rect || null });
			return Promise.resolve(self.EnsureImageRecognitionSignals ? self.EnsureImageRecognitionSignals(imageData) : imageData).then(function () {
				if (options.isCurrent && !options.isCurrent()) return null;
				var sig = imageData.image_signature || null;
				try { console.log('[Identifire.NativePipeline] canonical image signature ready', { source: sig && sig.source || '', ahash: sig && sig.ahash || '', dhash: sig && sig.dhash || '', avg_rgb: sig && sig.avg_rgb || [] }); } catch (_) { }
				emit('recognition', { imageData: imageData, correctedBlob: canonicalBlob, imageSignature: sig });
				return self.RecognizeCurrentImage(imageData, {
					sourceResult: options.sourceResult || null,
					render: options.render !== false,
					skipOrientationCheck: true,
					isCurrent: options.isCurrent
				}).then(function () {
					if (options.isCurrent && !options.isCurrent()) return null;
					var recognition = self.currentRecognitionResult || null;
					var candidates = Array.isArray(self.currentRecognitionCandidates) ? self.currentRecognitionCandidates.slice() : [];
					console.log('[Identifire.NativePipeline] complete', { elapsedMs: Date.now() - started, selectedUci: recognition && recognition.uci || '', candidateCount: candidates.length, imageSignature: imageData.image_signature || null });
					emit('complete', { imageData: imageData, correctedBlob: canonicalBlob, recognition: recognition, candidates: candidates, imageSignature: imageData.image_signature || null });
					return { imageData: imageData, correctedBlob: canonicalBlob, recognition: recognition, candidates: candidates, imageSignature: imageData.image_signature || null };
				});
			});
		});
	},

	DeskewImageBlobForIdentifireCrop: function (blob, options) {
		options = options || {};
		if (!(blob instanceof Blob) || !blob.size || String(blob.type || 'image/').indexOf('image/') !== 0) return Promise.resolve(blob);
		var self = this;
		return this.EstimateScanDeskewAngle(blob, options).then(function (info) {
			var angle = Number(info && info.angle || 0);
			var threshold = Number(options.thresholdDegrees || 0.45);
			if (!isFinite(threshold) || threshold < 0.1) threshold = 0.45;
			if (!isFinite(angle) || Math.abs(angle) < threshold) {
				try { console.log('[Identifire.Deskew] keeping scan angle', info); } catch (_) { }
				return blob;
			}
			var rotateBy = -angle;
			try { console.log('[Identifire.Deskew] deskewing scan before crop', { estimatedAngle: angle, rotateBy: rotateBy, confidence: info && info.confidence, reason: info && info.reason }); } catch (_) { }
			return self.RotateImageBlobByDegrees(blob, rotateBy, { maxSide: options.maxSideForOutput || 2400, fillStyle: options.fillStyle || '#f8f8f8' }).then(function (rotated) {
				if (rotated instanceof Blob && rotated.size) rotated.__identifireDeskew = Object.assign({}, rotated.__identifireDeskew || {}, { estimate: info || {}, appliedBeforeCrop: true });
				return rotated || blob;
			});
		}).catch(function (e) {
			console.warn('[Identifire.Deskew] failed; using original scan', e);
			return blob;
		});
	},

	GetImageBlobDimensions: function (blob) {
		return this.LoadImageElementFromBlob(blob).then(function (img) {
			return { width: img.naturalWidth || img.width || 0, height: img.naturalHeight || img.height || 0 };
		}).catch(function () {
			return { width: 0, height: 0 };
		});
	},

	BuildOrientationRotationOrder: function (dimensions) {
		dimensions = dimensions || {};
		var w = Number(dimensions.width || 0);
		var h = Number(dimensions.height || 0);
		// Desktop inputs can contain a sideways card even when the containing image
		// itself is portrait.  Image dimensions therefore cannot eliminate either
		// quarter-turn.  Every Desktop source uses the same four-way orientation
		// test before entering the shared native normalizer.
		if (w > 0 && h > 0 && w > h * 1.05) return [90, 270, 0, 180];
		return [0, 180, 90, 270];
	},

	RenderImageBlobForOrientationOCR: function (blob, rotationDegrees, options) {
		options = options || {};
		var maxSide = Number(options.maxSide || 640);
		if (!isFinite(maxSide) || maxSide < 240) maxSide = 640;
		var self = this;
		return this.LoadImageElementFromBlob(blob).then(function (img) {
			var radians = ((Number(rotationDegrees || 0) % 360 + 360) % 360) * Math.PI / 180;
			var quarter = Math.round((((Number(rotationDegrees || 0) % 360 + 360) % 360) / 90)) % 4;
			var srcW = img.naturalWidth || img.width || 1;
			var srcH = img.naturalHeight || img.height || 1;
			var rotW = (quarter % 2) ? srcH : srcW;
			var rotH = (quarter % 2) ? srcW : srcH;
			var scale = Math.min(1, maxSide / Math.max(rotW, rotH));
			var outW = Math.max(1, Math.round(rotW * scale));
			var outH = Math.max(1, Math.round(rotH * scale));
			var canvas = document.createElement('canvas');
			canvas.width = outW;
			canvas.height = outH;
			var ctx = canvas.getContext('2d');
			if (!ctx) return null;
			ctx.save();
			ctx.translate(outW * 0.5, outH * 0.5);
			ctx.rotate(radians);
			ctx.drawImage(img, -srcW * scale * 0.5, -srcH * scale * 0.5, srcW * scale, srcH * scale);
			ctx.restore();

			var region = String(options.region || '').toLowerCase();
			if (region === 'bottom-half' || region === 'bottom50' || region === 'bottom') {
				var fraction = Number(options.bottomFraction || 0.55);
				if (!isFinite(fraction) || fraction <= 0 || fraction > 1) fraction = 0.55;
				var cropH = Math.max(1, Math.round(outH * fraction));
				var cropY = Math.max(0, outH - cropH);
				var strip = document.createElement('canvas');
				strip.width = outW;
				strip.height = cropH;
				var stripCtx = strip.getContext('2d');
				if (stripCtx) {
					stripCtx.drawImage(canvas, 0, cropY, outW, cropH, 0, 0, outW, cropH);
					canvas = strip;
				}
			}
			return self.CanvasToImageBlob(canvas, 'image/jpeg', 0.84);
		});
	},

	RotateImageBlobForRecognition: function (blob, rotationDegrees, options) {
		options = options || {};
		var self = this;
		return this.LoadImageElementFromBlob(blob).then(function (img) {
			var degrees = ((Number(rotationDegrees || 0) % 360 + 360) % 360);
			if (degrees === 0) return blob;
			var radians = degrees * Math.PI / 180;
			var quarter = Math.round(degrees / 90) % 4;
			var srcW = img.naturalWidth || img.width || 1;
			var srcH = img.naturalHeight || img.height || 1;
			var rotW = (quarter % 2) ? srcH : srcW;
			var rotH = (quarter % 2) ? srcW : srcH;
			var maxSide = Number(options.maxSide || 0);
			var scale = (isFinite(maxSide) && maxSide > 0 && Math.max(rotW, rotH) > maxSide) ? (maxSide / Math.max(rotW, rotH)) : 1;
			var outW = Math.max(1, Math.round(rotW * scale));
			var outH = Math.max(1, Math.round(rotH * scale));
			var canvas = document.createElement('canvas');
			canvas.width = outW;
			canvas.height = outH;
			var ctx = canvas.getContext('2d');
			if (!ctx) return blob;
			ctx.save();
			ctx.translate(outW * 0.5, outH * 0.5);
			ctx.rotate(radians);
			ctx.drawImage(img, -srcW * scale * 0.5, -srcH * scale * 0.5, srcW * scale, srcH * scale);
			ctx.restore();
			return self.CanvasToImageBlob(canvas, blob.type || 'image/jpeg', 0.94).then(function (rotated) {
				if (rotated instanceof Blob && rotated.size) {
					rotated.__cinterforgeCrop = Object.assign({}, blob.__cinterforgeCrop || {}, {
						orientationCorrected: true,
						orientationRotationDegrees: degrees,
						orientationVersion: 'identifire-orientation-v1',
						inputWidth: srcW,
						inputHeight: srcH,
						outputWidth: outW,
						outputHeight: outH
					});
					return rotated;
				}
				return blob;
			});
		});
	},

	ScoreOrientationOCRResult: function (ocr, rotationDegrees, plugin) {
		var text = String(ocr && ocr.text || '');
		var normalized = this.NormalizeRecognitionText ? this.NormalizeRecognitionText(text) : text.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
		var words = Array.isArray(ocr && ocr.words) ? ocr.words : [];
		var lines = Array.isArray(ocr && ocr.lines) ? ocr.lines : [];
		var alphaWords = 0, confidentWords = 0, confSum = 0, confCount = 0;
		for (var i = 0; i < words.length; i++) {
			var w = words[i] || {};
			var wt = String(w.text || '').trim();
			if (!/[A-Za-z]{2,}/.test(wt)) continue;
			alphaWords++;
			var c = Number(w.confidence);
			if (isFinite(c) && c > -1) { confSum += c; confCount++; if (c >= 45) confidentWords++; }
		}
		var avgConf = confCount ? (confSum / confCount) : Number(ocr && ocr.confidence || 0);
		if (!isFinite(avgConf)) avgConf = 0;
		var tokenHits = 0;
		var cardWords = ['instant', 'sorcery', 'creature', 'artifact', 'enchantment', 'planeswalker', 'land', 'basic', 'legendary', 'counter', 'target', 'spell', 'battlefield', 'graveyard', 'library', 'flying', 'vigilance', 'trample', 'haste', 'mana', 'draw', 'discard', 'exile', 'token', 'power', 'toughness'];
		for (var t = 0; t < cardWords.length; t++) if (normalized.indexOf(cardWords[t]) >= 0) tokenHits++;
		var printHints = this.ExtractRecognitionPrintHints ? this.ExtractRecognitionPrintHints(text) : { hasSetCode: false, hasCollectorNumber: false };
		var score = 0;
		score += Math.min(400, normalized.length * 2);
		score += Math.min(900, alphaWords * 55);
		score += Math.min(900, confidentWords * 85);
		score += Math.min(700, lines.length * 90);
		score += Math.round(Math.max(0, avgConf) * 9);
		score += tokenHits * 260;
		if (printHints.hasSetCode) score += 450;
		if (printHints.hasCollectorNumber) score += 650;
		if (printHints.hasSetCode && printHints.hasCollectorNumber) score += 900;
		try {
			if (plugin && typeof plugin.ScoreIdentifireOrientationOCR === 'function') {
				var pluginScore = Number(plugin.ScoreIdentifireOrientationOCR(ocr, { rotationDegrees: rotationDegrees, normalizedText: normalized, printHints: printHints }));
				if (isFinite(pluginScore)) score += pluginScore;
			}
		} catch (e) { console.warn('[Identifire.Orientation] plugin orientation score failed', e); }
		return { score: score, avgConfidence: avgConf, alphaWords: alphaWords, confidentWords: confidentWords, lines: lines.length, tokenHits: tokenHits, printHints: printHints };
	},

	AttachOCRSignalsToImageData: function (imageData, ocr, source) {
		if (!imageData || !ocr) return imageData;
		imageData.text = ocr.text || '';
		imageData.words = Array.isArray(ocr.words) ? ocr.words : [];
		imageData.lines = Array.isArray(ocr.lines) ? ocr.lines : [];
		imageData.paragraphs = Array.isArray(ocr.paragraphs) ? ocr.paragraphs : [];
		imageData.ocr_source = source || ocr.source || imageData.ocr_source || '';
		return imageData;
	},

	EnsureCardOrientationForRecognition: function (imageData, options) {
		options = options || {};
		if (!imageData) return Promise.resolve(imageData);
		if (imageData._identifireOrientationChecked === true) return Promise.resolve(imageData);
		if (imageData._identifireOrientationPromise) return imageData._identifireOrientationPromise;
		var sourceBlob = imageData.croppedFile instanceof Blob ? imageData.croppedFile : (imageData.file instanceof Blob ? imageData.file : (imageData.originalFile instanceof Blob ? imageData.originalFile : null));
		if (!(sourceBlob instanceof Blob) || !sourceBlob.size || String(sourceBlob.type || 'image/').indexOf('image/') !== 0) {
			imageData._identifireOrientationChecked = true;
			return Promise.resolve(imageData);
		}
		if (this.IsLikelyCardBackImageData && this.IsLikelyCardBackImageData(imageData)) {
			imageData._identifireOrientationChecked = true;
			return Promise.resolve(imageData);
		}
		var self = this;
		var fileName = imageData.file_info && (imageData.file_info.name || imageData.file_info.fileName || imageData.file_info.file_name) || '';
		var plugin = this.GetCurrentIdentifirePlugin ? (this.GetCurrentIdentifirePlugin() || {}) : {};
		var p = this.GetImageBlobDimensions(sourceBlob).then(function (dim) {
			var rotations = self.BuildOrientationRotationOrder ? self.BuildOrientationRotationOrder(dim || {}) : [0, 180];
			// Only use this pass to decide orientation.  It is intentionally low-res
			// and bottom-half biased, so never let its OCR text become the final OCR
			// for recognition.  Full OCR runs exactly once after the chosen rotation.
			var results = [];
			var chain = Promise.resolve(true);
			try { console.log('[Identifire.Orientation] checking card orientation', { file: fileName, source: imageData.croppedFile instanceof Blob ? 'cropped' : 'original', size: sourceBlob.size, rotations: rotations }); } catch (_) { }
			rotations.forEach(function (degrees) {
				chain = chain.then(function () {
					return self.RenderImageBlobForOrientationOCR(sourceBlob, degrees, { maxSide: 560, region: 'bottom-half', bottomFraction: 0.58 }).then(function (candidateBlob) {
						if (!(candidateBlob instanceof Blob) || !candidateBlob.size) return null;
						return self.RunTesseractOCRForBlob(candidateBlob, 'orientation-light-' + degrees, fileName).then(function (ocr) {
							var scoreInfo = self.ScoreOrientationOCRResult ? self.ScoreOrientationOCRResult(ocr || {}, degrees, plugin) : { score: 0 };
							results.push({ rotationDegrees: degrees, ocr: ocr, scoreInfo: scoreInfo, score: scoreInfo.score || 0 });
							try { console.log('[Identifire.Orientation] light candidate', { file: fileName, rotationDegrees: degrees, score: scoreInfo.score || 0, avgConfidence: scoreInfo.avgConfidence || 0, alphaWords: scoreInfo.alphaWords || 0, lines: scoreInfo.lines || 0, tokenHits: scoreInfo.tokenHits || 0, textSample: String(ocr && ocr.text || '').slice(0, 120) }); } catch (_) { }
							return null;
						});
					});
				});
			});
			return chain.then(function () {
				results.sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
				var best = results[0] || null;
				var baseline = null;
				for (var i = 0; i < results.length; i++) if (results[i].rotationDegrees === 0) { baseline = results[i]; break; }
				var bestDeg = best ? ((Number(best.rotationDegrees || 0) % 360 + 360) % 360) : 0;
				var baseScore = baseline ? Number(baseline.score || 0) : 0;
				var bestScore = best ? Number(best.score || 0) : 0;
				var bestBeatsBaseline = !!(best && bestDeg !== 0 && (bestScore >= baseScore + 550 || bestScore >= Math.max(1400, baseScore * 1.50)));
				var shouldRotate = bestDeg !== 0 && (!baseline || bestBeatsBaseline);
				imageData.orientation_candidates = results.map(function (r) { return { rotationDegrees: r.rotationDegrees, score: r.score, scoreInfo: r.scoreInfo }; });
				if (!best || !shouldRotate) {
					imageData.orientation_correction = { rotationDegrees: 0, score: bestScore, baselineScore: baseScore, applied: false, lightOnly: true };
					// Any OCR attached before this point may have come from the raw scan,
					// filename/drop import, or the wrong pre-crop image.  Do not use it as
					// final recognition text.  The recognition path will run one canonical
					// OCR pass on the corrected/cropped card only.
					imageData._needsCanonicalOcr = true;
					imageData._identifireOrientationChecked = true;
					try { console.log('[Identifire.Orientation] keeping current orientation; final OCR still required', imageData.orientation_correction); } catch (_) { }
					return imageData;
				}
				return self.RotateImageBlobForRecognition(sourceBlob, bestDeg, { maxSide: 1800 }).then(function (rotatedBlob) {
					if (rotatedBlob instanceof Blob && rotatedBlob.size) {
						imageData.croppedFile = rotatedBlob;
						imageData.file = rotatedBlob;
						imageData.crop_rect = rotatedBlob.__cinterforgeCrop || imageData.crop_rect || null;
						// The image hash belongs to the old orientation; recompute after rotation.
						imageData.image_signature = null;
					}
					imageData.orientation_correction = { rotationDegrees: bestDeg, score: bestScore, baselineScore: baseScore, applied: true, lightOnly: true };
					try { console.log('[Identifire.Orientation] rotating scan before recognition OCR', imageData.orientation_correction); } catch (_) { }
					imageData.text = '';
					imageData.words = [];
					imageData.lines = [];
					imageData.paragraphs = [];
					imageData.ocr_source = '';
					imageData._needsCanonicalOcr = true;
					imageData._identifireOrientationChecked = true;
					return imageData;
				});
			});
		});
		imageData._identifireOrientationPromise = p.catch(function (e) {
			console.warn('[Identifire.Orientation] orientation check failed; continuing with existing image/OCR', e);
			imageData._identifireOrientationChecked = true;
			return imageData;
		}).finally(function () {
			imageData._identifireOrientationPromise = null;
		});
		return imageData._identifireOrientationPromise;
	},

	HasRecognitionSignals: function (imageData) {
		if (!imageData) return false;
		if (imageData._needsCanonicalOcr === true) return false;
		if (String(imageData.text || '').replace(/\s+/g, '').length >= 3) return true;
		if (Array.isArray(imageData.words) && imageData.words.length) return true;
		if (Array.isArray(imageData.lines) && imageData.lines.length) return true;
		return false;
	},

	GetSharedTesseractWorker: function () {
		if (typeof Tesseract === 'undefined' || !Tesseract || typeof Tesseract.createWorker !== 'function') {
			return Promise.resolve(null);
		}
		if (this._sharedTesseractWorker && this._sharedTesseractWorkerReady === true) return Promise.resolve(this._sharedTesseractWorker);
		if (this._sharedTesseractWorkerPromise) return this._sharedTesseractWorkerPromise;
		var self = this;
		try { console.log('[Identifire.OCR] initializing shared Tesseract worker'); } catch (_) { }
		this._sharedTesseractLastLog = this._sharedTesseractLastLog || {};
		this._sharedTesseractWorkerPromise = Promise.resolve(Tesseract.createWorker('eng', 1, {
			logger: function (m) {
				try {
					if (!m || (m.status !== 'recognizing text' && m.status !== 'loading tesseract core' && m.status !== 'initializing api')) return;
					var progress = Number(m.progress || 0);
					var bucket = m.status === 'recognizing text' ? Math.floor(progress * 4) : -1;
					var key = String(m.status) + ':' + bucket;
					if (self._sharedTesseractLastLog[key]) return;
					self._sharedTesseractLastLog[key] = true;
					console.debug('[Identifire.OCR]', 'shared-worker', m);
				} catch (_) { }
			}
		})).then(function (worker) {
			self._sharedTesseractWorker = worker;
			self._sharedTesseractWorkerReady = true;
			try {
				if (worker && typeof worker.setParameters === 'function') {
					worker.setParameters({
						preserve_interword_spaces: '1'
					});
				}
			} catch (_) { }
			try { console.log('[Identifire.OCR] shared Tesseract worker ready'); } catch (_) { }
			return worker;
		}).catch(function (e) {
			self._sharedTesseractWorker = null;
			self._sharedTesseractWorkerReady = false;
			console.warn('[Identifire.OCR] shared worker init failed', e);
			return null;
		}).finally(function () {
			self._sharedTesseractWorkerPromise = null;
		});
		return this._sharedTesseractWorkerPromise;
	},

	RunTesseractOCRForBlob: function (blob, label, fileName) {
		label = label || 'identifire';
		fileName = fileName || '';
		if (!(blob instanceof Blob)) return Promise.resolve(null);
		if (typeof Tesseract === 'undefined' || !Tesseract || typeof Tesseract.createWorker !== 'function') {
			try { console.warn('[Identifire.OCR] unavailable', { label: label, file: fileName, reason: 'Tesseract.createWorker missing' }); } catch (_) { }
			return Promise.resolve(null);
		}
		var self = this;
		var isStage1OCR = /^stage1-/i.test(String(label || ''));
		var ocrLogEnabled = !isStage1OCR || (this.IsIdentifireStage1LoggingEnabled && this.IsIdentifireStage1LoggingEnabled());
		if (ocrLogEnabled) { try { console.log('[Identifire.OCR] start', { label: label, file: fileName, size: blob.size, type: blob.type, sharedWorker: true }); } catch (_) { } }
		return this.GetSharedTesseractWorker().then(function (worker) {
			if (!worker || typeof worker.recognize !== 'function') return null;
			self._ocrQueue = self._ocrQueue || Promise.resolve(true);
			var run = self._ocrQueue.then(function () { return worker.recognize(blob); });
			self._ocrQueue = run.catch(function () { return true; });
			return run;
		}).then(function (recognized) {
			if (!recognized) return null;
			var data = recognized && recognized.data ? recognized.data : {};
			var result = {
				text: String(data.text || ''),
				words: Array.isArray(data.words) ? data.words : [],
				lines: Array.isArray(data.lines) ? data.lines : [],
				paragraphs: Array.isArray(data.paragraphs) ? data.paragraphs : [],
				confidence: Number(data.confidence || 0),
				source: label
			};
			if (ocrLogEnabled) { try { console.log('[Identifire.OCR] done', { label: label, file: fileName, textLength: result.text.length, textSample: result.text.slice(0, 180), words: result.words.length, lines: result.lines.length, paragraphs: result.paragraphs.length }); } catch (_) { } }
			return result;
		}).catch(function (e) {
			try { console.warn('[Identifire.OCR] failed', { label: label, file: fileName, error: e && e.message ? e.message : String(e), resettingSharedWorker: true }); } catch (_) { }
			try { if (self._sharedTesseractWorker && typeof self._sharedTesseractWorker.terminate === 'function') self._sharedTesseractWorker.terminate(); } catch (_) { }
			self._sharedTesseractWorker = null;
			self._sharedTesseractWorkerReady = false;
			self._sharedTesseractWorkerPromise = null;
			return null;
		});
	},
	EnsureRecognitionSignals: function (imageData, options) {
		options = options || {};
		if (this.HasRecognitionSignals && this.HasRecognitionSignals(imageData)) return Promise.resolve(imageData);
		if (!imageData) return Promise.resolve(imageData);
		if (imageData._identifireOcrPromise) return imageData._identifireOcrPromise;
		var fileName = imageData.file_info && (imageData.file_info.name || imageData.file_info.fileName || imageData.file_info.file_name) || '';
		var forceCanonical = imageData._needsCanonicalOcr === true || options.forceCanonicalOcr === true;
		if (forceCanonical) {
			imageData.text = '';
			imageData.words = [];
			imageData.lines = [];
			imageData.paragraphs = [];
			imageData.ocr_source = '';
		}
		var candidates = [];
		if (imageData.croppedFile instanceof Blob) candidates.push({ blob: imageData.croppedFile, label: forceCanonical ? 'canonical-cropped-card' : 'cropped-card' });
		if (!forceCanonical && imageData.originalFile instanceof Blob) candidates.push({ blob: imageData.originalFile, label: 'original-scan' });
		else if (!forceCanonical && imageData.file instanceof Blob) candidates.push({ blob: imageData.file, label: 'image-file' });
		if (!candidates.length) return Promise.resolve(imageData);
		var self = this;
		var index = 0;
		function tryNext() {
			if (index >= candidates.length) {
				try { console.warn('[Identifire.OCR] no usable OCR from available images', { file: fileName, tried: candidates.map(function (c) { return c.label; }) }); } catch (_) { }
				return imageData;
			}
			var c = candidates[index++];
			return self.PrepareRecognitionOCRBlob(c.blob, c.label, { targetLongSide: 2600 }).then(function (ocrBlob) {
				var ocrLabel = c.label;
				try {
					if (ocrBlob && ocrBlob.__identifireRecognitionUpscale) ocrLabel = c.label + '-hires';
				} catch (_) { }
				return self.RunTesseractOCRForBlob(ocrBlob || c.blob, ocrLabel, fileName);
			}).then(function (ocr) {
				var usable = !!(ocr && (String(ocr.text || '').replace(/\s+/g, '').length >= 3 || (Array.isArray(ocr.words) && ocr.words.length) || (Array.isArray(ocr.lines) && ocr.lines.length)));
				if (!usable) return tryNext();
				imageData.text = ocr.text || '';
				imageData.words = Array.isArray(ocr.words) ? ocr.words : [];
				imageData.lines = Array.isArray(ocr.lines) ? ocr.lines : [];
				imageData.paragraphs = Array.isArray(ocr.paragraphs) ? ocr.paragraphs : [];
				imageData.ocr_source = ocr.source || c.label;
				imageData._needsCanonicalOcr = false;
				try { console.log('[Identifire.OCR] attached recognition signals', { file: fileName, source: imageData.ocr_source, textLength: imageData.text.length, words: imageData.words.length, lines: imageData.lines.length }); } catch (_) { }
				return imageData;
			});
		}
		imageData._identifireOcrPromise = tryNext().finally(function () { imageData._identifireOcrPromise = null; });
		return imageData._identifireOcrPromise;
	},

	NormalizeImageSignatureHex: function (value) {
		if (value === null || value === undefined) return '';
		if (Array.isArray(value)) value = value.join('\n');
		if (typeof value === 'object') value = value.hex || value.hash || value.value || value.signature || '';
		var s = String(value || '').trim().toLowerCase().replace(/^0x/, '').replace(/[^0-9a-f]/g, '');
		return s.length >= 8 ? s : '';
	},

	ComputeImageHashForBlob: function (blob, label) {
		label = label || 'image';
		if (!(blob instanceof Blob) || !blob.size) return Promise.resolve(null);
		var self = this;
		return new Promise(function (resolve) {
			var url = '';
			try {
				url = URL.createObjectURL(blob);
				var img = new Image();
				img.onload = function () {
					try {
						var canvas = document.createElement('canvas');
						canvas.width = 9;
						canvas.height = 8;
						var ctx = canvas.getContext('2d', { willReadFrequently: true });
						if (!ctx) { try { URL.revokeObjectURL(url); } catch (_) { } resolve(null); return; }
						ctx.drawImage(img, 0, 0, 9, 8);
						var d = ctx.getImageData(0, 0, 9, 8).data;
						var gray = [];
						for (var i = 0; i < d.length; i += 4) gray.push(Math.round(d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114));
						var bits = '';
						for (var y = 0; y < 8; y++) {
							for (var x = 0; x < 8; x++) bits += gray[y * 9 + x] > gray[y * 9 + x + 1] ? '1' : '0';
						}
						function bitsToHex(bitString) {
							var hex = '';
							for (var b = 0; b < bitString.length; b += 4) hex += parseInt(bitString.slice(b, b + 4), 2).toString(16);
							return hex;
						}
						var dhash = bitsToHex(bits);

						var ac = document.createElement('canvas');
						ac.width = 8; ac.height = 8;
						var actx = ac.getContext('2d', { willReadFrequently: true });
						actx.drawImage(img, 0, 0, 8, 8);
						var ad = actx.getImageData(0, 0, 8, 8).data;
						var vals = [], sum = 0;
						for (var ai = 0; ai < ad.length; ai += 4) { var g = Math.round(ad[ai] * 0.299 + ad[ai + 1] * 0.587 + ad[ai + 2] * 0.114); vals.push(g); sum += g; }
						var avg = sum / Math.max(1, vals.length);
						var abits = vals.map(function (v) { return v >= avg ? '1' : '0'; }).join('\n');
						var ahash = bitsToHex(abits);

						// Generic color signature. The existing aHash/dHash path is luminance-only,
						// so a blue card and a red card with similar value/layout can look close.
						// This does not use Magic-specific color identity; it is just image color.
						var colorHistogram = null, avgRgb = null, dominantHue = -1;
						try {
							function rgbToHueSatVal(r, g, b) {
								r /= 255; g /= 255; b /= 255;
								var max = Math.max(r, g, b), min = Math.min(r, g, b), dlt = max - min;
								var h = 0;
								if (dlt > 0.0001) {
									if (max === r) h = ((g - b) / dlt) % 6;
									else if (max === g) h = (b - r) / dlt + 2;
									else h = (r - g) / dlt + 4;
									h *= 60;
									if (h < 0) h += 360;
								}
								return { h: h, s: max <= 0 ? 0 : dlt / max, v: max };
							}
							var cc = document.createElement('canvas');
							cc.width = 16; cc.height = 16;
							var cctx = cc.getContext('2d', { willReadFrequently: true });
							if (cctx) {
								cctx.drawImage(img, 0, 0, 16, 16);
								var cd = cctx.getImageData(0, 0, 16, 16).data;
								var hist = new Array(12).fill(0), weightSum = 0, rr = 0, gg = 0, bb = 0, nn = 0;
								for (var ci = 0; ci < cd.length; ci += 4) {
									var cr = cd[ci], cg = cd[ci + 1], cb = cd[ci + 2];
									rr += cr; gg += cg; bb += cb; nn++;
									var hsv = rgbToHueSatVal(cr, cg, cb);
									var wt = Math.max(0, hsv.s) * Math.max(0.05, hsv.v);
									if (wt <= 0.04) continue;
									var bin = Math.max(0, Math.min(11, Math.floor(hsv.h / 30)));
									hist[bin] += wt;
									weightSum += wt;
								}
								if (nn > 0) avgRgb = [Math.round(rr / nn), Math.round(gg / nn), Math.round(bb / nn)];
								if (weightSum > 0) {
									var maxBin = 0;
									for (var hi = 0; hi < hist.length; hi++) { hist[hi] = Number((hist[hi] / weightSum).toFixed(4)); if (hist[hi] > hist[maxBin]) maxBin = hi; }
									colorHistogram = hist;
									dominantHue = maxBin * 30 + 15;
								}
							}
						} catch (colorError) {
							try { console.warn('[Identifire.ImageRecognition] color signature failed', { label: label, error: colorError && colorError.message ? colorError.message : String(colorError) }); } catch (_) { }
						}

						try { URL.revokeObjectURL(url); } catch (_) { }
						var result = { source: label, ahash: self.NormalizeImageSignatureHex(ahash), dhash: self.NormalizeImageSignatureHex(dhash), width: img.naturalWidth || img.width || 0, height: img.naturalHeight || img.height || 0 };
						if (colorHistogram && colorHistogram.length) result.color_histogram = colorHistogram;
						if (avgRgb && avgRgb.length) result.avg_rgb = avgRgb;
						if (dominantHue >= 0) result.dominant_hue = dominantHue;
						try { console.log('[Identifire.ImageRecognition] hash', result); } catch (_) { }
						resolve(result);
					} catch (e) {
						try { URL.revokeObjectURL(url); } catch (_) { }
						console.warn('[Identifire.ImageRecognition] hash failed', { label: label, error: e && e.message ? e.message : String(e) });
						resolve(null);
					}
				};
				img.onerror = function () { try { URL.revokeObjectURL(url); } catch (_) { } resolve(null); };
				img.src = url;
			} catch (e) {
				try { if (url) URL.revokeObjectURL(url); } catch (_) { }
				console.warn('[Identifire.ImageRecognition] setup failed', e);
				resolve(null);
			}
		});
	},

	EnsureImageRecognitionSignals: function (imageData) {
		if (!imageData) return Promise.resolve(imageData);
		if (imageData.image_signature && (imageData.image_signature.ahash || imageData.image_signature.dhash)) return Promise.resolve(imageData);
		if (imageData._identifireImageSignaturePromise) return imageData._identifireImageSignaturePromise;
		var blob = imageData.croppedFile instanceof Blob ? imageData.croppedFile : (imageData.file instanceof Blob ? imageData.file : (imageData.originalFile instanceof Blob ? imageData.originalFile : null));
		if (!(blob instanceof Blob)) return Promise.resolve(imageData);
		var self = this;
		imageData._identifireImageSignaturePromise = this.ComputeImageHashForBlob(blob, imageData.croppedFile instanceof Blob ? 'cropped-card' : 'source-image').then(function (sig) {
			if (sig && (sig.ahash || sig.dhash)) {
				imageData.image_signature = sig;
				try { console.log('[Identifire.ImageRecognition] attached image signature', { source: sig.source, ahash: sig.ahash, dhash: sig.dhash, width: sig.width, height: sig.height }); } catch (_) { }
			}
			return imageData;
		}).finally(function () { imageData._identifireImageSignaturePromise = null; });
		return imageData._identifireImageSignaturePromise;
	},

	HammingHexDistance: function (a, b) {
		a = this.NormalizeImageSignatureHex(a);
		b = this.NormalizeImageSignatureHex(b);
		if (!a || !b) return 9999;
		var len = Math.min(a.length, b.length);
		if (len < 8) return 9999;
		var dist = Math.abs(a.length - b.length) * 4;
		for (var i = 0; i < len; i++) {
			var x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
			dist += ((x & 1) ? 1 : 0) + ((x & 2) ? 1 : 0) + ((x & 4) ? 1 : 0) + ((x & 8) ? 1 : 0);
		}
		return dist;
	},

	BuildRecognitionSearchText: function (imageData) {
		imageData = imageData || {};
		var parts = [];

		// IMPORTANT: recognition must be based on recognized card text/signals, not
		// the scan filename. A filename like "Scan 1.jpeg" was matching arbitrary
		// registry search tokens and producing false positives such as Tempest Hart.
		if (imageData.text) parts.push(imageData.text);
		try {
			var lines = Array.isArray(imageData.lines) ? imageData.lines : [];
			for (var i = 0; i < Math.min(lines.length, 24); i++) {
				if (lines[i] && lines[i].text) parts.push(lines[i].text);
			}
			var words = Array.isArray(imageData.words) ? imageData.words : [];
			for (var w = 0; w < Math.min(words.length, 80); w++) {
				if (words[w] && words[w].text) parts.push(words[w].text);
			}
		} catch (_) { }
		return parts.join(" ");
	},

	NormalizeRecognitionText: function (value) {
		return String(value || "").toLowerCase().replace(/\.[a-z0-9]{2,5}$/i, " ").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
	},


	NormalizeRecognitionCompact: function (value) {
		return this.NormalizeRecognitionText(value).replace(/\s+/g, '');
	},

	RecognitionEditDistanceBounded: function (a, b, limit) {
		a = String(a || '');
		b = String(b || '');
		limit = Math.max(0, Number(limit == null ? 3 : limit));
		if (a === b) return 0;
		if (Math.abs(a.length - b.length) > limit) return limit + 1;
		var prev = [];
		for (var j = 0; j <= b.length; j++) prev[j] = j;
		for (var i = 1; i <= a.length; i++) {
			var cur = [i];
			var rowMin = cur[0];
			for (var k = 1; k <= b.length; k++) {
				var cost = a.charAt(i - 1) === b.charAt(k - 1) ? 0 : 1;
				var v = Math.min(prev[k] + 1, cur[k - 1] + 1, prev[k - 1] + cost);
				cur[k] = v;
				if (v < rowMin) rowMin = v;
			}
			if (rowMin > limit) return limit + 1;
			prev = cur;
		}
		return prev[b.length];
	},

	BuildOCRNameMatchVariants: function (normalizedName) {
		var compact = this.NormalizeRecognitionCompact ? this.NormalizeRecognitionCompact(normalizedName) : String(normalizedName || '').replace(/\s+/g, '');
		var variants = [];
		function add(v) { v = String(v || '').trim(); if (v && v.length >= 4 && variants.indexOf(v) < 0) variants.push(v); }
		function addFamily(v) {
			v = String(v || '').trim();
			if (!v || v.length < 4) return;
			add(v);
			// Common OCR confusions on tiny trading-card titles: "rn" merges into "m"
			// and word spaces disappear.  Keep this matching-only; never rewrite OCR text.
			add(v.replace(/m/g, 'rn'));
			add(v.replace(/rn/g, 'm'));
			add(v.replace(/cl/g, 'd'));
			add(v.replace(/0/g, 'o').replace(/1/g, 'l'));
		}
		addFamily(compact);
		// Title OCR often appends collector/noise digits: "Stemscolding 00".
		// Strip a numeric suffix for matching only so "stemscolding00" can recover
		// "sternscolding" via the m<->rn confusion above.
		addFamily(compact.replace(/[0-9]+$/g, ''));
		return variants;
	},


	NormalizeIdentifireCollectorNumber: function (value) {
		var text = String(value || '').trim().toLowerCase();
		if (!text) return '';
		text = text.replace(/[^0-9a-z]/g, '');
		var m = text.match(/^(\d+)/);
		if (!m) return text;
		var n = String(parseInt(m[1], 10));
		return n === 'NaN' ? text : n;
	},

	NormalizeIdentifireSetCode: function (value) {
		var text = String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
		if (text.indexOf('ef') === 0 && text.length > 2) text = text.substring(2);
		return text;
	},

	GetOCRLineTextByRegion: function (imageData, region) {
		if (!imageData || !Array.isArray(imageData.lines) || !imageData.lines.length) return '';
		var lines = imageData.lines;
		var maxY = 0;
		function bounds(line) {
			line = line || {};
			var b = line.bbox || line.boundingBox || line.box || line.bounds || null;
			var y0 = Number((b && (b.y0 !== undefined ? b.y0 : (b.top !== undefined ? b.top : b.y))) || line.y0 || line.top || 0);
			var y1 = Number((b && (b.y1 !== undefined ? b.y1 : (b.bottom !== undefined ? b.bottom : ((b.y || 0) + (b.h || b.height || 0))))) || line.y1 || line.bottom || y0);
			if (!isFinite(y0)) y0 = 0;
			if (!isFinite(y1) || y1 < y0) y1 = y0;
			return { y0: y0, y1: y1, cy: (y0 + y1) * 0.5 };
		}
		for (var i = 0; i < lines.length; i++) { var bb = bounds(lines[i]); if (bb.y1 > maxY) maxY = bb.y1; }
		if (maxY <= 0) return lines.map(function (l) { return String(l && l.text || ''); }).join('\n');
		var wantBottom = String(region || '').toLowerCase().indexOf('bottom') >= 0;
		var wantTop = String(region || '').toLowerCase().indexOf('top') >= 0;
		var threshold = maxY * 0.50;
		var out = [];
		for (var j = 0; j < lines.length; j++) {
			var line = lines[j] || {};
			var b2 = bounds(line);
			if (wantBottom && b2.cy < threshold) continue;
			if (wantTop && b2.cy > threshold) continue;
			out.push(String(line.text || '').trim());
		}
		return out.filter(Boolean).join('\n');
	},

	CollectRecognitionOCRLinesForIOSHints: function (imageDataOrText) {
		var out = [];
		function number(v, fallback) { v = Number(v); return isFinite(v) ? v : Number(fallback || 0); }
		function bounds(item) {
			item = item || {};
			var b = item.bbox || item.boundingBox || item.box || item.bounds || item.rect || null;
			var x0 = number((b && (b.x0 !== undefined ? b.x0 : (b.left !== undefined ? b.left : b.x))) || item.x0 || item.left, 0);
			var y0 = number((b && (b.y0 !== undefined ? b.y0 : (b.top !== undefined ? b.top : b.y))) || item.y0 || item.top, 0);
			var x1 = number((b && (b.x1 !== undefined ? b.x1 : (b.right !== undefined ? b.right : ((b.x || 0) + (b.width || b.w || 0))))) || item.x1 || item.right, x0);
			var y1 = number((b && (b.y1 !== undefined ? b.y1 : (b.bottom !== undefined ? b.bottom : ((b.y || 0) + (b.height || b.h || 0))))) || item.y1 || item.bottom, y0);
			if (x1 < x0) { var tx = x0; x0 = x1; x1 = tx; }
			if (y1 < y0) { var ty = y0; y0 = y1; y1 = ty; }
			return { x0: x0, y0: y0, x1: x1, y1: y1, cx: (x0 + x1) * 0.5, cy: (y0 + y1) * 0.5, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
		}
		if (imageDataOrText && typeof imageDataOrText === 'object' && Array.isArray(imageDataOrText.lines) && imageDataOrText.lines.length) {
			var maxY = 0;
			for (var i = 0; i < imageDataOrText.lines.length; i++) {
				var line = imageDataOrText.lines[i] || {};
				var text = String(line.text || '').trim();
				if (!text) continue;
				var bb = bounds(line);
				if (bb.y1 > maxY) maxY = bb.y1;
				out.push({ text: text, bounds: bb, originalIndex: i, source: 'ocr-line' });
			}
			out.forEach(function (l) { l.topFraction = maxY > 0 ? (l.bounds.cy / maxY) : 0.5; });
			out.sort(function (a, b) { return (a.bounds.y0 - b.bounds.y0) || (a.bounds.x0 - b.bounds.x0) || (a.originalIndex - b.originalIndex); });
			return out;
		}
		String(imageDataOrText && typeof imageDataOrText === 'object' ? (imageDataOrText.text || '') : (imageDataOrText || ''))
			.split(/\r?\n/g)
			.map(function (line) { return String(line || '').trim(); })
			.filter(Boolean)
			.forEach(function (line, idx) { out.push({ text: line, bounds: { x0: 0, y0: idx, x1: 0, y1: idx, cx: 0, cy: idx, width: 0, height: 0 }, originalIndex: idx, topFraction: 0.5, source: 'text-line' }); });
		return out;
	},

	ExtractRecognitionNameCandidates: function (imageDataOrText) {
		var lines = this.CollectRecognitionOCRLinesForIOSHints ? this.CollectRecognitionOCRLinesForIOSHints(imageDataOrText) : [];
		var seen = {}, out = [];
		var self = this;
		function normalize(line) { return self.NormalizeRecognitionText ? self.NormalizeRecognitionText(line) : String(line || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
		function usableTitlePrefix(line) {
			line = String(line || '').trim();
			if (!line) return '';
			// Tesseract often merges the title line with the type line.  Do not throw the
			// whole line away just because it contains "Legendary Creature" / "Instant".
			// Keep the title-side prefix, which recovers cards like "Bilbo, Retired Burglar".
			var split = line.split(/\b(?:legendary\s+)?(?:artifact|battle|basic|creature|enchantment|instant|kindred|land|planeswalker|sorcery|tribal)\b/i)[0];
			if (split && normalize(split).length >= 3) line = split;
			// Drop obvious mana/collector separators and OCR divider garbage at the end of
			// a title candidate, but preserve punctuation such as commas inside names.
			line = line.replace(/[—_\-]{2,}.*$/g, ' ').replace(/\s+[0-9WUBRGCX/{}()\|•·]+\s*$/ig, ' ').trim();
			return line;
		}
		function add(line, info) {
			line = usableTitlePrefix(line);
			var normalized = normalize(line);
			if (normalized.length < 3) return;
			// Same iOS firstUsefulLine rejects, plus footer-only noise that Tesseract
			// tends to emit as standalone desktop lines.  Matching is still exact after
			// the title prefix extraction above.
			if (normalized === 'creature' || normalized === 'instant' || normalized === 'sorcery' || normalized === 'land') return;
			if (/\b[0-9]{1,4}\s*\/\s*[0-9]{1,4}\b/.test(line)) return;
			if (/©|\b(?:19[3-9][0-9]|20[0-9]{2})\b/.test(line)) return;
			if (seen[normalized]) return;
			seen[normalized] = true;
			out.push({ text: line, normalized: normalized, topFraction: info && isFinite(info.topFraction) ? info.topFraction : 0.5, source: info && info.source || 'line', index: info && info.originalIndex || 0 });
		}
		// Prefer the same signal iOS gets from Vision: ordered OCR lines.  The final
		// canonical desktop crop is good now, but Tesseract can still put a junk line
		// before the title; keep exact candidates from the top/title area instead of
		// trusting only the first string.
		for (var i = 0; i < lines.length; i++) {
			if (lines[i].topFraction <= 0.58 || i < 8) add(lines[i].text, lines[i]);
		}
		if (!out.length) for (var j = 0; j < lines.length; j++) add(lines[j].text, lines[j]);
		return out.slice(0, 16);
	},

	BuildGenericOCRNameProbeCandidates: function (imageDataOrText) {
		// Generic recovery probes for cases where OCR does not cleanly isolate a top-card name.
		// This is intentionally not Magic/Pokémon/Yu-Gi-Oh specific: it builds compact
		// candidate phrases from top OCR lines first, then from all OCR words.  The quick
		// index/fuzzy matcher still has to match a real registry name before this matters.
		var lines = this.CollectRecognitionOCRLinesForIOSHints ? this.CollectRecognitionOCRLinesForIOSHints(imageDataOrText) : [];
		var self = this;
		var out = [], seen = {};
		function normalize(v) { return self.NormalizeRecognitionText ? self.NormalizeRecognitionText(v) : String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim(); }
		function add(v, source, weight) {
			var n = normalize(v);
			if (!n || n.length < 4) return;
			// Matching-only cleanup: title OCR often appends small numeric/mana/overlay junk.
			n = n.replace(/\s+[0-9]{1,4}$/g, '').replace(/\s+00$/g, '').trim();
			if (!n || n.length < 4) return;
			if (seen[n]) return;
			seen[n] = true;
			out.push({ text: v, normalized: n, source: source || 'ocr-probe', weight: Number(weight || 1) });
		}
		function usefulTokens(text) {
			var stop = { the: true, and: true, or: true, of: true, to: true, in: true, a: true, an: true, for: true, from: true, with: true, by: true, on: true, it: true, is: true, are: true };
			return normalize(text).split(/\s+/g).filter(function (tok) { return tok && tok.length >= 3 && !stop[tok] && !/^\d+$/.test(tok); });
		}
		// Prefer title/top-area OCR.  All supported TCG scans usually put the display
		// name near the top, but this is only a hint; fallback probes below keep no-name
		// / bad-title cases from dead-ending.
		for (var i = 0; i < lines.length; i++) {
			var line = lines[i] || {};
			if (!(line.topFraction <= 0.58 || i < 8)) continue;
			var toks = usefulTokens(line.text);
			if (!toks.length) continue;
			// The first merged word is often the damaged title: "Stemscolding".
			if (toks[0] && toks[0].length >= 5) add(toks[0], 'top-first-token', 1.25);
			for (var len = 2; len <= Math.min(5, toks.length); len++) add(toks.slice(0, len).join(' '), 'top-prefix-' + len, 1.1);
		}
		var allText = '';
		if (imageDataOrText && typeof imageDataOrText === 'object') {
			allText = [imageDataOrText.text || '', (Array.isArray(imageDataOrText.lines) ? imageDataOrText.lines.map(function (l) { return l && l.text || ''; }).join(' ') : ''), (Array.isArray(imageDataOrText.words) ? imageDataOrText.words.map(function (w) { return w && w.text || ''; }).join(' ') : '')].join(' ');
		} else allText = String(imageDataOrText || '');
		var toksAll = usefulTokens(allText);
		for (var t = 0; t < Math.min(toksAll.length, 40); t++) {
			if (toksAll[t].length >= 6) add(toksAll[t], 'all-token', 0.75);
			if (t + 1 < toksAll.length) add(toksAll.slice(t, t + 2).join(' '), 'all-bigram', 0.65);
			if (t + 2 < toksAll.length) add(toksAll.slice(t, t + 3).join(' '), 'all-trigram', 0.55);
		}
		return out.slice(0, 80);
	},

	ExtractLikelyRecognitionName: function (imageDataOrText) {
		var candidates = this.ExtractRecognitionNameCandidates ? this.ExtractRecognitionNameCandidates(imageDataOrText) : [];
		if (candidates.length) return candidates[0].text;
		var lines = [];
		if (imageDataOrText && typeof imageDataOrText === 'object' && Array.isArray(imageDataOrText.lines) && imageDataOrText.lines.length) {
			lines = imageDataOrText.lines.map(function (line) { return String(line && line.text || '').trim(); }).filter(Boolean);
		} else {
			lines = String(imageDataOrText || '').split(/\r?\n/g).map(function (line) { return String(line || '').trim(); }).filter(Boolean);
		}
		return lines[0] || '';
	},
	ExtractRecognitionPrintHints: function (rawText) {
		var sourceObject = rawText && typeof rawText === 'object' ? rawText : null;
		var lines = [];
		if (sourceObject && Array.isArray(sourceObject.lines) && sourceObject.lines.length) {
			lines = sourceObject.lines.map(function (line) { return String(line && line.text || '').trim(); }).filter(Boolean);
		} else {
			lines = String(sourceObject ? (sourceObject.text || '') : (rawText || '')).split(/\r?\n/g).map(function (line) { return String(line || '').trim(); }).filter(Boolean);
		}
		var joined = lines.join(' ');
		var setCodes = {};
		var numbers = {};
		var years = {};
		var likelyName = this.ExtractLikelyRecognitionName ? this.ExtractLikelyRecognitionName(sourceObject || lines.join('\n')) : '';
		var normalizedLikelyName = this.NormalizeRecognitionText ? this.NormalizeRecognitionText(likelyName) : String(likelyName || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
		var nameCandidates = this.ExtractRecognitionNameCandidates ? this.ExtractRecognitionNameCandidates(sourceObject || lines.join('\n')) : [];
		if (!nameCandidates.length && normalizedLikelyName) nameCandidates = [{ text: likelyName, normalized: normalizedLikelyName, source: 'likely-name' }];
		var normalizedNameCandidates = [];
		var normalizedExactNameCandidates = [];
		for (var nc = 0; nc < nameCandidates.length; nc++) {
			var nnc = String(nameCandidates[nc] && nameCandidates[nc].normalized || '').trim();
			if (nnc && normalizedNameCandidates.indexOf(nnc) < 0) normalizedNameCandidates.push(nnc);
			if (nnc && normalizedExactNameCandidates.indexOf(nnc) < 0) normalizedExactNameCandidates.push(nnc);
		}
		var genericNameProbes = this.BuildGenericOCRNameProbeCandidates ? this.BuildGenericOCRNameProbeCandidates(sourceObject || lines.join('\n')) : [];
		for (var gnp = 0; gnp < genericNameProbes.length; gnp++) {
			var gp = String(genericNameProbes[gnp] && genericNameProbes[gnp].normalized || '').trim();
			if (gp && normalizedNameCandidates.indexOf(gp) < 0) normalizedNameCandidates.push(gp);
		}
		var nameTokens = normalizedLikelyName ? normalizedLikelyName.split(/\s+/g).filter(function (tok) { return tok.length >= 3; }).slice(0, 4) : [];

		// iOS-compatible exact print hints. Set code is trusted only from an explicit
		// footer language marker like "LTR • EN". Collector is trusted only from
		// real collector fractions such as "216/281" with a denominator >= 20.
		var setMatch = joined.match(/\b([A-Z0-9]{2,6})\s*[•·]\s*(?:EN|FR|DE|ES|IT|PT|JA|KO|RU|ZH)\b/);
		if (setMatch && setMatch[1]) {
			var set = this.NormalizeIdentifireSetCode(setMatch[1]);
			if (set) setCodes[set] = true;
		}

		var collectorRegex = /\b([0-9]{1,4})\s*\/\s*([0-9]{2,4})\s*[A-Z]?\b/;
		for (var i = lines.length - 1; i >= 0; i--) {
			var cm = String(lines[i] || '').match(collectorRegex);
			if (!cm) continue;
			var denom = parseInt(cm[2], 10) || 0;
			if (denom < 20) continue;
			var n = this.NormalizeIdentifireCollectorNumber(cm[1]);
			if (n) numbers[n] = true;
			break;
		}

		var currentYear = (new Date()).getFullYear();
		var yearRegex = /\b(?:©|\(c\)|c)?\s*((?:199[0-9])|(?:20[0-9]{2}))\b/ig;
		var ym;
		while ((ym = yearRegex.exec(joined)) !== null) {
			var parsedYear = parseInt(ym[1], 10) || 0;
			if (parsedYear >= 1990 && parsedYear <= currentYear) years[String(parsedYear)] = true;
		}

		return {
			setCodes: Object.keys(setCodes),
			collectorNumbers: Object.keys(numbers),
			years: Object.keys(years),
			likelyName: likelyName,
			normalizedLikelyName: normalizedLikelyName,
			nameCandidates: nameCandidates,
			normalizedExactNameCandidates: normalizedExactNameCandidates,
			normalizedNameCandidates: normalizedNameCandidates,
			nameTokens: nameTokens,
			footerText: this.GetOCRLineTextByRegion ? this.GetOCRLineTextByRegion(sourceObject || {}, 'bottom') : '',
			hasSetCode: Object.keys(setCodes).length > 0,
			hasCollectorNumber: Object.keys(numbers).length > 0,
			hasYear: Object.keys(years).length > 0,
			hasLikelyName: normalizedLikelyName.length >= 3,
			hasExactLookupHints: Object.keys(setCodes).length > 0 || Object.keys(numbers).length > 0 || Object.keys(years).length > 0
		};
	},
	ApplyRecognitionPrintHintScore: function (score, rec, data, hints) {
		hints = hints || {};
		if (!hints.hasSetCode && !hints.hasCollectorNumber) return score;
		var raw = data && data.raw ? data.raw : {};
		var recSetValues = [rec && rec.source_set, rec && rec.set, rec && rec.set_code, data && data.source_set, data && data.set, data && data.set_code, raw.source_set, raw.set, raw.setcode];
		var recNumberValues = [rec && rec.collector_number, rec && rec.number, data && data.collector_number, data && data.number, raw.collector_number, raw.number, raw.collectornumber];
		var setMatch = false, numberMatch = false, setKnown = false, numberKnown = false;
		for (var i = 0; i < recSetValues.length; i++) {
			var sv = this.NormalizeIdentifireSetCode(recSetValues[i]);
			if (!sv) continue;
			setKnown = true;
			if (hints.setCodes.indexOf(sv) >= 0) setMatch = true;
		}
		for (var n = 0; n < recNumberValues.length; n++) {
			var nv = this.NormalizeIdentifireCollectorNumber(recNumberValues[n]);
			if (!nv) continue;
			numberKnown = true;
			if (hints.collectorNumbers.indexOf(nv) >= 0) numberMatch = true;
		}
		if (hints.hasSetCode && setMatch) score += 1600;
		if (hints.hasCollectorNumber && numberMatch) score += 2200;
		if (hints.hasSetCode && setKnown && !setMatch) score -= 900;
		if (hints.hasCollectorNumber && numberKnown && !numberMatch) score -= 1400;
		if (setMatch && numberMatch) score += 2800;
		return score;
	},


	GetRecognitionSetCollectorValues: function (rec, data) {
		var raw = data && data.raw ? data.raw : {};
		var setValues = [rec && rec.source_set, rec && rec.set, rec && rec.set_code, data && data.source_set, data && data.set, data && data.set_code, raw.source_set, raw.set, raw.setcode];
		var numberValues = [rec && rec.collector_number, rec && rec.number, data && data.collector_number, data && data.number, raw.collector_number, raw.number, raw.collectornumber];
		var yearValues = [rec && rec.year, rec && rec.released_at, rec && rec.date, data && data.year, data && data.released_at, data && data.date, raw.year, raw.released_at, raw.releasedat, raw.date];
		var nameValues = [rec && rec.name, rec && rec.normalized_name, data && data.name, data && data.card_name, data && data.title, raw.cardname, raw.name, raw.title];
		var sets = [], numbers = [], years = [], names = [];
		for (var i = 0; i < setValues.length; i++) {
			var sv = this.NormalizeIdentifireSetCode(setValues[i]);
			if (sv && sets.indexOf(sv) < 0) sets.push(sv);
		}
		for (var n = 0; n < numberValues.length; n++) {
			var nv = this.NormalizeIdentifireCollectorNumber(numberValues[n]);
			if (nv && numbers.indexOf(nv) < 0) numbers.push(nv);
		}
		for (var y = 0; y < yearValues.length; y++) {
			var ym = String(yearValues[y] || '').match(/(?:^|[^0-9])((?:19[3-9][0-9]|20[0-9]{2}))(?:[^0-9]|$)/);
			if (ym && years.indexOf(ym[1]) < 0) years.push(ym[1]);
		}
		try {
			var uciText = String((rec && (rec.registry_id || rec.uci)) || (data && (data.registry_id || data.uci)) || '');
			var um = uciText.match(/^.{6}(SCRY|YGDB|PTCG)(\d{4})/i);
			if (um && years.indexOf(um[2]) < 0) years.push(um[2]);
		} catch (_) { }
		for (var nm = 0; nm < nameValues.length; nm++) {
			var name = this.NormalizeRecognitionText ? this.NormalizeRecognitionText(nameValues[nm]) : String(nameValues[nm] || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
			if (name && name.length >= 3 && names.indexOf(name) < 0) names.push(name);
		}
		return { sets: sets, numbers: numbers, years: years, names: names };
	},

	BuildDesktopRecognitionQuickIndex: function (publisher, cards, recognitionRecords) {
		this._identifireDesktopQuickIndex = this._identifireDesktopQuickIndex || {};
		var key = String(publisher || '').toUpperCase();
		var cached = this._identifireDesktopQuickIndex[key];
		var cardCount = cards && Array.isArray(cards.index) ? cards.index.length : 0;
		var recCount = Array.isArray(recognitionRecords) ? recognitionRecords.length : 0;
		if (cached && cached.cardCount === cardCount && cached.recognitionCount === recCount) return cached;
		var index = { setCollector: {}, setYearCollector: {}, collector: {}, name: {}, nameYear: {}, nameToken: {}, cardCount: cardCount, recognitionCount: recCount, ready: true };
		var self = this;
		function addUnique(map, key, candidate) {
			if (!key || !candidate || !candidate.uci) return;
			var list = map[key] || (map[key] = []);
			for (var i = 0; i < list.length; i++) if (list[i].uci === candidate.uci) return;
			list.push(candidate);
		}
		function addCandidate(candidate) {
			if (!candidate || !candidate.uci) return;
			var vals = self.GetRecognitionSetCollectorValues ? self.GetRecognitionSetCollectorValues(candidate.recognition || {}, candidate.data || {}) : { sets: [], numbers: [], years: [], names: [] };
			for (var s = 0; s < vals.sets.length; s++) {
				for (var n = 0; n < vals.numbers.length; n++) {
					addUnique(index.setCollector, vals.sets[s] + '|' + vals.numbers[n], candidate);
					for (var y = 0; y < vals.years.length; y++) addUnique(index.setYearCollector, vals.sets[s] + '|' + vals.years[y] + '|' + vals.numbers[n], candidate);
				}
			}
			for (var cn = 0; cn < vals.numbers.length; cn++) addUnique(index.collector, vals.numbers[cn], candidate);
			for (var nm = 0; nm < vals.names.length; nm++) {
				addUnique(index.name, vals.names[nm], candidate);
				var toks = String(vals.names[nm] || '').split(/\s+/g);
				for (var nt = 0; nt < toks.length; nt++) {
					if (toks[nt] && toks[nt].length >= 4) addUnique(index.nameToken, toks[nt], candidate);
				}
				for (var yy = 0; yy < vals.years.length; yy++) addUnique(index.nameYear, vals.names[nm] + '|' + vals.years[yy], candidate);
			}
		}
		if (recCount) {
			for (var ri = 0; ri < recognitionRecords.length; ri++) {
				var rec = recognitionRecords[ri] || {};
				var uci = String(rec.registry_id || rec.uci || '');
				if (!uci) continue;
				var data = cards && cards[uci] ? cards[uci] : { name: rec.name, set_name: rec.set_name, image_url: rec.image_large, raw: { cardname: rec.name, imageurl: rec.image_large, setname: rec.set_name, set: rec.set, setcode: rec.set_code, collectornumber: rec.collector_number, released_at: rec.released_at } };
				addCandidate({ uci: uci, data: data, recognition: rec, source: 'recognition' });
			}
		} else if (cards && Array.isArray(cards.index)) {
			for (var ci = 0; ci < cards.index.length; ci++) {
				var cu = cards.index[ci];
				var cd = cards[cu];
				if (cu && cd) addCandidate({ uci: cu, data: cd, recognition: {}, source: 'cards' });
			}
		}
		try { console.log('[Identifire] desktop recognition quick index ready', { publisher: key, setYearCollector: Object.keys(index.setYearCollector).length, setCollector: Object.keys(index.setCollector).length, nameYear: Object.keys(index.nameYear).length, names: Object.keys(index.name).length, nameTokens: Object.keys(index.nameToken).length, records: recCount || cardCount }); } catch (_) { }
		this._identifireDesktopQuickIndex[key] = index;
		return index;
	},

	WarmDesktopRecognitionQuickIndex: function (publisher, plugin) {
		publisher = String(publisher || (plugin && plugin.publisher_code) || '').toUpperCase();
		if (!publisher || !this.gCinter) return null;
		var reg = this.gCinter.gUCRegData && this.gCinter.gUCRegData[publisher];
		var cards = reg && reg.Cards ? reg.Cards : null;
		var recognitionStore = this.gCinter.gIdentifireRecognitionData && this.gCinter.gIdentifireRecognitionData[publisher];
		var recognitionRecords = recognitionStore && Array.isArray(recognitionStore.records) ? recognitionStore.records : [];
		if ((!cards || !Array.isArray(cards.index) || !cards.index.length) && !recognitionRecords.length) return null;
		return this.BuildDesktopRecognitionQuickIndex ? this.BuildDesktopRecognitionQuickIndex(publisher, cards, recognitionRecords) : null;
	},

	GetDesktopQuickRecognitionCandidates: function (publisher, cards, recognitionRecords, printHints) {
		var index = this.BuildDesktopRecognitionQuickIndex ? this.BuildDesktopRecognitionQuickIndex(publisher, cards, recognitionRecords) : null;
		if (!index) return [];
		printHints = printHints || {};
		var self = this;
		var out = [], seen = {}, mode = '';
		function addList(list, sourceMode, cap) {
			if (!Array.isArray(list)) return;
			for (var i = 0; i < list.length; i++) {
				if (out.length >= cap) return;
				var c = list[i];
				if (!c || !c.uci || seen[c.uci]) continue;
				seen[c.uci] = true;
				out.push(Object.assign({}, c, { quickMode: sourceMode }));
				mode = mode || sourceMode;
			}
		}
		function candidateYears(candidate) {
			try {
				var vals = self.GetRecognitionSetCollectorValues ? self.GetRecognitionSetCollectorValues(candidate && candidate.recognition || {}, candidate && candidate.data || {}) : null;
				return vals && Array.isArray(vals.years) ? vals.years : [];
			} catch (_) { return []; }
		}
		function candidateMatchesDetectedYear(candidate) {
			if (!printHints || !printHints.hasYear || !Array.isArray(printHints.years) || !printHints.years.length) return false;
			var ys = candidateYears(candidate);
			for (var yi = 0; yi < ys.length; yi++) if (printHints.years.indexOf(String(ys[yi])) >= 0) return true;
			return false;
		}
		function addNameFirstCandidates() {
			if (!index.name) return false;
			var probeItems = [];
			var probeSeen = {};
			function addProbe(value, source, weight) {
				value = String(value || '').trim();
				if (!value || value.length < 4) return;
				var variants = self.BuildOCRNameMatchVariants ? self.BuildOCRNameMatchVariants(value) : [value.replace(/\s+/g, '')];
				for (var vi = 0; vi < variants.length; vi++) {
					var v = String(variants[vi] || '').trim();
					if (!v || v.length < 4 || probeSeen[v]) continue;
					probeSeen[v] = true;
					probeItems.push({ compact: v, source: source || 'ocr-name-probe', weight: Number(weight || 1) });
				}
			}
			if (printHints.normalizedLikelyName) addProbe(printHints.normalizedLikelyName, 'likely-name', 1.25);
			(Array.isArray(printHints.normalizedExactNameCandidates) ? printHints.normalizedExactNameCandidates : []).slice(0, 8).forEach(function (v) { addProbe(v, 'exact-title-line', 1.35); });
			(Array.isArray(printHints.normalizedNameCandidates) ? printHints.normalizedNameCandidates : []).slice(0, 24).forEach(function (v) { addProbe(v, 'generic-name-probe', 1.0); });
			if (!probeItems.length) return false;

			var nameKeys = Object.keys(index.name || {});
			var hits = [];
			for (var pk = 0; pk < probeItems.length; pk++) {
				var probe = probeItems[pk];
				var pCompact = probe.compact;
				if (!pCompact || pCompact.length < 4) continue;
				var limit = pCompact.length >= 12 ? 3 : (pCompact.length >= 8 ? 2 : 1);
				for (var nk = 0; nk < nameKeys.length; nk++) {
					var nameKey = nameKeys[nk];
					var keyCompact = self.NormalizeRecognitionCompact ? self.NormalizeRecognitionCompact(nameKey) : String(nameKey || '').replace(/\s+/g, '');
					if (!keyCompact || Math.abs(keyCompact.length - pCompact.length) > limit) continue;
					var dist = (pCompact === keyCompact) ? 0 : (self.RecognitionEditDistanceBounded ? self.RecognitionEditDistanceBounded(pCompact, keyCompact, limit) : 999);
					if (dist > limit) continue;
					var list = index.name[nameKey] || [];
					if (!list.length) continue;
					for (var li = 0; li < list.length; li++) {
						var c = list[li];
						if (!c || !c.uci) continue;
						var yearMatch = candidateMatchesDetectedYear(c);
						var score = (dist === 0 ? 10000 : 9000 - dist * 1200) + probe.weight * 500 + (yearMatch ? 1800 : 0) - Math.min(list.length, 100) * 4;
						hits.push({ candidate: c, mode: dist === 0 ? 'name-first' : 'name-first-fuzzy', score: score, distance: dist, key: nameKey, probe: pCompact, source: probe.source, yearMatch: yearMatch });
					}
				}
			}
			if (!hits.length) return false;
			hits.sort(function (a, b) { return (b.score - a.score) || (a.distance - b.distance); });
			var chosen = [];
			var chosenSeen = {};
			// Name first, then year: if any plausible name candidates match a detected year,
			// restrict the top-5 pool to those. If not, keep the best name candidates so
			// color/image can still break the tie.
			var yearMatchedHits = printHints.hasYear ? hits.filter(function (h) { return h.yearMatch; }) : [];
			var srcHits = yearMatchedHits.length ? yearMatchedHits : hits;
			for (var hi = 0; hi < srcHits.length && chosen.length < 5; hi++) {
				var hit = srcHits[hi];
				var cc = hit.candidate;
				if (!cc || !cc.uci || chosenSeen[cc.uci]) continue;
				chosenSeen[cc.uci] = true;
				chosen.push(Object.assign({}, cc, { quickMode: hit.mode, nameFirstScore: hit.score, fuzzyNameDistance: hit.distance, fuzzyNameKey: hit.key, fuzzyNameProbe: hit.probe, nameProbeSource: hit.source, yearMatch: hit.yearMatch }));
			}
			for (var ci = 0; ci < chosen.length; ci++) {
				if (seen[chosen[ci].uci]) continue;
				seen[chosen[ci].uci] = true;
				out.push(chosen[ci]);
			}
			if (out.length) {
				mode = chosen[0] && chosen[0].quickMode || 'name-first';
				try { console.log('[Identifire] desktop name-first candidates', { publisher: publisher, count: out.length, years: printHints.years || [], usedYearFilter: !!yearMatchedHits.length, top: out.map(function (c) { return { uci: c.uci, mode: c.quickMode, key: c.fuzzyNameKey, probe: c.fuzzyNameProbe, distance: c.fuzzyNameDistance, yearMatch: c.yearMatch === true }; }) }); } catch (_) { }
			}
			return out.length > 0;
		}
		// New recognition order: name first (top 5), then year narrowing, then color/image signature.
		// Set/collector and token fallbacks only run when no plausible registry-name match exists.
		addNameFirstCandidates();
		// Same lookup order as iOS CardRecognitionIndex.identifyByQuickIndex, after the generic name-first pass.
		if (!out.length && printHints.hasSetCode && printHints.hasYear && printHints.hasCollectorNumber) {
			for (var sy = 0; sy < printHints.setCodes.length; sy++) for (var yy = 0; yy < printHints.years.length; yy++) for (var nn = 0; nn < printHints.collectorNumbers.length; nn++) addList(index.setYearCollector[printHints.setCodes[sy] + '|' + printHints.years[yy] + '|' + printHints.collectorNumbers[nn]], 'set+year+collector', 80);
		}
		if (!out.length && printHints.hasSetCode && printHints.hasCollectorNumber) {
			for (var s = 0; s < printHints.setCodes.length; s++) for (var n = 0; n < printHints.collectorNumbers.length; n++) addList(index.setCollector[printHints.setCodes[s] + '|' + printHints.collectorNumbers[n]], 'set+collector', 80);
		}
		if (!out.length && printHints.normalizedLikelyName && printHints.hasYear) {
			for (var y = 0; y < printHints.years.length; y++) addList(index.nameYear[printHints.normalizedLikelyName + '|' + printHints.years[y]], 'name+year', 80);
		}
		if (!out.length && printHints.normalizedLikelyName) addList(index.name[printHints.normalizedLikelyName], 'name', 80);
		if (!out.length) {
			// Exact registry-name hits are trusted only from extracted title/name lines.
			// Generic all-word probes are intentionally fuzzy-only; otherwise a body/flavor
			// word such as "journey" can exactly match an unrelated registry card and
			// prevent compact fuzzy recovery of the actual title (for example
			// "Stemscolding" -> "Stern Scolding").
			var exactNameCandidates = Array.isArray(printHints.normalizedExactNameCandidates) ? printHints.normalizedExactNameCandidates : (Array.isArray(printHints.normalizedNameCandidates) ? printHints.normalizedNameCandidates : []);
			for (var nci = 0; nci < exactNameCandidates.length && !out.length; nci++) {
				var key = exactNameCandidates[nci];
				if (!key || key === printHints.normalizedLikelyName) continue;
				addList(index.name[key], 'name-candidate', 80);
			}
		}
		if (!out.length && Array.isArray(printHints.normalizedNameCandidates)) {
			// Desktop OCR often reads the title line with adjacent mana/set/noise, so exact
			// name lookup can miss even when the title is mostly right.  Use token lookup
			// only to create a small likely-candidate set; final ranking still requires
			// OCR name/collector/image evidence.  This keeps image signatures from choosing
			// unrelated global hash neighbors.
			var tokenVotes = {}, tokenCand = {}, tokenBestListSize = {};
			function addTokenList(token, list, weight) {
				if (!token || !Array.isArray(list) || !list.length) return;
				for (var li = 0; li < Math.min(list.length, 250); li++) {
					var cc = list[li];
					if (!cc || !cc.uci) continue;
					tokenCand[cc.uci] = cc;
					tokenVotes[cc.uci] = (tokenVotes[cc.uci] || 0) + Number(weight || 1);
					tokenBestListSize[cc.uci] = Math.min(tokenBestListSize[cc.uci] || 999999, list.length);
				}
			}
			function fuzzyTokenLists(token) {
				var lists = [];
				token = String(token || '').trim();
				if (token.length < 5 || !index.nameToken) return lists;
				// OCR often drops the first letter: "etired" for "retired".  Search token
				// keys by suffix only for long-ish tokens, and only keep rare-ish lists.
				var keys = Object.keys(index.nameToken);
				for (var fk = 0; fk < keys.length; fk++) {
					var k = keys[fk];
					if (k === token) continue;
					if (!(k.length >= token.length && k.slice(-token.length) === token)) continue;
					var l = index.nameToken[k] || [];
					if (l.length > 80) continue;
					lists.push({ token: k, list: l });
					if (lists.length >= 12) break;
				}
				return lists;
			}
			for (var tci = 0; tci < printHints.normalizedNameCandidates.length; tci++) {
				var nk = String(printHints.normalizedNameCandidates[tci] || '');
				var toks = nk.split(/\s+/g).filter(function (tok) { return tok && tok.length >= 4 && tok !== 'the'; });
				for (var ti = 0; ti < Math.min(toks.length, 7); ti++) {
					var tok = toks[ti];
					var list = index.nameToken[tok] || [];
					addTokenList(tok, list, 1);
					if (!list.length) {
						var fuzz = fuzzyTokenLists(tok);
						for (var fz = 0; fz < fuzz.length; fz++) addTokenList(fuzz[fz].token, fuzz[fz].list, 0.75);
					}
				}
			}
			var tokenVoteKeys = Object.keys(tokenVotes);
			tokenVoteKeys.sort(function (a, b) { return (tokenVotes[b] - tokenVotes[a]) || ((tokenBestListSize[a] || 999999) - (tokenBestListSize[b] || 999999)); }).forEach(function (uci) {
				if (out.length >= 120) return;
				if (seen[uci]) return;
				// A single rare token can be decisive for names like "Bilbo, Retired Burglar"
				// when OCR sees only "...etired Burglar".  Common one-token hits still need
				// another token vote.
				if (tokenVotes[uci] < 1.5 && (tokenVoteKeys.length > 20 || (tokenBestListSize[uci] || 999999) > 12)) return;
				seen[uci] = true;
				out.push(Object.assign({}, tokenCand[uci], { quickMode: 'name-token', nameTokenVotes: tokenVotes[uci], nameTokenRarity: tokenBestListSize[uci] || null }));
				mode = mode || 'name-token';
			});
		}
		if (!out.length && Array.isArray(printHints.normalizedNameCandidates) && index.name) {
			var fuzzyHits = [];
			var nameKeys = Object.keys(index.name || {});
			var probes = [];
			for (var fnc = 0; fnc < Math.min(printHints.normalizedNameCandidates.length, 8); fnc++) {
				var probe = String(printHints.normalizedNameCandidates[fnc] || '').trim();
				if (probe.length < 5) continue;
				var variants = self.BuildOCRNameMatchVariants ? self.BuildOCRNameMatchVariants(probe) : [probe.replace(/\s+/g, '')];
				for (var fv = 0; fv < variants.length; fv++) if (variants[fv] && probes.indexOf(variants[fv]) < 0) probes.push(variants[fv]);
			}
			for (var pk = 0; pk < probes.length; pk++) {
				var pCompact = probes[pk];
				if (pCompact.length < 5) continue;
				var limit = pCompact.length >= 10 ? 2 : 1;
				for (var nk2 = 0; nk2 < nameKeys.length; nk2++) {
					var nameKey = nameKeys[nk2];
					var keyCompact = self.NormalizeRecognitionCompact ? self.NormalizeRecognitionCompact(nameKey) : String(nameKey || '').replace(/\s+/g, '');
					if (Math.abs(keyCompact.length - pCompact.length) > limit) continue;
					var dist = self.RecognitionEditDistanceBounded ? self.RecognitionEditDistanceBounded(pCompact, keyCompact, limit) : 999;
					if (dist > limit) continue;
					var listF = index.name[nameKey] || [];
					if (!listF.length) continue;
					fuzzyHits.push({ key: nameKey, probe: pCompact, distance: dist, list: listF });
				}
			}
			fuzzyHits.sort(function (a, b) { return (a.distance - b.distance) || ((a.list && a.list.length || 9999) - (b.list && b.list.length || 9999)); });
			for (var fh = 0; fh < fuzzyHits.length && out.length < 80; fh++) {
				var hit = fuzzyHits[fh];
				for (var hl = 0; hl < hit.list.length && out.length < 80; hl++) {
					var fc = hit.list[hl];
					if (!fc || !fc.uci || seen[fc.uci]) continue;
					seen[fc.uci] = true;
					out.push(Object.assign({}, fc, { quickMode: 'name-fuzzy', fuzzyNameDistance: hit.distance, fuzzyNameKey: hit.key, fuzzyNameProbe: hit.probe }));
					mode = mode || 'name-fuzzy';
				}
			}
			if (out.length) {
				try { console.log('[Identifire] desktop fuzzy-name recovery candidates', { publisher: publisher, count: out.length, hits: fuzzyHits.slice(0, 6).map(function (h) { return { key: h.key, probe: h.probe, distance: h.distance, list: h.list.length }; }) }); } catch (_) { }
			}
		}
		try {
			if (out.length) console.log('[Identifire] desktop quick-index candidates', { publisher: publisher, mode: mode, count: out.length, printHints: printHints, top: out.slice(0, 8).map(function (c) { return c.uci; }) });
			else console.log('[Identifire] desktop quick-index miss', { publisher: publisher, printHints: printHints, indexedNames: index && index.name ? Object.keys(index.name).length : 0 });
		} catch (_) { }
		return out;
	},
	BuildImageSignatureQuickIndex: function (publisher, imageSignatureStore) {
		publisher = String(publisher || '').toUpperCase();
		if (!publisher || !imageSignatureStore || !Array.isArray(imageSignatureStore.records)) return null;
		this._identifireImageSignatureQuickIndex = this._identifireImageSignatureQuickIndex || {};
		var cached = this._identifireImageSignatureQuickIndex[publisher];
		if (cached && cached.count === imageSignatureStore.records.length) return cached;
		var index = { count: imageSignatureStore.records.length, ahash2: {}, dhash2: {}, hash2: {} };
		function add(map, hex, rec) {
			hex = String(hex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
			if (hex.length < 2) return;
			var k = hex.substring(0, 2);
			(map[k] || (map[k] = [])).push(rec);
		}
		for (var i = 0; i < imageSignatureStore.records.length; i++) {
			var rec = imageSignatureStore.records[i] || {};
			add(index.ahash2, rec.ahash, rec);
			add(index.dhash2, rec.dhash, rec);
			add(index.hash2, rec.hash, rec);
		}
		this._identifireImageSignatureQuickIndex[publisher] = index;
		try { console.log('[Identifire.ImageRecognition] signature quick index ready', { publisher: publisher, records: index.count, ahashBuckets: Object.keys(index.ahash2).length, dhashBuckets: Object.keys(index.dhash2).length }); } catch (_) { }
		return index;
	},

	GetImageSignatureQuickCandidates: function (publisher, imageSignatureStore, scanSignature) {
		if (!scanSignature || !imageSignatureStore || !Array.isArray(imageSignatureStore.records)) return [];
		var index = this.BuildImageSignatureQuickIndex ? this.BuildImageSignatureQuickIndex(publisher, imageSignatureStore) : null;
		if (!index) return [];
		var out = [], seen = {};
		function addBucket(map, hex) {
			hex = String(hex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
			if (hex.length < 2) return;
			var list = map[hex.substring(0, 2)] || [];
			for (var i = 0; i < list.length; i++) {
				var rec = list[i] || {};
				var key = String(rec.registry_id || rec.uci || '') + ':' + String(rec.dhash || rec.ahash || rec.hash || i);
				if (seen[key]) continue;
				seen[key] = true;
				out.push(rec);
			}
		}
		addBucket(index.dhash2, scanSignature.dhash);
		addBucket(index.ahash2, scanSignature.ahash);
		addBucket(index.hash2, scanSignature.dhash || scanSignature.ahash);
		if (out.length > 4500) out = out.slice(0, 4500);
		try { console.log('[Identifire.ImageRecognition] signature quick candidates', { publisher: publisher, candidates: out.length, records: imageSignatureStore.records.length }); } catch (_) { }
		return out;
	},



	NormalizeOCRForCandidateNumberSearch: function (value) {
		return String(value || '').toLowerCase().replace(/[oO]/g, '0').replace(/[ilI|]/g, '1').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
	},

	CandidateCollectorNumberOCRScore: function (rawText, rec, data) {
		var vals = this.GetRecognitionSetCollectorValues ? this.GetRecognitionSetCollectorValues(rec || {}, data || {}) : { numbers: [] };
		var numbers = vals && Array.isArray(vals.numbers) ? vals.numbers : [];
		if (!numbers.length) return { score: 0, matched: false, numbers: [] };
		var text = this.NormalizeOCRForCandidateNumberSearch ? this.NormalizeOCRForCandidateNumberSearch(rawText) : this.NormalizeRecognitionText(rawText);
		var compact = String(text || '').replace(/\s+/g, '');
		var matched = [];
		for (var i = 0; i < numbers.length; i++) {
			var n = this.NormalizeIdentifireCollectorNumber(numbers[i]);
			if (!n || matched.indexOf(n) >= 0) continue;
			var padded = n.length <= 3 ? ('0000' + n).slice(-3) : n;
			var rx = new RegExp('(?:^|[^0-9])0*' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[^0-9]|$)');
			if (rx.test(text) || compact.indexOf('/' + n) >= 0 || compact.indexOf(n + '/') >= 0 || (n.length >= 2 && compact.indexOf(padded) >= 0)) matched.push(n);
		}
		if (!matched.length) return { score: 0, matched: false, numbers: numbers };
		return { score: 1850 + Math.min(650, matched.length * 150), matched: true, matchedNumbers: matched, numbers: numbers };
	},

	CompareScanSignatureToRegistrySignature: function (scanSignature, sigRec) {
		if (!scanSignature || !sigRec) return 9999;
		var bestDist = 9999;
		if (scanSignature.dhash && sigRec.dhash) bestDist = Math.min(bestDist, this.HammingHexDistance(scanSignature.dhash, sigRec.dhash));
		if (scanSignature.ahash && sigRec.ahash) bestDist = Math.min(bestDist, this.HammingHexDistance(scanSignature.ahash, sigRec.ahash));
		if (scanSignature.dhash && sigRec.hash) bestDist = Math.min(bestDist, this.HammingHexDistance(scanSignature.dhash, sigRec.hash));
		if (scanSignature.ahash && sigRec.hash) bestDist = Math.min(bestDist, this.HammingHexDistance(scanSignature.ahash, sigRec.hash));
		return bestDist;
	},

	ImageScoreForSignatureDistance: function (distance, hasTextSearch, printHints) {
		distance = Number(distance);
		if (!isFinite(distance) || distance > 22) return 0;
		var score = Math.max(0, 4200 - distance * 120);
		if (hasTextSearch) score = Math.round(score * 0.78);
		if (printHints && (printHints.hasSetCode || printHints.hasCollectorNumber)) score = Math.round(score * 0.82);
		return score;
	},

	NormalizeImageColorHistogram: function (value) {
		if (!value) return null;
		if (typeof value === 'string') {
			value = value.split(/[\s,;|]+/g).map(function (v) { return Number(v); }).filter(isFinite);
		}
		if (!Array.isArray(value) || value.length < 3) return null;
		var arr = value.map(function (v) { return Math.max(0, Number(v) || 0); });
		var sum = arr.reduce(function (a, b) { return a + b; }, 0);
		if (sum <= 0) return null;
		return arr.map(function (v) { return v / sum; });
	},

	NormalizeImageAverageRGB: function (value) {
		if (!value) return null;
		if (typeof value === 'string') value = value.split(/[\s,;|]+/g).map(function (v) { return Number(v); }).filter(isFinite);
		if (Array.isArray(value) && value.length >= 3) return [Number(value[0]) || 0, Number(value[1]) || 0, Number(value[2]) || 0];
		if (typeof value === 'object') {
			var r = value.r != null ? value.r : value.red;
			var g = value.g != null ? value.g : value.green;
			var b = value.b != null ? value.b : value.blue;
			if ([r, g, b].every(function (x) { return isFinite(Number(x)); })) return [Number(r), Number(g), Number(b)];
		}
		return null;
	},

	GetImageSignatureColorInfo: function (sig) {
		sig = sig || {};
		var hist = this.NormalizeImageColorHistogram ? this.NormalizeImageColorHistogram(sig.color_histogram || sig.colorHistogram || sig.hue_histogram || sig.hueHistogram || sig.hue_hist || sig.hueHist) : null;
		var rgb = this.NormalizeImageAverageRGB ? this.NormalizeImageAverageRGB(sig.avg_rgb || sig.average_rgb || sig.mean_rgb || sig.rgb || sig.averageRgb || sig.meanRgb || sig.color_rgb || sig.colorRgb) : null;
		return { hist: hist, rgb: rgb, hasColor: !!(hist || rgb) };
	},

	ImageSignatureColorDistance: function (scanSignature, sigRec) {
		if (!scanSignature || !sigRec) return null;
		var scan = this.GetImageSignatureColorInfo ? this.GetImageSignatureColorInfo(scanSignature) : { hasColor: false };
		var rec = this.GetImageSignatureColorInfo ? this.GetImageSignatureColorInfo(sigRec) : { hasColor: false };
		if (!(scan && scan.hasColor && rec && rec.hasColor)) return null;
		var distances = [];
		if (scan.hist && rec.hist) {
			var n = Math.min(scan.hist.length, rec.hist.length), l1 = 0;
			for (var i = 0; i < n; i++) l1 += Math.abs(Number(scan.hist[i] || 0) - Number(rec.hist[i] || 0));
			distances.push(Math.max(0, Math.min(100, l1 * 50)));
		}
		if (scan.rgb && rec.rgb) {
			var dr = scan.rgb[0] - rec.rgb[0], dg = scan.rgb[1] - rec.rgb[1], db = scan.rgb[2] - rec.rgb[2];
			distances.push(Math.max(0, Math.min(100, Math.sqrt(dr * dr + dg * dg + db * db) / 4.42)));
		}
		if (!distances.length) return null;
		return distances.reduce(function (a, b) { return a + b; }, 0) / distances.length;
	},

	RefineRecognitionCandidatesWithDynamicColor: function (imageData, candidates, plugin) {
		candidates = Array.isArray(candidates) ? candidates.slice() : [];
		var pool = imageData && Array.isArray(imageData._identifireDynamicColorFallbackPool) ? imageData._identifireDynamicColorFallbackPool.slice(0, 5) : [];
		var scanSignature = imageData && imageData.image_signature ? imageData.image_signature : null;
		var scanColor = this.GetImageSignatureColorInfo ? this.GetImageSignatureColorInfo(scanSignature) : { hasColor: false };
		if (!pool.length || !(scanColor && scanColor.hasColor)) return Promise.resolve(candidates);

		var self = this;
		var publisher = String((plugin && plugin.publisher_code) || (this.GetCurrentIdentifirePlugin && (this.GetCurrentIdentifirePlugin() || {}).publisher_code) || '').toUpperCase();
		this._identifireDynamicColorSignatureCache = this._identifireDynamicColorSignatureCache || {};

		function resolveColorSignature(item) {
			if (!item) return Promise.resolve(null);
			var staticDistance = self.ImageSignatureColorDistance ? self.ImageSignatureColorDistance(scanSignature, item.signature || {}) : null;
			if (staticDistance != null && isFinite(Number(staticDistance))) {
				return Promise.resolve(Object.assign({}, item, { dynamicColorDistance: Number(staticDistance), dynamicColorSource: 'signature-record' }));
			}

			var uci = String(item.uci || '');
			var url = String(item.imageUrl || '');
			if (!url && self.GetRegistryArtworkURLForUCIString) url = self.GetRegistryArtworkURLForUCIString(uci, item.data || null);
			if (!url || !/^https?:\/\//i.test(url)) return Promise.resolve(null);

			var cacheKey = uci + '::' + url;
			if (!self._identifireDynamicColorSignatureCache[cacheKey]) {
				self._identifireDynamicColorSignatureCache[cacheKey] = fetch(url, { cache: 'force-cache', mode: 'cors' }).then(function (response) {
					if (!response.ok) throw new Error('registry image fetch ' + response.status);
					return response.blob();
				}).then(function (blob) {
					return self.ComputeImageHashForBlob ? self.ComputeImageHashForBlob(blob, 'registry-dynamic-color:' + uci) : null;
				}).catch(function (e) {
					try { console.warn('[Identifire.ImageRecognition] dynamic color fetch failed', { publisher: publisher, uci: uci, url: url, error: e && e.message ? e.message : String(e) }); } catch (_) { }
					return null;
				});
			}

			return Promise.resolve(self._identifireDynamicColorSignatureCache[cacheKey]).then(function (sig) {
				var dist = self.ImageSignatureColorDistance ? self.ImageSignatureColorDistance(scanSignature, sig || {}) : null;
				if (dist == null || !isFinite(Number(dist))) return null;
				return Object.assign({}, item, { dynamicColorDistance: Number(dist), dynamicColorSource: 'registry-image-fetch', dynamicColorSignature: sig || null });
			});
		}

		return Promise.all(pool.map(resolveColorSignature)).then(function (items) {
			items = items.filter(function (x) { return x && x.data && isFinite(Number(x.dynamicColorDistance)); });
			if (!items.length) return candidates;
			items.sort(function (a, b) {
				var dc = Number(a.dynamicColorDistance) - Number(b.dynamicColorDistance);
				if (dc) return dc;
				var ad = isFinite(Number(a.imageDistance)) ? Number(a.imageDistance) : 9999;
				var bd = isFinite(Number(b.imageDistance)) ? Number(b.imageDistance) : 9999;
				return ad - bd;
			});
			var best = items[0];
			var existingIndex = -1;
			for (var i = 0; i < candidates.length; i++) {
				if (String(candidates[i] && candidates[i].uci || '') === String(best.uci || '')) { existingIndex = i; break; }
			}
			var bestCandidate = existingIndex >= 0 ? Object.assign({}, candidates[existingIndex]) : {
				score: Math.max(1, Number(best.imageScore || 0)) + 450,
				uci: best.uci,
				data: best.data,
				plugin: plugin,
				recognition: {},
				quickIndex: false,
				fallback: true,
				imageScore: best.imageScore,
				imageDistance: best.imageDistance,
				imageSignature: best.signature
			};
			bestCandidate.quickMode = 'image-signature-dynamic-color-fallback';
			bestCandidate.fallback = true;
			bestCandidate.dynamicColorDistance = best.dynamicColorDistance;
			bestCandidate.dynamicColorSource = best.dynamicColorSource;
			bestCandidate.colorDistance = best.dynamicColorDistance;
			bestCandidate.colorMatch = best.dynamicColorDistance <= 36;
			bestCandidate.score = Math.max(Number(bestCandidate.score || 0), Math.max(1, Number(best.imageScore || 0)) + Math.max(0, Math.round(900 - best.dynamicColorDistance * 10)));

			var refined = candidates.slice();
			if (existingIndex >= 0) refined.splice(existingIndex, 1);
			refined.unshift(bestCandidate);
			try {
				console.warn('[Identifire.ImageRecognition] dynamic color refined top image fallback', {
					publisher: publisher,
					selected: best.uci,
					name: (best.data && (best.data.name || best.data.card_name || best.data.title || (best.data.raw && (best.data.raw.cardname || best.data.raw.name)))) || '',
					dynamicColorDistance: best.dynamicColorDistance,
					dynamicColorSource: best.dynamicColorSource,
					grayscaleDistance: best.imageDistance,
					pool: items.map(function (x) { return { uci: x.uci, name: (x.data && (x.data.name || x.data.card_name || x.data.title || (x.data.raw && (x.data.raw.cardname || x.data.raw.name)))) || '', colorDistance: x.dynamicColorDistance, imageDistance: x.imageDistance }; })
				});
			} catch (_) { }
			return refined;
		});
	},


	HasStrongOCRNameSignalForRecognition: function (printHints, searchRaw) {
		printHints = printHints || {};
		var names = Array.isArray(printHints.normalizedNameCandidates) ? printHints.normalizedNameCandidates : [];
		for (var i = 0; i < names.length; i++) {
			var n = String(names[i] || '').trim();
			if (n.length >= 7 && n.split(/\s+/g).length >= 2) return true;
			if (n.length >= 12) return true;
		}
		var likely = String(printHints.normalizedLikelyName || '').trim();
		if (likely.length >= 7 && likely.split(/\s+/g).length >= 2) return true;
		return String(searchRaw || '').replace(/\s+/g, ' ').trim().length >= 18 && names.length > 0;
	},

	CandidateNameOCRScore: function (rawText, rec, data, hints) {
		hints = hints || {};
		var vals = this.GetRecognitionSetCollectorValues ? this.GetRecognitionSetCollectorValues(rec || {}, data || {}) : { names: [] };
		var candidateNames = vals && Array.isArray(vals.names) ? vals.names : [];
		var search = this.NormalizeRecognitionText ? this.NormalizeRecognitionText(rawText || '') : String(rawText || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
		var ocrNames = Array.isArray(hints.normalizedNameCandidates) ? hints.normalizedNameCandidates.slice() : [];
		if (hints.normalizedLikelyName && ocrNames.indexOf(hints.normalizedLikelyName) < 0) ocrNames.unshift(hints.normalizedLikelyName);
		var best = { score: 0, matched: false, exact: false, tokenHits: 0, candidateNames: candidateNames, ocrNames: ocrNames };
		for (var i = 0; i < candidateNames.length; i++) {
			var cn = String(candidateNames[i] || '').trim();
			if (!cn) continue;
			if (search && search.indexOf(cn) >= 0) {
				var exactScore = 2600 + Math.min(700, cn.length * 12);
				if (exactScore > best.score) best = { score: exactScore, matched: true, exact: true, tokenHits: cn.split(/\s+/g).length, name: cn, candidateNames: candidateNames, ocrNames: ocrNames };
			}
			for (var o = 0; o < ocrNames.length; o++) {
				var on = String(ocrNames[o] || '').trim();
				if (!on) continue;
				if (on === cn) {
					var os = 3000 + Math.min(700, cn.length * 12);
					if (os > best.score) best = { score: os, matched: true, exact: true, tokenHits: cn.split(/\s+/g).length, name: cn, ocrName: on, candidateNames: candidateNames, ocrNames: ocrNames };
				}
			}
			var toks = cn.split(/\s+/g).filter(function (t) { return t && t.length >= 4 && t !== 'the'; });
			var hits = 0;
			for (var t = 0; t < toks.length; t++) if (search.indexOf(toks[t]) >= 0) hits++;
			if (hits > 0 && toks.length > 0) {
				var ratio = hits / Math.max(1, toks.length);
				var ts = Math.round(350 + hits * 450 + ratio * 650);
				if (hits >= 2 || ratio >= 0.66) ts += 700;
				if (ts > best.score) best = { score: ts, matched: true, exact: false, tokenHits: hits, tokenCount: toks.length, name: cn, candidateNames: candidateNames, ocrNames: ocrNames };
			}
		}
		return best;
	},

	FindRecognitionCandidates: function (imageData, plugin) {
		plugin = plugin || this.GetCurrentIdentifirePlugin() || {};
		var publisher = String(plugin.publisher_code || "").toUpperCase();
		var reg = this.gCinter && this.gCinter.gUCRegData ? this.gCinter.gUCRegData[publisher] : null;
		var cards = reg && reg.Cards ? reg.Cards : null;
		var cardIndex = cards && Array.isArray(cards.index) ? cards.index : [];
		var recognitionStore = this.gCinter && this.gCinter.gIdentifireRecognitionData ? this.gCinter.gIdentifireRecognitionData[publisher] : null;
		var recognitionRecords = recognitionStore && Array.isArray(recognitionStore.records) ? recognitionStore.records : [];
		if ((!cards || !cardIndex.length) && !recognitionRecords.length) return [];

		var searchRaw = this.BuildRecognitionSearchText(imageData);
		var search = this.NormalizeRecognitionText(searchRaw);
		var printHints = this.ExtractRecognitionPrintHints ? this.ExtractRecognitionPrintHints(imageData || searchRaw) : { setCodes: [], collectorNumbers: [], years: [], hasSetCode: false, hasCollectorNumber: false };
		var scored = [];
		var imageSignatureStore = this.gCinter && this.gCinter.gIdentifireImageSignatureData ? this.gCinter.gIdentifireImageSignatureData[publisher] : null;
		var imageSignatureRecords = imageSignatureStore && Array.isArray(imageSignatureStore.records) ? imageSignatureStore.records : [];
		var scanSignature = imageData && imageData.image_signature ? imageData.image_signature : null;
		var hasTextSearch = !!(search && search.length >= 3);
		var hasImageSearch = !!(scanSignature && (scanSignature.ahash || scanSignature.dhash) && imageSignatureRecords.length);
		var hasStrongNameSignal = this.HasStrongOCRNameSignalForRecognition ? this.HasStrongOCRNameSignalForRecognition(printHints, searchRaw) : !!(printHints && printHints.hasLikelyName);
		if (!hasTextSearch && !hasImageSearch) {
			try {
				console.warn('[Identifire] recognition skipped; no OCR text or image signatures were available', {
					publisher: publisher,
					file: imageData && imageData.file_info && (imageData.file_info.name || imageData.fileName || imageData.file_name),
					textLength: String(imageData && imageData.text || '').length,
					words: Array.isArray(imageData && imageData.words) ? imageData.words.length : 0,
					lines: Array.isArray(imageData && imageData.lines) ? imageData.lines.length : 0,
					ocrSource: imageData && imageData.ocr_source || '',
					imageSignature: scanSignature || null,
					recognitionRecords: recognitionRecords.length,
					imageSignatureRecords: imageSignatureRecords.length,
					cards: cardIndex.length
				});
			} catch (_) { }
			return [];
		}
		var self = this;
		if (imageData) imageData._identifireDynamicColorFallbackPool = [];

		function scoreText(nameText, searchText, tokenList) {
			var normalizedName = self.NormalizeRecognitionText(nameText);
			var normalizedSearchText = self.NormalizeRecognitionText(searchText || nameText);
			var score = 0;
			if (hasTextSearch && normalizedName && search.indexOf(normalizedName) >= 0) score += 1200 + normalizedName.length;
			if (hasTextSearch && normalizedSearchText && search.indexOf(normalizedSearchText) >= 0) score += 800 + Math.min(normalizedSearchText.length, 80);
			if (hasTextSearch && normalizedSearchText) {
				var tokens = Array.isArray(tokenList) && tokenList.length ? tokenList : normalizedSearchText.split(" ");
				var hits = 0;
				for (var t = 0; t < Math.min(tokens.length, 80); t++) {
					var token = self.NormalizeRecognitionText(tokens[t]);
					if (token.length >= 4 && search.indexOf(token) >= 0) hits++;
				}
				if (hits) score += hits * 30;
			}
			return score;
		}

		var quickCandidates = this.GetDesktopQuickRecognitionCandidates ? this.GetDesktopQuickRecognitionCandidates(publisher, cards, recognitionRecords, printHints) : [];
		if (quickCandidates.length) {
			for (var qc = 0; qc < quickCandidates.length; qc++) {
				var cand = quickCandidates[qc] || {};
				var recQ = cand.recognition || {};
				var dataQ = cand.data || {};
				var nameQ = String(dataQ.name || dataQ.card_name || dataQ.title || (dataQ.raw && (dataQ.raw.cardname || dataQ.raw.name)) || recQ.name || '').trim();
				var scoreQ = scoreText(recQ.name || nameQ, recQ.search_text || nameQ, recQ.search_tokens);
				scoreQ = self.ApplyRecognitionPrintHintScore ? self.ApplyRecognitionPrintHintScore(scoreQ, recQ, dataQ, printHints) : scoreQ;
				var qm = String(cand.quickMode || '');
				var candidateNameOCR = self.CandidateNameOCRScore ? self.CandidateNameOCRScore(searchRaw, recQ, dataQ, printHints) : null;
				if (candidateNameOCR && candidateNameOCR.matched) scoreQ += candidateNameOCR.score;
				else if (hasStrongNameSignal && qm === 'name-token') scoreQ -= 800;
				var candidateNumberOCR = self.CandidateCollectorNumberOCRScore ? self.CandidateCollectorNumberOCRScore(searchRaw, recQ, dataQ) : null;
				if (candidateNumberOCR && candidateNumberOCR.matched) scoreQ += candidateNumberOCR.score;
				var base = qm === 'set+year+collector' ? 4500 : (qm === 'set+collector' ? 4200 : (qm === 'name-first' ? 3200 : (qm === 'name-first-fuzzy' ? 3000 : (qm === 'name+year' ? 2400 : 900))));
				// Match iOS behavior: name hits are scored, not blocked by a desktop-only
				// subtype/name blacklist. Correctness comes from crop/orientation/OCR and
				// candidate scoring, not special-casing card words.
				scoreQ += base;
				if (scoreQ > 0) scored.push({ score: scoreQ, uci: cand.uci, data: dataQ, plugin: plugin, recognition: recQ, quickIndex: true, quickMode: qm, candidateNameOCR: candidateNameOCR || null, candidateNumberOCR: candidateNumberOCR || null });
			}
		} else {
			// Match the iOS scan path: do not synchronously scan/score the whole
			// registry from the recognition UI thread. If the quick index does not
			// produce a candidate, fail fast and leave the scan for review/retry.
			try { console.log('[Identifire] quick index produced no candidates; skipping broad registry text scan', { publisher: publisher, printHints: printHints, recognitionRecords: recognitionRecords.length, cards: cardIndex.length }); } catch (_) { }
		}

		if (hasImageSearch) {
			var byUciScore = {};
			var signatureCandidates = [];
			var bestImageFallback = null;
			var bestWordOverlapImageFallback = null;
			var dynamicColorFallbackPool = [];
			var usefulOCRWordMap = {};
			String(searchRaw || '').split(/[^A-Za-z0-9]+/g).forEach(function (tok) {
				tok = self.NormalizeRecognitionText(tok);
				if (tok.length >= 4 && tok !== 'this' && tok !== 'that' && tok !== 'with' && tok !== 'from' && tok !== 'your' && tok !== 'spell' && tok !== 'card') usefulOCRWordMap[tok] = true;
			});
			function imageFallbackNameForRecord(dataRec) {
				dataRec = dataRec || {};
				var rawRec = dataRec.raw || {};
				return String(dataRec.name || dataRec.card_name || dataRec.title || rawRec.cardname || rawRec.name || rawRec.title || '');
			}
			function imageFallbackWordOverlap(name) {
				var count = 0;
				String(self.NormalizeRecognitionText(name) || '').split(/\s+/g).forEach(function (tok) { if (tok.length >= 4 && usefulOCRWordMap[tok]) count++; });
				return count;
			}
			var imageFallbackNameProbes = [];
			(function buildImageFallbackNameProbes() {
				var rawNames = [];
				if (printHints && Array.isArray(printHints.normalizedNameCandidates)) rawNames = rawNames.concat(printHints.normalizedNameCandidates);
				if (printHints && printHints.normalizedLikelyName) rawNames.push(printHints.normalizedLikelyName);
				String(searchRaw || '').split(/\n/g).slice(0, 8).forEach(function (line) {
					var n = self.NormalizeRecognitionText ? self.NormalizeRecognitionText(line) : String(line || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
					if (n) rawNames.push(n);
				});
				for (var rp = 0; rp < rawNames.length && imageFallbackNameProbes.length < 80; rp++) {
					var base = String(rawNames[rp] || '').trim();
					if (!base) continue;
					var vars = self.BuildOCRNameMatchVariants ? self.BuildOCRNameMatchVariants(base) : [base.replace(/\s+/g, '')];
					for (var vp = 0; vp < vars.length && imageFallbackNameProbes.length < 80; vp++) {
						if (vars[vp] && imageFallbackNameProbes.indexOf(vars[vp]) < 0) imageFallbackNameProbes.push(vars[vp]);
					}
				}
			})();
			function imageFallbackNameFuzzyScore(name) {
				var key = self.NormalizeRecognitionCompact ? self.NormalizeRecognitionCompact(name) : String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
				if (!key || key.length < 4 || !imageFallbackNameProbes.length) return 0;
				var best = 0;
				for (var ip = 0; ip < imageFallbackNameProbes.length; ip++) {
					var probe = imageFallbackNameProbes[ip];
					if (!probe || probe.length < 4) continue;
					if (probe === key) return 4;
					if (probe.length >= 6 && (key.indexOf(probe) >= 0 || probe.indexOf(key) >= 0)) best = Math.max(best, 3);
					var limit = Math.max(1, Math.min(3, Math.round(Math.max(probe.length, key.length) * 0.18)));
					if (Math.abs(probe.length - key.length) <= limit) {
						var d = self.RecognitionEditDistanceBounded ? self.RecognitionEditDistanceBounded(probe, key, limit) : 999;
						if (d <= limit) best = Math.max(best, Math.max(1, 3 - d));
					}
				}
				return best;
			}
			function imageFallbackYearMatch(sigUci, dataRec) {
				if (!(printHints && printHints.hasYear && Array.isArray(printHints.years) && printHints.years.length)) return false;
				var vals = self.GetRecognitionSetCollectorValues ? self.GetRecognitionSetCollectorValues({ uci: sigUci, registry_id: sigUci }, dataRec || {}) : { years: [] };
				var candYears = vals && Array.isArray(vals.years) ? vals.years : [];
				for (var yi = 0; yi < candYears.length; yi++) {
					if (printHints.years.indexOf(String(candYears[yi])) >= 0) return true;
				}
				return false;
			}
			function rememberImageFallback(sigUci, dataRec, sigRec, dist, imageScore, colorDistance) {
				if (!dataRec) return;
				var overlap = imageFallbackWordOverlap(imageFallbackNameForRecord(dataRec));
				var yearMatch = imageFallbackYearMatch(sigUci, dataRec);
				var fuzzyNameScore = imageFallbackNameFuzzyScore(imageFallbackNameForRecord(dataRec));
				var cd = colorDistance == null ? null : Number(colorDistance);
				var colorMatch = cd != null && isFinite(cd) && cd <= 32;
				var item = { uci: sigUci, data: dataRec, signature: sigRec, imageDistance: dist, imageScore: imageScore, wordOverlap: overlap, fuzzyNameScore: fuzzyNameScore, yearMatch: yearMatch, colorDistance: cd, colorMatch: colorMatch };
				function better(a, b) {
					if (!b) return true;
					var da = isFinite(Number(a.imageDistance)) ? Number(a.imageDistance) : 9999;
					var db = isFinite(Number(b.imageDistance)) ? Number(b.imageDistance) : 9999;
					if ((a.yearMatch ? 1 : 0) !== (b.yearMatch ? 1 : 0)) return !!a.yearMatch;
					if ((a.fuzzyNameScore || 0) !== (b.fuzzyNameScore || 0)) return (a.fuzzyNameScore || 0) > (b.fuzzyNameScore || 0);
					if (a.wordOverlap !== b.wordOverlap) return a.wordOverlap > b.wordOverlap;
					if ((a.colorMatch ? 1 : 0) !== (b.colorMatch ? 1 : 0)) return !!a.colorMatch;
					var ca = a.colorDistance == null || !isFinite(Number(a.colorDistance)) ? 9999 : Number(a.colorDistance);
					var cb = b.colorDistance == null || !isFinite(Number(b.colorDistance)) ? 9999 : Number(b.colorDistance);
					if (ca !== cb && ca < 9999 && cb < 9999) return ca < cb;
					if (da !== db) return da < db;
					return Number(a.imageScore || 0) > Number(b.imageScore || 0);
				}
				if (better(item, bestImageFallback)) bestImageFallback = item;
				if (overlap > 0 && better(item, bestWordOverlapImageFallback)) bestWordOverlapImageFallback = item;
			}
			function rememberDynamicColorFallbackCandidate(sigUci, dataRec, sigRec, dist, imageScore, colorDistance) {
				if (!dataRec || !sigUci || !isFinite(Number(dist))) return;
				var url = self.GetRegistryArtworkURLForUCIString ? self.GetRegistryArtworkURLForUCIString(sigUci, dataRec) : '';
				var item = { uci: sigUci, data: dataRec, signature: sigRec, imageDistance: Number(dist), imageScore: imageScore, staticColorDistance: colorDistance, imageUrl: url };
				dynamicColorFallbackPool.push(item);
				dynamicColorFallbackPool.sort(function (a, b) {
					var ad = isFinite(Number(a.imageDistance)) ? Number(a.imageDistance) : 9999;
					var bd = isFinite(Number(b.imageDistance)) ? Number(b.imageDistance) : 9999;
					if (ad !== bd) return ad - bd;
					return Number(b.imageScore || 0) - Number(a.imageScore || 0);
				});
				if (dynamicColorFallbackPool.length > 5) dynamicColorFallbackPool.length = 5;
			}
			if (quickCandidates.length && imageSignatureStore && imageSignatureStore.byUci) {
				var sigSeen = {};
				for (var qsi = 0; qsi < quickCandidates.length; qsi++) {
					var qUci = String(quickCandidates[qsi] && quickCandidates[qsi].uci || '');
					var qList = imageSignatureStore.byUci[qUci] || [];
					for (var qli = 0; qli < qList.length; qli++) {
						var sigKey = qUci + ':' + (qList[qli].dhash || qList[qli].ahash || qList[qli].hash || qli);
						if (sigSeen[sigKey]) continue;
						sigSeen[sigKey] = true;
						signatureCandidates.push(qList[qli]);
					}
				}
				try { console.log('[Identifire.ImageRecognition] limiting signature comparison to quick candidates', { publisher: publisher, signatures: signatureCandidates.length, quickCandidates: quickCandidates.length }); } catch (_) { }
			} else if (!hasStrongNameSignal || !quickCandidates.length) {
				// Image rescue is only suppressed when OCR produced a strong title/name
				// AND that OCR actually yielded quick-index candidates. A strong-looking
				// but wrong OCR name must not dead-end recognition at zero candidates.
				signatureCandidates = this.GetImageSignatureQuickCandidates ? this.GetImageSignatureQuickCandidates(publisher, imageSignatureStore, scanSignature) : [];
				if (hasStrongNameSignal && !quickCandidates.length) {
					try { console.log('[Identifire.ImageRecognition] allowing image rescue because strong OCR name produced zero quick candidates', { publisher: publisher, nameCandidates: printHints.normalizedNameCandidates, quickCandidates: quickCandidates.length, signatures: signatureCandidates.length }); } catch (_) { }
				}
			} else {
				signatureCandidates = [];
				try { console.log('[Identifire.ImageRecognition] global image rescue suppressed by strong OCR name', { publisher: publisher, nameCandidates: printHints.normalizedNameCandidates, quickCandidates: quickCandidates.length }); } catch (_) { }
			}
			for (var si = 0; si < signatureCandidates.length; si++) {
				var sigRec = signatureCandidates[si] || {};
				var sigUci = String(sigRec.registry_id || sigRec.uci || '');
				if (!sigUci) continue;
				var bestDist = self.CompareScanSignatureToRegistrySignature ? self.CompareScanSignatureToRegistrySignature(scanSignature, sigRec) : 9999;
				var imageScore = self.ImageScoreForSignatureDistance ? self.ImageScoreForSignatureDistance(bestDist, hasTextSearch, printHints) : Math.max(0, 2600 - bestDist * 85);
				var colorDistance = self.ImageSignatureColorDistance ? self.ImageSignatureColorDistance(scanSignature, sigRec) : null;
				if (colorDistance != null && isFinite(Number(colorDistance))) {
					if (colorDistance <= 24) imageScore += 700;
					else if (colorDistance <= 36) imageScore += 300;
					else if (colorDistance >= 55) imageScore = Math.max(0, imageScore - 1200);
					else if (colorDistance >= 44) imageScore = Math.max(0, imageScore - 650);
				}
				if (quickCandidates.length && hasStrongNameSignal) imageScore = Math.round(imageScore * 0.45);
				var fallbackDataRec = cards && cards[sigUci] ? cards[sigUci] : null;
				rememberImageFallback(sigUci, fallbackDataRec, sigRec, bestDist, imageScore, colorDistance);
				rememberDynamicColorFallbackCandidate(sigUci, fallbackDataRec, sigRec, bestDist, imageScore, colorDistance);
				if (bestDist > 22) continue;
				if (!byUciScore[sigUci] || byUciScore[sigUci].imageScore < imageScore) byUciScore[sigUci] = { imageScore: imageScore, imageDistance: bestDist, colorDistance: colorDistance, signature: sigRec };
			}
			Object.keys(byUciScore).forEach(function (sigUci) {
				var match = null;
				for (var k = 0; k < scored.length; k++) if (scored[k].uci === sigUci) { match = scored[k]; break; }
				var sigInfo = byUciScore[sigUci];
				if (match) {
					match.score += sigInfo.imageScore;
					match.imageScore = sigInfo.imageScore;
					match.imageDistance = sigInfo.imageDistance;
					match.imageSignature = sigInfo.signature;
					match.colorDistance = sigInfo.colorDistance;
				} else if (!quickCandidates.length && sigInfo.imageScore >= 3000) {
					var imageDataRec = cards && cards[sigUci] ? cards[sigUci] : null;
					if (imageDataRec) {
						scored.push({ score: sigInfo.imageScore + 650, uci: sigUci, data: imageDataRec, plugin: plugin, recognition: {}, quickIndex: false, quickMode: 'image-signature-rescue', imageScore: sigInfo.imageScore, imageDistance: sigInfo.imageDistance, colorDistance: sigInfo.colorDistance, imageSignature: sigInfo.signature });
					}
				}
			});
			if (!scored.length && !quickCandidates.length && (bestWordOverlapImageFallback || bestImageFallback)) {
				var forced = bestWordOverlapImageFallback || bestImageFallback;
				if (forced && forced.data) {
					var forcedMode = forced.yearMatch ? ((forced.fuzzyNameScore || 0) > 0 ? 'image-signature-year-fuzzy-name-fallback' : (forced.wordOverlap > 0 ? 'image-signature-year-word-fallback' : 'image-signature-year-fallback')) : ((forced.fuzzyNameScore || 0) > 0 ? 'image-signature-fuzzy-name-fallback' : (forced.wordOverlap > 0 ? 'image-signature-word-fallback' : 'image-signature-forced-fallback'));
					var forcedScore = Math.max(1, Number(forced.imageScore || 0)) + (forced.yearMatch ? 900 : 0) + ((forced.fuzzyNameScore || 0) > 0 ? 1200 + (forced.fuzzyNameScore || 0) * 250 : (forced.wordOverlap > 0 ? 500 : 100));
					scored.push({ score: forcedScore, uci: forced.uci, data: forced.data, plugin: plugin, recognition: {}, quickIndex: false, quickMode: forcedMode, fallback: true, imageScore: forced.imageScore, imageDistance: forced.imageDistance, colorDistance: forced.colorDistance, colorMatch: forced.colorMatch === true, imageSignature: forced.signature, wordOverlap: forced.wordOverlap || 0, fuzzyNameScore: forced.fuzzyNameScore || 0, yearMatch: forced.yearMatch === true });
					try { console.warn('[Identifire.ImageRecognition] forcing best available image candidate fallback', { publisher: publisher, uci: forced.uci, name: imageFallbackNameForRecord(forced.data), imageDistance: forced.imageDistance, imageScore: forced.imageScore, colorDistance: forced.colorDistance, colorMatch: forced.colorMatch === true, wordOverlap: forced.wordOverlap || 0, fuzzyNameScore: forced.fuzzyNameScore || 0, yearMatch: forced.yearMatch === true, years: printHints && printHints.years || [], signatureCandidates: signatureCandidates.length }); } catch (_) { }
				}
			}
			if (imageData && dynamicColorFallbackPool.length) {
				imageData._identifireDynamicColorFallbackPool = dynamicColorFallbackPool.slice(0, 5);
				try { console.log('[Identifire.ImageRecognition] dynamic color fallback pool', { publisher: publisher, candidates: imageData._identifireDynamicColorFallbackPool.map(function (x) { return { uci: x.uci, name: imageFallbackNameForRecord(x.data), imageDistance: x.imageDistance, hasUrl: !!x.imageUrl }; }) }); } catch (_) { }
			}
		}

		scored.sort(function (a, b) {
			var ds = (b.score || 0) - (a.score || 0);
			if (ds) return ds;
			var ai = isFinite(Number(a.imageDistance)) ? Number(a.imageDistance) : 9999;
			var bi = isFinite(Number(b.imageDistance)) ? Number(b.imageDistance) : 9999;
			return ai - bi;
		});
		if (!scored.length) {
			try { console.warn('[Identifire] no recognition candidates', { publisher: publisher, searchTextLength: search.length, rawTextSample: String(searchRaw || '').slice(0, 220), printHints: printHints, recognitionRecords: recognitionRecords.length, cards: cardIndex.length, quickCandidates: quickCandidates.length, hasImageSearch: hasImageSearch, imageSignatureRecords: imageSignatureRecords.length }); } catch (_) { }
		} else {
			try { console.log('[Identifire] recognition candidates', { publisher: publisher, searchTextLength: search.length, rawTextSample: String(searchRaw || '').slice(0, 220), printHints: printHints, top: scored.slice(0, 5).map(function (c) { return { score: c.score, uci: c.uci, name: c.data && (c.data.name || (c.data.raw && (c.data.raw.cardname || c.data.raw.name)) || c.recognition && c.recognition.name), set: c.data && (c.data.set_name || c.data.set || c.data.raw && (c.data.raw.setname || c.data.raw.set)), imageScore: c.imageScore || 0, imageDistance: c.imageDistance, nameOCR: c.candidateNameOCR || null, numberOCR: c.candidateNumberOCR || null, quickMode: c.quickMode || '', colorDistance: c.colorDistance }; }) }); } catch (_) { }
		}
		return scored.slice(0, 10);
	},

	RunSharedNativeCardRecognition: function (imageData, plugin, options) {
		options = options || {};
		plugin = plugin || this.GetCurrentIdentifirePlugin() || {};
		if (this.gCinter.IsHostedBrowser?.()) {
			return Promise.resolve(this.FindRecognitionCandidates(imageData, plugin));
		}
		var publisher = String(plugin.publisher_code || '').toUpperCase();
		if (!publisher) return Promise.reject(new Error('Native C++ card recognition requires publisher_code'));
		var self = this;
		return Promise.resolve(this.EnsureImageRecognitionSignals ? this.EnsureImageRecognitionSignals(imageData || {}) : imageData).then(function () {
			var rawText = self.BuildRecognitionSearchText ? self.BuildRecognitionSearchText(imageData || {}) : String(imageData && imageData.text || '');
			var sig = imageData && imageData.image_signature ? imageData.image_signature : null;
			if (!String(rawText || '').trim() && !(sig && (sig.ahash || sig.dhash))) return [];
			return self.RequestNativeIdentifire('recognize', {
				publisher: publisher,
				ocr_text: String(rawText || ''),
				image_signature: sig ? {
					ahash: String(sig.ahash || ''),
					dhash: String(sig.dhash || ''),
					avg_rgb: Array.isArray(sig.avg_rgb) ? sig.avg_rgb.slice(0, 3) : []
				} : null,
				limit: Math.max(1, Math.min(50, Number(options.limit || 20) || 20))
			});
		}).then(function (response) {
			if (!response || response.ok === false) throw new Error(response && response.error ? response.error : 'Native C++ recognition failed');
			var rows = Array.isArray(response.candidates) ? response.candidates : [];
			var cards = self.gCinter && self.gCinter.gUCRegData && self.gCinter.gUCRegData[publisher] && self.gCinter.gUCRegData[publisher].Cards;
			var mapped = rows.map(function (row) {
				var uci = String(row && row.uci || '');
				var existing = cards && uci ? cards[uci] : null;
				var data = existing || {
					name: String(row && row.name || uci),
					set_name: String(row && row.set_name || ''),
					set_code: String(row && row.set_code || ''),
					year: String(row && row.year || ''),
					collector_number: String(row && row.collector_number || ''),
					raw: {
						cardname: String(row && row.name || ''),
						setname: String(row && row.set_name || ''),
						setcode: String(row && row.set_code || ''),
						year: String(row && row.year || ''),
						collectornumber: String(row && row.collector_number || '')
					}
				};
				return {
					uci: uci,
					score: Number(row && row.score || 0),
					reason: String(row && row.reason || 'native-cpp'),
					plugin: plugin,
					data: data,
					native: true
				};
			}).filter(function (x) { return !!x.uci; });
			try { console.log('[Identifire.NativeCPP] recognition complete', { publisher: publisher, candidates: mapped.length, top: mapped[0] && { uci: mapped[0].uci, name: mapped[0].data && mapped[0].data.name, score: mapped[0].score, reason: mapped[0].reason } }); } catch (_) { }
			return mapped;
		});
	},

	RecognitionResultFromCandidate: function (candidate) {
		if (!candidate) return null;
		candidate = candidate || {};
		var data = candidate.data || {};
		var raw = data.raw || {};
		var uci = String(candidate.uci || (data.uci && data.uci.getCardUCIString ? data.uci.getCardUCIString() : data.uci) || "");
		return {
			ok: !!uci,
			uci: uci,
			score: candidate.score || 0,
			fallback: !!candidate.fallback,
			image_score: candidate.imageScore || 0,
			image_distance: candidate.imageDistance,
			plugin: candidate.plugin || this.GetCurrentIdentifirePlugin(),
			data: data,
			name: String(data.name || raw.cardname || raw.name || uci),
			card_type: String(data.card_type || data.type || raw.cardtype || raw.type || ""),
			set_name: String(data.set_name || raw.setname || raw.set || ""),
			image_url: String(data.image_url || data.imageUrl || data.card_uri || data.cardUri || raw.imageurl || raw.imageuri || raw.largeimage || raw.large || ""),
			cropped_image_url: String(data.image_url_cropped || data.image_uri_cropped || raw.croppedimageurl || raw.imageartcrop || "")
		};
	},

	RecognizeCurrentImage: function (imageData, options) {
		options = options || {};
		var self = this;

		var orientationAlreadyHandled = !!(options.skipOrientationCheck === true || (imageData && imageData._identifireStage1CanonicalReady === true));
		if (!orientationAlreadyHandled && !options._afterOrientationCheck && imageData && this.EnsureCardOrientationForRecognition) {
			return this.EnsureCardOrientationForRecognition(imageData, options).then(function () {
				return self.RecognizeCurrentImage(imageData, Object.assign({}, options, { _afterOrientationCheck: true }));
			});
		}
		if (orientationAlreadyHandled && imageData) imageData._identifireOrientationChecked = true;

		// Recognition OCR is always taken from the final canonical C++ crop.
		if (!options._afterOcrRetry && imageData) {
			imageData.text = '';
			imageData.words = [];
			imageData.lines = [];
			imageData.paragraphs = [];
			imageData.ocr_source = '';
			imageData._needsCanonicalOcr = true;
		}
		if (!options._afterOcrRetry && imageData && this.EnsureRecognitionSignals && !(this.HasRecognitionSignals && this.HasRecognitionSignals(imageData))) {
			return this.EnsureRecognitionSignals(imageData, options).then(function () {
				return self.RecognizeCurrentImage(imageData, Object.assign({}, options, { _afterOcrRetry: true }));
			});
		}

		if (options.isCurrent && !options.isCurrent()) return Promise.resolve(null);
		// Clear the prior card before doing any work. A failed/slow recognition can
		// never leave Sol Ring (or any previous result) displayed for a new scan.
		this.currentRecognitionResult = null;
		this.currentRecognitionCandidates = [];
		this._identifireOCRCandidateUCIs = [];
		this._identifireSelectorMode = 'universe';

		if (this.IsLikelyCardBackImageData && this.IsLikelyCardBackImageData(imageData)) {
			if (options.render !== false) this.UpdateViewers(imageData, '', null);
			if (this.gCinter && this.gCinter.UpdateStatusBar) this.gCinter.UpdateStatusBar('Card back detected. Registry identification skipped.', { origin: 'Identifire.Recognize', state: 'info' });
			return Promise.resolve(null);
		}

		var plugin = this.GetCurrentIdentifirePlugin() || {};
		var ready = (this.gCinter && typeof this.gCinter.LoadIdentifirePluginRegistry === 'function')
			? this.gCinter.LoadIdentifirePluginRegistry(plugin, null, { load_recognition: false, unload_others: true, retry: true, reason: 'Identifire native recognition UI data' })
			: Promise.resolve(true);

		return Promise.resolve(ready).then(function (result) {
			if (!result || result.ok === false) throw new Error((result && result.error) || 'Identifire registry unavailable');
			return self.RunSharedNativeCardRecognition(imageData, plugin, { limit: 20 });
		}).then(function (candidates) {
			if (options.isCurrent && !options.isCurrent()) return null;
			self.currentRecognitionCandidates = Array.isArray(candidates) ? candidates : [];
			self._identifireOCRCandidateUCIs = self.currentRecognitionCandidates.map(function (c) { return String(c && c.uci || ''); }).filter(Boolean);
			self._identifireSelectorMode = self._identifireOCRCandidateUCIs.length ? 'ocr' : 'universe';
			self.currentRecognitionResult = self.RecognitionResultFromCandidate(self.currentRecognitionCandidates[0]);
			if (options.sourceResult) self.lastSourceImportResult = options.sourceResult;
			self.UpdateIdentifireModeUI && self.UpdateIdentifireModeUI();
			self.RenderTemplatePropertiesPanel && self.RenderTemplatePropertiesPanel(self.currentRecognitionResult);
			if (self.currentRecognitionResult && self.currentRecognitionResult.uci) {
				try { self.gCinter.SetCurrentRegistryCard && self.gCinter.SetCurrentRegistryCard(self.currentRecognitionResult.uci); } catch (_) { }
				if (options.render !== false) self.UpdateViewers(imageData, self.currentRecognitionResult.uci, self.currentRecognitionResult);
				if (self.gCinter && self.gCinter.UpdateStatusBar) self.gCinter.UpdateStatusBar((self.gCinter.IsHostedBrowser?.() ? 'Suggested match — verify printing: ' : 'Recognized ') + self.currentRecognitionResult.name + '.', { origin: 'Identifire.Recognize', state: 'success' });
			} else {
				if (options.render !== false) self.UpdateViewers(imageData, '', null);
				if (self.gCinter && self.gCinter.UpdateStatusBar) self.gCinter.UpdateStatusBar('Source card loaded. No registry match yet.', { origin: 'Identifire.Recognize', state: 'warning' });
			}
			return self.currentRecognitionResult;
		});
	},

	BlobFromImageData: function (imageData) {
		if (!imageData) return null;
		if (imageData.file instanceof Blob) return imageData.file;
		return this.DataUrlToBlob(imageData.file || imageData.dataUrl || imageData.dataURL || "");
	},

	CacheRegistryArtworkBlob: function (recognition, blob) {
		if (!recognition || !recognition.uci || !(blob instanceof Blob) || !blob.size) return Promise.resolve(null);
		this._registryArtworkCachePromises = this._registryArtworkCachePromises || {};
		var key = String(recognition.uci);
		if (this._registryArtworkCachePromises[key]) return this._registryArtworkCachePromises[key];
		var fd = new FormData();
		fd.append('uci', key);
		fd.append('publisher', String(recognition.publisher || (recognition.plugin && recognition.plugin.publisher_code) || ''));
		fd.append('image', blob, key.replace(/[\\/:*?"<>|]+/g, '_') + '.jpg');
		var promise = fetch(window.CINTERFORGE_HOST_MODE === 'Terminal' ? '/card-service/registryCache' : '/registryCache', { method: 'POST', body: fd, cache: 'no-store' }).then(function (response) {
			if (!response.ok) throw new Error('registry cache ' + response.status);
			return response.json();
		}).then(function (result) {
			try { console.log('[Identifire] registry artwork cached', result); } catch (_) { }
			return result;
		}).catch(function (e) {
			console.warn('[Identifire] registry artwork cache failed', { uci: key, error: e && e.message ? e.message : String(e) });
			return null;
		});
		this._registryArtworkCachePromises[key] = promise;
		return promise;
	},

	CacheRegistryArtworkURLBlob: function (recognition, url) {
		if (!recognition || !recognition.uci || !url || !/^https?:\/\//i.test(url)) return Promise.resolve(null);
		this._registryArtworkCachePromises = this._registryArtworkCachePromises || {};
		var key = String(recognition.uci) + '|url';
		if (this._registryArtworkCachePromises[key]) return this._registryArtworkCachePromises[key];
		var fd = new FormData();
		fd.append('uci', String(recognition.uci));
		fd.append('publisher', String(recognition.publisher || (recognition.plugin && recognition.plugin.publisher_code) || ''));
		fd.append('image_url', String(url));
		var promise = fetch(window.CINTERFORGE_HOST_MODE === 'Terminal' ? '/card-service/registryCache' : '/registryCache', { method: 'POST', body: fd, cache: 'no-store' }).then(function (response) {
			if (!response.ok) throw new Error('registry cache ' + response.status);
			return response.json();
		}).then(function (result) {
			if (!result || !result.url) throw new Error('registry cache did not return local url');
			return fetch(result.url, { cache: 'no-store' });
		}).then(function (response) {
			if (!response.ok) throw new Error('local registry artwork fetch ' + response.status);
			return response.blob();
		}).catch(function (e) {
			console.warn('[Identifire] registry artwork URL cache failed', { uci: recognition && recognition.uci, url: url, error: e && e.message ? e.message : String(e) });
			return null;
		});
		this._registryArtworkCachePromises[key] = promise;
		return promise;
	},

	FetchRegistryArtworkBlob: function (recognition) {
		var self = this;
		var url = String((recognition && (recognition.image_url || recognition.cropped_image_url)) || "");
		if (!url || !/^https?:\/\//i.test(url)) return Promise.resolve(null);
		var publisherToken = String((recognition && (recognition.publisher || recognition.publisher_code || recognition.registry_publisher || recognition.uci)) || '').toUpperCase();
		if (publisherToken.indexOf('KONAMI') >= 0 || publisherToken.indexOf('YGDB') >= 0) {
			// YGOPRODeck images do not allow browser CORS from the local app.  Route
			// Yu-Gi-Oh! artwork through the same local registry cache endpoint used by
			// saved registry assets, then read the same-origin cached file.
			return this.CacheRegistryArtworkURLBlob(recognition, url);
		}
		return fetch(url, { cache: 'force-cache', mode: 'cors' }).then(function (response) {
			if (!response.ok) throw new Error('image fetch ' + response.status);
			return response.blob();
		}).then(function (blob) {
			self.CacheRegistryArtworkBlob(recognition, blob);
			return blob;
		}).catch(function (e) {
			console.warn('[Identifire] registry artwork fetch failed; using cropped source image', url, e);
			return null;
		});
	},

	GetIdentifireGeneratedCardCategory: function (plugin) {
		plugin = plugin || this.GetCurrentIdentifirePlugin && this.GetCurrentIdentifirePlugin() || {};
		var type = String(plugin.uci_type_code || plugin.registry_type_code || '').toUpperCase();
		// Identified registry cards are local Vault Items.  SCRY/PTCG/YGDB remain
		// the source-registry family stored in metadata.registry_type_code and in
		// the remote registry_uci; they are not the generated saved-card UCI type.
		if (type === 'SCRY' || type === 'PTCG' || type === 'YGDB') return 'vault-item';
		return String(plugin.mode || plugin.card_category || 'vault-item');
	},

	BuildIdentifireEmbeddedSourceCardAssets: function (sourceResult, sourceBlob, sourceCropBlob, recognition, plugin) {
		var self = this;
		var assets = [];
		function safeName(value, fallback) {
			return String(value || fallback || 'asset').replace(/[\\/:*?"<>|]+/g, '_').replace(/^\.+/, '_');
		}
		function addBlobAsset(id, name, path, role, kind, mime, blob, metadata) {
			if (!(blob instanceof Blob) || !blob.size) return;
			assets.push({ id: id, name: name, path: path, role: role, kind: kind, mime: mime || blob.type || 'application/octet-stream', blob: blob, metadata: metadata || {} });
		}
		function stringifyIdentifireSettings(value) {
			// Recognition/source-import objects can inherit live card package objects
			// with back-pointers.  The embedded settings asset is diagnostic JSON, so
			// strip non-serializable runtime fields instead of failing the card save.
			var seen = typeof WeakSet === 'function' ? new WeakSet() : null;
			return JSON.stringify(value, function (key, item) {
				if (key === '_cardPackageBundle' || key === 'cardPackageBundle' || key === 'cardPackage' || key === 'packageBundle') return undefined;
				if (key === 'file' || key === 'blob' || key === 'sourceBlob' || key === 'sourceCropBlob' || key === 'art_original' || key === 'source_image') return undefined;
				if (typeof item === 'function') return undefined;
				if (typeof Blob !== 'undefined' && item instanceof Blob) return { type: item.type || '', size: item.size || 0 };
				if (item && typeof item === 'object') {
					if (seen) {
						if (seen.has(item)) return undefined;
						seen.add(item);
					}
				}
				return item;
			}, 2);
		}
		var sourceUci = sourceResult && sourceResult.uci ? String(sourceResult.uci) : '';
		var registryUci = recognition && recognition.uci ? String(recognition.uci) : '';
		var settings = {
			source_uci: sourceUci,
			registry_uci: registryUci,
			plugin_id: plugin && plugin.plugin_id || '',
			template_name: plugin && plugin.template_name || '',
			publisher_code: plugin && plugin.publisher_code || '',
			uci_type_code: plugin && plugin.uci_type_code || '',
			recognition: recognition || null,
			panel_values: self.GetCurrentTemplatePanelValues ? (self.GetCurrentTemplatePanelValues() || {}) : {},
			source_import: sourceResult || null
		};
		addBlobAsset('identifire_settings', 'identifire_settings.json', 'Identifire/identifire_settings.json', 'identifire-settings', 'json', 'application/json', new Blob([stringifyIdentifireSettings(settings)], { type: 'application/json' }), { registry_uci: registryUci, source_uci: sourceUci });
		var savedUrl = '';
		try { savedUrl = sourceResult && sourceResult.savedPath && self.BuildSavedCardURL ? self.BuildSavedCardURL(sourceResult.savedPath) : ''; } catch (_) { savedUrl = ''; }
		if (!savedUrl) return Promise.resolve(assets);
		return fetch(savedUrl, { cache: 'no-store' }).then(function (response) {
			if (!response.ok) throw new Error('source card fetch ' + response.status);
			return response.blob();
		}).then(function (sourceCardBlob) {
			addBlobAsset('identifire_source_card', safeName(sourceUci || 'source_card') + '.jpg', 'Identifire/SourceCards/' + safeName(sourceUci || 'source_card') + '.jpg', 'identifire-source-card', 'card', 'image/jpeg', sourceCardBlob, { uci: sourceUci, registry_uci: registryUci });
			return assets;
		}).catch(function (e) {
			console.warn('[Identifire] could not embed saved SRCI card; saving identifire settings only', e);
			return assets;
		});
	},

	CreateAndSaveIdentifiedRegistryCard: function (recognition) {
		var self = this;
		recognition = recognition || this.currentRecognitionResult || null;
		var plugin = this.GetCurrentIdentifirePlugin ? this.GetCurrentIdentifirePlugin() : null;
		if (!recognition || !recognition.uci || !plugin) {
			if (this.gCinter && this.gCinter.UpdateStatusBar) this.gCinter.UpdateStatusBar('No recognized card is selected yet.', { origin: 'Identifire.Save', state: 'error' });
			return Promise.resolve(null);
		}
		var sourceBlob = this.BlobFromImageData(this.lastImageData);
		var imageData = this.lastImageData || {};
		var stage1CleanBlob =
			(imageData.canonicalCropFile instanceof Blob && imageData.canonicalCropFile.size ? imageData.canonicalCropFile : null) ||
			(imageData.croppedFile instanceof Blob && imageData.croppedFile.size ? imageData.croppedFile : null) ||
			(imageData.sourceCardArtworkFile instanceof Blob && imageData.sourceCardArtworkFile.size ? imageData.sourceCardArtworkFile : null);
		var sourceCropPromise = null;
		if (stage1CleanBlob instanceof Blob && stage1CleanBlob.size) {
			// VLTI cards must render the canonical Identifire cleaned scan in the template art slot.
			// Re-cropping the raw source image here can regress the saved card face back to
			// the original scan/photo while the registry preview still shows the cleaned image.
			try { console.log('[Identifire.Save] using existing Stage 1 cleaned crop for VLTI artwork', { size: stage1CleanBlob.size, stage: imageData.stage1_latest_preview_stage || '', crop: imageData.crop_rect || null }); } catch (_) { }
			sourceCropPromise = Promise.resolve(stage1CleanBlob);
		} else {
			sourceCropPromise = sourceBlob && this.gCinter && this.gCinter.CropImageBlobToCardAspectAsync ? this.gCinter.CropImageBlobToCardAspectAsync(sourceBlob, { aspect: 2.5 / 3.5, maxHeight: 1400, textBoxes: (imageData && imageData.words) || [], ocrText: (imageData && imageData.text) || '', preserveOriginal: imageData && imageData.is_card_back === true, fillStyle: this.GetIdentifirePublisherBorderFillStyle ? this.GetIdentifirePublisherBorderFillStyle(plugin) : '#050505', outerBorderPixels: 20 }) : Promise.resolve(sourceBlob);
		}
		return Promise.all([this.FetchRegistryArtworkBlob(recognition), sourceCropPromise]).then(function (parts) {
			var sourceCropBlob = parts[1];
			// The saved Vault Item artwork is the cropped scan from Identifire.
			// The downloaded Scryfall/registry image is reference/cache data only.
			var artworkBlob = sourceCropBlob || parts[0];
			if (!(artworkBlob instanceof Blob) || !artworkBlob.size) throw new Error('No artwork bytes are available for identified card save.');
			return self.BuildIdentifireEmbeddedSourceCardAssets(self.lastSourceImportResult, sourceBlob, sourceCropBlob, recognition, plugin).then(function (embeddedAssets) {
				var registryUrl = self.BuildIdentifireRegistryCardURL ? self.BuildIdentifireRegistryCardURL(recognition) : ('https://ucreg.io/reg/cards/' + encodeURIComponent(recognition.uci));
				var registryJsonUrl = self.BuildIdentifireRegistryJSONURL ? self.BuildIdentifireRegistryJSONURL(recognition) : ('https://json.ucreg.io/uci/' + encodeURIComponent(recognition.uci) + '.json');
				var localCategory = self.GetIdentifireGeneratedCardCategory ? self.GetIdentifireGeneratedCardCategory(plugin) : 'vault-item';
				var registryFamily = String(plugin.uci_type_code || plugin.registry_type_code || '').toUpperCase();
				if (!/^(SCRY|PTCG|YGDB)$/.test(registryFamily)) registryFamily = String(plugin.mode || 'registry').toUpperCase();
				var metadata = {
					// Save a new local CinterForge card. The registry UCI is source data,
					// not the generated card container UCI accepted by /saveCard.
					// Sending WIZCST... as the top-level uci makes the backend fail
					// correctly because registry UCIs do not carry generated-card dates.
					save_intent: 'new-card',
					template_name: plugin.template_name || plugin.plugin_id,
					template: plugin.template_name || plugin.plugin_id,
					template_id: plugin.template_name || plugin.plugin_id,
					templateId: plugin.template_name || plugin.plugin_id,
					// Backend generated-card container category.  Identified cards save as
					// Vault Items (VLTI), not as source-registry SCRY/PTCG/YGDB UCIs.
					card_category: localCategory,
					cardCategory: localCategory,
					generated_card_category: localCategory,
					generatedCardCategory: localCategory,
					// Registry/display family.  Collection/plugins use these to route UI.
					card_section: 'VLTI',
					cardSection: 'VLTI',
					card_folder: 'VLTI',
					cardFolder: 'VLTI',
					registry_type_code: registryFamily || '',
					registry_card_family: registryFamily || '',
					card_type: 'registry-card',
					cardType: 'registry-card',
					cf_card_type: 'registry-card',
					kind: 'registry-card',
					collection_card_type: String(plugin.collection_scope || '').replace(/^identifire-/, 'registry-') || ('registry-' + String(registryFamily || 'vault').toLowerCase()),
					card_session_type: String(plugin.collection_scope || '').replace(/^identifire-/, 'registry-') || ('registry-' + String(registryFamily || 'vault').toLowerCase()),
					card_title: recognition.name || recognition.uci,
					title: recognition.name || recognition.uci,
					description: 'Identified by CinterForge Identifire',
					prompt_text: recognition.name || recognition.uci,
					source_uci: self.lastSourceImportResult && self.lastSourceImportResult.uci ? self.lastSourceImportResult.uci : '',
					identifire_source_uci: self.lastSourceImportResult && self.lastSourceImportResult.uci ? self.lastSourceImportResult.uci : '',
					identifire_plugin_id: plugin.plugin_id,
					identifire_mode: plugin.mode || '',
					identifire_publisher_code: plugin.publisher_code || '',
					identifire_uci_type_code: registryFamily || '',
					registry_uci: recognition.uci,
					registry_url: registryUrl,
					registry_json_url: registryJsonUrl,
					identifire_qr_url: registryJsonUrl,
					qr_text: registryJsonUrl,
					recognition_score: String(recognition.score || 0),
					recognition_name: recognition.name || '',
					recognition_set_name: recognition.set_name || '',
					recognition_card_type: recognition.card_type || '',
					source_image_uri: 'Identifire/Cropped/' + (recognition.uci || 'registry-card') + '.jpg',
					source_image_name: (recognition.uci || 'registry-card') + '.jpg',
					art_original: artworkBlob,
					source_image: artworkBlob
				};
				var panelValues = self.GetCurrentTemplatePanelValues ? (self.GetCurrentTemplatePanelValues() || {}) : {};
				Object.keys(panelValues).forEach(function (key) {
					// Panel values describe visible registry selectors only. They must never
					// overwrite the generated-card save identity or the recognized record.
					if (/^(uci|UCI|save_intent)$/i.test(String(key || ''))) return;
					if (/^(date|number|card_number|set_number|name|card_name|title|card_title|publisher|publishers|set|set_name|set_names|year|years)$/i.test(String(key || ''))) return;
					metadata[key] = panelValues[key];
				});
				var recognizedValues = self.BuildIdentifirePanelValues ? (self.BuildIdentifirePanelValues(recognition) || {}) : {};
				['publisher', 'publishers', 'publisher_code', 'year', 'years', 'set', 'set_code', 'set_name', 'set_names', 'number', 'card_number', 'set_number', 'set_numbers', 'name', 'card_name', 'card_names', 'title', 'card_title'].forEach(function (key) {
					if (recognizedValues[key] !== undefined && recognizedValues[key] !== null && String(recognizedValues[key]).trim() !== '') metadata[key] = recognizedValues[key];
				});
				metadata.registry_uci = recognition.uci;
				metadata.source_registry_uci = recognition.uci;
				metadata.identifire_registry_uci = recognition.uci;
				if (self.gCinter && self.gCinter.UpdateStatusBar) self.gCinter.UpdateStatusBar('Saving identified card ' + recognition.name + '…', { origin: 'Identifire.Save', state: 'loading' });
				return self.gCinter.CreateCardFromImageAndMetadataAsync({
					templateName: plugin.template_name || plugin.plugin_id,
					cardBlob: artworkBlob,
					metadata: metadata,
					cardCategory: localCategory,
					cardAssets: embeddedAssets,
					saveIntent: 'new-card',
					renderTemplate: true,
					requireRenderedTemplate: false,
					artworkFitMode: 'contain',
					artworkTargetAspect: 2.5 / 3.5,
					artworkFillStyle: self.GetIdentifirePublisherBorderFillStyle ? self.GetIdentifirePublisherBorderFillStyle(plugin) : '#050505',
					qrText: registryJsonUrl,
					renderTimeoutMs: 20000
				}).then(function (result) {
					self.lastIdentifiedCardResult = result;
					if (self.gCinter && self.gCinter.UpdateStatusBar) self.gCinter.UpdateStatusBar('Saved identified card ' + recognition.name + '.', { origin: 'Identifire.Save', state: 'success' });
					try { document.dispatchEvent(new CustomEvent('identifire:identified-card-saved', { detail: result })); } catch (_) { }
					return result;
				});
			});
		}).catch(function (e) {
			console.warn('[Identifire] identified card save failed', e);
			if (self.gCinter && self.gCinter.UpdateStatusBar) self.gCinter.UpdateStatusBar('Identified-card save failed: ' + (e && e.message ? e.message : String(e)), { origin: 'Identifire.Save', state: 'error' });
			return { ok: false, error: e && e.message ? e.message : String(e) };
		});
	},

	doRecognition: function (imageData) {
		// Legacy synchronous JavaScript recognition is intentionally disabled.
		// Production/manual/automation recognition is asynchronous and native C++
		// through RecognizeCurrentImage -> craftmaster.card.recognize.
		return this.currentRecognitionResult && this.currentRecognitionResult.uci
			? String(this.currentRecognitionResult.uci)
			: "";
	}

}

/*
Identifire selector lifecycle override.
Publisher/type popup values are plugin-selection tokens, not UCIs.  Treating
POKEMN/KONAMI as a UCI was causing selection crashes/restarts and empty menus.
*/
IdentifireWorkspace.prototype.OnIdentifireTemplatePanelChanged = function (eventInfo) {
	if (!eventInfo || !eventInfo.id) return;
	this._identifirePanelValues = this._identifirePanelValues || {};
	this._identifirePanelValues[eventInfo.id] = eventInfo.value;
	if (this.panelRenderer && this.panelRenderer.values) this.panelRenderer.values[eventInfo.id] = eventInfo.value;
	var searchTarget = eventInfo.ctrl && eventInfo.ctrl.identifireSearchTarget ? String(eventInfo.ctrl.identifireSearchTarget) : '';
	if (searchTarget) {
		this._identifireSelectorSearchQueries = this._identifireSelectorSearchQueries || {};
		this._identifireSelectorSearchQueries[searchTarget] = String(eventInfo.value || '').trim();
		return;
	}
	var source = String(eventInfo.source || (eventInfo.ctrl && eventInfo.ctrl.source) || '').toLowerCase();
	if (this.NormalizeIdentifireSelectorSource) source = this.NormalizeIdentifireSelectorSource(source);
	var selected = this.ResolveIdentifirePanelSelectionToUCI ? this.ResolveIdentifirePanelSelectionToUCI(eventInfo) : '';
	if (selected && selected.indexOf('plugin:') === 0) {
		var pluginId = selected.substring('plugin:'.length);
		this._identifirePanelValues = {};
		this.SetIdentifireMode(pluginId, { loadRegistry: true, selectDefault: true, forceRegistry: false });
		return;
	}
	if ((source === 'publishers' || source === 'publisher' || source === 'types' || source === 'type') && selected && !/^\w{5,}/.test(selected)) {
		this.SetIdentifireMode(selected, { loadRegistry: true, selectDefault: true, forceRegistry: false });
		return;
	}
	if (selected) {
		this._identifirePanelValues = {};
		this.SelectRegistryUCIForIdentifire(selected, { render: true, updatePanel: true });
		return;
	}
	// Popup changes should resolve to a UCI. If they do not, leave the current
	// rendered card alone rather than causing a noisy re-render.
	if (source === 'card_names' || source === 'set_names' || source === 'year' || source === 'publishers') return;

	try {
		this.RenderRegistryPreview && this.RenderRegistryPreview(this.currentRecognitionResult || {}, this.GetCroppedImageSourceForRender(this.lastImageData) || this.GetRawImageSourceForRender(this.lastImageData));
	} catch (e) {
		console.warn('[Identifire] property-change render refresh failed', e);
	}
};
