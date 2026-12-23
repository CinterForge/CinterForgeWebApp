/*
Cinter3D.js
---------
Babylon.js-based 3D viewer and scene controller for CinterForge.

Responsibilities:
- Own the Babylon engine, scene, camera, and render loop
- Load and initialize viewer plugins
- Download and load glTF + BIN assets
- Convert glTF assets into a self-contained form when needed
- Route pointer, keyboard, mouse, and touch interaction
- Support carousel mode and plugin-driven rendering flows

Primary collaborators:
- CinterCompositor
- Cinter3DCarousel
- Template/plugin scripts loaded at runtime

Main workflow:
1. initialize(...)
   - binds the viewer container/canvas
   - initializes input state
   - loads the requested plugin
   - downloads glTF + BIN assets
   - builds a self-contained glTF blob URL
   - loads the 3D scene

2. Load(...)
   - asks the active plugin to load template/artwork content into the scene

3. Render(...)
   - asks the active plugin to render the requested mode
*/

(function () {
	var global = (function () { return this; }).call();
	global.Cinter3D = global.Cinter3D || function () { };
})();

Cinter3D = function (cinter) {
	this.gCinter = cinter;
	this.routerInit = false;
	this.clickCallback = null;
	this.hoverCallback = null;
	this.compositor = new CinterCompositor(cinter);

	this.scene = null;
	this.engine = null;
	this.camera = null;
	this.canvas = null;
	this.container = null;
	this.carousel = null;
	this.currentPlugin = null;
	this.currentPluginName = "";
	Cinter3D._viewerInstanceCounter = (Cinter3D._viewerInstanceCounter || 0) + 1;
	this._viewerInstanceId = Cinter3D._viewerInstanceCounter;
	this.loadedPlugins = {};
	this.pluginInitState = {};
	this.pluginInitCallbacks = {};
	this._activeRenderPlugin = null;
	this._activeRenderPluginName = "";
	this._activeTemplateSource = null;
	this._loadRequestToken = 0;
	this.conversionScene = null;
	this.gltfDataURL = null;
	this.templateURL = "";
	this.exportCallback = null;
	this.exportCallbackData = null;

	this.gSceneLoaded = false;
	this.spaceIsUp = true;
	this.lastSpace = 0;
	this.lastKey = 0;
	this.keyEvent = null;
	this.keyState = [];
	this.fUpdateInterval = 100;

	this._revokeOnUnload = [];
	this._gltfResolverInstalled = false;
	this._cameraExternallyConfigured = false;
	this.autoCenterCamera = true;
	this._renderLoopCallback = null;
	this._renderingSuspended = false;
	Cinter3D._instances = Cinter3D._instances || [];
	Cinter3D._instances.push(this);


	this.serviceHost = (window.location && window.location.hostname) ? window.location.hostname : "127.0.0.1";
	this.viewerServiceBase = this.gCinter.GetViewerServiceBase()

};

