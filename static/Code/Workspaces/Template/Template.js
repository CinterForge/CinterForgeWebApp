/*
TemplateWorkspace
- Starter shell for building development workspaces.
- Includes card lifecycle testbed behavior copied/adapted from Collection:
  - CardFileBrowser mount/select
  - Card load + payload parse
  - Dynamic properties panel via PanelRenderer
  - Card asset exposure list
*/

TemplateWorkspace = function () {
};

TemplateWorkspace.prototype = {

	constructor: TemplateWorkspace,

	/*
	DRAWER LOOKUP CANONICALIZATION (Template):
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

	init: function (cinter, properties, callback) {
		this.properties = properties || {};
		this.gCinter = cinter;
		this._boundHotkeyHandler = null;

		this.serviceHost = (window.location && window.location.hostname) ? window.location.hostname : "127.0.0.1";
		this.viewerServiceBase = this.gCinter.GetViewerServiceBase();

		this.currentCard = null;
		this.instacardViewer = null;
		this.carousel = null;
		this.carouselMode = "card";
		this.templateName = "AICTRL-Full-Gold";
		this._templateCache = {};
		this._templateCardBundleCache = {};
		this._panelRenderRequestId = 0;
		this._viewerUpdateTimer = 0;
		this.cardFileBrowser = null;
		this.cardFileBrowserHost = null;
		this.folderPickerSelector = "[data-template-folder-picker]";
		this.folderCountsByName = {};
		this._boundFolderDropdownChange = null;
		this._boundFolderListUpdate = null;
		this._boundFolderSelectionUpdate = null;
		this._folderSelectionInitialized = false;
		this._assetArtworkBlobUrl = null;
		this._viewerArtworkBlobUrl = null;
		this._cardfileHooked = false;
		this._cardfileItemsHooked = false;
		this._carouselHooked = false;
		this._pickerHooked = false;
		this.collectionBrowser = null;

		this.panelRenderer = new PanelRenderer({
			workspace: "template",
			values: {},
			resolveSelectOptions: (source, ctrl, values, schema) => {
				var runtimeSource = this.gCinter && this.gCinter.cinteruiSources && this.gCinter.cinteruiSources[source];
				if (Array.isArray(runtimeSource)) return runtimeSource;

				var schemaSource = schema && schema.cinterui && schema.cinterui.sources && schema.cinterui.sources[source];
				if (Array.isArray(schemaSource)) return schemaSource;

				return [];
			},
			onChange: (eventInfo) => this.onMetaChanged(eventInfo),
			onAction: (eventInfo) => this.onPanelAction(eventInfo)
		});

		if (typeof callback === "function") callback();
	},

	bindDrawerToggles: function () {
		var ws = document.getElementById('template-wrapper');
		if (!ws) return;
		var self = this;

		function bind(btn, side) {
			if (!btn || btn.__templateToggleBound) return;
			btn.__templateToggleBound = true;
			btn.addEventListener("click", function (e) {
				try { e.preventDefault(); } catch (_) { }
				var cls = side === "left" ? "ws--no-left" : "ws--no-right";
				var willOpen = ws.classList.contains(cls);
				var drawerRef = btn.getAttribute('data-controls-drawer') || btn.getAttribute('aria-controls') || self.drawerIdForSide(side);
				var drawer = self.getDrawerElement(ws, side, drawerRef);
				ws.classList.toggle(cls);
				try { btn.setAttribute("aria-expanded", willOpen ? "true" : "false"); } catch (_) { }
				try { if (drawer) drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true'); } catch (_) { }
			});
		}

		var btnLeft = ws.querySelector('[data-template-toolbar] [data-toggle="left"]');
		var btnRight = ws.querySelector('[data-template-toolbar] [data-toggle="right"]');
		bind(btnLeft, "left");
		bind(btnRight, "right");
	},

	syncDrawerAriaFromClasses: function () {
		var ws = document.getElementById('template-wrapper');
		if (!ws) return;
		var leftClosed = ws.classList.contains('ws--no-left');
		var rightClosed = ws.classList.contains('ws--no-right');

		var leftBtn = ws.querySelector('[data-template-toolbar] [data-toggle="left"]');
		var rightBtn = ws.querySelector('[data-template-toolbar] [data-toggle="right"]');
		var leftDrawer = this.getDrawerElement(ws, 'left', 'left-drawer');
		var rightDrawer = this.getDrawerElement(ws, 'right', 'right-drawer');

		try { if (leftBtn) leftBtn.setAttribute('aria-expanded', leftClosed ? 'false' : 'true'); } catch (_) { }
		try { if (rightBtn) rightBtn.setAttribute('aria-expanded', rightClosed ? 'false' : 'true'); } catch (_) { }
		try { if (leftDrawer) leftDrawer.setAttribute('aria-hidden', leftClosed ? 'true' : 'false'); } catch (_) { }
		try { if (rightDrawer) rightDrawer.setAttribute('aria-hidden', rightClosed ? 'true' : 'false'); } catch (_) { }
	},

	/*
	Local hotkey scope for Template workspace.
	- Command + [ => toggle left drawer.
	- Command + ] => toggle right drawer.
	*/
	bindWorkspaceHotkeys: function () {
		if (this._boundHotkeyHandler) return;
		var self = this;
		this._boundHotkeyHandler = function (event) {
			self.handleWorkspaceHotkey(event);
		};
		document.addEventListener('keydown', this._boundHotkeyHandler);
	},

	unbindWorkspaceHotkeys: function () {
		if (!this._boundHotkeyHandler) return;
		document.removeEventListener('keydown', this._boundHotkeyHandler);
		this._boundHotkeyHandler = null;
	},

	handleWorkspaceHotkey: function (event) {
		if (!event) return;
		if (event.defaultPrevented) return;
		if (!event.metaKey || event.ctrlKey || event.altKey) return;

		var ws = document.getElementById('template-wrapper');
		if (!ws) return;

		var key = event.key || '';
		var code = event.code || '';
		var side = null;

		if (key === '[' || code === 'BracketLeft') side = 'left';
		else if (key === ']' || code === 'BracketRight') side = 'right';
		if (!side) return;

		var btn = ws.querySelector('[data-template-toolbar] [data-toggle="' + side + '"]');
		if (!btn || btn.disabled) return;

		try { event.preventDefault(); } catch (_) { }
		var cls = side === "left" ? "ws--no-left" : "ws--no-right";
		var willOpen = ws.classList.contains(cls);
		var drawerRef = btn.getAttribute('data-controls-drawer') || btn.getAttribute('aria-controls') || this.drawerIdForSide(side);
		var drawer = this.getDrawerElement(ws, side, drawerRef);
		ws.classList.toggle(cls);
		try { btn.setAttribute("aria-expanded", willOpen ? "true" : "false"); } catch (_) { }
		try { if (drawer) drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true'); } catch (_) { }
	},

	InitializeWorkspace: function () {
		this.InitializeViewer(() => {
			this.bindCollectionBrowserDialog();
			this.mountControlsArea();
			this.ensureCardFileBrowser();
			this.bindFolderPicker();
			this.hookCardfileEventsOnce();
			this.hookCardfileItemsOnce();
			this.hookCarouselEventsOnce();
			this.ensureInitialSelection();
			this.UpdateViewer();
		});
	},

	bindCollectionBrowserDialog: function () {
		var ws = document.getElementById("template-wrapper");
		if (!ws) return;
		if (typeof CollectionBrowser !== "function") return;
		if (this.collectionBrowser) {
			this.collectionBrowser.bind();
			if (this.collectionBrowser.applyButton) {
				this.collectionBrowser.applyButton.textContent = "Load Into Template";
			}
			return;
		}

		this.collectionBrowser = new CollectionBrowser({
			workspace: "template",
			workspaceRoot: ws,
			cinter: this.gCinter,
			viewerServiceBase: this.viewerServiceBase,
			selectors: {
				dialog: '#CollectionBrowser, [data-component="collection-browser"]',
				openButton: '[data-template-open-collection-browser][data-collection-browser-open]',
				closeButton: '[data-collection-browser-close]',
				applyButton: '[data-collection-browser-apply]'
			},
			getTemplateList: () => {
				if (this.gCinter && typeof this.gCinter.GetTemplatePluginsForWorkspace === "function") {
					return this.gCinter.GetTemplatePluginsForWorkspace("template");
				}
				return (this.gCinter && Array.isArray(this.gCinter.gTemplateList)) ? this.gCinter.gTemplateList : [];
			},
			fetchTemplateJson: (templateId) => this.fetchTemplateJson(templateId),
			buildAssetRows: (card) => this.buildAssetRows(card),
			resolveSelectOptions: (source, ctrl, values, schema) => {
				var runtimeSource = this.gCinter && this.gCinter.cinteruiSources && this.gCinter.cinteruiSources[source];
				if (Array.isArray(runtimeSource)) return runtimeSource;
				var schemaSource = schema && schema.cinterui && schema.cinterui.sources && schema.cinterui.sources[source];
				if (Array.isArray(schemaSource)) return schemaSource;
				return [];
			},
			onApplyCard: (cardData) => this.selectCard(cardData)
		});
		this.collectionBrowser.bind();
		if (this.collectionBrowser.applyButton) {
			this.collectionBrowser.applyButton.textContent = "Load Into Template";
		}
	},

	ensureInitialSelection: function () {
		var activeCard = this.gCinter && this.gCinter.gCurrentControlCard ? this.gCinter.gCurrentControlCard : null;
		if (activeCard && activeCard.metadata) {
			this.selectCard(activeCard);
			return;
		}

		if (this._lastCardfileItems && this._lastCardfileItems.length) {
			this.selectFirstFromItems(this._lastCardfileItems);
			return;
		}

		this.renderEmptyPanel();
	},

	selectFirstFromItems: function (items) {
		if (!Array.isArray(items) || !items.length) return;

		var selectedBaseName = null;
		for (var i = 0; i < items.length; i++) {
			var item = items[i];
			if (!item || !item.name) continue;
			var ext = String(item.ext || "").toLowerCase();
			if (ext !== ".jpg" && ext !== ".jpeg") continue;
			var base = item.name.replace(/\.(jpg|jpeg)$/i, "");
			if (/_original$/i.test(base)) continue;
			selectedBaseName = base;
			break;
		}

		if (!selectedBaseName) return;
		this.onCardSelectedInBrowser(String(selectedBaseName));
	},

	ensureCardFileBrowser: function () {
		var root = document.getElementById("template-cardfile");
		if (!root) {
			console.warn("[Template] cardfile root not found (#template-cardfile).");
			return;
		}

		this.cardFileBrowserHost = root;

		if (root.__cardFileBrowser) {
			this.cardFileBrowser = root.__cardFileBrowser;
			return;
		}

		if (typeof CardFileBrowser !== "function") {
			console.warn("[Template] CardFileBrowser constructor missing (script not loaded / syntax error).");
			return;
		}

		var browser = new CardFileBrowser(this.gCinter, root, { scope: "cards" });
		root.__cardFileBrowser = browser;
		this.cardFileBrowser = browser;
	},

	InitializeViewer: function (callback) {
		var container = document.getElementById("TemplateCardViewer");
		if (!container) {
			if (typeof callback === "function") callback();
			return;
		}

		if (!this.instacardViewer) this.instacardViewer = new Cinter3D(this.gCinter);

		var gltfURL = "./Assets/3D/Card/Card.gltf";
		var binURL = "./Assets/3D/Card/Card.bin";

		this.instacardViewer.initialize(container, gltfURL, binURL, this.templateName, () => {
			var scene = this.instacardViewer.scene;
			if (this.instacardViewer.camera) {
				this.instacardViewer.camera.fov = 1.1;
			}
			if (scene && !this._pickerHooked) {
				this._pickerHooked = true;
				scene.onPointerObservable.add((pi) => {
					if (pi.type !== BABYLON.PointerEventTypes.POINTERDOWN) return;

					var pick = scene.pick(scene.pointerX, scene.pointerY);
					if (!pick || !pick.hit || !pick.pickedMesh) return;

					var mesh = pick.pickedMesh;
					while (mesh) {
						if (mesh.metadata && mesh.metadata.uci) {
							this.onCardSelectedInBrowser(String(mesh.metadata.uci));
							return;
						}
						mesh = mesh.parent;
					}
				});
			}

			if (typeof callback === "function") callback();
		});
	},

	GetFolderDropdownHost: function () {
		return document.querySelector(this.folderPickerSelector + ' [data-popover="dropdown"]');
	},

	GetFolderDropdownList: function () {
		var host = this.GetFolderDropdownHost();
		return host ? host.querySelector('[data-role="list"]') : null;
	},

	GetFolderDropdownInput: function () {
		var host = this.GetFolderDropdownHost();
		return host ? host.querySelector('[data-role="input"]') : null;
	},

	SyncFolderTriggerLabel: function (folderName) {
		/* Keep trigger label + count synchronized with current gallery folder. */
		var host = this.GetFolderDropdownHost();
		if (!host) return;
		var trigger = host.querySelector('[data-role="trigger"]');
		if (!trigger) return;

		var labelWrap = trigger.querySelector('[data-slot="label"]');
		var primary = trigger.querySelector('[data-slot="label-primary"]');
		var meta = trigger.querySelector('[data-slot="label-meta"]');

		if (primary) primary.textContent = folderName || "Folders";

		var count = this.folderCountsByName && folderName ? this.folderCountsByName[folderName] : null;
		var metaText = "";
		if (isFinite(count)) metaText = count === 1 ? "1 card" : (count + " cards");

		if (!meta && labelWrap && metaText) {
			meta = document.createElement("span");
			meta.setAttribute("data-slot", "label-meta");
			labelWrap.appendChild(meta);
		}

		if (meta) {
			if (metaText) meta.textContent = metaText;
			else meta.remove();
		}
	},

	CreateFolderDropdownOption: function (folder, selected) {
		var itemCount = parseInt(folder.itemCount, 10);
		if (!isFinite(itemCount) || itemCount < 0) itemCount = 0;
		var itemCountLabel = itemCount === 1 ? "1 card" : (itemCount + " cards");

		var item = document.createElement("li");
		item.setAttribute("data-role", "item");

		var button = document.createElement("button");
		button.type = "button";
		button.setAttribute("data-role", "option");
		button.setAttribute("data-layout", "menu");
		button.setAttribute("data-value", folder.name || "");
		button.setAttribute("role", "option");
		button.setAttribute("aria-selected", selected ? "true" : "false");

		var background = document.createElement("span");
		background.setAttribute("data-slot", "background");
		button.appendChild(background);

		var progress = document.createElement("span");
		progress.setAttribute("data-slot", "progress");
		button.appendChild(progress);

		var center = document.createElement("span");
		center.setAttribute("data-slot", "center");

		var title = document.createElement("span");
		title.setAttribute("data-slot", "title");
		title.textContent = folder.name || "Untitled folder";
		center.appendChild(title);

		var info = document.createElement("span");
		info.setAttribute("data-slot", "info");
		info.textContent = itemCount === 1 ? "1 image" : (itemCount + " images");
		center.appendChild(info);

		var meta = document.createElement("span");
		meta.setAttribute("data-slot", "meta");
		meta.textContent = itemCountLabel;
		center.appendChild(meta);

		button.appendChild(center);

		var trailing = document.createElement("span");
		trailing.setAttribute("data-slot", "trailing");
		var badge = document.createElement("span");
		badge.className = "template-folder-count-badge";
		badge.textContent = String(itemCount);
		badge.setAttribute("aria-label", itemCountLabel);
		trailing.appendChild(badge);
		button.appendChild(trailing);

		item.appendChild(button);
		return item;
	},

	RenderFolderDropdown: function (folders) {
		/* Rebuild dropdown list from cardfile folder payloads. */
		var host = this.GetFolderDropdownHost();
		var list = this.GetFolderDropdownList();
		var input = this.GetFolderDropdownInput();
		if (!host || !list || !input) return false;

		list.innerHTML = "";

		var group = document.createElement("li");
		group.setAttribute("data-role", "group");
		group.setAttribute("data-group", "Folders");

		var label = document.createElement("div");
		label.setAttribute("data-role", "label");
		label.textContent = "Folders";
		group.appendChild(label);

		var groupList = document.createElement("ul");
		groupList.setAttribute("data-role", "group-list");
		group.appendChild(groupList);

		var folderArray = Array.isArray(folders) ? folders.slice() : [];
		folderArray.sort(function (a, b) {
			var aTime = Date.parse(a && (a.created || a.name));
			var bTime = Date.parse(b && (b.created || b.name));
			if (!isFinite(aTime)) aTime = 0;
			if (!isFinite(bTime)) bTime = 0;
			if (aTime !== bTime) return bTime - aTime;
			var aName = (a && a.name) || "";
			var bName = (b && b.name) || "";
			return bName.localeCompare(aName);
		});

		var selectedFolder = this.cardFileBrowser && this.cardFileBrowser.state
			? this.cardFileBrowser.state.selectedFolder
			: "";
		var latestFolder = folderArray.length && folderArray[0] && folderArray[0].name ? folderArray[0].name : "";
		var shouldForceLatest = !this._folderSelectionInitialized;

		this.folderCountsByName = {};
		for (var ci = 0; ci < folderArray.length; ci++) {
			var countName = folderArray[ci] && folderArray[ci].name ? folderArray[ci].name : "";
			if (!countName) continue;
			var parsedCount = parseInt(folderArray[ci].itemCount, 10);
			if (!isFinite(parsedCount) || parsedCount < 0) parsedCount = 0;
			this.folderCountsByName[countName] = parsedCount;
		}

		if (!folderArray.length) {
			var emptyItem = document.createElement("li");
			emptyItem.setAttribute("data-role", "item");
			var emptyOption = document.createElement("div");
			emptyOption.setAttribute("data-role", "option");
			emptyOption.setAttribute("data-layout", "menu");
			emptyOption.setAttribute("data-static", "true");
			var emptyCenter = document.createElement("span");
			emptyCenter.setAttribute("data-slot", "center");
			var emptyTitle = document.createElement("span");
			emptyTitle.setAttribute("data-slot", "title");
			emptyTitle.textContent = "No folders found";
			emptyCenter.appendChild(emptyTitle);
			emptyOption.appendChild(emptyCenter);
			emptyItem.appendChild(emptyOption);
			groupList.appendChild(emptyItem);
			input.value = "";
			this.SyncFolderTriggerLabel("Folders");
			this._folderSelectionInitialized = false;
		} else {
			if (shouldForceLatest && latestFolder) {
				selectedFolder = latestFolder;
			} else if (!selectedFolder || !folderArray.some(function (folder) { return folder && folder.name === selectedFolder; })) {
				selectedFolder = latestFolder || "";
			}

			for (var i = 0; i < folderArray.length; i++) {
				var folder = folderArray[i];
				if (!folder || !folder.name) continue;
				groupList.appendChild(this.CreateFolderDropdownOption(folder, folder.name === selectedFolder));
			}

			input.value = selectedFolder;
			this.SetFolderDropdownSelection(selectedFolder);

			if (selectedFolder && shouldForceLatest && this.cardFileBrowser && typeof this.cardFileBrowser.selectFolder === "function") {
				this.cardFileBrowser.selectFolder(selectedFolder);
			}
			if (selectedFolder) this._folderSelectionInitialized = true;
		}

		list.appendChild(group);
		if (window.CinterPopoverDropdown && window.CinterPopoverDropdown.refresh) {
			window.CinterPopoverDropdown.refresh(host);
		}
		return true;
	},

	SetFolderDropdownSelection: function (folderName) {
		var host = this.GetFolderDropdownHost();
		var input = this.GetFolderDropdownInput();
		if (!host || !input) return false;

		var options = host.querySelectorAll('[data-role="option"][data-value]');
		var matched = null;
		for (var i = 0; i < options.length; i++) {
			var isSelected = options[i].getAttribute("data-value") === folderName;
			options[i].setAttribute("aria-selected", isSelected ? "true" : "false");
			if (isSelected) matched = options[i];
		}
		if (!matched) return false;

		input.value = folderName;
		this.SyncFolderTriggerLabel(folderName);
		if (window.CinterPopoverDropdown && window.CinterPopoverDropdown.refresh) {
			window.CinterPopoverDropdown.refresh(host);
		}
		return true;
	},

	bindFolderPicker: function () {
		if (!this._boundFolderDropdownChange) {
			this._boundFolderDropdownChange = (function (event) {
				var host = this.GetFolderDropdownHost();
				if (!host || !event || !event.target || (event.target !== host && !host.contains(event.target))) return;
				var folderName = event.detail && event.detail.value ? event.detail.value : "";
				if (!folderName || folderName === "__loading") return;
				this._folderSelectionInitialized = true;
				if (this.cardFileBrowser && typeof this.cardFileBrowser.selectFolder === "function") {
					this.cardFileBrowser.selectFolder(folderName);
				}
			}).bind(this);
			document.addEventListener("popover-dropdown:change", this._boundFolderDropdownChange);
		}

		if (!this._boundFolderListUpdate) {
			this._boundFolderListUpdate = (function (event) {
				if (!this.cardFileBrowserHost) return;
				if (!event || !event.target || event.target !== this.cardFileBrowserHost) return;
				var folders = event.detail && Array.isArray(event.detail.folders) ? event.detail.folders : [];
				this.RenderFolderDropdown(folders);
			}).bind(this);
			document.addEventListener("cardfile:folders", this._boundFolderListUpdate);
		}

		if (!this._boundFolderSelectionUpdate) {
			this._boundFolderSelectionUpdate = (function (event) {
				if (!this.cardFileBrowserHost) return;
				if (!event || !event.target || event.target !== this.cardFileBrowserHost) return;
				var folderName = event.detail && event.detail.folder ? event.detail.folder : "";
				if (folderName) this.SetFolderDropdownSelection(folderName);
			}).bind(this);
			document.addEventListener("cardfile:items", this._boundFolderSelectionUpdate);
		}

		if (this.cardFileBrowser && this.cardFileBrowser.state) {
			var folders = Array.isArray(this.cardFileBrowser.state.folders) ? this.cardFileBrowser.state.folders : [];
			this.RenderFolderDropdown(folders);
		}
	},

	unbindFolderPicker: function () {
		if (this._boundFolderDropdownChange) {
			document.removeEventListener("popover-dropdown:change", this._boundFolderDropdownChange);
			this._boundFolderDropdownChange = null;
		}

		if (this._boundFolderListUpdate) {
			document.removeEventListener("cardfile:folders", this._boundFolderListUpdate);
			this._boundFolderListUpdate = null;
		}

		if (this._boundFolderSelectionUpdate) {
			document.removeEventListener("cardfile:items", this._boundFolderSelectionUpdate);
			this._boundFolderSelectionUpdate = null;
		}
	},

	hookCardfileItemsOnce: function () {
		if (this._cardfileItemsHooked) return;
		this._cardfileItemsHooked = true;

		document.addEventListener("cardfile:items", (e) => {
			if (this.cardFileBrowserHost && e && e.target && e.target !== this.cardFileBrowserHost) return;
			var items = e && e.detail && Array.isArray(e.detail.items) ? e.detail.items : [];
			this._lastCardfileItems = items;

			var activeCard = this.currentCard || (this.gCinter && this.gCinter.gCurrentControlCard);
			if (!activeCard) {
				this.selectFirstFromItems(items);
			}
		});
	},

	hookCardfileEventsOnce: function () {
		if (this._cardfileHooked) return;
		this._cardfileHooked = true;

		document.addEventListener("cardfile:select", (e) => {
			if (this.cardFileBrowserHost && e && e.target && e.target !== this.cardFileBrowserHost) return;
			var uci = e && e.detail && e.detail.uci ? e.detail.uci : null;
			if (uci) this.onCardSelectedInBrowser(String(uci));
		});
	},

	hookCarouselEventsOnce: function () {
		if (this._carouselHooked) return;
		this._carouselHooked = true;

		document.addEventListener("cardfile:items", (event) => {
			if (this.cardFileBrowserHost && event && event.target && event.target !== this.cardFileBrowserHost) return;
			if (!this.instacardViewer) return;

			var folder = event && event.detail ? event.detail.folder : null;
			var items = event && event.detail ? event.detail.items : null;
			if (!folder || !Array.isArray(items)) return;

			var list = [];
			for (var i = 0; i < items.length; i++) {
				var item = items[i];
				if (!item || !item.name) continue;

				var base = String(item.name).replace(/\.(jpg|jpeg)$/i, "");
				if (/_original$/i.test(base)) continue;

				list.push({
					uci: base,
					folder: folder,
					file: item.name
				});
			}

			if (!list.length) return;

			var currentUci = (this.currentCard && this.currentCard.metadata && this.currentCard.metadata.uci)
				? this.currentCard.metadata.uci
				: null;
			if (currentUci) {
				var normalizedCurrent = String(currentUci).replace(/\.(jpg|jpeg|png|webp)$/i, "").replace(/_original$/i, "").trim().toLowerCase();
				var hasCurrent = list.some(function (entry) {
					var candidate = String((entry && entry.uci) || "").replace(/\.(jpg|jpeg|png|webp)$/i, "").replace(/_original$/i, "").trim().toLowerCase();
					return candidate === normalizedCurrent;
				});
				if (!hasCurrent) currentUci = null;
			}

			this.carousel = this.instacardViewer.EnableCarouselMode({
				enabled: true,
				flipV: false,
				cards: list,
				current_uci: currentUci
			});
		});
	},

	onCardSelectedInBrowser: function (uciString) {
		try {
			var uci = new UCI(uciString);
			this._selectedCardUciHint = String(uciString || "");
			this.loadCardFromURL(uci.getURL(this.viewerServiceBase));
		} catch (err) {
			console.warn("[Template] bad uci:", uciString, err);
		}
	},

	loadCardFromURL: function (imageUrl) {
		var authoritativeUci = String(this._selectedCardUciHint || "").trim();
		var targetUrl = String(imageUrl || "");
		try {
			if (this.gCinter && this.gCinter.gDownladManager && targetUrl) {
				this.gCinter.gDownladManager.removeFile(targetUrl);
			}
		} catch (_) { }
		this.gCinter.DownloadCard(targetUrl, null, (cbData, dataURL, img, file) => {
			this.gCinter.LoadCinterCardFromMemory(img, file, (cardData) => {
				try { cardData.metadata = JSON.parse(cardData.json_string || "{}"); }
				catch (_) { cardData.metadata = {}; }
				this.selectCard(cardData);
			});
		});
	},

	selectCard: function (cardData) {
		this.currentCard = cardData || null;
		this.gCinter.gCurrentControlCard = this.currentCard;

		if (!this.currentCard || !this.currentCard.metadata) {
			this.renderEmptyPanel();
			return;
		}

		this.panelRenderer.setValues(this.currentCard.metadata);
		this.renderCardAssets(this.currentCard);

		this.renderPanelForCard(this.currentCard)
			.catch((err) => {
				console.warn("[Template] renderPanelForCard failed", err);
				this.renderEmptyPanel();
			});

		this.UpdateViewer();
	},

	mountControlsArea: function () {
		var mount = document.getElementById("template-under-viewer");
		if (!mount) return;

		var root = mount.querySelector("[data-template-controls-root]");
		if (!root) {
			root = document.createElement("div");
			root.setAttribute("data-template-controls-root", "");
			mount.appendChild(root);
		}

		var menu = root.querySelector("[data-template-template-menu]");
		if (!menu) {
			menu = document.createElement("div");
			menu.setAttribute("data-template-template-menu", "");
			root.appendChild(menu);
		}

		var controls = root.querySelector("[data-collection-controls]");
		if (!controls) {
			controls = document.createElement("div");
			controls.setAttribute("data-collection-controls", "");
			root.appendChild(controls);
		}

		this._templateMenuHost = menu;
		this._controlsHost = controls;
		this.panelRenderer.setHost(this._controlsHost);
	},

	renderEmptyPanel: function () {
		this.panelRenderer.setValues({});
		this.panelRenderer.setSchema({ cinterui: { panel: { sections: [] }, sources: {} } });
		this.panelRenderer.render();
		this.renderTemplateMenu(null);
		this.renderCardAssets(null);
		this.UpdateViewer();
	},

	fetchTemplateJson: async function (templateId, card) {
		var embeddedSource = this.gCinter && this.gCinter.GetTemplateSourceForCard ? this.gCinter.GetTemplateSourceForCard(card) : "";
		if (embeddedSource) { var embeddedBundle = this.getRegisteredTemplateBundle(embeddedSource); if (embeddedBundle && embeddedBundle.template) { this._templateCache[embeddedSource] = embeddedBundle.template; return embeddedBundle.template; } }
		var name = this.normalizeTemplateName(templateId || (card && card.metadata && (card.metadata.template_name || card.metadata.template || card.metadata.template_id || card.metadata.templateId)) || this.templateName || "");
		if (!name) return null;
		if (this._templateCache[name]) return this._templateCache[name];
		var bundle = await this.loadTemplateCardBundle(name);
		var templateJson = bundle && bundle.template ? bundle.template : null;
		if (!templateJson) { console.warn("[Template] template card missing embedded template", name); return null; }
		this._templateCache[name] = templateJson;
		return templateJson;
	},

	renderPanelForCard: async function (card) {
		if (!card || !card.metadata) return;
		var requestId = ++this._panelRenderRequestId;

		var templateId = String(
			card.metadata.template_name ||
			card.metadata.template ||
			card.metadata.template_id ||
			card.metadata.templateId ||
			""
		).trim();

		this.renderTemplateMenu(templateId);
		var templateJson = await this.fetchTemplateJson(templateId, card);
		if (requestId !== this._panelRenderRequestId || card !== this.currentCard) return;
		if (!templateJson) {
			this.panelRenderer.setSchema({ cinterui: { panel: { sections: [] }, sources: {} } });
			this.panelRenderer.render();
			return;
		}
		var panelValues = this.gCinter.controlCardIO.BuildPanelValuesForTemplate(templateJson, card.metadata, null);
		this.panelRenderer.setValues(Object.assign({}, panelValues));
		this.panelRenderer.hydrateDefaults(templateJson);
		this.panelRenderer.setSchema(templateJson);
		this.panelRenderer.render();
		this.gCinter.controlCardIO.HydrateRenderedControlsFromPayload(this._controlsHost, card.metadata, this.panelRenderer, null);
	},

	renderTemplateMenu: function (currentTemplateId) {
		var host = this._templateMenuHost;
		if (!host) return;

		host.innerHTML = "";

		var label = document.createElement("label");
		label.textContent = "Template";
		label.style.display = "block";

		var select = document.createElement("select");
		select.className = "style-select";
		select.style.width = "100%";

		var templates = (this.gCinter && typeof this.gCinter.GetTemplatePluginsForWorkspace === "function")
			? this.gCinter.GetTemplatePluginsForWorkspace("template")
			: ((this.gCinter && Array.isArray(this.gCinter.gTemplateList)) ? this.gCinter.gTemplateList : []);
		for (var i = 0; i < templates.length; i++) {
			var entry = templates[i];
			var templateName = (entry && typeof entry === "object")
				? String(entry.templateName || entry.id || entry.name || entry.label || "")
				: String(entry || "");
			if (!templateName) continue;
			var option = document.createElement("option");
			option.value = templateName;
			option.textContent = (entry && typeof entry === "object")
				? String(entry.label || entry.name || templateName)
				: templateName;
			select.appendChild(option);
		}

		if (currentTemplateId) {
			var hasCurrent = false;
			for (var j = 0; j < select.options.length; j++) {
				if (String(select.options[j].value || "") === String(currentTemplateId)) {
					hasCurrent = true;
					break;
				}
			}
			if (!hasCurrent) {
				var fallback = document.createElement("option");
				fallback.value = currentTemplateId;
				fallback.textContent = currentTemplateId;
				select.appendChild(fallback);
			}
		}

		select.value = currentTemplateId || "";

		select.addEventListener("change", () => {
			var card = this.currentCard;
			if (!card || !card.metadata) return;

			var nextTemplate = String(select.value || "").trim();
			if (!nextTemplate) return;

			card.metadata.template_name = nextTemplate;
			card.metadata.template = nextTemplate;
			card.metadata.template_id = nextTemplate;
			card.metadata.templateId = nextTemplate;

			this.renderPanelForCard(card);
			this.saveCardMetadata(card);
			this.UpdateViewerDebounced();
		});

		host.appendChild(label);
		host.appendChild(select);
	},

	buildAssetRows: function (card) {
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

			var include = false;
			if (typeof key === "string" && key.toLowerCase().indexOf("thumb") >= 0) include = true;
			if (typeof Blob !== "undefined" && value instanceof Blob) include = true;
			if (value && typeof value.byteLength === "number") include = true;
			if (!include) continue;

			rows.push({ name: key, detail: toSizeLabel(value) });
		}

		return rows;
	},

	renderCardAssets: function (card) {
		var list = document.querySelector("[data-template-card-assets-list]");
		var preview = document.querySelector("[data-template-card-artwork-preview]");
		if (!list) return;

		list.innerHTML = "";

		if (this._assetArtworkBlobUrl) {
			try { URL.revokeObjectURL(this._assetArtworkBlobUrl); } catch (_) { }
			this._assetArtworkBlobUrl = null;
		}

		if (preview) {
			preview.removeAttribute("src");
			preview.style.display = "none";
		}

		if (!card) {
			var empty = document.createElement("li");
			empty.className = "template-asset-list__empty";
			empty.textContent = "No card selected.";
			list.appendChild(empty);
			return;
		}

		if (card.art_original && preview) {
			this._assetArtworkBlobUrl = URL.createObjectURL(card.art_original);
			preview.src = this._assetArtworkBlobUrl;
			preview.style.display = "block";
		}

		var rows = this.buildAssetRows(card);
		if (!rows.length) {
			var noAssets = document.createElement("li");
			noAssets.className = "template-asset-list__empty";
			noAssets.textContent = "No exposed assets found on this card.";
			list.appendChild(noAssets);
			return;
		}

		for (var i = 0; i < rows.length; i++) {
			var row = rows[i];
			var item = document.createElement("li");
			item.className = "template-asset-list__item";

			var name = document.createElement("span");
			name.className = "template-asset-list__name";
			name.textContent = row.name;

			var detail = document.createElement("span");
			detail.className = "template-asset-list__detail";
			detail.textContent = row.detail || "";

			item.appendChild(name);
			item.appendChild(detail);
			list.appendChild(item);
		}
	},

	normalizeTemplateName: function (templateName) {
		var name = String(templateName || "").trim();
		if (name.indexOf("AICTRLCT") >= 0) name = "AICTRL" + name.substring(8);
		return name;
	},

	buildTemplateCardUrl: function (templateName) {
		var name = this.normalizeTemplateName(templateName || (this.currentCard && this.currentCard.metadata && (this.currentCard.metadata.template_name || this.currentCard.metadata.template || this.currentCard.metadata.template_id || this.currentCard.metadata.templateId)) || this.templateName || "");
		if (!name) return "";
		return this.viewerServiceBase + "/user?/Templates/" + encodeURIComponent(name) + ".jpg";
	},

	getRegisteredTemplateBundle: function (templateNameOrSource) {
		var name = String(templateNameOrSource || "").trim();
		if (!name) return null;
		var bare = name.indexOf("template-card://") === 0 ? name.substring("template-card://".length) : name;
		var key = "template-card://" + bare;
		if (this.gCinter && typeof this.gCinter.GetRegisteredTemplateSourceBundle === "function") return this.gCinter.GetRegisteredTemplateSourceBundle(key) || this.gCinter.GetRegisteredTemplateSourceBundle(bare) || null;
		var bundles = this.gCinter && this.gCinter.templateSourceBundles ? this.gCinter.templateSourceBundles : null;
		return bundles ? (bundles[key] || bundles[bare] || null) : null;
	},

	registerTemplateCardBundle: function (templateName, bundle) {
		if (!bundle) return bundle;
		var name = this.normalizeTemplateName(templateName || bundle.templateName || "");
		if (!name) return bundle;
		var key = "template-card://" + name;
		bundle.cacheKey = key;
		bundle.templateName = name;
		bundle.remoteUrl = null;
		this.gCinter.templateSourceBundles = this.gCinter.templateSourceBundles || {};
		this.gCinter.templateSourceBundles[key] = bundle;
		this.gCinter.templateSourceBundles[name] = bundle;
		if (typeof this.gCinter.RegisterTemplateSourceBundle === "function") { this.gCinter.RegisterTemplateSourceBundle(key, bundle); this.gCinter.RegisterTemplateSourceBundle(name, bundle); }
		else if (typeof this.gCinter.GetRegisteredTemplateSourceBundle !== "function") this.gCinter.GetRegisteredTemplateSourceBundle = function (lookupKey) { return this.templateSourceBundles ? this.templateSourceBundles[lookupKey] : null; };
		return bundle;
	},

	loadTemplateCardBundle: function (templateName) {
		var name = this.normalizeTemplateName(templateName || this.templateName || "");
		if (!name) return Promise.resolve(null);
		var existing = this.getRegisteredTemplateBundle(name);
		if (existing) return Promise.resolve(existing);
		this._templateCardBundleCache = this._templateCardBundleCache || {};
		if (this._templateCardBundleCache[name]) return this._templateCardBundleCache[name];
		var cardUrl = this.buildTemplateCardUrl(name);
		var request = new Promise((resolve) => {
			this.gCinter.DownloadCard(cardUrl, null, (cbData, dataURL, img, file) => {
				var loadFromMemory = this.gCinter.LoadCinterCardFromMemory || (this.gCinter.controlCardIO && this.gCinter.controlCardIO.LoadCinterCardFromMemory);
				if (typeof loadFromMemory !== "function") { console.warn("[TemplateCard] LoadCinterCardFromMemory unavailable", name); resolve(null); return; }
				loadFromMemory.call(this.gCinter, img, file, (cardData) => {
					var io = this.gCinter.controlCardIO || this.gCinter;
					var bundle = null;
					if (io && typeof io.GetCardPackageBundle === "function") bundle = io.GetCardPackageBundle(cardData);
					if (!bundle && io && typeof io.GetEmbeddedTemplateBundle === "function") bundle = io.GetEmbeddedTemplateBundle(cardData);
					if (!bundle && cardData && cardData.templateBundle) bundle = cardData.templateBundle;
					if (!bundle) { console.warn("[TemplateCard] no embedded template bundle", name, cardUrl); resolve(null); return; }
					bundle.card = cardData; bundle.cardUrl = cardUrl; bundle.templateName = name;
					this.registerTemplateCardBundle(name, bundle);
					resolve(bundle);
				});
			});
		});
		this._templateCardBundleCache[name] = request;
		return request;
	},

	buildTemplateUrl: function (templateName) {
		var name = this.normalizeTemplateName(templateName || (this.currentCard && this.currentCard.metadata && this.currentCard.metadata.template_name) || this.templateName || "");
		return name ? ("template-card://" + name) : "";
	},

	buildTemplateSource: function (card) {
		var embeddedSource = this.gCinter && this.gCinter.GetTemplateSourceForCard ? this.gCinter.GetTemplateSourceForCard(card) : "";
		if (embeddedSource) return embeddedSource;
		var templateName = (card && card.metadata) ? (card.metadata.template_name || card.metadata.template || card.metadata.template_id || card.metadata.templateId) : this.templateName;
		return this.buildTemplateUrl(templateName);
	},

	UpdateViewer: function () {
		if (!this.instacardViewer) return;

		var card = this.currentCard;
		var templateUrl = this.buildTemplateSource(card);
		if (!templateUrl) return;

		var artUrl = "./Assets/Images/ArtworkPlaceholder.png";
		if (card && card.art_original) {
			if (this._viewerArtworkBlobUrl) {
				try { URL.revokeObjectURL(this._viewerArtworkBlobUrl); } catch (_) { }
			}
			this._viewerArtworkBlobUrl = URL.createObjectURL(card.art_original);
			artUrl = this._viewerArtworkBlobUrl;
		}

		var self = this;
		this.instacardViewer.Load(templateUrl, artUrl, (artworkImage) => {
			self.instacardViewer.Render(self.carouselMode, artworkImage, () => { });
		});
	},

	UpdateViewerDebounced: function () {
		clearTimeout(this._viewerUpdateTimer);
		this._viewerUpdateTimer = setTimeout(() => this.UpdateViewer(), 60);
	},

	applyPanelChangeToMetadata: function (card, changeInfo) {
		if (!card || !card.metadata || !changeInfo) return;
		this.gCinter.controlCardIO.ApplyPanelChangeToMetadata(card.metadata, changeInfo);
	},

	onMetaChanged: function (eventInfo) {
		this.applyPanelChangeToMetadata(this.currentCard, eventInfo);
		this.saveCardMetadata(this.currentCard);
		this.UpdateViewerDebounced();
	},

	onPanelAction: function (eventInfo) {
		console.log("[Template] action:", eventInfo && eventInfo.id, eventInfo);
	},

	saveCardMetadata: function (card) {
		if (!card || !card.metadata) return;
		clearTimeout(this._saveCardTimer);
		this._saveCardTimer = setTimeout(() => {
			this.persistCardMetadata(card);
		}, 250);
	},
	buildSaveDataForCard: function (card) {
		if (!card || !card.metadata) return null;

		return this.gCinter.controlCardIO.BuildEditableCardSaveData(card, {
			currentUci: (this.gCinter && this.gCinter.gCurrentControlCardUCI) ? this.gCinter.gCurrentControlCardUCI.getCardUCIString() : "",
			defaultDate: this.gCinter.controlCardIO.GetLocalISODateString(),
			defaultSteamName: (this.gCinter && this.gCinter.gSteamUser) ? this.gCinter.gSteamUser : "",
			defaultMachineName: (this.gCinter && this.gCinter.gMachineName) ? this.gCinter.gMachineName : "",
			defaultPoweredBy: "Powered by CinterForge",
			number: (this.gCinter && this.gCinter.GetCurrentUCI && this.gCinter.GetCurrentUCI() ? this.gCinter.GetCurrentUCI().number : ""),
			saveIntent: "overwrite"
		});
	},
	renderCardForSave: function (card) {
		var self = this;
		return new Promise(function (resolve, reject) {
			if (!self.instacardViewer) {
				reject(new Error("Template viewer is not initialized."));
				return;
			}

			var templateUrl = self.buildTemplateSource(card);
			var artUrl = "./Assets/Images/ArtworkPlaceholder.png";
			var tempArtUrl = "";
			if (card && card.art_original) {
				tempArtUrl = URL.createObjectURL(card.art_original);
				artUrl = tempArtUrl;
			}

			self.instacardViewer.Load(templateUrl, artUrl, function (artworkImage) {
				self.instacardViewer.Render("card", artworkImage, function (jpeg_data) {
					if (tempArtUrl) {
						try { URL.revokeObjectURL(tempArtUrl); } catch (_) { }
					}
					if (!jpeg_data) {
						reject(new Error("Template save render returned no composite."));
						return;
					}
					resolve(jpeg_data);
				});
			});
		});
	},
	persistCardMetadata: async function (card) {
		if (!card || !card.metadata) return;
		if (this._saveInFlight) {
			this._savePending = true;
			return;
		}

		var saveData = this.buildSaveDataForCard(card);
		if (!saveData || !saveData.uci) {
			console.warn("[Template] save skipped: missing uci", saveData);
			return;
		}

		this._saveInFlight = true;
		this._savePending = false;

		try {
			if (this.gCinter) {
				this.gCinter.gCurrentControlCard = card;
				try { this.gCinter.gCurrentControlCardUCI = new UCI(saveData.uci); } catch (_) { }
			}
			await this.gCinter.SaveCardWithMetadataAsync(saveData, await this.renderCardForSave(card));
		} catch (e) {
			console.error("[Template] save metadata failed", e);
		} finally {
			this._saveInFlight = false;
			if (this._savePending) {
				this._savePending = false;
				this.saveCardMetadata(this.currentCard);
			}
		}
	},

	teardown: function () {
		this.unbindFolderPicker();
		if (this.collectionBrowser && typeof this.collectionBrowser.destroy === "function") {
			try { this.collectionBrowser.destroy(); } catch (_) { }
		}
		this.collectionBrowser = null;

		try {
			if (this.cardFileBrowser && typeof this.cardFileBrowser.destroy === "function") {
				this.cardFileBrowser.destroy();
			}
		} catch (_) { }
		if (this.cardFileBrowser && this.cardFileBrowser.root) {
			try { delete this.cardFileBrowser.root.__cardFileBrowser; } catch (_) { }
		}
		this.cardFileBrowser = null;
		this.cardFileBrowserHost = null;
		this.folderCountsByName = {};
		this._folderSelectionInitialized = false;

		if (this._assetArtworkBlobUrl) {
			try { URL.revokeObjectURL(this._assetArtworkBlobUrl); } catch (_) { }
			this._assetArtworkBlobUrl = null;
		}
		if (this._viewerArtworkBlobUrl) {
			try { URL.revokeObjectURL(this._viewerArtworkBlobUrl); } catch (_) { }
			this._viewerArtworkBlobUrl = null;
		}
		if (this.instacardViewer && typeof this.instacardViewer.UnloadScene === "function") {
			try { this.instacardViewer.UnloadScene(); } catch (_) { }
		}
		this.instacardViewer = null;
		this.carousel = null;

		this.currentCard = null;
		clearTimeout(this._viewerUpdateTimer);
		this._viewerUpdateTimer = 0;
	},

	HandleEvent: function (cinter, e) {
		if (!e) return false;
		if (e.type === "enter") {
			this.bindDrawerToggles();
			this.syncDrawerAriaFromClasses();
			this.bindWorkspaceHotkeys();
			this.InitializeWorkspace();
			return true;
		}
		if (e.type === "exit") {
			this.unbindWorkspaceHotkeys();
			this.teardown();
			return true;
		}
		return false;
	},

	HandleCommand: function () {
		return false;
	}
};
