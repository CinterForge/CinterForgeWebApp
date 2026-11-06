/**
 * CollectionCardFileBrowser.js
 * * Collection-specific wrapper around CardFileBrowser.
 * Externalizes Collection-specific behaviors from CardFileBrowser:
 * 1. Steam Stuff sidebar row selection
 * 2. Steam Stuff badge management
 * 3. Steam Workshop navigation
 * 4. Control Cards tree management
 * 5. CardLabelManager integration
 * 6. Document-level event listeners (click, generate:state, cinterforge:workshop-card-created)
 * * This wrapper delegates all CardFileBrowser operations to the underlying
 * CardFileBrowser instance while adding Collection-specific behavior.
 */

(function (global) {
  "use strict";

  function CollectionCardFileBrowser(cinter, rootEl, options) {
    if (!rootEl) {
      return;
    }

    this.gCinter = cinter;
    this.root = rootEl;
    this.options = Object.assign({}, options || {});

    // Create the underlying CardFileBrowser instance
    this.browser = new CardFileBrowser(cinter, rootEl, this.options);
    this.options = this.browser.options;
    this.state = this.browser.state;

    // CardLabelManager instance for label rendering
    this.labelManager = null;
    if (cinter && cinter.CardLabelManager) {
      this.labelManager = new cinter.CardLabelManager(cinter, rootEl);
    }

    // Track Steam Stuff badge refresh timer
    this._steamStuffBadgeTimer = null;
    this._workshopRefreshTimer = null;
    this._steamStuffBadgeReq = 0; // Fixed: Explicitly initialize req counter missing from original

    // Bind document-level event handlers
    this._boundCollectionTreeHandler = this.onCollectionTreeClick.bind(this);
    this._boundRefreshHandler = this.onGenerationEvent.bind(this);
    this._boundWorkshopCardCreatedHandler = this.onWorkshopCardCreated.bind(this);

    // Listen for cardfile:rendered to trigger badge updates
    this._boundRenderedHandler = this.onRendered.bind(this);

    this._attachListeners();
  }


  function normalizePackSectionName(value) {
    var raw = String(value || "").trim();
    var key = raw.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

    // The static Steam sidebar uses user-facing labels such as "Cinter Packs",
    // while the pack manifest is authored with install-folder groups such as
    // "PlugIns-Packs-Cinter".  Badge counting must normalize the same names
    // as CollectionSidebarController's gallery filtering; otherwise the cards
    // render correctly after a click but the sidebar badges remain at zero.
    if (key.indexOf("plugins packs maker") >= 0 || key.indexOf("plug ins packs maker") >= 0) return "Collection";
    if (key.indexOf("plugins packs collection") >= 0 || key.indexOf("plug ins packs collection") >= 0) return "Collection";
    if (key.indexOf("plugins packs cinter") >= 0 || key.indexOf("plug ins packs cinter") >= 0) return "Cinter";
    if (key.indexOf("plugins packs forge") >= 0 || key.indexOf("plug ins packs forge") >= 0) return "Forge";
    if (key.indexOf("plugins packs identifire") >= 0 || key.indexOf("plug ins packs identifire") >= 0) return "Identifire";

    if (key === "maker") return "Collection";
    if (key === "collection" || key === "collection packs") return "Collection";
    if (key === "cinter" || key === "cinter packs") return "Cinter";
    if (key === "forge" || key === "forge packs") return "Forge";
    if (key === "identifire" || key === "identifire packs") return "Identifire";
    return raw ? raw.replace(/\s+Packs$/i, "") : "";
  }

  function fetchPackManifest() {
    var candidates = ["/Code/Workspaces/Collection/cinterforge_packs.json", "/data/cinterforge_packs.json"];
    function tryFetch(index) {
      if (index >= candidates.length) return Promise.resolve(null);
      return fetch(candidates[index], { cache: "no-store" }).then(function (response) {
        if (!response.ok) return tryFetch(index + 1);
        return response.json();
      }).catch(function () {
        return tryFetch(index + 1);
      });
    }
    return tryFetch(0);
  }

  function countPacksBySection(manifest) {
    var counts = { Cinter: 0, Forge: 0, Identifire: 0, Collection: 0 };
    var packs = Array.isArray(manifest && manifest.packs) ? manifest.packs : [];
    for (var i = 0; i < packs.length; i++) {
      var pack = packs[i] || {};
      var section = normalizePackSectionName(pack.pack_section || pack.steam_section || pack.Type || pack.type || pack.pack_type || "");
      if (Object.prototype.hasOwnProperty.call(counts, section)) counts[section]++;
    }
    return counts;
  }

  function setRowBadge(row, count) {
    if (!row) return;
    var displayCount = Number(count);
    if (!isFinite(displayCount) || displayCount < 0) displayCount = 0;
    var countSpan = row.querySelector("[data-steam-badge-count]") || row.querySelector(".badge");
    if (!countSpan) {
      countSpan = document.createElement("span");
      countSpan.className = "badge";
      var rowBody = row.matches && row.matches(".collection-tree__row") ? row : row.querySelector(".collection-tree__row");
      (rowBody || row).appendChild(countSpan);
    }
    countSpan.textContent = String(displayCount);
    countSpan.style.display = "";
  }

  // ========================
  // Event Listener Management
  // ========================

  CollectionCardFileBrowser.prototype._attachListeners = function () {
    if (this.browser.treeList) {
      this.browser.treeList.addEventListener("click", this.browser._boundTreeHandler);
    }
    document.addEventListener("click", this._boundCollectionTreeHandler, false);
    document.addEventListener("generate:state", this._boundRefreshHandler);
    document.addEventListener("cinterforge:workshop-card-created", this._boundWorkshopCardCreatedHandler, false);
    this.root.addEventListener("cardfile:rendered", this._boundRenderedHandler);
  };

  CollectionCardFileBrowser.prototype._detachListeners = function () {
    try {
      if (this.browser.treeList && this.browser._boundTreeHandler) {
        this.browser.treeList.removeEventListener("click", this.browser._boundTreeHandler);
      }
    } catch (e) { /* ignore */ }
    try {
      document.removeEventListener("click", this._boundCollectionTreeHandler, false);
    } catch (e) { /* ignore */ }
    try {
      document.removeEventListener("generate:state", this._boundRefreshHandler);
    } catch (e) { /* ignore */ }
    try {
      document.removeEventListener("cinterforge:workshop-card-created", this._boundWorkshopCardCreatedHandler, false);
    } catch (e) { /* ignore */ }
    try {
      this.root.removeEventListener("cardfile:rendered", this._boundRenderedHandler);
    } catch (e) { /* ignore */ }
  };

  // ========================
  // Steam Stuff Sidebar Row Selection
  // ========================

  CollectionCardFileBrowser.prototype.selectSteamStuffRow = function (folderName) {
    var wanted = String(folderName || "").trim().toLowerCase();
    if (!wanted) return;

    var rows = document.querySelectorAll(
      "[data-collection-card-section='steam stuff'][data-collection-card-folder], " +
      "[data-collection-card-section='Steam Stuff'][data-collection-card-folder], [data-collection-card-section='steam'][data-collection-card-folder], [data-collection-card-section='Steam'][data-collection-card-folder]"
    );

    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var folder = String(row.getAttribute("data-collection-card-folder") || "").trim().toLowerCase();
      var selected = folder === wanted;
      var item = row.closest ? row.closest(".collection-tree__item") : null;
      var target = item || row;
      if (target && target.classList) {
        if (selected) {
          target.classList.add("is-selected");
        } else {
          target.classList.remove("is-selected");
        }
      }
    }
  };

  // ========================
  // Steam Stuff Badge Management
  // ========================

  CollectionCardFileBrowser.prototype.updateSteamStuffBadges = function () {
    var self = this;
    var req = ++this._steamStuffBadgeReq;
    var rows = document.querySelectorAll(
      "[data-collection-card-section='steam stuff'][data-collection-card-folder], " +
      "[data-collection-card-section='Steam Stuff'][data-collection-card-folder], [data-collection-card-section='steam'][data-collection-card-folder], [data-collection-card-section='Steam'][data-collection-card-folder]"
    );

    fetchPackManifest().then(function (manifest) {
      if (req !== self._steamStuffBadgeReq) return;
      var counts = countPacksBySection(manifest || {});
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        var folderName = row.getAttribute("data-collection-card-folder");
        var section = normalizePackSectionName(folderName);
        if (Object.prototype.hasOwnProperty.call(counts, section)) {
          setRowBadge(row, counts[section] || 0);
        }
      }
    });

    if (!this.gCinter || typeof this.gCinter.GetFolderList !== "function") return;
    this.gCinter.GetFolderList(function (payload) {
      if (req !== self._steamStuffBadgeReq) return;
      var count = 0;
      var items = Array.isArray(payload && payload.items) ? payload.items : [];
      for (var i = 0; i < items.length; i++) {
        var item = items[i] || {};
        var ext = String(item.ext || "").toLowerCase();
        var name = String(item.name || "");
        if ((ext === ".jpg" || ext === ".jpeg" || /\.(jpg|jpeg)$/i.test(name)) && !name.replace(/\.(jpg|jpeg)$/i, "").endsWith("_original")) count++;
      }
      for (var r = 0; r < rows.length; r++) {
        var folderName = String(rows[r].getAttribute("data-collection-card-folder") || "").toLowerCase().replace(/[_\s]+/g, "-");
        if (folderName === "workshop" || folderName === "workshops") setRowBadge(rows[r], count);
      }
    }, { scope: "workshop", parent: "" });
  };

  // ========================
  // Steam Workshop Navigation
  // ========================

  CollectionCardFileBrowser.prototype.showSteamWorkshop = function () {
    if (!this.browser) return;
    this.options.scope = "workshop";
    this.options.parent = "";
    this.browser.state.selectedFolder = null;
    this.browser.state.latestFolder = null;
    this.selectSteamStuffRow("Workshops");
    this.updateSteamStuffBadges();
    this.browser.refresh();
  };

  CollectionCardFileBrowser.prototype.onWorkshopCardCreated = function (evt) {
    var detail = evt && evt.detail ? evt.detail : {};
    if (detail && detail.ok === false) return;

    var self = this;
    clearTimeout(this._workshopRefreshTimer);
    this._workshopRefreshTimer = setTimeout(function () {
      self._workshopRefreshTimer = null;
      if (!self.browser) return;
      self.showSteamWorkshop();
    }, 250);
  };

  // ========================
  // Control Cards Tree Management
  // ========================

  CollectionCardFileBrowser.prototype.ensureControlTreeList = function () {
    if (this.controlTreeList) {
      return this.controlTreeList;
    }

    var treeList = this.browser.treeList;
    if (!treeList) {
      return null;
    }

    this.controlTreeList = treeList;
    return treeList;
  };

  CollectionCardFileBrowser.prototype.refreshControlTree = function () {
    if (!this.browser) return;
    this.browser.options.scope = "control";
    this.browser.options.parent = "";
    this.browser.refresh();
  };

  CollectionCardFileBrowser.prototype.shouldRenderTreeForCurrentScope = function () {
    var scope = this.options.scope || "cards";
    return scope === "control" || scope === "cards";
  };

  // ========================
  // Tree List Scope Management
  // ========================

  CollectionCardFileBrowser.prototype.setTreeListScope = function (treeList) {
    if (this.browser && this.browser.treeList !== undefined) {
      this.browser.treeList = treeList;
    }
  };

  // ========================
  // Generation State Handling
  // ========================

  CollectionCardFileBrowser.prototype.onGenerationEvent = function (evt) {
    var phase = evt && evt.detail && evt.detail.phase;

    if (phase === "complete" && !this._lastWasComplete) {
      this._lastWasComplete = true;
      this.browser.scheduleRefresh(750);
      this.updateSteamStuffBadges();
    }
    if (phase !== "complete") {
      this._lastWasComplete = false;
    }
  };

  // ========================
  // Collection Tree UI Events
  // ========================

  CollectionCardFileBrowser.prototype.onCollectionTreeClick = function (evt) {
    var target = evt && evt.target ? evt.target : null;
    if (!target || !target.closest) return;

    var sectionRow = target.closest("[data-collection-card-section]");
    if (!sectionRow) return;

    var sectionKey = String(sectionRow.getAttribute("data-collection-card-section") || "").trim().toLowerCase();
    var folder = sectionRow.getAttribute("data-collection-card-folder");

    if (!sectionKey || !folder) return;

    // Route to specific sections
    switch (sectionKey) {
      case "steam stuff":
      case "steam":
        this.browser.options.scope = "steam";
        this.browser.options.parent = "";
        this.browser.state.selectedFolder = null;
        this.browser.selectFolder(folder, { silent: true });
        this.selectSteamStuffRow(folder);
        this.updateSteamStuffBadges();
        break;

      case "workshop":
        this.options.scope = "steam";
        this.options.parent = "Workshop";
        this.browser.state.selectedFolder = null;
        this.browser.refresh();
        break;

      default:
        // Delegate to browser's onTreeClick for standard tree behavior
        if (this.browser._boundTreeHandler) {
          // Create a synthetic event with the section row's data
          var syntheticTarget = sectionRow.querySelector("[data-cardfile-folder]") || sectionRow;
          if (syntheticTarget) {
            this.browser.onTreeClick({ target: syntheticTarget, originalEvent: evt });
          }
        }
        break;
    }
  };

  // ========================
  // Placeholder Gallery Rendering
  // ========================

  CollectionCardFileBrowser.prototype.renderPlaceholder = function (folder, items) {
    if (!this.browser) return;

    this.browser.state.selectedFolder = folder;
    if (typeof this.browser.highlightSelection === "function") {
      this.browser.highlightSelection();
    }
    this.browser.renderItems(items, folder);

    try {
      this.browser.root.dispatchEvent(new CustomEvent("cardfile:items", {
        bubbles: true,
        detail: { folder: folder, items: items, request: null }
      }));
    } catch (e) { /* ignore */ }
  };

  // ========================
  // CardLabelManager Integration
  // ========================

  CollectionCardFileBrowser.prototype.renderItems = function (items, folderName) {
    var galleryHeader = this.getGalleryHeading();
    if (galleryHeader) {
      galleryHeader.hidden = true;
      galleryHeader.setAttribute("hidden", "");
      galleryHeader.innerHTML = "";
    }
    var storySurface = this.browser && this.browser.root && this.browser.root.querySelector
      ? this.browser.root.querySelector("[data-story-gallery-surface]") : null;
    if (storySurface) {
      storySurface.hidden = true;
      storySurface.setAttribute("hidden", "");
      storySurface.innerHTML = "";
    }
    // Delegate to underlying browser's renderItems
    this.browser.renderItems(items, folderName);

    // The toolbar label remains "Card File".  This is the gallery context
    // line beneath it, so Collection owns its breadcrumb presentation here.
    var options = this.browser && this.browser.options ? this.browser.options : {};
    if (String(options.scope || "").toLowerCase() === "collections" && typeof this.setGalleryBreadcrumb === "function") {
      var parent = String(options.parent || "").replace(/^Collections\/?/i, "").replace(/\//g, " • ").trim();
      var parts = ["Collections"];
      if (parent) parts.push(parent);
      if (folderName) parts.push(String(folderName));
      this.setGalleryBreadcrumb(parts.join(" • "));
    }

    // Integrate CardLabelManager if available
    if (this.labelManager && this.labelManager.onRenderItems) {
      try {
        this.labelManager.onRenderItems(items, folderName);
      } catch (e) {
        // Ignore label manager errors - don't break gallery rendering
      }
    }
  };

  // ========================
  // Rendered Event Handler
  // ========================

  CollectionCardFileBrowser.prototype.onRendered = function (evt) {
    // Update Steam Stuff badges after gallery renders
    this.updateSteamStuffBadges();
  };

  // ========================
  // Public API - Delegation to CardFileBrowser
  // ========================

  CollectionCardFileBrowser.prototype.setGalleryBreadcrumb = function (label) {
    if (this.browser && typeof this.browser.setGalleryBreadcrumb === "function") {
      this.browser.setGalleryBreadcrumb(label);
    }
  };

  CollectionCardFileBrowser.prototype.getGalleryHeading = function () {
    var root = this.browser && this.browser.root;
    var gallery = root && root.closest ? root.closest(".main-gallery") : null;
    return gallery && gallery.querySelector ? gallery.querySelector("[data-gallery-header]") : null;
  };

  CollectionCardFileBrowser.prototype.getScope = function () {
    return this.browser ? this.browser.getScope() : null;
  };

  CollectionCardFileBrowser.prototype.setScope = function (scope) {
    if (this.browser) {
      this.browser.setScope(scope);
    }
  };

  CollectionCardFileBrowser.prototype.getState = function () {
    return this.browser ? this.browser.getState() : null;
  };

  CollectionCardFileBrowser.prototype.setState = function (partialState) {
    if (this.browser) {
      this.browser.setState(partialState);
    }
  };

  CollectionCardFileBrowser.prototype.getOptions = function () {
    return this.browser ? this.browser.getOptions() : null;
  };

  CollectionCardFileBrowser.prototype.setOptions = function (partialOptions) {
    if (this.browser) {
      this.browser.setOptions(partialOptions);
    }
  };

  CollectionCardFileBrowser.prototype.getTreeList = function () {
    return this.browser ? this.browser.getTreeList() : null;
  };

  CollectionCardFileBrowser.prototype.getGalleryGrid = function () {
    return this.browser ? this.browser.getGalleryGrid() : null;
  };

  CollectionCardFileBrowser.prototype.dispatchEvent = function (event) {
    if (this.browser) {
      this.browser.dispatchEvent(event);
    }
  };

  CollectionCardFileBrowser.prototype.refresh = function () {
    if (this.browser) {
      this.browser.refresh();
    }
  };

  CollectionCardFileBrowser.prototype.selectFolder = function (folderName, opts) {
    if (this.browser) {
      this.browser.selectFolder(folderName, opts);
    }
  };

  CollectionCardFileBrowser.prototype.scheduleRefresh = function (delay) {
    if (this.browser && this.browser.scheduleRefresh) {
      this.browser.scheduleRefresh(delay);
    }
  };

  CollectionCardFileBrowser.prototype.destroy = function () {
    clearTimeout(this._workshopRefreshTimer);
    this._workshopRefreshTimer = null;
    this._detachListeners();
    if (this.labelManager && this.labelManager.destroy) {
      this.labelManager.destroy();
    }
    if (this.browser) {
      this.browser.destroy();
    }
    this.browser = null;
    this.labelManager = null;
    this.root = null;
  };

  // Export to global
  if (typeof global.CollectionCardFileBrowser === "undefined") {
    global.CollectionCardFileBrowser = CollectionCardFileBrowser;
  }

})(window);