Cinter3D.prototype = {

	constructor: Cinter3D,

	initialize: function (renderCanvas, gltfURL, binURL, pluginName, callback) {
		var self = this;
		var cinter = this.gCinter;

		this.scene = null;
		this.conversionScene = null;
		this.exportCallback = null;
		this.exportCallbackData = null;
		this.templateURL = "";
		this.fUpdateInterval = 100;
		this.gSceneLoaded = false;
		this.spaceIsUp = true;
		this.keyEvent = null;
		this._cameraExternallyConfigured = false;
		this._revokeOnUnload = [];
		this._sourceGltfUrl = gltfURL;

		for (var i = 0; i < 255; i++) {
			this.keyState[i] = 0;
		}

		var d = new Date();
		this.lastSpace = d.getTime();
		this.lastKey = d.getTime();

		this.SetContainer(renderCanvas);
		this.BindInputEvents();

		this.LoadPlugin(pluginName, function () {
			cinter.DownloadItem(gltfURL, gltfURL, "arraybuffer", function (gltfBytes) {
				cinter.DownloadItem(binURL, binURL, "arraybuffer", function (binBytes) {
					try {
						var gltf = JSON.parse(self.ArrayBufferToSanitizedJsonText(gltfBytes));
						console.log(
							"BIN bytes",
							new Uint8Array(binBytes).byteLength,
							"expected",
							gltf.buffers[0].byteLength
						);

						self.gltfDataURL = self.MakeSingleFileGltfBlobUrl(gltfBytes, binBytes);

						self.MakeSelfContainedGltfUrl_NoAwait(
							cinter,
							gltfURL,
							gltfBytes,
							binBytes,
							function (finalGltfUrl) {
								self.gltfDataURL = finalGltfUrl;
								self._revokeOnUnload.push(finalGltfUrl);
								self.Load3DFile(self.container, function () {
									if (callback) {
										callback();
									}
								});
							}
						);
					} catch (e) {
						console.error("Failed to build single-file glTF:", e);
					}
				});
			});
		});
	},

	/*
	Cancels the current plugin/template load lifecycle.

	This is important when switching between Collection carousel rendering, Forge
	card rendering, and plugin-driven artwork rendering.  The previous plugin gets
	a chance to deactivate before Cinter3D accepts a new load/render request.
	*/
	CancelActiveLoad: function (reason) {
		this._loadRequestToken = (this._loadRequestToken || 0) + 1;
		try {
			if (this._activeRenderPlugin && typeof this._activeRenderPlugin.OnDeactivate === "function") {
				this._activeRenderPlugin.OnDeactivate({ reason: reason || "cancel-active-load", previousPluginName: this._activeRenderPluginName || this.currentPluginName || "" });
			}
		} catch (e) {
			console.warn("Cinter3D CancelActiveLoad OnDeactivate failed", e);
		}
		this._activeRenderPlugin = null;
		this._activeRenderPluginName = "";
		this._activeTemplateSource = null;
	},

	/*
	Disposes Babylon resources owned by this viewer instance.

	Object URLs created for self-contained glTF assets are revoked here.  Workspace
	switches and repeated renders depend on this cleanup to avoid stale assets,
	stale plugin state, and WebGL resource leaks.
	*/
	UnloadScene: function () {
		try {
			if (this.engine && this._renderLoopCallback && typeof this.engine.stopRenderLoop === "function") {
				try { this.engine.stopRenderLoop(this._renderLoopCallback); } catch (_) { }
			}
			this._renderingSuspended = false;
			this.CancelActiveLoad && this.CancelActiveLoad("unload-scene");
			if (this.carousel && typeof this.carousel.Dispose === "function") this.carousel.Dispose();
			this.carousel = null;
			if (this._revokeOnUnload && this._revokeOnUnload.length) {
				for (var i = 0; i < this._revokeOnUnload.length; i++) {
					try {
						URL.revokeObjectURL(this._revokeOnUnload[i]);
					} catch (revokeError) {
						// ignore individual revoke failures
					}
				}
			}

			this._revokeOnUnload = [];
			if (this._primaryCardPreviewObjectUrl) URL.revokeObjectURL(this._primaryCardPreviewObjectUrl);
			this._primaryCardPreviewObjectUrl = null;
			this._primaryCardPreviewRequestToken = (this._primaryCardPreviewRequestToken || 0) + 1;
			if (this.camera) this.camera.detachControl();

			if (this.scene) {
				this.scene.dispose();
				this.scene = null;
			}

			if (this.engine) {
				this.engine.dispose();
				this.engine = null;
			}
			this._renderLoopCallback = null;
		} catch (e) {
			console.warn("UnloadScene cleanup error:", e);
		}
	},

	/*
	Suspend this viewer's Babylon render loop without destroying its scene.
	Used when another full-surface renderer (such as embedded IFPlayer) owns the
	application surface.  ResumeRendering() can restart the exact same loop.
	*/
	SuspendRendering: function (reason) {
		if (!this.engine || !this._renderLoopCallback || this._renderingSuspended) return false;
		try {
			this.engine.stopRenderLoop(this._renderLoopCallback);
			this._renderingSuspended = true;
			return true;
		} catch (e) {
			console.warn("Cinter3D SuspendRendering failed", reason || "", e);
			return false;
		}
	},

	ResumeRendering: function (reason) {
		if (!this.engine || !this._renderLoopCallback || !this._renderingSuspended) return false;
		try {
			this.engine.runRenderLoop(this._renderLoopCallback);
			this._renderingSuspended = false;
			this.engine.resize();
			return true;
		} catch (e) {
			console.warn("Cinter3D ResumeRendering failed", reason || "", e);
			return false;
		}
	},

	destroy: function () {
		this.UnloadScene();
		var instances = Cinter3D._instances || [];
		var index = instances.indexOf(this);
		if (index >= 0) instances.splice(index, 1);
	},

	BindInputEvents: function () {
		if (this._inputEventsBound) {
			return;
		}
		this._inputEventsBound = true;

		var self = this;

		document.addEventListener("touchmove", function (e) { self.onDocumentTouchMove(e); }, false);
		document.addEventListener("touchstart", function (e) { self.onDocumentTouchDown(e); }, false);
		document.addEventListener("touchend", function (e) { self.onDocumentTouchUp(e); }, false);

		document.addEventListener("mousemove", function (e) { self.onDocumentMouseMove(e); }, false);
		document.addEventListener("mousedown", function (e) { self.onDocumentMouseDown(e); }, false);
		document.addEventListener("mouseup", function (e) { self.onDocumentMouseUp(e); }, false);

		document.addEventListener("keydown", function (e) { self.onDocumentKeyDown(e); }, false);
		document.addEventListener("keypress", function (e) { self.onDocumentKeyPress(e); }, false);
		document.addEventListener("keyup", function (e) { self.onDocumentKeyUp(e); }, false);

		document.addEventListener("DOMMouseScroll", function (e) { self.onDocumentMouseWheel(e); }, false);
		document.addEventListener("mousewheel", function (e) { self.onDocumentMouseWheel(e); }, false);

		window.addEventListener("resize", function (e) { self.onWindowResize(e); }, false);
	},

	LoadScriptElement: function (url, callback) {
		var script = document.createElement("script");
		script.src = url;
		script.onload = callback;
		document.head.appendChild(script);
	},

	LoadImageElement: function (url, done) {
		if (!url) {
			done(null);
			return;
		}

		var img = new Image();
		img.crossOrigin = "anonymous";
		img.onload = function () { done(img); };
		img.onerror = function () { done(null); };
		img.src = url;
	},

	Load3DFile: function (viewerContainer, callback) {
		try {
			if (this.container == null) {
				this.SetContainer(viewerContainer);
			}

			this.engine = new BABYLON.Engine(this.canvas, true);
			this.engine.disableUniformBuffers = true;

			var self = this;
			this.scene = this.createScene(function (scene) {
				self.StoreDefaultCameraState && self.StoreDefaultCameraState("scene-loaded");
				if (callback) {
					callback(scene);
				}
				scene.getEngine().disableUniformBuffers = true;
				scene.onPointerObservable.add(function (pointerInfo) {
					if (!self.currentPlugin || !self.currentPlugin.HandlePointerEvent) {
						return;
					}

					switch (pointerInfo.type) {
						case BABYLON.PointerEventTypes.POINTERMOVE:
							if (self.currentPlugin.HandleHover) {
								var hoverPick = scene.pick(scene.pointerX, scene.pointerY);
								if (hoverPick.hit) {
									self.currentPlugin.HandleHover(hoverPick);
								}
							}
							break;

						case BABYLON.PointerEventTypes.POINTERPICK:
							if (self.currentPlugin.HandleClick) {
								var clickPick = scene.pick(scene.pointerX, scene.pointerY);
								if (clickPick.hit) {
									self.currentPlugin.HandleClick(clickPick);
								}
							}
							break;
					}
				});
			});

			this._renderLoopCallback = function () {
				if (self.scene) {
					self.scene.render();
				}
			};
			this._renderingSuspended = false;
			this.engine.runRenderLoop(this._renderLoopCallback);

			window.addEventListener("resize", function () {
				if (self.engine) {
					self.engine.resize();
				}
			});
		} catch (e) {
			console.error("Load3DFile failed:", e);
		}
	},

	GetTemplateSourceBundle: function (templateNameOrSource) {
		var name = String(templateNameOrSource || "").trim();
		if (!name) return null;

		var templateCardKey = name.indexOf("template-card://") === 0 ? name : ("template-card://" + name);
		var bareName = name.indexOf("template-card://") === 0 ? name.substring("template-card://".length) : name;

		var bundle = null;

		if (this.gCinter && typeof this.gCinter.GetRegisteredTemplateSourceBundle === "function") {
			bundle =
				this.gCinter.GetRegisteredTemplateSourceBundle(templateCardKey) ||
				this.gCinter.GetRegisteredTemplateSourceBundle(bareName) ||
				null;

			if (bundle) return bundle;
		}

		var bundles = this.gCinter && this.gCinter.templateSourceBundles ? this.gCinter.templateSourceBundles : null;
		if (!bundles) return null;

		return bundles[templateCardKey] || bundles[bareName] || null;
	},

	BuildTemplateCardUrl: function (templateNameOrSource) { var name = String(templateNameOrSource || "").trim(); if (name.indexOf("template-card://") === 0) name = name.substring("template-card://".length); return name ? (this.viewerServiceBase + "/user?/Templates/" + encodeURIComponent(name) + ".jpg") : ""; },
	RegisterTemplateSourceBundle: function (templateName, bundle) { if (!bundle) return bundle; var name = String(templateName || bundle.templateName || "").trim(); if (name.indexOf("template-card://") === 0) name = name.substring("template-card://".length); var key = "template-card://" + name; bundle.cacheKey = key; bundle.templateName = name; bundle.remoteUrl = null; this.gCinter.templateSourceBundles = this.gCinter.templateSourceBundles || {}; this.gCinter.templateSourceBundles[key] = bundle; this.gCinter.templateSourceBundles[name] = bundle; if (typeof this.gCinter.RegisterTemplateSourceBundle === "function") { this.gCinter.RegisterTemplateSourceBundle(key, bundle); this.gCinter.RegisterTemplateSourceBundle(name, bundle); } return bundle; },
	LoadTemplateCardBundle: function (templateName, callback) {
		var name = String(templateName || "").replace(/^template-card:\/\//, "").trim();
		if (!name || !this.gCinter || typeof this.gCinter.LoadTemplateCardBundle !== "function") {
			console.error("Cinter3D canonical template reader unavailable", name);
			if (callback) callback(null);
			return;
		}
		this.gCinter.LoadTemplateCardBundle(name).then(function (bundle) {
			if (callback) callback(bundle);
		}, function (error) {
			console.error("Cinter3D canonical template load failed", name, error);
			if (callback) callback(null);
		});
	},


	DecodeDataUrlText: function (dataUrl) {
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
			console.warn("Cinter3D DecodeDataUrlText failed", error);
			return "";
		}
	},

	FindTemplateBundleAsset: function (bundle, assetName) {
		if (!bundle || !assetName) return null;
		var name = String(assetName || "").trim();
		var normalized = name.replace(/^\.\//, "");
		var baseName = normalized.split("/").pop();
		var candidates = [name, normalized, baseName];

		var assetEntries = bundle.assetEntries || bundle.asset_entries || (bundle.package && (bundle.package.assetEntries || bundle.package.asset_entries)) || {};
		for (var i = 0; i < candidates.length; i++) {
			if (candidates[i] && assetEntries[candidates[i]]) return assetEntries[candidates[i]];
		}

		var assets = bundle.assets || bundle.assetMap || bundle.asset_map || (bundle.package && (bundle.package.assetMap || bundle.package.asset_map)) || {};
		for (var j = 0; j < candidates.length; j++) {
			if (candidates[j] && assets[candidates[j]]) return { dataUrl: assets[candidates[j]] };
		}

		return null;
	},

	GetTemplateBundleAssetText: function (bundle, assetName) {
		var asset = this.FindTemplateBundleAsset(bundle, assetName);
		if (!asset) return "";
		if (typeof asset === "string") {
			return asset.indexOf("data:") === 0 ? this.DecodeDataUrlText(asset) : asset;
		}
		if (typeof asset.text === "string") return asset.text;
		if (typeof asset.data === "string") return asset.data;
		if (typeof asset.dataUrl === "string") return this.DecodeDataUrlText(asset.dataUrl);
		if (typeof asset.dataURL === "string") return this.DecodeDataUrlText(asset.dataURL);
		return "";
	},

	GetTemplatePluginScriptText: function (templateName, bundle) {
		var name = String(templateName || "").trim();
		if (!name || !bundle) return "";

		var candidates = [];
		var seen = {};
		function addCandidate(candidate) {
			candidate = String(candidate || "").trim();
			if (!candidate || seen[candidate]) return;
			seen[candidate] = true;
			candidates.push(candidate);
		}
		function addScriptStem(stem) {
			stem = String(stem || "").trim();
			if (!stem) return;
			addCandidate(stem + ".js");
			addCandidate("./" + stem + ".js");
		}

		addScriptStem(name);
		var stem = name;
		while (stem.indexOf("-") > 0) {
			stem = stem.substring(0, stem.lastIndexOf("-"));
			addScriptStem(stem);
		}

		for (var i = 0; i < candidates.length; i++) {
			var text = this.GetTemplateBundleAssetText(bundle, candidates[i]);
			if (text) return text;
		}

		return "";
	},

	ResolvePluginNameForTemplateSource: function (templateSource) {
		if (templateSource && typeof templateSource === "object") {
			var bundleName = String(templateSource.templateName || templateSource.pluginName || templateSource.name || "").trim();
			if (bundleName) return bundleName;
		}

		if (typeof templateSource === "string") {
			var source = String(templateSource || "").trim();
			if (source.indexOf("template-card://") === 0) {
				return source.substring("template-card://".length).trim();
			}
		}

		return String(this.currentPluginName || "").trim();
	},

	GetPluginInstanceCompositorId: function (pluginName) {
		var containerId = "";
		try {
			containerId = this.container && this.container.id ? String(this.container.id) : "";
			if (!containerId && this.canvas && this.canvas.id) containerId = String(this.canvas.id);
		} catch (_) { }

		var safePluginName = String(pluginName || "Plugin").replace(/[^A-Za-z0-9_-]+/g, "_");
		return "Cinter3D_" + String(this._viewerInstanceId || 0) + "_" + (containerId || "Viewer") + "_" + safePluginName;
	},

	CreatePluginInstanceForViewer: function (pluginName, registeredPlugin) {
		if (!registeredPlugin) return null;

		var plugin = null;

		/*
		PLUGIN INSTANCE ISOLATION:
		Cinter keeps registered plugin prototypes/singletons so scripts can announce
		themselves once. Cinter3D must not render through those global singleton
		objects because each plugin stores scene/template/compositor state.

		Every Cinter3D viewer therefore creates and caches its own plugin instance.
		That gives panel viewer, canvas viewer, Collection, AR/viewer, etc. separate:
		- scene pointer
		- template URL
		- artwork URL
		- compositor canvas
		- Babylon DynamicTexture backing buffer
		*/
		try {
			if (registeredPlugin.constructor && registeredPlugin.constructor !== Object) {
				plugin = new registeredPlugin.constructor(this.gCinter);
			}
		} catch (e) {
			console.warn("Cinter3D could not construct isolated plugin instance", pluginName, e);
		}

		if (!plugin) {
			plugin = registeredPlugin;
			console.warn("Cinter3D is falling back to a registered plugin singleton", pluginName);
		}

		plugin.__cinter3DViewer = this;
		plugin.__cinter3DViewerId = this._viewerInstanceId;
		plugin.__cinter3DPluginName = pluginName;

		/*
		Always give the plugin instance a compositor owned by this viewer instance.
		Plugins are allowed to create a default compositor in their constructor, but
		that default is not enough when the same plugin template is used by multiple
		viewer instances at the same time.
		*/
		try {
			plugin.compositor = new CinterCompositor(this.gCinter);
			plugin.compositor.initialize(this.GetPluginInstanceCompositorId(pluginName));
		} catch (e) {
			console.warn("Cinter3D failed to create isolated compositor for plugin", pluginName, e);
		}

		if (this.clickCallback && plugin.SetClickCallback) {
			try { plugin.SetClickCallback(this.clickCallback); } catch (_) { }
		}
		if (this.hoverCallback && plugin.SetHoverCallback) {
			try { plugin.SetHoverCallback(this.hoverCallback); } catch (_) { }
		}

		return plugin;
	},

	MarkPluginInitialized: function (pluginName, plugin) {
		var name = String(pluginName || "").trim();
		if (!name) return plugin || null;

		this.loadedPlugins[name] = plugin || null;
		this.pluginInitState[name] = plugin ? "ready" : "failed";

		var callbacks = this.pluginInitCallbacks[name] || [];
		this.pluginInitCallbacks[name] = [];

		for (var i = 0; i < callbacks.length; i++) {
			try { callbacks[i](plugin || null); } catch (e) { console.warn("Cinter3D plugin callback failed", name, e); }
		}

		return plugin || null;
	},

	RunPluginInitializeOnce: function (pluginName, plugin, callback) {
		var name = String(pluginName || "").trim();
		if (!name || !plugin) {
			if (callback) callback(null);
			return;
		}

		if (this.pluginInitState[name] === "ready") {
			if (callback) callback(plugin);
			return;
		}

		if (this.pluginInitState[name] === "initializing") {
			this.pluginInitCallbacks[name] = this.pluginInitCallbacks[name] || [];
			if (callback) this.pluginInitCallbacks[name].push(callback);
			return;
		}

		this.pluginInitState[name] = "initializing";
		this.pluginInitCallbacks[name] = this.pluginInitCallbacks[name] || [];
		if (callback) this.pluginInitCallbacks[name].push(callback);

		var self = this;

		try {
			if (typeof plugin.Initialize === "function") {
				plugin.Initialize(function () {
					self.MarkPluginInitialized(name, plugin);
				});
			} else {
				self.MarkPluginInitialized(name, plugin);
			}
		} catch (err) {
			console.error("Failed to initialize plugin:", name, err);
			self.MarkPluginInitialized(name, plugin);
		}
	},

	EnsurePlugin: function (name, callback) {
		var pluginName = String(name || "").trim();
		if (!pluginName) {
			if (callback) callback(null);
			return;
		}

		if (this.pluginInitState[pluginName] === "ready" && this.loadedPlugins[pluginName]) {
			if (callback) callback(this.loadedPlugins[pluginName]);
			return;
		}

		if (this.pluginInitState[pluginName] === "initializing") {
			this.pluginInitCallbacks[pluginName] = this.pluginInitCallbacks[pluginName] || [];
			if (callback) this.pluginInitCallbacks[pluginName].push(callback);
			return;
		}

		var self = this;

		function finishWithRegisteredPlugin() {
			var registeredPlugin = self.gCinter && typeof self.gCinter.GetCinterForgePlugin === "function"
				? self.gCinter.GetCinterForgePlugin(pluginName)
				: null;

			if (!registeredPlugin) {
				console.error("CRITICAL: plugin not registered", pluginName);
				self.pluginInitState[pluginName] = "failed";
				if (callback) callback(null);
				return;
			}

			var plugin = self.CreatePluginInstanceForViewer(pluginName, registeredPlugin);
			if (!plugin) {
				console.error("CRITICAL: plugin instance could not be created", pluginName);
				self.pluginInitState[pluginName] = "failed";
				if (callback) callback(null);
				return;
			}

			self.loadedPlugins[pluginName] = plugin;
			self.RunPluginInitializeOnce(pluginName, plugin, callback);
		}

		var existing = this.gCinter && typeof this.gCinter.GetCinterForgePlugin === "function"
			? this.gCinter.GetCinterForgePlugin(pluginName)
			: null;

		if (existing) {
			var localPlugin = this.CreatePluginInstanceForViewer(pluginName, existing);
			if (!localPlugin) {
				this.pluginInitState[pluginName] = "failed";
				if (callback) callback(null);
				return;
			}
			this.loadedPlugins[pluginName] = localPlugin;
			this.RunPluginInitializeOnce(pluginName, localPlugin, callback);
			return;
		}

		// Executable plugin code is owned by the installed runtime, not by Card data.
		if (!this.gCinter || typeof this.gCinter.EnsureTemplateHostPluginLoaded !== "function") {
			console.error("Cinter3D installed plugin loader unavailable", pluginName);
			if (callback) callback(null);
			return;
		}
		this.gCinter.EnsureTemplateHostPluginLoaded(pluginName).then(finishWithRegisteredPlugin, function (error) {
			console.error("Cinter3D staged plugin load failed", pluginName, error);
			self.pluginInitState[pluginName] = "failed";
			if (callback) callback(null);
		});
	},

	LoadPlugin: function (name, callback) {
		var pluginName = String(name || "").trim();
		var self = this;

		this.EnsurePlugin(pluginName, function (plugin) {
			if (plugin) {
				self.currentPluginName = pluginName;
				self.currentPlugin = plugin;
			}

			if (callback) callback(plugin || null);
		});
	},

	SetClickCallback: function (callback) {
		this.clickCallback = callback;
		if (this.currentPlugin && this.currentPlugin.SetClickCallback) {
			this.currentPlugin.SetClickCallback(callback);
		}
	},

	SetHoverCallback: function (callback) {
		this.hoverCallback = callback;
		if (this.currentPlugin && this.currentPlugin.SetHoverCallback) {
			this.currentPlugin.SetHoverCallback(callback);
		}
	},

	DownloadGLTF: function (url, callback) {
		var xhr = new XMLHttpRequest();
		xhr.open("GET", url, true);
		xhr.responseType = "json";
		xhr.onload = function () {
			var status = xhr.status;
			if (status === 200) {
				callback(null, xhr.response);
			} else {
				callback(status, xhr.response);
			}
		};
		xhr.send();
	},

	SetContainer: function (viewerContainer) {
		this.container = viewerContainer;
		this.canvas = this.findCanvasFromViewer(viewerContainer);

		if (this.canvas) {
			this.canvas.style.display = "initial";
			this.canvas.setAttribute("touch-action", "none");

			if (!this.canvas.hasAttribute("tabindex")) {
				this.canvas.setAttribute("tabindex", "1");
			}
		}

		this.compositor.initialize(viewerContainer.id);
	},

	findCanvasFromViewer: function (viewer) {
		if (!viewer) {
			return null;
		}

		if (viewer.tagName && viewer.tagName.toLowerCase() === "canvas") {
			return viewer;
		}

		if (
			viewer.firstElementChild &&
			viewer.firstElementChild.tagName &&
			viewer.firstElementChild.tagName.toLowerCase() === "canvas"
		) {
			return viewer.firstElementChild;
		}

		if (viewer.querySelector) {
			return viewer.querySelector("canvas");
		}

		return null;
	},

	installGltfUriResolver: function (gltfURL) {
		var self = this;
		var cinter = this.gCinter;
		var gltfAbs = new URL(gltfURL, window.location.href).toString();
		var assetsBase = gltfAbs.replace(/[^\/]*$/, "");

		if (this._gltfResolverInstalled) {
			return;
		}
		this._gltfResolverInstalled = true;

		BABYLON.SceneLoader.OnPluginActivatedObservable.add(function (plugin) {
			if (plugin.name !== "gltf") {
				return;
			}

			plugin.preprocessUrlAsync = async function (url) {
				var key = String(url).split("/").pop().split("?")[0];
				var assetUrl = new URL(key, assetsBase).toString();

				try {
					var bytes = await self.DownloadArrayBufferP(cinter, assetUrl);
					var u8;

					if (bytes instanceof Uint8Array) {
						u8 = bytes;
					} else if (bytes instanceof Blob) {
						u8 = new Uint8Array(await bytes.arrayBuffer());
					} else {
						u8 = new Uint8Array(bytes);
					}

					return self.BytesToDataUrl(u8, self.GuessMime(key));
				} catch (e) {
					return assetUrl;
				}
			};
		});
	},

	// Public finished-card preview: same Cinter3D renderer, Card.gltf and
	// texture upload path as Collection/Forge, without loading template plugins.
	InitializePublicCardPreview: async function (canvas) {
		this.container = this.canvas = canvas;
		this.engine = new BABYLON.Engine(canvas, true);
		this.engine.disableUniformBuffers = true;
		const self = this;
		const scene = await new Promise((resolve, reject) => {
			self.scene = self.createScene(resolve, {publicCard:true, onError:reject});
		});
		if (this.scene !== scene || !this.engine) throw new Error('Card viewer closed');
		this.camera.lowerRadiusLimit = .15;
		this.camera.panningSensibility = 0;
		this.camera.minZ = .01;
		// Do not display placeholder artwork as the selected public Card.
		for (const mesh of this.GetPrimaryCardPreviewMeshes()) {
			if (/card[._ -]back/i.test(mesh.name)) {
				const back = new BABYLON.StandardMaterial('public-card-back', scene);
				back.diffuseColor = new BABYLON.Color3(.16,.16,.18);
				back.backFaceCulling = true;
				mesh.material = back;
			} else mesh.isVisible = false;
		}
		this._renderLoopCallback = () => { if (this.scene) this.scene.render(); };
		this.engine.runRenderLoop(this._renderLoopCallback);
		this.FitPublicCardPreview();
	},

	FitPublicCardPreview: function () {
		if (!this.scene || !this.camera || !this.engine) return;
		const front = this.GetPrimaryCardPreviewMeshes().find(mesh => /card[._ -]front/i.test(mesh.name));
		if (!front) throw new Error('Card.gltf front mesh missing');
		front.computeWorldMatrix(true);
		const bounds = front.getBoundingInfo().boundingBox;
		const half = bounds.maximumWorld.subtract(bounds.minimumWorld).scale(.5);
		const center = bounds.centerWorld;
		const aspect = Math.max(.05, this.engine.getRenderWidth()/Math.max(1,this.engine.getRenderHeight()));
		const radius = 1.15 * Math.max(half.y,half.x/aspect) / Math.tan(this.camera.fov/2);
		this.camera.setTarget(center);
		// The imported Card.Front world normal faces +Z (verified from Card.gltf).
		this.camera.alpha = Math.PI/2; this.camera.beta = Math.PI/2;
		this.camera.upperRadiusLimit = Math.max(30,radius*3); this.camera.radius = radius;
	},

	createScene: function (callback, options) {
		var options = options || {};
		var self = this;
		var scene = new BABYLON.Scene(this.engine);
		scene.clearColor = new BABYLON.Color4(0, 0, 0, 0);

		var camera = new BABYLON.ArcRotateCamera(
			"camera1",
			0,
			0,
			3.14,
			new BABYLON.Vector3(0, -1, 4.8),
			scene
		);

		camera.setTarget(BABYLON.Vector3.Zero());
		camera.attachControl(this.canvas, true);

		this.camera = camera;
		scene.activeCamera = camera;

		if (typeof this.autoCenterCamera === "undefined") {
			this.autoCenterCamera = true;
		}

		var light = new BABYLON.HemisphericLight(
			"light",
			new BABYLON.Vector3(0, 1, 0),
			scene
		);
		light.intensity = 2.0;

		BABYLON.SceneLoader.ShowLoadingScreen = false;
		if (!options.publicCard) this.installGltfUriResolver(this._sourceGltfUrl || "");

		this.SetOrbitTargetWorld = function (v3) {
			try {
				if (!self.camera || !v3) {
					return false;
				}

				self._cameraExternallyConfigured = true;
				self.camera.target = v3.clone
					? v3.clone()
					: new BABYLON.Vector3(v3.x, v3.y, v3.z);
				return true;
			} catch (e) {
				return false;
			}
		};

		this.SetOrbitTargetToMeshBounds = function (nameRegex, yOffset) {
			try {
				if (!self.camera || !scene.meshes) {
					return false;
				}

				var re = nameRegex instanceof RegExp
					? nameRegex
					: new RegExp(String(nameRegex || ""), "i");

				var min = null;
				var max = null;

				for (var i = 0; i < scene.meshes.length; i++) {
					var mesh = scene.meshes[i];
					if (!mesh) {
						continue;
					}
					if (mesh.isDisposed && mesh.isDisposed()) {
						continue;
					}
					if (!re.test(mesh.name || "")) {
						continue;
					}

					var boundingInfo = mesh.getBoundingInfo && mesh.getBoundingInfo();
					if (!boundingInfo) {
						continue;
					}

					var bb = boundingInfo.boundingBox;
					var worldMin = bb.minimumWorld;
					var worldMax = bb.maximumWorld;

					if (!min) {
						min = worldMin.clone();
						max = worldMax.clone();
					} else {
						min = BABYLON.Vector3.Minimize(min, worldMin);
						max = BABYLON.Vector3.Maximize(max, worldMax);
					}
				}

				if (!min || !max) {
					return false;
				}

				var center = min.add(max).scale(0.5);
				center.y += yOffset || 0;

				self._cameraExternallyConfigured = true;
				self.camera.target = center;
				return true;
			} catch (e) {
				return false;
			}
		};

		this.PlayAllAnimations = function (loop) {
			try {
				var shouldLoop = typeof loop === "undefined" ? true : loop;
				var groups = scene.animationGroups || [];

				for (var i = 0; i < groups.length; i++) {
					groups[i].start(shouldLoop, 1.0, groups[i].from, groups[i].to, false);
				}

				return groups.length;
			} catch (e) {
				return 0;
			}
		};

		BABYLON.SceneLoader.AppendAsync(
			options.publicCard ? new URL("./Assets/3D/Card/", document.baseURI).href : "",
			options.publicCard ? "Card.gltf" : this.gltfDataURL,
			scene,
			function (evt) {
				if (evt && evt.lengthComputable) {
					console.log("GLTF progress:", evt.loaded, "/", evt.total);
				} else if (evt) {
					console.log("GLTF progress:", evt.loaded);
				}
			},
			".gltf"
		).then(function () {
			if (options.publicCard && self.scene !== scene) throw new Error("Card viewer closed");
			self.CaptureBaseCardSceneMeshes && self.CaptureBaseCardSceneMeshes("gltf-loaded");

			if (self.autoCenterCamera !== false && !self._cameraExternallyConfigured && self.camera) {
				try {
					var ext = scene.getWorldExtends();
					var center = ext.min.add(ext.max).scale(0.5);
					self.camera.target = center;
				} catch (e) {
					console.warn("autoCenterCamera failed:", e);
				}
			}

			if (callback) {
				callback(scene);
			}
		}).catch(function (err) {
			console.error("AppendAsync rejected:", err);
			if (options.onError) options.onError(err);
		});

		return scene;
	},


	StoreDefaultCameraState: function (reason) {
		try {
			if (!this.camera) return false;
			this._defaultCameraState = {
				alpha: this.camera.alpha,
				beta: this.camera.beta,
				radius: this.camera.radius,
				target: this.camera.target && this.camera.target.clone ? this.camera.target.clone() : this.camera.target
			};
			return true;
		} catch (e) {
			return false;
		}
	},

	ResetCameraToDefault: function (reason) {
		try {
			if (!this.camera || !this._defaultCameraState) return false;
			var state = this._defaultCameraState;
			this.camera.alpha = state.alpha;
			this.camera.beta = state.beta;
			this.camera.radius = state.radius;
			if (state.target) this.camera.target = state.target.clone ? state.target.clone() : new BABYLON.Vector3(state.target.x, state.target.y, state.target.z);
			this._cameraExternallyConfigured = false;
			return true;
		} catch (e) {
			console.warn("[Cinter3D] ResetCameraToDefault failed", reason || "", e);
			return false;
		}
	},

	EnableCarouselMode: function (opts) {
		if (!this.carousel) {
			this.carousel = new Cinter3DCarousel(this.gCinter);
		}

		opts = opts || {};
		opts.scene = this.scene;
		opts.camera = this.camera;
		this.carousel.EnableCarouselMode(opts);
		return this.carousel;
	},

	onDocumentKeyUp: function (e) {
		if (e == null) {
			return;
		}

		e = e || window.event;
		this.spaceIsUp = true;
		this.keyEvent = null;
		this.keyState[e.keyCode] = 0;
		this.fUpdateInterval = 100;
	},

	onDocumentKeyDown: function (e) {
		if (this.controls !== undefined) {
			this.controls.enabled = false;
		}

		if (e == null) {
			return;
		}

		e = e || window.event;
		this.keyState[e.keyCode] = 1;

		if (this.keyEvent != null) {
			return;
		}

		this.keyEvent = e;
		var d = new Date();
		this.lastKey = d.getTime();
		this.fUpdateInterval = 10;
	},

	adjustCamera: function (e) {
	},

	onWindowResize: function (e) {
	},

	onDocumentKeyPress: function (e) {
	},

	onDocumentTouchDown: function (event) {
		// Document-level listeners are shared; ignore events outside this viewer.
		if (!this.isEventInViewer(event)) {
			return;
		}
		if (this.controls !== undefined) {
			this.controls.enabled = true;
			this.controls.touchstart(event);
		}
		this.fUpdateInterval = 10;
	},

	onDocumentTouchMove: function (event) {
		if (!this.shouldHandleViewerPointerEvent(event)) {
			return;
		}
		// Only suppress native page scrolling while the gesture is over the 3D viewer.
		event.preventDefault();

		if (this.controls !== undefined) {
			if (this.controls.enabled) {
				this.controls.touchmove(event);
			}
		}
	},

	onDocumentTouchUp: function (event) {
		if (!this.shouldHandleViewerPointerEvent(event)) {
			return;
		}
		if (this.controls !== undefined) {
			this.controls.touchend(event);
			this.controls.enabled = false;
		}
	},

	onDocumentMouseWheel: function (event) {
		if (!this.isEventInViewer(event)) {
			return;
		}
		if (this.controls !== undefined) {
			this.controls.enabled = true;
			this.controls.onMouseWheel(event);
			this.controls.enabled = false;
		}
	},

	onDocumentMouseMove: function (event) {
		if (!this.shouldHandleViewerPointerEvent(event)) {
			return;
		}
		if (this.controls !== undefined) {
			if (this.controls.enabled) {
				this.controls.onMouseMove(event);
			}
		}
	},

	onDocumentMouseDown: function (event) {
		if (!this.isEventInViewer(event)) {
			return;
		}
		if (this.controls !== undefined) {
			this.controls.enabled = true;
			this.controls.onMouseDown(event);
		}
	},

	onDocumentMouseUp: function (event) {
		if (!this.shouldHandleViewerPointerEvent(event)) {
			return;
		}
		if (this.controls !== undefined) {
			this.controls.onMouseUp(event);
			this.controls.enabled = false;
		}
	},

	shouldHandleViewerPointerEvent: function (event) {
		// Keep drag gestures stable even when pointer-up/move occurs outside the canvas.
		if (this.controls !== undefined && this.controls.enabled) {
			return true;
		}
		return this.isEventInViewer(event);
	},

	isEventInViewer: function (event) {
		// Scopes global document input listeners to this viewer instance.
		// This prevents one active 3D view from swallowing wheel/touch input
		// in unrelated UI regions (for example workspace drawers and lists).
		if (!event) return false;
		var container = this.container || this.canvas;
		if (!container) return false;
		var target = event.target || null;
		if (target && container.contains && container.contains(target)) {
			return true;
		}
		if (typeof event.composedPath === "function") {
			var path = event.composedPath();
			if (Array.isArray(path) && path.indexOf(container) >= 0) {
				return true;
			}
		}
		return false;
	},


	DisposeCollectionPreviewArtifacts: function () {
		if (!this.scene) return;
		var names = ["carouselCenterCard", "carouselCenterCardRoot"];
		for (var i = 0; i < names.length; i++) {
			var name = names[i];
			try {
				var mesh = this.scene.getMeshByName ? this.scene.getMeshByName(name) : null;
				if (mesh && mesh.dispose) mesh.dispose();
			} catch (_) { }
			try {
				var transform = this.scene.getTransformNodeByName ? this.scene.getTransformNodeByName(name) : null;
				if (transform && transform.dispose) transform.dispose();
			} catch (_) { }
		}
	},

	IsPreviewCandidateMesh: function (mesh) {
		if (!mesh) return false;
		if (mesh.isDisposed && mesh.isDisposed()) return false;
		if (mesh.metadata && mesh.metadata.__cinterCarousel === true) return false;
		var name = String(mesh.name || "");
		if (/^carousel/i.test(name)) return false;
		if (/craftmaster|character|map|player|skin|ground|minecraft/i.test(name)) return false;
		try {
			if (typeof mesh.getTotalVertices === "function" && mesh.getTotalVertices() > 0) return true;
		} catch (_) { }
		try {
			if (typeof mesh.getVerticesData === "function" && mesh.getVerticesData(BABYLON.VertexBuffer.PositionKind)) return true;
		} catch (_) { }
		return false;
	},

	CaptureBaseCardSceneMeshes: function (reason) {
		this._baseCardPreviewMeshes = [];
		if (!this.scene || !this.scene.meshes) return [];
		for (var i = 0; i < this.scene.meshes.length; i++) {
			var mesh = this.scene.meshes[i];
			if (!this.IsPreviewCandidateMesh(mesh)) continue;
			this._baseCardPreviewMeshes.push(mesh);
		}
		return this._baseCardPreviewMeshes;
	},

	GetPrimaryCardPreviewMeshes: function () {
		if (!this.scene || !this.scene.meshes || !this.scene.meshes.length) return [];

		var result = [];
		var stored = Array.isArray(this._baseCardPreviewMeshes) ? this._baseCardPreviewMeshes : [];
		for (var i = 0; i < stored.length; i++) {
			if (stored[i].getScene() === this.scene && this.IsPreviewCandidateMesh(stored[i])) result.push(stored[i]);
		}
		if (result.length) return result;

		return this.CaptureBaseCardSceneMeshes("fallback");
	},

	DeactivateActivePluginForDirectPreview: function (reason) {
		try {
			var plugin = this._activeRenderPlugin || this.currentPlugin || null;
			var pluginName = String(this._activeRenderPluginName || this.currentPluginName || "").trim();
			if (plugin && typeof plugin.OnDeactivate === "function") {
				plugin.OnDeactivate({ reason: reason || "direct-card-preview", previousPluginName: pluginName });
			}
		} catch (e) {
			console.warn("[Cinter3D] direct preview plugin deactivate failed", e);
		}

		this._activeRenderPlugin = null;
		this._activeRenderPluginName = "";
		this._activeTemplateSource = null;
		this.currentPlugin = null;
		this.currentPluginName = "";
	},

	GetPrimaryCardPreviewMesh: function () {
		var meshes = this.GetPrimaryCardPreviewMeshes ? this.GetPrimaryCardPreviewMeshes() : [];
		return meshes.length ? meshes[0] : null;
	},

	ApplyPrimaryCardTextureToMesh: function (mesh, tex, options) {
		if (!mesh || !tex || !this.scene || mesh.getScene() !== this.scene || tex.getScene() !== this.scene) return false;

		try {
			if (mesh.setEnabled) mesh.setEnabled(true);
			else mesh.isVisible = true;
		} catch (_) { }

		var material = mesh.material || null;
		if (options && options.publicCard) {
			// Use an unlit emissive *texture*, not a white lit plane. The original
			// Card.gltf front UVs and transforms are preserved.
			if (!material || material.name !== 'public-card-front') {
				material = new BABYLON.StandardMaterial('public-card-front', this.scene);
				mesh.material = material;
			}
			material.disableLighting = true;
			material.diffuseColor = BABYLON.Color3.Black();
			material.ambientColor = BABYLON.Color3.Black();
			material.specularColor = BABYLON.Color3.Black();
			// Babylon StandardMaterial ADDS emissiveColor and texture. White
			// would saturate every pixel, exactly the reported white rectangle.
			material.emissiveColor = BABYLON.Color3.Black();
			material.emissiveTexture = tex;
			material.backFaceCulling = true;
			mesh.isVisible = true;
			return true;
		}
		if (!material || material.getScene() !== this.scene) {
			material = new BABYLON.StandardMaterial("primaryCardPreviewMaterial", this.scene);
			mesh.material = material;
		}

		try { material.albedoTexture = tex; } catch (_) { }
		try { material.diffuseTexture = tex; } catch (_) { }
		try { material.emissiveTexture = tex; } catch (_) { }
		try { material.emissiveColor = new BABYLON.Color3(1, 1, 1); } catch (_) { }
		try { material.specularColor = new BABYLON.Color3(0, 0, 0); } catch (_) { }

		/*
		Do not mutate mesh position/rotation/scale here. The real Card.gltf
		geometry already had the right interaction/orbit behavior. The previous
		direct-preview path reset transforms on whichever mesh it guessed was the
		card face, which made the center card huge/off-center and made front/back
		planes appear shifted.
		*/
		return true;
	},

	SetPrimaryCardImageURL: function (imageURL, options) {
		var opts = options || {};
		var url = String(imageURL || "").trim();
		if (!url || !this.scene) return false;

		this.DisposeCollectionPreviewArtifacts && this.DisposeCollectionPreviewArtifacts();

		// Collection direct preview must not destroy plugin ownership used for
		// properties. It only replaces texture(s) on the original Card.gltf mesh(es).
		var meshes = this.GetPrimaryCardPreviewMeshes ? this.GetPrimaryCardPreviewMeshes() : [];
		if (opts.publicCard) meshes = meshes.filter(mesh => /card[._ -]front/i.test(mesh.name));
		if (!meshes.length) {
			console.warn("[Cinter3D] no primary card mesh for direct preview");
			return false;
		}

		var isCollectionCardFace = String(opts.source || "") === "collection-selected-card-face";
		var shouldFlipU = opts.flipU === true;
		/*
		The Collection center preview uses the same Card.gltf UV layout as the
		original compositor path. Babylon must perform its normal texture-upload Y
		inversion; caller flipV remains disabled for this finished card face.
		*/
		var shouldFlipV = isCollectionCardFace ? false : (opts.flipV === true);

		function applyPrimaryCardTextureOrientation(tex) {
			if (!tex) return;
			try { tex.wrapU = BABYLON.Texture.CLAMP_ADDRESSMODE; } catch (_) { }
			try { tex.wrapV = BABYLON.Texture.CLAMP_ADDRESSMODE; } catch (_) { }
			try { tex.uScale = shouldFlipU ? -1 : 1; } catch (_) { }
			try { tex.uOffset = shouldFlipU ? 1 : 0; } catch (_) { }
			try { tex.vScale = shouldFlipV ? -1 : 1; } catch (_) { }
			try { tex.vOffset = shouldFlipV ? 1 : 0; } catch (_) { }
		}

		if (this._primaryCardPreviewScene === this.scene && this._primaryCardPreviewUrl === url && this._primaryCardPreviewTexture && (!opts.publicCard || this._primaryCardPreviewTexture.isReady())) {
			applyPrimaryCardTextureOrientation(this._primaryCardPreviewTexture);
			for (var cachedIndex = 0; cachedIndex < meshes.length; cachedIndex++) {
				this.ApplyPrimaryCardTextureToMesh(meshes[cachedIndex], this._primaryCardPreviewTexture, opts);
			}
			if (opts.publicCard && this._primaryCardPreviewTexture.isReady() && opts.onLoad) opts.onLoad(this._primaryCardPreviewTexture);
			return true;
		}

		/*
		Collection can request the same selected-card preview once immediately and
		again after its properties finish parsing. Reusing the pending request is
		important: parallel completions otherwise revoke each other's blob URLs
		while Babylon is still decoding them.
		*/
		if (this._primaryCardPreviewScene === this.scene && this._primaryCardPreviewUrl === url && this._primaryCardPreviewPending === true && !opts.publicCard) {
			this._primaryCardPreviewPendingOrientation = applyPrimaryCardTextureOrientation;
			return true;
		}

		try {
			if (this._primaryCardPreviewTexture && typeof this._primaryCardPreviewTexture.dispose === "function") {
				this._primaryCardPreviewTexture.dispose();
			}
		} catch (_) { }

		this._primaryCardPreviewTexture = null;
		this._primaryCardPreviewScene = this.scene;
		try {
			var self = this;
			var requestScene = this.scene;
			/*
			The center Card.gltf face uses the opposite upload orientation from the
			carousel's generated side planes. Keep the side planes on invertY=true
			in Cinter3DCarousel; the primary/center card must use invertY=false.
			*/
			var invertY = false;
			if (opts.publicCard) meshes.forEach(mesh => {mesh.isVisible = false;});
			var requestToken = Number(this._primaryCardPreviewRequestToken || 0) + 1;
			this._primaryCardPreviewRequestToken = requestToken;
			this._primaryCardPreviewPending = true;
			this._primaryCardPreviewPendingOrientation = applyPrimaryCardTextureOrientation;
			var isKnownCardImage = opts.isCard === true || isCollectionCardFace;
			var imageRequest;
			if (isKnownCardImage) {
				if (!(window.CardTransport && typeof window.CardTransport.readImageBlob === "function")) {
					throw new Error("CardTransport is required for primary card-image requests.");
				}
				imageRequest = window.CardTransport.readImageBlob(url, { isCard: true });
			} else {
				imageRequest = fetch(url, { cache: "no-store" }).then(function (response) {
					if (!(response.status >= 200 && response.status < 300)) {
                        if (opts.publicCard) return response.json().catch(()=>({})).then(body=>{throw new Error(body.error || 'Card image HTTP '+response.status);});
                        throw new Error("Primary image fetch failed " + response.status);
                    }
					return response.blob().then(blob => {
						if (opts.publicCard && !/^image\/(jpeg|png|webp|gif)$/i.test(blob.type)) throw new Error("Not a Card image: " + blob.type);
						return blob;
					});
				});
			}

			imageRequest.then(function (blob) {
				if (self.scene !== requestScene || self._primaryCardPreviewRequestToken !== requestToken || self._primaryCardPreviewUrl !== url) return;
				if (self._primaryCardPreviewObjectUrl) {
					try { URL.revokeObjectURL(self._primaryCardPreviewObjectUrl); } catch (_) { }
				}
				var objectUrl = URL.createObjectURL(blob);
				self._primaryCardPreviewObjectUrl = objectUrl;
				var tex = new BABYLON.Texture(objectUrl, requestScene, false, invertY, BABYLON.Texture.TRILINEAR_SAMPLINGMODE, function () {
					queueMicrotask(() => {
						if (self.scene !== requestScene || self._primaryCardPreviewRequestToken !== requestToken) return;
						if (opts.publicCard) meshes.forEach(mesh => self.ApplyPrimaryCardTextureToMesh(mesh, tex, opts));
						if (typeof opts.onLoad === 'function') { try { opts.onLoad(tex); } catch (_) { } }
					});
				}, function (message, exception) {
					console.warn("[Cinter3D] primary card image failed", url, message || exception || "");
					if (self.scene === requestScene && self._primaryCardPreviewRequestToken === requestToken) {
						self._primaryCardPreviewPending = false;
						self._primaryCardPreviewUrl = '';
						if (opts.onError) opts.onError(new Error(message || 'Card texture upload failed'));
					}
				});
				var orient = self._primaryCardPreviewPendingOrientation || applyPrimaryCardTextureOrientation;
				orient(tex);
				self._primaryCardPreviewTexture = tex;
				self._primaryCardPreviewPending = false;
				self._primaryCardPreviewPendingOrientation = null;
				if (!opts.publicCard) for (var i = 0; i < meshes.length; i++) self.ApplyPrimaryCardTextureToMesh(meshes[i], tex);
			}).catch(function (error) {
				if (self._primaryCardPreviewRequestToken === requestToken) {
					self._primaryCardPreviewPending = false;
					self._primaryCardPreviewPendingOrientation = null;
					self._primaryCardPreviewUrl = "";
					if (opts.onError) opts.onError(error);
				}
				console.warn("[Cinter3D] primary card texture setup failed", error);
			});

			this._primaryCardPreviewUrl = url;
			return true;
		} catch (e) {
			console.warn("[Cinter3D] primary card texture setup failed", e);
			return false;
		}
	},

	Load: function (templateURL, artworkURL, callback) {
		var self = this;
		var loadToken = ++this._loadRequestToken;
		var pluginName = this.ResolvePluginNameForTemplateSource(templateURL);

		// Always retire the previously active template plugin before a new template
		// starts loading.  This prevents Character roots/ground planes from leaking
		// into Collection/detail viewers if the next template load is delayed or fails.
		try {
			var retiringPlugin = this._activeRenderPlugin || this.currentPlugin || null;
			var retiringName = String(this._activeRenderPluginName || this.currentPluginName || "").trim();
			if (retiringPlugin && retiringName && retiringName !== pluginName && typeof retiringPlugin.OnDeactivate === "function") {
				retiringPlugin.OnDeactivate({ nextPluginName: pluginName, previousPluginName: retiringName, reason: "Cinter3D.Load" });
			}
		} catch (earlyDeactivateError) {
			console.warn("Cinter3D early plugin OnDeactivate failed", earlyDeactivateError);
		}

		if (!pluginName) {
			console.error("Cinter3D Load called without a plugin/template name", templateURL);
			if (callback) callback(null);
			return;
		}

		this.EnsurePlugin(pluginName, function (plugin) {
			if (!plugin) {
				if (loadToken === self._loadRequestToken) {
					self.currentPluginName = "";
					self.currentPlugin = null;
					self._activeRenderPluginName = "";
					self._activeRenderPlugin = null;
					self._activeTemplateSource = null;
				}
				if (callback) callback(null);
				return;
			}

			var templateSource = templateURL;

			function finishLoadWithTemplateSource(resolvedTemplateSource) {
				if (loadToken === self._loadRequestToken) {
					var previousPlugin = self._activeRenderPlugin || self.currentPlugin || null;
					var previousPluginName = String(self._activeRenderPluginName || self.currentPluginName || "").trim();
					if (previousPlugin && previousPlugin !== plugin && typeof previousPlugin.OnDeactivate === "function") {
						try { previousPlugin.OnDeactivate({ nextPluginName: pluginName, previousPluginName: previousPluginName }); }
						catch (deactivateError) { console.warn("Cinter3D previous plugin OnDeactivate failed", previousPluginName, deactivateError); }
					}
					self.currentPluginName = pluginName;
					self.currentPlugin = plugin;
					self._activeRenderPluginName = pluginName;
					self._activeRenderPlugin = plugin;
					self._activeTemplateSource = resolvedTemplateSource;
				}

				try {
					plugin.Load(self.scene, resolvedTemplateSource, artworkURL, function (result) {
						if (loadToken !== self._loadRequestToken) return;
						self._activeRenderPluginName = pluginName;
						self._activeRenderPlugin = plugin;
						self._activeTemplateSource = resolvedTemplateSource;
						if (callback) callback(result);
					});
				} catch (e) {
					console.error("Cinter3D plugin Load failed", pluginName, e);
					if (callback) callback(null);
				}
			}

			if (typeof templateURL === "string" && templateURL.indexOf("template-card://") === 0) {
				var bundle = self.GetTemplateSourceBundle(templateURL);

				if (bundle) {
					templateSource = bundle;
					finishLoadWithTemplateSource(templateSource);
					return;
				}

				var templateName = templateURL.substring("template-card://".length);
				if (typeof self.LoadTemplateCardBundle !== "function") {
					console.error("Cinter3D cannot load template-card bundle; LoadTemplateCardBundle is missing", templateURL);
					if (callback) callback(null);
					return;
				}

				self.LoadTemplateCardBundle(templateName, function (loadedBundle) {
					if (!loadedBundle) {
						console.error("Cinter3D failed to load template-card bundle", templateURL);
						if (callback) callback(null);
						return;
					}
					finishLoadWithTemplateSource(loadedBundle);
				});

				return;
			}

			finishLoadWithTemplateSource(templateSource);
		});
	},

	Render: function (viewerMode, artwork_image, renderBindings, callback) {
		if (typeof renderBindings === "function" && callback === undefined) {
			callback = renderBindings;
			renderBindings = null;
		}

		var pluginName = String(
			(renderBindings && (renderBindings.pluginName || renderBindings.templateName)) ||
			this._activeRenderPluginName ||
			this.currentPluginName ||
			""
		).trim();

		var plugin = this._activeRenderPlugin || this.loadedPlugins[pluginName] || this.currentPlugin;

		if (!pluginName && plugin && this.currentPluginName) {
			pluginName = this.currentPluginName;
		}

		if (!pluginName) {
			console.error("Render called with no active plugin");
			if (callback) callback(null);
			return;
		}

		var self = this;

		function runRender(lockedPlugin) {
			if (!lockedPlugin) {
				console.error("CRITICAL: plugin not loaded", pluginName);
				if (callback) callback(null);
				return;
			}

			try {
				if (lockedPlugin.Render.length >= 4) {
					lockedPlugin.Render(viewerMode, artwork_image, renderBindings, function (result) {
						if (callback) callback(result);
					});
				} else {
					lockedPlugin.Render(viewerMode, artwork_image, function (result) {
						if (callback) callback(result);
					});
				}
			} catch (e) {
				console.error("Render exception", pluginName, e);
				if (callback) callback(null);
			}
		}

		if (plugin && this.pluginInitState[pluginName] === "ready") {
			runRender(plugin);
			return;
		}

		this.EnsurePlugin(pluginName, function (loadedPlugin) {
			if (loadedPlugin) {
				self._activeRenderPluginName = pluginName;
				self._activeRenderPlugin = loadedPlugin;
			}
			runRender(loadedPlugin);
		});
	},

	GuessMime: function (name) {
		var s = (name || "").toLowerCase();

		if (s.endsWith(".png")) return "image/png";
		if (s.endsWith(".jpg") || s.endsWith(".jpeg")) return "image/jpeg";
		if (s.endsWith(".webp")) return "image/webp";
		if (s.endsWith(".gif")) return "image/gif";
		if (s.endsWith(".ktx2")) return "image/ktx2";

		return "application/octet-stream";
	},

	SanitizeJsonText: function (text) {
		if (text && text.charCodeAt(0) === 0xFEFF) {
			text = text.slice(1);
		}

		text = (text || "").replace(/\u0000+$/g, "");

		var lastBrace = text.lastIndexOf("}");
		if (lastBrace !== -1) {
			text = text.slice(0, lastBrace + 1);
		}

		return text.trim();
	},

	ArrayBufferToSanitizedJsonText: function (ab) {
		var text = new TextDecoder("utf-8").decode(new Uint8Array(ab));
		return this.SanitizeJsonText(text);
	},

	Uint8ToBase64: function (u8) {
		var binary = "";
		var chunk = 0x8000;

		for (var i = 0; i < u8.length; i += chunk) {
			binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
		}

		return btoa(binary);
	},

	ResolveGltfUri: function (gltfUrl, resourceUri) {
		var uri = String(resourceUri || "");
		if (!uri) {
			return uri;
		}

		if (uri.startsWith("data:") || uri.startsWith("blob:")) {
			return uri;
		}

		try {
			return new URL(uri).toString();
		} catch (e) {
			// continue
		}

		var base = new URL(String(gltfUrl || ""), window.location.href);
		return new URL(uri, base).toString();
	},

	MakeSelfContainedGltfUrl_NoAwait: function (cinter, gltfURL, gltfBytes, binBytes, done) {
		var gltf = JSON.parse(
			this.SanitizeJsonText(new TextDecoder("utf-8").decode(new Uint8Array(gltfBytes)))
		);

		var binU8 = new Uint8Array(binBytes);
		gltf.buffers[0].uri = "data:application/octet-stream;base64," + this.Uint8ToBase64(binU8);

		var imgs = Array.isArray(gltf.images) ? gltf.images : [];
		var jobs = [];
		var self = this;

		for (var i = 0; i < imgs.length; i++) {
			var uri = imgs[i] && imgs[i].uri;
			if (!uri) {
				continue;
			}
			if (String(uri).startsWith("data:")) {
				continue;
			}

			jobs.push({ index: i, uri: String(uri) });
		}

		if (jobs.length === 0) {
			var outNoImages = JSON.stringify(gltf);
			done(URL.createObjectURL(new Blob([outNoImages], { type: "model/gltf+json" })));
			return;
		}

		var remaining = jobs.length;
		var failed = false;

		jobs.forEach(function (job) {
			var abs = self.ResolveGltfUri(gltfURL, job.uri);

			cinter.DownloadItem(abs, abs, "arraybuffer", function (imgBytes) {
				if (failed) {
					return;
				}

				try {
					var u8 = new Uint8Array(imgBytes);
					var mime = self.GuessMime(job.uri);
					gltf.images[job.index].uri = "data:" + mime + ";base64," + self.Uint8ToBase64(u8);
				} catch (e) {
					failed = true;
					console.error("Failed to inline image:", job.uri, e);
					return;
				} finally {
					remaining--;
					if (remaining === 0 && !failed) {
						var out = JSON.stringify(gltf);
						done(URL.createObjectURL(new Blob([out], { type: "model/gltf+json" })));
					}
				}
			});
		});
	},

	MakeSingleFileGltfBlobUrl: function (gltfArrayBuffer, binArrayBuffer) {
		var gltfText = this.SanitizeJsonText(
			new TextDecoder("utf-8").decode(new Uint8Array(gltfArrayBuffer))
		);
		var gltf = JSON.parse(gltfText);

		if (!gltf.buffers || !gltf.buffers.length) {
			throw new Error("glTF has no buffers[]");
		}

		var binU8 = new Uint8Array(binArrayBuffer);
		var b64 = this.Uint8ToBase64(binU8);

		gltf.buffers[0].uri = "data:application/octet-stream;base64," + b64;

		var out = JSON.stringify(gltf);
		return URL.createObjectURL(new Blob([out], { type: "model/gltf+json" }));
	},

	DownloadArrayBufferP: function (cinter, url) {
		return new Promise(function (resolve, reject) {
			try {
				cinter.DownloadItem(url, url, "arraybuffer", function (bytes) {
					resolve(bytes);
				});
			} catch (e) {
				reject(e);
			}
		});
	},

	BytesToDataUrl: function (u8, mime) {
		return "data:" + mime + ";base64," + this.Uint8ToBase64(u8);
	}
};
