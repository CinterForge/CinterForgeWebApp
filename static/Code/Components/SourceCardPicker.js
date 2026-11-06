(function (global) {
	"use strict";

	function noop() { }

	function createSpriteIcon(name) {
		var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("class", "icon");
		svg.setAttribute("aria-hidden", "true");
		svg.setAttribute("focusable", "false");
		var use = document.createElementNS("http://www.w3.org/2000/svg", "use");
		use.setAttribute("href", "#icon-" + String(name || "").toLowerCase());
		use.setAttributeNS("http://www.w3.org/1999/xlink", "href", "#icon-" + String(name || "").toLowerCase());
		svg.appendChild(use);
		return svg;
	}

	function SourceCardPicker(options) {
		this.options = Object.assign({
			workspace: "forge",
			cinter: null,
			workspaceRoot: null,
			initialScope: "control",
			closeAnimationMs: 0,
			allowMetadataItems: false,
			onScopeChange: null,
			onBeforeScopeChange: null,
			onSelectionChange: null,
			onApplySelected: noop,
			selectors: {}
		}, options || {});

		this.selectors = Object.assign({
			dialog: "#ForgeSourceCardPicker, [data-component='source-card-picker']",
			openButton: "[data-source-card-picker-open]",
			closeButton: "[data-source-card-picker-close]",
			applyButton: "[data-source-card-picker-apply]",
			clearButton: "[data-source-card-picker-clear]",
			count: "[data-source-card-picker-count]",
			cardfileRoot: "#source-card-picker-cardfile",
			scopeButton: "[data-source-card-picker-scope]",
			sourceFilterButton: "[data-source-card-picker-source-filter]",
			folderFilterSelect: "[data-source-card-picker-folder-filter]",
			filterBar: "[data-source-card-picker-filter-bar]",
			filterGroup: "[data-source-card-picker-filter-group]",
			sortSelect: "[data-source-card-picker-sort]",
			sortDirectionButton: "[data-source-card-picker-sort-direction]",
			searchInput: "[data-source-card-picker-search-input]",
			searchClearButton: "[data-source-card-picker-search-clear]",
			selectedList: "[data-source-card-picker-selected-list]"
		}, this.options.selectors || {});

		this.dialog = null;
		this.openButtons = [];
		this.closeButton = null;
		this.applyButton = null;
		this.clearButton = null;
		this.countEl = null;
		this.cardFileBrowser = null;
		this.cardFileBrowserHost = null;
		this.selectedList = null;
		this.currentScope = String(this.options.initialScope || "control");
		this.sourceFilter = "source";
		this.folderFilter = "all";
		this.sortKey = "created";
		this.sortDirection = "desc";
		this.searchQuery = "";
		this.searchAdapter = (typeof LocalGallerySearchAdapter === "function") ? new LocalGallerySearchAdapter() : null;
		this.searchControl = null;
		this.sortControl = null;
		this.selectedEntries = Object.create(null);
		this._boundOpenClick = null;
		this._boundCloseClick = null;
		this._boundApplyClick = null;
		this._boundClearClick = null;
		this._boundDialogClose = null;
		this._boundScopeClick = null;
		this._boundSourceFilterClick = null;
		this._boundFolderFilterChange = null;
		this._boundSortChange = null;
		this._boundSortDirectionClick = null;
		this._boundSearchInput = null;
		this._boundSearchOpenClick = null;
		this._boundSearchClearClick = null;
		this._boundSearchFocusOut = null;
		this._boundCardfileFolders = null;
		this._boundCardfileRendered = null;
		this._boundCardfileItems = null;
		this._boundSelectionChange = null;
		this._cardfileEventsBound = false;
	}

	SourceCardPicker.prototype.bind = function () {
		this.resolveDomRefs();
		if (!this.dialog) return;

		this.bindOpenButtons();
		this.bindDialogButtons();
		this.bindScopeButtons();
		this.bindFilterControls();
		this.bindSortControls();
		this.updateScopeButtons();
		this.updateFilterControls();
		this.updateSortControls();
		this.syncSelectionState();
	};

	SourceCardPicker.prototype.resolveDomRefs = function () {
		var root = this.options.workspaceRoot || document;
		this.dialog = document.querySelector(this.selectors.dialog);
		this.openButtons = Array.prototype.slice.call(root.querySelectorAll(this.selectors.openButton));
		this.closeButton = this.dialog ? this.dialog.querySelector(this.selectors.closeButton) : null;
		this.applyButton = this.dialog ? this.dialog.querySelector(this.selectors.applyButton) : null;
		this.clearButton = this.dialog ? this.dialog.querySelector(this.selectors.clearButton) : null;
		this.countEl = this.dialog ? this.dialog.querySelector(this.selectors.count) : null;
		this.selectedList = this.dialog ? this.dialog.querySelector(this.selectors.selectedList) : null;
		this.cardFileBrowserHost = this.dialog ? this.dialog.querySelector(this.selectors.cardfileRoot) : null;
	};

	SourceCardPicker.prototype.bindOpenButtons = function () {
		if (!this._boundOpenClick) {
			this._boundOpenClick = (function (event) {
				try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
				this.open();
				return false;
			}).bind(this);
		}
		for (var i = 0; i < this.openButtons.length; i++) {
			var button = this.openButtons[i];
			if (!button || button.__sourceCardPickerBound) continue;
			button.__sourceCardPickerBound = true;
			button.addEventListener("click", this._boundOpenClick);
		}
	};

	SourceCardPicker.prototype.bindDialogButtons = function () {
		if (this.closeButton && !this.closeButton.__sourceCardPickerBound) {
			this.closeButton.__sourceCardPickerBound = true;
			this._boundCloseClick = (function () { this.close(); }).bind(this);
			this.closeButton.addEventListener("click", this._boundCloseClick);
		}

		if (this.applyButton && !this.applyButton.__sourceCardPickerBound) {
			this.applyButton.__sourceCardPickerBound = true;
			this._boundApplyClick = (function () { this.applySelected(); }).bind(this);
			this.applyButton.addEventListener("click", this._boundApplyClick);
		}

		if (this.clearButton && !this.clearButton.__sourceCardPickerBound) {
			this.clearButton.__sourceCardPickerBound = true;
			this._boundClearClick = (function () { this.clearSelection(); }).bind(this);
			this.clearButton.addEventListener("click", this._boundClearClick);
		}

		if (!this.dialog.__sourceCardPickerBound) {
			this.dialog.__sourceCardPickerBound = true;
			this._boundDialogClose = (function () {
				this.updateOpenButtonState(false);
			}).bind(this);
			this.dialog.addEventListener("close", this._boundDialogClose);
		}
	};

	SourceCardPicker.prototype.bindScopeButtons = function () {
		if (!this.dialog || this._boundScopeClick) return;
		this._boundScopeClick = (function (event) {
			var target = event && event.target && event.target.closest ? event.target.closest(this.selectors.scopeButton) : null;
			if (!target || !this.dialog.contains(target)) return;
			try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
			this.setScope(target.getAttribute("data-source-card-picker-scope") || "control");
		}).bind(this);
		this.dialog.addEventListener("click", this._boundScopeClick);
	};

	SourceCardPicker.prototype.bindFilterControls = function () {
		if (!this.dialog) return;
		if (!this._boundSourceFilterClick) {
			this._boundSourceFilterClick = (function (event) {
				var target = event && event.target && event.target.closest ? event.target.closest(this.selectors.sourceFilterButton) : null;
				if (!target || !this.dialog.contains(target)) return;
				try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
				this.setSourceFilter(target.getAttribute("data-source-card-picker-source-filter") || "source");
			}).bind(this);
			this.dialog.addEventListener("click", this._boundSourceFilterClick);
		}
		var folderFilter = this.dialog.querySelector(this.selectors.folderFilterSelect);
		if (folderFilter && !folderFilter.__sourceCardPickerBound) {
			folderFilter.__sourceCardPickerBound = true;
			this._boundFolderFilterChange = (function (event) {
				this.setFolderFilter((event && event.target && event.target.value) || "all");
			}).bind(this);
			folderFilter.addEventListener("change", this._boundFolderFilterChange);
		}
	};

	SourceCardPicker.prototype.bindSortControls = function () {
		if (!this.dialog) return;
		var sortSelect = this.dialog.querySelector(this.selectors.sortSelect);
		var directionButton = this.dialog.querySelector(this.selectors.sortDirectionButton);
		var searchInput = this.dialog.querySelector(this.selectors.searchInput);
		var searchRoot = searchInput && searchInput.closest ? searchInput.closest("[data-source-card-picker-search]") : null;
		var searchClearButton = searchRoot ? searchRoot.querySelector(this.selectors.searchClearButton) : null;
		if (searchInput) this.searchQuery = String(searchInput.value || "").trim();
		if (sortSelect && typeof CardGallerySortControl === "function") {
			if (!this.sortControl) {
				this.sortControl = new CardGallerySortControl({
					select: sortSelect,
					directionButton: directionButton,
					value: this.sortKey,
					direction: this.sortDirection,
					onChange: (state) => {
						this.sortKey = String(state.value || "created");
						this.sortDirection = state.direction === "asc" ? "asc" : "desc";
						this.updateSortControls();
						this.applyBrowserTransforms("sort");
					}
				});
				this.sortControl.bind();
			}
		} else if (sortSelect && !sortSelect.__sourceCardPickerBound) {
			sortSelect.__sourceCardPickerBound = true;
			this._boundSortChange = (function (event) {
				this.sortKey = String((event && event.target && event.target.value) || "created");
				this.applyBrowserTransforms("sort");
			}).bind(this);
			sortSelect.addEventListener("change", this._boundSortChange);
		}
		if (!this.sortControl && directionButton && !directionButton.__sourceCardPickerBound) {
			directionButton.__sourceCardPickerBound = true;
			this._boundSortDirectionClick = (function (event) {
				try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
				this.sortDirection = this.sortDirection === "asc" ? "desc" : "asc";
				this.updateSortControls();
				this.applyBrowserTransforms("sort");
			}).bind(this);
			directionButton.addEventListener("click", this._boundSortDirectionClick);
		}
		if (searchInput && searchRoot && typeof CardGallerySearchControl === "function") {
			if (!this.searchControl) {
				this.searchControl = new CardGallerySearchControl({
					root: this.dialog,
					searchRoot: searchRoot,
					input: searchInput,
					clearButton: searchClearButton,
					collapseOnBlur: true,
					onInput: (query) => {
						this.searchQuery = query;
						this.applyBrowserTransforms("search-input");
					},
					onClear: () => {
						this.searchQuery = "";
						this.applyBrowserTransforms("search-clear");
					}
				});
				this.searchControl.bind();
			}
		} else if (searchInput && !searchInput.__sourceCardPickerBound) {
			searchInput.__sourceCardPickerBound = true;
			this._boundSearchInput = (function (event) {
				this.searchQuery = String((event && event.target && event.target.value) || "").trim();
				this.updateSearchControlState();
				this.applyBrowserTransforms("search-input");
			}).bind(this);
			searchInput.addEventListener("input", this._boundSearchInput);
		}
		if (!this.searchControl && searchRoot && !searchRoot.__sourceCardPickerBound) {
			searchRoot.__sourceCardPickerBound = true;
			this._boundSearchOpenClick = (function (event) {
				try {
					if (event) event.stopPropagation();
					searchRoot.classList.add("is-open");
					searchInput.focus();
				} catch (_) { }
			}).bind(this);
			searchRoot.addEventListener("click", this._boundSearchOpenClick);
		}
		if (!this.searchControl && searchRoot && !searchRoot.__sourceCardPickerFocusOutBound) {
			searchRoot.__sourceCardPickerFocusOutBound = true;
			this._boundSearchFocusOut = (function () {
				window.setTimeout((function () {
					this.updateSearchControlState({ collapse: true });
				}).bind(this), 0);
			}).bind(this);
			searchRoot.addEventListener("focusout", this._boundSearchFocusOut);
		}
		if (!this.searchControl && searchClearButton && !searchClearButton.__sourceCardPickerBound) {
			searchClearButton.__sourceCardPickerBound = true;
			this._boundSearchClearClick = (function (event) {
				try {
					event.preventDefault();
					event.stopPropagation();
				} catch (_) { }
				searchInput.value = "";
				this.searchQuery = "";
				this.updateSearchControlState({ collapseIfEmpty: true });
				this.applyBrowserTransforms("search-clear");
			}).bind(this);
			searchClearButton.addEventListener("click", this._boundSearchClearClick);
		}
		this.updateSearchControlState();
	};

	SourceCardPicker.prototype.updateSearchControlState = function (opts) {
		if (!this.dialog) return;
		var searchInput = this.dialog.querySelector(this.selectors.searchInput);
		var searchRoot = searchInput && searchInput.closest ? searchInput.closest("[data-source-card-picker-search]") : null;
		if (!searchInput || !searchRoot) return;
		var hasValue = String(searchInput.value || "").trim().length > 0;
		searchRoot.classList.toggle("has-value", hasValue);
		if (opts && (opts.collapse || opts.collapseIfEmpty) && document.activeElement !== searchInput) searchRoot.classList.remove("is-open");
	};

	SourceCardPicker.prototype.open = function () {
		if (!this.dialog) this.resolveDomRefs();
		if (!this.dialog) return;

		try {
			if (typeof this.dialog.showModal === "function") this.dialog.showModal();
			else this.dialog.setAttribute("open", "open");
		} catch (_) {
			this.dialog.setAttribute("open", "open");
		}
		if (Number(this.options.closeAnimationMs || 0) > 0) this.playDialogAnimation("dollyIn", "ease-in");

		this.updateOpenButtonState(true);
		this.ensureCardFileBrowser();
		this.bindCardfileEvents();
		this.updateScopeButtons();
		this.syncSelectionState();
	};

	SourceCardPicker.prototype.close = function () {
		if (!this.dialog) return;
		var closeMs = Number(this.options.closeAnimationMs || 0);
		if (closeMs > 0 && this.dialog.open && !this.dialog.__sourceCardPickerClosing) {
			this.dialog.__sourceCardPickerClosing = true;
			this.dialog.classList.add("is-closing");
			this.playDialogAnimation("dollyOut", "ease-out", closeMs);
			var self = this;
			window.setTimeout(function () {
				self.dialog.__sourceCardPickerClosing = false;
				self.dialog.classList.remove("is-closing");
				try { self.dialog.close(); } catch (_) { self.dialog.removeAttribute("open"); }
				self.updateOpenButtonState(false);
			}, closeMs);
			return;
		}
		try { this.dialog.close(); } catch (_) { this.dialog.removeAttribute("open"); }
		this.updateOpenButtonState(false);
	};

	SourceCardPicker.prototype.playDialogAnimation = function (name, easing, durationMs) {
		var target = this.dialog;
		if (!target || !name) return;
		target.setAttribute("data-animation", name);
		target.setAttribute("data-anim-ease", easing || "ease-in-out");
		if (durationMs != null) target.setAttribute("data-anim-duration", String(durationMs));
		target.style.animationTimingFunction = easing || "ease-in-out";
		var bridge = null;
		try {
			if (global.Cinter && global.Cinter.Animation && typeof global.Cinter.Animation.play === "function") bridge = global.Cinter.Animation;
			else if (global.__AnimationManager && typeof global.__AnimationManager.play === "function") bridge = global.__AnimationManager;
		} catch (_) { }
		if (bridge) {
			try {
				bridge.play(target, name, { durationMs: durationMs || 240, iter: 1, allowEssential: true });
				return;
			} catch (_) { }
		}
		target.style.animationName = "none";
		void target.offsetWidth;
		target.style.animationName = name;
	};

	SourceCardPicker.prototype.updateOpenButtonState = function (expanded) {
		for (var i = 0; i < this.openButtons.length; i++) {
			try { this.openButtons[i].setAttribute("aria-expanded", expanded ? "true" : "false"); } catch (_) { }
		}
	};

	SourceCardPicker.prototype.ensureCardFileBrowser = function () {
		if (!this.cardFileBrowserHost || typeof CardFileBrowser !== "function") return;

		if (this.cardFileBrowserHost.__sourceCardPickerBrowser) {
			this.cardFileBrowser = this.cardFileBrowserHost.__sourceCardPickerBrowser;
			this.cardFileBrowser.setOptions({
				scope: this.currentScope,
				selectionMode: true,
				selectionMultiple: true,
				folderFilter: (folder) => this.filterBrowserFolder(folder),
				itemFilter: (item, folderName) => this.filterBrowserItem(item, folderName),
				itemSort: (a, b, folderName) => this.sortBrowserItems(a, b, folderName),
				itemGroupLabel: (item, folderName) => this.getBrowserItemGroupLabel(item, folderName),
				galleryTitleLabel: (folderName, browser) => this.getBrowserGalleryTitle(folderName, browser),
				galleryQueryState: () => this.getQueryState(),
				allFolderContentsMode: this.shouldLoadAllControlFolders(),
				allowMetadataItems: this.options.allowMetadataItems === true,
				suppressGlobalCommand: true
			});
			return;
		}

		this.cardFileBrowser = new CardFileBrowser(this.options.cinter || global.Cinter, this.cardFileBrowserHost, {
			scope: this.currentScope,
			selectionMode: true,
			selectionMultiple: true,
			folderFilter: (folder) => this.filterBrowserFolder(folder),
			itemFilter: (item, folderName) => this.filterBrowserItem(item, folderName),
			itemSort: (a, b, folderName) => this.sortBrowserItems(a, b, folderName),
			itemGroupLabel: (item, folderName) => this.getBrowserItemGroupLabel(item, folderName),
			galleryTitleLabel: (folderName, browser) => this.getBrowserGalleryTitle(folderName, browser),
			galleryQueryState: () => this.getQueryState(),
			allFolderContentsMode: this.shouldLoadAllControlFolders(),
			allowMetadataItems: this.options.allowMetadataItems === true,
			suppressGlobalCommand: true
		});
		this.cardFileBrowserHost.__sourceCardPickerBrowser = this.cardFileBrowser;
	};

	SourceCardPicker.prototype.bindCardfileEvents = function () {
		if (this._cardfileEventsBound || !this.cardFileBrowserHost) return;
		this._cardfileEventsBound = true;

		this._boundCardfileRendered = (function (event) {
			if (event && typeof event.stopPropagation === "function") event.stopPropagation();
			this.syncSelectionState();
		}).bind(this);
		this.cardFileBrowserHost.addEventListener("cardfile:rendered", this._boundCardfileRendered);

		this._boundCardfileItems = (function (event) {
			if (event && typeof event.stopPropagation === "function") event.stopPropagation();
			this.syncSelectionState();
		}).bind(this);
		this.cardFileBrowserHost.addEventListener("cardfile:items", this._boundCardfileItems);

		this._boundSelectionChange = (function (event) {
			if (event && typeof event.stopPropagation === "function") event.stopPropagation();
			this.syncSelectionState();
		}).bind(this);
		this.cardFileBrowserHost.addEventListener("cardfile:selectionchange", this._boundSelectionChange);

		this._boundCardfileFolders = (function (event) {
			if (event && typeof event.stopPropagation === "function") event.stopPropagation();
			var folders = event && event.detail && Array.isArray(event.detail.folders) ? event.detail.folders : [];
			this.updateFolderFilterOptions(folders);
		}).bind(this);
		this.cardFileBrowserHost.addEventListener("cardfile:folders", this._boundCardfileFolders);
	};

	SourceCardPicker.prototype.setScope = function (scope) {
		var nextScope = String(scope || "control").trim() || "control";
		if (nextScope === "source") nextScope = this.sourceFilter || "source";
		if (nextScope === this.currentScope && this.cardFileBrowser) return;
		if (typeof this.options.onBeforeScopeChange === "function" && this.options.onBeforeScopeChange(nextScope, this.currentScope, this) === false) {
			this.updateScopeButtons();
			return;
		}
		this.currentScope = nextScope;
		if (this.cardFileBrowser && typeof this.cardFileBrowser.setOptions === "function") {
			this.cardFileBrowser.setOptions({
				scope: this.currentScope,
				allFolderContentsMode: this.shouldLoadAllControlFolders(),
				itemGroupLabel: (item, folderName) => this.getBrowserItemGroupLabel(item, folderName),
				galleryTitleLabel: (folderName, browser) => this.getBrowserGalleryTitle(folderName, browser),
				galleryQueryState: () => this.getQueryState()
			});
		}
		this.updateScopeButtons();
		this.updateFilterControls();
		this.syncSelectionState();
		this.dispatchQueryChange("scope");
		if (typeof this.options.onScopeChange === "function") this.options.onScopeChange(this.currentScope, this);
	};

	SourceCardPicker.prototype.setSourceFilter = function (scope) {
		this.sourceFilter = String(scope || "source").trim() || "source";
		this.setScope(this.sourceFilter);
	};

	SourceCardPicker.prototype.setFolderFilter = function (filter) {
		this.folderFilter = String(filter || "all").trim() || "all";
		this.updateFilterControls();
		this.applyBrowserTransforms("folder-filter");
	};

	SourceCardPicker.prototype.applyBrowserTransforms = function (reason) {
		if (!this.cardFileBrowser || typeof this.cardFileBrowser.setOptions !== "function") return;
		this.cardFileBrowser.setOptions({
			folderFilter: (folder) => this.filterBrowserFolder(folder),
			itemFilter: (item, folderName) => this.filterBrowserItem(item, folderName),
			itemSort: (a, b, folderName) => this.sortBrowserItems(a, b, folderName),
			itemGroupLabel: (item, folderName) => this.getBrowserItemGroupLabel(item, folderName),
			galleryTitleLabel: (folderName, browser) => this.getBrowserGalleryTitle(folderName, browser),
			galleryQueryState: () => this.getQueryState(),
			allFolderContentsMode: this.shouldLoadAllControlFolders()
		});
		this.dispatchQueryChange(reason || "query");
	};

	SourceCardPicker.prototype.filterBrowserFolder = function (folder) {
		if (this.isSourceScope(this.currentScope)) return true;
		var filter = String(this.folderFilter || "all");
		if (filter === "all") return true;
		return String(folder && folder.name || "") === filter;
	};

	SourceCardPicker.prototype.filterBrowserItem = function (item, folderName) {
		if (!this.searchQuery || !this.searchQuery.trim()) return true;
		if (this.searchAdapter && typeof this.searchAdapter.matchItem === "function") {
			return this.searchAdapter.matchItem(item, { query: this.searchQuery }, this.getGalleryProfile(), folderName || (item && item.folder));
		}
		return this.getItemName(item).toLowerCase().indexOf(this.searchQuery.toLowerCase()) >= 0;
	};

	SourceCardPicker.prototype.compareBrowserSearchResults = function (a, b, folderName) {
		if (!this.searchQuery || !this.searchQuery.trim()) return 0;
		if (this.searchAdapter && typeof this.searchAdapter.compareItems === "function") {
			return this.searchAdapter.compareItems(a, b, { query: this.searchQuery }, this.getGalleryProfile(), folderName);
		}
		return 0;
	};

	SourceCardPicker.prototype.getQueryState = function () {
		var filters = [
			{
				name: "scope",
				label: "Scope",
				field: "scope",
				operator: "in",
				values: [this.currentScope || "control"]
			}
		];
		if (!this.isSourceScope(this.currentScope) && String(this.folderFilter || "all") !== "all") {
			filters.push({
				name: "folder",
				label: "Folder",
				field: "folder",
				operator: "in",
				values: [this.folderFilter]
			});
		}
		if (this.isSourceScope(this.currentScope)) {
			filters.push({
				name: "sourceType",
				label: "Source Type",
				field: "scope",
				operator: "in",
				values: [this.sourceFilter || this.currentScope || "source"]
			});
		}
		var sort = {
			value: this.sortKey || "created",
			label: this.getSortLabel(this.sortKey),
			field: this.getSortField(this.sortKey),
			direction: this.sortDirection === "asc" ? "asc" : "desc"
		};
		var items = this.cardFileBrowser && this.cardFileBrowser.state && Array.isArray(this.cardFileBrowser.state.items) ? this.cardFileBrowser.state.items : [];
		var context = this.getQueryContext();
		if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.createState === "function") {
			return CardGalleryQuery.createState({
				search: this.searchQuery || "",
				filters: filters,
				sort: sort,
				items: items,
				profile: this.getGalleryProfile(),
				surface: "source-card-picker",
				context: context,
				scope: this.currentScope || "control"
			});
		}
		return {
			search: this.searchQuery || "",
			filters: filters,
			sort: sort,
			availability: this.getQueryAvailability(filters),
			profile: this.getGalleryProfile(),
			surface: "source-card-picker",
			context: context,
			scope: this.currentScope || "control"
		};
	};

	SourceCardPicker.prototype.getQueryContext = function () {
		var scope = String(this.currentScope || "control");
		var folder = !this.isSourceScope(scope) && String(this.folderFilter || "all") !== "all" ? String(this.folderFilter || "") : "";
		var sourceType = this.isSourceScope(scope) ? String(this.sourceFilter || scope || "source") : "";
		var parent = this.cardFileBrowser && this.cardFileBrowser.options ? String(this.cardFileBrowser.options.parent || "") : "";
		return {
			scope: scope,
			folder: folder,
			parent: parent,
			container: sourceType || folder || parent || scope,
			sourceType: sourceType,
			folderFilter: String(this.folderFilter || "all")
		};
	};

	SourceCardPicker.prototype.getGalleryProfile = function () {
		if (typeof CollectionProfiles === "undefined" || !CollectionProfiles || typeof CollectionProfiles.getProfile !== "function") return null;
		var scope = String(this.currentScope || "control").trim();
		var key = this.isSourceScope(scope) ? (this.sourceFilter || scope || "source") : "control";
		try {
			return CollectionProfiles.getProfile(key);
		} catch (_) {
			return null;
		}
	};

	SourceCardPicker.prototype.getSortField = function (sortKey) {
		var key = String(sortKey || "created");
		if (key === "name") return "name";
		if (key === "type") return "type";
		if (key === "size") return "size";
		return "created";
	};

	SourceCardPicker.prototype.getSortLabel = function (sortKey) {
		var key = String(sortKey || "created");
		if (key === "name") return "Name";
		if (key === "type") return "Type";
		if (key === "size") return "Size";
		return "Date";
	};

	SourceCardPicker.prototype.getQueryAvailability = function (filters) {
		var items = this.cardFileBrowser && this.cardFileBrowser.state && Array.isArray(this.cardFileBrowser.state.items) ? this.cardFileBrowser.state.items : [];
		var sort = { field: this.getSortField(this.sortKey) };
		if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getQueryFieldAvailability === "function") {
			return CardGalleryQuery.getQueryFieldAvailability(filters, sort, items);
		}
		return {};
	};

	SourceCardPicker.prototype.dispatchQueryChange = function (reason) {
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

	SourceCardPicker.prototype.getLatestGalleryResultDetail = function () {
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

	SourceCardPicker.prototype.shouldLoadAllControlFolders = function () {
		return !this.isSourceScope(this.currentScope) && String(this.folderFilter || "all") === "all";
	};

	SourceCardPicker.prototype.getBrowserItemGroupLabel = function (item, folderName) {
		if (!this.shouldLoadAllControlFolders()) return "";
		var key = this.getFolderDateKey(item && (item.folder || item.name || item.created) ? item : folderName);
		return this.formatDateKeyLabel(key);
	};

	SourceCardPicker.prototype.getBrowserGalleryTitle = function (folderName, browser) {
		if (folderName) return "";
		var folders = [];
		if (browser && typeof browser.getVisibleFolders === "function") folders = browser.getVisibleFolders();
		else if (browser && browser.state && Array.isArray(browser.state.folders)) folders = browser.state.folders;
		var gameLabels = {
			magic: "Magic Cards",
			pokemon: "Pokémon Cards",
			yugioh: "Yu-Gi-Oh! Cards"
		};
		if (gameLabels[this.currentScope]) return gameLabels[this.currentScope];
		var rootLabel = this.getSharedRootFolderLabel(folders);
		if (rootLabel) return rootLabel;
		if (this.isSourceScope(this.currentScope)) return "Source Cards";
		return "Control Cards";
	};

	SourceCardPicker.prototype.getSharedRootFolderLabel = function (folders) {
		folders = Array.isArray(folders) ? folders : [];
		for (var i = 0; i < folders.length; i++) {
			var folder = folders[i] || {};
			var candidates = [
				folder.root,
				folder.profile,
				folder.profileName,
				folder.publisherName,
				folder.parent,
				folder.path,
				folder.name,
				folder.displayName
			];
			for (var c = 0; c < candidates.length; c++) {
				var label = this.extractRootFolderLabel(candidates[c]);
				if (label) return label;
			}
		}
		return "";
	};

	SourceCardPicker.prototype.extractRootFolderLabel = function (value) {
		var text = String(value || "").trim();
		if (!text) return "";
		var parenMatch = /(^|\/)([^\/]+?\([^)]+\))(?=\/|$)/.exec(text);
		if (parenMatch && parenMatch[2]) return parenMatch[2];
		var parts = text.replace(/\\/g, "/").split("/").filter(Boolean);
		for (var i = 0; i < parts.length; i++) {
			var part = String(parts[i] || "").trim();
			if (!part || /^(cards|control|control cards|source|source cards|crtl|ctrl|srci|srct|src3|srca|srcv|srcf)$/i.test(part)) continue;
			if (/^[12][0-9]{3}[01][0-9][0-3][0-9]$/.test(part)) continue;
			if (/^[12][0-9]{3}-[01][0-9]-[0-3][0-9]$/.test(part)) continue;
			return part;
		}
		return "";
	};

	SourceCardPicker.prototype.sortBrowserItems = function (a, b, folderName) {
		var searchResult = this.compareBrowserSearchResults(a, b, folderName);
		if (searchResult) return searchResult;

		var direction = this.sortDirection === "asc" ? 1 : -1;
		var key = String(this.sortKey || "created");
		var result = 0;
		if (key === "name") {
			result = this.getItemName(a).localeCompare(this.getItemName(b));
		} else if (key === "type") {
			result = this.getItemType(a, folderName).localeCompare(this.getItemType(b, folderName)) || this.getItemName(a).localeCompare(this.getItemName(b));
		} else if (key === "size") {
			result = this.getItemSize(a) - this.getItemSize(b);
		} else {
			result = this.getItemTime(a, folderName) - this.getItemTime(b, folderName);
		}
		if (result === 0) result = this.getItemName(a).localeCompare(this.getItemName(b));
		return result * direction;
	};

	SourceCardPicker.prototype.getItemName = function (item) {
		return String((item && (item.name || item.file || item.uci)) || "");
	};

	SourceCardPicker.prototype.getItemSize = function (item) {
		var size = Number(item && item.size);
		return isFinite(size) ? size : 0;
	};

	SourceCardPicker.prototype.getItemType = function (item, folderName) {
		var candidates = [
			item && item.type,
			item && item.kind,
			item && item.scope,
			folderName,
			item && item.folder,
			item && item.name
		];
		for (var i = 0; i < candidates.length; i++) {
			var type = this.extractTypeKey(candidates[i]);
			if (type) return type;
		}
		return "";
	};

	SourceCardPicker.prototype.extractTypeKey = function (value) {
		var text = String(value || "").toUpperCase();
		var scopeTypes = {
			CONTROL: "CRTL",
			"CONTROL-CARDS": "CRTL",
			SOURCE: "SRC",
			"SOURCE-IMAGE": "SRCI",
			"SOURCE-TEXT": "SRCT",
			"SOURCE-3D": "SRC3",
			"SOURCE-AUDIO": "SRCA",
			"SOURCE-VIDEO": "SRCV",
			"SOURCE-FILE": "SRCF"
		};
		var normalized = text.replace(/[_\s]+/g, "-");
		if (scopeTypes[normalized]) return scopeTypes[normalized];
		var match = /(CRTL|CONV|SRC3|SRCA|SRCF|SRCI|SRCT|SRCV|SCRC)/.exec(text);
		return match ? match[1] : "";
	};

	SourceCardPicker.prototype.getItemTime = function (item, folderName) {
		var explicit = Date.parse(item && (item.created || item.modified || item.updated));
		if (isFinite(explicit)) return explicit;
		var dateText = [
			item && item.date,
			item && item.folder,
			folderName,
			item && item.name
		].join(" ");
		var match = /([12][0-9]{3})([01][0-9])([0-3][0-9])/.exec(String(dateText || ""));
		if (!match) return 0;
		var parsed = Date.parse(match[1] + "-" + match[2] + "-" + match[3] + "T00:00:00");
		return isFinite(parsed) ? parsed : 0;
	};

	SourceCardPicker.prototype.getFolderDateKey = function (folder) {
		var dateText = "";
		if (folder && typeof folder === "object") {
			dateText = [
				folder.name,
				folder.folder,
				folder.path,
				folder.created,
				folder.modified
			].join(" ");
		} else {
			dateText = String(folder || "");
		}
		var match = /([12][0-9]{3})([01][0-9])([0-3][0-9])/.exec(String(dateText || ""));
		if (match) return match[1] + match[2] + match[3];
		var parsed = Date.parse(dateText);
		if (!isFinite(parsed)) return "";
		var date = new Date(parsed);
		var month = String(date.getMonth() + 1);
		var day = String(date.getDate());
		if (month.length < 2) month = "0" + month;
		if (day.length < 2) day = "0" + day;
		return String(date.getFullYear()) + month + day;
	};

	SourceCardPicker.prototype.formatDateKeyLabel = function (key) {
		key = String(key || "");
		if (!/^[12][0-9]{3}[01][0-9][0-3][0-9]$/.test(key)) return "";
		return key.slice(0, 4) + "-" + key.slice(4, 6) + "-" + key.slice(6, 8);
	};

	SourceCardPicker.prototype.updateScopeButtons = function () {
		if (!this.dialog) return;
		var buttons = this.dialog.querySelectorAll(this.selectors.scopeButton);
		for (var i = 0; i < buttons.length; i++) {
			var scope = String(buttons[i].getAttribute("data-source-card-picker-scope") || "");
			var selected = scope === this.currentScope || (scope === "source" && this.isSourceScope(this.currentScope));
			buttons[i].setAttribute("aria-pressed", selected ? "true" : "false");
			buttons[i].classList.toggle("is-active", selected);
		}
	};

	SourceCardPicker.prototype.updateFilterControls = function () {
		if (!this.dialog) return;
		var mode = this.isSourceScope(this.currentScope) ? "source" : "control";
		var filterBar = this.dialog.querySelector(this.selectors.filterBar);
		if (filterBar) filterBar.setAttribute("data-filter-mode", mode);
		var groups = this.dialog.querySelectorAll(this.selectors.filterGroup);
		for (var i = 0; i < groups.length; i++) {
			var groupName = String(groups[i].getAttribute("data-source-card-picker-filter-group") || "");
			if (groupName === mode) groups[i].removeAttribute("hidden");
			else groups[i].setAttribute("hidden", "hidden");
		}
		var sourceButtons = this.dialog.querySelectorAll(this.selectors.sourceFilterButton);
		for (var s = 0; s < sourceButtons.length; s++) {
			var sourceScope = String(sourceButtons[s].getAttribute("data-source-card-picker-source-filter") || "source");
			var sourceSelected = sourceScope === this.sourceFilter || (sourceScope === "source" && this.currentScope === "source");
			sourceButtons[s].setAttribute("aria-pressed", sourceSelected ? "true" : "false");
			sourceButtons[s].classList.toggle("is-active", sourceSelected);
		}
		var folderFilter = this.dialog.querySelector(this.selectors.folderFilterSelect);
		if (folderFilter) folderFilter.value = this.folderFilter || "all";
	};

	SourceCardPicker.prototype.updateFolderFilterOptions = function (folders) {
		if (!this.dialog) return;
		var select = this.dialog.querySelector(this.selectors.folderFilterSelect);
		if (!select) return;
		folders = Array.isArray(folders) ? folders.slice() : [];
		folders.sort((a, b) => {
			var aKey = this.getFolderDateKey(a);
			var bKey = this.getFolderDateKey(b);
			if (aKey !== bKey) return bKey.localeCompare(aKey);
			return String(b && b.name || "").localeCompare(String(a && a.name || ""));
		});
		var current = this.folderFilter || "all";
		select.innerHTML = "";
		var all = document.createElement("option");
		all.value = "all";
		all.textContent = "All";
		select.appendChild(all);
		for (var i = 0; i < folders.length; i++) {
			var folder = folders[i];
			var name = String(folder && folder.name || "").trim();
			if (!name) continue;
			var option = document.createElement("option");
			option.value = name;
			option.textContent = this.formatDateKeyLabel(this.getFolderDateKey(folder)) || name;
			select.appendChild(option);
		}
		var hasCurrent = current === "all";
		for (var o = 0; o < select.options.length; o++) {
			if (select.options[o].value === current) {
				hasCurrent = true;
				break;
			}
		}
		if (!hasCurrent) current = "all";
		this.folderFilter = current;
		select.value = current;
	};

	SourceCardPicker.prototype.updateSortControls = function () {
		if (!this.dialog) return;
		var sortSelect = this.dialog.querySelector(this.selectors.sortSelect);
		var directionButton = this.dialog.querySelector(this.selectors.sortDirectionButton);
		if (sortSelect) sortSelect.value = this.sortKey;
		if (this.sortControl) {
			this.sortControl.value = this.sortKey;
			this.sortControl.direction = this.sortDirection === "asc" ? "asc" : "desc";
			this.sortControl.update();
		}
		if (directionButton) {
			var isAsc = this.sortDirection === "asc";
			directionButton.setAttribute("data-sort-direction", isAsc ? "asc" : "desc");
			directionButton.setAttribute("aria-label", isAsc ? "Sort ascending" : "Sort descending");
			directionButton.setAttribute("title", isAsc ? "Sort ascending" : "Sort descending");
		}
	};

	SourceCardPicker.prototype.isSourceScope = function (scope) {
		return String(scope || "").toLowerCase().indexOf("source") === 0;
	};

	SourceCardPicker.prototype.getSelectionKeyForEntry = function (entry) {
		if (this.cardFileBrowser && typeof this.cardFileBrowser.getSelectionKeyForEntry === "function") {
			return this.cardFileBrowser.getSelectionKeyForEntry(entry);
		}
		if (!entry) return "";
		return [
			String(entry.scope || ""),
			String(entry.parent || ""),
			String(entry.folder || ""),
			String(entry.file || entry.uci || "")
		].join("|");
	};

	SourceCardPicker.prototype.entryFromCard = function (card) {
		if (!card || !card.getAttribute) return null;
		var image = card.querySelector ? card.querySelector("img") : null;
		var file = String(card.getAttribute("data-cardfile-file") || card.getAttribute("data-cardInfo-file") || "").trim();
		var base = String(card.getAttribute("data-cardfile-uci") || card.getAttribute("data-cardInfo-base") || file.replace(/\.(jpg|jpeg)$/i, "")).trim();
		var folder = String(card.getAttribute("data-cardfile-folder") || card.getAttribute("data-cardInfo-folder") || "").trim();
		var parent = String(card.getAttribute("data-cardfile-parent") || card.getAttribute("data-cardInfo-parent") || "").trim();
		var explicitUrl = String(card.getAttribute("data-cardfile-url") || "").trim();
		var imageUrl = image ? String(image.getAttribute("src") || "").trim() : "";
		var scope = String(card.getAttribute("data-cardfile-scope") || this.currentScope || "").trim();
		return {
			key: "",
			scope: scope || this.currentScope,
			parent: parent,
			folder: folder,
			file: file,
			base: base,
			uci: base || file.replace(/\.(jpg|jpeg)$/i, ""),
			kind: String(card.getAttribute("data-cardfile-kind") || "").trim(),
			role: String(card.getAttribute("data-cardfile-role") || "").trim(),
			title: String(card.getAttribute("data-assistant-title") || card.getAttribute("data-pack-title") || base || file || "Source card").trim(),
			imageUrl: explicitUrl || imageUrl,
			cardUrl: explicitUrl || imageUrl
		};
	};

	SourceCardPicker.prototype.entryFromDetail = function (detail) {
		if (!detail) return null;
		var file = String(detail.file || (detail.item && detail.item.name) || "").trim();
		var uci = String(detail.uci || file.replace(/\.(jpg|jpeg)$/i, "") || "").trim();
		return {
			key: "",
			scope: String(detail.scope || this.currentScope || "").trim(),
			parent: String(detail.parent || "").trim(),
			folder: String(detail.folder || "").trim(),
			file: file,
			base: uci,
			uci: uci,
			kind: String(detail.kind || "").trim(),
			role: String(detail.role || "").trim(),
			title: String(detail.assistant_title || detail.pack_title || uci || file || "Source card").trim(),
			imageUrl: String(detail.image_url || detail.url || "").trim(),
			cardUrl: String(detail.url || detail.image_url || "").trim(),
			item: detail.item || null,
			pack: detail.pack || null
		};
	};

	SourceCardPicker.prototype.toggleEntry = function (entry) {
		if (!entry) return;
		if (this.cardFileBrowser && typeof this.cardFileBrowser.toggleSelectionEntry === "function") {
			this.cardFileBrowser.toggleSelectionEntry(entry);
			return;
		}
		var key = this.getSelectionKeyForEntry(entry);
		if (!key) return;
		entry.key = key;
		if (this.selectedEntries[key]) delete this.selectedEntries[key];
		else this.selectedEntries[key] = entry;
		this.syncSelectionState();
	};

	SourceCardPicker.prototype.getSelectedEntries = function () {
		if (this.cardFileBrowser && typeof this.cardFileBrowser.getSelectedEntries === "function") {
			return this.cardFileBrowser.getSelectedEntries();
		}
		var entries = [];
		var keys = Object.keys(this.selectedEntries || {});
		for (var i = 0; i < keys.length; i++) {
			if (this.selectedEntries[keys[i]]) entries.push(this.selectedEntries[keys[i]]);
		}
		return entries;
	};

	SourceCardPicker.prototype.syncSelectionState = function () {
		var entries = this.getSelectedEntries();
		var count = entries.length;
		this.selectedEntries = (this.cardFileBrowser && this.cardFileBrowser.selectedEntries) ? this.cardFileBrowser.selectedEntries : this.selectedEntries;

		if (this.countEl) this.countEl.textContent = count === 1 ? "1 selected" : (count + " selected");
		if (this.applyButton) {
			this.applyButton.disabled = count < 1;
			this.applyButton.setAttribute("aria-disabled", count < 1 ? "true" : "false");
		}
		if (this.clearButton) {
			this.clearButton.disabled = count < 1;
			this.clearButton.setAttribute("aria-disabled", count < 1 ? "true" : "false");
		}

		this.renderSelectedList(entries);
		if (typeof this.options.onSelectionChange === "function") this.options.onSelectionChange(entries, this);
	};

	SourceCardPicker.prototype.renderSelectedList = function (entries) {
		if (!this.selectedList) return;
		this.selectedList.innerHTML = "";

		if (!entries.length) {
			var empty = document.createElement("div");
			empty.className = "source-card-picker-empty";
			empty.textContent = "No source cards selected.";
			this.selectedList.appendChild(empty);
			return;
		}

		for (var i = 0; i < entries.length; i++) {
			this.selectedList.appendChild(this.createSelectedRow(entries[i]));
		}
	};

	SourceCardPicker.prototype.createSelectedRow = function (entry) {
		var row = document.createElement("div");
		row.className = "source-card-picker-selected-card";
		row.setAttribute("data-source-card-key", entry.key || this.getSelectionKeyForEntry(entry));

		if (entry.imageUrl) {
			var img = document.createElement("img");
			img.alt = entry.title || entry.uci || "Selected source card";
			img.dataset.thumbState = "loading";
			if (global.CardTransport && typeof global.CardTransport.readInitial === "function") {
				global.CardTransport.readInitial(entry.cardUrl || entry.imageUrl, { cacheKey: entry.uci || entry.file || entry.imageUrl })
					.then(function (result) {
						var bytes = result && result.bytes;
						if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error("empty selected card image");
						img.src = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
						img.dataset.thumbState = "loaded";
					})
					.catch(function () {
						img.src = entry.imageUrl;
						img.dataset.thumbState = "fallback";
					});
			} else {
				img.src = entry.imageUrl;
				img.dataset.thumbState = "fallback";
			}
			row.appendChild(img);
		}

		var body = document.createElement("div");
		body.className = "source-card-picker-selected-card__body";

		var title = document.createElement("div");
		title.className = "source-card-picker-selected-card__title";
		title.textContent = entry.title || entry.uci || entry.file || "Source card";
		body.appendChild(title);

		var meta = document.createElement("div");
		meta.className = "source-card-picker-selected-card__meta";
		meta.textContent = this.getScopeLabel(entry.scope) + (entry.uci ? " - " + entry.uci : "");
		body.appendChild(meta);

		row.appendChild(body);

		var remove = document.createElement("button");
		remove.type = "button";
		remove.className = "source-card-picker-selected-card__remove";
		remove.setAttribute("aria-label", "Remove selected card");
		remove.setAttribute("title", "Remove selected card");
		remove.appendChild(createSpriteIcon("xmark"));
		remove.addEventListener("click", (event) => {
			try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
			var key = entry.key || this.getSelectionKeyForEntry(entry);
			if (this.cardFileBrowser && typeof this.cardFileBrowser.setSelectedEntries === "function") {
				this.cardFileBrowser.setSelectedEntries(this.getSelectedEntries().filter(function (candidate) {
					return (candidate.key || this.getSelectionKeyForEntry(candidate)) !== key;
				}, this));
				return;
			}
			if (key && this.selectedEntries[key]) delete this.selectedEntries[key];
			this.syncSelectionState();
		});
		row.appendChild(remove);

		return row;
	};

	SourceCardPicker.prototype.getScopeLabel = function (scope) {
		var value = String(scope || "").toLowerCase();
		if (value === "source") return "Source Card";
		if (value === "source-image") return "Source Image";
		if (value === "source-text") return "Source Text";
		if (value === "source-3d") return "Source 3D";
		if (value === "source-audio") return "Source Audio";
		if (value === "source-video") return "Source Video";
		if (value === "source-file") return "Source File";
		if (value === "control") return "Control Card";
		return scope || "Source Card";
	};

	SourceCardPicker.prototype.applySelected = function () {
		var entries = this.getSelectedEntries();
		if (!entries.length) return;
		this.options.onApplySelected(entries);
		this.close();
	};

	SourceCardPicker.prototype.clearSelection = function () {
		if (this.cardFileBrowser && typeof this.cardFileBrowser.clearSelection === "function") {
			this.cardFileBrowser.clearSelection();
			return;
		}
		this.selectedEntries = Object.create(null);
		this.syncSelectionState();
	};

	SourceCardPicker.prototype.removeEntry = function (entry) {
		var key = this.getSelectionKeyForEntry(entry);
		if (!key) return;
		if (this.cardFileBrowser && typeof this.cardFileBrowser.setSelectedEntries === "function") {
			this.cardFileBrowser.setSelectedEntries(this.getSelectedEntries().filter(function (candidate) {
				return (candidate.key || this.getSelectionKeyForEntry(candidate)) !== key;
			}, this));
			return;
		}
		if (this.selectedEntries && this.selectedEntries[key]) delete this.selectedEntries[key];
		this.syncSelectionState();
	};

	SourceCardPicker.prototype.destroy = function () {
		try {
			if (this.searchControl && typeof this.searchControl.destroy === "function") this.searchControl.destroy();
			this.searchControl = null;
		} catch (_) { }
		try {
			if (this.sortControl && typeof this.sortControl.destroy === "function") this.sortControl.destroy();
			this.sortControl = null;
		} catch (_) { }
		try {
			for (var i = 0; i < this.openButtons.length; i++) {
				if (!this.openButtons[i]) continue;
				if (this._boundOpenClick) this.openButtons[i].removeEventListener("click", this._boundOpenClick);
				delete this.openButtons[i].__sourceCardPickerBound;
			}
		} catch (_) { }
		try {
			if (this.closeButton && this._boundCloseClick) this.closeButton.removeEventListener("click", this._boundCloseClick);
			if (this.closeButton) delete this.closeButton.__sourceCardPickerBound;
		} catch (_) { }
		try {
			if (this.applyButton && this._boundApplyClick) this.applyButton.removeEventListener("click", this._boundApplyClick);
			if (this.applyButton) delete this.applyButton.__sourceCardPickerBound;
		} catch (_) { }
		try {
			if (this.clearButton && this._boundClearClick) this.clearButton.removeEventListener("click", this._boundClearClick);
			if (this.clearButton) delete this.clearButton.__sourceCardPickerBound;
		} catch (_) { }
		try {
			if (this.dialog && this._boundDialogClose) this.dialog.removeEventListener("close", this._boundDialogClose);
			if (this.dialog && this._boundScopeClick) this.dialog.removeEventListener("click", this._boundScopeClick);
			if (this.dialog && this._boundSourceFilterClick) this.dialog.removeEventListener("click", this._boundSourceFilterClick);
			if (this.dialog) delete this.dialog.__sourceCardPickerBound;
		} catch (_) { }
		try {
			var sortSelect = this.dialog ? this.dialog.querySelector(this.selectors.sortSelect) : null;
			var directionButton = this.dialog ? this.dialog.querySelector(this.selectors.sortDirectionButton) : null;
			var searchInput = this.dialog ? this.dialog.querySelector(this.selectors.searchInput) : null;
			var searchRoot = searchInput && searchInput.closest ? searchInput.closest("[data-source-card-picker-search]") : null;
			var searchClearButton = searchRoot ? searchRoot.querySelector(this.selectors.searchClearButton) : null;
			var folderFilter = this.dialog ? this.dialog.querySelector(this.selectors.folderFilterSelect) : null;
			if (sortSelect && this._boundSortChange) sortSelect.removeEventListener("change", this._boundSortChange);
			if (directionButton && this._boundSortDirectionClick) directionButton.removeEventListener("click", this._boundSortDirectionClick);
			if (searchInput && this._boundSearchInput) searchInput.removeEventListener("input", this._boundSearchInput);
			if (searchRoot && this._boundSearchOpenClick) searchRoot.removeEventListener("click", this._boundSearchOpenClick);
			if (searchRoot && this._boundSearchFocusOut) searchRoot.removeEventListener("focusout", this._boundSearchFocusOut);
			if (searchClearButton && this._boundSearchClearClick) searchClearButton.removeEventListener("click", this._boundSearchClearClick);
			if (folderFilter && this._boundFolderFilterChange) folderFilter.removeEventListener("change", this._boundFolderFilterChange);
			if (sortSelect) delete sortSelect.__sourceCardPickerBound;
			if (directionButton) delete directionButton.__sourceCardPickerBound;
			if (searchInput) delete searchInput.__sourceCardPickerBound;
			if (searchRoot) delete searchRoot.__sourceCardPickerBound;
			if (searchRoot) delete searchRoot.__sourceCardPickerFocusOutBound;
			if (searchClearButton) delete searchClearButton.__sourceCardPickerBound;
			if (folderFilter) delete folderFilter.__sourceCardPickerBound;
		} catch (_) { }
		try {
			if (this.cardFileBrowserHost && this._boundCardfileFolders) this.cardFileBrowserHost.removeEventListener("cardfile:folders", this._boundCardfileFolders);
			if (this.cardFileBrowserHost && this._boundCardfileRendered) this.cardFileBrowserHost.removeEventListener("cardfile:rendered", this._boundCardfileRendered);
			if (this.cardFileBrowserHost && this._boundCardfileItems) this.cardFileBrowserHost.removeEventListener("cardfile:items", this._boundCardfileItems);
			if (this.cardFileBrowserHost && this._boundSelectionChange) this.cardFileBrowserHost.removeEventListener("cardfile:selectionchange", this._boundSelectionChange);
		} catch (_) { }
		try {
			if (this.cardFileBrowser && typeof this.cardFileBrowser.destroy === "function") this.cardFileBrowser.destroy();
			if (this.cardFileBrowserHost) delete this.cardFileBrowserHost.__sourceCardPickerBrowser;
		} catch (_) { }
		this._cardfileEventsBound = false;
		this.cardFileBrowser = null;
		this.close();
	};

	global.SourceCardPicker = SourceCardPicker;
})(window);
