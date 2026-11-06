/*
CollectionBrowser
-----------------
Workspace-agnostic dialog component for browsing card folders/files, previewing
card assets/properties, and applying a selected card back to the host workspace.
*/
(function (global) {
	"use strict";

	function defaultNoop() { }

	function defaultResolveSelectOptions(source, ctrl, values, schema) {
		var runtimeSource = global.Cinter && global.Cinter.cinteruiSources && global.Cinter.cinteruiSources[source];
		if (Array.isArray(runtimeSource)) return runtimeSource;
		var schemaSource = schema && schema.cinterui && schema.cinterui.sources && schema.cinterui.sources[source];
		if (Array.isArray(schemaSource)) return schemaSource;
		return [];
	}

	function CollectionBrowser(options) {
		this.options = Object.assign({
			workspace: "global",
			cinter: null,
			workspaceRoot: null,
			viewerServiceBase: "",
			selectors: {},
			getTemplateList: function () { return []; },
			fetchTemplateJson: null,
			buildAssetRows: function () { return []; },
			onApplyCard: defaultNoop,
			resolveSelectOptions: defaultResolveSelectOptions
		}, options || {});

		this.selectors = Object.assign({
			dialog: "#CollectionBrowser, [data-component='collection-browser']",
			openButton: "[data-collection-browser-open]",
			closeButton: "[data-collection-browser-close]",
			applyButton: "[data-collection-browser-apply]",
			folderPicker: "[data-collection-browser-folder-picker]",
			cardfileRoot: "#collection-browser-cardfile",
			templateMenu: "[data-collection-browser-template-menu]",
			controlsHost: "[data-collection-browser-controls]",
			assetsList: "[data-collection-browser-assets-list]",
			artworkPreview: "[data-collection-browser-artwork-preview]",
			jsonViewer: "[data-collection-browser-json-viewer]",
			jsonViewerClose: "[data-collection-browser-json-close]",
			jsonViewerContent: "[data-collection-browser-json-content]"
		}, this.options.selectors || {});

		this.dialog = null;
		this.openButton = null;
		this.closeButton = null;
		this.applyButton = null;
		this.jsonViewer = null;
		this.jsonViewerContent = null;
		this._boundJsonViewerOverlayClick = null;
		this._boundJsonViewerClose = null;
		this._boundOpenClick = null;
		this._boundCloseClick = null;
		this._boundApplyClick = null;
		this._boundDialogClose = null;
		this.cardFileBrowser = null;
		this.cardFileBrowserHost = null;
		this.currentCard = null;
		this._lastCardfileItems = [];
		this._assetArtworkBlobUrl = null;
		this.folderCountsByName = {};
		this._folderSelectionInitialized = false;
		this._boundFolderDropdownChange = null;
		this._boundFolderListUpdate = null;
		this._boundFolderSelectionUpdate = null;
		this._cardfileHooked = false;
		this._cardfileItemsHooked = false;
		this._selectedCardUciHint = "";
		this._selectionVersion = 0;
		this._activeSelectionVersion = 0;
		this._panelRenderRequestId = 0;
		this._activePanelRenderRequestId = 0;
		this.dataBinder = (typeof CardDataBinder === "function")
			? new CardDataBinder({ enableDeepKeyFallback: true })
			: null;

		this.panelRenderer = new PanelRenderer({
			workspace: this.options.workspace + "-browser",
			values: {},
			resolveSelectOptions: (source, ctrl, values, schema) => {
				return this.options.resolveSelectOptions(source, ctrl, values, schema);
			},
			onChange: (eventInfo) => this.onPanelValueChanged(eventInfo),
			onAction: defaultNoop
		});
	}

	/*
	---------------------------------------------------------------------------
	onPanelValueChanged
	---------------------------------------------------------------------------
	Persists panel edits back into the active card payload through CardDataBinder.
	This keeps UI control ids decoupled from payload shape while preserving
	legacy direct-id write behavior as fallback.
	*/
	CollectionBrowser.prototype.onPanelValueChanged = function (eventInfo) {
		if (!this.currentCard || !this.currentCard.metadata) {
			this.updateApplyButtonState();
			return;
		}

		if (this.dataBinder && eventInfo && eventInfo.id) {
			this.dataBinder.applyControlValue(eventInfo.id, eventInfo.value);
		} else if (eventInfo && eventInfo.id) {
			this.currentCard.metadata[eventInfo.id] = eventInfo.value;
		}

		this.updateApplyButtonState();
	};

	CollectionBrowser.prototype.bind = function () {
		this.resolveDomRefs();
		if (!this.dialog || !this.openButton || !this.closeButton) return;
		try {
			if (!this.dialog.id) this.dialog.id = "CollectionBrowser";
			this.dialog.setAttribute("data-component", "collection-browser");
		} catch (_) { }

		this.mountControlsArea();
		this.ensureJsonViewer();
		this.updateApplyButtonState();

		if (!this.openButton.__collectionBrowserBound) {
			this.openButton.__collectionBrowserBound = true;
			this._boundOpenClick = (function () { this.open(); }).bind(this);
			this.openButton.addEventListener("click", this._boundOpenClick);
		}

		if (!this.closeButton.__collectionBrowserBound) {
			this.closeButton.__collectionBrowserBound = true;
			this._boundCloseClick = (function () { this.close(); }).bind(this);
			this.closeButton.addEventListener("click", this._boundCloseClick);
		}

		if (this.applyButton && !this.applyButton.__collectionBrowserBound) {
			this.applyButton.__collectionBrowserBound = true;
			this._boundApplyClick = (function () { this.applyCurrentCard(); }).bind(this);
			this.applyButton.addEventListener("click", this._boundApplyClick);
		}

		if (!this.dialog.__collectionBrowserBound) {
			this.dialog.__collectionBrowserBound = true;
			this._boundDialogClose = (function () {
				try { this.openButton.setAttribute("aria-expanded", "false"); } catch (_) { }
			}).bind(this);
			this.dialog.addEventListener("close", this._boundDialogClose);
		}
	};

	CollectionBrowser.prototype.resolveDomRefs = function () {
		var root = this.options.workspaceRoot || document;
		this.dialog = root.querySelector(this.selectors.dialog) || document.querySelector(this.selectors.dialog);
		this.openButton = root.querySelector(this.selectors.openButton) || document.querySelector(this.selectors.openButton);
		this.closeButton = root.querySelector(this.selectors.closeButton) || document.querySelector(this.selectors.closeButton);
		this.applyButton = this.dialog ? this.dialog.querySelector(this.selectors.applyButton) : null;
	};

	CollectionBrowser.prototype.open = function () {
		if (!this.dialog) return;
		try {
			if (typeof this.dialog.showModal === "function") this.dialog.showModal();
			else this.dialog.setAttribute("open", "open");
		} catch (_) {
			this.dialog.setAttribute("open", "open");
		}
		try { if (this.openButton) this.openButton.setAttribute("aria-expanded", "true"); } catch (_) { }

		this.ensureCardFileBrowser();
		this.bindFolderPicker();
		this.hookCardfileEventsOnce();
		this.hookCardfileItemsOnce();
		if (this._lastCardfileItems && this._lastCardfileItems.length && !this.currentCard) {
			this.selectFirstFromItems(this._lastCardfileItems);
		}
	};

	CollectionBrowser.prototype.close = function () {
		if (this.dialog) {
			try { this.dialog.close(); } catch (_) { this.dialog.removeAttribute("open"); }
		}
		try { if (this.openButton) this.openButton.setAttribute("aria-expanded", "false"); } catch (_) { }
	};

	CollectionBrowser.prototype.mountControlsArea = function () {
		var menu = this.dialog ? this.dialog.querySelector(this.selectors.templateMenu) : null;
		var controls = this.dialog ? this.dialog.querySelector(this.selectors.controlsHost) : null;
		this._templateMenuHost = menu || null;
		this._controlsHost = controls || null;
		if (this._controlsHost) this.panelRenderer.setHost(this._controlsHost);
	};

	/*
	---------------------------------------------------------------------------
	ensureJsonViewer
	---------------------------------------------------------------------------
	Creates a scoped overlay inside the Collection Browser dialog that displays
	pretty-printed `json_string` payload content.
	*/
	CollectionBrowser.prototype.ensureJsonViewer = function () {
		if (!this.dialog) return;

		var existing = this.dialog.querySelector(this.selectors.jsonViewer);
		if (!existing) {
			existing = document.createElement("div");
			existing.className = "collection-browser-json-viewer";
			existing.setAttribute("data-collection-browser-json-viewer", "");
			existing.setAttribute("hidden", "hidden");

			var surface = document.createElement("div");
			surface.className = "collection-browser-json-viewer__surface";

			var header = document.createElement("header");
			header.className = "collection-browser-json-viewer__header";

			var title = document.createElement("div");
			title.className = "collection-browser-json-viewer__title";
			title.textContent = "Card JSON";

			var close = document.createElement("button");
			close.type = "button";
			close.className = "collection-browser-json-viewer__close";
			close.setAttribute("data-collection-browser-json-close", "");
			close.textContent = "Close";

			var content = document.createElement("pre");
			content.className = "collection-browser-json-viewer__content";
			content.setAttribute("data-collection-browser-json-content", "");

			header.appendChild(title);
			header.appendChild(close);
			surface.appendChild(header);
			surface.appendChild(content);
			existing.appendChild(surface);
			this.dialog.appendChild(existing);
		}

		/*
		Normalize existing viewer nodes so they always behave as a dialog overlay,
		even when authored inline in panel markup.
		*/
		existing.className = "collection-browser-json-viewer";
		existing.setAttribute("data-collection-browser-json-viewer", "");
		if (existing.parentNode !== this.dialog) this.dialog.appendChild(existing);

		var surface = existing.querySelector(".collection-browser-json-viewer__surface");
		if (surface) surface.className = "collection-browser-json-viewer__surface";

		this.jsonViewer = existing;
		this.jsonViewerContent = existing.querySelector(this.selectors.jsonViewerContent);
		if (this.jsonViewerContent) this.jsonViewerContent.className = "collection-browser-json-viewer__content";
		var closeButton = existing.querySelector(this.selectors.jsonViewerClose);

		if (this.jsonViewer && !this._boundJsonViewerOverlayClick) {
			this._boundJsonViewerOverlayClick = (function (event) {
				if (!event || !event.target) return;
				if (event.target === this.jsonViewer) this.closeJsonViewer();
			}).bind(this);
			this.jsonViewer.addEventListener("click", this._boundJsonViewerOverlayClick);
		}

		if (closeButton && !this._boundJsonViewerClose) {
			this._boundJsonViewerClose = (function () {
				this.closeJsonViewer();
			}).bind(this);
			closeButton.addEventListener("click", this._boundJsonViewerClose);
		}
	};

	CollectionBrowser.prototype.formatJsonForViewer = function (raw) {
		if (raw == null) return "";
		if (typeof raw === "string") {
			try {
				return JSON.stringify(JSON.parse(raw), null, 2);
			} catch (_) {
				return raw;
			}
		}
		try {
			return JSON.stringify(raw, null, 2);
		} catch (_) {
			return String(raw);
		}
	};

	CollectionBrowser.prototype.openJsonViewer = function (rawJson) {
		this.ensureJsonViewer();
		if (!this.jsonViewer || !this.jsonViewerContent) return;
		this.jsonViewerContent.textContent = this.formatJsonForViewer(rawJson);
		this.jsonViewer.removeAttribute("hidden");
	};

	CollectionBrowser.prototype.closeJsonViewer = function () {
		if (!this.jsonViewer) return;
		this.jsonViewer.setAttribute("hidden", "hidden");
	};

	CollectionBrowser.prototype.GetFolderDropdownHost = function () {
		var root = this.dialog || document;
		var scope = root.querySelector(this.selectors.folderPicker);
		if (!scope) return null;
		return scope.querySelector('[data-popover="dropdown"]');
	};

	CollectionBrowser.prototype.GetFolderDropdownList = function () {
		var host = this.GetFolderDropdownHost();
		return host ? host.querySelector('[data-role="list"]') : null;
	};

	CollectionBrowser.prototype.GetFolderDropdownInput = function () {
		var host = this.GetFolderDropdownHost();
		return host ? host.querySelector('[data-role="input"]') : null;
	};

	CollectionBrowser.prototype.SyncFolderTriggerLabel = function (folderName) {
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
	};

	CollectionBrowser.prototype.CreateFolderDropdownOption = function (folder, selected) {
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
		badge.className = "collection-browser-folder-count-badge";
		badge.textContent = String(itemCount);
		badge.setAttribute("aria-label", itemCountLabel);
		trailing.appendChild(badge);
		button.appendChild(trailing);

		item.appendChild(button);
		return item;
	};

	CollectionBrowser.prototype.RenderFolderDropdown = function (folders) {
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

		var selectedFolder = this.cardFileBrowser && this.cardFileBrowser.state ? this.cardFileBrowser.state.selectedFolder : "";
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
			if (shouldForceLatest && latestFolder) selectedFolder = latestFolder;
			else if (!selectedFolder || !folderArray.some(function (folder) { return folder && folder.name === selectedFolder; })) selectedFolder = latestFolder || "";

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
		if (global.CinterPopoverDropdown && global.CinterPopoverDropdown.refresh) global.CinterPopoverDropdown.refresh(host);
		return true;
	};

	CollectionBrowser.prototype.SetFolderDropdownSelection = function (folderName) {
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
		if (global.CinterPopoverDropdown && global.CinterPopoverDropdown.refresh) global.CinterPopoverDropdown.refresh(host);
		return true;
	};

	CollectionBrowser.prototype.bindFolderPicker = function () {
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
				this.dispatchQueryChange("folder-filter");
			}).bind(this);
			document.addEventListener("popover-dropdown:change", this._boundFolderDropdownChange);
		}

		if (!this._boundFolderListUpdate && this.cardFileBrowserHost) {
			this._boundFolderListUpdate = (function (event) {
				if (event && typeof event.stopPropagation === "function") event.stopPropagation();
				var folders = event.detail && Array.isArray(event.detail.folders) ? event.detail.folders : [];
				this.RenderFolderDropdown(folders);
			}).bind(this);
			this.cardFileBrowserHost.addEventListener("cardfile:folders", this._boundFolderListUpdate);
		}

		if (!this._boundFolderSelectionUpdate && this.cardFileBrowserHost) {
			this._boundFolderSelectionUpdate = (function (event) {
				if (event && typeof event.stopPropagation === "function") event.stopPropagation();
				var folderName = event.detail && event.detail.folder ? event.detail.folder : "";
				if (folderName) this.SetFolderDropdownSelection(folderName);
			}).bind(this);
			this.cardFileBrowserHost.addEventListener("cardfile:items", this._boundFolderSelectionUpdate);
		}

		if (this.cardFileBrowser && this.cardFileBrowser.state) {
			var folders = Array.isArray(this.cardFileBrowser.state.folders) ? this.cardFileBrowser.state.folders : [];
			this.RenderFolderDropdown(folders);
		}
	};

	CollectionBrowser.prototype.unbindFolderPicker = function () {
		if (this._boundFolderDropdownChange) {
			document.removeEventListener("popover-dropdown:change", this._boundFolderDropdownChange);
			this._boundFolderDropdownChange = null;
		}
		if (this._boundFolderListUpdate) {
			if (this.cardFileBrowserHost) {
				this.cardFileBrowserHost.removeEventListener("cardfile:folders", this._boundFolderListUpdate);
			}
			this._boundFolderListUpdate = null;
		}
		if (this._boundFolderSelectionUpdate) {
			if (this.cardFileBrowserHost) {
				this.cardFileBrowserHost.removeEventListener("cardfile:items", this._boundFolderSelectionUpdate);
			}
			this._boundFolderSelectionUpdate = null;
		}
	};

	CollectionBrowser.prototype.ensureCardFileBrowser = function () {
		var root = this.dialog ? this.dialog.querySelector(this.selectors.cardfileRoot) : null;
		if (!root) return;

		this.cardFileBrowserHost = root;
		if (root.__cardFileBrowser) {
			this.cardFileBrowser = root.__cardFileBrowser;
			this.cardFileBrowser.options = Object.assign({}, this.cardFileBrowser.options || {}, {
				suppressGlobalCommand: true,
				galleryQueryState: () => this.getQueryState()
			});
			this.suppressGlobalCardfileCommands();
			return;
		}
		if (typeof CardFileBrowser !== "function") return;

		var browser = new CardFileBrowser(this.options.cinter, root, {
			scope: "cards",
			suppressGlobalCommand: true,
			galleryQueryState: () => this.getQueryState()
		});
		root.__cardFileBrowser = browser;
		this.cardFileBrowser = browser;
		this.suppressGlobalCardfileCommands();
	};

	CollectionBrowser.prototype.suppressGlobalCardfileCommands = function () {
		if (!this.cardFileBrowserHost || !this.cardFileBrowserHost.querySelectorAll) return;
		var cards = this.cardFileBrowserHost.querySelectorAll('[data-cardfile-action="open"][onclick]');
		for (var i = 0; i < cards.length; i++) {
			cards[i].removeAttribute("onclick");
		}
	};

	CollectionBrowser.prototype.setCardSelectionMode = function (enabled, options) {
		this.ensureCardFileBrowser();
		if (!this.cardFileBrowser || typeof this.cardFileBrowser.setOptions !== "function") return false;
		options = options || {};
		this.cardFileBrowser.setOptions({
			selectionMode: !!enabled,
			selectionMultiple: options.selectionMultiple !== false
		});
		return true;
	};

	CollectionBrowser.prototype.getSelectedCardEntries = function () {
		if (!this.cardFileBrowser || typeof this.cardFileBrowser.getSelectedEntries !== "function") return [];
		return this.cardFileBrowser.getSelectedEntries();
	};

	CollectionBrowser.prototype.hookCardfileItemsOnce = function () {
		if (this._cardfileItemsHooked) return;
		if (!this.cardFileBrowserHost) return;
		this._cardfileItemsHooked = true;
		this.cardFileBrowserHost.addEventListener("cardfile:items", (e) => {
			if (e && typeof e.stopPropagation === "function") e.stopPropagation();
			var items = e && e.detail && Array.isArray(e.detail.items) ? e.detail.items : [];
			this._lastCardfileItems = items;
			this.suppressGlobalCardfileCommands();
			if (!this.currentCard) this.selectFirstFromItems(items);
			this.dispatchQueryChange("items");
		});
	};

	CollectionBrowser.prototype.hookCardfileEventsOnce = function () {
		if (this._cardfileHooked) return;
		if (!this.cardFileBrowserHost) return;
		this._cardfileHooked = true;
		this.cardFileBrowserHost.addEventListener("cardfile:select", (e) => {
			if (e && typeof e.stopPropagation === "function") e.stopPropagation();
			var uci = e && e.detail && e.detail.uci ? e.detail.uci : null;
			if (uci) this.onCardSelectedInBrowser(String(uci));
		});
	};

	CollectionBrowser.prototype.getQueryState = function () {
		var selectedFolder = this.cardFileBrowser && this.cardFileBrowser.state ? String(this.cardFileBrowser.state.selectedFolder || "") : "";
		var filters = [];
		if (selectedFolder) {
			filters.push({
				name: "folder",
				label: "Folder",
				field: "folder",
				operator: "in",
				values: [selectedFolder]
			});
		}
		var sort = {
			value: "date_desc",
			label: "Date",
			field: "created",
			direction: "desc"
		};
		var items = this.cardFileBrowser && this.cardFileBrowser.state && Array.isArray(this.cardFileBrowser.state.items) ? this.cardFileBrowser.state.items : this._lastCardfileItems;
		var context = this.getQueryContext(selectedFolder);
		if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.createState === "function") {
			return CardGalleryQuery.createState({
				search: "",
				filters: filters,
				sort: sort,
				items: items,
				profile: this.getGalleryProfile(),
				surface: "collection-browser",
				context: context,
				scope: "cards"
			});
		}
		return {
			search: "",
			filters: filters,
			sort: sort,
			availability: this.getQueryAvailability(filters, sort),
			profile: this.getGalleryProfile(),
			surface: "collection-browser",
			context: context,
			scope: "cards"
		};
	};

	CollectionBrowser.prototype.getQueryContext = function (selectedFolder) {
		selectedFolder = selectedFolder !== undefined ? String(selectedFolder || "") : (this.cardFileBrowser && this.cardFileBrowser.state ? String(this.cardFileBrowser.state.selectedFolder || "") : "");
		var options = this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options : {};
		return {
			scope: String(options.scope || "cards"),
			folder: selectedFolder,
			parent: String(options.parent || ""),
			container: String(options.parent || selectedFolder || "cards")
		};
	};

	CollectionBrowser.prototype.getGalleryProfile = function () {
		if (typeof CollectionProfiles === "undefined" || !CollectionProfiles || typeof CollectionProfiles.getProfile !== "function") return null;
		try {
			return CollectionProfiles.getProfile("control");
		} catch (_) {
			return null;
		}
	};

	CollectionBrowser.prototype.getQueryAvailability = function (filters, sort) {
		var items = this.cardFileBrowser && this.cardFileBrowser.state && Array.isArray(this.cardFileBrowser.state.items) ? this.cardFileBrowser.state.items : this._lastCardfileItems;
		if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getQueryFieldAvailability === "function") {
			return CardGalleryQuery.getQueryFieldAvailability(filters, sort, items);
		}
		return {};
	};

	CollectionBrowser.prototype.dispatchQueryChange = function (reason) {
		var target = this.cardFileBrowserHost || this.dialog;
		if (!target) return;
		var state = this.getQueryState();
		var resultDetail = this.getLatestGalleryResultDetail();
		if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.dispatchChange === "function") {
			CardGalleryQuery.dispatchChange(target, reason || "query", state, resultDetail);
			return;
		}
		if (typeof CustomEvent !== "function") return;
		var detail = Object.assign({
			reason: reason || "query",
			queryState: state
		}, resultDetail || {});
		try {
			target.dispatchEvent(new CustomEvent("cardgallery:query-change", {
				bubbles: true,
				detail: detail
			}));
		} catch (_) { }
		try {
			target.dispatchEvent(new CustomEvent("gallery:query-change", {
				bubbles: true,
				detail: detail
			}));
		} catch (_) { }
	};

	CollectionBrowser.prototype.getLatestGalleryResultDetail = function () {
		var browser = this.cardFileBrowser || null;
		if (!browser) return null;
		if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getLatestResultDetail === "function") {
			return CardGalleryQuery.getLatestResultDetail(browser);
		}
		var latest = typeof browser.getLatestGalleryState === "function" ? browser.getLatestGalleryState() : (browser.latestGalleryState || null);
		if (!latest) return null;
		return {
			emptyState: latest.emptyState || null,
			resultState: latest.resultState || null,
			resultStatus: latest.resultStatus || null,
			visibleCount: latest.visibleCount || 0,
			scope: latest.scope || "",
			parent: latest.parent || ""
		};
	};

	CollectionBrowser.prototype.selectFirstFromItems = function (items) {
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
	};

	CollectionBrowser.prototype.onCardSelectedInBrowser = function (uciString) {
		try {
			this._selectedCardUciHint = String(uciString || "");
			var selectionVersion = ++this._selectionVersion;
			this._activeSelectionVersion = selectionVersion;
			var uci = new UCI(uciString);
			this.loadCardFromURL(uci.getURL(this.options.viewerServiceBase), selectionVersion);
		} catch (err) {
			console.warn("[CollectionBrowser] bad uci:", uciString, err);
		}
	};

	CollectionBrowser.prototype.loadCardFromURL = function (imageUrl, selectionVersion) {
		var cinter = this.options.cinter;
		if (!cinter) return;
		var loadVersion = (typeof selectionVersion === "number") ? selectionVersion : (++this._selectionVersion);
		this._activeSelectionVersion = loadVersion;

		cinter.DownloadCard(imageUrl, null, (_cbData, _dataURL, img, file) => {
			if (loadVersion !== this._activeSelectionVersion) return;
			cinter.LoadCinterCardFromMemory(img, file, (cardData) => {
				if (loadVersion !== this._activeSelectionVersion) return;
				try { cardData.metadata = JSON.parse(cardData.json_string || "{}"); }
				catch (_) { cardData.metadata = {}; }
				this.selectCard(cardData, loadVersion);
			});
		});
	};

	CollectionBrowser.prototype.selectCard = function (cardData, selectionVersion) {
		if (typeof selectionVersion === "number") {
			if (selectionVersion < this._activeSelectionVersion) return;
			this._activeSelectionVersion = selectionVersion;
		}

		this.currentCard = cardData || null;
		this.updateApplyButtonState();

		if (!this.currentCard || !this.currentCard.metadata) {
			this.renderEmptyPanel();
			return;
		}
		if (!this.currentCard.metadata.uci && this._selectedCardUciHint) {
			this.currentCard.metadata.uci = this._selectedCardUciHint;
		}

		if (this.dataBinder) {
			this.dataBinder.setPayload(this.currentCard.metadata);
		}
		this.renderCardAssets(this.currentCard);

		var renderRequestId = ++this._panelRenderRequestId;
		this._activePanelRenderRequestId = renderRequestId;
		this.renderPanelForCard(this.currentCard, renderRequestId).catch((err) => {
			if (renderRequestId !== this._activePanelRenderRequestId) return;
			console.warn("[CollectionBrowser] renderPanelForCard failed", err);
			this.renderEmptyPanel();
		});
	};

	CollectionBrowser.prototype.renderEmptyPanel = function () {
		this.panelRenderer.setValues({});
		this.panelRenderer.setSchema({ cinterui: { panel: { sections: [] }, sources: {} } });
		this.panelRenderer.render();
		this.renderTemplateMenu(null);
		this.renderCardAssets(null);
		this.updateApplyButtonState();
	};

	CollectionBrowser.prototype.renderPanelForCard = async function (card, renderRequestId) {
		if (!card || !card.metadata) return;
		var requestId = (typeof renderRequestId === "number") ? renderRequestId : (++this._panelRenderRequestId);
		if (requestId < this._activePanelRenderRequestId) return;
		this._activePanelRenderRequestId = requestId;

		var templateId = String(card.metadata.template_name || card.metadata.template || card.metadata.template_id || card.metadata.templateId || "").trim();
		this.renderTemplateMenu(templateId);

		if (!templateId) {
			if (requestId !== this._activePanelRenderRequestId || card !== this.currentCard) return;
			this.panelRenderer.setSchema({ cinterui: { panel: { sections: [] }, sources: {} } });
			this.panelRenderer.render();
			return;
		}

		if (typeof this.options.fetchTemplateJson !== "function") {
			if (requestId !== this._activePanelRenderRequestId || card !== this.currentCard) return;
			this.panelRenderer.setSchema({ cinterui: { panel: { sections: [] }, sources: {} } });
			this.panelRenderer.render();
			return;
		}

		var templateJson = await this.options.fetchTemplateJson(templateId);
		if (requestId !== this._activePanelRenderRequestId || card !== this.currentCard) return;
		/*
		Build UI-facing control values through binder so nested/aliased payload
		fields can populate panel controls without workspace-specific glue code.
		*/
		var resolvedValues = this.buildPanelValuesForTemplate(templateJson, card.metadata);
		if (this.dataBinder) {
			this.dataBinder.setPayload(card.metadata);
			this.dataBinder.setSchema(templateJson);
			var binderValues = this.dataBinder.getUIValues();
			this.panelRenderer.setValues(Object.assign({}, binderValues, resolvedValues));
		} else {
			this.panelRenderer.setValues(resolvedValues);
		}
		this.panelRenderer.hydrateDefaults(templateJson);
		this.panelRenderer.setSchema(templateJson);
		this.panelRenderer.render();
		this.hydrateRenderedControlsFromPayload(card.metadata);
	};

	CollectionBrowser.prototype.getValueByPath = function (obj, pathLike) {
		var raw = String(pathLike || "").trim();
		if (!raw) return undefined;
		var parts = raw.split(".").filter(function (part) { return !!part; });
		if (!parts.length) return undefined;

		var cursor = obj;
		for (var i = 0; i < parts.length; i++) {
			if (cursor == null) return undefined;
			cursor = cursor[parts[i]];
		}
		return cursor;
	};

	CollectionBrowser.prototype.buildPanelValuesForTemplate = function (templateJson, payload) {
		var values = {};
		var sections = ((((templateJson || {}).cinterui || {}).panel || {}).sections) || [];
		for (var s = 0; s < sections.length; s++) {
			var controls = sections[s] && Array.isArray(sections[s].controls) ? sections[s].controls : [];
			for (var c = 0; c < controls.length; c++) {
				var ctrl = controls[c] || {};
				var controlId = String(ctrl.id || "").trim();
				if (!controlId) continue;

				var labelText = String(ctrl.label || "").trim();
				var resolved = undefined;

				if (ctrl.bind && typeof ctrl.bind === "string") {
					resolved = this.getValueByPath(payload, ctrl.bind);
				} else if (ctrl.bind && typeof ctrl.bind === "object" && ctrl.bind.path) {
					resolved = this.getValueByPath(payload, ctrl.bind.path);
				}

				if (resolved === undefined) {
					resolved = this.resolvePayloadValueForControl(payload, controlId, labelText);
				}
				if (resolved === undefined && this.dataBinder && typeof this.dataBinder.resolveValueForControlId === "function") {
					resolved = this.dataBinder.resolveValueForControlId(controlId, ctrl);
					if (resolved === undefined && labelText) {
						resolved = this.dataBinder.resolveValueForControlId(labelText, ctrl);
					}
				}

				if (resolved !== undefined) values[controlId] = resolved;
			}
		}
		return values;
	};

	/*
	---------------------------------------------------------------------------
	hydrateRenderedControlsFromPayload
	---------------------------------------------------------------------------
	Post-render safety pass that applies payload values directly into rendered
	controls. This provides resilient population even when schema bind metadata
	is partial or inconsistent across template generations.
	*/
	CollectionBrowser.prototype.hydrateRenderedControlsFromPayload = function (payload) {
		if (!this._controlsHost || !payload) return;

		var fields = this._controlsHost.querySelectorAll("input, textarea, select");
		for (var i = 0; i < fields.length; i++) {
			var field = fields[i];
			if (!field) continue;

			var controlId = String(field.id || field.name || "").trim();
			if (!controlId) continue;

			var group = field.closest ? field.closest(".form-group") : null;
			var labelNode = group ? group.querySelector("label") : null;
			var labelText = labelNode && labelNode.textContent ? labelNode.textContent.trim() : "";

			var resolved = this.resolvePayloadValueForControl(payload, controlId, labelText);
			if (resolved === undefined && this.dataBinder && typeof this.dataBinder.resolveValueForControlId === "function") {
				resolved = this.dataBinder.resolveValueForControlId(controlId);
				if (resolved === undefined && labelText) {
					resolved = this.dataBinder.resolveValueForControlId(labelText);
				}
			}

			if (resolved === undefined || resolved === null) continue;

			if (field.type === "checkbox") {
				field.checked = (resolved === true || resolved === "1" || resolved === 1 || resolved === "true");
			} else if (field.type !== "file") {
				field.value = String(resolved);
			}

			if (this.panelRenderer && this.panelRenderer.values) {
				this.panelRenderer.values[controlId] = (field.type === "checkbox")
					? (field.checked ? "1" : "0")
					: field.value;
			}

			if (field.type === "range") {
				var output = field.parentElement ? field.parentElement.querySelector(".output-value") : null;
				if (output) output.textContent = field.value;
			}
		}
	};

	CollectionBrowser.prototype.normalizeFieldKey = function (text) {
		return String(text || "")
			.trim()
			.toLowerCase()
			.replace(/\s+/g, "_")
			.replace(/-/g, "_");
	};

	CollectionBrowser.prototype.tryPayloadAliases = function (payload, aliases) {
		if (!payload || !aliases || !aliases.length) return undefined;

		var payloadKeys = Object.keys(payload);
		for (var i = 0; i < aliases.length; i++) {
			var alias = String(aliases[i] || "").trim();
			if (!alias) continue;

			var underscore = alias.replace(/-/g, "_");
			var hyphen = alias.replace(/_/g, "-");

			if (Object.prototype.hasOwnProperty.call(payload, alias)) return payload[alias];
			if (Object.prototype.hasOwnProperty.call(payload, underscore)) return payload[underscore];
			if (Object.prototype.hasOwnProperty.call(payload, hyphen)) return payload[hyphen];

			var aliasLower = alias.toLowerCase();
			for (var k = 0; k < payloadKeys.length; k++) {
				if (String(payloadKeys[k]).toLowerCase() === aliasLower) return payload[payloadKeys[k]];
			}
		}

		return undefined;
	};

	/*
	Direct field-key aliases for common card payload -> panel control mappings.
	This guarantees important controls populate even without complete bind metadata.
	*/
	CollectionBrowser.prototype.getControlAliasMap = function () {
		return {
			title: ["title", "card_title", "meta_title", "prompt_title", "name"],
			prompt: ["prompt", "prompt_text", "text_prompt", "positive_prompt"],
			avoid_prompt: ["avoid_prompt", "avoid_text", "negative_prompt", "negative"],
			negative_prompt: ["negative_prompt", "negative", "avoid_text", "avoid_prompt"],
			model: ["model", "model_id", "model_name", "model_preset", "type"],
			model_id: ["model_id", "model", "model_name"],
			steps: ["steps", "steps_amount", "step_count", "sampler_steps"],
			steps_amount: ["steps_amount", "steps", "step_count", "sampler_steps"],
			match: ["match", "match_amount", "cfg", "cfg_scale", "guidance_scale"],
			match_amount: ["match_amount", "match", "cfg", "cfg_scale", "guidance_scale"],
			cfg: ["cfg", "cfg_scale", "guidance_scale", "match_amount"],
			seed: ["seed", "seed_value", "random_seed"],
			seed_value: ["seed_value", "seed", "random_seed"],
			width: ["width", "image_width", "gen_width"],
			height: ["height", "image_height", "gen_height"],
			style: ["style", "style_name", "style_preset", "style_description"],
			style_name: ["style_name", "style", "style_preset"],
			template: ["template", "template_name", "template_id", "templateId"],
			template_name: ["template_name", "template", "template_id", "templateId"],
			source_image_strength: ["source_image_strength", "image_strength", "controlnet_image_strength"],
			uci: ["uci", "UCI", "card_uci", "id"]
		};
	};

	CollectionBrowser.prototype.resolvePayloadValueForControl = function (payload, controlId, labelText) {
		if (!payload) return undefined;

		var normalizedControlId = this.normalizeFieldKey(controlId);
		var normalizedLabel = this.normalizeFieldKey(labelText);
		var aliasMap = this.getControlAliasMap();

		var aliases = [];
		aliases.push(controlId);
		aliases.push(normalizedControlId);
		if (labelText) aliases.push(labelText);
		if (normalizedLabel) aliases.push(normalizedLabel);

		if (aliasMap[normalizedControlId]) {
			for (var i = 0; i < aliasMap[normalizedControlId].length; i++) aliases.push(aliasMap[normalizedControlId][i]);
		}
		if (normalizedLabel && aliasMap[normalizedLabel]) {
			for (var j = 0; j < aliasMap[normalizedLabel].length; j++) aliases.push(aliasMap[normalizedLabel][j]);
		}
		var resolved = this.tryPayloadAliases(payload, aliases);
		if (resolved !== undefined) return resolved;

		/*
		Field-intent fallback for template controls whose ids/labels differ from
		payload keys but still clearly communicate intent.
		*/
		var hint = (normalizedControlId + " " + normalizedLabel).trim();
		var has = function (key) { return Object.prototype.hasOwnProperty.call(payload, key); };

		if (hint.indexOf("title") >= 0) {
			if (has("card_title")) return payload.card_title;
			if (has("title")) return payload.title;
		}
		if (hint.indexOf("prompt") >= 0) {
			if (has("prompt_text")) return payload.prompt_text;
			if (has("prompt")) return payload.prompt;
		}
		if (hint.indexOf("avoid") >= 0 || hint.indexOf("negative") >= 0) {
			if (has("avoid_text")) return payload.avoid_text;
			if (has("avoid_prompt")) return payload.avoid_prompt;
			if (has("negative_prompt")) return payload.negative_prompt;
			if (has("negative")) return payload.negative;
		}
		if (hint.indexOf("step") >= 0) {
			if (has("steps_amount")) return payload.steps_amount;
			if (has("steps")) return payload.steps;
		}
		if (hint.indexOf("match") >= 0 || hint.indexOf("cfg") >= 0 || hint.indexOf("guidance") >= 0) {
			if (has("match_amount")) return payload.match_amount;
			if (has("cfg")) return payload.cfg;
			if (has("guidance_scale")) return payload.guidance_scale;
		}
		if (hint.indexOf("seed") >= 0) {
			if (has("seed_value")) return payload.seed_value;
			if (has("seed")) return payload.seed;
		}

		return undefined;
	};

	CollectionBrowser.prototype.renderTemplateMenu = function (currentTemplateId) {
		var host = this._templateMenuHost;
		if (!host) return;
		host.innerHTML = "";

		var label = document.createElement("label");
		label.className = "collection-browser-template-label";
		label.textContent = "Template";

		var select = document.createElement("select");
		select.className = "style-select collection-browser-template-select";

		var templates = this.options.getTemplateList();
		for (var i = 0; i < templates.length; i++) {
			var entry = templates[i];
			var templateValue = (entry && typeof entry === "object")
				? String(entry.templateName || entry.id || entry.name || entry.label || "")
				: String(entry || "");
			if (!templateValue) continue;

			var option = document.createElement("option");
			option.value = templateValue;
			option.textContent = (entry && typeof entry === "object")
				? String(entry.label || entry.name || templateValue)
				: templateValue;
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
		});

		host.appendChild(label);
		host.appendChild(select);
	};

	CollectionBrowser.prototype.renderCardAssets = function (card) {
		var root = this.dialog || document;
		var list = root.querySelector(this.selectors.assetsList);
		var preview = root.querySelector(this.selectors.artworkPreview);
		if (!list) return;

		list.innerHTML = "";
		if (this._assetArtworkBlobUrl) {
			try { URL.revokeObjectURL(this._assetArtworkBlobUrl); } catch (_) { }
			this._assetArtworkBlobUrl = null;
		}
		if (preview) {
			preview.removeAttribute("src");
			preview.setAttribute("hidden", "hidden");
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
			preview.removeAttribute("hidden");
		}

		var rows = this.options.buildAssetRows(card);
		if (!Array.isArray(rows)) rows = [];
		var hasJsonRow = rows.some(function (row) {
			return row && row.name === "json_string";
		});
		/*
		Ensure JSON viewer access stays available even if a workspace row-builder
		omits json_string from its exposed-asset list.
		*/
		if (!hasJsonRow) {
			var fallbackJson = card && card.json_string ? card.json_string : "";
			if (!fallbackJson && card && card.metadata) {
				try { fallbackJson = JSON.stringify(card.metadata, null, 2); }
				catch (_) { fallbackJson = ""; }
			}
			if (fallbackJson) {
				rows.unshift({
					name: "json_string",
					detail: (typeof fallbackJson === "string") ? (fallbackJson.length + " chars") : "",
					__jsonPayload: fallbackJson
				});
			}
		}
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

			var name = null;
			if (row && row.name === "json_string") {
				name = document.createElement("button");
				name.type = "button";
				name.className = "template-asset-list__name collection-browser-json-trigger";
				name.textContent = row.name;
				name.addEventListener("click", () => {
					var payload = row && row.__jsonPayload ? row.__jsonPayload : (card ? card.json_string : "");
					if (!payload && card && card.metadata) {
						try { payload = JSON.stringify(card.metadata, null, 2); }
						catch (_) { payload = ""; }
					}
					this.openJsonViewer(payload || "");
				});
			} else {
				name = document.createElement("span");
				name.className = "template-asset-list__name";
				name.textContent = row.name;
			}

			var detail = document.createElement("span");
			detail.className = "template-asset-list__detail";
			detail.textContent = row.detail || "";

			item.appendChild(name);
			item.appendChild(detail);
			list.appendChild(item);
		}
	};

	CollectionBrowser.prototype.updateApplyButtonState = function () {
		if (!this.applyButton && this.dialog) this.applyButton = this.dialog.querySelector(this.selectors.applyButton);
		if (!this.applyButton) return;
		this.applyButton.disabled = !this.currentCard;
	};

	CollectionBrowser.prototype.applyCurrentCard = async function () {
		if (!this.currentCard) return;
		// An asset-assignment callback may be asynchronous and may reject a
		// selection. Keep the browser open until the operation succeeds.
		try {
			var applied = await this.options.onApplyCard(this.currentCard);
			if (applied !== false) this.close();
		} catch (error) {
			console.error("[CollectionBrowser] apply failed", error);
		}
	};

	CollectionBrowser.prototype.destroy = function () {
		this.unbindFolderPicker();
		this.closeJsonViewer();
		try {
			if (this.openButton && this._boundOpenClick) {
				this.openButton.removeEventListener("click", this._boundOpenClick);
			}
		} catch (_) { }
		try {
			if (this.closeButton && this._boundCloseClick) {
				this.closeButton.removeEventListener("click", this._boundCloseClick);
			}
		} catch (_) { }
		try {
			if (this.applyButton && this._boundApplyClick) {
				this.applyButton.removeEventListener("click", this._boundApplyClick);
			}
		} catch (_) { }
		try {
			if (this.dialog && this._boundDialogClose) {
				this.dialog.removeEventListener("close", this._boundDialogClose);
			}
		} catch (_) { }
		try { if (this.openButton) delete this.openButton.__collectionBrowserBound; } catch (_) { }
		try { if (this.closeButton) delete this.closeButton.__collectionBrowserBound; } catch (_) { }
		try { if (this.applyButton) delete this.applyButton.__collectionBrowserBound; } catch (_) { }
		try { if (this.dialog) delete this.dialog.__collectionBrowserBound; } catch (_) { }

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
		this.currentCard = null;

		if (this._assetArtworkBlobUrl) {
			try { URL.revokeObjectURL(this._assetArtworkBlobUrl); } catch (_) { }
			this._assetArtworkBlobUrl = null;
		}
		this.jsonViewer = null;
		this.jsonViewerContent = null;
		this._boundJsonViewerOverlayClick = null;
		this._boundJsonViewerClose = null;
		this._boundOpenClick = null;
		this._boundCloseClick = null;
		this._boundApplyClick = null;
		this._boundDialogClose = null;
		this.dialog = null;
		this.openButton = null;
		this.closeButton = null;
		this.applyButton = null;
	};

	global.CollectionBrowser = CollectionBrowser;
})(typeof window !== "undefined" ? window : this);
