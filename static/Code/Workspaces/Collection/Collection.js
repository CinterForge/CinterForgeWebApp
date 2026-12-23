// Collection.js
// -------------
// Collection workspace controller for saved CinterForge cards.

// This workspace is intentionally split into two separate responsibilities:

// 1. Collection/gallery state
//      - Owns the CardFileBrowser instance used by the Collection screen.
//      - Tracks the selected folder/card identity so returning from Forge can restore
//      the same folder context and select the card that was last active or just
//      saved.
//      - Keeps the Control Cards tree stable even when the active gallery scope is a
//      CraftMaster or TCG folder.

// 2. Selected-card inspection
//      - Loads the selected saved card image from disk through Cinter.DownloadCard and
//      CinterCardIO.LoadCinterCardFromMemory.
//      - Treats the loaded card payload as the source of truth for metadata values.
//      - Uses Cinter.GetTemplateJsonForCard(...) to resolve the CinterUI panel schema for
//      the selected card's template.  That resolver may use the embedded template
//      package in the saved card or an already-loaded template-card bundle, but it
//      must not invent a generic fallback panel.
//      - Renders the resulting CinterUI schema through PanelRenderer and binds it to
//      the selected card metadata by reference.

// Important architectural rule:
// Collection does not own template-card resolution logic.  Shared template/package
// resolution lives on Cinter so Forge and Collection use the same interpretation of
// what a template-card bundle is, where the CinterUI schema lives inside it, and how
// aliases such as AICTRLCT-* normalize back to AICTRL-*.


CollectionWorkspace = function () { };

CollectionWorkspace.prototype = {
  constructor: CollectionWorkspace,

  init: function (cinter, properties, callback) {
    this.gCinter = cinter;
    this.properties = properties || {};

    this.serviceHost = (window.location && window.location.hostname) ? window.location.hostname : "127.0.0.1";
    this.viewerServiceBase = this.gCinter.GetViewerServiceBase()

    this.instacardViewer = null;
    this.currentCard = null;
    this.cardPopover = null;
    this.cardPopoverHost = null;

    this.templateName = "AICTRL-Full-Gold"
    this._templateCache = {};
    this._templateCardBundleCache = {};
    this._panelRenderRequestId = 0;
    this._viewerUpdateTimer = 0;
    this.carouselMode = "card"
    this.cardfileGridStorageKey = "cinter.collection.cardfileGridMode";
    this.cardfileGridMode = this.loadCardfileGridMode();
    this.cardfileSelectMode = false;
    this.cardfileSelectedCardKeys = Object.create(null);
    this._collectionCardLoadRequestId = 0;
    this._collectionViewerRenderRequestId = 0;
    // Collection re-entry can schedule physical gallery work while the
    // sidebar is still restoring a virtual route.  This token cancels stale
    // delayed work when a newer route becomes authoritative.
    this._collectionRestoreToken = 0;
    this._activeCollectionGalleryKey = "";
    this._sectionActionRegistry = null;
    this._generativeModelsPromise = null;
    this._generativeModelsManifest = null;
    this._generativeModelsManifestLoaded = false;
    this._packDlcStatusCache = Object.create(null);
    this._lastPackContentsRenderToken = 0;

    // Phase 4: Initialize sidebar controller (delegates sidebar operations)
    this._sidebarController = new CollectionSidebarController();
    this._sidebarController.init(this.gCinter);
    this._sidebarController.workspaceOwner = this;
    this.initSectionActionRegistry();

    this.panelRenderer = new PanelRenderer({
      workspace: "collection",
      values: {},
      resolveSelectOptions: (source, ctrl, values, schema) => {
        var r = this.gCinter && this.gCinter.cinteruiSources && this.gCinter.cinteruiSources[source];
        if (Array.isArray(r)) return r;

        var s = schema && schema.cinterui && schema.cinterui.sources && schema.cinterui.sources[source];
        if (Array.isArray(s)) return s;

        return [];
      },
      onChange: (e) => this.onMetaChanged(e),
      onAction: (e) => this.onPanelAction(e)
    });
    this.dataBinder = (typeof CardDataBinder === "function")
      ? new CardDataBinder({ enableDeepKeyFallback: true })
      : null;

    if (typeof callback === "function") callback();
  },

  // ============================================================
  //  Phase 1: Teardown / Cleanup on workspace exit
  // ============================================================

  // Cleans up all event listeners, DOM elements, and pending state when
  // Collection exits so that re-entry starts from a clean slate without
  // stale handlers or duplicate bindings.

  teardown: function () {
    try { console.log("[Collection] teardown() starting"); } catch (_) { }
    this._hostedCardFileBrowser?.destroy?.(); this._hostedCardFileBrowser = null;
    if (this._hostedAccountListener) window.removeEventListener('cinterforge-account-changed', this._hostedAccountListener);
    this._hostedAccountListener = null;
    this.invalidateCollectionRestore();
    this._collectionMountGeneration = (this._collectionMountGeneration || 0) + 1;

    // Preserve the sidebar's navigation position before workspace teardown
    // removes the current Collection DOM.  Card/gallery identity is restored
    // separately through Cinter ApplicationState below; this captures only the
    // left-drawer navigation state.
    try {
      if (this._sidebarController && typeof this._sidebarController.captureSidebarState === "function") {
        this._sidebarController.captureSidebarState();
      }
    } catch (e) {
      console.warn("[Collection] sidebar state capture failed", e);
    }

    // ---- Clear pending selection / refresh state ----
    this._pendingRememberedCollectionSelection = null;
    this._selectCurrentCardAfterNextItems = false;
    this._lastLoadedCardfileGalleryKey = "";
    this._lastLoadedCardfileFolder = "";
    this._pendingCardfileSelectionLoadKey = "";
    this._lastCardfileSelectionLoadKey = "";
    this._lastSelectedCarouselEntry = null;

    // ---- Unbind document-level event listeners (added by hook*Once methods) ----
    try {
      if (this._cardfileHooked && this._cardfileClickHandlerBound) {
        document.removeEventListener("click", this._cardfileClickHandlerBound, true);
        this._cardfileClickHandlerBound = null;
      }
      if (this._cardfileItemsHooked && this._cardfileItemsHandlerBound) {
        document.removeEventListener("cardfile:items", this._cardfileItemsHandlerBound);
        this._cardfileItemsHandlerBound = null;
      }
      if (this._collectionSelectEscapeBound && this._escapeKeyDownHandlerBound) {
        document.removeEventListener("keydown", this._escapeKeyDownHandlerBound, true);
        this._escapeKeyDownHandlerBound = null;
      }
    } catch (_) { }

    // ---- Unbind root-level label filter listeners ----
    try {
      var root = document.getElementById("collection-workspace");
      if (root && root.__collectionLabelFilterBound) {
        document.removeEventListener("cardlabel:add", this._labelFilterAddHandler);
        document.removeEventListener("cardlabel:remove", this._labelFilterRemoveHandler);
        document.removeEventListener("cardlabel:filter-change", this._labelFilterChangeHandler);
        document.removeEventListener("cardlabels:cleared", this._labelFilterClearedHandler);
        root.__collectionLabelFilterBound = false;
      }
    } catch (_) { }

    // ---- Unbind window-level listeners ----
    try {
      if (this._globalMenuResizeHandler) {
        window.removeEventListener("resize", this._globalMenuResizeHandler);
        this._globalMenuResizeHandler = null;
      }
    } catch (_) { }

    // ---- Close and remove action menus ----
    try {
      var globalMenu = document.getElementById("collection-global-card-action-menu");
      if (globalMenu && globalMenu.parentNode) globalMenu.parentNode.removeChild(globalMenu);
      var panelMenus = document.querySelectorAll('[id^="panel-menu-"]');
      for (var m = 0; m < panelMenus.length; m++) {
        if (panelMenus[m].parentNode) panelMenus[m].parentNode.removeChild(panelMenus[m]);
      }
    } catch (_) { }

    // ---- Close delete confirm dialog ----
    try { this.closeCardfileDeleteConfirmDialog(); } catch (_) { }
    try { this.closeDeckImportPasteDialog(); } catch (_) { }

    // ---- Exit select mode and clear selections ----
    try {
      if (this.cardfileSelectMode) {
        this.setCardfileSelectMode(false);
      }
      this._clearSelections();
    } catch (_) { }

    // ---- Destroy card label manager ----
    try {
      var labelMgrRoot = document.getElementById("collection-cardfile");
      if (labelMgrRoot && labelMgrRoot.__cardLabelManager) {
        var lm = labelMgrRoot.__cardLabelManager;
        if (typeof lm.destroy === "function") lm.destroy();
        labelMgrRoot.__cardLabelManager = null;
      }
    } catch (_) { }

    // ---- Destroy card popover ----
    try {
      if (this.cardPopover && typeof this.cardPopover.destroy === "function") {
        this.cardPopover.destroy();
      }
      this.cardPopover = null;
      var cardfileRoot = document.getElementById("collection-cardfile");
      if (cardfileRoot) cardfileRoot.__cardPopover = null;
    } catch (_) { }

    // ---- Destroy CardFileBrowser wrapper ----
    try {
      if (this.cardFileBrowser && typeof this.cardFileBrowser.destroy === "function") {
        this.cardFileBrowser.destroy();
      }
      var cfRoot = document.getElementById("collection-cardfile");
      if (cfRoot) cfRoot.__cardFileBrowser = null;
      this.cardFileBrowser = null;
    } catch (_) { }

    // ---- Destroy 3D viewer ----
    try {
      if (this.instacardViewer && typeof this.instacardViewer.destroy === "function") {
        this.instacardViewer.destroy();
      }
      this.instacardViewer = null;
    } catch (_) { }

    // ---- Destroy panel renderer and toolbar ----
    try {
      if (this.panelRenderer && typeof this.panelRenderer.destroy === "function") {
        this.panelRenderer.destroy();
      }
      if (this.toolbar && typeof this.toolbar.destroy === "function") {
        this.toolbar.destroy();
      }
    } catch (_) { }

    // ---- Remove Collection-created DOM wrapper elements ----
    try {
      var controlsRoot = document.querySelector("[data-collection-controls-root]");
      while (controlsRoot) {
        if (controlsRoot.parentNode) controlsRoot.parentNode.removeChild(controlsRoot);
        controlsRoot = document.querySelector("[data-collection-controls-root]");
      }
    } catch (_) { }

    // ---- Reset flags so re-entry starts fresh ----
    this._cardfileHooked = false;
    this._cardfileItemsHooked = false;
    this._collectionSelectEscapeBound = false;
    this._pickerHooked = false;
    this._labelFilterBound = false;

    try { console.log("[Collection] teardown() complete"); } catch (_) { }
  },

  HandleEvent: function (cinter, e) {
    if (!e) return false;
    if (this.gCinter.IsHostedBrowser?.()) {
      if (e.type === 'enter') {
        this.configureCollectionView(e.workspaceName === 'Vault');
        this.InitializeHostedCollection();
        return true;
      }
      if (e.type === 'exit') { this.teardown(); return true; }
      return false;
    }
    if (e.type === "enter") {
      this.configureCollectionView(e.workspaceName === "Vault");
      this.InitializeWorkspace();
      this.bindDetailPanelToggle();
      this.syncDetailPanelAria();
      this.bindWorkspaceHotkeys();
      return true;
    }
    if (e.type === "exit") {
      this.unbindWorkspaceHotkeys();
      this.teardown();
      return true;
    }
    return false;
  },

  // Hosted mode retains the existing Collection gallery, viewer and drawers.
  // Only the public Pack catalog is available until private sync is connected.
  InitializeHostedCollection: async function () {
    const root = this.getCollectionWorkspaceRoot();
    if (!root) return;
    const generation = this._collectionMountGeneration = (this._collectionMountGeneration || 0) + 1;
    this.bindDetailPanelToggle(); this.syncDetailPanelAria();
    root.querySelectorAll('[data-hosted-collection-action]').forEach(node => { node.hidden = false; });
    const cardfile = root.querySelector('[data-cardfile]');
    if (!cardfile) return;
    const title = cardfile.querySelector('[data-cardfile-gallery-title]');
    const empty = cardfile.querySelector('[data-cardfile-empty]');
    // The original sidebar remains visible, but local file mutations and native
    // installer controls cannot run in this environment.
    root.querySelectorAll('.collection-sidebar__new-actions, [data-cardfile-select-group]').forEach(node => {node.inert = true;});
    const sidebar = root.querySelector('.collection-sidebar-panels');
    if (sidebar) sidebar.inert = true;
    if (this._vaultOnly) {
      if (title) title.textContent = 'Vault';
      if (empty) empty.textContent = 'Your synchronized Vault is not connected yet.';
      this.gCinter.UpdateStatusBar('Personal Cards require Publisher synchronization.');
      return;
    }
    const gallery = new CardFileBrowser(this.gCinter, cardfile, {scope:'published-packs', parent:'Packs', allowMetadataItems:true, suppressGlobalCommand:true});
    // Do not bind the native Collection selection/installer handlers. The
    // existing CardFileBrowser supplies the actual Pack gallery and grid.
    this._hostedCardFileBrowser = gallery;
    try {
      const [catalog] = await Promise.all([
        this.gCinter.Web.request('/api/packs'),
        this.gCinter.Accounts.refresh()
      ]);
      if (!root.isConnected || this._collectionMountGeneration !== generation) return;
      const items = (catalog.packs || []).map(pack => {
        const name = pack.pack_title || pack.pack_name || pack.title || pack.name || pack.id;
        const url = pack.card_url || pack.image_url || pack.thumbnail_url || pack.public_url || '';
        return Object.assign({}, pack, {name:name, displayName:name, title:name,
          ext:'.jpg', kind:'pack', scope:'published-packs', folder:'Packs',
          card_url:url, image_url:url});
      });
      gallery.renderItems(items, 'Packs');
      if (title) title.textContent = 'Packs';
      const store = document.querySelector('[data-store-panel]');
      const products = store ? JSON.parse(store.dataset.storeCatalog || '{}').products || {} : {};
      const details = root.querySelector('#collection-under-viewer');
      const renderOwnership = () => {
        if (!root.isConnected || this._collectionMountGeneration !== generation) {
          window.removeEventListener('cinterforge-account-changed', renderOwnership); return;
        }
        const state = this.gCinter.Accounts.state;
        const account = state.account;
        const owned = new Set(account?.owned_skus || []);
        if (details) {
          const heading = document.createElement('h3'); heading.className='panel-label'; heading.textContent='Account ownership';
          const list = document.createElement('dl');
          for (const sku of ['code','publisher','voxel','media','vault','identifire','developer','designer','collectors','studio']) {
            const label = document.createElement('dt'); label.textContent = products[sku]?.title || products[sku]?.name || sku;
            const value = document.createElement('dd'); value.textContent = account ? (owned.has(sku) ? 'Owned' : 'Not owned') : (state.status === 'offline' ? 'Account unavailable' : 'Sign in to check');
            list.append(label,value);
          }
          details.replaceChildren(heading,list);
        }
        this.gCinter.UpdateStatusBar(account ? 'CinterForge ID: ' + account.cinterforge_id + ' · personal Collection sync not connected' : (state.status === 'offline' ? 'Account service unavailable.' : 'Sign in at UCReg to see ownership.'));
      };
      if (this._hostedAccountListener) window.removeEventListener('cinterforge-account-changed', this._hostedAccountListener);
      this._hostedAccountListener = renderOwnership;
      window.addEventListener('cinterforge-account-changed', renderOwnership);
      renderOwnership();
    } catch (error) {
      if (root.isConnected && this._collectionMountGeneration === generation) {
        if (empty) empty.textContent = 'Pack catalog unavailable: ' + error.message;
        this.gCinter.UpdateStatusBar('Pack catalog unavailable: ' + error.message);
      }
    }
  },

  // Each workspace has its own authored page and independent controller.
  configureCollectionView: function (vaultOnly) {
    this._vaultOnly = vaultOnly;
    if (!vaultOnly) return;
    var root = this.getCollectionWorkspaceRoot();
    var panels = root && root.querySelector(".collection-sidebar-panels");
    if (!panels || panels.children.length !== 1 ||
        panels.children[0].getAttribute("data-section-key") !== "vault") {
      throw new Error("Vault requires its dedicated Vault-only workspace page");
    }
    panels.children[0].open = true;
    root.classList.remove("ws--no-right");
  },

  getCollectionWorkspaceRoot: function () {
    return document.getElementById("collection-workspace");
  },

  toggleDetailPanel: function () {
    var root = this.getCollectionWorkspaceRoot();
    if (!root) return false;
    var button = root.querySelector('[data-toggle="right"][data-controls-drawer="right-drawer"], [data-toggle="right"][aria-controls="right-drawer"]');
    var drawer = root.querySelector('[data-drawer-id="right-drawer"]') || document.getElementById("right-drawer");
    var willOpen = root.classList.contains("ws--no-right");
    root.classList.toggle("ws--no-right", !willOpen);
    if (button) button.setAttribute("aria-expanded", willOpen ? "true" : "false");
    if (drawer) drawer.setAttribute("aria-hidden", willOpen ? "false" : "true");
    return true;
  },

  bindDetailPanelToggle: function () {
    var root = this.getCollectionWorkspaceRoot();
    if (!root) return;
    var button = root.querySelector('[data-toggle="right"][data-controls-drawer="right-drawer"], [data-toggle="right"][aria-controls="right-drawer"]');
    if (!button || button.__collectionDetailToggleBound) return;
    var self = this;
    button.__collectionDetailToggleBound = true;
    button.addEventListener("click", function (event) {
      event.preventDefault();
      self.toggleDetailPanel();
    });
  },

  syncDetailPanelAria: function () {
    var root = this.getCollectionWorkspaceRoot();
    if (!root) return;
    var isClosed = root.classList.contains("ws--no-right");
    var button = root.querySelector('[data-toggle="right"][data-controls-drawer="right-drawer"], [data-toggle="right"][aria-controls="right-drawer"]');
    var drawer = root.querySelector('[data-drawer-id="right-drawer"]') || document.getElementById("right-drawer");
    if (button) button.setAttribute("aria-expanded", isClosed ? "false" : "true");
    if (drawer) drawer.setAttribute("aria-hidden", isClosed ? "true" : "false");
  },

  bindWorkspaceHotkeys: function () {
    if (this._collectionWorkspaceHotkeysBound) return;
    var self = this;
    this._collectionWorkspaceHotkeysBound = function (event) {
      self.handleWorkspaceHotkey(event);
    };
    // Collection installs this at capture phase so application-wide command
    // routing cannot consume ] / Command+] before the workspace sees it.
    document.addEventListener("keydown", this._collectionWorkspaceHotkeysBound, true);
  },

  handleWorkspaceHotkey: function (event) {
    if (!event || event.defaultPrevented || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (!(event.key === "]" || event.code === "BracketRight")) return;
    var root = this.getCollectionWorkspaceRoot();
    var button = root && root.querySelector('[data-toggle="right"][data-controls-drawer="right-drawer"], [data-toggle="right"][aria-controls="right-drawer"]');
    if (!button || button.disabled) return;
    event.preventDefault();
    this.toggleDetailPanel();
  },

  unbindWorkspaceHotkeys: function () {
    if (!this._collectionWorkspaceHotkeysBound) return;
    document.removeEventListener("keydown", this._collectionWorkspaceHotkeysBound, true);
    this._collectionWorkspaceHotkeysBound = null;
  },

  CanHandleCommand: function (commandName) {
    return String(commandName || "") === "toggle-right-drawer";
  },

  GetKeybindingContext: function () {
    return {
      workspace: "Collection",
      commands: ["toggle-right-drawer"],
      capabilities: { leftDrawer: false, rightDrawer: true }
    };
  },

  HandleCommand: function (commandDict) {
    if (!commandDict) return false;

    var ds = commandDict.dataset || {};
    var attr = function (name) {
      try { return commandDict.getAttribute ? String(commandDict.getAttribute(name) || "") : ""; } catch (_) { return ""; }
    };
    var commandName = String(commandDict.name || attr("name") || "");
    if (commandName === "toggle-right-drawer") return this.toggleDetailPanel();
    var cardfileAction = String(ds.cardfileAction || attr("data-cardfile-action") || "");
    var storyTitle = String(ds.storyTitle || attr("data-story-title") || "").trim();
    if (storyTitle && (String(ds.storyCta || attr("data-story-cta") || "").length || String(ds.cardfileRole || attr("data-cardfile-role") || "") === "story_title")) {
      var storyKey = storyTitle.toLowerCase().indexOf("zork") >= 0 ? "zork-1" : (storyTitle.toLowerCase().indexOf("colossal") >= 0 ? "colossal-cave-adventure" : "");
      if (storyKey && window.Cinter && typeof window.Cinter.WorkspaceButtonClicked === "function") {
        window.Cinter.gPendingLobbyLaunch = { gameId: storyKey, source: "Collection" };
        window.Cinter.WorkspaceButtonClicked("Lobby");
        return true;
      }
    }

    if (commandName === "cardfile-card" || cardfileAction === "open") {
      var folder = String(
        ds.cardfileFolder || ds.cardInfoFolder ||
        attr("data-cardfile-folder") || attr("data-cardInfo-folder") || ""
      );
      var file = String(
        ds.cardfileFile || ds.cardInfoFile ||
        attr("data-cardfile-file") || attr("data-cardInfo-file") || ""
      );
      var parent = String(
        ds.cardfileParent || ds.cardInfoParent ||
        attr("data-cardfile-parent") || attr("data-cardInfo-parent") ||
        ((this.cardFileBrowser && this.cardFileBrowser.options) ? this.cardFileBrowser.options.parent : "") || ""
      );
      var uciString = String(
        ds.cardUci || ds.cardfileUci || ds.cardInfoBase ||
        attr("data-card-uci") || attr("data-cardfile-uci") || attr("data-cardInfo-base") || ""
      );

      if (folder && file) {
        console.log("[Collection] card command load", { folder: folder, file: file, uci: uciString, parent: parent });
        this.loadCardFromBrowserFile(folder, file, uciString || file, parent);
        return false;
      }

      if (!uciString && commandDict.alt) {
        uciString = String(commandDict.alt).replace(/\.(jpg|jpeg|png|webp)$/i, "");
      } else if (!uciString && commandDict.value) {
        uciString = String(commandDict.value);
      }
      if (uciString) {
        console.log("[Collection] card command UCI load", uciString);
        this.onCardSelectedInBrowser(uciString);
      } else {
        console.warn("[Collection] card command ignored: missing folder/file/uci", commandDict);
      }
      return false;
    }

    var action = String(ds.action || attr("data-action") || commandDict.action || "").trim();
    if (action === "new-control-card" || action === "new-image-card") {
      return this.OpenForgeForEmptyControlCard();
    }

    if (action === "new-game-card" || action === "new-experience-card" || action === "new-tcg-card") {
      // EXPERIENCE-TCG already has an established Collection -> Forge handoff.
      // Keep both menu names on that single path instead of maintaining a
      // second Experience-specific session implementation.
      this.OpenForgeForTCGMode();
      return false;
    }

    // Open Identifire (Vault scanning) flow
    if (action === "open-identifire") {
      return this.OpenIdentifire();
    }

    // New Card commands must terminate in an owner, not bounce back through
    // Cinter.HandleCommand -> Collection.HandleCommand indefinitely.
    if (action === "new-conversation") {
      document.dispatchEvent(new CustomEvent("collection:new-conversation", {
        bubbles: true,
        detail: { source: "new-card-menu" }
      }));
      return false;
    }

    if (action.indexOf("new-source-") === 0) {
      var sourceTypes = {
        "new-source-image-card": { accept: "image/*", type: "SRCI" },
        "new-source-3d-card": { accept: ".gltf,.glb,.obj,.fbx,.usd,.usdz,.stl", type: "SRC3" },
        "new-source-audio-card": { accept: "audio/*", type: "SRCA" },
        "new-source-text-card": { accept: "text/*,.md,.json,.csv,.xml", type: "SRCT" },
        "new-source-video-card": { accept: "video/*", type: "SRCV" },
        "new-source-file-card": { accept: "*/*", type: "SRCF" }
      };
      var sourceType = sourceTypes[action];
      if (!sourceType) throw new Error("Unknown source card action: " + action);
      var input = document.createElement("input");
      input.type = "file";
      input.accept = sourceType.accept;
      input.addEventListener("change", function () {
        var selected = input.files && input.files[0];
        if (!selected) return;
        console.log("[Collection.NewCard] source selected", sourceType.type, selected.name);
        var cinter = window.Cinter;
        if (!cinter || typeof cinter.CreateOrReuseSourceCardFromFile !== "function") {
          console.error("[Collection.NewCard] source importer unavailable");
          return;
        }
        cinter.CreateOrReuseSourceCardFromFile({ name: selected.name, fileName: selected.name, type: selected.type, size: selected.size }, selected, {
          workspace: "Collection",
          requestedType: sourceType.type
        }).then(function (result) {
          if (!result || result.ok === false) console.error("[Collection.NewCard] source import failed", result);
          else console.log("[Collection.NewCard] source imported", result);
        }).catch(function (error) { console.error("[Collection.NewCard] source import failed", error); });
      });
      input.click();
      return false;
    }

    if (action === "new-magic-card" || action === "new-pokemon-card" || action === "new-yugioh-card") {
      var registryMode = {
        "new-magic-card": "UCREG-SCRY",
        "new-pokemon-card": "UCREG-PTCG",
        "new-yugioh-card": "UCREG-YGDB"
      }[action];
      var identifireCinter = this.gCinter || window.Cinter;
      console.log("[Collection.NewCard] Identifire", registryMode);
      if (!identifireCinter || typeof identifireCinter.WorkspaceButtonClicked !== "function") {
        throw new Error("Identifire workspace navigation is unavailable");
      }
      identifireCinter.WorkspaceButtonClicked("Identifire");
      var identifire = identifireCinter.gWorkspaces && identifireCinter.gWorkspaces.Identifire;
      if (!identifire || typeof identifire.SetIdentifireMode !== "function") {
        throw new Error("Identifire mode selector is unavailable");
      }
      identifire.SetIdentifireMode(registryMode, { selectDefault: true });
      return false;
    }

    // CraftMaster choices (world/skin)
    if (action === "new-craftmaster-world-card") {
      this.OpenForgeForCraftMasterMode("craftmaster-world");
      return false;
    }
    if (action === "new-craftmaster-skin-card") {
      this.OpenForgeForCraftMasterMode("craftmaster-skin");
      return false;
    }

    if (action === "new-from-selected-card" || action === "open-in-forge") {
      return this.OpenCurrentCardInForgeAsNew();
    }

    // No recursive delegation to Cinter: Cinter routes the command here.
    // Unimplemented actions must report their actual status rather than
    // appearing to work while silently doing nothing.
    if (action) {
      console.error("[Collection.NewCard] No creation handler registered", { action: action });
      window.alert("New Card action is not implemented: " + action);
      return false;
    }

    return false;
  },


  //  ================================
  //  Phase 7: Section Action Registry
  //  ================================

  // Initializes the _sectionActionRegistry from section configs and known actions.
  // Each section maps to an array of action definitions with dataAction, title, and optional info/filter.

  // Phase 4: Sidebar controller delegation
  // Phase 7: Section Action Registry (legacy, delegated to sidebar controller)
  initSectionActionRegistry: function () {
    return this._sidebarController.initSectionActionRegistry();
  },

  // Returns the action definitions for a given section key.
  getSectionActions: function (sectionKey) {
    return this._sidebarController.getSectionActions(sectionKey);
  },



  // Entering Collection rehydrates UI state rather than creating a new app mode.
  // The CardFileBrowser owns folder/item loading.  ApplicationState owns the
  // selected-card identity that should survive a Forge round trip.  Collection
  // wires the two together here: mount the browser, hook item events, restore the
  // remembered folder/card when available, refresh the runtime sidebar counts, and
  // finally update the viewer from the selected card.

  InitializeWorkspace: function () {
    // Collection has its own navigation default.  The application-wide last-card
    // restore is for reopening the user's card/Forge context; it must not turn a
    // fresh Collection launch back into the legacy Control Cards gallery.  Only
    // restore Collection's remembered physical route after Collection has already
    // been entered during this application run.
    this._restoreRememberedCollectionRoute = !this._vaultOnly && !!this._hasEnteredCollectionWorkspace;
    this._hasEnteredCollectionWorkspace = true;

    var mountGeneration = this._collectionMountGeneration = (this._collectionMountGeneration || 0) + 1;
    this.InitializeViewer(() => {
      if (this._collectionMountGeneration !== mountGeneration) return;
      this.mountControlsArea();
      this.bindCardfileGridToggle();
      this.ensureCardFileBrowser();
      try { console.log("[Collection] Browser initialized, scope:", this.cardFileBrowser ? this.cardFileBrowser.options.scope : "none"); } catch (_) { }
      this.bindCardfileSelectionMode();
      this.ensureCardPopover();
      this.hookCardfileEventsOnce();
      this.hookCardfileItemsOnce();
      this.hookCarouselEventsOnce();
      this.ensureInitialSelection();
      this.ensureCollectionActionMenus();
      if (!this._vaultOnly) this.refreshRuntimeSidebarCardSections();
      // Runtime sidebar rows (including virtual decks) may be projected after
      // the initial Collection markup.  Restore after that projection so a
      // remembered row has a DOM target when the state is applied.
      var self = this;
      setTimeout(function () {
        try {
          if (self._collectionMountGeneration !== mountGeneration) return;
          if (self._sidebarController && typeof self._sidebarController.restoreSidebarState === "function") {
            self._sidebarController.restoreSidebarState();
          }
        } catch (e) {
          console.warn("[Collection] sidebar state restore failed", e);
        }
      }, 150);
      this.forceRefreshCollectionBrowserOnEnter();
      this.UpdateViewer();
    });
  },

  // Refreshes the browser when Collection becomes active.

  // This is deliberately a browser refresh, not a direct card load.  The
  // cardfile:items event is the canonical signal that a folder's files are loaded;
  // it rebuilds the gallery/carousel and then replays the remembered card
  // selection.  Loading a card before that event races the gallery reset and can
  // leave the visible carousel and ApplicationState disagreeing.

  forceRefreshCollectionBrowserOnEnter: function () {
    var browser = this.cardFileBrowser;
    if (!browser) return;

    var restoreToken = ++this._collectionRestoreToken;

    try {
      if (typeof browser.updateSteamStuffBadges === "function") browser.updateSteamStuffBadges();
    } catch (_) { }

    var remembered = this._restoreRememberedCollectionRoute && this.GetRememberedCollectionCardIdentity
      ? this.GetRememberedCollectionCardIdentity()
      : null;
    var rememberedScope = remembered && remembered.scope ? String(remembered.scope) : (browser.options && browser.options.scope ? String(browser.options.scope) : "");
    var folderToSelect = remembered && remembered.folder ? this.normalizeFolderForCardFileBrowserScope(remembered.folder, rememberedScope) : (browser.state && browser.state.selectedFolder ? String(browser.state.selectedFolder) : "");
    var browserScope = browser.options && browser.options.scope ? String(browser.options.scope) : "";
    var rememberedIsVirtual = /^(collections|collection|virtual-folder|virtual-reference)$/i.test(rememberedScope) ||
      /^(collections|collection|virtual-folder|virtual-reference)$/i.test(browserScope) ||
      !!(remembered && (remembered.virtual_folder_id || remembered.virtualFolderId || remembered.manifestId)) ||
      !!(browser.options && (browser.options.virtualFolderId || browser.options.virtual_folder_id));

    if (remembered && remembered.folder && remembered.file) {
      this._pendingRememberedCollectionSelection = Object.assign({}, remembered);
      this._selectCurrentCardAfterNextItems = true;
      try {
        if (browser.options) {
          browser.options.scope = remembered.scope || browser.options.scope || "";
          browser.options.parent = remembered.parent || browser.options.parent || "";
        }
        if (browser.state) browser.state.selectedFolder = folderToSelect;
      } catch (_) { }
    } else {
      this._selectCurrentCardAfterNextItems = true;
    }

    // Collection/deck manifests are virtual galleries.  The remembered card
    // identity may still contain folder/file fields for Forge handoff, but
    // sending those fields through CardFileBrowser.selectFolder() would call
    // Cinter.GetFolderContents() with scope="collections", which is not a
    // physical Cinter gallery query.  The sidebar controller replays the saved
    // virtual row and owns that gallery route instead.
    if (rememberedIsVirtual) {
      this._selectCurrentCardAfterNextItems = false;
      return;
    }

    var self = this;
    setTimeout(function () {
      try {
        if (restoreToken !== self._collectionRestoreToken) return;
        var activeScope = browser.options && browser.options.scope ? String(browser.options.scope).toLowerCase() : "";
        var activeVirtualFolder = browser.options && (browser.options.virtualFolderId || browser.options.virtual_folder_id);
        var routeChangedToVirtual = /^(collections|collection|virtual-folder|virtual-reference)$/i.test(activeScope) || !!activeVirtualFolder;
        if (routeChangedToVirtual) {
          // The sidebar route replay owns virtual galleries.  This delayed
          // physical refresh was scheduled before that replay and must not
          // send a virtual scope through Cinter.GetFolderContents().
          return;
        }
        if (folderToSelect && typeof browser.selectFolder === "function") {
          // Do not use silent here.  The cardfile:items event is what rebuilds
          // the gallery/carousel and replays the remembered selected card.
          browser.selectFolder(folderToSelect);
        } else if (typeof browser.refresh === "function") {
          browser.refresh();
        }
      } catch (e) {
        console.warn("[Collection] force refresh on enter failed", e);
      }
      try { self.syncCardfileSelectableCards(); } catch (_) { }
    }, 75);
  },

  // Invalidates delayed physical gallery work when a newer sidebar route or
  // handoff becomes authoritative.  This follows the existing Collection
  // request-id pattern instead of introducing a separate async abstraction.
  invalidateCollectionRestore: function () {
    this._collectionRestoreToken += 1;
    return this._collectionRestoreToken;
  },

  ensureInitialSelection: function () {
    // 1) Restore the Cinter-owned saved Collection identity first.  Do not load it
    // directly here, because cardfile:items from the folder refresh owns the
    // gallery/carousel rebuild.  Loading before that event can be cancelled by
    // the gallery-change reset.
    var remembered = this._restoreRememberedCollectionRoute && this.GetRememberedCollectionCardIdentity
      ? this.GetRememberedCollectionCardIdentity()
      : null;
    if (remembered && remembered.folder && remembered.file) {
      try {
        if (this.cardFileBrowser && this.cardFileBrowser.options) {
          this.cardFileBrowser.options.scope = remembered.scope || this.cardFileBrowser.options.scope || "";
          this.cardFileBrowser.options.parent = remembered.parent || this.cardFileBrowser.options.parent || "";
          var rememberedFolderForBrowser = this.normalizeFolderForCardFileBrowserScope(remembered.folder, this.cardFileBrowser.options.scope || remembered.scope || "");
          if (this.cardFileBrowser.state) this.cardFileBrowser.state.selectedFolder = rememberedFolderForBrowser || this.cardFileBrowser.state.selectedFolder || null;
        }
      } catch (_) { }
      this._pendingRememberedCollectionSelection = Object.assign({}, remembered);
      this._selectedCardFileContext = Object.assign({}, remembered);
      this._selectedCardUciHint = String(remembered.uci || remembered.file || "").replace(/\.(jpg|jpeg)$/i, "");
      this.renderEmptyPanel();
      return;
    }
    // 2) If we already have folder items cached from the browser, pick first
    if (this._lastCardfileItems && this._lastCardfileItems.length) {
      this.selectFirstFromItems(this._lastCardfileItems);
      return;
    }

    // 3) Otherwise, show empty (stable), and wait for cardfile:items to arrive
    //      (hookCardfileItemsOnce will call selectFirstFromItems when ready)
    this.renderEmptyPanel();
  },

  selectFirstFromItems: function (items) {
    // Picks the newest valid card from items.
    if (!Array.isArray(items) || !items.length) return;

    // match your CardFileBrowser filtering rules: jpg/jpeg, not *_original
    let chosen = null;
    let chosenTime = -1;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.name) continue;
      const ext = String(it.ext || "").toLowerCase();
      if (ext !== ".jpg" && ext !== ".jpeg") continue;
      const base = it.name.replace(/\.(jpg|jpeg)$/i, "");
      if (/_original$/i.test(base)) continue;

      let t = Date.parse(it.created || "");
      if (!isFinite(t)) t = 0;
      if (!chosen || t > chosenTime) {
        chosen = it;
        chosenTime = t;
      }
    }
    if (!chosen) return;

    this.loadCardFromBrowserFile(
      chosen.folder || "",
      chosen.name || "",
      chosen.name ? chosen.name.replace(/\.(jpg|jpeg)$/i, "") : "",
      (this.cardFileBrowser && this.cardFileBrowser.options) ? String(this.cardFileBrowser.options.parent || "") : ""
    );
  },
  getCardFileBrowserOptionsForSection: function (sectionName) {
    // Use CollectionDataKinds registry for section-to-scope mapping
    if (typeof CollectionDataKinds !== "undefined") {
      var contract = CollectionDataKinds.getSectionContract(sectionName);
      if (contract) {
        return { scope: contract.scope, parent: contract.parent };
      }
    }

    // Fallback: legacy inline mapping
    if (this.isSourceCardScope && this.isSourceCardScope(sectionName)) {
      return { scope: this.normalizeSourceCardScope(sectionName), parent: "" };
    }
    if (sectionName === "source" || sectionName === "sources" || sectionName === "source cards") {
      return { scope: "source", parent: "" };
    }
    if (sectionName === "workshop" || sectionName === "steam_workshop" || sectionName === "steam workshop") {
      return { scope: "workshop", parent: "" };
    }
    if (sectionName === "tcg" || sectionName === "experience cards" || sectionName === "experience") {
      return { scope: "tcg", parent: "" };
    }
    if (sectionName === "craftmaster" || sectionName === "craft master") {
      return { scope: "craftmaster", parent: "" };
    }
    return { scope: "control", parent: "" };
  },


  normalizeFolderForCardFileBrowserScope: function (folder, scope) {
    folder = String(folder || "").trim();
    var scopeLower = String(scope || "").trim().toLowerCase();
    if (scopeLower === "craftmaster") return folder.replace(/^Cards\//i, "").replace(/^CRAFTMASTER\//i, "");
    if (scopeLower === "tcg") return folder.replace(/^Cards\//i, "").replace(/^TCG\//i, "");
    if (scopeLower === "control" || scopeLower === "control_cards" || scopeLower === "aictrl" || scopeLower === "ai") return folder.replace(/^Cards\//i, "").replace(/^AICTRL-Full\//i, "").replace(/^Control\//i, "");
    return folder;
  },


  inferCollectionScopeFromFolderContext: function (folder, parent, scope, section) {
    var rawFolder = String(folder || "").trim();
    var rawParent = String(parent || "").trim();
    var rawScope = String(scope || "").trim();
    var rawSection = String(section || "").trim();
    var joined = [rawParent, rawScope, rawSection, rawFolder].join("/").toLowerCase();
    var leaf = rawFolder.split("/").filter(Boolean).pop() || rawFolder;

    // An explicit Pack gallery scope wins over product names such as CraftMaster.
    if (["steam-packs", "published-story-packs", "published-packs"].includes(rawScope.toLowerCase())) return rawScope.toLowerCase();
    if (joined.indexOf("craftmaster") >= 0 || joined.indexOf("craft master") >= 0 || /^craftmaster$/i.test(rawScope)) return "craftmaster";
    if (joined.indexOf("tcg") >= 0 || /^tcg$/i.test(rawScope)) return "tcg";

    // Control-card folders are often only "Silver"/"Gold" after the
    // gallery endpoint normalizes the AICTRL-Full parent away.  Treat those as
    // authoritative control folders even if an older CraftMaster scope is still
    // present on CardFileBrowser during a workspace return.
    if (/^(silver|gold|orange|peach|purple|red|yellow)$/i.test(leaf)) return "control";
    if (joined.indexOf("aictrl") >= 0 || joined.indexOf("control cards") >= 0 || joined.indexOf("control") >= 0 || /^control$/i.test(rawScope)) return "control";

    return rawScope || "control";
  },

  clearPendingRememberedSelectionForUserFolderChoice: function () {
    this._pendingRememberedCollectionSelection = null;
    this._selectCurrentCardAfterNextItems = true;
    this._lastLoadedCardfileGalleryKey = "";
  },

  setCardFileBrowserSection: function (sectionName, options) {
    if (!this.cardFileBrowser) return;
    var opts = this.getCardFileBrowserOptionsForSection(sectionName);
    var behavior = options || {};
    var contextKind = this.GetForgeTemplateKindForGalleryContext(sectionName, "", opts.parent, opts.scope);
    if (contextKind) this.SetCurrentCollectionCardTypeForForge(contextKind);

    // Delegate treeList management to the wrapper
    var currentScope = String(opts.scope || "").toLowerCase();
    if (!this._controlCardfileTreeList) {
      var treeList = this.cardFileBrowser.getTreeList();
      if (treeList) this._controlCardfileTreeList = treeList;
    }
    this.cardFileBrowser.setTreeListScope(currentScope === "control" ? this._controlCardfileTreeList : null);

    // Use public API to set options
    this.cardFileBrowser.setOptions({ scope: opts.scope, parent: opts.parent });
    this.cardFileBrowser.setState({ selectedFolder: null });

    if (behavior.refresh === false) return;

    if (currentScope === "control") {
      this.cardFileBrowser.refresh();
      return;
    }
  },

  selectFirstFolderForSection: function (sectionName) {
    if (!this.cardFileBrowser) return;
    var opts = this.getCardFileBrowserOptionsForSection(sectionName);
    var cinter = this.gCinter || window.Cinter;
    if (!cinter || typeof cinter.GetFolderList !== "function") return;

    cinter.GetFolderList({ scope: opts.scope, parent: opts.parent }, (payload) => {
      var folders = Array.isArray(payload && payload.folders) ? payload.folders : [];
      if (!folders.length) {
        if (this.cardFileBrowser && typeof this.cardFileBrowser.renderItems === "function") {
          this.cardFileBrowser.renderItems([], "");
        }
        return;
      }

      folders.sort(function (a, b) {
        var an = String((a && (a.leaf || a.displayName || a.name)) || "");
        var bn = String((b && (b.leaf || b.displayName || b.name)) || "");
        return an.localeCompare(bn);
      });

      var first = folders[0] && folders[0].name ? String(folders[0].name) : "";
      if (first && this.cardFileBrowser && typeof this.cardFileBrowser.selectFolder === "function") {
        this.cardFileBrowser.selectFolder(first);
      }
    });
  },

  requestSteamDlcGalleryPlaceholder: function (folderName) {
    var folder = String(folderName || "DLCs").trim() || "DLCs";
    var request = {
      scope: "steam",
      parent: "DLC",
      folder: folder
    };

    // Placeholder call path for Steam DLC galleries.
    // Keep this request object/entrypoint so wiring real DLC folders later is a
    // drop-in replacement here.

    this.renderCardFileBrowserPlaceholderGallery(request);
  },

  requestSteamWorkshopGalleryPlaceholder: function (folderName) {
    var folder = String(folderName || "Workshop").trim() || "Workshop";
    var request = {
      scope: "steam",
      parent: "Workshop",
      folder: folder
    };

    // Placeholder call path for Steam Workshop galleries.
    // Replace this with the real folder/content fetch when Workshop cards exist.

    this.renderCardFileBrowserPlaceholderGallery(request);
  },

  requestSteamTradingCardsGalleryPlaceholder: function (folderName) {
    var folder = String(folderName || "Trading Cards").trim() || "Trading Cards";
    var request = {
      scope: "steam",
      parent: "TradingCards",
      folder: folder
    };


    // Placeholder call path for Steam Trading Cards galleries.
    // Replace this with the real folder/content fetch when those cards exist.

    this.renderCardFileBrowserPlaceholderGallery(request);
  },

  renderCardFileBrowserPlaceholderGallery: function (request) {
    if (!this.cardFileBrowser) return;

    var folder = request && request.folder ? String(request.folder) : "DLCs";

    // Use wrapper's public API for placeholder rendering
    this.cardFileBrowser.renderPlaceholder(folder, []);
  },
  // Routes sidebar folder clicks to the correct gallery scope.
  bindCollectionSectionRouting: function () {
    return this._sidebarController.bindCollectionSectionRouting(this.cardFileBrowser);
  },


  getSidebarSectionByTitle: function (title, occurrenceIndex) {
    var root = document.getElementById("collection-workspace") || document;
    var wanted = String(title || "").trim().toLowerCase();
    var matches = [];
    var selector = ".collection-panel__title, .card__title, .sidebar-item__title";
    var titles = root.querySelectorAll ? root.querySelectorAll(selector) : [];

    for (var i = 0; i < titles.length; i++) {
      var node = titles[i];
      var text = String(node.textContent || "").trim().toLowerCase();
      if (text !== wanted) continue;
      var item = null;
      if (node.closest) {
        item = node.closest(".collection-panel") || node.closest(".collection-sidebar-panel") || node.closest(".sidebar-item");
      }
      if (item) matches.push(item);
    }

    var index = Number(occurrenceIndex || 0);
    if (!isFinite(index) || index < 0) index = 0;
    return matches[index] || null;
  },

  // Look up a sidebar section by stable sectionKey attribute.
  // Falls back to title-based lookup when sectionKey is not available.
  getSidebarSectionByKey: function (sectionKey, occurrenceIndex) {
    var root = document.getElementById("collection-workspace") || document;
    var wanted = String(sectionKey || "").trim().toLowerCase();
    if (!wanted) return null;

    // Try data-section-key first (Phase 2 sidebar panel metadata)
    var panels = root.querySelectorAll ? root.querySelectorAll("[data-section-key]") : [];
    try { console.log("[Collection] Found", panels.length, "[data-section-key] panels"); } catch (_) { }
    for (var i = 0; i < panels.length; i++) {
      var key = String(panels[i].getAttribute("data-section-key") || "").toLowerCase();
      if (key === wanted) {
        var index = Number(occurrenceIndex || 0);
        if (!isFinite(index) || index < 0) index = 0;
        // Return the panel at the matching index among sectionKey matches
        var count = 0;
        for (var j = 0; j < panels.length; j++) {
          var k = String(panels[j].getAttribute("data-section-key") || "").toLowerCase();
          if (k === wanted) {
            if (count === index) return panels[j];
            count++;
          }
        }
        return null;
      }
    }

    // Fallback: look up by title text
    return this.getSidebarSectionByTitle(sectionKey, occurrenceIndex);
  },

  // Ensures the global menu (all card types) exists.
  ensureGlobalCollectionActionMenu: function () {
    return this._sidebarController.ensureGlobalCollectionActionMenu();
  },


  // Uses the same rendering pattern as ensureGlobalCollectionActionMenu but aggregates
  // every entry from _sectionActionRegistry so Button 2 shows the full list.
  // Creates a per-panel action menu for the given section.
  ensurePanelMenuForSection: function (sectionKey, triggerEl) {
    return this._sidebarController.ensurePanelMenuForSection(sectionKey, triggerEl);
  },


  _showPanelMenu: function (menu, triggerEl) {
    // Position panel menu near its trigger button.
    if (!triggerEl || !triggerEl.getBoundingClientRect) return;
    var rect = triggerEl.getBoundingClientRect();
    menu.style.display = "block";
    var width = menu.offsetWidth || 190;
    var left = Math.max(8, Math.min((window.innerWidth || 0) - width - 8, rect.right - width));
    var top = rect.bottom + 6;
    // Keep within viewport vertically
    if (top + menu.offsetHeight > window.innerHeight) {
      top = rect.top - menu.offsetHeight - 6;
    }
    menu.style.left = left + "px";
    menu.style.top = top + "px";
  },
  // Ensures a "+" button exists for the sidebar section and binds it.
  ensureActionMenuForSidebarSection: function (title, occurrenceIndex, sectionKey) {
    return this._sidebarController.ensureActionMenuForSidebarSection(title, occurrenceIndex, sectionKey);
  },

  // Ensures all action menus (global + per-panel) exist.
  ensureCollectionActionMenus: function () {
    return this._sidebarController.ensureCollectionActionMenus();
  },

  // Normalizes a value to a source card scope string.
  normalizeSourceCardScope: function (value) {
    return this._sidebarController.normalizeSourceCardScope(value);
  },

  // Checks if a value normalizes to a source card scope.
  isSourceCardScope: function (value) {
    return this._sidebarController.isSourceCardScope(value);
  },

  // Canonical Source Card rows - deterministic UI buckets.
  getSourceCardTypeDefs: function () {
    return this._sidebarController.getSourceCardTypeDefs();
  },

  // Counts cards in a /gallery payload.
  countCardsInGalleryPayload: function (payload) {
    return this._sidebarController.countCardsInGalleryPayload(payload);
  },

  // Returns section config for runtime sidebar operations.
  getRuntimeSidebarSectionConfig: function (sectionName) {
    return this._sidebarController.getRuntimeSidebarSectionConfig(sectionName);
  },

  // Ensures a children group element exists in the panel body.
  ensureSidebarChildrenGroup: function (sectionItem) {
    return this._sidebarController.ensureSidebarChildrenGroup(sectionItem);
  },

  // Renders deterministic Source Card rows with counts.
  renderSourceSidebarRows: function (countsByScope) {
    return this._sidebarController.renderSourceSidebarRows(countsByScope);
  },


  // Renders runtime folder rows for a section.
  renderRuntimeSidebarFolders: function (sectionName, folders) {
    return this._sidebarController.renderRuntimeSidebarFolders(sectionName, folders);
  },

  // Fetches folder lists from /gallery API for a section.
  fetchRuntimeSidebarFolders: function (sectionName) {
    return this._sidebarController.fetchRuntimeSidebarFolders(sectionName, this.gCinter);
  },

  // Refreshes runtime sidebar sections (Source, TCG, CraftMaster).
  refreshRuntimeSidebarCardSections: function () {
    return this._sidebarController.refreshRuntimeSidebarCardSections(this.gCinter);
  },


  ensureCardFileBrowser: function () {
    // The cardfile finder partial renders an element with id you control.
    // In your template you used:
    // {{ partial "components/cardfilefinder.html" (dict "id" $finderCardfileID "scope" "cards") }}

    const root = document.getElementById("collection-cardfile");
    if (!root) {
      console.warn("[Collection] cardfile root not found (#collection-cardfile).");
      return;
    }

    // Avoid double-init
    if (root.__cardFileBrowser) {
      this.cardFileBrowser = root.__cardFileBrowser;
      this._controlCardfileTreeList = this.cardFileBrowser.getTreeList() || this._controlCardfileTreeList || null;
      this.bindCollectionSectionRouting();
      this.ensureCollectionActionMenus();
      return;
    }

    if (typeof CollectionCardFileBrowser !== "function") {
      console.warn("[Collection] CollectionCardFileBrowser constructor missing (script not loaded / syntax error).");
      return;
    }

    // Collection opens on Experience Cards.  This is the neutral creation
    // surface for CinterForge now; Control Cards remain available explicitly
    // from their sidebar section, but must not be the implicit Collection route.
    // Vault/Cards is the existing Collection route for all locally owned Cards.
    const options = this._vaultOnly ? { scope: "cards", parent: "", vaultOnly: true } : this.getCardFileBrowserOptionsForSection("tcg");
    const browser = new CollectionCardFileBrowser(this.gCinter, root, options);
    root.__cardFileBrowser = browser;
    this.cardFileBrowser = browser;
    this._controlCardfileTreeList = browser.getTreeList() || this._controlCardfileTreeList || null;
    this.bindCollectionSectionRouting();
    this.ensureCollectionActionMenus();
    this.applyCardfileGridMode();

    // Initialize CardLabelManager for visual card labeling
    try {
      if (typeof CardLabelManager === "function") {
        var labelMgr = root.__cardLabelManager;
        if (!labelMgr) {
          labelMgr = new CardLabelManager(this.gCinter, root);
          root.__cardLabelManager = labelMgr;
          labelMgr.init();
        } else if (typeof labelMgr.init === "function") {
          labelMgr.init();
        }

        if (!root.__cardLabelEventsBound) {
          root.__cardLabelEventsBound = true;
          // Listen for cardfile:rendered to reconcile labels on gallery updates
          root.addEventListener("cardfile:rendered", () => {
            if (labelMgr) labelMgr.reconcileCards(root);
            try {
              this.renderLabelFilterChips();
              this.applyLabelFilter(labelMgr && labelMgr.activeFilters ? labelMgr.activeFilters : {}, { skipToolbarRefresh: true });
              this.syncLabelFilterToolbar();
            } catch (_) { }
          });

          // Selection should close transient label UI, not remove visible labels.
          root.addEventListener("cardfile:select", () => {
            if (labelMgr) labelMgr.removeLabelPicker();
          });
        }

        this.cardLabelManager = labelMgr;
        if (browser) browser.__cardLabelManager = labelMgr;

        // Initialize the label filter bar UI
        try { this.initLabelFilterBar(); } catch (_) { }
      }
    } catch (_) { }
  },
  ensureCardPopover: function () {
    const root = document.getElementById("collection-cardfile");
    if (!root) {
      console.warn("[Collection] cardpopover root not found (#collection-cardfile).");
      return;
    }

    if (root.__cardPopover) {
      this.cardPopover = root.__cardPopover;
      this.cardPopoverHost = root;
      return;
    }

    if (typeof CardPopover !== "function") {
      console.warn("[Collection] CardPopover constructor missing (script not loaded / syntax error).");
      return;
    }

    var template = document.querySelector("#collection-cardpopover-template");
    var existingPopover = root.querySelector("[data-cardpopover]");
    var popoverOpts = {
      fileBaseUrls: [this.viewerServiceBase],
      renderRoot: document.body || root,
      template: template
    };
    if (existingPopover) {
      popoverOpts.popoverEl = existingPopover;
    }

    this.cardPopover = new CardPopover(this.gCinter, root, popoverOpts);
    root.__cardPopover = this.cardPopover;
    this.cardPopoverHost = root;
  },
  loadCardfileGridMode: function () {
    try {
      var saved = window.localStorage ? window.localStorage.getItem(this.cardfileGridStorageKey) : "";
      if (saved === "actual" || saved === "medium" || saved === "small") {
        return saved;
      }
      // Backward compatibility for previous 2-state values.
      if (saved === "comfortable") return "medium";
      return "small";
    } catch (_) {
      return "small";
    }
  },
  saveCardfileGridMode: function () {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(this.cardfileGridStorageKey, this.cardfileGridMode);
      }
    } catch (_) { }
  },
  bindCardfileGridToggle: function () {
    var options = document.querySelectorAll("[data-cardfile-grid-option][data-cardfile-grid-mode]");
    if (!options || !options.length) return;

    options.forEach((btn) => {
      if (btn.__collectionGridToggleBound) return;
      btn.__collectionGridToggleBound = true;

      btn.addEventListener("click", () => {
        var mode = String(btn.getAttribute("data-cardfile-grid-mode") || "").trim().toLowerCase();
        if (!mode) return;
        if (mode !== "small" && mode !== "medium" && mode !== "actual") return;

        this.cardfileGridMode = mode;
        this.applyCardfileGridMode();
        this.saveCardfileGridMode();
      });
    });

    this.applyCardfileGridMode();
  },

  // ============================
  //  Label Filter Bar Wiring
  // ============================
  initLabelFilterBar: function () {
    var self = this;
    var root = document.getElementById("collection-workspace");
    if (!root || !this.cardLabelManager) return;

    var filterBar = root.querySelector("[data-label-filter-bar]");
    var chipsContainer = root.querySelector("[data-label-filter-chips]");
    var toggleBtn = root.querySelector("[data-label-filter-toggle]");

    if (!filterBar) return;
    if (root.__collectionLabelFilterBound) {
      this.renderLabelFilterChips();
      this.syncLabelFilterToolbar();
      return;
    }
    root.__collectionLabelFilterBound = true;
    this._labelFilterBound = true;

    this.renderLabelFilterChips();
    this.syncLabelFilterToolbar();

    this._labelFilterAddHandler = function () {
      self.renderLabelFilterChips();
      self.syncLabelFilterToolbar();
    };

    this._labelFilterRemoveHandler = function () {
      self.renderLabelFilterChips();
      if (self.toolbar && typeof self.toolbar._applyFilters === "function") self.toolbar._applyFilters();
      else self.applyLabelFilter(self.cardLabelManager.activeFilters || {});
      self.syncLabelFilterToolbar();
    };

    this._labelFilterChangeHandler = function (e) {
      var activeFilters = e && e.detail ? e.detail.activeFilters : {};
      self.cardLabelManager.activeFilters = activeFilters || {};
      if (self.toolbar && typeof self.toolbar._applyFilters === "function") self.toolbar._applyFilters();
      else self.applyLabelFilter(activeFilters);
      self.renderLabelFilterChips();
      self.cardfileLabelFilterExpanded = Object.keys(activeFilters || {}).length ? false : self.cardfileLabelFilterExpanded;
      self.syncLabelFilterToolbar();
    };

    this._labelFilterClearedHandler = function () {
      if (self.cardLabelManager) self.cardLabelManager.activeFilters = {};
      if (self.toolbar && typeof self.toolbar._applyFilters === "function") self.toolbar._applyFilters();
      else self.applyLabelFilter({});
      self.renderLabelFilterChips();
      self.cardfileLabelFilterExpanded = false;
      self.syncLabelFilterToolbar();
    };

    document.addEventListener("cardlabel:add", this._labelFilterAddHandler);
    document.addEventListener("cardlabel:remove", this._labelFilterRemoveHandler);
    document.addEventListener("cardlabel:filter-change", this._labelFilterChangeHandler);
    document.addEventListener("cardlabels:cleared", this._labelFilterClearedHandler);

    if (toggleBtn && !toggleBtn.__collectionLabelFilterToggleBound) {
      toggleBtn.__collectionLabelFilterToggleBound = true;
      toggleBtn.addEventListener("click", function () {
        var activeFilters = self.cardLabelManager.activeFilters || {};
        if (Object.keys(activeFilters).length) {
          self.cardLabelManager.activeFilters = {};
          self.cardfileLabelFilterExpanded = false;
          if (self.toolbar && typeof self.toolbar._applyFilters === "function") self.toolbar._applyFilters();
          else self.applyLabelFilter({});
          self.renderLabelFilterChips();
          self.syncLabelFilterToolbar();
          return;
        }

        self.cardfileLabelFilterExpanded = !self.cardfileLabelFilterExpanded;
        self.syncLabelFilterToolbar();
      });
    }

    if (chipsContainer && !chipsContainer.__collectionLabelFilterWheelBound) {
      chipsContainer.__collectionLabelFilterWheelBound = true;
      chipsContainer.addEventListener("wheel", function (e) {
        var maxScroll = chipsContainer.scrollWidth - chipsContainer.clientWidth;
        if (maxScroll <= 0) return;

        var delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (!delta) return;

        var nextScroll = Math.max(0, Math.min(maxScroll, chipsContainer.scrollLeft + delta));
        if (nextScroll === chipsContainer.scrollLeft) return;

        e.preventDefault();
        chipsContainer.scrollLeft = nextScroll;
      }, { passive: false });
    }
  },

  syncLabelFilterToolbar: function () {
    var root = document.getElementById("collection-workspace");
    if (!root || !this.cardLabelManager) return;

    var filterBar = root.querySelector("[data-label-filter-bar]");
    var chipsContainer = root.querySelector("[data-label-filter-chips]");
    var toggleBtn = root.querySelector("[data-label-filter-toggle]");
    var allLabels = this.cardLabelManager.getAllLabels();
    var activeFilters = this.cardLabelManager.activeFilters || {};
    var hasLabels = allLabels.length > 0;
    var hasActiveFilter = Object.keys(activeFilters).length > 0;
    var isExpanded = !!this.cardfileLabelFilterExpanded && hasLabels && !hasActiveFilter;

    if (!filterBar) return;

    filterBar.hidden = !hasLabels;
    filterBar.setAttribute("data-expanded", isExpanded ? "true" : "false");
    filterBar.setAttribute("data-active", hasActiveFilter ? "true" : "false");

    if (chipsContainer) {
      chipsContainer.hidden = false;
      chipsContainer.setAttribute("aria-hidden", isExpanded ? "false" : "true");
    }

    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", isExpanded ? "true" : "false");
      toggleBtn.setAttribute("aria-pressed", hasActiveFilter ? "true" : "false");
      toggleBtn.setAttribute("data-active", hasActiveFilter ? "true" : "false");
      toggleBtn.setAttribute("title", hasActiveFilter ? "Clear label filter" : "Filter by labels");
      toggleBtn.setAttribute("aria-label", hasActiveFilter ? "Clear label filter" : "Filter by labels");
    }
  },

  renderLabelFilterChips: function () {
    var root = document.getElementById("collection-workspace");
    if (!root || !this.cardLabelManager) return;

    var chipsContainer = root.querySelector("[data-label-filter-chips]");
    if (!chipsContainer) return;

    var allLabels = this.cardLabelManager.getAllLabels();
    if (!allLabels.length) {
      chipsContainer.innerHTML = "";
      return;
    }

    chipsContainer.innerHTML = "";
    var activeFilters = this.cardLabelManager.activeFilters || {};

    for (var i = 0; i < allLabels.length; i++) {
      var lbl = allLabels[i];
      var chip = document.createElement("span");
      var labelKey = lbl.id || lbl.text;
      chip.className = "label-filter-chip" + (activeFilters[labelKey] ? " is-active-filter" : "");
      chip.setAttribute("data-label-filter", labelKey);

      var colorDot = document.createElement("span");
      colorDot.style.width = "8px";
      colorDot.style.height = "8px";
      colorDot.style.borderRadius = "50%";
      colorDot.style.backgroundColor = lbl.color;
      colorDot.style.flexShrink = "0";

      var textSpan = document.createElement("span");
      textSpan.textContent = lbl.text + " (" + lbl.count + ")";

      chip.appendChild(colorDot);
      chip.appendChild(textSpan);

      // Click to toggle filter
      (function (labelKey) {
        chip.addEventListener("click", function () {
          this.cardLabelManager.toggleFilter(labelKey);
        }.bind(this));
      })(labelKey);

      chipsContainer.appendChild(chip);
    }
  },

  applyLabelFilter: function (activeFilters, options) {
    var root = document.getElementById("collection-cardfile");
    if (!root || !this.cardLabelManager) return;
    options = options || {};

    this.cardLabelManager.activeFilters = activeFilters || {};
    activeFilters = this.cardLabelManager.activeFilters;
    var filterKeys = Object.keys(activeFilters);
    if (!options.skipToolbarRefresh && this.toolbar && typeof this.toolbar._applyFilters === "function") {
      this.toolbar._applyFilters();
      return;
    }

    var galleryWall = root.querySelector("[name='cardfile']") || root.querySelector(".gallery-wall");
    if (galleryWall) {
      galleryWall.classList.toggle("is-label-filtering", !!filterKeys.length);
    }

    var cards = root.querySelectorAll ? root.querySelectorAll("[name='cardfile-card']") : [];
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var cardKey = this.getCardfileSelectionKeyForCard(card);
      if (!cardKey) continue;

      var hasAllFilters = this.cardLabelManager.matchesCardKey ? this.cardLabelManager.matchesCardKey(cardKey, activeFilters) : true;

      card.classList.toggle("label-match", hasAllFilters);
    }
  },

  bindCardfileSelectionMode: function () {
    // Cinter replaces the workspace markup on every workspace change. Resolve the
    // current Collection controls on each entry; node-level binding guards below
    // prevent duplicate listeners when this is called against the same markup.
    var root = document.getElementById("collection-workspace");
    if (!root) return;

    this._cardfileSelectTrigger = root.querySelector("[data-cardfile-select-trigger]");
    this._cardfileSelectGroup = root.querySelector("[data-cardfile-select-group]");
    this._cardfileSelectCount = root.querySelector("[data-cardfile-select-count]");
    this._cardfileSelectActions = root.querySelector("[data-cardfile-select-actions]");
    this._cardfileSelectAll = root.querySelector("[data-cardfile-select-all]");
    this._cardfileSelectDelete = root.querySelector("[data-cardfile-select-delete]");
    this._cardfileSelectShare = root.querySelector("[data-cardfile-select-share]");
    this._cardfileSelectCollectFolder = root.querySelector("[data-cardfile-select-collect-folder]");
    this._cardfileSelectBrewery = root.querySelector("[data-cardfile-select-brewery]");
    this._cardfileSelectSteamWorkshop = root.querySelector("[data-cardfile-select-steam-workshop]");
    this._cardfileSelectCancel = root.querySelector("[data-cardfile-select-cancel]");
    this._cardfileDeleteConfirmDialog = document.getElementById("collection-delete-confirm-dialog");
    this._cardfileDeleteConfirmDescription = this._cardfileDeleteConfirmDialog && this._cardfileDeleteConfirmDialog.querySelector ? this._cardfileDeleteConfirmDialog.querySelector("#collection-delete-confirm-description") : null;
    this._cardfileDeleteConfirmCount = this._cardfileDeleteConfirmDialog && this._cardfileDeleteConfirmDialog.querySelector ? this._cardfileDeleteConfirmDialog.querySelector("[data-cardfile-delete-count]") : null;
    this._cardfileDeleteConfirmCancel = this._cardfileDeleteConfirmDialog && this._cardfileDeleteConfirmDialog.querySelector ? this._cardfileDeleteConfirmDialog.querySelector("[data-cardfile-delete-cancel]") : null;
    this._cardfileDeleteConfirmDelete = this._cardfileDeleteConfirmDialog && this._cardfileDeleteConfirmDialog.querySelector ? this._cardfileDeleteConfirmDialog.querySelector("[data-cardfile-delete-confirm]") : null;

    if (this._cardfileSelectTrigger && !this._cardfileSelectTrigger.__collectionSelectBound) {
      this._cardfileSelectTrigger.__collectionSelectBound = true;
      this._cardfileSelectTrigger.addEventListener("click", (event) => {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        this.setCardfileSelectMode(!this.cardfileSelectMode);
      });
    }

    if (this._cardfileSelectCancel && !this._cardfileSelectCancel.__collectionSelectBound) {
      this._cardfileSelectCancel.__collectionSelectBound = true;
      this._cardfileSelectCancel.addEventListener("click", (event) => {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        this.setCardfileSelectMode(false);
      });
    }

    if (this._cardfileSelectAll && !this._cardfileSelectAll.__collectionSelectBound) {
      this._cardfileSelectAll.__collectionSelectBound = true;
      this._cardfileSelectAll.addEventListener("click", (event) => {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        this.toggleVisibleCardfileSelection();
        return false;
      });
    }

    if (this._cardfileSelectDelete && !this._cardfileSelectDelete.__collectionSelectBound) {
      this._cardfileSelectDelete.__collectionSelectBound = true;
      this._cardfileSelectDelete.addEventListener("click", (event) => {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        this.openCardfileDeleteConfirmDialog();
        return false;
      });
    }

    if (this._cardfileSelectShare && !this._cardfileSelectShare.__collectionSelectBound) {
      this._cardfileSelectShare.__collectionSelectBound = true;
      this._cardfileSelectShare.addEventListener("click", (event) => {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }

        // SHARE HANDLER:
        // Share selected cards via Steam Workshop or external link.
        // Placeholder: show "coming soon" toast until full implementation.

        var count = this.getCardfileSelectedCount();
        if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") {
          this.gCinter.UpdateStatusBar("Share is coming soon. Selected " + count + " card" + (count === 1 ? "" : "s") + ".", { origin: "Collection.Select", state: "info" });
        }
        return false;
      });
    }

    if (this._cardfileSelectCollectFolder && !this._cardfileSelectCollectFolder.__collectionSelectBound) {
      this._cardfileSelectCollectFolder.__collectionSelectBound = true;
      this._cardfileSelectCollectFolder.addEventListener("click", (event) => {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        return this.requestAddSelectedToContainer();
      });
    }

    if (this._cardfileSelectBrewery && !this._cardfileSelectBrewery.__collectionSelectBound) {
      this._cardfileSelectBrewery.__collectionSelectBound = true;
      this._cardfileSelectBrewery.addEventListener("click", (event) => {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        return this.sendSelectedCardsToBrewery();
      });
    }

    if (this._cardfileSelectSteamWorkshop && !this._cardfileSelectSteamWorkshop.__collectionSelectBound) {
      this._cardfileSelectSteamWorkshop.__collectionSelectBound = true;
      this._cardfileSelectSteamWorkshop.addEventListener("click", (event) => {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        return this.requestCreateSteamWorkshopFromSelection();
      });
    }
    this.bindCardfileSelectHoverStatuses();

    if (this._cardfileDeleteConfirmCancel && !this._cardfileDeleteConfirmCancel.__collectionSelectBound) {
      this._cardfileDeleteConfirmCancel.__collectionSelectBound = true;
      this._cardfileDeleteConfirmCancel.addEventListener("click", (event) => {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        this.closeCardfileDeleteConfirmDialog();
        if (this._cardfileDeleteConfirmFromCountStepper) {
          this._cardfileDeleteConfirmFromCountStepper = false;
          this.setCardfileSelectMode(false);
          this._clearSelections();
        }
      });
    }
    if (this._cardfileDeleteConfirmDelete && !this._cardfileDeleteConfirmDelete.__collectionSelectBound) {
      this._cardfileDeleteConfirmDelete.__collectionSelectBound = true;
      this._cardfileDeleteConfirmDelete.addEventListener("click", (event) => {
        // DELETE CONFIRM HANDLER:
        //    1) Remove virtual deck-card references from their manifest, or
        //       delete real selected card files via backend API.
        //    2) Refresh the active gallery folder view.
        //    3) Show toast/status for success/failure.
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }

        // Prevent double-click
        if (this._isDeletingCards) return;
        this._isDeletingCards = true;
        this._cardfileDeleteConfirmDelete.disabled = true;

        var self = this;
        var entries = this.getSelectedCardfileEntries();
        var virtualDeleteContext = this.getVirtualCardSelectionDeleteContext(entries);
        if (virtualDeleteContext) {
          this.deleteSelectedVirtualManifestCards(entries, virtualDeleteContext).finally(function () {
            self._isDeletingCards = false;
            self._cardfileDeleteConfirmFromCountStepper = false;
            self._cardfileDeleteConfirmDelete.disabled = !self.getCardfileSelectedCount();
            self.closeCardfileDeleteConfirmDialog();
          });
          return;
        }
        var ucis = [];
        for (var i = 0; i < entries.length; i++) {
          var uci = entries[i] && entries[i].uci ? String(entries[i].uci) : "";
          if (!uci && entries[i] && entries[i].base) {
            // Derive UCI from base name if not already set
            uci = String(entries[i].base).replace(/\.(jpg|jpeg)$/i, "");
          }
          if (uci) ucis.push(uci);
        }

        if (!ucis.length) {
          this._isDeletingCards = false;
          this._cardfileDeleteConfirmDelete.disabled = !this.getCardfileSelectedCount();
          this.closeCardfileDeleteConfirmDialog();
          return;
        }

        // Show loading state
        var statusMsg = "Deleting " + ucis.length + " card" + (ucis.length === 1 ? "" : "s") + "...";
        if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") {
          this.gCinter.UpdateStatusBar(statusMsg, { origin: "Collection.Select", state: "loading" });
        }

        // Call backend delete endpoint
        var viewerBase = this.viewerServiceBase || "http://127.0.0.1:20380";
        var deleteResult = null;  // Capture result for use in .finally()
        fetch(viewerBase + "/deleteCard", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ucis: ucis })
        }).then(function (resp) { return resp.json(); })
          .then(function (result) {
            deleteResult = result;  // Capture for finally block
            if (result && result.ok) {
              var deleted = result.deleted || 0;
              var failed = result.failed || 0;
              self._clearSelections();

              if (failed > 0) {
                statusMsg = "Deleted " + deleted + " card" + (deleted === 1 ? "" : "s") + ", failed to delete " + failed + ".";
              } else {
                statusMsg = "Successfully deleted " + deleted + " card" + (deleted === 1 ? "" : "s") + ".";
              }

              // Refresh the gallery to reflect changes
              self._refreshGalleryAfterDelete();
            } else {
              statusMsg = "Delete failed: " + (result && result.error ? String(result.error) : "Unknown error");
            }
          })
          .catch(function (err) {
            console.error("[Collection] Delete cards failed:", err);
            deleteResult = { ok: false, error: "Network error" };  // Capture for finally block
            statusMsg = "Delete failed: network error. Check server connection.";
          })
          .finally(function () {
            if (self.gCinter && typeof self.gCinter.UpdateStatusBar === "function") {
              self.gCinter.UpdateStatusBar(statusMsg, { origin: "Collection.Select", state: deleteResult && deleteResult.ok ? "info" : "error" });
            }
            self._isDeletingCards = false;
            self._cardfileDeleteConfirmDelete.disabled = !self.getCardfileSelectedCount();
            self.closeCardfileDeleteConfirmDialog();
            self.setCardfileSelectMode(false);
          });
      });  // closes addEventListener callback
    }  // closes outer if block

    if (!this._collectionSelectEscapeBound) {
      this._collectionSelectEscapeBound = true;
      document.addEventListener("keydown", (event) => {
        if (!this.cardfileSelectMode) return;
        if (!event || event.key !== "Escape") return;
        if (this._cardfileDeleteConfirmDialog && this._cardfileDeleteConfirmDialog.open) return;
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        this.setCardfileSelectMode(false);
      }, true);
    }

    this.bindCardfileSelectionCapture();

    this.syncCardfileSelectToolbar();
    this.syncCardfileSelectableCards();
  },
  bindCardfileSelectionCapture: function () {
    var root = document.getElementById("collection-cardfile");
    if (!root || !root.querySelector) return;
    var grid = root.querySelector("[data-cardfile-gallery-grid]");
    if (!grid || grid.__collectionSelectCaptureBound) return;

    grid.__collectionSelectCaptureBound = true;
    grid.addEventListener("click", (event) => {
      if (!this.cardfileSelectMode || !event || !event.target || !event.target.closest) return;
      var card = event.target.closest("[name='cardfile-card']");
      if (!card || !grid.contains(card)) return;
      try {
        event.preventDefault();
        event.stopImmediatePropagation();
      } catch (_) { }
      this.toggleCardfileSelectionForCard(card);
    }, true);

    grid.addEventListener("keydown", (event) => {
      if (!this.cardfileSelectMode || !event || !event.target || !event.target.closest) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      var card = event.target.closest("[name='cardfile-card']");
      if (!card || !grid.contains(card)) return;
      try {
        event.preventDefault();
        event.stopImmediatePropagation();
      } catch (_) { }
      this.toggleCardfileSelectionForCard(card);
    }, true);
  },
  setCardfileSelectMode: function (enabled) {
    var next = !!enabled;
    if (next === this.cardfileSelectMode) {
      this.syncCardfileSelectToolbar();
      this.syncCardfileSelectableCards();
      this.syncCardfileSelectActionState();
      return;
    }

    this.cardfileSelectMode = next;
    if (!next) {
      this.closeCardfileDeleteConfirmDialog();
      this.closeCollectionDeckMenu();
      this.cardfileSelectedCardKeys = Object.create(null);
    }

    this.syncCardfileSelectToolbar();
    this.syncCardfileSelectableCards();
    this.syncCardfileSelectActionState();
  },
  syncCardfileSelectToolbar: function () {
    var isSelectMode = !!this.cardfileSelectMode;
    var hasSelection = this.getCardfileSelectedCount() > 0;
    var workspace = document.getElementById("collection-workspace");
    var cardfileRoot = document.getElementById("collection-cardfile");

    if (workspace) workspace.classList.toggle("is-cardfile-select-mode", isSelectMode);
    if (cardfileRoot) cardfileRoot.classList.toggle("is-cardfile-select-mode", isSelectMode);
    if (this._cardfileSelectGroup) {
      this._cardfileSelectGroup.setAttribute("data-select-mode", isSelectMode ? "true" : "false");
      this._cardfileSelectGroup.setAttribute("data-has-selection", hasSelection ? "true" : "false");
    }

    // Select stays visible until a card is selected; the action tray opens in
    // select mode so Select All is available before individual card selection.
    if (this._cardfileSelectTrigger) {
      this._cardfileSelectTrigger.hidden = false;
      this._cardfileSelectTrigger.setAttribute("data-visible", isSelectMode && hasSelection ? "false" : "true");
      this._cardfileSelectTrigger.setAttribute("aria-hidden", isSelectMode && hasSelection ? "true" : "false");
      this._cardfileSelectTrigger.classList.toggle("is-active", isSelectMode && !hasSelection);
      this._cardfileSelectTrigger.setAttribute("aria-pressed", isSelectMode ? "true" : "false");
      this._cardfileSelectTrigger.textContent = "Select";
      this._cardfileSelectTrigger.setAttribute("title", isSelectMode ? "Select mode active" : "Select cards");
      this._cardfileSelectTrigger.setAttribute("aria-label", isSelectMode ? "Select mode active" : "Select cards");
    }
  },
  getCardfileSelectionKeyForCard: function (card) {
    if (!card || !card.getAttribute) return "";
    var folder = String(card.getAttribute("data-cardInfo-folder") || "").trim();
    var file = String(card.getAttribute("data-cardInfo-file") || "").trim();
    var base = String(card.getAttribute("data-cardInfo-base") || "").trim();
    return [folder, file, base].join("|");
  },
  getSpriteSymbolId: function (name) {
    var stem = String(name || "").toLowerCase();
    return "icon-" + stem.replace(/[^A-Za-z0-9_-]+/g, "-");
  },
  buildSpriteIconNode: function (name) {
    var ns = "http://www.w3.org/2000/svg";
    var xlinkNs = "http://www.w3.org/1999/xlink";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");

    var use = document.createElementNS(ns, "use");
    var href = "#" + this.getSpriteSymbolId(name);
    use.setAttribute("href", href);
    use.setAttributeNS(xlinkNs, "xlink:href", href);
    svg.appendChild(use);
    return svg;
  },
  updateCardSelectionToggleIcon: function (toggle, selected) {
    if (!toggle) return;
    var iconName = selected ? "checkmarkCircleFill" : "checkmarkCircle";
    toggle.innerHTML = "";
    toggle.appendChild(this.buildSpriteIconNode(iconName));
    toggle.setAttribute("aria-pressed", selected ? "true" : "false");
    toggle.setAttribute("title", selected ? "Deselect card" : "Select card");
    toggle.setAttribute("aria-label", selected ? "Deselect card" : "Select card");
    toggle.setAttribute("data-selected", selected ? "true" : "false");
  },
  ensureCardSelectionOverlay: function (card) {
    if (!card || !card.querySelector) return null;
    var thumbnail = card.querySelector(".promptcard-card__thumbnail");
    if (!thumbnail) return null;

    var overlay = thumbnail.querySelector(".promptcard-card__select-overlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.className = "promptcard-card__select-overlay";
      overlay.setAttribute("aria-hidden", "true");
      thumbnail.appendChild(overlay);
    }

    var toggle = thumbnail.querySelector(".promptcard-card__select-toggle");
    if (!toggle) {
      toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "promptcard-card__select-toggle";
      toggle.setAttribute("data-cardfile-card-select-toggle", "");
      thumbnail.appendChild(toggle);
    }

    return toggle;
  },
  syncCardfileSelectableCards: function () {
    this.bindCardfileSelectionCapture();

    var root = document.getElementById("collection-cardfile");
    if (!root || !root.querySelectorAll) return;
    var cards = root.querySelectorAll("[name='cardfile-card']");
    var isSelectMode = !!this.cardfileSelectMode;

    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var key = this.getCardfileSelectionKeyForCard(card);
      var selected = !!(key && this.cardfileSelectedCardKeys[key]);
      var toggle = this.ensureCardSelectionOverlay(card);

      card.setAttribute("data-cardfile-select-mode", isSelectMode ? "true" : "false");
      card.setAttribute("data-cardfile-selected", selected ? "true" : "false");
      card.setAttribute("aria-selected", selected ? "true" : "false");
      card.classList.toggle("is-cardfile-selected", selected);

      if (toggle) {
        this.updateCardSelectionToggleIcon(toggle, selected);
        toggle.tabIndex = isSelectMode ? 0 : -1;
      }
    }
  },
  syncCardfileSelectActionState: function () {
    var count = 0;
    var keys = this.cardfileSelectedCardKeys || {};
    for (var key in keys) {
      if (Object.prototype.hasOwnProperty.call(keys, key) && keys[key]) count++;
    }

    var hasSelection = count > 0;
    this.syncCardfileSelectToolbar();
    if (!hasSelection) this.closeCollectionDeckMenu();
    // Select-mode selection summary:
    // Show the count label only while select mode is active and cards are selected.
    // Hide it in all other states.

    if (this._cardfileSelectCount) {
      this._cardfileSelectCount.textContent = count === 1 ? "1 card selected" : (count + " cards selected");
      this._cardfileSelectCount.hidden = false;
      this._cardfileSelectCount.setAttribute("data-visible", this.cardfileSelectMode && hasSelection ? "true" : "false");
      this._cardfileSelectCount.setAttribute("aria-hidden", this.cardfileSelectMode && hasSelection ? "false" : "true");
    }
    if (this._cardfileSelectActions) {
      this._cardfileSelectActions.hidden = false;
      this._cardfileSelectActions.setAttribute("data-expanded", this.cardfileSelectMode ? "true" : "false");
      this._cardfileSelectActions.setAttribute("aria-hidden", this.cardfileSelectMode ? "false" : "true");
      this._cardfileSelectActions.setAttribute("data-has-selection", hasSelection ? "true" : "false");
    }
    if (this._cardfileSelectAll) {
      var visibleSelectionState = this.getVisibleCardfileSelectionState();
      var selectableCount = visibleSelectionState.selectableCount;
      var canSelectAll = this.cardfileSelectMode && selectableCount > 0;
      this._cardfileSelectAll.disabled = !canSelectAll;
      this._cardfileSelectAll.setAttribute("aria-disabled", canSelectAll ? "false" : "true");
      this.updateCardfileSelectAllIcon(visibleSelectionState.allSelected, selectableCount);
    }
    this.syncCardfileDeleteConfirmDialog();
    if (this._cardfileDeleteConfirmDelete) {
      this._cardfileDeleteConfirmDelete.disabled = !hasSelection;
      this._cardfileDeleteConfirmDelete.setAttribute("aria-disabled", hasSelection ? "false" : "true");
    }
    if (this._cardfileSelectDelete) {
      this._cardfileSelectDelete.disabled = !hasSelection;
      this._cardfileSelectDelete.setAttribute("aria-disabled", hasSelection ? "false" : "true");
      this._cardfileSelectDelete.title = hasSelection ? ("Delete " + count + " selected card" + (count === 1 ? "" : "s")) : "Delete selected cards";
    }
    if (this._cardfileSelectShare) {
      this._cardfileSelectShare.disabled = !hasSelection;
      this._cardfileSelectShare.setAttribute("aria-disabled", hasSelection ? "false" : "true");
      this._cardfileSelectShare.title = hasSelection ? ("Share " + count + " selected card" + (count === 1 ? "" : "s")) : "Share selected cards";
    }
    if (this._cardfileSelectCollectFolder) {
      var collectLabel = "Add selected cards to...";
      this._cardfileSelectCollectFolder.disabled = !hasSelection;
      this._cardfileSelectCollectFolder.setAttribute("aria-disabled", hasSelection ? "false" : "true");
      this._cardfileSelectCollectFolder.setAttribute("aria-haspopup", "menu");
      this._cardfileSelectCollectFolder.title = hasSelection
        ? ("Add " + count + " selected item" + (count === 1 ? "" : "s") + " to...")
        : collectLabel;
      this._cardfileSelectCollectFolder.setAttribute("aria-label", collectLabel);
    }
    if (this._cardfileSelectSteamWorkshop) {
      this._cardfileSelectSteamWorkshop.disabled = !hasSelection;
      this._cardfileSelectSteamWorkshop.setAttribute("aria-disabled", hasSelection ? "false" : "true");
      this._cardfileSelectSteamWorkshop.title = hasSelection ? ("Create Steam Workshop from " + count + " selected card" + (count === 1 ? "" : "s")) : "Create new Steam Workshop from selected cards";
    }
    if (this._cardfileSelectBrewery) {
      this._cardfileSelectBrewery.disabled = !hasSelection;
      this._cardfileSelectBrewery.setAttribute("aria-disabled", hasSelection ? "false" : "true");
      this._cardfileSelectBrewery.title = hasSelection ? ("Send " + count + " selected card" + (count === 1 ? "" : "s") + " to Brewery") : "Send selected cards to Brewery";
    }
  },
  toggleCardfileSelectionForCard: function (card) {
    if (!card) return;
    var key = this.getCardfileSelectionKeyForCard(card);
    if (!key) return;

    if (this.cardfileSelectedCardKeys[key]) delete this.cardfileSelectedCardKeys[key];
    else this.cardfileSelectedCardKeys[key] = true;

    this.syncCardfileSelectableCards();
    this.syncCardfileSelectActionState();
  },
  getVisibleCardfileCards: function () {
    var root = document.getElementById("collection-cardfile");
    var cards = root && root.querySelectorAll ? root.querySelectorAll("[name='cardfile-card']") : [];
    var visible = [];

    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      if (!card) continue;
      var style = window.getComputedStyle ? window.getComputedStyle(card) : null;
      if (style && (style.display === "none" || style.visibility === "hidden")) continue;
      if (card.offsetParent === null && !(card.getClientRects && card.getClientRects().length)) continue;
      visible.push(card);
    }

    return visible;
  },
  getVisibleCardfileSelectionState: function () {
    var cards = this.getVisibleCardfileCards();
    var selectedKeys = this.cardfileSelectedCardKeys || {};
    var selectedVisibleCount = 0;

    for (var i = 0; i < cards.length; i++) {
      var key = this.getCardfileSelectionKeyForCard(cards[i]);
      if (key && selectedKeys[key]) selectedVisibleCount++;
    }

    return {
      cards: cards,
      selectableCount: cards.length,
      selectedVisibleCount: selectedVisibleCount,
      allSelected: cards.length > 0 && selectedVisibleCount === cards.length
    };
  },
  updateCardfileSelectAllIcon: function (allSelected, selectableCount) {
    if (!this._cardfileSelectAll) return;

    var iconName = allSelected ? "checkmarkCircle" : "checkmarkCircleFill";
    var label = allSelected ? "Deselect all visible cards" : "Select all visible cards";
    var title = label;
    if (selectableCount > 0) {
      title = allSelected
        ? ("Deselect all " + selectableCount + " visible card" + (selectableCount === 1 ? "" : "s"))
        : ("Select all " + selectableCount + " visible card" + (selectableCount === 1 ? "" : "s"));
    }

    this._cardfileSelectAll.innerHTML = "";
    this._cardfileSelectAll.appendChild(this.buildSpriteIconNode(iconName));
    this._cardfileSelectAll.setAttribute("aria-pressed", allSelected ? "true" : "false");
    this._cardfileSelectAll.setAttribute("aria-label", label);
    this._cardfileSelectAll.setAttribute("title", title);
    this._cardfileSelectAll.setAttribute("data-all-selected", allSelected ? "true" : "false");
    this.updateCardfileSelectAllHelperTooltip(allSelected, selectableCount);
  },
  updateCardfileSelectAllHelperTooltip: function (allSelected, selectableCount) {
    var cinter = this.gCinter || window.Cinter || null;
    var helper = cinter && cinter.gComponents ? cinter.gComponents.HelperOverlay : null;
    var state = helper && helper.gHelperState ? helper.gHelperState : null;
    var config = state && state.currentWorkspaceConfig ? state.currentWorkspaceConfig : null;
    var tooltips = config && Array.isArray(config.tooltips) ? config.tooltips : null;
    if (!tooltips) return;

    for (var i = 0; i < tooltips.length; i++) {
      var tooltip = tooltips[i];
      if (!tooltip || tooltip.id !== "collection_select_action_select_all") continue;
      tooltip.title = allSelected
        ? { key: "collection.select.action.select_none.title", fallback: "Select None" }
        : { key: "collection.select.action.select_all.title", fallback: "Select All Visible Cards" };
      tooltip.body = allSelected
        ? {
          key: "collection.select.action.select_none.body",
          fallback: "Clear all selected cards and return to the initial Select mode state."
        }
        : {
          key: "collection.select.action.select_all.body",
          fallback: "Select every visible card in the current gallery."
        };
      tooltip.placement = "bottom";
      tooltip.templateStyle = "tooltip";
      return;
    }
  },
  toggleVisibleCardfileSelection: function () {
    if (!this.cardfileSelectMode) this.setCardfileSelectMode(true);

    var state = this.getVisibleCardfileSelectionState();
    if (state.allSelected) {
      this._clearSelections();
      return;
    }

    var cards = state.cards;
    this.cardfileSelectedCardKeys = this.cardfileSelectedCardKeys || Object.create(null);

    for (var i = 0; i < cards.length; i++) {
      var key = this.getCardfileSelectionKeyForCard(cards[i]);
      if (key) this.cardfileSelectedCardKeys[key] = true;
    }

    this.syncCardfileSelectableCards();
    this.syncCardfileSelectActionState();
  },
  getCardfileSelectedCount: function () {
    var count = 0;
    var keys = this.cardfileSelectedCardKeys || {};
    for (var key in keys) {
      if (Object.prototype.hasOwnProperty.call(keys, key) && keys[key]) count++;
    }
    return count;
  },
  formatCardfileItemCount: function (count, noun) {
    count = Number(count) || 0;
    noun = noun || "item";
    return count + " " + noun + (count === 1 ? "" : "s");
  },
  getCardfileSelectActionStatusMessage: function (action) {
    var count = this.getCardfileSelectedCount();
    var selectedText = this.formatCardfileItemCount(count, "selected item");
    if (action === "delete") return count ? ("Delete " + selectedText + ".") : "Delete selected items.";
    if (action === "share") return count ? ("Share " + selectedText + ".") : "Share selected items.";
    if (action === "add") return count ? ("Add " + selectedText + " to...") : "Add selected items to...";
    if (action === "steam") return count ? ("Prepare Steam Workshop upload from " + selectedText + ".") : "Create a Steam Workshop from selected items.";
    if (action === "brewery") return count ? ("Send " + selectedText + " to Brewery.") : "Send selected cards to Brewery.";
    if (action === "cancel") return count ? ("Exit Select mode and clear " + selectedText + ".") : "Exit Select mode.";
    if (action === "select-all") {
      var visibleState = this.getVisibleCardfileSelectionState();
      var visibleText = this.formatCardfileItemCount(visibleState.selectableCount, "visible item");
      if (visibleState.allSelected) return "Deselect all " + visibleText + ".";
      return "Select all " + visibleText + ".";
    }
    return "";
  },
  showCardfileSelectHoverStatus: function (action, message) {
    message = String(message || this.getCardfileSelectActionStatusMessage(action) || "").trim();
    if (!message || !this.gCinter || typeof this.gCinter.UpdateStatusBar !== "function") return;
    this.gCinter.UpdateStatusBar(message, {
      mode: "hover",
      state: "info",
      origin: "Collection.Select",
      token: "collection-select-" + String(action || "action")
    });
  },
  clearCardfileSelectHoverStatus: function (action) {
    if (!this.gCinter || typeof this.gCinter.UpdateStatusBar !== "function") return;
    this.gCinter.UpdateStatusBar("", {
      mode: "hover",
      clear: true,
      clearDelayMs: 0,
      token: "collection-select-" + String(action || "action")
    });
  },
  bindCardfileSelectHoverStatuses: function () {
    var bindings = [
      { el: this._cardfileSelectDelete, action: "delete" },
      { el: this._cardfileSelectShare, action: "share" },
      { el: this._cardfileSelectCollectFolder, action: "add" },
      { el: this._cardfileSelectBrewery, action: "brewery" },
      { el: this._cardfileSelectSteamWorkshop, action: "steam" },
      { el: this._cardfileSelectAll, action: "select-all" },
      { el: this._cardfileSelectCancel, action: "cancel" }
    ];
    for (var i = 0; i < bindings.length; i++) {
      var binding = bindings[i];
      if (!binding.el || binding.el.__collectionSelectHoverBound) continue;
      binding.el.__collectionSelectHoverBound = true;
      (function (workspace, el, action) {
        var enter = function () {
          if (el.disabled) return;
          workspace.showCardfileSelectHoverStatus(action);
        };
        var leave = function () {
          workspace.clearCardfileSelectHoverStatus(action);
        };
        el.addEventListener("mouseenter", enter);
        el.addEventListener("mouseleave", leave);
        el.addEventListener("focus", enter);
        el.addEventListener("blur", leave);
      })(this, binding.el, binding.action);
    }
  },
  getSelectedCardfileEntries: function () {
    var root = document.getElementById("collection-cardfile");
    var selectedKeys = this.cardfileSelectedCardKeys || {};
    var cards = root && root.querySelectorAll ? root.querySelectorAll("[name='cardfile-card']") : [];
    var entries = [];

    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var key = this.getCardfileSelectionKeyForCard(card);
      if (!key || !selectedKeys[key]) continue;

      var folder = String(card.getAttribute("data-cardInfo-folder") || "").trim();
      var file = String(card.getAttribute("data-cardInfo-file") || "").trim();
      var base = String(card.getAttribute("data-cardInfo-base") || "").trim();
      var remembered = this.GetRememberedCollectionCardIdentity ? this.GetRememberedCollectionCardIdentity() : null;
      var parent = String(
        card.getAttribute("data-cardInfo-parent") || card.getAttribute("data-cardfile-parent") ||
        (this.cardFileBrowser && this.cardFileBrowser.options && this.cardFileBrowser.options.parent) ||
        (remembered && remembered.parent) ||
        ""
      ).trim();
      var image = card.querySelector ? card.querySelector("img") : null;
      var imageUrl = image ? String(image.getAttribute("src") || "").trim() : "";
      var explicitUrl = String(card.getAttribute("data-cardfile-url") || "").trim();
      var title = String(card.getAttribute("data-cardfile-title") || card.getAttribute("data-assistant-title") || card.getAttribute("data-pack-title") || base || file || "Source card").trim();

      entries.push({
        key: key,
        parent: parent,
        folder: folder, // FIX: Changed from folderName to folder
        file: file,
        base: base,
        uci: base || file.replace(/\.(jpg|jpeg)$/i, ""),
        title: title,
        imageUrl: imageUrl || explicitUrl,
        cardUrl: explicitUrl || imageUrl,
        kind: String(card.getAttribute("data-cardfile-kind") || "").trim(),
        role: String(card.getAttribute("data-cardfile-role") || "").trim(),
        scope: String(card.getAttribute("data-cardfile-scope") || "").trim(),
        virtualFolderId: String(card.getAttribute("data-virtual-folder-id") || "").trim(),
        virtualRefPosition: String(card.getAttribute("data-virtual-ref-position") || "").trim(),
        publisherCode: String(card.getAttribute("data-publisher-code") || "").trim()
      });
    }

    return entries;
  },

  getVirtualFolderStore: function () {
    var store = window.CinterForgeVirtualFolders;
    if (!store && window.VirtualFolderManifest) {
      store = window.CinterForgeVirtualFolders = new window.VirtualFolderManifest().init();
    }
    return store || null;
  },

  getCardGamesTargetForFolder: function (folderName) {
    var key = String(folderName || "").toLowerCase().replace(/é/g, "e").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
    if (key === "magic" || key === "magic the gathering") {
      return { id: "Card Games/Magic/collection", title: "Magic", game: "Magic" };
    }
    if (key === "pokemon" || key === "pokémon") {
      return { id: "Card Games/Pokemon/collection", title: "Pokemon", game: "Pokemon" };
    }
    if (key === "yu gi oh!" || key === "yu gi oh" || key === "yugioh!" || key === "yugioh") {
      return { id: "Card Games/Yu-Gi-Oh!/collection", title: "Yu-Gi-Oh!", game: "Yu-Gi-Oh!" };
    }
    return null;
  },

  getActiveCardGamesVirtualCollectionTarget: function () {
    var browser = this.cardFileBrowser;
    var options = browser && browser.options ? browser.options : {};
    var target = options.virtualCollectionTarget || null;

    var parent = String(options.parent || "").trim();
    var folder = String((browser && browser.state && browser.state.selectedFolder) || "").trim();
    if (target && target.id && target.title && parent === "Card Games" && folder === target.title) return target;
    if (parent !== "Card Games" || !folder) return null;
    return this.getCardGamesTargetForFolder(folder);
  },

  getDeckFolderManifestPrefix: function (target) {
    return "Card Games/" + String(target && target.title ? target.title : "").trim() + "/Decks";
  },

  getDeckDateStamp: function () {
    var date = new Date();
    var year = String(date.getFullYear());
    var month = String(date.getMonth() + 1);
    var day = String(date.getDate());
    if (month.length < 2) month = "0" + month;
    if (day.length < 2) day = "0" + day;
    return year + month + day;
  },

  getNextDeckKey: function (target, manifests) {
    var prefix = this.getDeckFolderManifestPrefix(target) + "/";
    var stamp = this.getDeckDateStamp();
    var highest = 0;
    manifests = manifests || [];
    for (var i = 0; i < manifests.length; i++) {
      var id = String((manifests[i] && manifests[i].id) || manifests[i] || "");
      if (id.indexOf(prefix + stamp + "-") !== 0) continue;
      var remainder = id.substring((prefix + stamp + "-").length);
      var match = /^(\d+)(?:\s+Deck)?$/.exec(remainder);
      if (match) highest = Math.max(highest, parseInt(match[1], 10) || 0);
    }
    return stamp + "-" + (highest + 1);
  },

  getNextDeckName: function (target, manifests) {
    return this.getNextDeckKey(target, manifests) + " Deck";
  },

  buildDeckCardRef: function (entry, target, position) {
    entry = entry || {};
    return {
      uci: String(entry.uci || entry.base || "").trim(),
      count: 1,
      position: position || 0,
      role: "deck-card",
      source: entry.role || "reference",
      source_collection_id: (target && target.id) || entry.virtualFolderId || "",
      publisher_code: entry.publisherCode || "",
      game: (target && target.game) || "",
      snapshot: {
        title: entry.title || entry.uci || entry.base || "Source card",
        image_url: entry.imageUrl || entry.cardUrl || "",
        card_url: entry.cardUrl || entry.imageUrl || ""
      }
    };
  },

  buildDeckCardRefs: function (entries, target) {
    var refs = [];
    entries = entries || [];
    for (var i = 0; i < entries.length; i++) {
      var ref = this.buildDeckCardRef(entries[i], target, i);
      if (ref.uci) refs.push(ref);
    }
    return refs;
  },

  normalizeArenaDeckSlug: function (value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .substring(0, 80) || "card";
  },

  parseArenaDeckLine: function (line, section) {
    line = String(line || "").trim();
    var match = /^(\d+)\s+(.+)\s+\(([A-Za-z0-9]+)\)\s+([A-Za-z0-9]+)(?:\s+.*)?$/.exec(line);
    if (!match) match = /^(\d+)\s+(.+)$/.exec(line);
    if (!match) return null;
    var quantity = parseInt(match[1], 10) || 0;
    var name = String(match[2] || "").trim();
    var setCode = String(match[3] || "").trim().toUpperCase();
    var collectorNumber = String(match[4] || "").trim();
    if (!quantity || !name) return null;
    return {
      quantity: quantity,
      name: name,
      set_code: setCode,
      collector_number: collectorNumber,
      section: section || "deck",
      raw: line
    };
  },

  parseCollapsedArenaDeckText: function (text) {
    var raw = String(text || "").replace(/\r/g, " ").replace(/\n/g, " ").replace(/\s+/g, " ").trim();
    var section = "deck";
    raw = raw.replace(/^(Deck|Commander|Companion|Sideboard)\s*/i, function (_match, label) {
      section = String(label || "deck").toLowerCase();
      return "";
    });

    var cards = [];
    var matcher = /(\d{1,2})\s*([^()]+?)\s*\(([A-Za-z0-9]+)\)\s*([A-Za-z0-9]{1,4})(?=(?:\d{1,2}\s*[A-Z][^()]*\([A-Za-z0-9]+\)\s*[A-Za-z0-9])|$)/g;
    var match;
    while ((match = matcher.exec(raw))) {
      var quantity = parseInt(match[1], 10) || 0;
      var name = String(match[2] || "").trim();
      var setCode = String(match[3] || "").trim().toUpperCase();
      var collectorNumber = String(match[4] || "").trim();
      if (!quantity || !name) continue;
      cards.push({
        quantity: quantity,
        name: name,
        set_code: setCode,
        collector_number: collectorNumber,
        section: section,
        raw: quantity + " " + name + (setCode ? (" (" + setCode + ")") : "") + (collectorNumber ? (" " + collectorNumber) : "")
      });
    }
    return cards;
  },

  parseArenaDeckText: function (text) {
    var rawText = String(text || "");
    var lines = rawText.replace(/\r/g, "").split("\n");
    var cards = [];
    var section = "deck";
    for (var i = 0; i < lines.length; i++) {
      var line = String(lines[i] || "").trim();
      if (!line) continue;
      var lower = line.toLowerCase();
      if (lower === "deck" || lower === "commander" || lower === "companion") {
        section = lower;
        continue;
      }
      if (lower === "sideboard") {
        section = "sideboard";
        continue;
      }

      var card = this.parseArenaDeckLine(line, section);
      if (card) cards.push(card);
    }

    if (cards.length <= 1 && (rawText.match(/\([A-Za-z0-9]+\)/g) || []).length > 1) {
      var collapsedCards = this.parseCollapsedArenaDeckText(rawText);
      if (collapsedCards.length > cards.length) cards = collapsedCards;
    }
    return {
      format: "arena-text",
      cards: cards
    };
  },

  buildArenaDeckCardRefs: function (parsedDeck, target) {
    var refs = [];
    var cards = parsedDeck && Array.isArray(parsedDeck.cards) ? parsedDeck.cards : [];
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i] || {};
      var setCode = String(card.set_code || "").trim();
      var collectorNumber = String(card.collector_number || "").trim();
      var slug = this.normalizeArenaDeckSlug(card.name);
      var uci = "arena:" + String(target && target.game ? target.game : "card-game").toLowerCase() + ":" + (setCode || "unknown") + ":" + (collectorNumber || String(i + 1)) + ":" + slug;
      refs.push({
        uci: uci,
        count: card.quantity || 1,
        position: i,
        role: "deck-card",
        source: "arena-import",
        source_collection_id: (target && target.id) || "",
        publisher_code: setCode,
        game: (target && target.game) || "",
        snapshot: {
          title: card.name || uci,
          image_url: "",
          card_url: "",
          set_code: setCode,
          collector_number: collectorNumber,
          quantity: card.quantity || 1,
          arena_section: card.section || "deck",
          arena_raw: card.raw || ""
        }
      });
    }
    return refs;
  },

  getRegistryPublisherForCardGameTarget: function (target) {
    var game = String(target && target.game || target && target.title || "").toLowerCase();
    if (game === "magic") return "WIZCST";
    if (game === "pokemon") return "POKEMN";
    if (game === "yu-gi-oh!" || game === "yu-gi-oh" || game === "yugioh") return "KONAMI";
    return "";
  },

  normalizeRegistryLookupValue: function (value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  },

  ensureRegistryReadyForCardGameTarget: function (target) {
    var publisher = this.getRegistryPublisherForCardGameTarget(target);
    if (!publisher || !this.gCinter || typeof this.gCinter.EnsureRegistryReadyForPublisher !== "function") {
      return Promise.resolve({ ok: false, publisher_code: publisher });
    }
    return this.gCinter.EnsureRegistryReadyForPublisher(publisher, {
      load_recognition: false,
      unload_others: false,
      retry: true,
      reason: "Collection deck import"
    });
  },

  getRegistryImageURLForRecord: function (record) {
    record = record || {};
    var candidates = [
      record.image_url, record.card_uri, record.imageUrl, record.image_uri,
      record.image_large, record.image_normal, record.ImageURL, record.ImageURI,
      record.image_url_cropped, record.image_uri_cropped, record.image_art_crop, record.CroppedImageURL
    ];
    for (var i = 0; i < candidates.length; i++) {
      var url = String(candidates[i] || "").trim();
      if (/^https?:\/\//i.test(url) || /^data:image/i.test(url) || /^blob:/i.test(url)) return url;
    }
    return "";
  },

  buildRegistryImportIndex: function (target) {
    var publisher = this.getRegistryPublisherForCardGameTarget(target);
    var data = this.gCinter && this.gCinter.gUCRegData && this.gCinter.gUCRegData[publisher];
    var cards = data && data.Cards;
    var ids = cards && Array.isArray(cards.index) ? cards.index : [];
    var index = Object.create(null);
    for (var i = 0; i < ids.length; i++) {
      var uciString = String(ids[i] || "").trim();
      var record = cards[uciString];
      if (!uciString || !record) continue;
      var parsed = null;
      try { parsed = record.uci || (typeof UCI === "function" ? new UCI(uciString) : null); } catch (_) { parsed = null; }
      var raw = record.raw || {};
      var setValues = [
        raw.sourcesetcode, raw.source_set_code, raw.SourceSetCode, raw.SourceSet, raw.sourceSetCode,
        raw.setcode, raw.set_code, raw.set, raw.SetCode, raw.Set,
        record.set_code, record.set, parsed && parsed.set_code
      ];
      var collectorValues = [
        raw.collectornumber, raw.collector_number, raw.number, raw.Number,
        record.collector_number, record.number, parsed && parsed.number
      ];
      var nameValues = [
        raw.cardname, raw.card_name, raw.name, raw.Name,
        record.card_name, record.name
      ];
      for (var s = 0; s < setValues.length; s++) {
        var setKey = this.normalizeRegistryLookupValue(setValues[s]);
        if (!setKey) continue;
        for (var c = 0; c < collectorValues.length; c++) {
          var collectorKey = this.normalizeRegistryLookupValue(collectorValues[c]);
          if (!collectorKey) continue;
          var key = setKey + "|" + collectorKey;
          if (!index[key]) index[key] = [];
          index[key].push({ uci: uciString, record: record, parsed: parsed, names: nameValues });
        }
      }
    }
    return index;
  },

  resolveArenaDeckCard: function (arenaCard, target, registryIndex, position) {
    arenaCard = arenaCard || {};
    var setKey = this.normalizeRegistryLookupValue(arenaCard.set_code);
    var collectorKey = this.normalizeRegistryLookupValue(arenaCard.collector_number);
    var candidates = registryIndex && registryIndex[setKey + "|" + collectorKey] ? registryIndex[setKey + "|" + collectorKey] : [];
    var wantedName = this.normalizeRegistryLookupValue(arenaCard.name);
    var chosen = null;
    for (var i = 0; i < candidates.length; i++) {
      var candidate = candidates[i] || {};
      var names = candidate.names || [];
      for (var n = 0; n < names.length; n++) {
        if (this.normalizeRegistryLookupValue(names[n]) === wantedName) {
          chosen = candidate;
          break;
        }
      }
      if (chosen) break;
    }
    if (!chosen && candidates.length) chosen = candidates[0];
    if (!chosen) return null;

    var record = chosen.record || {};
    var parsed = chosen.parsed;
    var imageUrl = this.getRegistryImageURLForRecord(record);
    return {
      uci: chosen.uci,
      count: arenaCard.quantity || 1,
      position: position || 0,
      role: "deck-card",
      source: "registry",
      source_import: "arena",
      source_collection_id: (target && target.id) || "",
      publisher_code: this.getRegistryPublisherForCardGameTarget(target),
      game: (target && target.game) || "",
      snapshot: {
        title: String(record.card_name || record.name || arenaCard.name || chosen.uci),
        card_name: String(record.card_name || record.name || arenaCard.name || ""),
        set_name: String(record.set_name || ""),
        image_url: imageUrl,
        card_url: imageUrl,
        set_code: arenaCard.set_code || record.set_code || "",
        collector_number: String(arenaCard.collector_number || record.collector_number || record.number || parsed && parsed.number || ""),
        quantity: arenaCard.quantity || 1,
        arena_section: arenaCard.section || "deck",
        arena_raw: arenaCard.raw || ""
      }
    };
  },

  resolveArenaDeckCardRefs: function (parsedDeck, target) {
    var self = this;
    var cards = parsedDeck && Array.isArray(parsedDeck.cards) ? parsedDeck.cards : [];
    return this.ensureRegistryReadyForCardGameTarget(target).then(function (result) {
      var registryIndex = result && result.ok ? self.buildRegistryImportIndex(target) : null;
      if (!result || !result.ok) {
        console.warn("[Collection.Decks] registry not ready for import", {
          game: target && target.game,
          publisher: self.getRegistryPublisherForCardGameTarget(target),
          result: result || null
        });
      } else if (!registryIndex || !Object.keys(registryIndex).length) {
        console.warn("[Collection.Decks] registry import index is empty", {
          game: target && target.game,
          publisher: self.getRegistryPublisherForCardGameTarget(target)
        });
      }
      var refs = [];
      var misses = 0;
      for (var i = 0; i < cards.length; i++) {
        var resolved = registryIndex ? self.resolveArenaDeckCard(cards[i], target, registryIndex, i) : null;
        if (resolved) refs.push(resolved);
        else {
          misses += 1;
          refs.push(self.buildArenaDeckCardRefs({ cards: [cards[i]] }, target)[0]);
          refs[refs.length - 1].position = i;
        }
      }
      return { refs: refs, resolved: refs.length - misses, missed: misses };
    }).catch(function (error) {
      console.warn("[Collection.Decks] registry lookup failed; importing provisional Arena refs", error);
      return { refs: self.buildArenaDeckCardRefs(parsedDeck, target), resolved: 0, missed: cards.length };
    });
  },

  buildCollectionRefFromDeckImportRef: function (ref, target) {
    ref = ref || {};
    var uci = String(ref.uci || "").trim();
    if (!uci) return null;
    var snapshot = Object.assign({}, ref.snapshot || {});
    delete snapshot.quantity;
    return {
      uci: uci,
      count: 1,
      source: ref.source || "arena-import",
      source_import: ref.source_import || "arena",
      source_collection_id: (target && target.id) || ref.source_collection_id || "",
      publisher_code: ref.publisher_code || this.getRegistryPublisherForCardGameTarget(target),
      game: (target && target.game) || ref.game || "",
      role: "collection-card",
      duplicate_policy: "preserve",
      snapshot: snapshot
    };
  },

  addImportedDeckRefsToGameCollection: function (refs, target) {
    var store = this.getVirtualFolderStore();
    if (!store || typeof store.addCardRemote !== "function" || !target || !target.id) {
      return Promise.resolve({ added: 0, failed: refs && refs.length ? refs.length : 0 });
    }
    refs = Array.isArray(refs) ? refs : [];
    var self = this;
    var added = 0;
    var failed = 0;
    var seen = Object.create(null);
    return refs.reduce(function (promise, ref) {
      return promise.then(function () {
        var cardRef = self.buildCollectionRefFromDeckImportRef(ref, target);
        if (!cardRef || seen[cardRef.uci]) return false;
        seen[cardRef.uci] = true;
        return store.addCardRemote(target.id, cardRef).then(function () {
          added += 1;
          return true;
        }).catch(function (error) {
          failed += 1;
          console.warn("[Collection.Decks] add imported card to game collection failed", cardRef.uci, error);
          return false;
        });
      });
    }, Promise.resolve()).then(function () {
      return { added: added, failed: failed };
    });
  },

  updateMagicVirtualCardMetadata: function (target) {
    target = target || { id: "Card Games/Magic/collection", title: "Magic", game: "Magic" };
    if (String(target.game || "").toLowerCase() !== "magic") return Promise.resolve({ ok: false, skipped: true });
    var store = this.getVirtualFolderStore();
    var cinter = this.gCinter || window.Cinter;
    if (!store || typeof store.fetchManifest !== "function" || typeof store.saveManifestRemote !== "function") {
      this.updateCollectionSelectStatus("Virtual collection storage is not available.", "error");
      return Promise.resolve({ ok: false, error: "virtual collection storage unavailable" });
    }

    var self = this;
    var report = { ok: true, manifests: 0, changed: 0, references: 0, api_accessed: 0, updated: 0, missing: 0, skipped: 0, errors: [] };
    this.updateCollectionSelectStatus("Updating Magic card metadata...", "loading");

    var manifestIds = [String(target.id || "Card Games/Magic/collection")];
    var metadataPromise = cinter && typeof cinter.EnsureRegistryVirtualMetadataForPublisher === "function"
      ? cinter.EnsureRegistryVirtualMetadataForPublisher("WIZCST", { reason: "Collection Magic metadata update" })
      : Promise.resolve({ ok: false, skipped: true });
    var listPromise = Promise.resolve(metadataPromise).then(function () {
      return typeof store.listManifestsRemote === "function"
        ? store.listManifestsRemote()
        : [];
    }).catch(function (error) {
      var message = error && error.message ? error.message : String(error);
      report.errors.push("list: " + message);
      console.warn("[Collection.Metadata] virtual manifest list failed; using locally known manifests", error);
      return typeof store.listManifests === "function" ? store.listManifests() : [];
    });

    return listPromise.then(function (entries) {
      entries = Array.isArray(entries) ? entries : [];
      for (var i = 0; i < entries.length; i++) {
        var id = String(entries[i] && entries[i].id || entries[i] || "");
        if (/^Card Games\/Magic\/Decks\//i.test(id)) manifestIds.push(id);
      }
      var uniqueIds = Object.create(null);
      var loads = [];
      for (var m = 0; m < manifestIds.length; m++) {
        if (!manifestIds[m] || uniqueIds[manifestIds[m]]) continue;
        uniqueIds[manifestIds[m]] = true;
        loads.push(store.fetchManifest(manifestIds[m]).then(function (manifest) {
          return manifest || null;
        }).catch(function (error) {
          report.missing++;
          report.errors.push("fetch: " + (error && error.message ? error.message : String(error)));
          console.warn("[Collection.Metadata] manifest fetch failed", error);
          return null;
        }));
      }
      return Promise.all(loads);
    }).then(function (manifests) {
      var saves = [];
      var enrichmentRequests = [];
      var enrichmentByManifest = [];
      for (var i = 0; i < manifests.length; i++) {
        var manifest = manifests[i];
        if (!manifest || !Array.isArray(manifest.cards)) continue;
        report.manifests++;
        var updates = [];
        for (var c = 0; c < manifest.cards.length; c++) {
          var ref = manifest.cards[c] || {};
          var uci = String(ref.uci || (ref.snapshot && ref.snapshot.uci) || "").trim();
          if (!uci || /^arena:/i.test(uci)) {
            report.skipped++;
            continue;
          }
          report.references++;
          var compact = cinter && typeof cinter.GetRegistryCompactMetadataForUCI === "function"
            ? cinter.GetRegistryCompactMetadataForUCI(uci)
            : null;
          var source = compact || {};
          var setCode = String(source.set || source.set_code || (ref.snapshot && (ref.snapshot.set_code || ref.snapshot.set)) || "").trim();
          var collectorNumber = String(source.collector_number || (ref.snapshot && ref.snapshot.collector_number) || "").trim();
          var compactNeedsEnrichment = !compact || compact.cmc === undefined || compact.color_identity === undefined || compact.legalities === undefined || compact.keywords === undefined;
          if (compactNeedsEnrichment && setCode && collectorNumber) {
            enrichmentRequests.push({ set_code: setCode, collector_number: collectorNumber, uci: uci });
            enrichmentByManifest.push({ manifest: manifest, ref: ref, uci: uci });
          } else if (!compact) {
            report.missing++;
          }
          if (compactNeedsEnrichment) continue;
          var existingMetadata = ref.snapshot && ref.snapshot.metadata && typeof ref.snapshot.metadata === "object" ? ref.snapshot.metadata : {};
          var existingProvenance = ref.snapshot && ref.snapshot.provenance && typeof ref.snapshot.provenance === "object" ? ref.snapshot.provenance : {};
          if (JSON.stringify(existingMetadata) !== JSON.stringify(Object.assign({}, existingMetadata, compact)) || existingProvenance.source !== "registry-scryfall-compact") {
            updates.push({ uci: uci, metadata: compact });
          }
        }
        if (updates.length) {
          report.changed++;
          saves.push(store.updateCardMetadataRemote(manifest.id, updates).then(function (payload) {
            report.updated += parseInt(payload && payload.updated || 0, 10) || 0;
            return payload;
          }));
        }
      }
      var enrichPromise = cinter && typeof cinter.EnrichVirtualCardMetadata === "function"
        ? cinter.EnrichVirtualCardMetadata(enrichmentRequests)
        : Promise.resolve({ ok: true, results: [] });
      return enrichPromise.then(function (payload) {
        var results = payload && Array.isArray(payload.results) ? payload.results : [];
        for (var e = 0; e < results.length; e++) {
          var result = results[e] || {};
          var request = result.request || enrichmentRequests[e] || {};
          var match = null;
          for (var em = 0; em < enrichmentByManifest.length; em++) {
            if (enrichmentByManifest[em].uci === request.uci) { match = enrichmentByManifest[em]; break; }
          }
          if (!match || !result.ok) { report.missing++; continue; }
          report.api_accessed++;
          var snapshot = Object.assign({}, match.ref.snapshot || {});
          snapshot.metadata = Object.assign({}, snapshot.metadata || {}, result.source_metadata || {});
          snapshot.provenance = Object.assign({}, snapshot.provenance || {}, { source: "scryfall-api", uci: match.uci });
          match.ref.snapshot = snapshot;
          var existing = enrichmentByManifest[em].manifest.__metadataUpdates || (enrichmentByManifest[em].manifest.__metadataUpdates = []);
          existing.push({ uci: match.uci, metadata: result.source_metadata || {} });
        }
        for (var mi = 0; mi < manifests.length; mi++) {
          var candidate = manifests[mi];
          var updates = candidate && candidate.__metadataUpdates;
          if (updates && updates.length && store.updateCardMetadataRemote) {
            delete candidate.__metadataUpdates;
            report.changed++;
            saves.push(store.updateCardMetadataRemote(candidate.id, updates).then(function (payload) {
              report.updated += parseInt(payload && payload.updated || 0, 10) || 0;
              return payload;
            }));
          }
        }
        return Promise.all(saves);
      });
    }).then(function () {
      var state = report.errors.length || report.missing ? "warning" : "success";
      var suffix = report.errors.length ? " Some virtual-folder operations need attention." : ".";
      self.updateCollectionSelectStatus("Magic metadata updated: " + report.updated + " card reference" + (report.updated === 1 ? "" : "s") + "; Scryfall accessed " + report.api_accessed + " record" + (report.api_accessed === 1 ? "" : "s") + suffix, state, { copyable: true });
      if (self._sidebarController && typeof self._sidebarController.renderCardGamesVirtualDeckRows === "function") {
        self._sidebarController.renderCardGamesVirtualDeckRows();
      }
      return report;
    }).catch(function (error) {
      report.ok = false;
      report.error = error && error.message ? error.message : String(error);
      self.updateCollectionSelectStatus("Magic metadata update failed: " + report.error, "error");
      console.error("[Collection.Metadata] Magic metadata update failed", error);
      return report;
    });
  },

  listDeckManifests: function (target) {
    var store = this.getVirtualFolderStore();
    var prefix = this.getDeckFolderManifestPrefix(target) + "/";
    if (!store) return Promise.resolve([]);
    var listPromise = typeof store.listManifestsRemote === "function"
      ? store.listManifestsRemote()
      : Promise.resolve(store.listManifests ? store.listManifests() : []);
    return listPromise.then(function (manifests) {
      var decks = [];
      manifests = manifests || [];
      for (var i = 0; i < manifests.length; i++) {
        var manifest = manifests[i];
        var id = String((manifest && manifest.id) || manifest || "");
        if (id.indexOf(prefix) !== 0) continue;
        var name = String((manifest && manifest.name) || id.substring(prefix.length) || id);
        decks.push({ id: id, name: name, manifest: manifest });
      }
      decks.sort(function (a, b) { return a.name.localeCompare(b.name); });
      return decks;
    });
  },

  createDeckFromSelection: function (target, entries) {
    var store = this.getVirtualFolderStore();
    if (!store || typeof store.saveManifestRemote !== "function") {
      this.updateCollectionSelectStatus("Virtual deck storage is not available.", "error");
      return Promise.resolve(false);
    }

    var self = this;
    return this.listDeckManifests(target).then(function (decks) {
      var deckKey = self.getNextDeckKey(target, decks);
      var deckName = deckKey + " Deck";
      var deckId = self.getDeckFolderManifestPrefix(target) + "/" + deckKey;
      var deckUci = self.gCinter && typeof self.gCinter.GenerateDeckUCILocally === "function"
        ? self.gCinter.GenerateDeckUCILocally(target.game, "VDEK", decks, "EN")
        : "deck:" + deckId;
      var now = new Date().toISOString();
      var manifest = {
        id: deckId,
        uci: deckUci,
        name: deckName,
        kind: "deck",
        cards: self.buildDeckCardRefs(entries, target),
        metadata: {
          created: now,
          modified: now,
          game: target.game,
          source_collection_id: target.id
        }
      };
      return store.saveManifestRemote(deckId, manifest).then(function () {
        if (self._sidebarController && typeof self._sidebarController.renderCardGamesVirtualDeckRows === "function") {
          self._sidebarController.renderCardGamesVirtualDeckRows();
        }
        self.updateCollectionSelectStatus("Created " + target.title + " deck " + deckName + " from " + entries.length + " selected card" + (entries.length === 1 ? "" : "s") + ".", "info");
        self.setCardfileSelectMode(false);
        return true;
      });
    }).catch(function (error) {
      console.error("[Collection.Decks] create deck failed", error);
      self.updateCollectionSelectStatus("Could not create the " + target.title + " deck.", "error");
      return false;
    });
  },

  createDeckFromImportedText: function (target, text, sourceLabel, displayName) {
    var store = this.getVirtualFolderStore();
    if (!store || typeof store.saveManifestRemote !== "function") {
      this.updateCollectionSelectStatus("Virtual deck storage is not available.", "error");
      return Promise.resolve(false);
    }

    var parsed = this.parseArenaDeckText(text);
    if (!parsed.cards.length) {
      this.updateCollectionSelectStatus("No deck cards were found in the clipboard text.", "error");
      return Promise.resolve(false);
    }

    var self = this;
    this.updateCollectionSelectStatus("Resolving " + target.title + " deck cards...", "info");
    return this.resolveArenaDeckCardRefs(parsed, target).then(function (resolvedResult) {
      var refs = resolvedResult && Array.isArray(resolvedResult.refs) ? resolvedResult.refs : [];
      if (!refs.length) throw new Error("no import references built");
      return self.addImportedDeckRefsToGameCollection(refs, target).then(function (collectionResult) {
        return self.listDeckManifests(target).then(function (decks) {
          var deckKey = self.getNextDeckKey(target, decks);
          var deckName = String(displayName || "").trim() || (deckKey + " Deck");
          var deckId = self.getDeckFolderManifestPrefix(target) + "/" + deckKey;
          var deckUci = self.gCinter && typeof self.gCinter.GenerateDeckUCILocally === "function"
            ? self.gCinter.GenerateDeckUCILocally(target.game, "VDEK", decks, "EN")
            : "deck:" + deckId;
          var now = new Date().toISOString();
          var manifest = {
            id: deckId,
            uci: deckUci,
            name: deckName,
            kind: "deck",
            cards: refs,
            metadata: {
              created: now,
              modified: now,
              game: target.game,
              source_collection_id: target.id,
              import_source: sourceLabel || "clipboard",
              import_format: parsed.format || "arena-text",
              import_card_count: refs.length,
              import_total_quantity: refs.reduce(function (sum, ref) { return sum + (Number(ref.count) || 0); }, 0),
              import_resolved_count: Number(resolvedResult && resolvedResult.resolved) || 0,
              import_unresolved_count: Number(resolvedResult && resolvedResult.missed) || 0,
              import_collection_added_count: Number(collectionResult && collectionResult.added) || 0,
              import_collection_failed_count: Number(collectionResult && collectionResult.failed) || 0
            }
          };
          return store.saveManifestRemote(deckId, manifest).then(function () {
            if (self._sidebarController && typeof self._sidebarController.renderCardGamesVirtualDeckRows === "function") {
              self._sidebarController.renderCardGamesVirtualDeckRows();
            }
            try {
              var options = self.cardFileBrowser && self.cardFileBrowser.options ? self.cardFileBrowser.options : {};
              if (options.collectionDataKind === "card-game-virtual-decks" && self._sidebarController && typeof self._sidebarController.renderCardGamesVirtualDecksGallery === "function") {
                var route = document.createElement("div");
                route.setAttribute("data-card-games-decks-game", target.title);
                self._sidebarController.renderCardGamesVirtualDecksGallery(self.cardFileBrowser, route, "Decks");
              }
            } catch (_) { }
            var resolvedCount = Number(resolvedResult && resolvedResult.resolved) || 0;
            var missedCount = Number(resolvedResult && resolvedResult.missed) || 0;
            var resolutionText = missedCount ? (" Resolved " + resolvedCount + ", missed " + missedCount + ".") : (" Resolved all " + resolvedCount + ".");
            var collectionAdded = Number(collectionResult && collectionResult.added) || 0;
            var collectionFailed = Number(collectionResult && collectionResult.failed) || 0;
            var collectionText = collectionFailed ? (" Added " + collectionAdded + " to " + target.title + " collection, " + collectionFailed + " failed.") : (" Added " + collectionAdded + " to " + target.title + " collection.");
            self.updateCollectionSelectStatus("Imported " + target.title + " deck " + deckName + " from " + refs.length + " Arena line" + (refs.length === 1 ? "" : "s") + "." + resolutionText + collectionText, "info");
            return true;
          });
        });
      });
    }).catch(function (error) {
      console.error("[Collection.Decks] import deck failed", error);
      self.updateCollectionSelectStatus("Could not import the " + target.title + " deck.", "error");
      return false;
    });
  },

  importDeckFromClipboard: function (game) {
    var target = this.getCardGamesTargetForFolder(game);
    if (!target) {
      this.updateCollectionSelectStatus("Could not determine the card game for this deck import.", "error");
      return Promise.resolve(false);
    }
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
      this.updateCollectionSelectStatus("Paste the " + target.title + " deck text to import.", "info");
      this.openDeckImportPasteDialog(target);
      return Promise.resolve(false);
    }

    var self = this;
    this.updateCollectionSelectStatus("Reading " + target.title + " deck from clipboard...", "info");
    return navigator.clipboard.readText().then(function (text) {
      return self.createDeckFromImportedText(target, text, "clipboard");
    }).catch(function (error) {
      console.error("[Collection.Decks] clipboard read failed", error);
      self.updateCollectionSelectStatus("Clipboard permission was denied. Paste the " + target.title + " deck text to import.", "info");
      self.openDeckImportPasteDialog(target);
      return false;
    });
  },

  ensureDeckImportPasteDialog: function () {
    var root = document.getElementById("collection-workspace");
    if (!root) return null;
    var workspace = this;

    var dialog = root.querySelector("[data-collection-deck-import-dialog]");
    if (dialog) return dialog;

    dialog = document.createElement("div");
    dialog.className = "collection-deck-import-dialog";
    dialog.setAttribute("data-collection-deck-import-dialog", "");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "collection-deck-import-title");
    dialog.hidden = true;

    var panel = document.createElement("div");
    panel.className = "collection-deck-import-dialog__panel";

    var title = document.createElement("h2");
    title.id = "collection-deck-import-title";
    title.className = "collection-deck-import-dialog__title";
    title.textContent = "Import Deck";

    var nameLabel = document.createElement("label");
    nameLabel.className = "collection-deck-import-dialog__label";
    nameLabel.setAttribute("for", "collection-deck-import-name");
    nameLabel.textContent = "Deck Name";

    var nameInput = document.createElement("input");
    nameInput.id = "collection-deck-import-name";
    nameInput.className = "collection-deck-import-dialog__input";
    nameInput.type = "text";
    nameInput.setAttribute("data-collection-deck-import-name", "");
    nameInput.setAttribute("autocomplete", "off");

    var body = document.createElement("textarea");
    body.className = "collection-deck-import-dialog__textarea";
    body.setAttribute("data-collection-deck-import-text", "");
    body.setAttribute("aria-label", "Deck text");
    body.setAttribute("spellcheck", "false");
    body.placeholder = "Deck\n2 Healer's Hawk (FDN) 142";
    body.addEventListener("paste", function (event) {
      try {
        var clipboard = event && event.clipboardData;
        var pasted = clipboard && typeof clipboard.getData === "function" ? clipboard.getData("text/plain") : "";
        if (!pasted || pasted.indexOf("\n") < 0) return;
        event.preventDefault();
        var start = typeof body.selectionStart === "number" ? body.selectionStart : body.value.length;
        var end = typeof body.selectionEnd === "number" ? body.selectionEnd : start;
        body.value = body.value.substring(0, start) + pasted + body.value.substring(end);
        var next = start + pasted.length;
        if (typeof body.setSelectionRange === "function") body.setSelectionRange(next, next);
      } catch (_) { }
    });

    var actions = document.createElement("div");
    actions.className = "collection-deck-import-dialog__actions";

    var cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "collection-deck-import-dialog__button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", function (event) {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      workspace.closeDeckImportPasteDialog();
    });

    var submit = document.createElement("button");
    submit.type = "button";
    submit.className = "collection-deck-import-dialog__button collection-deck-import-dialog__button--primary";
    submit.setAttribute("data-collection-deck-import-submit", "");
    submit.textContent = "Import";

    actions.appendChild(cancel);
    actions.appendChild(submit);
    panel.appendChild(title);
    panel.appendChild(nameLabel);
    panel.appendChild(nameInput);
    panel.appendChild(body);
    panel.appendChild(actions);
    dialog.appendChild(panel);
    root.appendChild(dialog);
    return dialog;
  },

  openDeckImportPasteDialog: function (target) {
    var dialog = this.ensureDeckImportPasteDialog();
    if (!dialog || !target) return false;
    var title = dialog.querySelector ? dialog.querySelector(".collection-deck-import-dialog__title") : null;
    var nameInput = dialog.querySelector ? dialog.querySelector("[data-collection-deck-import-name]") : null;
    var textarea = dialog.querySelector ? dialog.querySelector("[data-collection-deck-import-text]") : null;
    var submit = dialog.querySelector ? dialog.querySelector("[data-collection-deck-import-submit]") : null;
    var self = this;
    if (title) title.textContent = "Import " + target.title + " Deck";
    if (nameInput) {
      nameInput.value = "";
      nameInput.placeholder = this.getDeckDateStamp() + "-1 Deck";
      this.listDeckManifests(target).then(function (decks) {
        if (nameInput && !nameInput.value) nameInput.placeholder = self.getNextDeckName(target, decks);
      }).catch(function () { });
    }
    if (textarea) textarea.value = "";
    dialog.hidden = false;

    if (submit) {
      submit.onclick = function (event) {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        var text = textarea ? textarea.value : "";
        var deckName = nameInput ? nameInput.value : "";
        self.closeDeckImportPasteDialog();
        self.createDeckFromImportedText(target, text, "manual-paste", deckName);
        return false;
      };
    }

    try {
      window.setTimeout(function () {
        if (nameInput && typeof nameInput.focus === "function") nameInput.focus();
        else if (textarea && typeof textarea.focus === "function") textarea.focus();
      }, 0);
    } catch (_) { }
    return true;
  },

  closeDeckImportPasteDialog: function () {
    var root = document.getElementById("collection-workspace");
    var dialog = root && root.querySelector ? root.querySelector("[data-collection-deck-import-dialog]") : null;
    if (!dialog) return;
    dialog.hidden = true;
    var nameInput = dialog.querySelector ? dialog.querySelector("[data-collection-deck-import-name]") : null;
    var textarea = dialog.querySelector ? dialog.querySelector("[data-collection-deck-import-text]") : null;
    if (nameInput) nameInput.value = "";
    if (textarea) textarea.value = "";
  },

  addSelectionToDeck: function (target, deckId, deckName, entries) {
    var store = this.getVirtualFolderStore();
    if (!store || typeof store.addCardRemote !== "function") {
      this.updateCollectionSelectStatus("Virtual deck storage is not available.", "error");
      return Promise.resolve(false);
    }

    var refs = this.buildDeckCardRefs(entries, target);
    var self = this;
    var chain = Promise.resolve();
    for (var i = 0; i < refs.length; i++) {
      (function (ref) {
        chain = chain.then(function () {
          return store.addCardRemote(deckId, ref);
        });
      })(refs[i]);
    }
    return chain.then(function () {
      if (self._sidebarController && typeof self._sidebarController.renderCardGamesVirtualDeckRows === "function") {
        self._sidebarController.renderCardGamesVirtualDeckRows();
      }
      self.updateCollectionSelectStatus("Added " + refs.length + " selected card" + (refs.length === 1 ? "" : "s") + " to " + deckName + ".", "info");
      self.setCardfileSelectMode(false);
      return true;
    }).catch(function (error) {
      console.error("[Collection.Decks] add to deck failed", error);
      self.updateCollectionSelectStatus("Could not add selected cards to " + deckName + ".", "error");
      return false;
    });
  },

  updateCollectionSelectStatus: function (message, state, options) {
    if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") {
      var statusOptions = Object.assign({
        origin: "Collection.Select",
        state: state || "info"
      }, options || {});
      this.gCinter.UpdateStatusBar(message, statusOptions);
    }
  },

  ensureCollectionDeckMenu: function () {
    var root = document.getElementById("collection-workspace");
    if (!root) return null;

    var menu = root.querySelector("[data-collection-deck-menu]");
    if (!menu) {
      menu = document.createElement("div");
      menu.className = "collection-deck-menu";
      menu.id = "collection-add-to-menu";
      menu.setAttribute("data-collection-deck-menu", "");
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", "Add selected cards to");
      menu.hidden = true;
      root.appendChild(menu);
    }
    this.bindCollectionDeckMenuKeyboard(menu);
    return menu;
  },

  closeCollectionDeckMenu: function () {
    this._collectionDeckMenuRequestId = (this._collectionDeckMenuRequestId || 0) + 1;
    var root = document.getElementById("collection-workspace");
    var menu = root && root.querySelector ? root.querySelector("[data-collection-deck-menu]") : null;
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = "";
      menu.setAttribute("aria-busy", "false");
    }
    if (this._collectionDeckMenuOutsideHandler) {
      document.removeEventListener("mousedown", this._collectionDeckMenuOutsideHandler, true);
      this._collectionDeckMenuOutsideHandler = null;
    }
    if (this._cardfileSelectCollectFolder) {
      this._cardfileSelectCollectFolder.setAttribute("aria-expanded", "false");
      this.clearCardfileSelectHoverStatus("add-menu");
    }
  },

  positionCollectionDeckMenu: function (menu) {
    if (!menu || !this._cardfileSelectCollectFolder || !menu.style) return;
    var buttonRect = this._cardfileSelectCollectFolder.getBoundingClientRect();
    var rootRect = (document.getElementById("collection-workspace") || document.body).getBoundingClientRect();
    menu.style.top = Math.round(buttonRect.bottom - rootRect.top + 8) + "px";
    menu.style.right = Math.max(12, Math.round(rootRect.right - buttonRect.right)) + "px";
  },
  appendCollectionDeckMenuLabel: function (menu, text) {
    var label = document.createElement("div");
    label.className = "collection-deck-menu__label";
    label.setAttribute("role", "presentation");
    label.textContent = text;
    menu.appendChild(label);
    return label;
  },
  createCollectionDeckMenuEmpty: function (text) {
    var empty = document.createElement("div");
    empty.className = "collection-deck-menu__empty";
    empty.setAttribute("role", "presentation");
    empty.textContent = text;
    return empty;
  },
  createCollectionDeckMenuItem: function (options) {
    options = options || {};
    var self = this;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "collection-deck-menu__item" + (options.primary ? " collection-deck-menu__item--primary" : "");
    button.setAttribute("role", "menuitem");
    button.textContent = options.label || "Destination";
    if (options.disabled) {
      button.disabled = true;
      button.setAttribute("aria-disabled", "true");
    }
    button.addEventListener("mouseenter", function () {
      if (!button.disabled) self.showCardfileSelectHoverStatus("add-menu", options.status || "");
    });
    button.addEventListener("mouseleave", function () {
      self.clearCardfileSelectHoverStatus("add-menu");
    });
    button.addEventListener("focus", function () {
      if (!button.disabled) self.showCardfileSelectHoverStatus("add-menu", options.status || "");
    });
    button.addEventListener("blur", function () {
      self.clearCardfileSelectHoverStatus("add-menu");
    });
    button.addEventListener("click", function (event) {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      if (button.disabled || typeof options.onClick !== "function") return false;
      options.onClick();
      return false;
    });
    return button;
  },
  getCollectionDeckMenuItems: function (menu) {
    if (!menu || !menu.querySelectorAll) return [];
    return Array.prototype.slice.call(menu.querySelectorAll(".collection-deck-menu__item:not(:disabled)"));
  },
  focusCollectionDeckMenu: function (menu) {
    var items = this.getCollectionDeckMenuItems(menu);
    if (!items.length) return;
    window.setTimeout(function () {
      try { items[0].focus(); } catch (_) { }
    }, 0);
  },
  bindCollectionDeckMenuKeyboard: function (menu) {
    if (!menu || menu.__collectionDeckMenuKeyboardBound) return;
    menu.__collectionDeckMenuKeyboardBound = true;
    var self = this;
    menu.addEventListener("keydown", function (event) {
      var key = event && event.key ? event.key : "";
      if (key === "Escape") {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        self.closeCollectionDeckMenu();
        try { if (self._cardfileSelectCollectFolder) self._cardfileSelectCollectFolder.focus(); } catch (_) { }
        return;
      }
      if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
      var items = self.getCollectionDeckMenuItems(menu);
      if (!items.length) return;
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      var currentIndex = items.indexOf(document.activeElement);
      var nextIndex = 0;
      if (key === "End") nextIndex = items.length - 1;
      else if (key === "Home") nextIndex = 0;
      else if (key === "ArrowDown") nextIndex = currentIndex < 0 ? 0 : Math.min(items.length - 1, currentIndex + 1);
      else if (key === "ArrowUp") nextIndex = currentIndex < 0 ? items.length - 1 : Math.max(0, currentIndex - 1);
      try { items[nextIndex].focus(); } catch (_) { }
    });
    menu.addEventListener("focusout", function () {
      window.setTimeout(function () {
        var active = document.activeElement;
        if (!menu || menu.hidden) return;
        if (active && menu.contains && menu.contains(active)) return;
        if (self._cardfileSelectCollectFolder && active === self._cardfileSelectCollectFolder) return;
        self.closeCollectionDeckMenu();
      }, 0);
    });
  },
  bindCollectionDeckMenuOutsideDismiss: function (menu) {
    var self = this;
    if (this._collectionDeckMenuOutsideHandler) {
      document.removeEventListener("mousedown", this._collectionDeckMenuOutsideHandler, true);
    }
    this._collectionDeckMenuOutsideHandler = function (event) {
      var target = event && event.target ? event.target : null;
      if (!target) return;
      if (menu && menu.contains && menu.contains(target)) return;
      if (self._cardfileSelectCollectFolder && self._cardfileSelectCollectFolder.contains && self._cardfileSelectCollectFolder.contains(target)) return;
      self.closeCollectionDeckMenu();
    };
    window.setTimeout(function () {
      document.addEventListener("mousedown", self._collectionDeckMenuOutsideHandler, true);
    }, 0);
  },

  openCollectionDeckMenu: function (target, entries) {
    var menu = this.ensureCollectionDeckMenu();
    if (!menu) return false;

    var self = this;
    var requestId = (this._collectionDeckMenuRequestId || 0) + 1;
    this._collectionDeckMenuRequestId = requestId;
    menu.hidden = false;
    menu.innerHTML = "";
    menu.setAttribute("aria-busy", target ? "true" : "false");
    this.positionCollectionDeckMenu(menu);
    if (this._cardfileSelectCollectFolder) {
      this._cardfileSelectCollectFolder.setAttribute("aria-haspopup", "menu");
      this._cardfileSelectCollectFolder.setAttribute("aria-expanded", "true");
      this._cardfileSelectCollectFolder.setAttribute("aria-controls", menu.id);
    }

    var title = document.createElement("div");
    title.className = "collection-deck-menu__title";
    title.setAttribute("role", "presentation");
    title.textContent = "Add to...";
    menu.appendChild(title);

    this.appendCollectionDeckMenuLabel(menu, "Create New");
    if (target) {
      menu.appendChild(this.createCollectionDeckMenuItem({
        label: "New Deck",
        status: "Create a new " + target.title + " deck with " + this.formatCardfileItemCount(entries.length, "selected item") + ".",
        primary: true,
        onClick: function () {
          self.closeCollectionDeckMenu();
          self.createDeckFromSelection(target, entries);
        }
      }));
    }
    menu.appendChild(this.createCollectionDeckMenuItem({
      label: "New Folder",
      status: "Collect " + this.formatCardfileItemCount(entries.length, "selected item") + " in a new folder.",
      onClick: function () {
        self.closeCollectionDeckMenu();
        self.requestCollectSelectedInNewFolder();
      }
    }));

    var divider = document.createElement("div");
    divider.className = "collection-deck-menu__divider";
    divider.setAttribute("role", "separator");
    menu.appendChild(divider);

    this.appendCollectionDeckMenuLabel(menu, target ? "Existing Decks" : "Existing Containers");

    var loading = this.createCollectionDeckMenuEmpty(target ? "Loading decks..." : "No existing destinations are available yet.");
    menu.appendChild(loading);
    if (!target) {
      this.focusCollectionDeckMenu(menu);
      this.bindCollectionDeckMenuOutsideDismiss(menu);
      return false;
    }

    this.listDeckManifests(target).then(function (decks) {
      if (self._collectionDeckMenuRequestId !== requestId || menu.hidden) return;
      menu.setAttribute("aria-busy", "false");
      if (loading.parentNode) loading.parentNode.removeChild(loading);
      if (!decks.length) {
        menu.appendChild(self.createCollectionDeckMenuEmpty("No " + target.title + " decks yet."));
        return;
      }
      for (var i = 0; i < decks.length; i++) {
        (function (deck) {
          menu.appendChild(self.createCollectionDeckMenuItem({
            label: deck.name,
            status: "Add " + self.formatCardfileItemCount(entries.length, "selected item") + " to \"" + deck.name + "\".",
            onClick: function () {
              self.closeCollectionDeckMenu();
              self.addSelectionToDeck(target, deck.id, deck.name, entries);
            }
          }));
        })(decks[i]);
      }
    }).catch(function (error) {
      if (self._collectionDeckMenuRequestId !== requestId || menu.hidden) return;
      console.error("[Collection.Decks] list decks failed", error);
      menu.setAttribute("aria-busy", "false");
      if (loading) loading.textContent = "Could not load decks.";
    });
    this.focusCollectionDeckMenu(menu);
    this.bindCollectionDeckMenuOutsideDismiss(menu);

    return false;
  },

  getWorkshopTextField: function (metadata, names) {
    metadata = metadata || {};
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      var value = metadata[name];
      if (value == null) continue;
      value = String(value).trim();
      if (value) return value;
    }
    return "";
  },

  getWorkshopMetadataSummary: function (metadata, fallbackEntry) {
    metadata = metadata || {};
    fallbackEntry = fallbackEntry || {};

    var title = this.getWorkshopTextField(metadata, [
      "Title", "title", "card_title", "cardTitle", "name", "Name"
    ]);

    if (!title) {
      title = String(fallbackEntry.base || fallbackEntry.uci || fallbackEntry.file || "CinterForge Workshop Item").trim();
      title = title.replace(/\.(jpg|jpeg|png|webp)$/i, "");
    }

    var description = this.getWorkshopTextField(metadata, [
      "description", "Description", "workshop_description", "workshopDescription",
      "prompt", "Prompt", "image_prompt", "imagePrompt", "positive_prompt", "positivePrompt"
    ]);

    if (!description) {
      description = "Created from CinterForge selected cards.";
    }

    return {
      title: title,
      description: description,
      metadata: metadata
    };
  },

  loadWorkshopMetadataForEntry: function (entry, callback) {
    entry = entry || {};
    var done = false;
    var finish = (summary) => {
      if (done) return;
      done = true;
      if (typeof callback === "function") callback(summary || this.getWorkshopMetadataSummary({}, entry));
    };

    var url = String(entry.imageUrl || "").trim();
    if (!url && entry.file) {
      url = this.buildCardFileURL(entry.folder || "", entry.file || "", entry.parent || "");
    }

    if (!url || !this.gCinter || typeof this.gCinter.DownloadCard !== "function" || typeof this.gCinter.LoadCinterCardFromMemory !== "function") {
      finish(this.getWorkshopMetadataSummary({}, entry));
      return;
    }

    var timeout = setTimeout(() => {
      finish(this.getWorkshopMetadataSummary({}, entry));
    }, 8000);

    try {
      this.gCinter.DownloadCard(url, null, (cb_data, dataURL, img, file) => {
        if (!img || !file) {
          clearTimeout(timeout);
          finish(this.getWorkshopMetadataSummary({}, entry));
          return;
        }

        try {
          this.gCinter.LoadCinterCardFromMemory(img, file, (cardData) => {
            clearTimeout(timeout);
            var metadata = {};
            try {
              if (cardData && cardData.metadata && typeof cardData.metadata === "object") metadata = cardData.metadata;
              else if (cardData && cardData.json_string) metadata = JSON.parse(cardData.json_string);
            } catch (_) { metadata = {}; }

            finish(this.getWorkshopMetadataSummary(metadata, entry));
          });
        } catch (_) {
          clearTimeout(timeout);
          finish(this.getWorkshopMetadataSummary({}, entry));
        }
      });
    } catch (_) {
      clearTimeout(timeout);
      finish(this.getWorkshopMetadataSummary({}, entry));
    }
  },

  dispatchCreateSteamWorkshopRequest: function (entries, summary) {
    entries = entries || [];
    summary = summary || this.getWorkshopMetadataSummary({}, entries[0] || {});

    var detail = {
      source: "collection.select.create-steam-workshop",
      selectedEntries: entries,
      selectedCount: entries.length,
      title: summary.title || "CinterForge Workshop Item",
      description: summary.description || "Created from CinterForge selected cards."
    };

    try {
      document.dispatchEvent(new CustomEvent("collection:create-steam-workshop-requested", { detail: detail }));
    } catch (_) { }
  },

  requestAddSelectedToContainer: function () {
    if (!this.cardfileSelectMode) return false;

    var entries = this.getSelectedCardfileEntries();
    if (!entries.length) return false;

    var cardGameTarget = this.getActiveCardGamesVirtualCollectionTarget();
    return this.openCollectionDeckMenu(cardGameTarget, entries);
  },

  requestCollectSelectedInNewFolder: function () {
    if (!this.cardfileSelectMode) return false;

    var entries = this.getSelectedCardfileEntries();
    if (!entries.length) return false;

    // Placeholder workflow handoff:
    // - Future engineering should wire this to the real "New Folder" command.
    // - After folder creation is confirmed, link selected entries into that folder.

    var detail = {
      source: "collection.select.collect-folder",
      selectedEntries: entries,
      selectedCount: entries.length
    };

    try {
      document.dispatchEvent(new CustomEvent("collection:collect-in-new-folder-requested", { detail: detail }));
    } catch (_) { }

    var workspaceRoot = document.getElementById("collection-workspace");
    var folderTrigger = workspaceRoot && workspaceRoot.querySelector ? workspaceRoot.querySelector("[data-collection-folder-menu-trigger]") : null;
    if (folderTrigger && typeof folderTrigger.click === "function") {
      try { folderTrigger.click(); } catch (_) { }
    }

    if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") {
      this.gCinter.UpdateStatusBar("Collect in New Folder requested for " + entries.length + " selected card" + (entries.length === 1 ? "" : "s") + ".", {
        origin: "Collection.Select",
        state: "info"
      });
    }
    return false;
  },
  requestCreateSteamWorkshopFromSelection: function () {
    if (!this.cardfileSelectMode) return false;

    var entries = this.getSelectedCardfileEntries();
    if (!entries.length) return false;

    if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") {
      this.gCinter.UpdateStatusBar("Preparing Steam Workshop upload from " + entries.length + " selected card" + (entries.length === 1 ? "" : "s") + ".", {
        origin: "Collection.Select",
        state: "loading"
      });
    }

    this.loadWorkshopMetadataForEntry(entries[0], (summary) => {
      this.dispatchCreateSteamWorkshopRequest(entries, summary);

      if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") {
        this.gCinter.UpdateStatusBar("Create Steam Workshop requested for " + entries.length + " selected card" + (entries.length === 1 ? "" : "s") + ".", {
          origin: "Collection.Select",
          state: "info"
        });
      }
    });

    return false;
  },
  sendSelectedCardsToBrewery: function () {
    if (!this.cardfileSelectMode) return false;
    var entries = this.getSelectedCardfileEntries();
    if (!entries.length || !this.gCinter || typeof this.gCinter.BeginBrewerySession !== "function") return false;
    this.gCinter.BeginBrewerySession({
      source: "collection-selection",
      profile: "magic",
      selection: { cards: entries, ids: entries.map(function (entry) { return entry.uci || entry.id || entry.name || ""; }) }
    });
    this.setCardfileSelectMode(false);
    if (typeof this.gCinter.WorkspaceButtonClicked === "function") this.gCinter.WorkspaceButtonClicked("Brewery");
    return false;
  },
  syncCardfileDeleteConfirmDialog: function () {
    if (!this._cardfileDeleteConfirmCount) return;
    var count = this.getCardfileSelectedCount();
    var entries = this.getSelectedCardfileEntries();
    var countText = count === 1 ? "1 card" : (count + " cards");
    var virtualDeleteContext = this.getVirtualCardSelectionDeleteContext(entries);
    if (this._cardfileDeleteConfirmDescription) {
      this._cardfileDeleteConfirmDescription.innerHTML = "";
      this._cardfileDeleteConfirmDescription.appendChild(document.createTextNode("Are you sure you want to delete "));
      var strong = document.createElement("strong");
      strong.setAttribute("data-cardfile-delete-count", "");
      strong.textContent = countText;
      this._cardfileDeleteConfirmDescription.appendChild(strong);
      this._cardfileDeleteConfirmCount = strong;
      if (virtualDeleteContext) {
        this._cardfileDeleteConfirmDescription.appendChild(document.createTextNode(" from " + virtualDeleteContext.label + "?"));
      } else {
        this._cardfileDeleteConfirmDescription.appendChild(document.createTextNode("?"));
      }
    } else {
      this._cardfileDeleteConfirmCount.textContent = countText;
    }
  },

  getActiveVirtualDeckDisplayName: function () {
    var options = this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options : {};
    var folder = String((this.cardFileBrowser && this.cardFileBrowser.state && this.cardFileBrowser.state.selectedFolder) || "").trim();
    var manifestId = String(options.virtualFolderId || "").trim();
    if (folder) return folder;
    if (manifestId) return manifestId.split("/").pop() || "this deck";
    return "this deck";
  },

  getVirtualCardSelectionDeleteContext: function (entries) {
    entries = entries || this.getSelectedCardfileEntries();
    if (!entries.length) return null;
    var options = this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options : {};
    var manifestId = String(options.virtualFolderId || "").trim();
    var dataKind = String(options.collectionDataKind || "").trim();
    if (!manifestId) return null;
    var target = options.virtualCollectionTarget || null;
    var isDeck = dataKind === "card-game-virtual-deck";
    var isCollection = dataKind === "card-game-virtual-collection";
    if (!isDeck && !isCollection) return null;
    for (var i = 0; i < entries.length; i++) {
      if (String(entries[i].virtualFolderId || "") !== manifestId) return null;
      if (isDeck && String(entries[i].kind || "") !== "virtual-deck-card") return null;
      if (isCollection && String(entries[i].kind || "") === "virtual-deck-card") return null;
    }
    if (isCollection && !target) {
      target = this.getCardGamesTargetForFolder(this.cardFileBrowser && this.cardFileBrowser.state ? this.cardFileBrowser.state.selectedFolder : "");
    }
    return {
      type: isDeck ? "deck" : "collection",
      manifestId: manifestId,
      label: isDeck ? this.getActiveVirtualDeckDisplayName() : ((target && target.title ? target.title : "Card Game") + " collection"),
      target: target || null
    };
  },

  isVirtualDeckCardSelection: function (entries) {
    var context = this.getVirtualCardSelectionDeleteContext(entries);
    return !!(context && context.type === "deck");
  },

  deleteSelectedVirtualManifestCards: function (entries, context) {
    var store = this.getVirtualFolderStore();
    context = context || this.getVirtualCardSelectionDeleteContext(entries);
    var manifestId = String(context && context.manifestId || "").trim();
    var self = this;
    if (!store || typeof store.fetchManifest !== "function" || typeof store.saveManifestRemote !== "function" || !manifestId) {
      this.updateCollectionSelectStatus("Virtual collection storage is not available.", "error");
      return Promise.resolve(false);
    }
    entries = entries || [];
    this.updateCollectionSelectStatus("Removing " + entries.length + " card" + (entries.length === 1 ? "" : "s") + " from " + context.label + "...", "loading");
    return store.fetchManifest(manifestId).then(function (manifest) {
      if (!manifest || !Array.isArray(manifest.cards)) throw new Error("virtual manifest not found");
      var positions = Object.create(null);
      var ucis = Object.create(null);
      for (var i = 0; i < entries.length; i++) {
        var pos = parseInt(entries[i].virtualRefPosition, 10);
        if (isFinite(pos) && pos >= 0) positions[pos] = true;
        else if (entries[i].uci) ucis[String(entries[i].uci)] = (ucis[String(entries[i].uci)] || 0) + 1;
      }
      var hasPositions = Object.keys(positions).length > 0;
      var removed = 0;
      var nextCards = [];
      for (var c = 0; c < manifest.cards.length; c++) {
        var ref = manifest.cards[c] || {};
        var refUci = String(ref.uci || (ref.snapshot && ref.snapshot.uci) || "").trim();
        if (positions[c]) {
          removed += 1;
          continue;
        }
        if (!hasPositions && ucis[refUci] > 0) {
          ucis[refUci] -= 1;
          removed += 1;
          continue;
        }
        ref.position = nextCards.length;
        nextCards.push(ref);
      }
      manifest.cards = nextCards;
      manifest.metadata = manifest.metadata || {};
      manifest.metadata.modified = new Date().toISOString();
      return store.saveManifestRemote(manifestId, manifest).then(function () {
        self._clearSelections();
        if (self._sidebarController && typeof self._sidebarController.renderCardGamesVirtualDeckRows === "function") {
          self._sidebarController.renderCardGamesVirtualDeckRows();
        }
        if (self._sidebarController && typeof self._sidebarController.renderVirtualFolderManifestGallery === "function") {
          if (context.type === "deck") {
            var target = self._sidebarController.getCardGamesVirtualDeckTargetForId
              ? self._sidebarController.getCardGamesVirtualDeckTargetForId(manifestId)
              : null;
            self._sidebarController.renderVirtualFolderManifestGallery(self.cardFileBrowser, manifestId, manifest.name || context.label, {
              parent: target ? ("Card Games/" + target.collection_title + "/Decks") : "Card Games/Decks",
              kind: "virtual-deck-card",
              dataKind: "card-game-virtual-deck"
            });
          } else {
            self._sidebarController.renderVirtualFolderManifestGallery(self.cardFileBrowser, manifestId, manifest.name || (context.target && context.target.title) || context.label, {
              folder: context.target && context.target.title ? context.target.title : context.label,
              parent: "Card Games",
              dataKind: "card-game-virtual-collection",
              virtualCollectionTarget: context.target || null
            });
          }
        }
        self.updateCollectionSelectStatus("Removed " + removed + " card" + (removed === 1 ? "" : "s") + " from " + (manifest.name || context.label) + ".", "info");
        self.setCardfileSelectMode(false);
        return true;
      });
    }).catch(function (error) {
      console.error("[Collection.Virtual] delete selected manifest cards failed", error);
      self.updateCollectionSelectStatus("Could not remove selected cards from " + (context && context.label ? context.label : "virtual collection") + ".", "error");
      return false;
    });
  },

  isMagicBasicLandRef: function (ref) {
    ref = ref || {};
    var snapshot = ref.snapshot || {};
    var title = String(snapshot.card_name || snapshot.title || ref.title || "").toLowerCase().trim();
    return title === "plains" || title === "island" || title === "swamp" || title === "mountain" || title === "forest" || title === "wastes";
  },

  syncVirtualDeckCountBadge: function (detail) {
    detail = detail || {};
    var manifestId = String(detail.manifestId || "").trim();
    var position = parseInt(detail.position, 10);
    var count = Number(detail.nextCount || detail.count || 0);
    if (!manifestId || !isFinite(position) || position < 0 || !isFinite(count) || count < 1) return false;

    var card = null;
    try {
      var cards = document.querySelectorAll("[name='cardfile-card']");
      for (var i = 0; i < cards.length; i++) {
        if (String(cards[i].getAttribute("data-virtual-folder-id") || "") === manifestId &&
          String(cards[i].getAttribute("data-virtual-ref-position") || "") === String(position)) {
          card = cards[i];
          break;
        }
      }
    } catch (_) { card = null; }
    if (!card) return false;

    var badge = card.querySelector ? card.querySelector(".promptcard-card__count-stepper") : null;
    if (!badge) return false;
    var value = badge.querySelector ? badge.querySelector(".promptcard-card__count-stepper-value") : null;
    var decButton = badge.querySelector ? badge.querySelector(".promptcard-card__count-stepper-button--decrement") : null;
    var incButton = badge.querySelector ? badge.querySelector(".promptcard-card__count-stepper-button--increment") : null;

    badge.setAttribute("aria-label", String(count) + " copies");
    badge.setAttribute("data-cardfile-deck-count", String(count));
    badge.setAttribute("data-cardfile-deck-pending-count", String(count));
    if (value) value.textContent = String(count);

    if (decButton) {
      decButton.setAttribute("aria-label", count <= 1 ? "Remove card from deck" : "Decrease card count");
      if (count <= 1) {
        if (decButton.className.indexOf("promptcard-card__count-stepper-button--danger") < 0) decButton.className += " promptcard-card__count-stepper-button--danger";
        decButton.textContent = "X";
      } else {
        decButton.className = decButton.className.replace(/\s*promptcard-card__count-stepper-button--danger/g, "");
        decButton.textContent = "-";
      }
    }

    if (count >= 4) {
      badge.setAttribute("data-count-warning", "true");
      if (incButton) incButton.setAttribute("data-count-warning", "true");
    } else {
      badge.removeAttribute("data-count-warning");
      if (incButton) incButton.removeAttribute("data-count-warning");
    }
    return true;
  },

  selectSingleCardfileCardForDelete: function (card) {
    if (!card) return false;
    var key = this.getCardfileSelectionKeyForCard(card);
    if (!key) return false;
    this.setCardfileSelectMode(true);
    this.cardfileSelectedCardKeys = Object.create(null);
    this.cardfileSelectedCardKeys[key] = true;
    this.syncCardfileSelectableCards();
    this.syncCardfileSelectActionState();
    this._cardfileDeleteConfirmFromCountStepper = true;
    this.openCardfileDeleteConfirmDialog();
    return true;
  },

  updateVirtualDeckCardCount: function (detail) {
    detail = detail || {};
    var manifestId = String(detail.manifestId || "").trim();
    var delta = Number(detail.delta || 0);
    var position = parseInt(detail.position, 10);
    var mode = String(detail.mode || "").trim();
    var finalCount = Number(detail.nextCount || detail.count || 0);
    if (!manifestId || !isFinite(position) || position < 0) return Promise.resolve(false);
    if (mode === "preview") {
      this.syncVirtualDeckCountBadge(detail);
      if (isFinite(finalCount) && finalCount > 0) {
        this.updateCollectionSelectStatus("Set " + (detail.title || "deck card") + " to x" + finalCount + ". Changes will save when you leave the count badge.", "info");
      }
      return Promise.resolve(true);
    }
    if (!delta && mode !== "commit" && mode !== "delete") return Promise.resolve(false);

    var store = this.getVirtualFolderStore();
    if (!store || typeof store.fetchManifest !== "function" || typeof store.saveManifestRemote !== "function") {
      this.updateCollectionSelectStatus("Virtual deck storage is not available.", "error");
      return Promise.resolve(false);
    }

    var self = this;
    return store.fetchManifest(manifestId).then(function (manifest) {
      if (!manifest || !Array.isArray(manifest.cards) || !manifest.cards[position]) throw new Error("deck card not found");
      var ref = manifest.cards[position];
      var currentCount = Number(ref.count || 1);
      if (!isFinite(currentCount) || currentCount < 1) currentCount = 1;
      var nextCount = 0;
      if (mode === "delete") nextCount = 0;
      else if (mode === "commit" && isFinite(finalCount) && finalCount > 0) nextCount = finalCount;
      else nextCount = currentCount + delta;

      if (nextCount < 1) {
        var card = null;
        try {
          var cards = document.querySelectorAll("[name='cardfile-card']");
          for (var i = 0; i < cards.length; i++) {
            if (String(cards[i].getAttribute("data-virtual-folder-id") || "") === manifestId &&
              String(cards[i].getAttribute("data-virtual-ref-position") || "") === String(position)) {
              card = cards[i];
              break;
            }
          }
        } catch (_) { card = null; }
        if (card && self.selectSingleCardfileCardForDelete(card)) return false;
        return self.deleteSelectedVirtualManifestCards([{
          kind: "virtual-deck-card",
          virtualFolderId: manifestId,
          virtualRefPosition: String(position),
          uci: String(ref.uci || "")
        }], {
          type: "deck",
          manifestId: manifestId,
          label: manifest.name || self.getActiveVirtualDeckDisplayName(),
          target: null
        });
      }

      var target = self._sidebarController && typeof self._sidebarController.getCardGamesVirtualDeckTargetForId === "function"
        ? self._sidebarController.getCardGamesVirtualDeckTargetForId(manifestId)
        : null;
      var game = String((target && target.collection_title) || detail.game || "").toLowerCase();
      if (mode !== "commit" && delta > 0 && currentCount === 4 && game === "magic" && !self.isMagicBasicLandRef(ref)) {
        if (!window.confirm("Are you sure you want more than 4 of this type of card?")) return false;
      }

      if (nextCount === currentCount) {
        self.updateCollectionSelectStatus((detail.title || ref.uci || "Deck card") + " is already x" + nextCount + ".", "info");
        return true;
      }

      ref.count = nextCount;
      ref.position = position;
      if (ref.snapshot) ref.snapshot.quantity = nextCount;
      manifest.metadata = manifest.metadata || {};
      manifest.metadata.modified = new Date().toISOString();
      return store.saveManifestRemote(manifestId, manifest).then(function () {
        if (self._sidebarController && typeof self._sidebarController.renderCardGamesVirtualDeckRows === "function") {
          self._sidebarController.renderCardGamesVirtualDeckRows();
        }
        self.updateCollectionSelectStatus("Saved " + (detail.title || ref.uci || "deck card") + " as x" + nextCount + ".", "info");
        return true;
      });
    }).catch(function (error) {
      console.error("[Collection.Decks] update card count failed", error);
      self.updateCollectionSelectStatus("Could not update the deck card count.", "error");
      return false;
    });
  },

  // Clear all card selections and reset select mode state.
  // Used after delete completes to ensure clean state.

  _clearSelections: function () {
    this.cardfileSelectedCardKeys = Object.create(null);
    this.syncCardfileSelectableCards();
    this.syncCardfileSelectActionState();
  },

  // Refresh the gallery view after cards have been deleted.
  // Re-fetches folder items so the UI reflects the current state.

  _refreshGalleryAfterDelete: function () {
    var self = this;
    var browser = this.cardFileBrowser;
    if (browser && typeof browser.refresh === 'function') {
      try { browser.refresh(); } catch (_) { }
    } else {
      // Fallback: dispatch a cardfile:items event to trigger re-render
      try { document.dispatchEvent(new CustomEvent('cardfile:refresh')); } catch (_) { }
    }
  },
  openCardfileDeleteConfirmDialog: function () {
    if (!this.cardfileSelectMode || !this._cardfileDeleteConfirmDialog) return;
    var count = this.getCardfileSelectedCount();
    if (count < 1) return;

    this.syncCardfileDeleteConfirmDialog();
    try {
      if (typeof this._cardfileDeleteConfirmDialog.showModal === "function") this._cardfileDeleteConfirmDialog.showModal();
      else this._cardfileDeleteConfirmDialog.setAttribute("open", "open");
    } catch (_) {
      this._cardfileDeleteConfirmDialog.setAttribute("open", "open");
    }
  },
  closeCardfileDeleteConfirmDialog: function () {
    if (!this._cardfileDeleteConfirmDialog) return;
    try {
      if (typeof this._cardfileDeleteConfirmDialog.close === "function") this._cardfileDeleteConfirmDialog.close();
      else this._cardfileDeleteConfirmDialog.removeAttribute("open");
    } catch (_) {
      this._cardfileDeleteConfirmDialog.removeAttribute("open");
    }
  },
  applyCardfileGridMode: function () {
    var options = document.querySelectorAll("[data-cardfile-grid-option][data-cardfile-grid-mode]");
    var root = document.getElementById("collection-cardfile");
    var mode = String(this.cardfileGridMode || "").trim().toLowerCase();
    if (mode !== "small" && mode !== "medium" && mode !== "actual") {
      mode = "small";
    }
    this.cardfileGridMode = mode;

    if (root) {
      root.classList.toggle("is-grid-small", mode === "small");
      root.classList.toggle("is-grid-medium", mode === "medium");
      root.classList.toggle("is-grid-actual", mode === "actual");

      // Backward compatibility class retained during migration.
      root.classList.toggle("is-grid-comfortable", mode === "medium");
    }

    options.forEach((btn) => {
      var btnMode = String(btn.getAttribute("data-cardfile-grid-mode") || "").trim().toLowerCase();
      var isActive = btnMode === mode;
      btn.setAttribute("aria-checked", String(isActive));
      btn.setAttribute("data-active", isActive ? "true" : "false");
    });
  },
  InitializeViewer: function (callback) {
    var container = document.getElementById("CollectionCardViewer");
    if (!container) return;

    if (!this.instacardViewer) this.instacardViewer = new Cinter3D(this.gCinter);

    var gltfURL = "./Assets/3D/Card/Card.gltf";
    var binURL = "./Assets/3D/Card/card.bin";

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
          if (!pick || !pick.hit || !pick.pickedMesh) {
            // this.selectCard(null);
            return;
          }

          var m = pick.pickedMesh;
          while (m) {
            if (m.metadata && m.metadata.uci) {
              this.onCardSelectedInBrowser(String(m.metadata.uci));
              return;
            }
            m = m.parent;
          }

          // this.selectCard(null);
        });
      }

      if (typeof callback === "function") callback();
    });
  },
  hookCardfileItemsOnce: function () {
    if (this._cardfileItemsHooked) return;
    this._cardfileItemsHooked = true;

    // We listen for CardFileBrowser's "cardfile:items" event
    this._cardfileItemsHandlerBound = (e) => {
      const items = e && e.detail && Array.isArray(e.detail.items) ? e.detail.items : [];
      this._lastCardfileItems = items;

      if (this.cardfileSelectMode) {
        this.cardfileSelectedCardKeys = Object.create(null);
      }
      this.syncCardfileSelectableCards();
      this.syncCardfileSelectActionState();

      var eventFolder = String((e.detail && e.detail.folder) || "");
      var rawEventScope = String((this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options.scope : "") || "");
      var eventParent = String((this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options.parent : "") || "");
      var eventScope = this.inferCollectionScopeFromFolderContext(eventFolder, eventParent, rawEventScope, "");
      var eventGalleryKey = this.BuildCollectionGalleryKey(eventScope, eventParent, eventFolder);
      var validItems = [];
      for (var vi = 0; vi < items.length; vi++) {
        var valid = items[vi];
        if (!valid || !valid.name) continue;
        var validName = String(valid.name || "");
        if (!/\.(jpg|jpeg)$/i.test(validName)) continue;
        if (validName.replace(/\.(jpg|jpeg)$/i, "").match(/_original$/i)) continue;
        validItems.push(valid);
      }

      var wanted = this.getAuthoritativeCardUCI ? this.getAuthoritativeCardUCI(this.currentCard) : "";
      var remembered = this._pendingRememberedCollectionSelection || (this.GetRememberedCollectionCardIdentity ? this.GetRememberedCollectionCardIdentity() : null);
      var rememberedMatchesGallery = remembered && remembered.folder && remembered.file &&
        this.BuildCollectionGalleryKey(remembered.scope || eventScope, remembered.parent || eventParent, remembered.folder) === eventGalleryKey;
      if (rememberedMatchesGallery) {
        wanted = remembered.uci || remembered.file || wanted;
      }
      var normWanted = String(wanted || "").replace(/\.(jpg|jpeg|png|webp)$/i, "").replace(/_original$/i, "").trim().toLowerCase();
      var chosen = null;
      for (var ri = 0; ri < validItems.length; ri++) {
        var candidate = validItems[ri];
        var base = String(candidate.name || "").replace(/\.(jpg|jpeg)$/i, "").trim().toLowerCase();
        if (normWanted && base === normWanted) { chosen = candidate; break; }
      }

      var folderChanged = eventGalleryKey && this._lastLoadedCardfileGalleryKey && eventGalleryKey !== this._lastLoadedCardfileGalleryKey;
      var currentMissingFromFolder = validItems.length > 0 && normWanted && !chosen;
      var shouldReplaySelection = this._selectCurrentCardAfterNextItems || rememberedMatchesGallery || folderChanged || currentMissingFromFolder;
      this._selectCurrentCardAfterNextItems = false;
      this._lastLoadedCardfileGalleryKey = eventGalleryKey || this._lastLoadedCardfileGalleryKey || "";
      this._lastLoadedCardfileFolder = eventFolder || this._lastLoadedCardfileFolder || "";

      var self = this;
      function scheduleFolderSelectionLoad(candidate, reason) {
        if (!candidate || !candidate.name) return;
        var expectedGalleryKey = eventGalleryKey;
        var folderToLoad = String(candidate.folder || eventFolder || "");
        var fileToLoad = String(candidate.name || "");
        var loadKey = [expectedGalleryKey, folderToLoad, fileToLoad].join("|").toLowerCase();
        if (self._pendingCardfileSelectionLoadKey === loadKey || self._lastCardfileSelectionLoadKey === loadKey) return;
        self._pendingCardfileSelectionLoadKey = loadKey;
        setTimeout(function () {
          if (self._pendingCardfileSelectionLoadKey !== loadKey) return;
          self._pendingCardfileSelectionLoadKey = "";
          if (expectedGalleryKey && self._activeCollectionGalleryKey && self._activeCollectionGalleryKey !== expectedGalleryKey) return;
          var uciToLoad = fileToLoad.replace(/\.(jpg|jpeg)$/i, "");
          if (!folderToLoad || !fileToLoad) return;
          self._lastCardfileSelectionLoadKey = loadKey;
          console.log("[Collection] cardfile:items load", { reason: reason, folder: folderToLoad, file: fileToLoad, uci: uciToLoad, galleryKey: expectedGalleryKey });
          self.loadCardFromBrowserEntry(candidate, folderToLoad, fileToLoad, uciToLoad, eventParent);
        }, 0);
      }

      if (shouldReplaySelection) {
        if (!chosen && validItems.length) chosen = validItems[0];
        if (chosen && rememberedMatchesGallery) this._pendingRememberedCollectionSelection = null;
        scheduleFolderSelectionLoad(chosen, folderChanged ? "folder-changed" : (currentMissingFromFolder ? "current-missing" : (rememberedMatchesGallery ? "remembered" : "replay")));
        return;
      }

      // If nothing is selected yet, pick first available.
      // IMPORTANT: do NOT override an already-selected card in the same folder.
      const cc = this.currentCard || (!this._vaultOnly && this.gCinter && this.gCinter.gCurrentControlCard);
      if (!cc) {
        var firstList = validItems.length ? validItems : items;
        scheduleFolderSelectionLoad(firstList && firstList.length ? firstList[0] : null, "initial");
      }
    };
    document.addEventListener("cardfile:items", this._cardfileItemsHandlerBound);
  },

  // ---- Controls mounting (under viewer) ----

  mountControlsArea: function () {
    console.log('[Collection] mountControlsArea called');

    // Mount the toolbar into the gallery toolbar actions area (left of "Select" button)
    var toolbarActionsContainer = document.querySelector(".gallery-toolbar__actions");
    if (!toolbarActionsContainer) {
      console.warn('[Collection] .gallery-toolbar__actions not found');
      return;
    }

    var toolbarNamespaceRoot = toolbarActionsContainer.querySelector("[data-cardfile-toolbar-search-filter]");

    if (!toolbarNamespaceRoot) {
      console.warn('[Collection] [data-cardfile-toolbar-search-filter] not found in .gallery-toolbar__actions');
      return;
    }

    // CRITICAL: Check if CollectionProfiles and CardFileToolbar are available
    if (!window.CollectionProfiles) {
      console.error('[Collection] CollectionProfiles not initialized yet!');
      return;
    }

    if (!window.CardFileToolbar) {
      console.error('[Collection] CardFileToolbar class not defined!');
      return;
    }

    var typeCode = (this.gCinter && this.gCinter.currentCollectionType) ? this.gCinter.currentCollectionType : 'DEFAULT';
    console.log('[Collection] Using collection type:', typeCode);

    var profile = window.CollectionProfiles.getProfile(typeCode);
    if (!profile) {
      console.error('[Collection] No profile found for type:', typeCode);
      return;
    }

    console.log('[Collection] Profile loaded:', profile.name);

    this.toolbar = new window.CardFileToolbar({
      gCinter: this.gCinter,
      workspace: this,
      profile: profile,
      cardFileBrowser: this.cardFileBrowser
    });

    if (this.toolbar) {
      this.toolbar.mount(toolbarNamespaceRoot);
      console.log("[Collection] CardFileToolbar mounted in gallery toolbar");
    } else {
      console.error("[Collection] Failed to create CardFileToolbar instance");
    }

    // Mount the card details panel under the viewer (existing functionality)
    var mount = document.getElementById("collection-under-viewer");
    if (!mount) {
      console.warn('[Collection] #collection-under-viewer not found');
      return;
    }

    // Stable wrapper so we never overwrite other UI
    var root = mount.querySelector("[data-collection-controls-root]");
    if (!root) {
      root = document.createElement("div");
      root.setAttribute("data-collection-controls-root", "");
      mount.appendChild(root);
    }

    var actions = root.querySelector("[data-collection-card-actions]");
    if (!actions) {
      actions = document.createElement("div");
      actions.setAttribute("data-collection-card-actions", "");
      actions.style.display = "flex";
      actions.style.gap = "8px";
      actions.style.marginBottom = "8px";

      var forgeButton = document.createElement("button");
      forgeButton.type = "button";
      forgeButton.textContent = "New From This Card";
      forgeButton.setAttribute("data-action", "new-from-selected-card");
      forgeButton.onclick = function (event) {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        return Cinter.HandleCommand(this);
      };
      actions.appendChild(forgeButton);

      root.appendChild(actions);
    }

    var menu = root.querySelector("[data-collection-template-menu]");
    if (!menu) {
      menu = document.createElement("div");
      menu.setAttribute("data-collection-template-menu", "");
      menu.style.marginBottom = "8px";

      // ... existing menu setup code ...
    }

    var controls = root.querySelector("[data-collection-controls-root]");
    if (!controls) {
      controls = root;
    }

    this._templateMenuHost = menu;
    this._controlsHost = controls;
    this.panelRenderer.setHost(this._controlsHost);

    console.log('[Collection] Card details panel mounted in #collection-under-viewer');
  },

  NormalizeForgeTemplateName: function (templateName) {
    var name = String(templateName || "").trim();
    if (name.indexOf("AICTRLCT") === 0) {
      name = "AICTRL" + name.substring(8);
    }
    return name;
  },

  GetForgeTemplateKindForTemplateName: function (templateName) {
    var name = this.NormalizeForgeTemplateName(templateName);
    if (name === "EXPERIENCE-TCG") return "experience-tcg";
    if (name.indexOf("CRAFTMASTER-Skin") === 0) return "craftmaster-skin";
    if (name.indexOf("CRAFTMASTER-World") === 0) return "craftmaster-world";
    if (name.indexOf("AICTRL-Full") === 0 || name.indexOf("AICTRL") === 0) return "aictrl-full";
    return "";
  },

  GetForgeTemplateKindForCard: function (card) {
    card = card || this.currentCard || (this.gCinter ? this.gCinter.gCurrentControlCard : null);
    var metadata = (card && card.metadata && typeof card.metadata === "object") ? card.metadata : {};
    var templateName = String(
      metadata.template_name ||
      metadata.template ||
      metadata.template_id ||
      metadata.templateId ||
      (card && card.template_name) ||
      (card && card.template) ||
      ""
    ).trim();

    var templateKind = this.GetForgeTemplateKindForTemplateName(templateName);
    if (templateKind) return templateKind;

    var text = String(
      metadata.card_type || metadata.cardType || (card && card.card_type) || (card && card.cardType) ||
      metadata.new_card_mode || (card && card.new_card_mode) ||
      metadata.card_category || (card && card.card_category) ||
      metadata.card_section || (card && card.card_section) ||
      ""
    ).trim().toLowerCase();

    var uciTypeCode = String(metadata.uci_type_code || metadata.type_code || (card && (card.uci_type_code || card.type_code)) || "").trim().toUpperCase();
    if (text === "experience-tcg" || uciTypeCode === "EXPC") return "experience-tcg";

    if (text.indexOf("craftmaster-skin") >= 0 || (text.indexOf("craftmaster") >= 0 && text.indexOf("character") >= 0)) return "craftmaster-skin";
    if (text.indexOf("craftmaster-world") >= 0 || (text.indexOf("craftmaster") >= 0 && text.indexOf("map") >= 0)) return "craftmaster-world";
    if (text.indexOf("craftmaster") >= 0) return "craftmaster-world";
    if (text.indexOf("aictrl") >= 0 || text.indexOf("ai control") >= 0 || text.indexOf("control") >= 0) return "aictrl-full";

    return "aictrl-full";
  },

  GetForgeTemplateKindForGalleryContext: function (folderName, itemName, parentName, scopeName) {
    // Use CollectionDataKinds registry for template kind resolution
    if (typeof CollectionDataKinds !== "undefined") {
      var kind = CollectionDataKinds.resolveTemplateKind(folderName, parentName, scopeName);
      if (kind) return kind;
    }

    // Fallback: legacy inline logic
    var parent = String(parentName || (this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options.parent : "") || "").trim();
    var scope = String(scopeName || (this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options.scope : "") || "").trim();
    var inferredScope = this.inferCollectionScopeFromFolderContext(folderName, parent, scope, "");

    if (inferredScope === "control") return "aictrl-full";
    if (inferredScope === "craftmaster") {
      var joined = [parent, scope, folderName, itemName || ""].join("/").toLowerCase();
      if (joined.indexOf("character") >= 0) return "craftmaster-skin";
      return "craftmaster-world";
    }
    if (inferredScope === "tcg") {
      var folderUpper = folderName.toUpperCase();
      var itemUpper = String(itemName || "").trim().toUpperCase();
      if (folderUpper === "EXPC" || itemUpper.indexOf("EXPC#") === 0) return "experience-tcg";
      return "tcg";
    }

    var cinter = this.gCinter || window.Cinter || null;
    if (cinter && typeof cinter.GetGalleryCardType === "function") {
      var routed = cinter.GetGalleryCardType({
        folder: folderName,
        file: itemName,
        parent: parent,
        scope: scope
      });
      if (routed) return routed;
    }
    return "";
  },

  SetCurrentCollectionCardTypeForForge: function (kind, templateName) {
    var cinter = this.gCinter || window.Cinter || null;
    var state = this.GetApplicationState();
    if (!state) return "";
    kind = state.NormalizeCardType ? state.NormalizeCardType(kind) : String(kind || "").trim().toLowerCase();
    if (!kind || kind === "pack") return "";
    if (cinter && typeof cinter.SetCurrentApplicationCardType === "function") {
      return cinter.SetCurrentApplicationCardType(kind, { templateName: templateName || "", source: "collection" });
    }
    state.currentCardType = kind;
    if (templateName && state.NormalizeTemplateName) state.selectedTemplatesByType[kind] = state.NormalizeTemplateName(templateName);
    if (state.SyncLegacyGlobals) state.SyncLegacyGlobals();
    return kind;
  },

  GetDefaultForgeTemplateForKind: function (kind) {
    // Use CollectionDataKinds registry for template kind mapping
    if (typeof CollectionDataKinds !== "undefined") {
      var mapping = CollectionDataKinds.getTemplateKindForScope(kind);
      if (mapping && mapping.defaultTemplate) return mapping.defaultTemplate;
      if (kind === "craftmaster-skin" && mapping && mapping.skinTemplate) return mapping.skinTemplate;
    }

    // Fallback: legacy inline mapping
    kind = String(kind || "").trim().toLowerCase();
    if (kind === "experience-tcg") return "EXPERIENCE-TCG";
    if (kind === "craftmaster-skin") return "CRAFTMASTER-Skin";
    if (kind === "craftmaster-world") return "CRAFTMASTER-World";
    return "AICTRL-Full-Purple";
  },

  GetPreferredForgeTemplateForCard: function (card, kind) {
    card = card || this.currentCard || (this.gCinter ? this.gCinter.gCurrentControlCard : null);
    kind = String(kind || this.GetForgeTemplateKindForCard(card) || "aictrl-full").trim().toLowerCase();
    var metadata = (card && card.metadata && typeof card.metadata === "object") ? card.metadata : {};

    var candidates = [
      metadata.template_name,
      metadata.template,
      metadata.template_id,
      metadata.templateId,
      card && card.template_name,
      card && card.template,
      this.gCinter && this.gCinter.gCurrentTemplateName
    ];

    for (var i = 0; i < candidates.length; i++) {
      var candidate = this.NormalizeForgeTemplateName(candidates[i]);
      if (candidate && this.GetForgeTemplateKindForTemplateName(candidate) === kind) {
        return candidate;
      }
    }

    return this.GetDefaultForgeTemplateForKind(kind);
  },

  ApplyForgeTemplateHandoff: function (handoffCard, kind, templateName) {
    handoffCard = handoffCard || {};
    handoffCard.metadata = handoffCard.metadata || {};
    kind = String(kind || "aictrl-full").trim().toLowerCase() || "aictrl-full";
    templateName = this.NormalizeForgeTemplateName(templateName || this.GetDefaultForgeTemplateForKind(kind));

    handoffCard.forge_session_mode = kind;
    handoffCard.forge_template_kind = kind;
    handoffCard.allowed_template_kind = kind;
    handoffCard.allowed_template_family = kind;
    handoffCard.forge_template_lock = templateName;
    handoffCard.template_name = templateName;
    handoffCard.template = templateName;
    handoffCard.template_id = templateName;
    handoffCard.templateId = templateName;

    if (kind === "experience-tcg") {
      handoffCard.card_category = "TCG";
      handoffCard.card_section = "TCG";
      handoffCard.card_folder = "EXPC";
      handoffCard.card_type = "experience-tcg";
      handoffCard.uci_type_code = "EXPC";
      handoffCard.metadata.card_category = "TCG";
      handoffCard.metadata.card_section = "TCG";
      handoffCard.metadata.card_folder = "EXPC";
      handoffCard.metadata.card_type = "experience-tcg";
      handoffCard.metadata.uci_type_code = "EXPC";
    } else if (kind === "craftmaster-skin") {
      handoffCard.card_category = "craftmaster";
      handoffCard.card_type = "craftmaster-skin";
      handoffCard.metadata.card_category = "craftmaster";
      handoffCard.metadata.card_type = "craftmaster-skin";
    } else if (kind === "craftmaster-world") {
      handoffCard.card_category = "craftmaster";
      handoffCard.card_type = "craftmaster-world";
      handoffCard.metadata.card_category = "craftmaster";
      handoffCard.metadata.card_type = "craftmaster-world";
    }

    return handoffCard;
  },

  GetApplicationState: function () {
    return (this.gCinter && typeof this.gCinter.GetApplicationState === "function") ? this.gCinter.GetApplicationState() : null;
  },

  EnsureCollectionForgeStateGlobals: function () {
    return this.GetApplicationState ? this.GetApplicationState() : ((this.gCinter && typeof this.gCinter.GetApplicationState === "function") ? this.gCinter.GetApplicationState() : null);
  },

  // Records the Collection selection in CinterApplicationState.

  // The identity stored here is folder/file/scope/template metadata, not a second
  // copy of the card payload.  When a card object is supplied, ApplicationState also
  // records it by normalized card type so Forge can open the same selected card
  // without Collection and Forge talking directly to each other.

  RememberSelectedCollectionCardIdentity: function (context, card) {
    var state = this.GetApplicationState();
    if (!state || typeof state.RememberCollectionSelection !== "function") return null;
    context = Object.assign({}, context || {});
    if (card) context.card = card;
    if (!context.kind && !context.cardType) {
      context.kind = this.GetForgeTemplateKindForGalleryContext(context.folder || "", context.file || "", context.parent || "", context.scope || "");
    }
    if (!context.galleryKey) {
      context.galleryKey = this.BuildCollectionGalleryKey(context.scope || "", context.parent || "", context.folder || "");
    }
    if (this._vaultOnly) {
      this._vaultRememberedSelection = context;
      return context;
    }
    return state.RememberCollectionSelection(context);
  },

  GetRememberedCollectionCardIdentity: function () {
    if (this._vaultOnly) return this._vaultRememberedSelection || null;
    var state = this.GetApplicationState();
    if (!state) return null;
    if (typeof state.GetCollectionSelection === "function") return state.GetCollectionSelection();
    if (typeof state.getCollectionSelection === "function") return state.getCollectionSelection();
    return null;
  },

  RememberSelectedCollectionCardForForge: function (card, explicitKind, explicitUci) {
    var cinter = this.gCinter || window.Cinter || null;
    var state = this.GetApplicationState();
    if (!state || !card) return "";

    var contextKind = this._selectedCardFileContext && this._selectedCardFileContext.kind ? String(this._selectedCardFileContext.kind).trim().toLowerCase() : "";
    var kind = explicitKind || contextKind || (state.GetCardTypeForCard ? state.GetCardTypeForCard(card) : "aictrl-full") || "aictrl-full";
    if (kind === "pack" || card.__lightweightPackSelection) return "";
    var templateName = state.ResolveTemplateForCard ? state.ResolveTemplateForCard(card, kind) : "";
    var uci = String(explicitUci || this.getAuthoritativeCardUCI(card) || this._selectedCardUciHint || "").trim();

    if (cinter && typeof cinter.RememberSelectedApplicationCard === "function") {
      return cinter.RememberSelectedApplicationCard(card, { cardType: kind, templateName: templateName, uci: uci, source: "collection" });
    }
    return state.RememberSelectedCard ? state.RememberSelectedCard(card, { cardType: kind, templateName: templateName, uci: uci }) : "";
  },

  GetCurrentCollectionCardForForge: function (explicitKind) {
    var state = this.GetApplicationState();
    if (!state) return this.currentCard || null;
    var kind = state.normalizeCardType(explicitKind || state.GetCardTypeForCard(this.currentCard, ""));
    return state.getSelectedCard(kind) || this.currentCard || ((this.gCinter || window.Cinter || {}).gCurrentControlCard) || null;
  },

  BuildForgeSessionRequestForCurrentSelection: function (options) {
    options = options || {};
    var cinter = this.gCinter || window.Cinter || null;
    var state = this.GetApplicationState();
    if (!state) return null;

    // Explicit Collection menu launches pre-build the intended Forge session before
    // calling Cinter.WorkspaceButtonClicked("Forge").  WorkspaceButtonClicked then
    // asks Collection to prepare a session for the switch.  Without this handoff,
    // that second workspace-switch preparation can re-infer the mode from the
    // currently selected decoded card and overwrite CraftMaster World/Character with
    // stale AICTRL state.

    if (String(options.source || "") === "workspace-switch" && this._pendingExplicitForgeSessionRequest) {
      var explicitRequest = this._pendingExplicitForgeSessionRequest;
      this._pendingExplicitForgeSessionRequest = null;
      return explicitRequest;
    }

    var entry = null;
    try { entry = this.GetSelectedCarouselEntryForForge ? this.GetSelectedCarouselEntryForForge() : null; } catch (_) { entry = null; }

    var contextKind = "";
    if (entry) {
      contextKind = entry.kind || this.GetForgeTemplateKindForGalleryContext(entry.folder, entry.file, entry.parent, entry.scope);
    }
    if (!contextKind && this._selectedCardFileContext) {
      contextKind = this._selectedCardFileContext.kind || this.GetForgeTemplateKindForGalleryContext(
        this._selectedCardFileContext.folder,
        this._selectedCardFileContext.file,
        this._selectedCardFileContext.parent,
        this._selectedCardFileContext.scope
      );
    }

    // The top workspace button uses the carousel's selected card, not a stale
    // global Control Card left behind by another workspace.
    var card = this.currentCard || null;
    var selectedUci = String((entry && entry.uci) || this.getAuthoritativeCardUCI(card) || "").trim();
    var cardMatchesSelection = !entry || this.CurrentCardMatchesCarouselEntry(entry);
    if (!cardMatchesSelection) {
      console.warn("[Collection -> Forge] Selected carousel card is not loaded; opening empty Experience mode", selectedUci);
      card = null;
    }

    // Only Forge-authored card types may carry their content into Forge.
    // Registry, source, workshop and other cards always start an empty
    // Experience Card. Never infer a Forge type from the surrounding folder.
    // The selected card's UCI is authoritative for its category.  A decoded
    // CraftMaster card can contain an Experience template reference, which must
    // not change the mode of the card being handed to Forge.
    var cardUci = String(selectedUci || this.getAuthoritativeCardUCI(card) || "").toUpperCase();
    var categoryMatch = cardUci.match(/(?:EXPC|CRFT|SKIN|CRTL)(?=\d{8})/);
    var category = categoryMatch ? categoryMatch[0] : "";
    var kindsByCategory = {
      EXPC: "experience-tcg",
      CRFT: "craftmaster-world",
      SKIN: "craftmaster-skin",
      CRTL: "aictrl-full"
    };
    var cardKind = card ? this.GetForgeTemplateKindForCard(card) : "";
    var explicitTemplate = card && this.GetForgeTemplateKindForTemplateName(
      (card.metadata && (card.metadata.template_name || card.metadata.template)) || card.template_name || card.template || ""
    );
    var isForgeCard = !!(card && (category || explicitTemplate));
    var kind = category ? kindsByCategory[category] : (explicitTemplate || "experience-tcg");
    if (!isForgeCard) kind = "experience-tcg";
    var templateName = isForgeCard
      ? (category === "CRFT" ? "CRAFTMASTER-World" :
        category === "SKIN" ? "CRAFTMASTER-Character" :
          category === "CRTL" ? "AICTRL-Full-Purple" :
            category === "EXPC" ? "EXPERIENCE-TCG" :
              this.GetPreferredForgeTemplateForCard(card, kind))
      : "EXPERIENCE-TCG";

    if (!isForgeCard) {
      card = null;
      selectedUci = "";
    } else if (cinter && typeof cinter.RememberSelectedApplicationCard === "function") {
      cinter.RememberSelectedApplicationCard(card, {
        cardType: kind,
        templateName: templateName,
        uci: selectedUci,
        source: "collection-carousel"
      });
    }

    console.info("[Collection -> Forge] top workspace button", {
      cardType: kind,
      templateName: templateName,
      uci: selectedUci,
      loadedCard: !!card
    });
    return {
      source: "collection-top-button",
      card: card,
      cardType: kind,
      templateName: templateName,
      uci: selectedUci,
      locked: true
    };
  },

  GetForgePackForTemplate: function (templateName) {
    var wanted = this.NormalizeForgeTemplateName(templateName).toLowerCase();
    if (!wanted) return null;

    var manifests = [];
    if (this._sidebarController && this._sidebarController._packManifest) manifests.push(this._sidebarController._packManifest);
    if (this._packManifest) manifests.push(this._packManifest);

    function normalized(value) {
      return String(value || "").split(/[\\/]/).pop().replace(/\.(jpg|jpeg|png|webp)$/i, "").trim().toLowerCase();
    }

    for (var m = 0; m < manifests.length; m++) {
      var packs = Array.isArray(manifests[m] && manifests[m].packs) ? manifests[m].packs : [];
      for (var i = 0; i < packs.length; i++) {
        var pack = packs[i] || {};
        var candidates = [pack.content_template, pack.template_id, pack.pack_card_template];
        var cards = Array.isArray(pack.cards) ? pack.cards : [];
        var refs = Array.isArray(pack.card_references) ? pack.card_references : [];
        for (var c = 0; c < cards.length; c++) candidates.push(cards[c]);
        for (var r = 0; r < refs.length; r++) candidates.push(refs[r] && (refs[r].id || refs[r].card));

        for (var k = 0; k < candidates.length; k++) {
          var candidate = normalized(candidates[k]);
          if (!candidate) continue;
          if (candidate === wanted || candidate.indexOf(wanted + "-") === 0 || wanted.indexOf(candidate + "-") === 0) return pack;
        }
      }
    }
    return null;
  },

  RequireInstalledForgeTemplate: function (templateName, modeLabel) {
    templateName = String(templateName || "").trim();

    // Collection already owns the authoritative Pack projection used to draw
    // Installed/Available. Forge-mode entry must use that same Pack state.
    // Do not reject an installed Pack merely because an exact template filename
    // is absent from, or has not yet reached, CinterSteam's plugin-manifest cache.
    var pack = this.GetForgePackForTemplate(templateName);
    if (pack && (pack.payload_installed === true || pack.built_in === true || pack.included === true)) return true;

    var steam = window.CinterForgeSteam || null;
    var installed = !!(steam && typeof steam.templateCardLooksInstalled === "function" && steam.templateCardLooksInstalled(templateName));
    if (installed) return true;

    var label = String(modeLabel || "This mode").trim();
    window.alert(label + " is not available because its required Pack is not installed.");
    return false;
  },

  OpenForgeForCraftMasterMode: function (kind) {

    // CraftMaster is no longer a separate authoring workspace.
    // Collection is the launcher/source of truth; Forge receives a locked
    // CraftMaster session and edits/generates only that handed-off card.

    // This function is explicit-mode only.  It must not let the later
    // workspace-switch handoff re-infer the mode from stale selected AICTRL
    // card state, so it stages _pendingExplicitForgeSessionRequest before
    // calling WorkspaceButtonClicked("Forge").

    kind = String(kind || "craftmaster-world").trim().toLowerCase();
    if (kind !== "craftmaster-skin") kind = "craftmaster-world";

    var templateFamily = kind === "craftmaster-skin" ? "CRAFTMASTER-Skin" : "CRAFTMASTER-World";
    var cinter = this.gCinter || window.Cinter || null;
    var templateName = (cinter && typeof cinter.ResolveTemplatePluginName === "function")
      ? cinter.ResolveTemplatePluginName("forge", templateFamily, templateFamily)
      : templateFamily;
    var modeName = kind;
    var titleText = kind === "craftmaster-skin" ? "CraftMaster Skin" : "CraftMaster World";
    if (!this.RequireInstalledForgeTemplate(templateName, titleText)) return false;

    var card = this.GetCurrentCollectionCardForForge(kind) || this.currentCard || (this.gCinter ? this.gCinter.gCurrentControlCard : null) || {};
    var metadata = (card && card.metadata && typeof card.metadata === "object") ? card.metadata : {};
    var sourceUci = this.getAuthoritativeCardUCI(card) || String(metadata.uci || "").trim();

    var handoffCard = Object.assign({}, card);
    handoffCard.metadata = Object.assign({}, metadata);

    handoffCard.save_intent = "new-card";
    handoffCard.new_card_mode = modeName;
    handoffCard.card_category = "craftmaster";
    handoffCard.card_type = modeName;
    handoffCard.card_session_type = kind;
    handoffCard.collection_card_type = kind;
    handoffCard.forge_template_kind = kind;
    handoffCard.allowed_template_kind = kind;
    handoffCard.forge_session_mode = kind;
    handoffCard.forge_template_lock = templateName;
    handoffCard.allowed_template_family = kind;
    handoffCard.template_name = templateName;
    handoffCard.template = templateName;
    handoffCard.template_id = templateName;
    handoffCard.templateId = templateName;

    if (!handoffCard.metadata.title && !handoffCard.metadata.card_title) {
      handoffCard.metadata.title = titleText;
      handoffCard.metadata.card_title = titleText;
    }

    delete handoffCard.uci;
    delete handoffCard.date;
    delete handoffCard.number;
    delete handoffCard.metadata.uci;
    delete handoffCard.metadata.date;
    delete handoffCard.metadata.number;

    if (sourceUci) {
      handoffCard.source_uci = sourceUci;
      handoffCard.metadata.source_uci = sourceUci;
      handoffCard.metadata.base_uci = sourceUci;
      handoffCard.metadata.original_uci = sourceUci;
      handoffCard.metadata.source_date = metadata.date || "";
    }

    var state = (cinter && typeof cinter.GetApplicationState === "function") ? cinter.GetApplicationState() : null;
    if (cinter && state) {
      var request = { source: "collection-explicit-launch", card: handoffCard, cardType: kind, templateName: templateName, locked: true };
      this._pendingExplicitForgeSessionRequest = request;

      if (typeof cinter.BeginForgeSession === "function") {
        cinter.BeginForgeSession(request);
      } else if (state.BeginForgeSession) {
        state.BeginForgeSession(request);
      }
      cinter.gCurrentControlCard = handoffCard;
      cinter.gCurrentControlCardUCI = null;
      cinter.gCurrentTemplateName = templateName;
      cinter.gForgeTemplateKind = kind;
      cinter.gForgeTemplateLock = templateName;
      cinter.gForgeSessionMode = kind;
      if (typeof cinter.WorkspaceButtonClicked === "function") {
        cinter.WorkspaceButtonClicked("Forge");
      }
    }
    return false;
  },

  GetCarouselSelectedUCI: function () {
    var carousel = this.instacardViewer && this.instacardViewer.carousel ? this.instacardViewer.carousel : (this.carousel || null);
    var candidates = [];
    function push(v) { if (v !== undefined && v !== null && String(v).trim()) candidates.push(v); }

    try { if (carousel && typeof carousel.GetSelectedUCI === "function") push(carousel.GetSelectedUCI()); } catch (_) { }
    try { if (carousel && typeof carousel.GetCurrentUCI === "function") push(carousel.GetCurrentUCI()); } catch (_) { }
    try { if (carousel && typeof carousel.GetSelectedCard === "function") { var c = carousel.GetSelectedCard(); push(c && (c.uci || c.card_uci || c.id)); } } catch (_) { }
    try { if (carousel && typeof carousel.GetCurrentCard === "function") { var cc = carousel.GetCurrentCard(); push(cc && (cc.uci || cc.card_uci || cc.id)); } } catch (_) { }

    if (carousel) {
      push(carousel.selected_uci); push(carousel.current_uci); push(carousel.selectedUCI); push(carousel.currentUCI);
      push(carousel.selectedCardUCI); push(carousel.currentCardUCI);
      if (carousel.selectedCard) push(carousel.selectedCard.uci || carousel.selectedCard.card_uci || carousel.selectedCard.id);
      if (carousel.currentCard) push(carousel.currentCard.uci || carousel.currentCard.card_uci || carousel.currentCard.id);
      if (carousel._carousel) {
        push(carousel._carousel.selected_uci); push(carousel._carousel.current_uci); push(carousel._carousel.selectedUCI); push(carousel._carousel.currentUCI);
        if (carousel._carousel.selectedCard) push(carousel._carousel.selectedCard.uci || carousel._carousel.selectedCard.card_uci || carousel._carousel.selectedCard.id);
        if (carousel._carousel.currentCard) push(carousel._carousel.currentCard.uci || carousel._carousel.currentCard.card_uci || carousel._carousel.currentCard.id);
      }
    }

    try {
      var root = carousel && carousel._carousel ? carousel._carousel.root : null;
      if (root && root.querySelector) {
        var selected = root.querySelector("[aria-selected='true'], .is-selected, .selected, .active, [data-selected='true'], [data-active='true']");
        if (selected) {
          push(selected.getAttribute("data-uci"));
          push(selected.getAttribute("data-card-uci"));
          push(selected.getAttribute("data-carousel-uci"));
          push(selected.getAttribute("data-cardfile-uci"));
          push(selected.getAttribute("data-cardinfo-base"));
          push(selected.getAttribute("data-cardInfo-base"));
          if (selected.dataset) push(selected.dataset.uci || selected.dataset.cardUci || selected.dataset.carouselUci || selected.dataset.cardfileUci || selected.dataset.cardinfoBase || selected.dataset.cardInfoBase);
        }
      }
    } catch (_) { }

    for (var i = 0; i < candidates.length; i++) {
      var value = String(candidates[i] || "").replace(/\.(jpg|jpeg|png|webp)$/i, "").replace(/_original$/i, "").trim();
      if (value) return value;
    }
    return "";
  },

  GetCarouselEntryByUCI: function (uci) {
    var wanted = String(uci || "").replace(/\.(jpg|jpeg|png|webp)$/i, "").replace(/_original$/i, "").trim().toLowerCase();
    if (!wanted) return null;
    var entries = this._carouselCardEntries || [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i] || {};
      var candidate = String(entry.uci || "").replace(/\.(jpg|jpeg|png|webp)$/i, "").replace(/_original$/i, "").trim().toLowerCase();
      if (candidate === wanted) return entry;
    }
    return null;
  },

  GetCarouselEntryByFile: function (fileName) {
    var wanted = String(fileName || "").split(/[\\/]/).pop().replace(/\.(jpg|jpeg|png|webp)$/i, "").trim().toLowerCase();
    if (!wanted) return null;
    var entries = this._carouselCardEntries || [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i] || {};
      var values = [entry.file, entry.name, entry.uci, entry.item && entry.item.name, entry.item && entry.item.file];
      for (var v = 0; v < values.length; v++) {
        var candidate = String(values[v] || "").split(/[\\/]/).pop().replace(/\.(jpg|jpeg|png|webp)$/i, "").trim().toLowerCase();
        if (candidate && candidate === wanted) return entry;
      }
    }
    return null;
  },

  GetAuthoritativePackManifestEntry: function (item, context, galleryEntry) {
    item = item || {};
    context = context || {};
    galleryEntry = galleryEntry || null;

    var candidates = [];
    function add(value) {
      var raw = String(value || "").trim();
      if (!raw) return;
      var base = raw.split(/[\\/]/).pop().replace(/\.(jpg|jpeg|png|webp)$/i, "").trim().toLowerCase();
      if (base && candidates.indexOf(base) < 0) candidates.push(base);
      var full = raw.replace(/^CinterForge\s*-\s*/i, "").replace(/\.(jpg|jpeg|png|webp)$/i, "").trim().toLowerCase();
      if (full && candidates.indexOf(full) < 0) candidates.push(full);
    }

    add(context.file); add(context.uci); add(item.name); add(item.file); add(item.artifact_name);
    add(item.pack_title); add(item.title); add(item.displayName);
    if (item.pack) {
      add(item.pack.artifact_name); add(item.pack.pack_name); add(item.pack.pack_title); add(item.pack.Title);
      var itemPayloads = Array.isArray(item.pack.payload_cards) ? item.pack.payload_cards : [];
      for (var ip = 0; ip < itemPayloads.length; ip++) add(itemPayloads[ip]);
    }
    if (galleryEntry) {
      add(galleryEntry.file); add(galleryEntry.uci);
      if (galleryEntry.item) { add(galleryEntry.item.name); add(galleryEntry.item.file); add(galleryEntry.item.artifact_name); }
      if (galleryEntry.pack) { add(galleryEntry.pack.artifact_name); add(galleryEntry.pack.pack_name); add(galleryEntry.pack.pack_title); }
    }

    var manifests = [];
    if (this._sidebarController && this._sidebarController._packManifest) manifests.push(this._sidebarController._packManifest);
    if (this._packManifest) manifests.push(this._packManifest);
    for (var m = 0; m < manifests.length; m++) {
      var packs = Array.isArray(manifests[m] && manifests[m].packs) ? manifests[m].packs : [];
      for (var i = 0; i < packs.length; i++) {
        var pack = packs[i] || {};
        var keys = [];
        function pushKey(value) {
          var raw = String(value || "").trim();
          if (!raw) return;
          var base = raw.split(/[\\/]/).pop().replace(/\.(jpg|jpeg|png|webp)$/i, "").trim().toLowerCase();
          if (base) keys.push(base);
          var full = raw.replace(/^CinterForge\s*-\s*/i, "").replace(/\.(jpg|jpeg|png|webp)$/i, "").trim().toLowerCase();
          if (full) keys.push(full);
        }
        pushKey(pack.artifact_name); pushKey(pack.pack_name); pushKey(pack.pack_title); pushKey(pack.Title);
        pushKey(pack.steam_app_name); pushKey(pack.pack_card_image); pushKey(pack.runtime_pack_card_image);
        var payloads = Array.isArray(pack.payload_cards) ? pack.payload_cards : [];
        for (var p = 0; p < payloads.length; p++) pushKey(payloads[p]);
        for (var c = 0; c < candidates.length; c++) {
          if (keys.indexOf(candidates[c]) >= 0) return pack;
        }
      }
    }

    return (item && item.pack) || (galleryEntry && galleryEntry.pack) || (galleryEntry && galleryEntry.item && galleryEntry.item.pack) || null;
  },

  GetSelectedCarouselEntryForForge: function () {
    var selectedUci = this.GetCarouselSelectedUCI();
    var entry = this.GetCarouselEntryByUCI(selectedUci);
    return entry || this._lastSelectedCarouselEntry || null;
  },

  CurrentCardMatchesCarouselEntry: function (entry) {
    if (!entry) return true;
    if (entry.galleryKey && this._activeCollectionGalleryKey && entry.galleryKey !== this._activeCollectionGalleryKey) return false;
    var ctx = this.currentCard && this.currentCard.__collectionFileContext ? this.currentCard.__collectionFileContext : null;
    if (ctx && entry.folder && entry.file) {
      var sameFile = String(ctx.file || "") === String(entry.file || "");
      var sameFolder = String(ctx.folder || "") === String(entry.folder || "");
      var sameParent = String(ctx.parent || "") === String(entry.parent || "");
      if (sameFile && sameFolder && sameParent) return true;
    }
    var currentUci = this.NormalizeCarouselKey(this.getAuthoritativeCardUCI(this.currentCard) || this._selectedCardUciHint || "");
    var wanted = this.NormalizeCarouselKey(entry.uci || "");
    return !!(currentUci && wanted && currentUci === wanted);
  },

  ApplyCarouselSelectionForForge: function (mode, options) {
    options = options || {};
    if (options.skipCarouselResolve === true) return false;
    var entry = this.GetSelectedCarouselEntryForForge();
    if (!entry || !entry.folder || !entry.file) return false;

    var self = this;
    this._lastSelectedCarouselEntry = entry;
    if (entry.kind) this.SetCurrentCollectionCardTypeForForge(entry.kind);

    if (this.CurrentCardMatchesCarouselEntry(entry)) {
      this.BuildForgeSessionRequestForCurrentSelection({ source: "carousel-current" });
      return false;
    }

    this.loadCardFromBrowserEntry(entry.item || entry, entry.folder, entry.file, entry.uci || entry.file, entry.parent || "", function () {
      self.OpenForgeForNewCard(mode, { skipCarouselResolve: true });
    });
    return true;
  },

  OpenForgeForEmptyControlCard: function () {
    // New means new: never inherit the selected Collection card or its UCI.
    // In particular, an Experience card must not supply its template or source
    // metadata to an AI Control session.
    var cinter = this.gCinter || window.Cinter;
    var state = this.GetApplicationState();
    if (!cinter || !state) {
      throw new Error("Cannot create Control Card: application state is unavailable");
    }

    var templateName = "AICTRL-Full-Purple";
    if (!this.RequireInstalledForgeTemplate(templateName, "Control Card")) return false;

    var card = {
      metadata: {
        save_intent: "new-card",
        new_card_mode: "aictrl-full",
        template_name: templateName,
        template: templateName,
        uci_type_code: "CTRL"
      },
      save_intent: "new-card",
      new_card_mode: "aictrl-full"
    };
    this.ApplyForgeTemplateHandoff(card, "aictrl-full", templateName);

    var request = {
      source: "collection-explicit-launch",
      card: card,
      cardType: "aictrl-full",
      templateName: templateName,
      locked: true
    };
    cinter.pendingIFEditorProject = null;
    this._pendingExplicitForgeSessionRequest = request;
    if (typeof cinter.BeginForgeSession === "function") {
      cinter.BeginForgeSession(request);
    } else if (typeof state.BeginForgeSession === "function") {
      state.BeginForgeSession(request);
    }
    cinter.gCurrentControlCard = card;
    cinter.gCurrentControlCardUCI = null;
    cinter.gCurrentTemplateName = templateName;
    console.log("[Collection.NewCard] empty Control Card Forge session", templateName);
    cinter.WorkspaceButtonClicked("Forge");
    return false;
  },

  OpenForgeForNewCard: function (mode, options) {
    var cinter = this.gCinter || window.Cinter || null;
    if (cinter) cinter.pendingIFEditorProject = null;
    options = options || {};
    if (this.ApplyCarouselSelectionForForge(mode, options)) return false;

    var state = this.GetApplicationState();
    var handoffKind = (this._lastSelectedCarouselEntry && this._lastSelectedCarouselEntry.kind) || (this._selectedCardFileContext && this._selectedCardFileContext.kind) || (state && state.GetCardTypeForCard ? state.GetCardTypeForCard(this.currentCard, "") : "") || "";
    if (handoffKind) this.SetCurrentCollectionCardTypeForForge(handoffKind);
    var card = this.GetCurrentCollectionCardForForge(handoffKind) || this.currentCard || (this.gCinter ? this.gCinter.gCurrentControlCard : null) || {};
    var metadata = (card && card.metadata && typeof card.metadata === "object") ? card.metadata : {};
    var sourceUci = this.getAuthoritativeCardUCI(card) || String(metadata.uci || "").trim();

    var handoffCard = Object.assign({}, card);
    handoffCard.metadata = Object.assign({}, metadata);
    handoffCard.save_intent = "new-card";
    handoffCard.metadata.save_intent = "new-card";
    handoffCard.new_card_mode = String(mode || "new-card").trim();
    handoffCard.metadata.new_card_mode = handoffCard.new_card_mode;

    delete handoffCard.uci;
    delete handoffCard.date;
    delete handoffCard.number;
    delete handoffCard.metadata.uci;
    delete handoffCard.metadata.date;
    delete handoffCard.metadata.number;

    if (sourceUci) {
      handoffCard.source_uci = sourceUci;
      handoffCard.metadata.source_uci = sourceUci;
      handoffCard.metadata.base_uci = sourceUci;
      handoffCard.metadata.original_uci = sourceUci;
      handoffCard.metadata.source_date = metadata.date || "";
    }

    var cinter = this.gCinter || window.Cinter || null;
    state = state || ((cinter && typeof cinter.GetApplicationState === "function") ? cinter.GetApplicationState() : null);
    if (cinter && state) {
      var finalKind = state.NormalizeCardType ? state.NormalizeCardType(handoffKind || state.GetCardTypeForCard(handoffCard)) : (handoffKind || "aictrl-full");
      var finalTemplate = state.ResolveTemplateForCard ? state.ResolveTemplateForCard(handoffCard, finalKind) : "";
      if (!this.RequireInstalledForgeTemplate(finalTemplate, "Control Cards")) return false;
      var request = { source: "collection-explicit-launch", card: handoffCard, cardType: finalKind, templateName: finalTemplate, locked: true };
      this._pendingExplicitForgeSessionRequest = request;
      if (typeof cinter.BeginForgeSession === "function") {
        cinter.BeginForgeSession(request);
      } else if (state.BeginForgeSession) {
        state.BeginForgeSession(request);
      }
      cinter.gCurrentControlCard = handoffCard;
      cinter.gCurrentControlCardUCI = null;
      if (typeof cinter.WorkspaceButtonClicked === "function") {
        cinter.WorkspaceButtonClicked("Forge");
      }
    }
    return false;
  },

  OpenForgeForTCGMode: function () {
    var cinter = this.gCinter || window.Cinter || null;
    var state = this.GetApplicationState();
    if (!cinter || !state) return false;

    // A new Experience Card must never inherit the previous IFEditor stage.
    cinter.pendingIFEditorProject = null;

    // Experience is an application card mode, not a template-picker action.
    // Establish the same card-type authority used when an existing EXPC card
    // is selected before constructing the new-card session.  Do not gate this
    // menu handoff on Collection's asynchronously loaded Pack projection; Forge
    // owns loading/validating the EXPERIENCE-TCG runtime when the session opens.
    this.SetCurrentCollectionCardTypeForForge("experience-tcg", "EXPERIENCE-TCG");

    var card = this.GetCurrentCollectionCardForForge("aictrl-full") || this.currentCard || (this.gCinter ? this.gCinter.gCurrentControlCard : null) || {};
    var metadata = (card && card.metadata && typeof card.metadata === "object") ? card.metadata : {};
    var sourceUci = this.getAuthoritativeCardUCI(card) || String(metadata.uci || "").trim();

    var handoffCard = {
      metadata: {},
      save_intent: "new-card",
      new_card_mode: "tcg"
    };

    if (card && this.IsSourceImageCard(card)) {
      handoffCard.source_image_card = card;
      handoffCard.source_card = card;
      if (sourceUci) {
        handoffCard.source_uci = sourceUci;
        handoffCard.metadata.source_uci = sourceUci;
        handoffCard.metadata.source_image_uci = sourceUci;
        handoffCard.metadata.source_card_uci = sourceUci;
        handoffCard.metadata.base_uci = sourceUci;
        handoffCard.metadata.original_uci = sourceUci;
      }
    }

    handoffCard.metadata.save_intent = "new-card";
    handoffCard.metadata.new_card_mode = "tcg";
    this.ApplyForgeTemplateHandoff(handoffCard, "experience-tcg", "EXPERIENCE-TCG");

    var request = { source: "collection-explicit-launch", card: handoffCard, cardType: "experience-tcg", templateName: "EXPERIENCE-TCG", locked: true };
    this._pendingExplicitForgeSessionRequest = request;
    if (typeof cinter.BeginForgeSession === "function") {
      cinter.BeginForgeSession(request);
    } else if (state.BeginForgeSession) {
      state.BeginForgeSession(request);
    }
    cinter.gCurrentControlCard = handoffCard;
    cinter.gCurrentControlCardUCI = null;
    cinter.gCurrentTemplateName = "EXPERIENCE-TCG";
    if (typeof cinter.WorkspaceButtonClicked === "function") cinter.WorkspaceButtonClicked("Forge");
    return false;
  },

  IsSourceImageCard: function (card) {
    if (!card || typeof card !== "object") return false;
    var metadata = card.metadata && typeof card.metadata === "object" ? card.metadata : {};
    var ctx = card.__collectionFileContext || this._selectedCardFileContext || {};
    var typeCode = String(metadata.uci_type_code || metadata.type_code || card.uci_type_code || card.type_code || "").trim().toUpperCase();
    if (typeCode === "SRCI") return true;
    var uciText = String(metadata.uci || card.uci || ctx.uci || "").toUpperCase();
    if (uciText.indexOf("SRCI#") === 0 || uciText.indexOf("#SRCI#") >= 0) return true;
    var category = String(metadata.card_category || card.card_category || "").trim().toLowerCase();
    var type = String(metadata.card_type || card.card_type || metadata.cardType || card.cardType || "").trim().toLowerCase();
    if (category === "source" && (type === "source-image" || type === "srci" || type === "source image")) return true;
    var contextText = [ctx.scope, ctx.parent, ctx.folder, ctx.file].join(" ").toLowerCase();
    return contextText.indexOf("source-image") >= 0 || contextText.indexOf("source image") >= 0 || contextText.indexOf("srci") >= 0;
  },

  OpenCurrentCardInForgeAsNew: function () {
    return this.OpenForgeForNewCard("new-from-selected-card");
  },


  // ============================================================
  //  Vault Identifire stub - placeholder for scanning workflow
  // ============================================================

  /**
   * Opens the Identifire scanning/registry flow.
   * Currently a stub that emits a DOM event and logs; wire this to the real
   * Identifire entrypoint when available (CinterForge desktop / AR iOS).
   */
  OpenIdentifire: function () {
    try { console.log("[Collection] OpenIdentifire() called - stub, awaiting backend flow"); } catch (_) { }

    // Try to forward to Cinter if it knows how to open Identifire
    var cinter = this.gCinter || window.Cinter || null;
    if (cinter && typeof cinter.HandleCommand === "function") {
      try {
        var cmd = document.createElement("div");
        cmd.setAttribute("data-action", "open-identifire");
        return cinter.HandleCommand(cmd);
      } catch (_) { }
    }

    // Fallback: emit a DOM event for external wiring (e.g. Cinter desktop bridge)
    try {
      document.dispatchEvent(new CustomEvent("collection:open-identifire", {
        bubbles: true,
        detail: { source: "collection-vault-button" }
      }));
    } catch (_) { }

    // Visual feedback while Identifire is stubbed
    if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") {
      this.gCinter.UpdateStatusBar("Identifire scanning flow - not yet implemented", { origin: "Collection.Identifire", state: "info" });
    }

    return false;
  },
  renderEmptyPanel: function () {
    const cc = this.currentCard || (!this._vaultOnly && this.gCinter && this.gCinter.gCurrentControlCard);
    if (cc && cc.metadata) {
      // If a card exists, render its panel instead of nuking UI
      this.selectCard(cc);
      return;
    }

    this.panelRenderer.setValues({});
    this.panelRenderer.setSchema({ cinterui: { panel: { sections: [] }, sources: {} } });
    this.panelRenderer.render();
    this.renderTemplateMenu(null);
  },


  // ---- Template loading ----

  GetLoadedCardTemplateBundle: function (card) {
    if (!card || typeof card !== "object") return null;
    const io = this.gCinter && this.gCinter.controlCardIO;
    if (!io) return null;
    return io.GetCardPackageBundle(card);
  },

  GetTemplateNameFromTemplateObject: function (template) {
    if (!template || typeof template !== "object") return "";
    var candidates = [
      template.template_name,
      template.template,
      template.template_id,
      template.templateId,
      template.name,
      template.id,
      template.title,
      template.label,
      template.header && template.header.template_name,
      template.header && template.header.template,
      template.header && template.header.template_id,
      template.document && template.document.template_name,
      template.document && template.document.template,
      template.document && template.document.id
    ];
    for (var i = 0; i < candidates.length; i++) {
      var name = this.normalizeTemplateName(candidates[i]);
      if (name) return name;
    }
    return "";
  },

  GetTemplateNameFromLoadedCard: function (card, bundle) {
    card = card || this.currentCard || null;
    var metadata = (card && card.metadata && typeof card.metadata === "object") ? card.metadata : {};
    bundle = bundle || this.GetLoadedCardTemplateBundle(card);

    var candidates = [
      metadata.template_name,
      metadata.template,
      metadata.template_id,
      metadata.templateId,
      card && card.template_name,
      card && card.template,
      card && card.template_id,
      card && card.templateId,
      bundle && bundle.templateName,
      bundle && bundle.card && bundle.card.templateName,
      bundle && bundle.card && bundle.card.metadata && bundle.card.metadata.template_name,
      this.GetTemplateNameFromTemplateObject(bundle && bundle.template)
    ];

    for (var i = 0; i < candidates.length; i++) {
      var name = this.normalizeTemplateName(candidates[i]);
      if (name) return name;
    }
    return "";
  },

  ApplyLoadedCardTemplateIdentity: function (card, templateName) {
    if (!card || !templateName) return "";
    templateName = this.normalizeTemplateName(templateName);
    if (!templateName) return "";
    card.metadata = card.metadata || {};
    card.template_name = templateName;
    card.template = templateName;
    card.template_id = templateName;
    card.templateId = templateName;
    card.metadata.template_name = templateName;
    card.metadata.template = templateName;
    card.metadata.template_id = templateName;
    card.metadata.templateId = templateName;
    try { if (this.gCinter) this.gCinter.gCurrentTemplateName = templateName; } catch (_) { }
    return templateName;
  },


  // Resolves the CinterUI template schema for the selected card.

  // Values always come from the selected loaded card.  This function only resolves
  // the schema used to render/edit those values.  It delegates to Cinter's shared
  // template-card resolver so Collection and Forge agree about embedded card
  // packages, registered template-card bundles, aliases, and schema location.

  // Do not reintroduce loose /Templates JSON loading here and do not fabricate a
  // generic metadata panel.  A missing schema should stay visible as a real error.

  fetchTemplateJson: async function (templateId) {
    var card = arguments.length > 1 ? arguments[1] : null;
    var name = this.normalizeTemplateName(
      templateId ||
      (card && card.metadata && (card.metadata.template_name || card.metadata.template || card.metadata.template_id || card.metadata.templateId)) ||
      (card && (card.template_name || card.template || card.template_id || card.templateId)) ||
      this.templateName || ""
    );

    if (!name) return null;

    // Collection values come from the selected loaded card.  The property schema
    // comes from the selected card's template package using the same Cinter-owned
    // template-card resolver that Forge uses.  This is not a generic fallback and
    // it does not fetch loose /Templates JSON; it resolves real template-card
    // packages through Cinter so Forge and Collection share one cache/source of
    // truth.

    const template = await this.gCinter.GetTemplateJsonForCard(card, name, { workspace: this });
    if (!template) throw new Error("Collection template panel unavailable: " + name);
    this.ApplyLoadedCardTemplateIdentity(card, name);
    this._templateCache[name] = template;
    return template;
  },

  // ---- Card selection / loading ----

  buildCardFileURL: function (folderName, fileName, parentName) {
    if (!fileName) return "";
    var parent = String(parentName || (this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options.parent : "") || "").trim();
    var folderParts = folderName ? String(folderName).split("/").filter(Boolean) : [];
    var segments = ["Cards"];
    if (parent && (!folderParts.length || folderParts[0] !== parent)) {
      segments.push(parent);
    }
    for (var i = 0; i < folderParts.length; i++) {
      segments.push(folderParts[i]);
    }
    segments.push(fileName);
    var encodedPath = segments.map(function (part) { return encodeURIComponent(part); }).join("/");
    return this.viewerServiceBase.replace(/\/+$/, "") + "/user?/" + encodedPath;
  },

  getExplicitCardUrlFromGalleryItem: function (item) {
    item = item || {};
    return this.browserURLForDeclaredAssetPath(item.card_url || item.url || item.image_url || item.cardUrl || item.imageUrl || "");
  },

  buildCollectionFileContextFromGalleryItem: function (item, folderName, fileName, uciString, parentName, scopeName) {
    item = item || {};
    var folder = String(item.folder || folderName || "");
    var file = String(item.name || item.file || fileName || "");
    var parent = String(item.parent || parentName || "");
    var rawScope = String(scopeName || item.scope || (this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options.scope : "") || "");
    var contextScope = this.inferCollectionScopeFromFolderContext(folder, parent, rawScope, "");
    var uci = String(uciString || item.uci || item.card_uci || file || "").replace(/\.(jpg|jpeg)$/i, "");
    var isPackCard = ["steam-packs", "published-story-packs"].includes(contextScope) && (item.role === "pack_card" || String(item.kind || "").toLowerCase() === "pack");
    var contextKind = isPackCard ? "pack" :
      (String(item.kind || "") || this.GetForgeTemplateKindForGalleryContext(folder, file, parent, contextScope));
    return {
      folder: folder,
      file: file,
      uci: uci,
      parent: parent,
      scope: contextScope,
      galleryKey: this.BuildCollectionGalleryKey(contextScope, parent, folder),
      kind: contextKind,
      role: isPackCard ? "pack_card" : (item.role || ""),
      pack: item.pack || null,
      item: item || null
    };
  },

  loadCardFromBrowserEntry: function (item, folderName, fileName, uciString, parentName, callback) {
    item = item || {};
    var context = this.buildCollectionFileContextFromGalleryItem(item, folderName, fileName, uciString, parentName, item.scope || "");
    var url = this.getExplicitCardUrlFromGalleryItem(item);
    if (!url && context.folder && context.file) {
      url = this.buildCardFileURL(context.folder, context.file, context.parent);
    }
    if (!url) return;

    this._selectedCardUciHint = String(context.uci || context.file || "").replace(/\.(jpg|jpeg)$/i, "");
    this._selectedCardFileContext = context;
    if (context.kind && context.scope !== 'published-story-packs') this.SetCurrentCollectionCardTypeForForge(context.kind);
    this.RememberSelectedCollectionCardIdentity(this._selectedCardFileContext, null);

    // Show the selected card face immediately from the already-resolved HTTP
    // URL. Property/payload decoding can continue without leaving the previous
    // card visible, which was especially noticeable on larger CraftMaster world
    // cards. This stays on CardTransport's 512 KB card-image path.
    try {
      if (this.instacardViewer && typeof this.instacardViewer.SetPrimaryCardImageURL === "function") {
        this.instacardViewer.SetPrimaryCardImageURL(url, {
          source: "collection-selection-immediate",
          isCard: true,
          flipV: false,
          flipU: false
        });
      }
    } catch (previewError) {
      console.warn("[Collection] immediate selected-card preview failed", previewError);
    }

    // Grid click events only carry DOM fields, so recover the authoritative
    // gallery item before deciding whether a Pack payload is installed.
    // Without this, every Pack looked uninstalled after click even though the
    // gallery/manifest entry correctly said payload_installed=true.
    if (["steam-packs", "published-story-packs"].includes(context.scope) && context.role === "pack_card") {
      var galleryEntry = this.GetCarouselEntryByUCI(context.uci || context.file) || this.GetCarouselEntryByFile(context.file);
      var galleryItem = galleryEntry && galleryEntry.item ? galleryEntry.item : null;
      var authoritativePack = this.GetAuthoritativePackManifestEntry(item, context, galleryEntry);
      if (galleryItem || authoritativePack) {
        item = Object.assign({}, galleryItem || {}, item, { pack: Object.assign({}, authoritativePack || {}, (galleryItem && galleryItem.pack) || {}, item.pack || {}) });
        if (authoritativePack && authoritativePack.payload_installed === true) item.payload_installed = true;
        context = this.buildCollectionFileContextFromGalleryItem(item, folderName, fileName, uciString, parentName, item.scope || context.scope || "");
        context.pack = item.pack || authoritativePack || null;
        this._selectedCardFileContext = context;
      }

      var payloadInstalled = item.payload_installed === true ||
        !!(authoritativePack && authoritativePack.payload_installed === true) ||
        !!(item.pack && item.pack.payload_installed === true) ||
        !!(galleryEntry && galleryEntry.pack && galleryEntry.pack.payload_installed === true) ||
        !!(galleryItem && galleryItem.payload_installed === true);

      // Pack properties and Pack Contents already exist in the authoritative
      // manifest entry. Installed state changes controls/status only; it must not
      // force the large Pack card through the full CinterCard payload decoder.
      {
        // Keep the complete catalog manifest entry attached to the selected
        // card.  The lightweight grid item is not guaranteed to carry nested
        // contents/bound_dlcs, and the property-panel render must not erase the
        // Pack Contents authority.
        var packMeta = Object.assign(
          {},
          authoritativePack || {},
          (galleryEntry && galleryEntry.pack) || {},
          (galleryItem && galleryItem.pack) || {},
          item.pack || {},
          // Flattened fields only override when actually supplied.
          Object.fromEntries(["contents", "included_cards", "bound_dlcs", "installer"]
            .filter(function (key) { return item[key] != null && (!item.pack || item.pack[key] == null); })
            .map(function (key) { return [key, item[key]]; }))
        );
        packMeta.payload_installed = payloadInstalled;
        var displayTitle = String(item.displayName || item.title || packMeta.pack_title || packMeta.title || context.file || "Pack");
        var catalogCard = {
          metadata: Object.assign({}, packMeta, {
            title: displayTitle,
            Title: displayTitle,
            name: packMeta.pack_name || displayTitle,
            installed: payloadInstalled,
            payload_installed: payloadInstalled,
            install_status: payloadInstalled ? "Installed" : "Not Installed"
          }),
          card_image_url: url,
          image_url: url,
          file: context.file,
          __collectionFileContext: context,
          __packManifestEntry: packMeta,
          __catalogOnlyPack: !payloadInstalled,
          __lightweightPackSelection: true
        };

        if (this.currentCard && this.currentCard !== catalogCard) this.releaseCardObjectUrls(this.currentCard);
        this.currentCard = catalogCard;
        this.RememberSelectedCollectionCardIdentity(context, catalogCard);
        if (context.scope !== "published-story-packs") this.RememberSelectedCollectionCardForForge(catalogCard);

        this.panelRenderer.setValues(catalogCard.metadata);
        this.panelRenderer.setSchema({
          cinterui: {
            panel: {
              sections: [{
                id: "pack-identity",
                title: "Pack",
                open: true,
                controls: [
                  { id: "title", label: "Name", type: "display", readOnly: true },
                  { id: "install_status", label: "Status", type: "display", readOnly: true },
                  { id: "content_id", label: "Content ID", type: "display", readOnly: true },
                  ...(window.CINTERFORGE_DESKTOP_HOST === true ? [] : [{ id: "models_folder_name", label: "Models Folder", type: "display", readOnly: true }])
                ]
              }]
            }, sources: {}
          }
        });
        this.panelRenderer.render();
        this.renderTemplateMenu(null);
        if (context.scope === 'published-story-packs') this.renderPublishedStoryPackActions(catalogCard);
        else this.renderPackContentsInspector(catalogCard);
        this.UpdateViewer();

        try {
          if (this.gCinter && typeof this.gCinter.UpdateStatus === "function") this.gCinter.UpdateStatus(displayTitle + (payloadInstalled ? " is installed" : " is not installed"));
          console.log("[Collection.Packs] selected lightweight Pack with properties", { file: context.file, title: displayTitle, installed: payloadInstalled });
        } catch (_) { }
        if (typeof callback === "function") { try { callback(catalogCard, item); } catch (_) { } }
        return;
      }
    }

    this.loadCardFromURL(url, callback);
  },

  loadCardFromBrowserFile: function (folderName, fileName, uciString, parentName, callback) {
    this.loadCardFromBrowserEntry({ name: fileName }, folderName, fileName, uciString, parentName, callback);
  },

  onCardSelectedInBrowser: function (uciString, callback) {
    try {
      var uci = new UCI(uciString);
      this._selectedCardUciHint = String(uciString || "");
      this._selectedCardFileContext = { folder: "", file: "", uci: String(uciString || ""), parent: "" };
      this.loadCardFromURL(uci.getURL(this.viewerServiceBase), callback);
    } catch (e) {
      console.warn("[Collection] bad uci:", uciString, e);
    }
  },


  // Loads a saved card image and decodes its CinterForge payload.

  // The incoming URL points to the selected saved card, not a template.  Once
  // CinterCardIO decodes the image, selectCard(...) becomes the single path that
  // updates currentCard, ApplicationState, the property panel, and the viewer.

  loadCardFromURL: function (imageUrl, callback) {
    this._selectedCardUciHint = this.extractUciHintFromImageUrl(imageUrl) || this._selectedCardUciHint || "";
    var targetUrl = String(imageUrl || "");
    var requestId = ++this._collectionCardLoadRequestId;
    var expectedContext = this._selectedCardFileContext ? Object.assign({}, this._selectedCardFileContext) : null;

    try {
      if (this.gCinter && this.gCinter.gDownloadManager && targetUrl) { // FIX: Corrected typo from gDownladManager
        this.gCinter.gDownloadManager.removeFile(targetUrl);
      }
    } catch (_) { }

    this.gCinter.DownloadCard(targetUrl, null, (cb_data, dataURL, img, file) => {
      if (requestId !== this._collectionCardLoadRequestId) return;

      // Catalog-only/synthetic rows can have display artwork without an encoded
      // CinterCard payload.  Never send an absent image/blob into EXIF.getData;
      // that crashes inside exif.min.js.  Leave the current selection unchanged.
      if (!img || !file || !this.gCinter || typeof this.gCinter.LoadCinterCardFromMemory !== "function") {
        console.warn("[Collection] selected card has no decodable JPEG payload", { url: targetUrl, context: expectedContext });
        try { this.gCinter.UpdateStatusBar("This item is not installed or has no card payload."); } catch (_) { }
        if (typeof callback === "function") {
          try { callback(null); } catch (_) { }
        }
        return;
      }

      this.gCinter.LoadCinterCardFromMemory(img, file, (cardData) => {
        if (!cardData) {
          console.warn("[Collection] card payload decode returned no data", { url: targetUrl, context: expectedContext });
          return;
        }
        if (requestId !== this._collectionCardLoadRequestId) return;

        try { cardData.metadata = JSON.parse(cardData.json_string); }
        catch (_) { cardData.metadata = {}; }

        cardData.card_image_data_url = (typeof dataURL === "string" && dataURL.indexOf("data:") === 0) ? dataURL : "";
        cardData.card_image_url = targetUrl;
        cardData.img = img;
        cardData.file = file;
        cardData.__collectionFileContext = expectedContext;

        this.selectCard(cardData, { requestId: requestId });
        if (typeof callback === "function") {
          try { callback(cardData); } catch (callbackError) { console.warn("[Collection] loadCardFromURL callback failed", callbackError); }
        }
      });
    });
  },


  // Makes a decoded card the active Collection card.

  // This is the moment where the visible UI and ApplicationState are synchronized:
  // - currentCard is set to the decoded card object.
  // - the template identity is normalized from the loaded card/template bundle.
  // - the Collection selection is remembered for return-from-Forge behavior.
  // - gCinter.gCurrentControlCard is updated for legacy callers.
  // - PanelRenderer is pointed at card.metadata by reference.

  // Do not overwrite card metadata from the current Forge mode here.  The loaded
  // card is authoritative.

  selectCard: function (cardData, options) {
    options = options || {};
    if (options.requestId && options.requestId !== this._collectionCardLoadRequestId) return;

    if (this.currentCard && this.currentCard !== cardData) {
      this.releaseCardObjectUrls(this.currentCard);
    }

    this.currentCard = cardData || null;
    if (this.currentCard && this.currentCard.metadata) {
      var loadedTemplateBundle = this.GetLoadedCardTemplateBundle(this.currentCard);
      var loadedTemplateName = this.GetTemplateNameFromLoadedCard(this.currentCard, loadedTemplateBundle);
      if (loadedTemplateName) this.ApplyLoadedCardTemplateIdentity(this.currentCard, loadedTemplateName);
    }
    if (this.currentCard && this.currentCard.__collectionFileContext) {
      this.RememberSelectedCollectionCardIdentity(this.currentCard.__collectionFileContext, this.currentCard);
    }
    this.RememberSelectedCollectionCardForForge(this.currentCard);
    this.gCinter.gCurrentControlCard = this.currentCard;

    if (!this.currentCard || !this.currentCard.metadata) {
      this.renderEmptyPanel();
      return;
    }

    var authoritativeUCI = this.getAuthoritativeCardUCI(this.currentCard);
    if (authoritativeUCI) {
      this.applyIdentityFromUCI(this.currentCard.metadata, authoritativeUCI);
      try { this.gCinter.gCurrentControlCardUCI = new UCI(authoritativeUCI); } catch (_) { }
      this.RememberSelectedCollectionCardForForge(this.currentCard, null, authoritativeUCI);
    }
    if (this.gCinter && typeof this.gCinter.SyncBodyCardAttributes === "function") {
      this.gCinter.SyncBodyCardAttributes({ card: this.currentCard, uci: authoritativeUCI || "" });
    }
    if (authoritativeUCI && this.gCinter && typeof this.gCinter.RememberLastLoadedCard === "function") {
      this.gCinter.RememberLastLoadedCard(authoritativeUCI);
    }

    this.panelRenderer.setValues(this.currentCard.metadata);

    this.renderPanelForCard(this.currentCard)
      .catch((e) => {
        console.warn("[Collection] renderPanelForCard failed", e);
        this.renderEmptyPanel();
      });

    try {
      if (this.instacardViewer && this.instacardViewer.carousel && typeof this.instacardViewer.carousel.SelectCarouselCardByUCI === "function" && authoritativeUCI) {
        this.instacardViewer.carousel.SelectCarouselCardByUCI(authoritativeUCI, { silent: true, source: "select-card-sync", immediate: true });
      }
    } catch (_) { }

    this.UpdateViewer();
  },

  extractUciHintFromImageUrl: function (imageUrl) {
    try {
      var raw = String(imageUrl || "").trim();
      if (!raw) return "";
      var withoutQuery = raw.split("?")[0];
      var base = withoutQuery.split("/").pop() || "";
      return decodeURIComponent(base.replace(/\.(jpg|jpeg)$/i, ""));
    } catch (_) {
      return "";
    }
  },

  isLikelyControlCardUCI: function (value) {
    var text = String(value || "").trim();
    if (!text || text.indexOf("#") < 0) return false;
    var match = text.match(/#([0-9]+)([A-Za-z]{2})$/);
    return !!match;
  },

  getAuthoritativeCardUCI: function (card) {
    var metadata = (card && card.metadata) ? card.metadata : {};
    var candidates = [
      metadata.uci,
      this._selectedCardUciHint,
      (this.gCinter && this.gCinter.gCurrentControlCardUCI && this.gCinter.gCurrentControlCardUCI.getCardUCIString)
        ? this.gCinter.gCurrentControlCardUCI.getCardUCIString()
        : ""
    ];
    for (var i = 0; i < candidates.length; i++) {
      var candidate = String(candidates[i] || "").trim();
      if (this.isLikelyControlCardUCI(candidate)) return candidate;
    }
    return "";
  },

  applyIdentityFromUCI: function (metadata, uciString) {
    if (!metadata || !uciString || !this.isLikelyControlCardUCI(uciString)) return;
    try {
      var parsed = new UCI(uciString);
      metadata.uci = uciString;
      if (parsed && parsed.number != null) {
        metadata.number = String(parsed.number);
      }
      if (parsed && parsed.year && parsed.set_code && String(parsed.set_code).length >= 4) {
        metadata.date = String(parsed.year) + "-" + String(parsed.set_code).substring(0, 2) + "-" + String(parsed.set_code).substring(2, 4);
      }
    } catch (_) { }
  },

  // Normalizes card identities before comparing browser, carousel, and saved-card state.
  NormalizeCarouselKey: function (value) {
    return String(value || "").replace(/\.(jpg|jpeg|png|webp)$/i, "").replace(/_original$/i, "").trim().toLowerCase();
  },

  BuildCollectionGalleryKey: function (scope, parent, folder) {
    return [String(scope || ""), String(parent || ""), String(folder || "")].join("|").toLowerCase();
  },

  hookCardfileEventsOnce: function () {
    if (this._cardfileHooked) return;
    this._cardfileHooked = true;

    document.addEventListener("click", (event) => {
      try {
        var root = document.getElementById("collection-workspace");
        if (!root || !event || !event.target || !root.contains(event.target)) return;

        var card = event.target.closest
          ? event.target.closest("[data-cardfile-action='open'], [data-cardInfo-file], [name='cardfile-card']")
          : null;
        if (!card) return;
        if (event.target.closest && event.target.closest("[data-cardfile-deck-open]")) return;
        if (event.target.closest && event.target.closest("[data-cardfile-deck-import-clipboard]")) return;
        if (event.target.closest && event.target.closest("[data-cardfile-deck-export]")) return;
        if (event.target.closest && event.target.closest("[data-cardfile-deck-count-action]")) return;
        if (card.closest && card.closest("[data-cardfile-card-select-toggle], .promptcard-card__asset-picker, .promptcard-card__asset-panel")) return;

        var ds = card.dataset || {};
        var cardfileAction = String(ds.cardfileAction || card.getAttribute("data-cardfile-action") || "");
        if (cardfileAction === "virtual-deck" || cardfileAction === "virtual-deck-utility") return;
        var folder = String(ds.cardfileFolder || ds.cardInfoFolder || card.getAttribute("data-cardfile-folder") || card.getAttribute("data-cardInfo-folder") || "");
        var file = String(ds.cardfileFile || ds.cardInfoFile || card.getAttribute("data-cardfile-file") || card.getAttribute("data-cardInfo-file") || "");
        var parent = String(ds.cardfileParent || ds.cardInfoParent || card.getAttribute("data-cardfile-parent") || card.getAttribute("data-cardInfo-parent") || ((this.cardFileBrowser && this.cardFileBrowser.options) ? this.cardFileBrowser.options.parent : "") || "");
        var uci = String(ds.cardUci || ds.cardfileUci || ds.cardInfoBase || card.getAttribute("data-card-uci") || card.getAttribute("data-cardfile-uci") || card.getAttribute("data-cardInfo-base") || file || "");
        var explicitUrl = String(ds.cardfileUrl || card.getAttribute("data-cardfile-url") || "");
        var clickItem = Object.assign({}, card.__cardFileItem || {}, {
          name: file,
          folder: folder,
          parent: parent,
          card_url: explicitUrl,
          image_url: explicitUrl,
          kind: String(ds.cardfileKind || card.getAttribute("data-cardfile-kind") || ""),
          role: String(ds.cardfileRole || card.getAttribute("data-cardfile-role") || ""),
          scope: String(ds.cardfileScope || card.getAttribute("data-cardfile-scope") || ""),
          pack_title: String(ds.packTitle || card.getAttribute("data-pack-title") || ""),
          pack_section: String(ds.packSection || card.getAttribute("data-pack-section") || ""),
          assistant_title: String(ds.assistantTitle || card.getAttribute("data-assistant-title") || "")
        });
        if (!folder || !file) return;

        // Select mode must intercept at document capture before the normal card-open path.
        if (this.cardfileSelectMode) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.toggleCardfileSelectionForCard(card);
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        this.loadCardFromBrowserEntry(clickItem, folder, file, uci, parent);
      } catch (error) {
        console.warn("[Collection] grid click handler failed", error);
      }
    }, true);

    document.addEventListener("cardfile:select", (event) => {
      if (this.cardfileSelectMode) return;
      var detail = event && event.detail ? event.detail : {};
      var folder = String(detail.folder || "");
      var file = String(detail.file || "");
      var parent = String(detail.parent || "");
      var uci = String(detail.uci || "");
      var explicitUrl = String(detail.url || detail.image_url || "");
      var kind = String(detail.kind || (detail.item && detail.item.kind) || "");
      if (kind === "virtual-deck" || kind === "virtual-deck-utility") return;
      if (explicitUrl || (folder && file)) {
        var selectItem = detail.item || {};
        if (!selectItem.name) selectItem.name = file;
        if (!selectItem.folder) selectItem.folder = folder;
        if (!selectItem.parent) selectItem.parent = parent;
        if (explicitUrl && !selectItem.card_url) selectItem.card_url = explicitUrl;
        if (explicitUrl && !selectItem.image_url) selectItem.image_url = explicitUrl;
        if (detail.kind && !selectItem.kind) selectItem.kind = detail.kind;
        if (detail.role && !selectItem.role) selectItem.role = detail.role;
        if (detail.scope && !selectItem.scope) selectItem.scope = detail.scope;
        if (detail.pack) selectItem.pack = detail.pack;
        this.loadCardFromBrowserEntry(selectItem, folder, file, uci || file, parent);
      } else if (uci) this.onCardSelectedInBrowser(uci);
    });

    document.addEventListener("cardfile:open-virtual-deck", (event) => {
      if (this.cardfileSelectMode) return;
      var detail = event && event.detail ? event.detail : {};
      var manifestId = String(detail.manifestId || "").trim();
      var title = String(detail.title || (detail.item && detail.item.title) || "Deck").trim();
      if (!manifestId || !this.cardFileBrowser || !this._sidebarController || typeof this._sidebarController.renderVirtualFolderManifestGallery !== "function") return;
      var target = this._sidebarController.getCardGamesVirtualDeckTargetForId
        ? this._sidebarController.getCardGamesVirtualDeckTargetForId(manifestId)
        : null;
      this._sidebarController.renderVirtualFolderManifestGallery(this.cardFileBrowser, manifestId, title, {
        folder: title,
        parent: target ? ("Card Games/" + target.collection_title + "/Decks") : "Card Games/Decks",
        kind: "virtual-deck-card",
        dataKind: "card-game-virtual-deck"
      });
    });

    document.addEventListener("cardfile:import-deck-clipboard", (event) => {
      if (this.cardfileSelectMode) return;
      var detail = event && event.detail ? event.detail : {};
      var game = String(detail.game || "").trim();
      this.importDeckFromClipboard(game);
    });

    document.addEventListener("cardfile:send-deck-to-brewery", (event) => {
      if (this.cardfileSelectMode) return;
      var detail = event && event.detail ? event.detail : {};
      var manifestId = String(detail.manifestId || "").trim();
      var store = this._sidebarController && this._sidebarController.getVirtualFolderStore ? this._sidebarController.getVirtualFolderStore() : null;
      var manifest = store && typeof store.getManifest === "function" ? store.getManifest(manifestId) : null;
      if (!manifest || !this.gCinter || typeof this.gCinter.BeginBrewerySession !== "function") return;
      this.gCinter.BeginBrewerySession({
        source: "collection-deck",
        profile: String(detail.game || "magic").toLowerCase(),
        deck: {
          id: String(manifest.id || manifestId),
          uci: String(manifest.uci || ("deck:" + String(manifest.id || manifestId))).trim(),
          name: String(manifest.name || detail.title || "Deck"),
          kind: manifest.kind || "deck",
          game: String((manifest.metadata && manifest.metadata.game) || detail.game || "magic").toLowerCase(),
          manifest: manifest
        },
        selection: { cards: manifest.cards || [], ids: (manifest.cards || []).map(function (entry) { return entry.uci || entry.id || ""; }), deck: manifest }
      });
      if (typeof this.gCinter.WorkspaceButtonClicked === "function") this.gCinter.WorkspaceButtonClicked("Brewery");
    });

    document.addEventListener("cardfile:update-magic-card-metadata", (event) => {
      if (this.cardfileSelectMode) return;
      var detail = event && event.detail ? event.detail : {};
      this.updateMagicVirtualCardMetadata(detail.target || { id: "Card Games/Magic/collection", title: "Magic", game: "Magic" });
    });

    document.addEventListener("cardfile:export-virtual-deck", (event) => {
      if (this.cardfileSelectMode) return;
      var detail = event && event.detail ? event.detail : {};
      var manifestId = String(detail.manifestId || "").trim();
      var title = String(detail.title || (detail.item && detail.item.title) || "Deck").trim();
      if (!manifestId || !this._sidebarController || typeof this._sidebarController.exportVirtualDeck !== "function") return;
      this._sidebarController.exportVirtualDeck(manifestId, title);
    });

    document.addEventListener("cardfile:update-virtual-deck-card-count", (event) => {
      if (this.cardfileSelectMode) return;
      var detail = event && event.detail ? event.detail : {};
      this.updateVirtualDeckCardCount(detail);
    });
  },

  ResetCollectionSelectionForGalleryChange: function (galleryKey) {
    this._activeCollectionGalleryKey = galleryKey || "";
    this._pendingCardfileSelectionLoadKey = "";
    this._lastCardfileSelectionLoadKey = "";
    this._collectionCardLoadRequestId = (this._collectionCardLoadRequestId || 0) + 1;
    this._collectionViewerRenderRequestId = (this._collectionViewerRenderRequestId || 0) + 1;
    this._lastSelectedCarouselEntry = null;
    this._selectedCardFileContext = null;
    this._selectedCardUciHint = "";

    try {
      if (this.instacardViewer && typeof this.instacardViewer.CancelActiveLoad === "function") {
        this.instacardViewer.CancelActiveLoad("collection-gallery-change");
      }
    } catch (_) { }

    if (this.currentCard) {
      this.releaseCardObjectUrls(this.currentCard);
      this.currentCard = null;
    }
  },

  hookCarouselEventsOnce: function () {
    if (this._carouselHooked) return;
    this._carouselHooked = true;

    document.addEventListener("cardfile:items", (event) => {
      if (!this.instacardViewer) return;

      var detail = event && event.detail ? event.detail : {};
      var folder = String(detail.folder || "");
      var items = Array.isArray(detail.items) ? detail.items : null;
      if (!folder || !items) return;

      var browserOptions = this.cardFileBrowser && this.cardFileBrowser.options ? this.cardFileBrowser.options : {};
      var scope = String(browserOptions.scope || detail.scope || "");
      var parent = String(browserOptions.parent || detail.parent || "");
      var galleryKey = this.BuildCollectionGalleryKey(scope, parent, folder);
      if (this._activeCollectionGalleryKey !== galleryKey) {
        this.ResetCollectionSelectionForGalleryChange(galleryKey);
      }

      var cards = [];
      for (var i = 0; i < items.length; i++) {
        var item = items[i];
        if (!item || !item.name || !/\.(jpg|jpeg)$/i.test(String(item.name))) continue;
        var uci = String(item.name).replace(/\.(jpg|jpeg)$/i, "");
        if (/_original$/i.test(uci)) continue;
        var entryFolder = String(item.folder || folder);
        cards.push({
          uci: uci,
          folder: entryFolder,
          file: item.name,
          parent: parent,
          scope: scope,
          galleryKey: galleryKey,
          kind: item.kind || this.GetForgeTemplateKindForGalleryContext(entryFolder, item.name, parent, scope),
          role: item.role || "",
          card_url: item.card_url || item.url || "",
          image_url: item.image_url || item.card_url || item.url || "",
          pack: item.pack || null,
          item: item
        });
      }

      this._carouselCardEntries = cards.slice();
      this._carouselCardEntriesByUCI = Object.create(null);
      for (var index = 0; index < cards.length; index++) {
        var key = this.NormalizeCarouselKey(cards[index].uci);
        if (key) this._carouselCardEntriesByUCI[key] = cards[index];
      }
      if (!cards.length) return;

      var currentUci = this.getAuthoritativeCardUCI(this.currentCard);
      var selectedEntry = this.GetCarouselEntryByUCI(currentUci) || cards[0];
      this._lastSelectedCarouselEntry = selectedEntry;
      if (selectedEntry.kind && scope !== "published-story-packs") this.SetCurrentCollectionCardTypeForForge(selectedEntry.kind);

      var self = this;
      function onCarouselSelection(selection) {
        var selectedUci = typeof selection === "string"
          ? selection
          : (selection && (selection.uci || selection.card_uci || selection.id || selection.current_uci || selection.selected_uci)) || "";
        var entry = self.GetCarouselEntryByUCI(selectedUci);
        if (!entry || entry.galleryKey !== self._activeCollectionGalleryKey) return;
        self._lastSelectedCarouselEntry = entry;
        if (!self.CurrentCardMatchesCarouselEntry(entry)) {
          self.loadCardFromBrowserEntry(entry.item || entry, entry.folder, entry.file, entry.uci, entry.parent);
        }
      }

      this.carousel = this.instacardViewer.EnableCarouselMode({
        enabled: true,
        flipV: false,
        idleRotate: false,
        cards: cards,
        current_uci: selectedEntry.uci,
        bindCardfileSelect: false,
        onSelect: onCarouselSelection,
        onChange: onCarouselSelection,
        onSelectedCardChanged: onCarouselSelection
      });
    });
  },

  normalizeTemplateName: function (templateName) {
    var name = String(templateName || "").trim();
    if (name.indexOf("template-card://") === 0) name = name.substring("template-card://".length);
    if (name.indexOf("AICTRLCT") === 0) name = "AICTRL" + name.substring(8);
    return name;
  },

  getRegisteredTemplateBundle: function (templateNameOrSource) {
    var name = String(templateNameOrSource || "").trim();
    if (!name) return null;
    var bare = name.indexOf("template-card://") === 0 ? name.substring("template-card://".length) : name;
    var keys = [name, bare, "template-card://" + bare];
    for (var i = 0; i < keys.length; i++) {
      try {
        if (this.gCinter && typeof this.gCinter.GetRegisteredTemplateSourceBundle === "function") {
          var registered = this.gCinter.GetRegisteredTemplateSourceBundle(keys[i]);
          if (registered && registered.template) return registered;
        }
      } catch (_) { }
      var bundles = this.gCinter && this.gCinter.templateSourceBundles ? this.gCinter.templateSourceBundles : null;
      if (bundles && bundles[keys[i]] && bundles[keys[i]].template) return bundles[keys[i]];
    }
    return null;
  },

  renderPanelForCard: async function (card) {
    if (!card || !card.metadata) return;
    var requestId = ++this._panelRenderRequestId;
    var bundle = this.GetLoadedCardTemplateBundle(card);
    var templateId = this.GetTemplateNameFromLoadedCard(card, bundle);
    if (templateId) this.ApplyLoadedCardTemplateIdentity(card, templateId);
    this.renderTemplateMenu(templateId);

    var template = await this.fetchTemplateJson(templateId, card);
    if (requestId !== this._panelRenderRequestId || card !== this.currentCard) return;
    var sections = template && template.cinterui && template.cinterui.panel ? template.cinterui.panel.sections : null;
    if (!Array.isArray(sections) || !sections.length) {
      this.panelRenderer.setValues({});
      this.panelRenderer.setSchema({ cinterui: { panel: { sections: [] }, sources: {} } });
      this.panelRenderer.render();

      // Pack cards are allowed to have no ordinary template-defined property
      // sections.  Their Pack Contents inspector is still a required subsystem
      // because it carries the install/uninstall controls.  Do not return before
      // restoring it, and re-assert it after the renderer has finished replacing
      // the controls host.
      this.renderPackContentsInspector(card);
      var self = this;
      window.setTimeout(function () {
        if (requestId === self._panelRenderRequestId && card === self.currentCard) {
          self.renderPackContentsInspector(card);
        }
      }, 0);
      window.setTimeout(function () {
        if (requestId === self._panelRenderRequestId && card === self.currentCard) {
          self.renderPackContentsInspector(card);
        }
      }, 100);
      return;
    }

    var io = this.gCinter && this.gCinter.controlCardIO ? this.gCinter.controlCardIO : null;
    var resolvedValues = io && typeof io.BuildPanelValuesForTemplate === "function"
      ? io.BuildPanelValuesForTemplate(template, card.metadata, this.dataBinder)
      : {};
    Object.assign(card.metadata, resolvedValues || {});
    card.json_string = JSON.stringify(card.metadata);
    this.panelRenderer.setValues(card.metadata);
    this.panelRenderer.hydrateDefaults(template);
    this.panelRenderer.setSchema(template);
    this.panelRenderer.render();
    this.renderPackContentsInspector(card);

    // Some panel controls finish mounting on the next event-loop turn.  Keep
    // Pack Contents present without removing or bypassing any property-panel
    // behavior.
    var self = this;
    window.setTimeout(function () {
      if (requestId === self._panelRenderRequestId && card === self.currentCard) {
        self.renderPackContentsInspector(card);
      }
    }, 0);
    window.setTimeout(function () {
      if (requestId === self._panelRenderRequestId && card === self.currentCard) {
        self.renderPackContentsInspector(card);
      }
    }, 100);
    if (io && typeof io.HydrateRenderedControlsFromPayload === "function") {
      io.HydrateRenderedControlsFromPayload(this._controlsHost, card.metadata, this.panelRenderer, this.dataBinder);
    }
  },

  normalizeRuntimeTemplateRepoPath: function (path) {
    path = String(path || "").trim();
    // Runtime template cards are hydrated from installed Pack payloads directly
    // into Builds/PlugIns/Templates. Authoring manifests may point at either
    // Builds/Templates/<card> or Builds/Templates/Output/<card>; Output is a
    // build-only directory and must not survive in the installed runtime path.
    return path
      .replace(/^Builds\/Templates\/Output\//i, "Builds/PlugIns/Templates/")
      .replace(/^Builds\/Templates\//i, "Builds/PlugIns/Templates/");
  },

  isLocalFilesystemPath: function (path) {
    path = String(path || "").trim();
    // Absolute OS paths must always go back through the automation file server.
    // Returning them as browser URLs makes WebKit resolve them under
    // websites/dev, producing paths like
    // .../websites/dev/Users/.../steamapps/common/... and broken Release art.
    return /^(?:\/[A-Za-z0-9_. -]+\/|[A-Za-z]:[\\/])/.test(path) && !/^\/(?:automation|data|Code|CinterForge|DLC|Cards|Images|static)\//i.test(path);
  },

  browserURLForDeclaredAssetPath: function (path) {
    path = String(path || "").trim();
    if (!path) return "";
    if (/^https?:\/\//i.test(path) || /^data:/i.test(path) || (path.indexOf("/cinter/file") === 0 || path.indexOf("/automation/file") === 0)) return path;
    if (this.isLocalFilesystemPath(path)) {
      return "/cinter/file?path=" + encodeURIComponent(path);
    }
    return path;
  },

  automationFileURLForRepoPath: function (path) {
    path = this.normalizeRuntimeTemplateRepoPath(String(path || "").trim());
    if (!path) return "";
    if (/^https?:\/\//i.test(path) || /^data:/i.test(path) || (path.indexOf("/cinter/file") === 0 || path.indexOf("/automation/file") === 0)) return path;
    if (this.isLocalFilesystemPath(path)) {
      return "/cinter/file?path=" + encodeURIComponent(path);
    }
    if (path.indexOf("/") === 0) return path;
    return "/cinter/file?ref=" + encodeURIComponent("repo:" + path.replace(/^\/+/, ""));
  },

  getSelectedPackManifestEntry: function (card) {
    // Catalog-only cards keep their full manifest here because the DOM/grid
    // context may contain only filename/status fields.
    if (card && card.__packManifestEntry) return card.__packManifestEntry;
    var ctx = (card && card.__collectionFileContext) || this._selectedCardFileContext || null;
    if (ctx && ctx.pack) return ctx.pack;
    var meta = card && card.metadata ? card.metadata : {};
    var contents = meta && (meta.contents || meta.included_cards || meta.pack_contents);
    var boundDlcs = meta && (meta.bound_dlcs || meta.mod_contents || meta.model_contents || meta.install_contents);
    var installer = meta && meta.installer;
    var hasPackIdentity = !!(meta && (
      meta.content_id || meta.steam_app_id || meta.app_id || meta.appid || meta.pack_models_folder ||
      meta.models_folder_name || meta.models_folder || meta.pack_name ||
      String(meta.pack_section || meta.Type || meta.type || '').toLowerCase() === 'pack'
    ));
    if ((Array.isArray(contents) && contents.length) || (Array.isArray(boundDlcs) && boundDlcs.length) || hasPackIdentity) return {
      content_id: meta.content_id || "",
      payload_installed: meta.payload_installed === true,
      availability: meta.availability || "",
      pack_title: meta.pack_title || meta.Title || meta.title || "Pack",
      pack_name: meta.pack_name || meta.name || meta.pack_title || meta.Title || meta.title || "Pack",
      pack_section: meta.pack_section || meta.Type || "Pack",
      steam_app_id: meta.steam_app_id || meta.app_id || meta.appid || "",
      app_id: meta.app_id || meta.steam_app_id || meta.appid || "",
      appid: meta.appid || meta.app_id || meta.steam_app_id || "",
      steam_app_name: meta.steam_app_name || "",
      pack_models_folder: meta.pack_models_folder || meta.models_folder_name || meta.models_folder || meta.steam_app_name || "",
      models_folder_name: meta.models_folder_name || meta.pack_models_folder || meta.models_folder || meta.steam_app_name || "",
      payload_cards: Array.isArray(meta.payload_cards) ? meta.payload_cards : [],
      download_size: meta.download_size || meta["Download Size (text)"] || "",
      contents: Array.isArray(contents) ? contents : [],
      included_cards: Array.isArray(contents) ? contents : [],
      bound_dlcs: Array.isArray(boundDlcs) ? boundDlcs : [],
      installer: installer && typeof installer === "object" ? installer : {}
    };
    return null;
  },

  getRuntimePlatformProfile: function () {
    var cinter = this.gCinter || window.Cinter || {};
    var serverPlatform = String(
      cinter.platform ||
      cinter.gPlatform ||
      cinter.Platform ||
      cinter.serverPlatform ||
      (cinter.settings && (cinter.settings.platform || cinter.settings.Platform)) ||
      ""
    ).toLowerCase();
    var navPlatform = String((navigator && (navigator.platform || navigator.userAgent)) || "").toLowerCase();
    var text = (serverPlatform + " " + navPlatform).toLowerCase();
    var isMac = /mac|darwin/.test(text);
    var isWin = /win/.test(text);
    var isNvidia = /nvidia|cuda|rtx|gtx|geforce/.test(text);
    var isAmd = /amd|radeon|ryzen/.test(text);
    var isRyzen = /ryzen/.test(text);

    // Best-effort browser-side GPU detection.  This is used only to hide
    // obviously incompatible DLC rows in the Collection UI; native Steam/C++
    // remains the authority for install/status.
    try {
      var canvas = document.createElement("canvas");
      var gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
      if (gl) {
        var dbg = gl.getExtension("WEBGL_debug_renderer_info");
        var renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : String(gl.getParameter(gl.RENDERER) || "");
        var vendor = dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || "") : String(gl.getParameter(gl.VENDOR) || "");
        var gpuText = (renderer + " " + vendor).toLowerCase();
        if (/nvidia|cuda|rtx|gtx|geforce/.test(gpuText)) isNvidia = true;
        if (/amd|radeon|ryzen/.test(gpuText)) isAmd = true;
        if (/ryzen/.test(gpuText)) isRyzen = true;
      }
    } catch (_) { }

    return {
      text: text,
      isMac: isMac,
      isWin: isWin,
      isNvidia: isNvidia,
      isAmd: isAmd,
      isRyzen: isRyzen
    };
  },

  isPackContentSupportedOnCurrentPlatform: function (content) {
    content = content || {};
    var support = String(content.support || content.platform || content.Platform || content.compatibility || "ALL").trim();
    if (!support || /^all$/i.test(support) || /^any$/i.test(support)) return true;
    var normalized = support.toLowerCase();
    var profile = this.getRuntimePlatformProfile();

    // The DLC mapping sheet uses "Mac/NVidia" for Metal/MPS Mac models and
    // CUDA/NVIDIA Windows models.  AMD rows are ONNX-specific and should not be
    // shown on Mac or NVIDIA machines.
    if (normalized.indexOf("amd") >= 0) {
      if (profile.isMac || profile.isNvidia) return false;
      if (normalized.indexOf("non-ryzen") >= 0) return profile.isAmd && !profile.isRyzen;
      if (normalized.indexOf("ryzen") >= 0) return profile.isAmd && profile.isRyzen;
      return profile.isAmd;
    }
    if (normalized.indexOf("mac") >= 0 || normalized.indexOf("nvidia") >= 0 || normalized.indexOf("cuda") >= 0) {
      return profile.isMac || profile.isNvidia || (!profile.isAmd && profile.isWin);
    }
    return true;
  },

  loadGenerativeModelsManifest: function () {
    if (this._generativeModelsPromise) return this._generativeModelsPromise;
    var self = this;
    var candidates = [
      // generative_models.json is generated/staged by the build.  The served
      // /data URL is not guaranteed to exist in every Debug/Release web root,
      // so load the runtime/staged file first and only fall back to bundled
      // static copies when they are actually present.
      "/Code/Workspaces/Collection/generative_models.json"
    ];
    var tried = Object.create(null);
    function tryFetch(index) {
      if (index >= candidates.length) return Promise.resolve(null);
      var url = String(candidates[index] || "").trim();
      if (!url || tried[url]) return tryFetch(index + 1);
      tried[url] = true;
      return fetch(url, { cache: "no-store" }).then(function (response) {
        if (!response.ok) return tryFetch(index + 1);
        return response.json();
      }).catch(function () {
        return tryFetch(index + 1);
      });
    }
    this._generativeModelsPromise = tryFetch(0).then(function (manifest) {
      self._generativeModelsManifest = manifest || null;
      self._generativeModelsManifestLoaded = true;
      return self._generativeModelsManifest;
    }).catch(function (error) {
      try { console.warn("[Collection.Packs] generative model manifest unavailable", error); } catch (_) { }
      self._generativeModelsManifest = null;
      self._generativeModelsManifestLoaded = true;
      return null;
    });
    return this._generativeModelsPromise;
  },

  flattenGenerativeModelRows: function (manifest) {
    manifest = manifest || this._generativeModelsManifest || null;
    var out = [];
    function cloneWithBucket(model, bucket) {
      if (!model || typeof model !== "object") return null;
      if (!bucket || typeof bucket !== "object") return model;
      var clone = Object.assign({}, model);
      clone._bucket_name = bucket.name || bucket.title || bucket.key || "";
      clone._bucket_key = bucket.key || bucket.name || bucket.title || "";
      clone._bucket_kind = bucket.kind || "";
      return clone;
    }
    function addList(list, bucket) {
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        var row = cloneWithBucket(list[i], bucket);
        if (row) out.push(row);
      }
    }
    if (Array.isArray(manifest)) addList(manifest, null);
    else if (manifest && typeof manifest === "object") {
      addList(manifest.models, null);
      addList(manifest.items, null);
      var buckets = Array.isArray(manifest.buckets) ? manifest.buckets : [];
      for (var b = 0; b < buckets.length; b++) addList(buckets[b] && (buckets[b].models || buckets[b].items), buckets[b]);
    }
    return out;
  },

  normalizeDlcFolderKey: function (value) {
    value = String(value || "").trim();
    if (!value) return "";
    value = value.replace(/\\/g, "/");
    value = value.split("/")[0] || value;
    value = value.replace(/^Models\//i, "");
    value = value.replace(/^Builds\/Models\//i, "");
    value = value.replace(/^CinterForge\s*-\s*/i, "");
    value = value.replace(/\.(safetensors|ckpt|bin|onnx|json)$/i, "");
    return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  },

  isGenerativeModelLoraRow: function (model) {
    model = model || {};
    var text = [model.selection_kind, model.model_runtime, model.model_family, model.category, model.tags && model.tags.join ? model.tags.join(" ") : ""].join(" ").toLowerCase();
    return text.indexOf("lora") >= 0 && String(model.id || "") !== "none";
  },

  getGenerativeModelBaseIds: function (model) {
    model = model || {};
    return [
      model.id, model.value, model.model_id, model.model_base_model_id, model.base_model_id,
      model.baseModelId, model.modelBaseModelId
    ].map(function (value) { return String(value || "").trim().toLowerCase(); })
      .filter(function (value, index, arr) { return value && arr.indexOf(value) === index; });
  },

  getPackModelFamilyTokens: function (pack, baseDlc) {
    var textParts = [];
    function add(value) { if (value !== undefined && value !== null) textParts.push(String(value)); }
    [pack && pack.pack_name, pack && pack.pack_title, pack && pack.Title, pack && pack.steam_app_name].forEach(add);
    [baseDlc && baseDlc.models_folder_name, baseDlc && baseDlc.models_folder, baseDlc && baseDlc.expected_install_path, baseDlc && baseDlc.name, baseDlc && baseDlc.display_name, baseDlc && baseDlc.title].forEach(add);
    var text = textParts.join(" ").toLowerCase();
    var tokens = [];
    if (/sdxl|sd_xl|stable\s*diffusion\s*xl/.test(text)) tokens.push("sdxl");
    if (/sd\s*1\.5|sd15|stable[-\s]*diffusion[-\s]*1[-\s]*5|stable\s*diffusion\s*1\.5/.test(text)) tokens.push("sd15");
    return tokens;
  },

  loraMatchesPackBase: function (lora, baseDlc, baseModels, pack) {
    lora = lora || {};
    baseModels = Array.isArray(baseModels) ? baseModels : [];
    var baseIds = [];
    for (var i = 0; i < baseModels.length; i++) {
      baseIds = baseIds.concat(this.getGenerativeModelBaseIds(baseModels[i]));
    }
    baseIds = baseIds.filter(function (value, index, arr) { return value && arr.indexOf(value) === index; });
    var loraBaseIds = [lora.model_base_model_id, lora.base_model_id, lora.baseModelId, lora.modelBaseModelId]
      .map(function (value) { return String(value || "").trim().toLowerCase(); })
      .filter(Boolean);
    for (var b = 0; b < loraBaseIds.length; b++) {
      if (baseIds.indexOf(loraBaseIds[b]) >= 0) return true;
    }

    var tokens = this.getPackModelFamilyTokens(pack, baseDlc);
    if (!tokens.length) return false;
    var text = [lora.id, lora.name, lora.model_path, lora.model_file_path, lora.lora_path, lora._bucket_name, lora._bucket_key].join(" ").toLowerCase();
    if (tokens.indexOf("sd15") >= 0) {
      if (loraBaseIds.indexOf("stable-diffusion-1-5") >= 0 || /sd\s*1\.5|sd15|stable[-\s]*diffusion[-\s]*1[-\s]*5/.test(text)) return true;
    }
    if (tokens.indexOf("sdxl") >= 0) {
      if (loraBaseIds.indexOf("sdxl-1-0-base") >= 0 || /sdxl|sd_xl|stable\s*diffusion\s*xl/.test(text)) return true;
    }
    return false;
  },

  findGenerativeBaseRowsForDlc: function (baseDlc) {
    baseDlc = baseDlc || {};
    var baseKeys = [
      baseDlc.models_folder_name,
      baseDlc.models_folder,
      baseDlc.expected_install_path,
      baseDlc.name,
      baseDlc.display_name,
      baseDlc.title
    ].map((value) => this.normalizeDlcFolderKey(value)).filter(Boolean);
    if (!baseKeys.length) return [];
    var models = this.flattenGenerativeModelRows(this._generativeModelsManifest);
    var out = [];
    var seen = Object.create(null);
    for (var i = 0; i < models.length; i++) {
      var model = models[i] || {};
      if (this.isGenerativeModelLoraRow(model)) continue;
      var modelKeys = [
        model.dlc_name,
        model.dlc_path,
        model.model_path,
        model.model_output_path,
        model.model_file_path
      ].map((value) => this.normalizeDlcFolderKey(value)).filter(Boolean);
      var matches = false;
      for (var b = 0; b < baseKeys.length && !matches; b++) {
        for (var k = 0; k < modelKeys.length; k++) {
          if (modelKeys[k] === baseKeys[b] || modelKeys[k].indexOf(baseKeys[b] + " ") === 0) { matches = true; break; }
        }
      }
      if (!matches) continue;
      var key = String(model.id || model.model_file_path || model.model_path || model.name || "").toLowerCase();
      if (!key || seen[key]) continue;
      seen[key] = true;
      out.push(model);
    }
    return out;
  },

  makeLoraPackContentRow: function (model, baseDlc) {
    model = model || {};
    baseDlc = baseDlc || {};
    var baseName = baseDlc.models_folder_name || baseDlc.models_folder || baseDlc.name || baseDlc.title || "";
    var title = model.display_name || model.name || model.label || model.id || "LoRA";
    return {
      title: title,
      name: title,
      display_name: title,
      kind: "style_lora",
      role: "installed_with_base_model",
      support: baseDlc.support || baseDlc.platform || "ALL",
      platform: baseDlc.platform || baseDlc.support || "ALL",
      parent_base_title: baseDlc.display_name || baseDlc.name || baseDlc.title || baseName,
      parent_base_app_id: baseDlc.steam_app_id || baseDlc.app_id || baseDlc.appid || "",
      parent_base_folder: baseDlc.models_folder_name || baseName,
      models_folder_name: baseDlc.models_folder_name || baseName,
      mod_name: title,
      model_id: model.id || "",
      lora_model_id: model.lora_model_id || model.id || "",
      lora_path: model.lora_path || model.model_file_path || "",
      model_file_path: model.model_file_path || model.lora_path || "",
      // LoRA rows should display the authored CinterForge MOD card face in the
      // Collection inspector.  Keep showcase fields for size/model metadata and
      // as a final fallback, but do not make them the primary thumbnail.
      showcase_image: model.showcase_image || "",
      showcase_image_uri: model.showcase_image_uri || "",
      image_url: "",
      card_uri: model.card_uri || "",
      card_path: "Builds/DLC/Packs/MODS/" + title + ".jpg",
      size: model.size || "",
      status_follows_base: true
    };
  },

  findPackLoraRowsForBaseDlc: function (baseDlc, baseModels, pack) {
    baseDlc = baseDlc || {};
    baseModels = Array.isArray(baseModels) ? baseModels : [];

    var models = this.flattenGenerativeModelRows(this._generativeModelsManifest);
    var out = [];
    var seen = Object.create(null);
    for (var i = 0; i < models.length; i++) {
      var model = models[i] || {};
      if (!this.isGenerativeModelLoraRow(model)) continue;
      if (!this.loraMatchesPackBase(model, baseDlc, baseModels, pack)) continue;
      var key = String(model.id || model.lora_model_id || model.model_file_path || model.lora_path || model.name || "").toLowerCase();
      if (!key || seen[key]) continue;
      seen[key] = true;
      out.push(this.makeLoraPackContentRow(model, baseDlc));
    }
    return out;
  },

  getPackContentInstallAppId: function (content) {
    content = content || {};
    return String(content.steam_app_id || content.app_id || content.appid || content.parent_base_app_id || "").trim();
  },

  getPackContentStatusCacheKey: function (content) {
    content = content || {};
    var appId = this.getPackContentInstallAppId(content);
    var details = this.getPackContentDlcBridgeDetails(content);
    return [appId || "", details.modelsFolderName || details.models_folder_name || ""].join("|");
  },

  normalizePackDlcBridgeStatus: function (resp) {
    var source = resp || {};
    if (source.result && typeof source.result === "object") source = source.result;
    if (source.result && typeof source.result === "object") source = source.result;
    if (source.ok === false) {
      return { state: "error", label: source.error || "DLC unavailable", action: "error", button: "Unavailable", error: source.error || "DLC unavailable" };
    }
    var installed = !!(source.installed || source.isInstalled || source.is_installed || source.result === true);
    var owned = !!(source.owned || source.isOwned || source.is_owned);
    var forSale = !!(source.for_sale || source.forSale || source.store);
    var progress = Number(source.download_progress || source.downloadProgress || 0);
    var hasProgress = !!(source.download_progress_available || source.downloadProgressAvailable);
    if (installed) return { state: "installed", label: "Installed", action: "uninstall", button: "Uninstall", progress: 1 };
    if (forSale && !owned) return { state: "for_sale", label: "For Sale", action: "buy", button: "Buy", progress: 0 };
    if (hasProgress && progress > 0 && progress < 1) {
      var pct = Math.max(1, Math.min(99, Math.round(progress * 100)));
      return { state: "installing", label: "Installing " + pct + "%", action: "install", button: "Installing…", progress: progress };
    }
    return { state: "available", label: "Available For Install", action: "install", button: "Install", progress: 0 };
  },

  parsePackContentSizeBytes: function (value) {
    if (value === null || value === undefined) return 0;
    if (typeof value === "number" && isFinite(value)) return Math.max(0, value);
    var text = String(value || "").trim();
    if (!text) return 0;
    var match = text.replace(/,/g, "").match(/([0-9]+(?:\.[0-9]+)?)\s*(b|bytes?|kb|kib|mb|mib|gb|gib|tb|tib)?/i);
    if (!match) return 0;
    var amount = parseFloat(match[1]);
    if (!isFinite(amount)) return 0;
    var unit = String(match[2] || "b").toLowerCase();
    var scale = 1;
    if (unit === "kb" || unit === "kib") scale = 1024;
    else if (unit === "mb" || unit === "mib") scale = 1024 * 1024;
    else if (unit === "gb" || unit === "gib") scale = 1024 * 1024 * 1024;
    else if (unit === "tb" || unit === "tib") scale = 1024 * 1024 * 1024 * 1024;
    return Math.max(0, amount * scale);
  },

  formatPackContentSize: function (bytes) {
    bytes = Number(bytes || 0);
    if (!isFinite(bytes) || bytes <= 0) return "";
    var units = ["B", "KB", "MB", "GB", "TB"];
    var value = bytes;
    var unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value = value / 1024;
      unit += 1;
    }
    var digits = unit >= 3 ? 1 : (value >= 100 || unit === 0 ? 0 : 1);
    return value.toFixed(digits).replace(/\.0$/, "") + " " + units[unit];
  },

  getPackContentSizeBytes: function (content) {
    content = content || {};
    var direct = content.size_bytes || content.bytes || content.download_size_bytes || content.install_size_bytes || content.disk_size_bytes;
    var bytes = this.parsePackContentSizeBytes(direct);
    if (bytes > 0) return bytes;
    return this.parsePackContentSizeBytes(content.download_size || content.downloadSize || content.size || content["Download Size"] || content["Download Size (text)"] || "");
  },

  isPackContentInstallableRow: function (content) {
    content = content || {};
    var kind = String(content.kind || "").toLowerCase();
    if (kind === "style_lora") return false;
    return !!this.getPackContentInstallAppId(content);
  },

  isPackContentIncludedRow: function (content) {
    content = content || {};
    if (this.isPackContentInstallableRow(content)) return false;
    var kind = String(content.kind || "").toLowerCase();
    // Card/template rows are delivered by the installed Pack card itself.  They
    // are Pack contents, not separate DLC products, so they must never become
    // Missing-AppID/Unavailable rows.
    return !kind || kind === "card" || kind === "template" || kind === "template-card" || kind.indexOf("conversation") >= 0 || kind.indexOf("craftmaster") >= 0;
  },

  getPackInstallRows: function (contents) {
    contents = Array.isArray(contents) ? contents : [];
    var rows = [];
    var seen = Object.create(null);
    for (var i = 0; i < contents.length; i++) {
      var row = contents[i] || {};
      if (!this.isPackContentInstallableRow(row)) continue;
      var appId = this.getPackContentInstallAppId(row);
      if (seen[appId]) continue;
      seen[appId] = true;
      rows.push(row);
    }
    return rows;
  },

  getPackEffectiveDownloadBytes: function (contents) {
    contents = Array.isArray(contents) ? contents : [];
    var total = 0;
    var seen = Object.create(null);
    for (var i = 0; i < contents.length; i++) {
      var row = contents[i] || {};
      var key = [
        row.kind || "",
        this.getPackContentInstallAppId(row),
        row.model_file_path || row.lora_path || row.models_folder_name || row.expected_install_path || "",
        row.name || row.title || row.display_name || ""
      ].join("|").toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      total += this.getPackContentSizeBytes(row);
    }
    return total;
  },

  getPackEffectiveDownloadSizeText: function (contents) {
    return this.formatPackContentSize(this.getPackEffectiveDownloadBytes(contents));
  },

  getPackContentDlcBridgeDetails: function (content) {
    content = content || {};
    var folder = content.models_folder_name || content.modelsFolderName || content.models_folder || content.modelsFolder || content.expected_install_path || content.expectedInstallPath || "";
    return {
      modelsFolderName: folder,
      models_folder_name: folder,
      modelsFolder: folder,
      models_folder: folder,
      expectedInstallPath: content.expectedInstallPath || content.expected_install_path || folder,
      expected_install_path: content.expected_install_path || content.expectedInstallPath || folder
    };
  },

  getCachedPackContentStatus: function (content) {
    content = content || {};
    if (window.CINTERFORGE_DESKTOP_HOST === true) {
      const installed = content.installed === true || content.is_installed === true;
      return {state: installed ? "installed" : "included", label: installed ? "Installed" : "Included in Pack", action: "none"};
    }
    if (content.status_follows_base && content.parent_base_app_id) {
      var parentKey = String(content.parent_base_app_id) + "|";
      if (this._packDlcStatusCache && this._packDlcStatusCache[parentKey]) return this._packDlcStatusCache[parentKey];
      if (this._packDlcStatusCache && this._packDlcStatusCache[String(content.parent_base_app_id)]) return this._packDlcStatusCache[String(content.parent_base_app_id)];
      return { state: "pending", label: "Checking DLC…", action: "pending", button: "Checking…" };
    }
    var appId = this.getPackContentInstallAppId(content);
    var key = this.getPackContentStatusCacheKey(content);
    if (key && this._packDlcStatusCache && this._packDlcStatusCache[key]) return this._packDlcStatusCache[key];
    if (appId && this._packDlcStatusCache && this._packDlcStatusCache[appId]) return this._packDlcStatusCache[appId];
    if (content.installed === true || content.is_installed === true) return { state: "installed", label: "Installed", action: "uninstall", button: "Uninstall" };
    if (content.for_sale === true || content.forSale === true) return { state: "for_sale", label: "For Sale", action: "buy", button: "Buy" };
    if (appId) return { state: "pending", label: "Checking DLC…", action: "pending", button: "Checking…" };
    if (this.isPackContentIncludedRow(content)) return { state: "available", label: "Install", action: "install", button: "Install", missingDlcIdentity: true };
    return { state: "available", label: "Install", action: "install", button: "Install", missingDlcIdentity: true };
  },

  getPackDlcBridge: function () {
    // Collection talks only to CinterSteam. CinterSteam talks to the neutral
    // cinterforge.dlc/content commands, and C++ alone selects Debug disk state
    // versus Release/Production Steam state. Keeping this boundary intact also
    // guarantees that install/uninstall invalidates CinterSteam's cached native
    // feature inventory before Forge asks for a new menu projection.
    var service = window.CinterForgeSteam || null;
    var dlc = service && service.dlc ? service.dlc : null;
    var content = service && service.content ? service.content : null;
    var available = !!(
      dlc &&
      typeof dlc.isInstalled === "function" &&
      typeof dlc.install === "function" &&
      typeof dlc.uninstall === "function" &&
      content &&
      typeof content.rescan === "function"
    );
    return {
      steam: null,
      dlc: dlc,
      content: content,
      bridgeAvailable: available
    };
  },

  getPackDlcActionTargets: function (contents) {
    contents = Array.isArray(contents) ? contents : [];
    var targets = [];
    var seen = Object.create(null);
    var installRows = this.getPackInstallRows(contents);
    for (var i = 0; i < installRows.length; i++) {
      var row = installRows[i] || {};
      var appId = this.getPackContentInstallAppId(row);
      var details = this.getPackContentDlcBridgeDetails(row);
      var key = [appId || "", details.modelsFolderName || ""].join("|");
      if (!appId || seen[key]) continue;
      seen[key] = true;
      targets.push({ appId: appId, details: details, key: key });
    }
    return targets;
  },

  writePackDlcStatusCache: function (target, status) {
    if (!target || !status) return;
    this._packDlcStatusCache = this._packDlcStatusCache || Object.create(null);
    this._packDlcStatusCache[target.key || target.appId] = status;
    this._packDlcStatusCache[target.appId] = status;
  },

  queryPackDlcStatuses: function (contents) {
    var bridge = this.getPackDlcBridge();
    var dlc = bridge.dlc;
    var targets = this.getPackDlcActionTargets(contents);
    var self = this;
    if (!targets.length) return Promise.resolve({ ok: false, targets: [], statuses: [] });
    if (!dlc || typeof dlc.isInstalled !== "function") {
      return Promise.resolve({
        ok: false,
        targets: targets,
        statuses: targets.map(function () {
          return { state: "error", label: "DLC unavailable", action: "error", button: "Unavailable", error: "Native DLC API is unavailable" };
        })
      });
    }
    return Promise.all(targets.map(function (target) {
      return dlc.isInstalled(target.appId, target.details, { timeoutMs: 5000 }).then(function (resp) {
        return { target: target, status: self.normalizePackDlcBridgeStatus(resp) };
      }).catch(function (error) {
        return {
          target: target,
          status: { state: "error", label: "DLC status failed", action: "error", button: "Unavailable", error: error && error.message ? error.message : String(error || "DLC status failed") }
        };
      });
    })).then(function (results) {
      return {
        ok: true,
        targets: targets,
        statuses: results.map(function (item) { return item.status; }),
        results: results
      };
    });
  },

  commitPackDlcStatusQuery: function (query) {
    var results = query && Array.isArray(query.results) ? query.results : [];
    for (var i = 0; i < results.length; i++) {
      this.writePackDlcStatusCache(results[i].target, results[i].status);
    }
  },

  getAggregateStateFromPackStatusQuery: function (query) {
    var statuses = query && Array.isArray(query.statuses) ? query.statuses : [];
    if (!statuses.length) return "";
    var installed = 0, available = 0, forSale = 0, errors = 0, installing = 0, uninstalling = 0, pending = 0;
    for (var i = 0; i < statuses.length; i++) {
      var state = String(statuses[i] && statuses[i].state || "");
      if (state === "installed") installed += 1;
      else if (state === "available") available += 1;
      else if (state === "for_sale") forSale += 1;
      else if (state === "installing" || state === "opening_store") installing += 1;
      else if (state === "uninstalling") uninstalling += 1;
      else if (state === "pending" || state === "checking") pending += 1;
      else if (state === "error") errors += 1;
    }
    if (errors > 0) return "error";
    if (pending > 0) return "pending";
    if (uninstalling > 0) return "uninstalling";
    if (installing > 0) return "installing";
    if (forSale > 0) return "for_sale";
    if (installed === statuses.length) return "installed";
    if (available > 0) return "available";
    return "";
  },

  refreshPackDlcStatuses: function (contents, callback, options) {
    contents = Array.isArray(contents) ? contents : [];
    options = options || {};
    var silent = !!options.silent;
    var bridge = this.getPackDlcBridge();
    var targets = this.getPackDlcActionTargets(contents);
    var self = this;
    if (!targets.length) {
      if (!silent && typeof callback === "function") callback();
      return Promise.resolve(false);
    }

    if (!silent) {
      targets.forEach(function (target) {
        var pending = { state: "pending", label: "Checking DLC…", action: "pending", button: "Checking…" };
        self.writePackDlcStatusCache(target, pending);
      });
      if (typeof callback === "function") callback();
    }

    return this.queryPackDlcStatuses(contents).then(function (query) {
      self.commitPackDlcStatusQuery(query);
      if (!silent && typeof callback === "function") callback();
      return !!(bridge && bridge.dlc);
    });
  },

  getPackAggregateStatus: function (contents, pack) {
    if (window.CINTERFORGE_DESKTOP_HOST === true) {
      const installed = pack && pack.payload_installed === true;
      const label = installed ? "Installed" : (pack && /coming.?soon/i.test(String(pack.availability || "")) ? "Coming Soon" : "Installer unavailable");
      return {state: installed ? "installed" : "unavailable", label, action: "none", button: label};
    }
    contents = Array.isArray(contents) ? contents : [];
    var installRows = this.getPackInstallRows(contents);
    if (!installRows.length) {
      if (contents.length) {
        try { console.warn("[Collection.Packs] Pack contents have no DLC AppID after manifest normalization", contents); } catch (_) { }
        return { state: "available", label: "Install", action: "install", button: "Install", missingDlcIdentity: true };
      }
      return { state: "available", label: "Install", action: "install", button: "Install", missingDlcIdentity: true };
    }
    var installed = 0, forSale = 0, pending = 0, errors = 0, installing = 0, uninstalling = 0;
    var firstError = "";
    for (var r = 0; r < installRows.length; r++) {
      var st = this.getCachedPackContentStatus(installRows[r]);
      if (st.state === "installed") installed += 1;
      else if (st.state === "for_sale") forSale += 1;
      else if (st.state === "pending" || st.state === "checking") pending += 1;
      else if (st.state === "installing" || st.state === "opening_store") installing += 1;
      else if (st.state === "uninstalling") uninstalling += 1;
      else if (st.state === "error") { errors += 1; if (!firstError) firstError = st.label || st.error || "DLC unavailable"; }
    }
    var sizeText = this.getPackEffectiveDownloadSizeText(contents);
    if (errors > 0) return { state: "error", label: firstError, action: "error", button: "Unavailable" };
    if (pending > 0) return { state: "pending", label: "Checking DLC…" + (sizeText ? " • " + sizeText : ""), action: "pending", button: "Checking…" };
    if (uninstalling > 0) return { state: "uninstalling", label: "Uninstalling" + (sizeText ? " • " + sizeText : ""), action: "pending", button: "Uninstalling…" };
    if (installing > 0) return { state: "installing", label: "Installing" + (sizeText ? " • " + sizeText : ""), action: "pending", button: "Installing…" };
    if (forSale > 0) return { state: "for_sale", label: "For Sale" + (sizeText ? " • " + sizeText : ""), action: "buy", button: "Buy" };
    if (installed === installRows.length) return { state: "installed", label: "Installed" + (sizeText ? " • " + sizeText : ""), action: "uninstall", button: "Uninstall" };
    return { state: "available", label: "Available For Install" + (sizeText ? " • " + sizeText : ""), action: "install", button: "Install" };
  },

  setPackDlcOperationStatus: function (action, contents) {
    contents = Array.isArray(contents) ? contents : [];
    action = String(action || "").toLowerCase();
    var installRows = this.getPackInstallRows(contents);
    var busyState = action === "uninstall" ? "uninstalling" : (action === "buy" ? "opening_store" : "installing");
    var busyLabel = action === "uninstall" ? "Uninstalling…" : (action === "buy" ? "Opening Store…" : "Installing…");
    var busyButton = busyLabel;
    this._packDlcStatusCache = this._packDlcStatusCache || Object.create(null);
    for (var i = 0; i < installRows.length; i++) {
      var row = installRows[i] || {};
      var appId = this.getPackContentInstallAppId(row);
      if (!appId) continue;
      var key = this.getPackContentStatusCacheKey(row);
      var status = { state: busyState, label: busyLabel, action: "pending", button: busyButton, progress: action === "install" ? 0 : 1 };
      this._packDlcStatusCache[key] = status;
      this._packDlcStatusCache[appId] = status;
    }
    this.updatePackDlcStatusBar(action, busyLabel, "loading");
  },

  updatePackDlcStatusBar: function (action, message, state) {
    var cinter = this.gCinter || window.Cinter || null;
    if (!cinter || typeof cinter.UpdateStatusBar !== "function") return;
    try {
      cinter.UpdateStatusBar(message || "Updating DLC…", {
        origin: "Collection.Packs.DLC",
        state: state || "info",
        action: action || ""
      });
    } catch (_) { }
  },

  refreshCollectionAfterPackDlcAction: function (action) {
    var self = this;

    // CinterSteam.content.rescan is the single post-install/uninstall mutation
    // boundary. C++ rebuilds the runtime PlugIns tree, refreshes the installed
    // manifest, reloads the native feature inventory, and only then publishes
    // cinter:installed-plugins-changed. Collection must not independently rebuild
    // sidebars, reload manifests, or repaint workspaces here; doing so races the
    // authoritative rescan and destroys the live Forge canvas on uninstall.
    var bridge = this.getPackDlcBridge();
    if (!bridge || !bridge.content || typeof bridge.content.rescan !== "function") {
      return Promise.reject(new Error("CinterSteam content.rescan is unavailable after DLC mutation."));
    }

    return Promise.resolve(bridge.content.rescan({ timeoutMs: 90000 })).then(function (result) {
      // The native rescan is the activation boundary. A failed rescan means
      // the new PlugIns inventory was not published, even if Steam finished.
      if (result === false || (result && typeof result === "object" &&
        (result.ok === false || result.success === false || result.error))) {
        var detail = result && (result.error || result.message);
        throw new Error("Installed plugin inventory rescan failed" + (detail ? ": " + detail : "."));
      }
      // The Collection sidebar will consume the same authoritative inventory
      // event through its normal listener. Only repaint the selected Pack's
      // install control when Collection is currently visible; never rebuild the
      // browser or viewer from this completion path.
      if (typeof self.updateCurrentPackInstallControl === "function") {
        try { self.updateCurrentPackInstallControl(); } catch (_) { }
      }
      return result;
    });
  },

  waitForPackDlcPostActionState: function (action, contents, updateView) {
    contents = Array.isArray(contents) ? contents : [];
    action = String(action || "").toLowerCase();
    var self = this;
    var desired = action === "uninstall" ? "available" : (action === "buy" ? "for_sale" : "installed");
    var deadline = Date.now() + (action === "buy" ? 3000 : 90000);

    function updateNow(finalPaint) {
      if (typeof updateView === "function") {
        try { updateView(!!finalPaint); } catch (_) { }
      }
    }

    function completeWithQuery(query, ok) {
      self.commitPackDlcStatusQuery(query);
      return self.refreshCollectionAfterPackDlcAction(action).then(function () {
        updateNow(true);
        return ok;
      });
    }

    function poll() {
      // During install/uninstall, never repaint the selected Pack panel from the
      // polling result.  Steam and the Debug disk simulator can return several
      // stale states before the filesystem settles; painting each one causes the
      // button and content preview to flicker.  Keep the visible control in its
      // single busy state, ping the status bar, and commit/repaint exactly once
      // when the final state is observed or the wait times out.
      return self.queryPackDlcStatuses(contents).then(function (query) {
        var aggregateState = self.getAggregateStateFromPackStatusQuery(query);
        if (aggregateState === desired) {
          var done = action === "uninstall" ? "DLC uninstalled." : (action === "install" ? "DLC installed." : "Store page opened.");
          self.updatePackDlcStatusBar(action, done, "info");
          return completeWithQuery(query, true);
        }
        if (aggregateState === "error") {
          self.commitPackDlcStatusQuery(query);
          self.updatePackDlcStatusBar(action, "DLC action failed.", "error");
          updateNow(true);
          throw new Error("DLC " + action + " failed: native Pack status reported an error");
        }
        if (Date.now() >= deadline) {
          self.commitPackDlcStatusQuery(query);
          updateNow(true);
          var message = "DLC " + action + " did not reach the expected " + desired + " state before timeout (last state: " + (aggregateState || "unknown") + ").";
          self.updatePackDlcStatusBar(action, message, "error");
          throw new Error(message);
        }
        var label = action === "uninstall" ? "Uninstalling…" : (action === "install" ? "Installing…" : "Updating DLC…");
        self.updatePackDlcStatusBar(action, label, "loading");
        return new Promise(function (resolve) { window.setTimeout(resolve, 1000); }).then(poll);
      });
    }
    return poll();
  },

  runPackInstallAction: function (action, contents) {
    contents = Array.isArray(contents) ? contents : [];
    action = String(action || "").toLowerCase();
    var bridge = this.getPackDlcBridge();
    var dlc = bridge.dlc;
    var targets = this.getPackDlcActionTargets(contents);
    if (action === "none" || action === "error") {
      return Promise.reject(new Error("No DLC action is available for the current Pack state."));
    }
    if (!bridge.bridgeAvailable || !dlc || !targets.length) {
      var msg = !targets.length ? "No DLC app IDs available for Pack action." : "Native DLC API is unavailable for DLC action.";
      try { console.warn("[Collection.Packs]", msg, action); } catch (_) { }
      return Promise.reject(new Error(msg));
    }
    var method = action === "uninstall" ? "uninstall" : (action === "buy" ? "openStorePage" : "install");
    var self = this;
    function runTarget(target) {
      var appId = target.appId;
      if (typeof dlc[method] !== "function") return Promise.reject(new Error("DLC bridge method missing: " + method));
      var actionPromise;
      try {
        actionPromise = action === "buy"
          ? Promise.resolve(dlc[method](appId, { timeoutMs: 10000 }))
          : Promise.resolve(dlc[method](appId, target.details, { timeoutMs: 10000 }));
      } catch (error) {
        try { console.warn("[Collection.Packs] DLC action threw", method, appId, error); } catch (_) { }
        return Promise.reject(error);
      }
      var timeout = new Promise(function (resolve, reject) {
        window.setTimeout(function () {
          try { console.warn("[Collection.Packs] DLC action timed out", method, appId); } catch (_) { }
          // Install/uninstall completion is ultimately determined by the
          // authoritative post-action status poll.  The native bridge may keep
          // its promise pending while Steam or the Debug disk mover finishes.
          // Rejecting here aborts that poll and leaves every live workspace with
          // the old installed-state manifest even though the filesystem changes
          // moments later.  Store-page actions have no later state poll, so keep
          // their timeout as an actual failure.
          if (action === "buy") {
            reject(new Error("DLC action timed out: " + method + " " + appId));
            return;
          }
          resolve({
            ok: true,
            pending: true,
            state: "pending",
            app_id: appId,
            method: method
          });
        }, 12000);
      });
      return Promise.race([actionPromise, timeout]).then(function (resp) {
        var st = self.normalizePackDlcBridgeStatus(resp);
        self._packDlcStatusCache = self._packDlcStatusCache || Object.create(null);
        // Steam InstallDLC/UninstallDLC often returns before the local content
        // state has flipped.  Do not overwrite the user's visible busy state
        // with the stale immediate status response; the post-action poll is the
        // authority for the final Install/Uninstall button state.
        if (st.state === "error") {
          self._packDlcStatusCache[target.key || appId] = st;
          self._packDlcStatusCache[appId] = st;
          throw new Error(st.error || st.label || "DLC action failed");
        }
        if (action === "buy") {
          self._packDlcStatusCache[target.key || appId] = st;
          self._packDlcStatusCache[appId] = st;
        }
        return resp;
      }).catch(function (error) {
        try { console.warn("[Collection.Packs] DLC action failed", method, appId, error); } catch (_) { }
        throw error;
      });
    }

    // A Pack can own both a small Pack payload AppID and one or more model
    // AppIDs. The native HTML bridge is a single request channel; firing those
    // actions concurrently races its pending request state and can strand both
    // promises (or terminate the host) while only the first folder is moved.
    // Run the Pack payload and its bound model DLCs in order so every native
    // request receives its own completion before the next one starts.
    var results = [];
    var sequence = Promise.resolve();
    targets.forEach(function (target) {
      sequence = sequence.then(function () {
        return runTarget(target);
      }).then(function (result) {
        results.push(result);
      });
    });
    return sequence.then(function () {
      return results;
    });
  },

  normalizePackContentRows: function (pack) {
    var rows = [];
    var seen = Object.create(null);
    var self = this;
    function pushRow(row, fallbackKind) {
      if (!row || typeof row !== "object") return;
      var next = Object.assign({}, row);
      next.kind = next.kind || fallbackKind || "card";

      // Embedded content rows describe what a Pack contains.  They are not the
      // installable DLC payload and must not inherit the parent Pack AppID or
      // models folder.  A separate synthetic pack_payload row is added below.

      var key = [next.kind, next.app_id || next.appid || next.parent_base_app_id || "", next.card || next.card_path || next.path || next.model_file_path || next.lora_path || "", next.models_folder_name || "", next.name || next.title || next.display_name || ""].join("|").toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      rows.push(next);
    }

    var cardContents = Array.isArray(pack && (pack.contents || pack.included_cards || pack.pack_contents)) ? (pack.contents || pack.included_cards || pack.pack_contents) : [];
    for (var i = 0; i < cardContents.length; i++) pushRow(cardContents[i], "card");
    if (window.CINTERFORGE_DESKTOP_HOST === true) return rows;

    // Every Pack with its own Steam/App payload identity gets exactly one
    // installable row, even when its embedded contents contain no bound DLC
    // rows.  This keeps every Pack visible and prevents content cards from
    // accidentally becoming install/uninstall targets.
    var packAppId = pack && (pack.steam_app_id || pack.app_id || pack.appid) ? String(pack.steam_app_id || pack.app_id || pack.appid).trim() : "";
    var packFolder = pack && (pack.pack_models_folder || pack.models_folder_name || pack.models_folder || pack.steam_app_name)
      ? String(pack.pack_models_folder || pack.models_folder_name || pack.models_folder || pack.steam_app_name).trim()
      : "";
    if (packAppId || packFolder) {
      pushRow({
        kind: "pack_payload",
        role: "installable_pack_payload",
        title: (pack && (pack.pack_title || pack.Title || pack.title || pack.pack_name || pack.name)) || "Pack Payload",
        name: (pack && (pack.pack_title || pack.Title || pack.title || pack.pack_name || pack.name)) || "Pack Payload",
        steam_app_id: packAppId,
        app_id: packAppId,
        models_folder_name: packFolder,
        expected_install_path: packFolder,
        pack_models_folder: packFolder,
        artifact_name: pack && (pack.artifact_name || pack.pack_name || "") || "",
        card_path: pack && (pack.pack_card_image || pack.template_card_path || pack.template_source_ref || "") || ""
      }, "pack_payload");
    }

    var boundDlcs = Array.isArray(pack && (pack.bound_dlcs || pack.mod_contents || pack.model_contents || pack.install_contents)) ? (pack.bound_dlcs || pack.mod_contents || pack.model_contents || pack.install_contents) : [];
    for (var d = 0; d < boundDlcs.length; d++) {
      var dlc = Object.assign({}, boundDlcs[d] || {});
      if (!this.isPackContentSupportedOnCurrentPlatform(dlc)) continue;
      var displayName = dlc.display_name || dlc.name || dlc.models_folder_name || dlc.app_id || dlc.appid || "Model DLC";
      var modName = dlc.models_folder_name || displayName.replace(/^CinterForge\s*-\s*/i, "");
      dlc.title = dlc.title || displayName;
      dlc.name = dlc.name || displayName;
      dlc.kind = dlc.kind || "model_dlc";
      dlc.role = dlc.role || "installable_model";
      dlc.platform = dlc.platform || dlc.support || "ALL";
      dlc.steam_app_id = dlc.steam_app_id || dlc.app_id || dlc.appid || "";
      dlc.mod_name = dlc.mod_name || modName;
      dlc.models_folder_name = dlc.models_folder_name || modName;
      if (!dlc.card && !dlc.card_path && modName) dlc.card_path = "Builds/DLC/Packs/MODS/" + modName + ".jpg";
      var baseModels = this.findGenerativeBaseRowsForDlc(dlc);
      if (baseModels.length) {
        var primaryBase = baseModels[0] || {};
        // Use the generated model sidecar as the model/MOD row authority once it
        // is available: exact model id, exact artifact paths, exact showcase art,
        // and exact size.  Pack/DLC rows still keep the Steam-facing display name
        // and AppID; LoRA rows are added separately below and follow this base row.
        dlc.model_id = dlc.model_id || primaryBase.id || "";
        dlc.model_display_name = dlc.model_display_name || primaryBase.display_name || primaryBase.name || "";
        dlc.model_file_path = dlc.model_file_path || primaryBase.model_file_path || "";
        dlc.model_path = dlc.model_path || primaryBase.model_path || "";
        dlc.showcase_image = dlc.showcase_image || primaryBase.showcase_image || "";
        dlc.showcase_image_uri = dlc.showcase_image_uri || primaryBase.showcase_image_uri || "";
        // Keep model showcase art as metadata only.  Pack/MOD lists should show
        // authored CinterForge card faces; hero/showcase images are fallback
        // content and must not become the row's primary image_url.
        dlc.image_url = dlc.image_url || "";
        dlc.card_uri = dlc.card_uri || primaryBase.card_uri || "";
        dlc.size = dlc.size || primaryBase.size || "";
        dlc.download_size = dlc.download_size || primaryBase.download_size || primaryBase.size || "";
      }
      pushRow(dlc, "model_dlc");

      // Style LoRAs are installed with, and hidden/shown by, their compatible
      // base DLC.  They are deliberately not separate Store rows in the Pack
      // gallery, but they do belong in the Pack Contents inspector under the
      // base model that carries them.
      var loras = this.findPackLoraRowsForBaseDlc(dlc, baseModels, pack);
      for (var l = 0; l < loras.length; l++) pushRow(loras[l], "style_lora");
    }

    var external = pack && pack.installer && Array.isArray(pack.installer.external_downloads) ? pack.installer.external_downloads : [];
    if (!boundDlcs.length && !rows.length) {
      for (var e = 0; e < external.length; e++) {
        var name = String(external[e] || "").trim();
        if (!name) continue;
        var fallback = {
          title: /^CinterForge\s*-\s*/i.test(name) ? name : ("CinterForge - " + name),
          name: /^CinterForge\s*-\s*/i.test(name) ? name : ("CinterForge - " + name),
          kind: "external_download",
          role: "installer_download",
          platform: "ALL",
          support: "ALL",
          mod_name: name,
          models_folder_name: name,
          card_path: "Builds/DLC/Packs/MODS/" + name + ".jpg"
        };
        if (!this.isPackContentSupportedOnCurrentPlatform(fallback)) continue;
        pushRow(fallback, "external_download");
      }
    }
    return rows;
  },

  getPackContentTitle: function (content) {
    content = content || {};
    var cardPath = String(content.card || content.card_path || "");
    return String(content.title || content.name || cardPath.split(/[\\/]/).pop() || "Card");
  },

  findPanelSectionBySummary: function (host, wantedLabel) {
    if (!host) return null;
    var wanted = String(wantedLabel || "").trim().toLowerCase();
    if (!wanted) return null;
    var children = Array.prototype.slice.call(host.children || []);
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      var summary = child && child.querySelector ? child.querySelector("summary[data-panel-summary], summary") : null;
      var label = summary ? String(summary.textContent || "").trim().toLowerCase() : "";
      if (label === wanted || label.indexOf(wanted + " ") === 0 || label.indexOf(wanted + " -") === 0) return child;
    }
    return null;
  },

  ensurePackContentsSummaryStyle: function () {
    if (document.getElementById("collection-pack-contents-summary-style")) return;
    var style = document.createElement("style");
    style.id = "collection-pack-contents-summary-style";
    style.textContent = [
      "summary[data-pack-contents-summary]::-webkit-details-marker{display:none;}",
      "summary[data-pack-contents-summary]{list-style:none;}",
      ".collection-pack-install-button{border:1px solid rgba(255,255,255,.28);background:rgba(255,255,255,.10);color:#fff;border-radius:999px;padding:2px 8px;font-size:10px;font-weight:800;line-height:1.35;min-width:62px;flex:0 0 auto;}",
      ".collection-pack-install-button[data-state='installed'],.collection-pack-install-button[data-state='included']{background:rgba(50,170,90,.28);}",
      ".collection-pack-install-button[data-state='available']{background:rgba(80,130,220,.28);}",
      ".collection-pack-install-button[data-state='for_sale']{background:rgba(210,150,35,.30);}",
      ".collection-pack-install-button[data-state='pending'],.collection-pack-install-button[data-state='installing'],.collection-pack-install-button[data-state='uninstalling'],.collection-pack-install-button[data-state='opening_store']{background:rgba(120,120,120,.25);}",
      ".collection-pack-install-button[data-state='error']{background:rgba(180,60,60,.28);}",
      ".collection-pack-install-button[data-state='empty']{background:rgba(120,120,120,.20);}",
      ".collection-pack-row-type{font-size:10px;font-weight:800;letter-spacing:.03em;text-transform:uppercase;opacity:.75;}"
    ].join("\n");
    (document.head || document.documentElement || document.body).appendChild(style);
  },

  buildPackContentsHeader: function (contents, rerender, pack) {
    this.ensurePackContentsSummaryStyle();
    var summary = document.createElement("summary");
    summary.setAttribute("data-panel-summary", "");
    summary.setAttribute("data-pack-contents-summary", "");
    summary.style.display = "flex";
    summary.style.alignItems = "center";
    summary.style.gap = "8px";
    summary.style.cursor = "pointer";

    var status = this.getPackAggregateStatus(contents, pack);
    var actionButton = document.createElement("button");
    actionButton.type = "button";
    actionButton.className = "collection-pack-install-button";
    actionButton.setAttribute("data-pack-install-action", status.action || "none");
    actionButton.setAttribute("data-state", status.state || "checking");
    actionButton.textContent = status.button || "Checking...";
    actionButton.title = status.label || "Checking DLC";
    actionButton.disabled = status.state === "pending" || status.state === "checking" || status.state === "installing" || status.state === "uninstalling" || status.state === "opening_store" || !(status.action === "install" || status.action === "uninstall" || status.action === "buy");
    var paintActionButton = (finalPaint) => {
      var current = this.getPackAggregateStatus(contents, pack);
      actionButton.setAttribute("data-pack-install-action", current.action || "none");
      actionButton.setAttribute("data-state", current.state || "checking");
      actionButton.textContent = current.button || "Checking...";
      actionButton.title = current.label || "Checking DLC";
      actionButton.disabled = current.state === "pending" || current.state === "checking" || current.state === "installing" || current.state === "uninstalling" || current.state === "opening_store" || !(current.action === "install" || current.action === "uninstall" || current.action === "buy");
      if (finalPaint && typeof rerender === "function") rerender();
    };

    actionButton.addEventListener("click", (event) => {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      var action = actionButton.getAttribute("data-pack-install-action") || "none";
      if (!(action === "install" || action === "uninstall" || action === "buy")) return false;
      this.setPackDlcOperationStatus(action, contents);
      paintActionButton(false);
      this.runPackInstallAction(action, contents).then(() => {
        return this.waitForPackDlcPostActionState(action, contents, paintActionButton);
      }).catch((error) => {
        try { console.error("[Collection.Packs] Pack DLC action failed", error); } catch (_) { }
        this.updatePackDlcStatusBar(action, error && error.message ? error.message : "DLC action failed.", "error");
        if (typeof rerender === "function") rerender();
      });
      return false;
    });

    var title = document.createElement("span");
    title.textContent = "Pack Contents";
    title.style.flex = "1 1 auto";
    title.style.minWidth = "0";

    var arrow = document.createElement("span");
    arrow.textContent = "▾";
    arrow.style.opacity = "0.75";
    arrow.style.fontSize = "12px";
    arrow.style.flex = "0 0 auto";

    summary.appendChild(title);
    summary.appendChild(actionButton);
    summary.appendChild(arrow);
    return summary;
  },

  updatePackContentsHeaderState: function (wrapper, contents, pack) {
    if (!wrapper) return;
    var status = this.getPackAggregateStatus(contents, pack);
    var button = wrapper.querySelector ? wrapper.querySelector("[data-pack-install-action]") : null;
    if (button) {
      button.setAttribute("data-pack-install-action", status.action || "none");
      button.setAttribute("data-state", status.state || "checking");
      button.textContent = status.button || "Checking...";
      button.title = status.label || "Checking DLC";
      button.disabled = status.state === "pending" || status.state === "checking" || status.state === "installing" || status.state === "uninstalling" || status.state === "opening_store" || !(status.action === "install" || status.action === "uninstall" || status.action === "buy");
    }
  },

  insertPackContentsInspector: function (host, panel, contents, rerender, pack) {
    if (!host || !panel) return;
    contents = Array.isArray(contents) ? contents : [];

    var packSection = this.findPanelSectionBySummary(host, "pack contents");
    if (packSection) {
      var existingSummary = packSection.querySelector ? packSection.querySelector("summary[data-panel-summary], summary") : null;
      if (existingSummary && !existingSummary.getAttribute("data-pack-contents-summary")) {
        existingSummary.parentNode.replaceChild(this.buildPackContentsHeader(contents, rerender, pack), existingSummary);
      }
      this.updatePackContentsHeaderState(packSection, contents, pack);
      var content = packSection.querySelector ? packSection.querySelector("[data-panel-content]") : null;
      if (content) {
        content.appendChild(panel);
        return;
      }
    }

    var wrapper = document.createElement("details");
    wrapper.setAttribute("data-panel", "");
    wrapper.setAttribute("data-workspace", "collection");
    wrapper.setAttribute("data-component", "details");
    wrapper.setAttribute("data-pack-contents-inspector-wrapper", "");
    wrapper.open = true;

    var summary = this.buildPackContentsHeader(contents, rerender, pack);
    wrapper.appendChild(summary);

    var contentBody = document.createElement("div");
    contentBody.setAttribute("data-panel-content", "");
    contentBody.appendChild(panel);
    wrapper.appendChild(contentBody);

    var cardViewSection = this.findPanelSectionBySummary(host, "card view");
    if (cardViewSection && cardViewSection.nextSibling) {
      host.insertBefore(wrapper, cardViewSection.nextSibling);
      return;
    }
    if (cardViewSection) {
      host.appendChild(wrapper);
      return;
    }
    if (host.firstChild) {
      host.insertBefore(wrapper, host.firstChild.nextSibling || null);
      return;
    }
    host.appendChild(wrapper);
  },

  findEmbeddedPackContentUrl: function (card, content) {
    var wanted = String((content && (content.card || content.card_path || content.card_ref || content.path)) || "").split(/[\/]/).pop().toLowerCase();
    if (!wanted) return "";
    var lists = [];
    if (card && Array.isArray(card.asset_list)) lists.push(card.asset_list);
    if (card && card.metadata && Array.isArray(card.metadata.asset_list)) lists.push(card.metadata.asset_list);
    if (card && card.package_manifest && Array.isArray(card.package_manifest.assets)) lists.push(card.package_manifest.assets);
    for (var li = 0; li < lists.length; li++) {
      var list = lists[li] || [];
      for (var i = 0; i < list.length; i++) {
        var asset = list[i] || {};
        var names = [asset.name, asset.filename, asset.path, asset.ref, asset.key, asset.title];
        for (var n = 0; n < names.length; n++) {
          var candidate = String(names[n] || "").split(/[\/]/).pop().toLowerCase();
          if (candidate && candidate === wanted) {
            return String(asset.url || asset.href || asset.data_url || asset.dataUrl || asset.object_url || asset.objectUrl || "");
          }
        }
      }
    }
    return "";
  },


  encodeURLPath: function (path) {
    return String(path || "")
      .split("/")
      .map(function (segment) { return encodeURIComponent(segment); })
      .join("/")
      .replace(/%2F/gi, "/");
  },

  normalizeModArtworkName: function (name) {
    name = String(name || "").trim();
    if (!name) return "";
    name = name.replace(/\.(jpg|jpeg|png)$/i, "");
    name = name.replace(/^CinterForge\s*-\s*/i, "");
    return name.trim();
  },

  getPackModArtworkNames: function (content) {
    content = content || {};
    var rawNames = [
      content.mod_name,
      content.models_folder_name,
      content.models_folder,
      content.expected_install_path,
      content.display_name,
      content.name,
      content.title
    ];
    var sourceNames = [];
    var sourceSeen = Object.create(null);
    function normalizeName(value) {
      value = String(value || "").trim();
      if (!value) return "";
      value = value.split(/[\\/]/).pop();
      value = value.replace(/\.(jpg|jpeg|png)$/i, "");
      value = value.replace(/^CinterForge\s*-\s*/i, "").trim();
      return value;
    }
    function addSourceName(value) {
      value = normalizeName(value);
      if (!value) return;
      var key = value.toLowerCase();
      if (sourceSeen[key]) return;
      sourceSeen[key] = true;
      sourceNames.push(value);
    }
    for (var i = 0; i < rawNames.length; i++) addSourceName(rawNames[i]);

    // The installer spreadsheet uses model/depot folder names while the bundled
    // MOD artwork was authored with human-facing card titles.  Alias artwork is
    // tried BEFORE the raw model folder name so the browser does not waste time
    // and console noise on known-missing paths such as SDXL Base.jpg, SD 1.5.jpg,
    // or SDXL Lightning.jpg before reaching the actual authored art.
    var aliases = {
      "sdxl base": ["SDXL 1.0 Base"],
      "sdxl 1.0 onnx": ["SDXL AMD", "SDXL 1.0 Base"],
      "sdxl onnx photorealistic": ["Photorealistic"],
      "sdxl onnx cinematic lighting": ["Cinematic Lighting"],
      "sdxl turbo": ["SDXL Turbo"],
      "sdxl onnx turbo": ["SDXL Turbo AMD", "SDXL Turbo"],
      "sdxl lightning": ["SDXL-Lightning (4-Step)"],
      "sd 1.5": ["Stable Diffusion v1.5"],
      "sd 1.5 onnx": ["Stable Diffusion v1.5 ONNX- AMD", "Stable Diffusion v1.5 ONNX-RYZEN"],
      "sd 1.5 ryzen": ["Stable Diffusion v1.5 ONNX-RYZEN"],
      "sd 1.5 onnx animation rendering": ["Animation Rendering"],
      "sd 1.5 onnx 3d rendering": ["3D Rendering", "3D Render"],
      "smollm2": ["SmollM2"],
      "smollm3-lite": ["SmolLM3-3B-4", "SmolLM3-3B"],
      "smollm3": ["SmolLM3-3B", "SmolLM3-3B-4"],
      "smollm3-l": ["SmolLM3-3B-4"],
      "smollm3 lite": ["SmolLM3-3B-4", "SmolLM3-3B"]
    };

    var names = [];
    var seen = Object.create(null);
    function addName(value) {
      value = normalizeName(value);
      if (!value) return;
      var key = value.toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      names.push(value);
    }
    for (var n = 0; n < sourceNames.length; n++) {
      var sourceName = sourceNames[n];
      var aliasList = aliases[String(sourceName || "").toLowerCase()] || [];
      for (var a = 0; a < aliasList.length; a++) addName(aliasList[a]);
      addName(sourceName);
    }
    return names;
  },

  getPackModArtworkURLCandidates: function (content) {
    var names = this.getPackModArtworkNames(content);
    var urls = [];
    var seen = Object.create(null);
    var self = this;
    function addUrl(url) {
      url = String(url || "").trim();
      if (!url || seen[url]) return;
      seen[url] = true;
      urls.push(url);
    }
    for (var i = 0; i < names.length; i++) {
      var file = self.encodeURLPath(names[i] + ".jpg");
      // The runtime MOD art lives under Builds/DLC/Packs/MODS, while some
      // debug/release launches also expose a bundled CinterForge resource
      // mirror.  Try the served repo path first for every alias so authored
      // titles such as "SmolLM3-3B-4" and "SDXL 1.0 Base" can resolve even
      // when the Pack metadata only names the install folder.
      addUrl(self.automationFileURLForRepoPath("Builds/DLC/Packs/MODS/" + names[i] + ".jpg"));
      addUrl("/CinterForge/DLC/Packs/MODS/" + file);
      addUrl("/DLC/Packs/MODS/" + file);
      addUrl("CinterForge/DLC/Packs/MODS/" + file);
    }
    return urls;
  },

  getPackContentImageCandidates: function (card, content) {
    content = content || {};
    var candidates = [];
    var seen = Object.create(null);
    var self = this;
    function add(url) {
      url = self.browserURLForDeclaredAssetPath(url);
      if (!url || seen[url]) return;
      seen[url] = true;
      candidates.push(url);
    }

    // Pack Contents are cards. Resolve only authored/embedded card references;
    // never substitute showcase artwork, model pages, or the selected Pack face.
    var cardPath = String(content.card || content.card_path || content.card_ref || content.path || "").trim();
    if (cardPath) add(this.automationFileURLForRepoPath(cardPath));
    add(this.findEmbeddedPackContentUrl(card, content));

    var kind = String(content.kind || "").toLowerCase();
    var isGeneratedModCard = kind.indexOf("model") >= 0 || kind.indexOf("dlc") >= 0 ||
      kind.indexOf("download") >= 0 || kind.indexOf("lora") >= 0;
    if (isGeneratedModCard) this.getPackModArtworkURLCandidates(content).forEach(add);

    [content.card_uri, content.cardUrl, content.card_url].forEach(function (url) {
      var raw = String(url || "").trim();
      if (!raw) return;
      if (/^https?:\/\//i.test(raw) && !/\.(jpg|jpeg)(\?|#|$)/i.test(raw)) return;
      add(raw);
    });

    return candidates;
  },

  applyPackDownloadSizeToIdentityField: function (host, contents) {
    if (!host || !host.querySelectorAll) return false;
    var sizeText = this.getPackEffectiveDownloadSizeText(contents);
    if (!sizeText) return false;

    // Keep the selected card's in-memory metadata aligned with the computed,
    // platform-specific Pack install/remove size so any later property-panel
    // refresh reads the same value instead of restoring the static card value.
    var card = this.currentCard || null;
    var meta = card && card.metadata && typeof card.metadata === "object" ? card.metadata : null;
    if (meta) {
      meta["Download Size"] = sizeText;
      meta["Download Size (text)"] = sizeText;
      meta["Download Size (display)"] = sizeText;
      meta.download_size = sizeText;
      meta.download_size_text = sizeText;
      meta.download_size_display = sizeText;
      try { card.json_string = JSON.stringify(meta); } catch (_) { }
    }

    function directText(element) {
      var out = "";
      var nodes = element && element.childNodes ? element.childNodes : [];
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].nodeType === 3) out += nodes[i].nodeValue || "";
      }
      return out.replace(/\s+/g, " ").trim();
    }

    function labelMatches(element) {
      if (!element) return false;
      var attrs = [
        element.getAttribute && element.getAttribute("data-key"),
        element.getAttribute && element.getAttribute("data-field"),
        element.getAttribute && element.getAttribute("data-panel-key"),
        element.getAttribute && element.getAttribute("data-label"),
        element.getAttribute && element.getAttribute("aria-label")
      ];
      for (var a = 0; a < attrs.length; a++) {
        if (String(attrs[a] || "").trim().toLowerCase() === "download size") return true;
      }
      var own = directText(element).toLowerCase();
      if (own === "download size") return true;
      var all = String(element.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      return all === "download size";
    }

    function setTarget(target) {
      if (!target) return false;
      if ("value" in target) {
        target.value = sizeText;
        try { target.setAttribute("value", sizeText); } catch (_) { }
      } else {
        target.textContent = sizeText;
      }
      try {
        target.setAttribute("title", "Current-platform install/remove size: " + sizeText);
        target.setAttribute("data-computed-pack-download-size", "true");
      } catch (_) { }
      return true;
    }

    var nodes = Array.prototype.slice.call(host.querySelectorAll("label, div, span, dt, th, [data-key], [data-field], [data-panel-key], [data-label]"));
    for (var i = 0; i < nodes.length; i++) {
      var label = nodes[i];
      if (!labelMatches(label)) continue;

      var row = label.parentElement || null;
      var targets = [];
      if (label.nextElementSibling) targets.push(label.nextElementSibling);
      if (row && row.querySelectorAll) {
        Array.prototype.slice.call(row.querySelectorAll("input, textarea, select, [contenteditable='true'], .value, [data-panel-value], [data-value]")).forEach(function (item) { targets.push(item); });
        var children = Array.prototype.slice.call(row.children || []);
        for (var c = 0; c < children.length; c++) {
          if (children[c] !== label) targets.push(children[c]);
        }
      }
      for (var t = 0; t < targets.length; t++) {
        if (!targets[t] || targets[t] === label) continue;
        if (labelMatches(targets[t])) continue;
        return setTarget(targets[t]);
      }
    }
    return false;
  },

  schedulePackDownloadSizeIdentityUpdate: function (host, contents) {
    if (!host) return;
    var self = this;
    function apply() { self.applyPackDownloadSizeToIdentityField(host, contents); }
    apply();
    // The details panel can finish rendering after Pack Contents is injected,
    // especially after async model/LoRA data arrives.  Reapply a few times
    // without forcing a full panel render or changing the backend.
    window.setTimeout(apply, 0);
    window.setTimeout(apply, 75);
    window.setTimeout(apply, 250);
  },

  applyImageCandidates: function (img, candidates) {
    candidates = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
    img.removeAttribute("data-pack-image-index");
    img.onerror = null;
    if (!candidates.length) {
      img.removeAttribute("src");
      img.style.display = "none";
      return;
    }
    var index = 0;
    img.onerror = function () {
      index += 1;
      if (index >= candidates.length) {
        try { img.classList.add("is-missing"); } catch (_) { }
        img.style.display = "none";
        return;
      }
      img.setAttribute("data-pack-image-index", String(index));
      img.src = candidates[index];
    };
    try { img.classList.remove("is-missing"); } catch (_) { }
    img.style.display = "block";
    img.setAttribute("data-pack-image-index", "0");
    img.src = candidates[0];
  },

  // Bonjour is a native Windows support installer, not Steam DLC or a card payload.
  renderBonjourInstallControl: function (card) {
    var host = this._controlsHost;
    if (!host) return;

    var templateId = this.GetTemplateNameFromLoadedCard(card, this.GetLoadedCardTemplateBundle(card));
    var isBonjourCard = String(templateId || "").replace(/\.jpg$/i, "").split(/[\\/]/).pop() === "MAKER-Bonjour";
    var previous = host.querySelector("[data-bonjour-install-control]");
    if (previous) previous.remove();
    if (!isBonjourCard) return;

    var section = document.createElement("div");
    section.setAttribute("data-bonjour-install-control", "");
    section.style.padding = "12px";
    section.style.display = "flex";
    section.style.alignItems = "center";
    section.style.gap = "12px";

    var label = document.createElement("span");
    label.textContent = "Bonjour installation status: Checking…";
    var button = document.createElement("button");
    button.textContent = "Install";
    button.disabled = true;
    section.appendChild(label);
    section.appendChild(button);
    host.appendChild(section);

    var bridge = window.CinterBridge;
    if (!bridge || typeof bridge.request !== "function") {
      label.textContent = "Bonjour installation status unavailable (native bridge missing).";
      return;
    }
    var refresh = function () {
      return bridge.request("cinter.command", { command: "/bonjour/status" }).then(function (response) {
        var data = response && (response.result || response.data || response);
        if (typeof data === "string") data = JSON.parse(data);
        if (data && data.supported === false) {
          label.textContent = "Bonjour installer is available on Windows.";
          button.disabled = true;
        } else if (data && data.ok === true) {
          label.textContent = data.installed ? "Bonjour is installed." : "Bonjour is not installed.";
          button.disabled = !!data.installed;
        } else {
          throw new Error("Native Bonjour status unavailable");
        }
      }).catch(function (error) {
        label.textContent = "Bonjour status check failed: " + String(error.message || error);
        button.disabled = true;
      });
    };
    button.addEventListener("click", function () {
      button.disabled = true;
      label.textContent = "Installing Bonjour…";
      bridge.request("cinter.command", { command: "/bonjour/install" }, { timeoutMs: 300000, acceptedTimeoutMs: 300000 }).then(function (response) {
        var result = response && (response.result || response.data || response);
        if (typeof result === "string") result = JSON.parse(result);
        if (!result || result.ok !== true || result.installed !== true) {
          throw new Error("Native installer did not complete successfully");
        }
        return refresh();
      }).catch(function (error) {
        label.textContent = "Bonjour installation failed: " + String(error.message || error);
        button.disabled = false;
      });
    });
    refresh();
  },

  renderPublishedStoryPackActions: function (card) {
    const host = this._controlsHost;
    if (!host) return;
    const pack = card.__packManifestEntry || {};
    const section = document.createElement('section');
    section.setAttribute('data-story-pack-actions', '');
    const previous = host.querySelector('[data-story-pack-actions]');
    if (previous) previous.remove();
    const stories = pack.story_outputs || [];
    const controller = this._sidebarController;
    const generation = controller && controller._galleryRouteGeneration;
    const browser = this.cardFileBrowser && this.cardFileBrowser.browser;
    const active = () => this.currentCard === card && controller && generation === controller._galleryRouteGeneration && browser && browser.options.scope === 'published-story-packs';
    if (!stories.length) section.textContent = 'No built playable Story is installed for this Pack.';
    for (const story of stories) {
      const heading = document.createElement('h3'); heading.textContent = story.title; section.append(heading);
      for (const [name, value] of Object.entries({Description:story.description, Author:story.author, Version:story.version})) {
        if (!value) continue;
        const row = document.createElement('p'); row.textContent = name + ': ' + value; section.append(row);
      }
      const status = document.createElement('p');
      for (const mode of ['game', 'site']) {
        if (mode === 'site' && !story.site) continue;
        const button = document.createElement('button'); button.type = 'button'; button.textContent = mode === 'game' ? 'Play' : 'Site';
        button.onclick = async () => {
          button.disabled = true;
          try {
            const headers = {'Content-Type':'application/json'};
            const token = document.documentElement.dataset.cphToken;
            if (token) headers['X-CPH-Token'] = token;
            const response = await fetch('/api/collection/story-packs/open', {method:'POST', headers, credentials:'same-origin', body:JSON.stringify({story_id:story.story_id,mode})});
            const result = await response.json();
            if (!response.ok || !/^\/code\/preview\/[a-f0-9]{48}\//.test(result.url || '')) throw new Error(result.error || 'Story unavailable');
            if (!active()) return;
            const surface = browser.root.querySelector('[data-story-gallery-surface]');
            if (!surface) throw new Error('Story preview surface unavailable');
            const frame = document.createElement('iframe'); frame.title = story.title; frame.src = result.url;
            frame.setAttribute('sandbox','allow-scripts allow-forms allow-downloads');
            frame.style.cssText = 'width:100%;height:75vh;min-height:420px;border:0;display:block';
            const back = document.createElement('button'); back.type = 'button'; back.textContent = 'Back to Story Packs';
            back.onclick = () => { if (active()) {surface.replaceChildren(); surface.hidden = true; surface.removeAttribute('data-published-pack-surface'); if (browser.galleryGrid) browser.galleryGrid.hidden = false;} };
            surface.replaceChildren(back,frame); surface.hidden = false; surface.removeAttribute('hidden'); surface.setAttribute('data-published-pack-surface','');
            if (browser.galleryGrid) browser.galleryGrid.hidden = true;
            status.textContent = '';
          } catch (error) { if (active()) status.textContent = error.message; }
          finally {button.disabled = false;}
        };
        section.append(button);
      }
      section.append(status);
    }
    host.append(section);
  },

  renderPackContentsInspector: function (card) {
    var host = this._controlsHost;
    if (!host) return;
    this.renderBonjourInstallControl(card);

    // Resolve the replacement before removing the existing inspector.  During a
    // runtime manifest/sidebar refresh there is a brief interval where the new
    // gallery object is not attached yet.  The old implementation deleted the
    // working Pack Contents UI first and then returned on that transient miss.
    var pack = this.getSelectedPackManifestEntry(card);
    var contents = this.normalizePackContentRows(pack);
    if (!pack || !contents.length) return;

    var old = host.querySelector ? host.querySelector("[data-pack-contents-inspector]") : null;
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var oldWrapper = host.querySelector ? host.querySelector("[data-pack-contents-inspector-wrapper]") : null;
    if (oldWrapper && oldWrapper.parentNode) oldWrapper.parentNode.removeChild(oldWrapper);
    this.schedulePackDownloadSizeIdentityUpdate(host, contents);

    var renderToken = ++this._lastPackContentsRenderToken;
    // Load the optional generative-model manifest once so LoRA rows can be
    // attached to compatible base-model DLC rows.  A missing manifest is a
    // valid state in some builds; do not repeatedly re-render on a resolved
    // null manifest or card selection can enter an endless render loop.
    if (!this._generativeModelsManifestLoaded && !this._generativeModelsManifest) {
      this.loadGenerativeModelsManifest().then(() => {
        if (this._generativeModelsManifest && renderToken === this._lastPackContentsRenderToken && card === this.currentCard) {
          this.renderPackContentsInspector(card);
        }
      });
    }

    var panel = document.createElement("div");
    panel.setAttribute("data-pack-contents-inspector", "");
    panel.className = "collection-pack-contents-body";
    panel.style.display = "flex";
    panel.style.flexDirection = "column";
    panel.style.gap = "8px";

    var body = panel;

    var controls = document.createElement("div");
    controls.style.display = "grid";
    controls.style.gridTemplateColumns = "auto minmax(0, 1fr)";
    controls.style.alignItems = "center";
    controls.style.gap = "8px";

    var label = document.createElement("label");
    label.textContent = "Item";
    label.style.fontWeight = "700";
    label.style.fontSize = "12px";

    var select = document.createElement("select");
    select.className = "style-select";
    select.style.width = "100%";

    for (var i = 0; i < contents.length; i++) {
      var option = document.createElement("option");
      option.value = String(i);
      option.textContent = this.getPackContentTitle(contents[i]);
      select.appendChild(option);
    }

    controls.appendChild(label);
    controls.appendChild(select);
    body.appendChild(controls);

    var imageWrap = document.createElement("div");
    imageWrap.style.padding = "6px";
    imageWrap.style.border = "1px solid rgba(255,255,255,0.12)";
    imageWrap.style.borderRadius = "8px";
    imageWrap.style.background = "rgba(0,0,0,0.20)";

    var img = document.createElement("img");
    img.alt = "Pack content";
    img.style.width = "100%";
    img.style.height = "128px";
    img.style.objectFit = "contain";
    img.style.background = "rgba(0,0,0,0.25)";
    img.style.borderRadius = "4px";
    imageWrap.appendChild(img);

    var caption = document.createElement("div");
    caption.style.fontSize = "11px";
    caption.style.lineHeight = "1.25";
    caption.style.marginTop = "6px";
    caption.style.opacity = "0.9";
    imageWrap.appendChild(caption);

    var meta = document.createElement("div");
    meta.style.fontSize = "10px";
    meta.style.lineHeight = "1.2";
    meta.style.marginTop = "4px";
    meta.style.opacity = "0.72";
    imageWrap.appendChild(meta);

    body.appendChild(imageWrap);

    var self = this;
    function renderSelectedPackContent() {
      var index = parseInt(select.value || "0", 10);
      if (!isFinite(index) || index < 0 || index >= contents.length) index = 0;
      var content = contents[index] || {};
      var title = self.getPackContentTitle(content);
      img.alt = title;
      self.applyImageCandidates(img, self.getPackContentImageCandidates(card, content));
      caption.textContent = title;
      var status = self.getCachedPackContentStatus(content);
      var details = [];
      var kind = String(content.kind || "").toLowerCase();
      if (kind === "style_lora") details.push("LoRA");
      else if (kind.indexOf("model") >= 0 || kind.indexOf("dlc") >= 0) details.push("Base Model");
      else details.push(content.kind || "Card");
      details.push(status.label || "Available For Install");
      if (content.status_follows_base && content.parent_base_title) details.push("Installs with " + content.parent_base_title);
      var platform = content.platform || content.support;
      if (platform) details.push(platform);
      var appId = content.steam_app_id || content.app_id || content.appid || content.parent_base_app_id;
      if (appId && window.CINTERFORGE_DESKTOP_HOST !== true) details.push("Steam AppID " + appId);
      var folder = content.models_folder_name || content.expected_install_path || content.models_folder;
      if (folder && window.CINTERFORGE_DESKTOP_HOST !== true) details.push(folder);
      var rowSize = self.formatPackContentSize(self.getPackContentSizeBytes(content));
      if (rowSize) details.push(rowSize);
      meta.textContent = details.join(" - ");
      meta.style.display = meta.textContent ? "block" : "none";
    }

    select.value = "0";
    select.onchange = renderSelectedPackContent;
    renderSelectedPackContent();

    var rerender = () => {
      if (card === this.currentCard) this.renderPackContentsInspector(card);
    };
    this.insertPackContentsInspector(host, panel, contents, rerender, pack);
    this.schedulePackDownloadSizeIdentityUpdate(host, contents);
    if (window.CINTERFORGE_DESKTOP_HOST === true) return;
    this.refreshPackDlcStatuses(contents, () => {
      this.updatePackContentsHeaderState(host.querySelector ? host.querySelector("[data-pack-contents-inspector-wrapper]") : null, contents);
      this.schedulePackDownloadSizeIdentityUpdate(host, contents);
      if (card === this.currentCard) renderSelectedPackContent();
    });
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
    var templates = this.gCinter && typeof this.gCinter.GetTemplatePluginsForWorkspace === "function"
      ? this.gCinter.GetTemplatePluginsForWorkspace("collection")
      : [];

    for (var i = 0; i < templates.length; i++) {
      var entry = templates[i];
      var value = entry && typeof entry === "object"
        ? String(entry.templateName || entry.id || entry.name || entry.label || "")
        : String(entry || "");
      if (!value) continue;
      var option = document.createElement("option");
      option.value = value;
      option.textContent = entry && typeof entry === "object" ? String(entry.label || entry.name || value) : value;
      select.appendChild(option);
    }

    if (currentTemplateId && !Array.prototype.some.call(select.options, function (option) { return option.value === currentTemplateId; })) {
      var current = document.createElement("option");
      current.value = currentTemplateId;
      current.textContent = currentTemplateId;
      select.appendChild(current);
    }
    select.value = currentTemplateId || "";
    select.addEventListener("change", () => {
      var card = this.currentCard;
      var next = String(select.value || "").trim();
      if (!card || !card.metadata || !next) return;
      this.ApplyLoadedCardTemplateIdentity(card, next);
      card.json_string = JSON.stringify(card.metadata);
      this.renderPanelForCard(card);
      this.UpdateViewerDebounced();
    });
    host.appendChild(label);
    host.appendChild(select);
  },

  onMetaChanged: function (eventInfo) {
    if (!this.currentCard || !this.currentCard.metadata) return;
    var io = this.gCinter && this.gCinter.controlCardIO ? this.gCinter.controlCardIO : null;
    if (io && typeof io.ApplyPanelChangeToMetadata === "function") {
      io.ApplyPanelChangeToMetadata(this.currentCard.metadata, eventInfo);
    }
    this.currentCard.json_string = JSON.stringify(this.currentCard.metadata);
    this.UpdateViewerDebounced();
  },

  onPanelAction: function (eventInfo) {
    console.log("[Collection] action:", eventInfo && eventInfo.id, eventInfo);
  },

  releaseCardObjectUrls: function (card) {
    if (!card || typeof card !== "object") return;
    var keys = ["__collectionArtObjectUrl", "__collectionCardFaceObjectUrl"];
    for (var i = 0; i < keys.length; i++) {
      if (!card[keys[i]]) continue;
      try { URL.revokeObjectURL(card[keys[i]]); } catch (_) { }
      card[keys[i]] = "";
    }
  },

  GetSelectedCardPreviewURL: function (card) {
    card = card || this.currentCard;
    if (!card) return "";
    // The 3D/compositor card path must stay on normal HTTP so CardTransport can
    // request only the first 512 KB. Prefer the original card URL over decoded
    // data/blob copies retained by the property parser.
    var httpCandidates = [card.card_image_url, card.image_url];
    for (var h = 0; h < httpCandidates.length; h++) {
      var httpUrl = String(httpCandidates[h] || "").trim();
      if (/^https?:\/\//i.test(httpUrl) || httpUrl.indexOf("/") === 0) return httpUrl;
    }
    var candidates = [card.card_image_data_url, card.dataUrl, card.artDataUrl, card.source_image_data_url];
    for (var i = 0; i < candidates.length; i++) {
      var url = String(candidates[i] || "").trim();
      if (url.indexOf("data:image/") === 0 || url.indexOf("blob:") === 0) return url;
    }
    if (card.file instanceof Blob && card.file.size > 0) {
      if (!card.__collectionCardFaceObjectUrl) card.__collectionCardFaceObjectUrl = URL.createObjectURL(card.file);
      return card.__collectionCardFaceObjectUrl;
    }
    return card.img && typeof card.img.src === "string" ? String(card.img.currentSrc || card.img.src || "") : "";
  },

  UpdateViewer: function () {
    if (!this.instacardViewer || !this.currentCard) return;
    var previewUrl = this.GetSelectedCardPreviewURL(this.currentCard);
    if (!previewUrl) return;
    try {
      if (typeof this.instacardViewer.SetPrimaryCardImageURL === "function") {
        this.instacardViewer.SetPrimaryCardImageURL(previewUrl, {
          source: "collection-selected-card-face",
          isCard: true,
          flipV: false,
          flipU: false
        });
      }
    } catch (error) {
      console.warn("[Collection] direct card-face texture update failed", error);
    }
  },

  UpdateViewerDebounced: function () {
    clearTimeout(this._viewerUpdateTimer);
    this._viewerUpdateTimer = setTimeout(() => this.UpdateViewer(), 60);
  },

  teardown: function () {
    try {
      var context = this._selectedCardFileContext || (this.currentCard && this.currentCard.__collectionFileContext) || null;
      if (context) this.RememberSelectedCollectionCardIdentity(context, this.currentCard || null);
    } catch (_) { }
    try { this.closeCardfileDeleteConfirmDialog(); } catch (_) { }
    try {
      if (this.cardPopover && typeof this.cardPopover.destroy === "function") this.cardPopover.destroy();
    } catch (_) { }
    try {
      if (this.cardFileBrowser && typeof this.cardFileBrowser.destroy === "function") this.cardFileBrowser.destroy();
    } catch (_) { }
    if (this.currentCard) this.releaseCardObjectUrls(this.currentCard);
    this.cardPopover = null;
    this.cardPopoverHost = null;
    this.cardFileBrowser = null;
    clearTimeout(this._viewerUpdateTimer);
    this._viewerUpdateTimer = 0;
  },

  getFolderNameForUCI: function (uciString) {
    if (!uciString || !this.isLikelyControlCardUCI(uciString)) return "";
    try {
      var parsed = new UCI(uciString);
      if (!parsed || !parsed.year || !parsed.set_code || String(parsed.set_code).length < 4) return "";
      return String(parsed.year) + "-" + String(parsed.set_code).substring(0, 2) + "-" + String(parsed.set_code).substring(2, 4);
    } catch (_) {
      return "";
    }
  },
}
