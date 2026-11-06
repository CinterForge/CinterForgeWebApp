/*

ViewARWorkspace - Class that governs the ViewAR Workspace.

*/
ViewARWorkspace = function () {
};

ViewARWorkspace.prototype = {

	constructor: ViewARWorkspace,

	init: function (cinter, properties, callback) {
		this.properties = properties || {};
		this.gCinter = cinter;
		this.cardFileSelector = "#viewar-cardfile";
		this.folderPickerSelector = "[data-viewar-folder-picker]";
		this.cardFileBrowser = null;
		this.cardFileBrowserHost = null;
		this.serviceHost = (window.location && window.location.hostname) ? window.location.hostname : "127.0.0.1";
		this.viewerServiceBase = "http://" + this.serviceHost + ":8082";
		this._boundFolderDropdownChange = null;
		this._boundFolderListUpdate = null;
		this._boundFolderSelectionUpdate = null;
		this._boundSourceModeClick = null;
		this._sourceModeSelector = null;
		this.folderCountsByName = {};
		if (typeof callback === "function") callback();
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
		// Keep trigger copy in sync with the currently selected folder and item count.
		var host = this.GetFolderDropdownHost();
		if (!host) return;
		var trigger = host.querySelector('[data-role="trigger"]');
		if (!trigger) return;
		var labelWrap = trigger.querySelector('[data-slot="label"]');
		var primary = trigger.querySelector('[data-slot="label-primary"]');
		var meta = trigger.querySelector('[data-slot="label-meta"]');

		if (primary) {
			primary.textContent = folderName || "Folders";
		}

		var count = this.folderCountsByName && folderName ? this.folderCountsByName[folderName] : null;
		var metaText = "";
		if (isFinite(count)) {
			metaText = count === 1 ? "1 card" : (count + " cards");
		}

		if (!meta && labelWrap && metaText) {
			meta = document.createElement("span");
			meta.setAttribute("data-slot", "label-meta");
			labelWrap.appendChild(meta);
		}
		if (meta) {
			if (metaText) {
				meta.textContent = metaText;
			} else {
				meta.remove();
			}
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
		badge.className = "viewar-folder-count-badge";
		badge.textContent = String(itemCount);
		badge.setAttribute("aria-label", itemCountLabel);
		trailing.appendChild(badge);
		button.appendChild(trailing);

		item.appendChild(button);
		return item;
	},
	RenderFolderDropdown: function (folders) {
		// Rebuild the dropdown options from cardfile folder payloads.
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
		// Newest folders first; fallback to name for deterministic ordering.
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
		} else {
			if (!selectedFolder || !folderArray.some(function (folder) { return folder && folder.name === selectedFolder; })) {
				selectedFolder = folderArray[0].name || "";
			}
			for (var i = 0; i < folderArray.length; i++) {
				var folder = folderArray[i];
				if (!folder || !folder.name) continue;
				groupList.appendChild(this.CreateFolderDropdownOption(folder, folder.name === selectedFolder));
			}
			input.value = selectedFolder;
		}

		list.appendChild(group);
		if (selectedFolder) {
			this.SetFolderDropdownSelection(selectedFolder);
			this.SyncFolderTriggerLabel(selectedFolder);
		}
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
				// Ignore events from other dropdown instances, but allow child targets.
				if (!host || !event || !event.target || (event.target !== host && !host.contains(event.target))) return;
				var folderName = event.detail && event.detail.value ? event.detail.value : "";
				if (!folderName || folderName === "__loading") return;
				if (this.cardFileBrowser && typeof this.cardFileBrowser.selectFolder === "function") {
					this.cardFileBrowser.selectFolder(folderName);
				}
			}).bind(this);
			document.addEventListener("popover-dropdown:change", this._boundFolderDropdownChange);
		}

		if (!this._boundFolderListUpdate) {
			this._boundFolderListUpdate = (function (event) {
				if (!this.cardFileBrowserHost) return;
				// Consume folder updates only from this workspace's cardfile instance.
				if (!event || !event.target || event.target !== this.cardFileBrowserHost) return;
				var folders = event.detail && Array.isArray(event.detail.folders) ? event.detail.folders : [];
				this.RenderFolderDropdown(folders);
			}).bind(this);
			document.addEventListener("cardfile:folders", this._boundFolderListUpdate);
		}

		if (!this._boundFolderSelectionUpdate) {
			this._boundFolderSelectionUpdate = (function (event) {
				if (!this.cardFileBrowserHost) return;
				// Selection events come from cardfile: keep dropdown state mirrored.
				if (!event || !event.target || event.target !== this.cardFileBrowserHost) return;
				var folderName = event.detail && event.detail.folder ? event.detail.folder : "";
				if (folderName) this.SetFolderDropdownSelection(folderName);
			}).bind(this);
			document.addEventListener("cardfile:items", this._boundFolderSelectionUpdate);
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
	bindSourceModeToggle: function () {
		var selector = document.querySelector("[data-viewar-source-selector]");
		if (!selector) return;

		if (this._sourceModeSelector && this._boundSourceModeClick && this._sourceModeSelector !== selector) {
			this._sourceModeSelector.removeEventListener("click", this._boundSourceModeClick);
		}
		if (this._sourceModeSelector === selector && this._boundSourceModeClick) return;

		this._boundSourceModeClick = (function (event) {
			if (!event || !event.target || !event.target.closest) return;
			var button = event.target.closest("[data-viewar-source-mode]");
			if (!button || !selector.contains(button)) return;
			var mode = button.getAttribute("data-viewar-source-mode");
			if (!mode) return;

			var buttons = selector.querySelectorAll("[data-viewar-source-mode]");
			for (var i = 0; i < buttons.length; i++) {
				var isActive = buttons[i] === button;
				buttons[i].classList.toggle("is-active", isActive);
				buttons[i].setAttribute("aria-pressed", isActive ? "true" : "false");
			}

			selector.setAttribute("data-viewar-source-active", mode);
			var ws = document.getElementById("viewar-wrapper");
			if (ws) ws.setAttribute("data-viewar-source-active", mode);
		}).bind(this);

		selector.addEventListener("click", this._boundSourceModeClick);
		this._sourceModeSelector = selector;
	},
	unbindSourceModeToggle: function () {
		if (this._sourceModeSelector && this._boundSourceModeClick) {
			this._sourceModeSelector.removeEventListener("click", this._boundSourceModeClick);
		}
		this._boundSourceModeClick = null;
		this._sourceModeSelector = null;
	},
	setupCardFileBrowser: function () {
		try {
			var host = (this.cardFileSelector && document.querySelector(this.cardFileSelector)) || document.querySelector("[data-cardfile]");
			if (!host) {
				console.warn("ViewAR: CardFile container not found");
				return;
			}
			if (host.__cardFileBrowser) {
				this.cardFileBrowser = host.__cardFileBrowser;
				this.cardFileBrowserHost = host;
				try { this.cardFileBrowser.refresh(); } catch (_) { }
				if (this.cardFileBrowser.state && Array.isArray(this.cardFileBrowser.state.folders)) {
					this.RenderFolderDropdown(this.cardFileBrowser.state.folders);
				}
				return;
			}
			if (typeof CardFileBrowser !== "function") {
				console.warn("ViewAR: CardFileBrowser is unavailable");
				return;
			}

			var opts = {
				baseUrls: [this.viewerServiceBase],
				imageBase: this.viewerServiceBase,
				scope: host.dataset.cardfileScope || "cards"
			};

			this.cardFileBrowser = new CardFileBrowser(this.gCinter, host, opts);
			host.__cardFileBrowser = this.cardFileBrowser;
			this.cardFileBrowserHost = host;
			if (this.cardFileBrowser.state && Array.isArray(this.cardFileBrowser.state.folders)) {
				this.RenderFolderDropdown(this.cardFileBrowser.state.folders);
			}
		} catch (err) {
			console.warn("ViewAR: failed to initialize CardFileBrowser", err);
		}
	},

	teardownWorkspace: function () {
		try {
			if (this.cardFileBrowser && typeof this.cardFileBrowser.destroy === "function") {
				this.cardFileBrowser.destroy();
			}
		} catch (_) { }
		if (this.cardFileBrowserHost) {
			try { delete this.cardFileBrowserHost.__cardFileBrowser; } catch (_) { }
		}
		this.cardFileBrowser = null;
		this.cardFileBrowserHost = null;
		this.unbindFolderPicker();
		this.unbindSourceModeToggle();
	},

	showSelectedCardInViewer: function (cardEl) {
		// TODO(ViewAR-3D): replace image preview path with interactive 3D scene wiring.
		if (!cardEl || !this.gCinter || typeof this.gCinter.buildCardImageUrl !== "function") {
			return false;
		}
		var url = this.gCinter.buildCardImageUrl(cardEl);
		if (!url) {
			return false;
		}
		var image = document.querySelector("[data-viewar-output-image]");
		if (!image) {
			return false;
		}
		image.src = url;
		image.classList.remove("visually-hidden");
		return false;
	},

	// Drawer toggles for left, right, and sheet regions.
	// Uses class toggles + CSS transitions for smooth open/close.
	setDrawerOpenState: function (ws, drawer, cls, open) {
		if (!ws || !drawer || !cls) return;
		if (open) ws.classList.remove(cls);
		else ws.classList.add(cls);
		try { drawer.setAttribute('aria-hidden', open ? 'false' : 'true'); } catch (_) { }
	},
	drawerClassForSide: function (side) {
		if (side === 'right') return 'ws--no-right';
		if (side === 'sheet') return 'ws--no-sheet';
		return 'ws--no-left';
	},
	drawerIdForSide: function (side) {
		if (side === 'right') return 'right-drawer';
		if (side === 'sheet') return 'bottom-sheet';
		return 'left-drawer';
	},
	/*
	DRAWER LOOKUP CANONICALIZATION (ViewAR):
	- Use drawer/sheet ids as primary lookup (`left-drawer/right-drawer/bottom-sheet`).
	- Drawer/sheet-first lookup is canonical in this resolver.
	WHY:
	ViewAR is a special sheet-style workspace and uses mixed drawer + sheet regions.
	*/
	drawerSelectorForSide: function (side) {
		if (side === 'right') return '#right-drawer, .right-drawer, [data-drawer="right"], [data-drawer-id="right-drawer"]';
		if (side === 'sheet') return '#bottom-sheet, .ws-viewar__sheet, .bottom-drawer, [data-drawer="bottom"], [data-drawer="sheet"], [data-drawer-id="bottom-sheet"]';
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
		var fallbackId = this.drawerIdForSide(side);
		drawer = document.getElementById(fallbackId);
		if (drawer) return drawer;
		var selector = this.drawerSelectorForSide(side);
		if (!selector) return null;
		if (ws && ws.querySelector) {
			drawer = ws.querySelector(selector);
			if (drawer) return drawer;
		}
		return document.querySelector(selector);
	},
	toggleDrawerBySide: function (ws, side, explicitDrawerId) {
		if (!ws) return;
		var drawer = this.getDrawerElement(ws, side, explicitDrawerId);
		if (!drawer) return;
		var cls = this.drawerClassForSide(side);
		var willOpen = ws.classList.contains(cls);
		this.setDrawerOpenState(ws, drawer, cls, willOpen);
		this.syncDrawerAriaFromClasses();
	},
	bindDrawerToggles: function () {
		var ws = document.getElementById('viewar-wrapper');
		if (!ws) return;
		var self = this;

		var buttons = ws.querySelectorAll('[data-toggle]');
		if (!buttons || !buttons.length) return;

		buttons.forEach(function (btn) {
			if (btn.__viewarToggleBound) return;
			btn.__viewarToggleBound = true;

			btn.addEventListener('click', function (e) {
				try { e.preventDefault(); } catch (_) { }
				var side = btn.getAttribute('data-toggle') || 'left';
				var drawerId = btn.getAttribute('data-controls-drawer') || btn.getAttribute('aria-controls') || self.drawerIdForSide(side);
				self.toggleDrawerBySide(ws, side, drawerId);
			});
		});

		// Delegated fallback keeps toggle behavior resilient if buttons are re-rendered.
		if (!ws.__viewarToggleDelegatedBound) {
			ws.__viewarToggleDelegatedBound = true;
			ws.addEventListener('click', function (e) {
				if (!e || !e.target) return;
				var target = e.target.nodeType === 1 ? e.target : e.target.parentElement;
				if (!target) return;
				var btn = target.closest('[data-toggle]');
				if (!btn || !ws.contains(btn)) return;
				if (btn.__viewarToggleBound) return;
				try { e.preventDefault(); } catch (_) { }
				var side = btn.getAttribute('data-toggle') || 'left';
				var drawerId = btn.getAttribute('data-controls-drawer') || btn.getAttribute('aria-controls') || self.drawerIdForSide(side);
				self.toggleDrawerBySide(ws, side, drawerId);
			});
		}

		if (!ws.__viewarOutsideCloseBound) {
			ws.__viewarOutsideCloseBound = true;
			ws.addEventListener('click', function (e) {
				if (!e || !e.target) return;
				var target = e.target.nodeType === 1 ? e.target : e.target.parentElement;
				if (!target) return;
				var leftClosed = ws.classList.contains('ws--no-left');
				var rightClosed = ws.classList.contains('ws--no-right');
				var sheetClosed = ws.classList.contains('ws--no-sheet');
				if (leftClosed && rightClosed && sheetClosed) return;
				if (target.closest(self.drawerSelectorForSide('left')) || target.closest(self.drawerSelectorForSide('right')) || target.closest(self.drawerSelectorForSide('sheet'))) return;
				if (target.closest('[data-toggle="left"]') || target.closest('[data-toggle="right"]') || target.closest('[data-toggle="sheet"]')) return;

				// Clicking on canvas/background closes any open drawers.
				if (!leftClosed) {
					var leftDrawer = self.getDrawerElement(ws, 'left');
					if (leftDrawer) self.setDrawerOpenState(ws, leftDrawer, 'ws--no-left', false);
				}
				if (!rightClosed) {
					var rightDrawer = self.getDrawerElement(ws, 'right');
					if (rightDrawer) self.setDrawerOpenState(ws, rightDrawer, 'ws--no-right', false);
				}
				if (!sheetClosed) {
					var sheetDrawer = self.getDrawerElement(ws, 'sheet');
					if (sheetDrawer) self.setDrawerOpenState(ws, sheetDrawer, 'ws--no-sheet', false);
				}
				try { self.syncDrawerAriaFromClasses(); } catch (_) { }
			});
		}
	},

	syncDrawerAriaFromClasses: function () {
		var ws = document.getElementById('viewar-wrapper');
		if (!ws) return;
		var leftClosed = ws.classList.contains('ws--no-left');
		var rightClosed = ws.classList.contains('ws--no-right');
		var sheetClosed = ws.classList.contains('ws--no-sheet');

		var leftBtns = ws.querySelectorAll('[data-toggle="left"]');
		var rightBtns = ws.querySelectorAll('[data-toggle="right"]');
		var sheetBtns = ws.querySelectorAll('[data-toggle="sheet"]');
		var leftDrawer = this.getDrawerElement(ws, 'left');
		var rightDrawer = this.getDrawerElement(ws, 'right');
		var sheetDrawer = this.getDrawerElement(ws, 'sheet');

		try {
			if (leftBtns && leftBtns.length) {
				leftBtns.forEach(function (btn) {
					btn.setAttribute('aria-expanded', leftClosed ? 'false' : 'true');
				});
			}
		} catch (_) { }
		try {
			if (rightBtns && rightBtns.length) {
				rightBtns.forEach(function (btn) {
					btn.setAttribute('aria-expanded', rightClosed ? 'false' : 'true');
				});
			}
		} catch (_) { }
		try {
			if (sheetBtns && sheetBtns.length) {
				sheetBtns.forEach(function (btn) {
					btn.setAttribute('aria-expanded', sheetClosed ? 'false' : 'true');
				});
			}
		} catch (_) { }
		try { if (leftDrawer) leftDrawer.setAttribute('aria-hidden', leftClosed ? 'true' : 'false'); } catch (_) { }
		try { if (rightDrawer) rightDrawer.setAttribute('aria-hidden', rightClosed ? 'true' : 'false'); } catch (_) { }
		try { if (sheetDrawer) sheetDrawer.setAttribute('aria-hidden', sheetClosed ? 'true' : 'false'); } catch (_) { }
	},

	FillOptions: function () {
		this.gCinter.ShowHTML();
		this.bindDrawerToggles();
		this.syncDrawerAriaFromClasses();
		this.bindFolderPicker();
		this.bindSourceModeToggle();
		this.setupCardFileBrowser();
	},

	HandleEvent: function (cinter, e) {
		if (!e) return false;
		if (e.type === "enter") {
			this.FillOptions();
		} else if (e.type === "exit") {
			this.teardownWorkspace();
		}
		return false;
	},

	HandleCommand: function (commandDict) {
		if (commandDict && (commandDict.name === "cardfile-card" || (commandDict.dataset && commandDict.dataset.cardfileAction === "open"))) {
			return this.showSelectedCardInViewer(commandDict);
		}
		console.log("ViewARWorkspace HandleCommand", commandDict && commandDict.value);
		return false;
	}

};
