// CollectionSidebarController.js
// -------------------------------
// Dedicated sidebar controller for the Collection workspace.
//
// Extracted from Collection.js (Phase 4). Encapsulates:
//   - Section registry and lookup (by key, by title)
//   - Panel action menu creation (global + per-panel)
//   - Sidebar folder rendering (runtime + deterministic source rows)
//   - Sidebar click routing
//   - Runtime folder fetching from /gallery API
//
// Collection.js instantiates this controller and delegates sidebar
// operations to it, keeping the workspace controller focused on
// gallery state, card selection, and template rendering.

var CollectionSidebarController = function () {
  this._sectionActionRegistry = null;
  this._panelMenuClickBound = false;
  this._steamOverlayMenuClickBound = false;
  this._virtualDeckMenuClickBound = false;
  this._cardFileBrowser = null;
  this._packManifestPromise = null;
  this._packManifest = null;
  // Sidebar navigation is workspace state, not manifest data.  The Collection
  // workspace object survives Cinter workspace switches, so retain this small
  // state bag here and reapply it after the sidebar DOM is rebuilt.
  this._sidebarState = {
    selected: null,
    expanded: {},
    scrollTop: 0
  };
  // Invalidates asynchronous gallery work when a newer sidebar route wins.
  this._galleryRouteGeneration = 0;
};

CollectionSidebarController.prototype = {
  constructor: CollectionSidebarController,

  // ============================================================
  //  Section Action Registry
  // ============================================================

  initSectionActionRegistry: function () {
    var registry = {};

    // Control Cards: single action
    registry["control"] = [
      { dataAction: "new-control-card", title: "Control Card", info: "AI Control Card" }
    ];

    // Source Cards: no create actions (import/ingestion workflow)
    registry["source"] = [];

    // CraftMaster: two actions (world and skin)
    registry["craftmaster"] = [
      { dataAction: "new-craftmaster-world-card", title: "World", info: "CraftMaster World/Map" },
      { dataAction: "new-craftmaster-skin-card", title: "Skin", info: "CraftMaster Character/Skin" }
    ];

    // TCG: two actions (new game card and virtual folder/deck)
    registry["tcg"] = [
      { dataAction: "new-game-card", title: "Game Card", info: "TCG/Experience Card" },
      { dataAction: "new-experience-card", title: "Experience", info: "TCG Experience" }
    ];

    // Steam: sidebar rows below call native bridge examples directly.
    registry["steam"] = [];

    // Registry: no create actions
    registry["registry"] = [];

    // Vault: no create actions (aggregate view)
    registry["vault"] = [];

    // Collections: no create actions (virtual reference view)
    registry["collections"] = [];

    // Collections Focus: no create actions
    registry["collections_focus"] = [];

    // Conversations: no create actions
    registry["conversations"] = [];

    this._sectionActionRegistry = registry;
    return registry;
  },

  // Returns the action definitions for a given section key.
  // Falls back to an empty array if the section has no registered actions.
  getSectionActions: function (sectionKey) {
    if (!sectionKey) return [];
    var registry = this._sectionActionRegistry || {};
    var actions = registry[sectionKey];
    if (Array.isArray(actions)) return actions;
    return [];
  },

  // Returns the full section action registry.
  getSectionActionRegistry: function () {
    return this._sectionActionRegistry || {};
  },

  // ============================================================
  //  Section Lookup
  // ============================================================

  // Returns sidebar panel element by sectionKey attribute.
  getSidebarSectionByKey: function (sectionKey, occurrenceIndex) {
    if (!sectionKey) return null;
    var key = String(sectionKey).toLowerCase().trim();
    if (!key) return null;

    var panels = document.querySelectorAll('[data-section-key]');
    var matches = [];
    for (var i = 0; i < panels.length; i++) {
      var sk = panels[i].getAttribute ? panels[i].getAttribute("data-section-key") : "";
      if (sk && sk.toLowerCase() === key) {
        matches.push(panels[i]);
      }
    }
    if (!matches.length) return null;
    var idx = Math.min(occurrenceIndex || 0, matches.length - 1);
    return matches[idx];
  },

  // Returns sidebar panel element by display title text.
  // Phase 2: This is a fallback. Runtime should prefer sectionKey lookup.
  getSidebarSectionByTitle: function (title, occurrenceIndex) {
    if (!title) return null;
    var normalizedTitle = String(title).toLowerCase().trim();
    if (!normalizedTitle) return null;

    var panels = document.querySelectorAll('[data-section-key]');
    var matches = [];
    for (var i = 0; i < panels.length; i++) {
      var panel = panels[i];
      var titleEl = panel.querySelector ? panel.querySelector('.collection-panel__title, .card__title, h3') : null;
      if (!titleEl) continue;
      var panelTitle = titleEl.textContent ? titleEl.textContent.toLowerCase() : "";
      if (panelTitle.indexOf(normalizedTitle) !== -1) {
        matches.push(panel);
      }
    }
    if (!matches.length) return null;
    var idx = Math.min(occurrenceIndex || 0, matches.length - 1);
    return matches[idx];
  },

  // Returns sidebar row element by sectionKey + folder.
  getSidebarSectionRow: function (sectionKey, folderName) {
    var section = this.getSidebarSectionByKey(sectionKey, 0);
    if (!section) return null;

    var root = document.getElementById("collection-workspace") || document;
    var rows = root.querySelectorAll ? root.querySelectorAll('[data-collection-card-folder="' + folderName + '"]') : [];
    for (var i = 0; i < rows.length; i++) {
      var rowSection = rows[i].getAttribute ? rows[i].getAttribute("data-collection-card-section") : "";
      if (rowSection && rowSection.toLowerCase() === sectionKey.toLowerCase()) {
        return rows[i];
      }
    }
    return null;
  },

  // ============================================================
  //  Sidebar Navigation State
  // ============================================================

  // Returns a stable-enough identity for a sidebar row.  Runtime rows use the
  // virtual manifest id when available; static rows fall back to their
  // section/folder contract.  This keeps restoration independent of display
  // text and of the order in which runtime rows arrive.
  getSidebarRowStateKey: function (row) {
    if (!row || !row.getAttribute) return "";
    var virtualId = String(row.getAttribute("data-virtual-folder-id") || "").trim();
    if (virtualId) return "virtual:" + virtualId;
    var section = String(row.getAttribute("data-collection-card-section") || row.getAttribute("data-section-key") || "").trim().toLowerCase();
    var folder = String(row.getAttribute("data-collection-card-folder") || "").trim();
    if (section || folder) return section + ":" + folder;
    var title = row.querySelector ? row.querySelector(".collection-panel__title, .card__title, .sidebar-item__title, h3") : null;
    return section + ":" + String(title && title.textContent || "").trim().toLowerCase();
  },

  captureSidebarState: function () {
    var root = document.querySelector ? document.querySelector(".collection-sidebar-shell") : null;
    if (!root) return this._sidebarState || null;

    var state = { selected: null, expanded: {}, scrollTop: root.scrollTop || 0 };
    var rows = root.querySelectorAll ? root.querySelectorAll("[data-collection-card-folder], [data-section-key], .sidebar-item") : [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var key = this.getSidebarRowStateKey(row);
      if (!key) continue;
      var expanded = row.getAttribute && row.getAttribute("aria-expanded");
      if (expanded === "true" || expanded === "false") state.expanded[key] = expanded === "true";
      var selected = row.classList && row.classList.contains("is-active");
      selected = selected || (row.getAttribute && row.getAttribute("aria-selected") === "true");
      if (selected) state.selected = key;
    }
    this._sidebarState = state;
    return state;
  },

  restoreSidebarState: function () {
    var root = document.querySelector ? document.querySelector(".collection-sidebar-shell") : null;
    var state = this._sidebarState;
    if (!root || !state) return false;

    var rows = root.querySelectorAll ? root.querySelectorAll("[data-collection-card-folder], [data-section-key], .sidebar-item") : [];
    var selectedRow = null;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var key = this.getSidebarRowStateKey(row);
      if (!key) continue;
      if (Object.prototype.hasOwnProperty.call(state.expanded || {}, key)) {
        var isExpanded = !!state.expanded[key];
        row.setAttribute("aria-expanded", isExpanded ? "true" : "false");
        var group = row.querySelector ? row.querySelector(":scope > .sidebar-item__group, :scope > ul, :scope > .collection-sidebar-panel__body") : null;
        if (group && group.style) group.style.display = isExpanded ? "" : "none";
      }
      if (state.selected === key) {
        selectedRow = selectedRow || row;
        if (row.classList) row.classList.add("is-active");
      }
    }
    if (typeof state.scrollTop === "number") root.scrollTop = state.scrollTop;

    // Replaying the row click is intentional.  Restoring only aria/classes
    // makes the sidebar look correct while CardFileBrowser remains on its
    // default Control scope.  The existing delegated click router is the
    // Collection-native path for reopening real and virtual gallery routes.
    if (selectedRow && !this._restoringSidebarRoute) {
      var routeTarget = selectedRow.querySelector ? selectedRow.querySelector("[data-collection-card-folder]") : null;
      routeTarget = routeTarget || selectedRow;
      if (routeTarget && typeof routeTarget.click === "function") {
        this._restoringSidebarRoute = true;
        try { routeTarget.click(); } catch (e) { console.warn("[Collection] sidebar route replay failed", e); }
        this._restoringSidebarRoute = false;
      }
    }
    return true;
  },

  beginGalleryRoute: function (cardFileBrowser) {
    this._galleryRouteGeneration = (this._galleryRouteGeneration || 0) + 1;
    // Physical folder requests are owned by CardFileBrowser.  Invalidate any
    // older request before a virtual route starts rendering over it.
    var browser = cardFileBrowser && cardFileBrowser.browser ? cardFileBrowser.browser : cardFileBrowser;
    if (browser) {
      browser._reqItems = (browser._reqItems || 0) + 1;
      browser._reqFolders = (browser._reqFolders || 0) + 1;
      if (browser._setBusy) browser._setBusy(false);
      if (browser.galleryGrid) browser.galleryGrid.hidden = false;
      const surface = browser.root && browser.root.querySelector('[data-published-pack-surface]');
      if (surface) {
        surface.hidden = true;
        surface.replaceChildren();
        surface.removeAttribute('data-published-pack-surface');
      }
    }
    return this._galleryRouteGeneration;
  },

  scheduleSidebarStateRestore: function () {
    var self = this;
    if (this._sidebarRestoreTimer) clearTimeout(this._sidebarRestoreTimer);
    this._sidebarRestoreTimer = setTimeout(function () {
      self._sidebarRestoreTimer = 0;
      try { self.restoreSidebarState(); } catch (e) { console.warn("[Collection] sidebar state restore failed", e); }
    }, 0);
  },

  loadFirstVirtualCardIfNeeded: function (items, context) {
    var cinter = this.gCinter || window.Cinter;
    var workspace = this.workspaceOwner || (cinter && cinter.gWorkspaces ? cinter.gWorkspaces.Collection : null);
    if (!workspace || workspace.currentCard || !Array.isArray(items) || !items.length) return;

    // A virtual deck is allowed to provide a fallback card only when there is
    // no more specific physical/source-card handoff waiting for Collection.
    // Forge, Identifire, and Cinter may leave a non-virtual Collection
    // identity in ApplicationState; that identity must win over a deck that
    // happens to be visible in the restored sidebar.
    try {
      if (typeof workspace.GetRememberedCollectionCardIdentity === "function") {
        var remembered = workspace.GetRememberedCollectionCardIdentity();
        var rememberedScope = String(remembered && remembered.scope || "").trim().toLowerCase();
        var rememberedIsSpecific = remembered && remembered.file && rememberedScope &&
          !/^(collections|collection|virtual-folder|virtual-reference)$/i.test(rememberedScope);
        if (rememberedIsSpecific) return;
      }
    } catch (_) { }
    var first = items[0];
    if (!first || !first.card_url && !first.image_url) return;

    // Virtual manifests do not emit the physical cardfile:items event.  Give
    // Collection the same first-card fallback explicitly so currentCard,
    // ApplicationState, the property panel, and the 3D viewer stay aligned.
    try {
      if (typeof workspace.loadCardFromBrowserEntry === "function") {
        workspace.loadCardFromBrowserEntry(
          first,
          first.folder || (context && context.folder) || "",
          first.name || "",
          first.uci || first.name || "",
          first.parent || (context && context.parent) || ""
        );
      }
    } catch (e) {
      console.warn("[Collection.Virtual] first card load failed", e);
    }
  },

  renderVirtualDeckGalleryHeader: function (cardFileBrowser, manifest, title, context, firstItem, isLoading) {
    var heading = cardFileBrowser && typeof cardFileBrowser.getGalleryHeading === "function"
      ? cardFileBrowser.getGalleryHeading()
      : null;
    if (!heading) return;
    heading.innerHTML = "";

    manifest = manifest || {};
    context = context || {};
    var deckName = isLoading ? "Loading deck…" : String(manifest.name || title || "Deck");
    var refs = Array.isArray(manifest.cards) ? manifest.cards : [];
    var imageUrl = String((firstItem && (firstItem.card_url || firstItem.image_url)) || "").trim();
    heading.className = "gallery-header";
    heading.setAttribute("data-gallery-header-kind", "deck");
    // The shared slot starts with the HTML `hidden` attribute.  Remove the
    // attribute as well as setting display so the browser can actually paint
    // the runtime heading.
    heading.hidden = false;
    heading.removeAttribute("hidden");
    heading.setAttribute("data-gallery-header-state", isLoading ? "loading" : "ready");

    if (imageUrl) {
      var imageWrap = document.createElement("div");
      imageWrap.className = "gallery-header__artwork";
      var image = document.createElement("img");
      image.className = "gallery-header__image";
      image.src = imageUrl;
      image.alt = deckName;
      image.loading = "eager";
      image.decoding = "async";
      // Deck artwork is a card face, so preserve the complete image rather
      // than cropping its top/bottom to fill the heading cover area.
      imageWrap.appendChild(image);
      heading.appendChild(imageWrap);
    } else if (isLoading) {
      var loadingWrap = document.createElement("div");
      loadingWrap.className = "gallery-header__artwork gallery-header__artwork--loading";
      // Reuse the gallery thumbnail loading motion for the heading artwork.
      heading.appendChild(loadingWrap);
    }

    var copy = document.createElement("div");
    copy.className = "gallery-header__copy";
    var eyebrow = document.createElement("div");
    eyebrow.className = "gallery-header__eyebrow";
    eyebrow.textContent = isLoading ? "Card Game Deck" : String(context.game || "Card Game") + " Deck";
    var headingTitle = document.createElement("h2");
    headingTitle.className = "gallery-header__title";
    headingTitle.textContent = deckName;
    var summary = document.createElement("p");
    summary.className = "gallery-header__summary";
    summary.textContent = isLoading
      ? "Loading deck information…"
      : refs.length + " card" + (refs.length === 1 ? "" : "s") + " · " + this.countVirtualFolderCards(refs) + " total copies";
    copy.appendChild(eyebrow);
    copy.appendChild(headingTitle);
    copy.appendChild(summary);
    heading.appendChild(copy);

    var actions = document.createElement("div");
    actions.className = "gallery-header__actions";
    var self = this;
    var addAction = function (label, handler, isPrimary) {
      var button = document.createElement("button");
      button.className = "gallery-header__action" + (isPrimary ? " gallery-header__action--primary" : "");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", function (event) {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        handler();
      });
      actions.appendChild(button);
    };
    if (!isLoading) {
      addAction("Send to Brewery", function () {
        try {
          document.dispatchEvent(new CustomEvent("cardfile:send-deck-to-brewery", {
            detail: {
              manifestId: manifest.id,
              game: context.game || "magic",
              title: deckName
            }
          }));
        } catch (_) { }
      }, true);
      addAction("Export", function () { self.exportVirtualDeck(manifest.id, deckName); });
      addAction("Rename", function () { self.renameVirtualDeck(manifest.id, deckName); });
      addAction("Delete", function () { self.deleteVirtualDeck(manifest.id, deckName); });
    }
    heading.appendChild(actions);

  },

  setVirtualGalleryBreadcrumb: function (cardFileBrowser, context, title) {
    if (!cardFileBrowser || typeof cardFileBrowser.setGalleryBreadcrumb !== "function") return;
    context = context || {};
    var game = String(context.game || (context.virtualCollectionTarget && context.virtualCollectionTarget.title) || "").trim();
    var deck = context.kind === "virtual-deck-card" ? String(title || context.folder || "Deck").trim() : "";
    var parts = ["Collections", "Card Games"];
    if (game) parts.push(game);
    if (deck) parts.push("Decks", deck);
    cardFileBrowser.setGalleryBreadcrumb(parts.join(" • "));
  },

  // ============================================================
  //  Panel Action Menus
  // ============================================================

  // Ensures the global menu (all card types) exists.
  ensureGlobalCollectionActionMenu: function () {
    var menu = document.getElementById("collection-global-card-action-menu");
    if (menu) return menu;

    // Phase 7: Derive actions from _sectionActionRegistry instead of hardcoded list.
    var allActions = [];
    var registry = this._sectionActionRegistry || {};
    var sectionOrder = ["control", "craftmaster", "source", "tcg", "packs", "registry", "vault", "collections", "collections_focus", "conversations"];
    for (var s = 0; s < sectionOrder.length; s++) {
      var secKey = sectionOrder[s];
      var items = registry[secKey];
      if (Array.isArray(items)) {
        for (var i = 0; i < items.length; i++) {
          allActions.push(items[i]);
        }
      }
    }

    if (!allActions.length) return null;

    menu = document.createElement("div");
    menu.id = "collection-global-card-action-menu";
    menu.style.display = "none";
    menu.style.position = "absolute";
    menu.style.zIndex = "9000";
    menu.style.minWidth = "220px";
    menu.style.background = "#2a2a3e";
    menu.style.borderRadius = "8px";
    menu.style.boxShadow = "0 4px 16px rgba(0,0,0,0.5)";
    menu.style.padding = "4px 0";

    for (var i = 0; i < allActions.length; i++) {
      var def = allActions[i];
      var button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.setAttribute("data-action", def.dataAction);
      if (def.dataFilter) button.setAttribute("data-filter", def.dataFilter);
      button.textContent = def.title;
      button.style.display = "block";
      button.style.width = "100%";
      button.style.padding = "9px 12px";
      button.style.border = "0";
      button.style.borderBottom = i === allActions.length - 1 ? "0" : "1px solid rgba(255,255,255,0.16)";
      button.style.background = "transparent";
      button.style.color = "white";
      button.style.textAlign = "left";
      button.style.font = "inherit";
      button.addEventListener("click", (function (menuEl, actionName, filter) {
        return function (event) {
          try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
          menuEl.style.display = "none";
          console.log("[Collection.NewCard] clicked", { action: actionName, filter: filter || "" });
          var cmd = document.createElement("div");
          cmd.setAttribute("data-action", actionName);
          if (filter) cmd.setAttribute("data-filter", filter);
          var collection = window.Cinter && window.Cinter.gWorkspaces && window.Cinter.gWorkspaces.Collection;
          if (collection && typeof collection.HandleCommand === "function") {
            return collection.HandleCommand(cmd);
          }
          console.error("[Collection.NewCard] Collection command handler unavailable", actionName);
          window.alert("Collection command handler unavailable: " + actionName);
          return false;
        };
      })(menu, def.dataAction, def.dataFilter));
      menu.appendChild(button);
    }

    if (!document.body) {
      var checkBody = function () {
        if (document.body) {
          document.body.appendChild(menu);
        } else {
          requestAnimationFrame(checkBody);
        }
      };
      checkBody();
    } else {
      document.body.appendChild(menu);
    }

    if (!this._panelMenuClickBound) {
      this._panelMenuClickBound = true;
      document.addEventListener("click", function (event) {
        if (!event || !event.target) return;
        if (menu.contains(event.target)) return;
        var trigger = event.target.closest ? event.target.closest("[data-collection-action-menu-trigger]") : null;
        if (trigger) return;
        menu.style.display = "none";
      }, true);
    }

    window.addEventListener("resize", function () {
      menu.style.display = "none";
    });

    return menu;
  },

  // Creates a per-panel action menu for the given section.
  ensurePanelMenuForSection: function (sectionKey, triggerEl) {
    var key = String(sectionKey || "").toLowerCase().trim();
    var actions = this.getSectionActions(sectionKey);
    var menuId = "panel-menu-" + sectionKey.replace(/[^a-z0-9]/g, "-");
    if (!key || key === "all") {
      // Delegate to the global aggregator
      return this.ensureGlobalCollectionActionMenu();
    }

    var existingMenu = document.getElementById(menuId);
    try { console.log("[Collection.Menu] Panel menu for sectionKey:", sectionKey, "actions:", actions); } catch (_) { }
    if (existingMenu) {
      this._showPanelMenu(existingMenu, triggerEl);
      return existingMenu;
    }

    var menu = document.createElement("div");
    menu.id = menuId;
    menu.setAttribute("role", "menu");
    menu.style.display = "none";
    menu.style.position = "absolute";
    menu.style.zIndex = "9000";
    menu.style.minWidth = "190px";
    menu.style.background = "#2a2a3e";
    menu.style.borderRadius = "8px";
    menu.style.boxShadow = "0 4px 16px rgba(0,0,0,0.5)";
    menu.style.padding = "4px 0";

    for (var i = 0; i < actions.length; i++) {
      var def = actions[i];
      var btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "menuitem");
      btn.setAttribute("data-action", def.dataAction);
      btn.style.display = "block";
      btn.style.width = "100%";
      btn.style.padding = "9px 16px";
      btn.style.border = "0";
      btn.style.background = "transparent";
      btn.style.color = "white";
      btn.style.textAlign = "left";
      btn.style.font = "inherit";
      btn.style.cursor = "pointer";

      var titleSpan = document.createElement("span");
      titleSpan.textContent = def.title;
      titleSpan.style.display = "block";
      btn.appendChild(titleSpan);

      if (def.info) {
        var infoSpan = document.createElement("span");
        infoSpan.textContent = def.info;
        infoSpan.style.display = "block";
        infoSpan.style.fontSize = "12px";
        infoSpan.style.color = "rgba(255,255,255,0.5)";
        infoSpan.style.marginTop = "2px";
        btn.appendChild(infoSpan);
      }

      (function (menuEl, actionName) {
        btn.addEventListener("click", function (event) {
          try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
          menuEl.style.display = "none";
          console.log("[Collection.NewCard] clicked", { action: actionName, section: "panel" });
          var cmd = document.createElement("div");
          cmd.setAttribute("data-action", actionName);
          var collection = window.Cinter && window.Cinter.gWorkspaces && window.Cinter.gWorkspaces.Collection;
          if (collection && typeof collection.HandleCommand === "function") {
            return collection.HandleCommand(cmd);
          }
          console.error("[Collection.NewCard] Collection command handler unavailable", actionName);
          window.alert("Collection command handler unavailable: " + actionName);
        });
      })(menu, def.dataAction);

      menu.appendChild(btn);
    }

    document.body.appendChild(menu);
    this._showPanelMenu(menu, triggerEl);

    if (!this._panelMenuClickBound) {
      this._panelMenuClickBound = true;
      document.addEventListener("click", function (event) {
        var allPanels = document.querySelectorAll('[id^="panel-menu-"]');
        for (var p = 0; p < allPanels.length; p++) {
          if (allPanels[p].style.display === "block" && !allPanels[p].contains(event.target) && event.target.closest('[data-collection-action-menu-trigger]') === null && event.target.closest('.global-new-card-action-button') === null) {
            allPanels[p].style.display = "none";
          }
        }
      }, true);
    }

    return menu;
  },

  // Positions panel menu near its trigger button.
  _showPanelMenu: function (menu, triggerEl) {
    if (!triggerEl || !triggerEl.getBoundingClientRect) return;
    var rect = triggerEl.getBoundingClientRect();
    menu.style.display = "block";
    var width = menu.offsetWidth || 190;
    var left = Math.max(8, Math.min((window.innerWidth || 0) - width - 8, rect.right - width));
    var top = rect.bottom + 6;
    if (top + menu.offsetHeight > window.innerHeight) {
      top = rect.top - menu.offsetHeight - 6;
    }
    menu.style.left = left + "px";
    menu.style.top = top + "px";
  },

  // Ensures a "+" button exists for the sidebar section and binds it.
  ensureActionMenuForSidebarSection: function (title, occurrenceIndex, sectionKey) {
    var item = sectionKey
      ? this.getSidebarSectionByKey(sectionKey, occurrenceIndex || 0)
      : this.getSidebarSectionByTitle(title, occurrenceIndex || 0);
    var row = item || null;
    if (!row) return;
    var existingTrigger = row.querySelector("[data-collection-action-menu-trigger]");

    var trigger = existingTrigger || null;

    if (!trigger) {
      trigger = document.createElement("button");
      trigger.type = "button";
      trigger.textContent = "+";
      trigger.title = "New Card";
      trigger.setAttribute("aria-label", "New Card");
      trigger.style.marginLeft = "auto";
      trigger.style.width = "28px";
      trigger.style.height = "28px";
      trigger.style.borderRadius = "50%";
      trigger.style.border = "1px solid rgba(255,255,255,0.35)";
      trigger.style.background = "rgba(255,255,255,0.08)";
      trigger.style.color = "white";
      row.appendChild(trigger);
    }

    trigger.setAttribute("data-collection-action-menu-trigger", "");
    if (!trigger.__collectionActionMenuBound) {
      trigger.__collectionActionMenuBound = true;
      var controllerThis = this;
      trigger.addEventListener("click", function (event) {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        var allPanels = document.querySelectorAll('[id^="panel-menu-"]');
        for (var p = 0; p < allPanels.length; p++) {
          if (allPanels[p].style.display === "block" && allPanels[p] !== trigger) {
            allPanels[p].style.display = "none";
          }
        }
        // Phase 7: Open panel-specific menu from section actions, not global "all"
        return controllerThis.ensurePanelMenuForSection(sectionKey, trigger);
      });
    }
  },

  // Ensures all action menus (global + per-panel) exist.
  ensureCollectionActionMenus: function () {
    this.ensureGlobalCollectionActionMenu();
    if (window.CinterBridge?.isSteamHost?.()) this.ensureSteamOverlayMenu();

    var root = document.getElementById("collection-workspace") || document;
    var mainTrigger = root.querySelector ? root.querySelector('.global-new-card-action-button') : null;
    if (!mainTrigger) {
      var toolbarActions = document.querySelector('.gallery-toolbar__actions'); if (toolbarActions && toolbarActions.querySelector) {
        mainTrigger = toolbarActions.querySelector('button[data-collection-action-menu-trigger]');
      }
    }
    if (mainTrigger && !mainTrigger.__collectionGlobalMenuBound) {
      mainTrigger.__collectionGlobalMenuBound = true;
      var controllerThis = this;
      mainTrigger.addEventListener("click", function (event) {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        var allMenus = document.querySelectorAll('[id^="panel-menu-"], #collection-global-card-action-menu');
        for (var m = 0; m < allMenus.length; m++) {
          if (allMenus[m].style.display === "block" && allMenus[m] !== mainTrigger) {
            allMenus[m].style.display = "none";
          }
        }
        return controllerThis.ensurePanelMenuForSection("all", mainTrigger);
      });
    }

    var steamTrigger = root.querySelector ? root.querySelector('[data-collection-steam-overlay-menu-trigger]') : null;
    var steamHost = Boolean(window.CinterBridge?.isSteamHost?.());
    if (steamTrigger) {
      steamTrigger.hidden = !steamHost;
      steamTrigger.style.display = steamHost ? "" : "none";
    }
    if (steamHost && steamTrigger && !steamTrigger.__collectionSteamOverlayMenuBound) {
      steamTrigger.__collectionSteamOverlayMenuBound = true;
      var steamControllerThis = this;
      steamTrigger.addEventListener("click", function (event) {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        var allMenus = document.querySelectorAll('[id^="panel-menu-"], #collection-global-card-action-menu, #collection-steam-overlay-menu');
        for (var sm = 0; sm < allMenus.length; sm++) {
          if (allMenus[sm].style.display === "block" && allMenus[sm].id !== "collection-steam-overlay-menu") {
            allMenus[sm].style.display = "none";
          }
        }
        return steamControllerThis.showSteamOverlayMenu(steamTrigger);
      });
    }

    var panels = root.querySelectorAll ? root.querySelectorAll('[data-section-key]') : [];
    for (var i = 0; i < panels.length; i++) {
      var panel = panels[i];
      var secKey = panel.getAttribute ? panel.getAttribute("data-section-key") : null;
      if (!secKey) continue;

      var config = this.getRuntimeSidebarSectionConfig(secKey);
      var sectionTitle = config && config.title ? config.title : secKey;

      // Panel-level New Card triggers are retired. Creation remains available
      // from the global sidebar menu and the parent-folder hover actions.
    }
  },

  // ============================================================
  //  Section Config & Runtime Sidebar
  // ============================================================

  // Returns section config for runtime sidebar operations.
  getRuntimeSidebarSectionConfig: function (sectionName) {
    var name = String(sectionName || "").trim().toLowerCase();
    if (name === "source" || name === "sources" || name === "source cards" || this.isSourceCardScope(name)) {
      return { sectionKey: "source", title: "Source Cards", aliases: ["Source", "Sources"], scope: "source", parent: "", fixedSourceRows: true };
    }
    if (name === "tcg" || name === "experience cards" || name === "experience") {
      return { sectionKey: "tcg", title: "Experience Cards", scope: "tcg", parent: "" };
    }
    if (name === "craftmaster" || name === "craft master") {
      return { sectionKey: "craftmaster", title: "CraftMaster", scope: "craftmaster", parent: "" };
    }
    return { sectionKey: "control", title: "Control Cards", scope: "control", parent: "" };
  },

  // Canonical Source Card rows — deterministic UI buckets, not server folders.
  getSourceCardTypeDefs: function () {
    return [
      { label: "3D", typeCode: "SRC3", scope: "source-3d" },
      { label: "Audio", typeCode: "SRCA", scope: "source-audio" },
      { label: "Files", typeCode: "SRCF", scope: "source-file" },
      { label: "Image", typeCode: "SRCI", scope: "source-image" },
      { label: "Text", typeCode: "SRCT", scope: "source-text" },
      { label: "Video", typeCode: "SRCV", scope: "source-video" }
    ];
  },

  // Checks if a value normalizes to a source card scope.
  isSourceCardScope: function (value) {
    var scope = this.normalizeSourceCardScope(value);
    return scope === "source-image" || scope === "source-3d" || scope === "source-audio" || scope === "source-text" || scope === "source-video" || scope === "source-file";
  },

  // Normalizes a value to a source card scope string.
  normalizeSourceCardScope: function (value) {
    var text = String(value || "").trim().toLowerCase();
    if (!text) return "";
    if (text === "images" || text === "image" || text === "srci" || text === "src-image" || text === "source images" || text === "source image") return "source-image";
    if (text === "3d" || text === "models" || text === "model" || text === "src3" || text === "src-3d") return "source-3d";
    if (text === "audio" || text === "sounds" || text === "sound" || text === "srca" || text === "src-audio") return "source-audio";
    if (text === "text" || text === "texts" || text === "srct" || text === "src-text") return "source-text";
    if (text === "video" || text === "videos" || text === "srcv" || text === "src-video") return "source-video";
    if (text === "files" || text === "file" || text === "documents" || text === "document" || text === "srcf" || text === "src-file" || text === "source") return "source-file";
    if (text.indexOf("source-") === 0) return text;
    return "";
  },

  // Counts cards in a /gallery payload.
  countCardsInGalleryPayload: function (payload) {
    var count = 0;
    var items = Array.isArray(payload && payload.items) ? payload.items : [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i] || {};
      var ext = String(item.ext || "").toLowerCase();
      var name = String(item.name || "");
      if ((ext === ".jpg" || ext === ".jpeg" || /\.(jpg|jpeg)$/i.test(name)) && !name.replace(/\.(jpg|jpeg)$/i, "").endsWith("_original")) {
        count++;
      }
    }
    if (count > 0 || items.length > 0) return count;

    var folders = Array.isArray(payload && payload.folders) ? payload.folders : [];
    for (var f = 0; f < folders.length; f++) {
      var folderCount = Number(folders[f] && folders[f].itemCount);
      if (isFinite(folderCount) && folderCount > 0) count += folderCount;
    }
    return count;
  },

  // Ensures a children group element exists in the panel body.
  ensureSidebarChildrenGroup: function (sectionItem) {
    if (!sectionItem) return null;

    var body = null;
    if (sectionItem.classList && sectionItem.classList.contains("collection-panel")) {
      body = sectionItem.querySelector ? sectionItem.querySelector(":scope > .collection-panel__body") : null;
    }
    if (!body && sectionItem.querySelector) {
      body = sectionItem.querySelector(".collection-sidebar-panel__body") || sectionItem.querySelector("[data-panel-content]");
    }
    if (!body) return null;

    try {
      body.classList.add("control-card-folder");
      body.classList.add("collection-sidebar-panel__body--runtime");
    } catch (_) { }

    var group = body.querySelector ? body.querySelector(":scope .promptcard-tree__list[data-collection-runtime-tree]") : null;
    if (!group) {
      body.innerHTML = "";

      var section = document.createElement("section");
      section.className = "promptcard-tree promptcard-tree--runtime";
      section.setAttribute("aria-label", "Card folders");

      group = document.createElement("ul");
      group.className = "promptcard-tree__list";
      group.style.boxSizing = "border-box";
      group.style.paddingLeft = "12px";
      group.style.paddingRight = "12px";
      group.setAttribute("role", "tree");
      group.setAttribute("data-collection-runtime-tree", "");

      section.appendChild(group);
      body.appendChild(section);
    }

    try { group.hidden = false; group.removeAttribute("hidden"); } catch (_) { }
    return group;
  },

  // Renders deterministic Source Card rows with counts.
  renderSourceSidebarRows: function (countsByScope) {
    var config = this.getRuntimeSidebarSectionConfig("source");
    var root = document.getElementById("collection-workspace") || document;
    var sectionItem = root.querySelector ? root.querySelector('[data-section-key="source"], [data-collection-card-section="source cards"], [data-collection-card-section="source"]') : null;
    if (!sectionItem) {
      console.warn("[Collection] runtime sidebar section not found:", config.title);
      return;
    }

    var group = this.ensureSidebarChildrenGroup(sectionItem);
    if (!group) return;
    group.innerHTML = "";

    var defs = this.getSourceCardTypeDefs();
    countsByScope = countsByScope || {};
    try { console.log("[Collection.SourceCards] rendering deterministic source rows", defs.map(function (d) { return d.label + ":" + d.typeCode; }).join(", ")); } catch (_) { }
    for (var i = 0; i < defs.length; i++) {
      var def = defs[i];
      var count = Number(countsByScope[def.scope]);
      if (!isFinite(count) || count < 0) count = 0;

      var item = document.createElement("li");
      item.className = "promptcard-tree__item";
      item.setAttribute("role", "treeitem");
      item.setAttribute("aria-expanded", "false");
      item.setAttribute("data-collection-card-section", "source cards");
      item.setAttribute("data-collection-card-folder", def.scope);
      item.setAttribute("data-collection-source-scope", def.scope);

      var button = document.createElement("button");
      button.type = "button";
      button.className = "promptcard-tree__toggle";
      button.style.width = "100%";
      button.style.boxSizing = "border-box";
      button.setAttribute("data-collection-card-section", "source cards");
      button.setAttribute("data-collection-card-folder", def.scope);
      button.setAttribute("data-collection-source-scope", def.scope);
      button.setAttribute("data-cardfile-folder", def.scope);
      button.setAttribute("aria-selected", "false");

      var nameSpan = document.createElement("span");
      nameSpan.className = "promptcard-tree__name";
      nameSpan.textContent = def.label;

      var meta = document.createElement("span");
      meta.className = "promptcard-tree__meta";
      meta.textContent = count === 1 ? "1 card" : (count + " cards");

      button.appendChild(nameSpan);
      button.appendChild(meta);

      var wrapper = document.createElement("div");
      wrapper.className = "promptcard-tree__label";
      wrapper.appendChild(button);

      item.appendChild(wrapper);
      group.appendChild(item);
    }
    this.scheduleSidebarStateRestore();
  },

  // Renders runtime folder rows for a section.
  renderRuntimeSidebarFolders: function (sectionName, folders) {
    var config = this.getRuntimeSidebarSectionConfig(sectionName);
    if (config.fixedSourceRows) {
      this.renderSourceSidebarRows(folders && folders.__sourceCounts ? folders.__sourceCounts : {});
      return;
    }

    var sectionItem = config.sectionKey
      ? this.getSidebarSectionByKey(config.sectionKey, 0)
      : this.getSidebarSectionByTitle(config.title, 0);
    if (!sectionItem) {
      console.warn("[Collection] runtime sidebar section not found:", config.title);
      return;
    }

    var group = this.ensureSidebarChildrenGroup(sectionItem);
    if (!group) return;

    group.innerHTML = "";

    var folderArray = Array.isArray(folders) ? folders.slice() : [];
    folderArray.sort(function (a, b) {
      var an = String((a && (a.leaf || a.displayName || a.name)) || "");
      var bn = String((b && (b.leaf || b.displayName || b.name)) || "");
      return an.localeCompare(bn);
    });

    for (var i = 0; i < folderArray.length; i++) {
      var folder = folderArray[i] || {};
      var folderName = String(folder.name || folder.leaf || folder.displayName || "").trim();
      if (!folderName) continue;
      var label = String(folder.leaf || folder.displayName || folderName).trim();
      var count = parseInt(folder.itemCount, 10);
      if (!isFinite(count) || count < 0) count = 0;

      var item = document.createElement("li");
      item.className = "promptcard-tree__item";
      item.setAttribute("role", "treeitem");
      item.setAttribute("aria-expanded", "false");
      item.setAttribute("data-collection-card-section", config.title.toLowerCase());
      item.setAttribute("data-collection-card-folder", folderName);

      var button = document.createElement("button");
      button.type = "button";
      button.className = "promptcard-tree__toggle";
      button.style.width = "100%";
      button.style.boxSizing = "border-box";
      button.setAttribute("data-collection-card-section", config.title.toLowerCase());
      button.setAttribute("data-collection-card-folder", folderName);
      button.setAttribute("data-cardfile-folder", folderName);
      button.setAttribute("aria-selected", "false");

      var nameSpan = document.createElement("span");
      nameSpan.className = "promptcard-tree__name";
      nameSpan.textContent = label;

      var meta = document.createElement("span");
      meta.className = "promptcard-tree__meta";
      meta.textContent = count === 1 ? "1 image" : (count + " images");

      button.appendChild(nameSpan);
      button.appendChild(meta);

      var wrapper = document.createElement("div");
      wrapper.className = "promptcard-tree__label";
      wrapper.appendChild(button);

      item.appendChild(wrapper);
      group.appendChild(item);
    }
    this.scheduleSidebarStateRestore();
  },

  // Fetches folder lists from /gallery API for a section.
  fetchRuntimeSidebarFolders: function (sectionName, cinter) {
    var config = this.getRuntimeSidebarSectionConfig(sectionName);
    var cinterInstance = cinter || (this.gCinter || window.Cinter);
    if (!cinterInstance || typeof cinterInstance.GetFolderList !== "function") return;

    if (config.fixedSourceRows) {
      this.renderSourceSidebarRows({});
      var defs = this.getSourceCardTypeDefs();
      var counts = {};
      var remaining = defs.length;
      var self = this;
      var finishOne = () => {
        remaining--;
        if (remaining <= 0) {
          this.renderSourceSidebarRows(counts);
          // Note: ensureCollectionActionMenus is called by the caller, not here
        }
      };
      for (var i = 0; i < defs.length; i++) {
        (function (def) {
          cinterInstance.GetFolderList({ scope: def.scope, parent: "" }, (payload) => {
            counts[def.scope] = self.countCardsInGalleryPayload(payload);
            finishOne();
            try { console.log("[Collection.SourceCards] Count for", def.scope, ":", counts[def.scope]); } catch (_) { }
          });
        })(defs[i]);
      }
      return;
    }

    cinterInstance.GetFolderList({ scope: config.scope, parent: config.parent }, (payload) => {
      var folders = Array.isArray(payload && payload.folders) ? payload.folders : [];
      this.renderRuntimeSidebarFolders(sectionName, folders);
      // Note: ensureCollectionActionMenus is called by the caller, not here
    });
  },

  // Refreshes runtime sidebar sections (Source, TCG, CraftMaster).
  refreshRuntimeSidebarCardSections: function (cinter) {
    this.fetchRuntimeSidebarFolders("source", cinter);
    this.fetchRuntimeSidebarFolders("tcg", cinter);
    this.fetchRuntimeSidebarFolders("craftmaster", cinter);
    this.renderAssistantSidebarRows();
    this.renderCardGamesVirtualDeckRows();
  },

  getVirtualFolderStore: function () {
    var store = window.CinterForgeVirtualFolders;
    if (!store && window.VirtualFolderManifest) {
      store = window.CinterForgeVirtualFolders = new window.VirtualFolderManifest().init();
    }
    return store || null;
  },

  getCardGamesVirtualCollectionTargets: function () {
    return [
      { id: "Card Games/Magic/collection", title: "Magic", game: "Magic" },
      { id: "Card Games/Pokemon/collection", title: "Pokemon", game: "Pokemon" },
      { id: "Card Games/Yu-Gi-Oh!/collection", title: "Yu-Gi-Oh!", game: "Yu-Gi-Oh!" }
    ];
  },

  getCardGamesTreeItemForTarget: function (target) {
    var root = document.getElementById("collection-workspace") || document;
    var aliases = [target.title];
    if (target.title === "Pokemon") aliases.push("Pokémon");
    if (target.title === "Yu-Gi-Oh!") aliases.push("Yu-Gi-Oh", "Yu-Gi-Oh!");

    for (var a = 0; a < aliases.length; a++) {
      var rows = root.querySelectorAll ? root.querySelectorAll('[data-collection-card-folder="' + aliases[a] + '"]') : [];
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        var section = String(row.getAttribute("data-collection-card-section") || "").toLowerCase().trim();
        var kind = String(row.getAttribute("data-kind") || "").trim();
        if (kind === "virtual-deck" || kind === "virtual-decks-folder") continue;
        if (section !== "collections focus" && section !== "collections_focus" && section !== "collections") continue;
        var item = row.classList && row.classList.contains("collection-tree__item")
          ? row
          : (row.closest ? row.closest(".collection-tree__item") : null);
        if (!item) continue;
        if (section === "collections_focus") return item;
        var el = item;
        for (var depth = 0; el && depth < 6; depth++) {
          var text = String(el.textContent || "");
          if (text.indexOf("Card Games") !== -1) return item;
          el = el.parentElement;
        }
      }
    }
    return null;
  },

  decorateCardGamesVirtualCollectionRows: function () {
    var targets = this.getCardGamesVirtualCollectionTargets();
    for (var i = 0; i < targets.length; i++) {
      var target = targets[i];
      var item = this.getCardGamesTreeItemForTarget(target);
      if (!item || item.getAttribute("data-card-game-row-actions-decorated") === "true") continue;
      var row = item.querySelector ? item.querySelector(":scope > .collection-tree__row") : null;
      if (!row) continue;
      item.setAttribute("data-card-game-row-actions-decorated", "true");
      item.setAttribute("data-card-game-row-actions", "");
      row.setAttribute("data-card-game-row-actions", "");
      row.setAttribute("data-card-games-game", target.title);

      var affordance = document.createElement("span");
      affordance.className = "collection-tree__row-affordance collection-tree__row-affordance--empty";

      var actionButton = document.createElement("button");
      actionButton.type = "button";
      actionButton.className = "collection-tree__row-action";
      actionButton.setAttribute("aria-label", target.title + " actions");
      actionButton.setAttribute("aria-haspopup", "menu");
      actionButton.setAttribute("aria-expanded", "false");
      actionButton.setAttribute("data-card-game-menu-trigger", "");
      actionButton.setAttribute("data-card-games-game", target.title);
      actionButton.textContent = "...";
      affordance.appendChild(actionButton);
      row.appendChild(affordance);
    }
  },

  ensureCardGamesDecksGroup: function (gameItem) {
    if (!gameItem) return null;
    var group = gameItem.querySelector ? gameItem.querySelector(":scope > .collection-tree__children[data-card-games-decks-branch]") : null;
    if (!group) {
      group = document.createElement("div");
      group.className = "collection-tree__children";
      group.setAttribute("data-card-games-decks-branch", "");
      gameItem.appendChild(group);
    }

    var list = group.querySelector ? group.querySelector(":scope > .collection-tree.collection-tree--nested") : null;
    if (!list) {
      group.innerHTML = "";
      list = document.createElement("ul");
      list.className = "collection-tree collection-tree--nested";
      group.appendChild(list);
    }
    return list;
  },

  renderCardGamesDeckRowsForTarget: function (target, decks) {
    var item = this.getCardGamesTreeItemForTarget(target);
    if (!item) return;
    decks = decks || [];
    if (!decks.length) {
      var existingGroup = item.querySelector ? item.querySelector(":scope > .collection-tree__children[data-card-games-decks-branch]") : null;
      if (existingGroup && existingGroup.parentNode) existingGroup.parentNode.removeChild(existingGroup);
      if (item.classList) item.classList.remove("has-children");
      return;
    }
    var list = this.ensureCardGamesDecksGroup(item);
    if (!list) return;

    if (item.classList) item.classList.add("has-children");
    list.innerHTML = "";

    var deckHeader = document.createElement("li");
    deckHeader.className = "collection-tree__item collection-tree__item--level-2 has-children";
    deckHeader.setAttribute("data-card-games-decks-header", "");
    deckHeader.setAttribute("data-collection-card-section", "collections_focus");
    deckHeader.setAttribute("data-collection-card-folder", "Decks");
    deckHeader.setAttribute("data-card-games-decks-game", target.title);
    deckHeader.setAttribute("data-kind", "virtual-decks-folder");

    var headerRow = document.createElement("div");
    headerRow.className = "collection-tree__row";
    headerRow.setAttribute("data-card-games-decks-header", "");
    headerRow.setAttribute("data-collection-card-section", "collections_focus");
    headerRow.setAttribute("data-collection-card-folder", "Decks");
    headerRow.setAttribute("data-card-games-decks-game", target.title);
    headerRow.setAttribute("data-kind", "virtual-decks-folder");

    var headerLabel = document.createElement("span");
    headerLabel.className = "collection-tree__label";

    var headerIcon = document.createElement("span");
    headerIcon.className = "collection-tree__icon";
    headerIcon.setAttribute("aria-hidden", "true");
    headerIcon.textContent = "􀝖";

    var headerText = document.createElement("span");
    headerText.className = "collection-tree__text";
    headerText.textContent = "Decks";

    headerLabel.appendChild(headerIcon);
    headerLabel.appendChild(headerText);
    headerRow.appendChild(headerLabel);
    deckHeader.appendChild(headerRow);

    var deckChildren = document.createElement("div");
    deckChildren.className = "collection-tree__children";
    var deckList = document.createElement("ul");
    deckList.className = "collection-tree collection-tree--nested";
    deckChildren.appendChild(deckList);
    deckHeader.appendChild(deckChildren);
    list.appendChild(deckHeader);

    decks.sort(function (a, b) { return String(a.name || "").localeCompare(String(b.name || "")); });
    for (var i = 0; i < decks.length; i++) {
      var deck = decks[i] || {};
      var deckItem = document.createElement("li");
      deckItem.className = "collection-tree__item collection-tree__item--level-3";
      deckItem.setAttribute("data-collection-card-section", "collections_focus");
      deckItem.setAttribute("data-collection-card-folder", deck.name);
      deckItem.setAttribute("data-kind", "virtual-deck");
      deckItem.setAttribute("data-virtual-folder-id", deck.id);

      var row = document.createElement("div");
      row.className = "collection-tree__row";
      row.setAttribute("data-collection-card-section", "collections_focus");
      row.setAttribute("data-collection-card-folder", deck.name);
      row.setAttribute("data-kind", "virtual-deck");
      row.setAttribute("data-virtual-folder-id", deck.id);
      row.setAttribute("data-virtual-deck-name", deck.name);

      var label = document.createElement("span");
      label.className = "collection-tree__label";

      var icon = document.createElement("span");
      icon.className = "collection-tree__icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = "􀝖";

      var text = document.createElement("span");
      text.className = "collection-tree__text";
      text.setAttribute("data-virtual-deck-name-text", "");
      text.setAttribute("data-virtual-folder-id", deck.id);
      text.textContent = deck.name;

      label.appendChild(icon);
      label.appendChild(text);
      row.appendChild(label);

      var affordance = document.createElement("span");
      affordance.className = "collection-tree__row-affordance";

      var badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = deck.count === 1 ? "1" : String(deck.count || 0);
      affordance.appendChild(badge);

      var actionButton = document.createElement("button");
      actionButton.type = "button";
      actionButton.className = "collection-tree__row-action";
      actionButton.setAttribute("aria-label", "Deck actions for " + deck.name);
      actionButton.setAttribute("aria-haspopup", "menu");
      actionButton.setAttribute("aria-expanded", "false");
      actionButton.setAttribute("data-virtual-deck-menu-trigger", "");
      actionButton.setAttribute("data-virtual-folder-id", deck.id);
      actionButton.setAttribute("data-virtual-deck-name", deck.name);
      actionButton.textContent = "...";
      affordance.appendChild(actionButton);
      row.appendChild(affordance);

      deckItem.appendChild(row);
      deckList.appendChild(deckItem);
    }
  },

  openCardGameActionMenu: function (triggerEl) {
    if (!triggerEl || !triggerEl.getAttribute) return false;
    var game = String(triggerEl.getAttribute("data-card-games-game") || "").trim();
    var target = this.getCardGamesVirtualCollectionTarget(game);
    if (!target) return false;
    var menu = this.ensureVirtualDeckActionMenu();
    if (!menu) return false;
    var self = this;
    this.closeVirtualDeckActionMenu();
    menu.hidden = false;
    triggerEl.setAttribute("aria-expanded", "true");

    var importButton = document.createElement("button");
    importButton.type = "button";
    importButton.className = "collection-virtual-deck-menu__item";
    importButton.setAttribute("role", "menuitem");
    importButton.textContent = "Import Deck";
    importButton.addEventListener("click", function (event) {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      self.closeVirtualDeckActionMenu();
      try {
        document.dispatchEvent(new CustomEvent("cardfile:import-deck-clipboard", {
          detail: { game: target.title, target: target }
        }));
      } catch (_) { }
    });

    menu.appendChild(importButton);

    if (String(target.game || "").toLowerCase() === "magic") {
      var metadataButton = document.createElement("button");
      metadataButton.type = "button";
      metadataButton.className = "collection-virtual-deck-menu__item";
      metadataButton.setAttribute("role", "menuitem");
      metadataButton.textContent = "Update Metadata";
      metadataButton.addEventListener("click", function (event) {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        self.closeVirtualDeckActionMenu();
        try {
          document.dispatchEvent(new CustomEvent("cardfile:update-magic-card-metadata", {
            detail: { game: target.title, target: target }
          }));
        } catch (_) { }
      });
      menu.appendChild(metadataButton);
    }

    this.positionVirtualDeckActionMenu(menu, triggerEl);
    return true;
  },

  ensureVirtualDeckActionMenu: function () {
    var root = document.getElementById("collection-workspace") || document.body;
    var menu = root.querySelector ? root.querySelector("[data-virtual-deck-action-menu]") : null;
    if (menu) return menu;
    menu = document.createElement("div");
    menu.className = "collection-virtual-deck-menu";
    menu.setAttribute("data-virtual-deck-action-menu", "");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Deck actions");
    menu.hidden = true;
    root.appendChild(menu);
    if (!this._virtualDeckMenuClickBound) {
      this._virtualDeckMenuClickBound = true;
      var self = this;
      document.addEventListener("click", function (event) {
        var target = event && event.target;
        if (!target || !target.closest) return;
        if (target.closest("[data-virtual-deck-action-menu]") || target.closest("[data-virtual-deck-menu-trigger]") || target.closest("[data-card-game-menu-trigger]")) return;
        self.closeVirtualDeckActionMenu();
      });
    }
    return menu;
  },

  closeVirtualDeckActionMenu: function () {
    var root = document.getElementById("collection-workspace") || document;
    var menu = root.querySelector ? root.querySelector("[data-virtual-deck-action-menu]") : null;
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = "";
    }
    var triggers = root.querySelectorAll ? root.querySelectorAll("[data-virtual-deck-menu-trigger][aria-expanded='true'], [data-card-game-menu-trigger][aria-expanded='true']") : [];
    for (var i = 0; i < triggers.length; i++) triggers[i].setAttribute("aria-expanded", "false");
  },

  positionVirtualDeckActionMenu: function (menu, triggerEl) {
    if (!menu || !triggerEl || !triggerEl.getBoundingClientRect) return;
    var root = document.getElementById("collection-workspace") || document.body;
    var rootRect = root.getBoundingClientRect ? root.getBoundingClientRect() : { top: 0, right: window.innerWidth || 0 };
    var rect = triggerEl.getBoundingClientRect();
    menu.style.top = Math.round(rect.bottom - rootRect.top + 6) + "px";
    menu.style.right = Math.max(8, Math.round(rootRect.right - rect.right)) + "px";
  },

  openVirtualDeckActionMenu: function (triggerEl) {
    if (!triggerEl || !triggerEl.getAttribute) return false;
    var manifestId = String(triggerEl.getAttribute("data-virtual-folder-id") || "").trim();
    var deckName = String(triggerEl.getAttribute("data-virtual-deck-name") || manifestId.split("/").pop() || "Deck");
    if (!manifestId) return false;

    var menu = this.ensureVirtualDeckActionMenu();
    if (!menu) return false;
    var self = this;
    this.closeVirtualDeckActionMenu();
    menu.hidden = false;
    triggerEl.setAttribute("aria-expanded", "true");

    var exportButton = document.createElement("button");
    exportButton.type = "button";
    exportButton.className = "collection-virtual-deck-menu__item";
    exportButton.setAttribute("role", "menuitem");
    exportButton.textContent = "Export Deck";
    exportButton.addEventListener("click", function (event) {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      self.closeVirtualDeckActionMenu();
      self.exportVirtualDeck(manifestId, deckName);
    });

    var deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "collection-virtual-deck-menu__item collection-virtual-deck-menu__item--danger";
    deleteButton.setAttribute("role", "menuitem");
    deleteButton.textContent = "Delete Deck";
    deleteButton.addEventListener("click", function (event) {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      self.closeVirtualDeckActionMenu();
      self.deleteVirtualDeck(manifestId, deckName);
    });

    menu.appendChild(exportButton);

    var renameButton = document.createElement("button");
    renameButton.type = "button";
    renameButton.className = "collection-virtual-deck-menu__item";
    renameButton.setAttribute("role", "menuitem");
    renameButton.textContent = "Rename Deck";
    renameButton.addEventListener("click", function (event) {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      self.closeVirtualDeckActionMenu();
      self.renameVirtualDeck(manifestId, deckName);
    });

    menu.appendChild(renameButton);

    var breweryButton = document.createElement("button");
    breweryButton.type = "button";
    breweryButton.className = "collection-virtual-deck-menu__item";
    breweryButton.setAttribute("role", "menuitem");
    breweryButton.textContent = "Send Deck to Brewery";
    breweryButton.addEventListener("click", function (event) {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      self.closeVirtualDeckActionMenu();
      try {
        document.dispatchEvent(new CustomEvent("cardfile:send-deck-to-brewery", {
          detail: { manifestId: manifestId, game: "magic", title: deckName }
        }));
      } catch (_) { }
    });
    menu.appendChild(breweryButton);
    menu.appendChild(deleteButton);
    this.positionVirtualDeckActionMenu(menu, triggerEl);
    return true;
  },

  arenaDeckTextFromManifest: function (manifest) {
    var lines = ["Deck"];
    var cards = Array.isArray(manifest && manifest.cards) ? manifest.cards : [];
    for (var i = 0; i < cards.length; i++) {
      var ref = cards[i] || {};
      var snapshot = ref.snapshot || {};
      var count = Number(ref.count || snapshot.quantity || 1);
      if (!isFinite(count) || count < 1) count = 1;
      var title = String(snapshot.card_name || snapshot.title || ref.uci || "").trim();
      var setCode = String(snapshot.set_code || "").trim().toUpperCase();
      var collector = String(snapshot.collector_number || "").trim();
      if (!title) continue;
      var line = String(count) + " " + title;
      if (setCode && collector) line += " (" + setCode + ") " + collector;
      lines.push(line);
    }
    return lines.join("\n");
  },

  showVirtualDeckExportText: function (title, text) {
    var root = document.getElementById("collection-workspace") || document.body;
    var dialog = root.querySelector ? root.querySelector("[data-virtual-deck-export-dialog]") : null;
    if (!dialog) {
      dialog = document.createElement("div");
      dialog.className = "collection-deck-import-dialog";
      dialog.setAttribute("data-virtual-deck-export-dialog", "");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");

      var panel = document.createElement("div");
      panel.className = "collection-deck-import-dialog__panel";

      var heading = document.createElement("h2");
      heading.className = "collection-deck-import-dialog__title";
      heading.setAttribute("data-virtual-deck-export-title", "");

      var textarea = document.createElement("textarea");
      textarea.className = "collection-deck-import-dialog__textarea";
      textarea.setAttribute("data-virtual-deck-export-text", "");
      textarea.setAttribute("aria-label", "Exported deck text");
      textarea.setAttribute("spellcheck", "false");

      var actions = document.createElement("div");
      actions.className = "collection-deck-import-dialog__actions";
      var close = document.createElement("button");
      close.type = "button";
      close.className = "collection-deck-import-dialog__button collection-deck-import-dialog__button--primary";
      close.textContent = "Close";
      close.addEventListener("click", function () { dialog.hidden = true; });

      actions.appendChild(close);
      panel.appendChild(heading);
      panel.appendChild(textarea);
      panel.appendChild(actions);
      dialog.appendChild(panel);
      root.appendChild(dialog);
    }
    var titleEl = dialog.querySelector("[data-virtual-deck-export-title]");
    var textEl = dialog.querySelector("[data-virtual-deck-export-text]");
    if (titleEl) titleEl.textContent = "Export " + (title || "Deck");
    if (textEl) {
      textEl.value = text || "";
      window.setTimeout(function () {
        try { textEl.focus(); textEl.select(); } catch (_) { }
      }, 0);
    }
    dialog.hidden = false;
  },

  exportVirtualDeck: function (manifestId, deckName) {
    var store = this.getVirtualFolderStore();
    var self = this;
    if (!store || typeof store.fetchManifest !== "function") return Promise.resolve(false);
    return store.fetchManifest(manifestId).then(function (manifest) {
      var text = self.arenaDeckTextFromManifest(manifest);
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        return navigator.clipboard.writeText(text).then(function () {
          try {
            if (window.Cinter && typeof window.Cinter.UpdateStatusBar === "function") {
              window.Cinter.UpdateStatusBar("Copied " + deckName + " to clipboard.", {
                origin: "Collection.VirtualDeck.Export",
                state: "success"
              });
            } else if (window.Cinter && window.Cinter.UpdateStatus) {
              window.Cinter.UpdateStatus("Copied " + deckName + " to clipboard.");
            }
          } catch (_) { }
          return true;
        }).catch(function () {
          self.showVirtualDeckExportText(deckName, text);
          return false;
        });
      }
      self.showVirtualDeckExportText(deckName, text);
      return false;
    }).catch(function (error) {
      console.warn("[Collection.Virtual] deck export failed", manifestId, error);
      return false;
    });
  },

  refreshVirtualDeckSurfaces: function (manifestId) {
    var self = this;
    return this.renderCardGamesVirtualDeckRows().then(function () {
      try {
        var browser = self._cardFileBrowser;
        var options = browser && browser.options ? browser.options : {};
        if (options.collectionDataKind !== "card-game-virtual-decks") return true;
        var target = self.getCardGamesVirtualDeckTargetForId(manifestId);
        if (!target || !target.collection_title) return true;
        var route = document.createElement("div");
        route.setAttribute("data-card-games-decks-game", target.collection_title);
        self.renderCardGamesVirtualDecksGallery(browser, route, "Decks");
      } catch (_) { }
      return true;
    });
  },

  getVirtualDeckNameTextElement: function (manifestId) {
    var root = document.getElementById("collection-workspace") || document;
    var nodes = root.querySelectorAll ? root.querySelectorAll("[data-virtual-deck-name-text]") : [];
    for (var i = 0; i < nodes.length; i++) {
      if (String(nodes[i].getAttribute("data-virtual-folder-id") || "") === String(manifestId || "")) return nodes[i];
    }
    return null;
  },

  selectEditableText: function (element) {
    if (!element || !window.getSelection || !document.createRange) return;
    var range = document.createRange();
    range.selectNodeContents(element);
    var selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
  },

  commitVirtualDeckRename: function (manifestId, currentName, nextName, textEl) {
    var store = this.getVirtualFolderStore();
    if (!store || typeof store.fetchManifest !== "function" || typeof store.saveManifestRemote !== "function") return Promise.resolve(false);
    currentName = String(currentName || "").trim() || "Deck";
    nextName = String(nextName || "").trim();
    if (!nextName) {
      if (textEl) textEl.textContent = currentName;
      try { if (window.Cinter && window.Cinter.UpdateStatus) window.Cinter.UpdateStatus("Deck name was not changed."); } catch (_) { }
      return Promise.resolve(false);
    }
    if (nextName === currentName) {
      if (textEl) textEl.textContent = currentName;
      return Promise.resolve(false);
    }
    var self = this;
    return store.fetchManifest(manifestId).then(function (manifest) {
      if (!manifest || !manifest.id) throw new Error("manifest not found");
      manifest.name = nextName;
      manifest.metadata = manifest.metadata || {};
      manifest.metadata.modified = new Date().toISOString();
      return store.saveManifestRemote(manifestId, manifest);
    }).then(function () {
      return self.refreshVirtualDeckSurfaces(manifestId).then(function () {
        try { if (window.Cinter && window.Cinter.UpdateStatus) window.Cinter.UpdateStatus("Renamed deck to " + nextName + "."); } catch (_) { }
        return true;
      });
    }).catch(function (error) {
      console.warn("[Collection.Virtual] deck rename failed", manifestId, error);
      if (textEl) textEl.textContent = currentName;
      try { if (window.Cinter && window.Cinter.UpdateStatus) window.Cinter.UpdateStatus("Could not rename deck " + currentName + "."); } catch (_) { }
      return false;
    });
  },

  renameVirtualDeck: function (manifestId, deckName) {
    var textEl = this.getVirtualDeckNameTextElement(manifestId);
    if (!textEl) return Promise.resolve(false);
    var currentName = String(deckName || textEl.textContent || "").trim() || "Deck";
    var self = this;
    var finished = false;

    var finish = function (commit) {
      if (finished) return;
      finished = true;
      var nextName = String(textEl.textContent || "").replace(/\s+/g, " ").trim();
      textEl.removeEventListener("blur", onBlur);
      textEl.removeEventListener("keydown", onKeyDown);
      textEl.removeAttribute("contenteditable");
      textEl.removeAttribute("data-virtual-deck-rename-input");
      textEl.removeAttribute("aria-label");
      if (!commit) {
        textEl.textContent = currentName;
        return;
      }
      self.commitVirtualDeckRename(manifestId, currentName, nextName, textEl);
    };

    var onBlur = function () {
      finish(true);
    };

    var onKeyDown = function (event) {
      if (!event) return;
      if (event.key === "Enter" || event.key === "Return") {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        finish(true);
      } else if (event.key === "Escape") {
        try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
        finish(false);
      }
    };

    textEl.textContent = currentName;
    textEl.setAttribute("contenteditable", "true");
    textEl.setAttribute("data-virtual-deck-rename-input", "");
    textEl.setAttribute("aria-label", "Deck name");
    textEl.addEventListener("blur", onBlur);
    textEl.addEventListener("keydown", onKeyDown);
    try {
      textEl.focus();
      this.selectEditableText(textEl);
    } catch (_) { }
    return Promise.resolve(true);
  },

  deleteVirtualDeck: function (manifestId, deckName) {
    var store = this.getVirtualFolderStore();
    if (!store || typeof store.deleteManifestRemote !== "function") return Promise.resolve(false);
    var target = typeof this.getCardGamesVirtualDeckTargetForId === "function" ? this.getCardGamesVirtualDeckTargetForId(manifestId) : null;
    var collectionName = target && target.collection_title ? (target.collection_title + " Card Game Collection") : "Card Game Collection";
    var message = "Delete deck \"" + deckName + "\"? Cards in the " + collectionName + " will not be removed.";
    if (!window.confirm(message)) return Promise.resolve(false);
    var self = this;
    return store.deleteManifestRemote(manifestId).then(function (payload) {
      if (!payload || !payload.ok) throw new Error("delete failed");
      return self.refreshVirtualDeckSurfaces(manifestId).then(function () {
        try { if (window.Cinter && window.Cinter.UpdateStatus) window.Cinter.UpdateStatus("Deleted deck " + deckName + "."); } catch (_) { }
        return true;
      });
    }).catch(function (error) {
      console.warn("[Collection.Virtual] deck delete failed", manifestId, error);
      try { if (window.Cinter && window.Cinter.UpdateStatus) window.Cinter.UpdateStatus("Could not delete deck " + deckName + "."); } catch (_) { }
      return false;
    });
  },

  countVirtualFolderCards: function (cards) {
    cards = Array.isArray(cards) ? cards : [];
    var total = 0;
    for (var i = 0; i < cards.length; i++) {
      var count = Number(cards[i] && cards[i].count);
      total += isFinite(count) && count > 0 ? count : 1;
    }
    return total;
  },

  renderCardGamesVirtualDeckRows: function () {
    var store = this.getVirtualFolderStore();
    this.decorateCardGamesVirtualCollectionRows();
    if (!store) return Promise.resolve(false);
    var targets = this.getCardGamesVirtualCollectionTargets();
    var byGame = {};
    for (var t = 0; t < targets.length; t++) byGame[targets[t].title] = [];

    var listPromise = typeof store.listManifestsRemote === "function"
      ? store.listManifestsRemote()
      : Promise.resolve(store.listManifests ? store.listManifests() : []);

    var self = this;
    return listPromise.then(function (manifests) {
      manifests = manifests || [];
      var deckLoads = [];
      for (var i = 0; i < manifests.length; i++) {
        var manifest = manifests[i];
        var id = String((manifest && manifest.id) || manifest || "");
        var target = self.getCardGamesVirtualDeckTargetForId(id);
        if (!target) continue;
        if (manifest && manifest.id) {
          byGame[target.collection_title].push({
            id: id,
            name: String(manifest.name || target.title || id.split("/").pop()),
            count: self.countVirtualFolderCards(manifest.cards)
          });
        } else if (store && typeof store.fetchManifest === "function") {
          deckLoads.push(store.fetchManifest(id).then(function (loaded) {
            var loadedTarget = self.getCardGamesVirtualDeckTargetForId(loaded && loaded.id);
            if (!loadedTarget) return;
            byGame[loadedTarget.collection_title].push({
              id: loaded.id,
              name: String(loaded.name || loadedTarget.title || loaded.id.split("/").pop()),
              count: self.countVirtualFolderCards(loaded.cards)
            });
          }).catch(function () { }));
        }
      }
      if (deckLoads.length) {
        return Promise.all(deckLoads).then(function () {
          self.decorateCardGamesVirtualCollectionRows();
          for (var t = 0; t < targets.length; t++) {
            self.renderCardGamesDeckRowsForTarget(targets[t], byGame[targets[t].title] || []);
          }
          self.scheduleSidebarStateRestore();
          return true;
        });
      }
      self.decorateCardGamesVirtualCollectionRows();
      for (var t = 0; t < targets.length; t++) {
        self.renderCardGamesDeckRowsForTarget(targets[t], byGame[targets[t].title] || []);
      }
      self.scheduleSidebarStateRestore();
      return true;
    }).catch(function (error) {
      console.warn("[Collection.Virtual] deck sidebar refresh failed", error);
      return false;
    });
  },


  // ============================================================
  //  Steam Overlay Sidebar Commands
  // ============================================================

  getSteamSurfaceMode: function () {
    try {
      var saved = window.localStorage ? window.localStorage.getItem("collection.steam.surfaceMode") : "";
      if (saved === "window" || saved === "overlay") return saved;
    } catch (_) { }
    return "overlay";
  },

  setSteamSurfaceMode: function (mode) {
    var next = (String(mode || "").toLowerCase() === "window") ? "window" : "overlay";
    try {
      if (window.localStorage) window.localStorage.setItem("collection.steam.surfaceMode", next);
    } catch (_) { }
    this.updateSteamOverlayModeIndicators();
    return next;
  },

  toggleSteamSurfaceMode: function () {
    var current = this.getSteamSurfaceMode();
    return this.setSteamSurfaceMode(current === "overlay" ? "window" : "overlay");
  },

  requestSteamOverlayAttachForTesting: function () {
    if (!window.CinterBridge || typeof window.CinterBridge.request !== "function") {
      this.updateSteamOverlayStatus("Steam bridge is not available; cannot relaunch through Steam for overlay testing.", "error");
      return;
    }

    this.updateSteamOverlayStatus("Checking whether the Steam Overlay is attached…", "loading");
    window.CinterBridge.request("cinter.command", { command: "/steam/overlay/status" }, {
      timeoutMs: 15000,
      acceptedTimeoutMs: 15000
    }).then((response) => {
      var result = this.normalizeSteamCommandResult(response);
      if (result && result.overlayEnabled === true) {
        this.updateSteamOverlayStatus("Steam Overlay is already attached. Overlay mode is active.", "success");
        return;
      }

      this.updateSteamOverlayStatus("Overlay is not attached. Relaunching through Steam for overlay testing…", "warning");
      return window.CinterBridge.request("cinter.command", { command: "/steam/overlay/relaunch" }, {
        timeoutMs: 15000,
        acceptedTimeoutMs: 15000
      }).then((relaunchResponse) => {
        var relaunch = this.normalizeSteamCommandResult(relaunchResponse);
        if (relaunch && relaunch.ok !== false && relaunch.relaunching) {
          this.updateSteamOverlayStatus("Relaunching through Steam now. This copy will quit so the overlay can hook the next copy.", "warning");
        } else {
          var error = relaunch && (relaunch.error || relaunch.reason) ? String(relaunch.error || relaunch.reason) : "Steam relaunch command failed.";
          this.updateSteamOverlayStatus("Could not relaunch through Steam: " + error, "error");
        }
      });
    }).catch((err) => {
      var message = err && err.message ? err.message : String(err || "Steam overlay attach check failed");
      this.updateSteamOverlayStatus("Steam Overlay attach check failed: " + message, "error");
      try { console.warn("[Collection.Steam] overlay attach failed", err); } catch (_) { }
    });
  },

  selectSteamSurfaceMode: function (mode) {
    var next = (String(mode || "").toLowerCase() === "window") ? "window" : "overlay";
    this.setSteamSurfaceMode(next);
    this.updateSteamOverlayStatus("Steam actions mode: " + (next === "window" ? "Window" : "Overlay") + ".", "info");
    if (next === "overlay") {
      this.requestSteamOverlayAttachForTesting();
    }
    return next;
  },

  getSteamSurfaceCommandPrefix: function () {
    return this.getSteamSurfaceMode() === "window" ? "/steam/window" : "/steam/overlay";
  },

  updateSteamOverlayModeIndicators: function () {
    var mode = this.getSteamSurfaceMode();
    var menu = document.getElementById("collection-steam-overlay-menu");
    if (!menu || !menu.querySelectorAll) return;
    var labels = menu.querySelectorAll("[data-steam-surface-mode-label]");
    for (var i = 0; i < labels.length; i++) {
      labels[i].textContent = mode === "window" ? "Window" : "Overlay";
    }
    var hints = menu.querySelectorAll("[data-steam-surface-mode-hint]");
    for (var h = 0; h < hints.length; h++) {
      hints[h].textContent = mode === "window"
        ? "Disconnected Steam client/window"
        : "In-game Steam Overlay";
    }
  },

  getAutomationMenuItems: function () {
    // Update DLC Artwork is the single front-door batch for the generated DLC
    // artwork/cards.  It plans Pack cards and MOD/DLC cards together so the
    // whole 54-card refresh can be validated before any render/save execution.
    return [
      { label: "Update DLC Artwork", info: "Pick a batch spreadsheet; update 13 Pack cards plus 41 MOD/DLC cards", automation: "update-dlc-artwork" },
      { label: "Batch Create Cards", info: "Pick a spreadsheet; create AI Control and Experience cards from standard batch rows", automation: "batch-create-cards" },
      { label: "Run Identifire Automation", info: "Registry image detection/recognition metrics run", automation: "identifire-automation" },
      { label: "Run Cinter Automation", info: "Exercise every visible Assistant through model, RAG, routing, and response checks", automation: "cinter-automation" }
    ];
  },

  getSteamOverlayMenuItems: function () {
    // The menu displays one action list. The top toggle controls whether those
    // actions use /steam/overlay/... or /steam/window/... when invoked.
    return [
      { label: "Status", info: "Check Steam API and overlay availability", action: "status" },
      { label: "Mods", info: "Open the app community/discussions destination", action: "mods" },
      { label: "Packs", info: "Open the app store/DLC/packs destination", action: "packs" },
      { label: "Workshop", info: "Open the app Workshop destination", action: "workshop" },
      { label: "Trading Cards", info: "Open the Steam badges/trading cards destination", action: "trading-cards" },
      { label: "Friends", info: "Open Steam Friends", action: "friends" },
      { label: "Chat", info: "Open Steam Chat/Friends", action: "chat" },
      { label: "Community", info: "Open Steam Community", action: "community" },
      { label: "Achievements", info: "Open achievements", action: "achievements" },
      { label: "Settings", info: "Open Steam settings", action: "settings" }
    ];
  },

  buildSteamSurfaceCommand: function (action) {
    var clean = String(action || "status").replace(/^\/+/, "");
    return this.getSteamSurfaceCommandPrefix() + "/" + clean;
  },

  ensureSteamOverlayMenu: function () {
    if (!window.CinterBridge?.isSteamHost?.()) return null;
    var menu = document.getElementById("collection-steam-overlay-menu");
    if (menu) {
      this.updateSteamOverlayModeIndicators();
      return menu;
    }

    var automationItems = this.getAutomationMenuItems();
    var items = this.getSteamOverlayMenuItems();
    var collectionRoot = document.getElementById("collection-workspace");
    var debugLabel = collectionRoot ? collectionRoot.getAttribute("data-collection-debug-label") : "";
    var ifplayerAllLabel = collectionRoot ? collectionRoot.getAttribute("data-collection-debug-ifplayer-all-label") : "";
    var ifplayerAllInfo = collectionRoot ? collectionRoot.getAttribute("data-collection-debug-ifplayer-all-info") : "";
    if (!debugLabel || !ifplayerAllLabel || !ifplayerAllInfo) {
      throw new Error("Collection Debug presentation strings are missing");
    }
    menu = document.createElement("div");
    menu.id = "collection-steam-overlay-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Steam Actions");
    menu.style.display = "none";
    menu.style.position = "fixed";
    menu.style.zIndex = "9000";
    menu.style.minWidth = "260px";
    menu.style.maxWidth = "340px";
    menu.style.background = "#2a2a3e";
    menu.style.borderRadius = "8px";
    menu.style.boxShadow = "0 4px 16px rgba(0,0,0,0.5)";
    menu.style.padding = "4px 0";
    menu.style.overflowY = "auto";

    var controllerThis = this;

    var modeButton = document.createElement("button");
    modeButton.type = "button";
    modeButton.setAttribute("role", "menuitemcheckbox");
    modeButton.setAttribute("aria-label", "Toggle Steam surface mode");
    modeButton.style.display = "block";
    modeButton.style.width = "100%";
    modeButton.style.padding = "10px 16px";
    modeButton.style.border = "0";
    modeButton.style.borderBottom = "1px solid rgba(255,255,255,0.28)";
    modeButton.style.background = "rgba(255,255,255,0.08)";
    modeButton.style.color = "white";
    modeButton.style.textAlign = "left";
    modeButton.style.font = "inherit";
    modeButton.style.cursor = "pointer";

    var modeTitle = document.createElement("span");
    modeTitle.style.display = "block";
    modeTitle.style.fontWeight = "700";
    modeTitle.appendChild(document.createTextNode("Mode: "));
    var modeLabel = document.createElement("span");
    modeLabel.setAttribute("data-steam-surface-mode-label", "");
    modeTitle.appendChild(modeLabel);
    modeButton.appendChild(modeTitle);

    var modeHint = document.createElement("span");
    modeHint.setAttribute("data-steam-surface-mode-hint", "");
    modeHint.style.display = "block";
    modeHint.style.fontSize = "12px";
    modeHint.style.color = "rgba(255,255,255,0.62)";
    modeHint.style.marginTop = "2px";
    modeButton.appendChild(modeHint);

    modeButton.addEventListener("click", function (event) {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      var current = controllerThis.getSteamSurfaceMode();
      controllerThis.selectSteamSurfaceMode(current === "overlay" ? "window" : "overlay");
      return false;
    });
    menu.appendChild(modeButton);

    var automationHeader = document.createElement("div");
    automationHeader.textContent = "Automation";
    automationHeader.style.padding = "8px 16px 5px";
    automationHeader.style.borderBottom = "1px solid rgba(255,255,255,0.16)";
    automationHeader.style.color = "rgba(255,255,255,0.68)";
    automationHeader.style.fontSize = "11px";
    automationHeader.style.fontWeight = "700";
    automationHeader.style.letterSpacing = "0.06em";
    automationHeader.style.textTransform = "uppercase";
    menu.appendChild(automationHeader);

    for (var ai = 0; ai < automationItems.length; ai++) {
      var autoDef = automationItems[ai];
      var autoBtn = document.createElement("button");
      autoBtn.type = "button";
      autoBtn.setAttribute("role", "menuitem");
      autoBtn.setAttribute("data-collection-automation-action", autoDef.automation);
      autoBtn.style.display = "block";
      autoBtn.style.width = "100%";
      autoBtn.style.padding = "9px 16px";
      autoBtn.style.border = "0";
      autoBtn.style.borderBottom = ai === automationItems.length - 1 ? "0" : "1px solid rgba(255,255,255,0.16)";
      autoBtn.style.background = "transparent";
      autoBtn.style.color = "white";
      autoBtn.style.textAlign = "left";
      autoBtn.style.font = "inherit";
      autoBtn.style.cursor = "pointer";

      var autoTitleSpan = document.createElement("span");
      autoTitleSpan.textContent = autoDef.label;
      autoTitleSpan.style.display = "block";
      autoBtn.appendChild(autoTitleSpan);

      if (autoDef.info) {
        var autoInfoSpan = document.createElement("span");
        autoInfoSpan.textContent = autoDef.info;
        autoInfoSpan.style.display = "block";
        autoInfoSpan.style.fontSize = "12px";
        autoInfoSpan.style.color = "rgba(255,255,255,0.55)";
        autoInfoSpan.style.marginTop = "2px";
        autoBtn.appendChild(autoInfoSpan);
      }

      (function (itemDef) {
        autoBtn.addEventListener("click", function (event) {
          try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
          menu.style.display = "none";
          controllerThis.callAutomationMenuAction(itemDef.automation, itemDef.label);
          return false;
        });
      })(autoDef);

      menu.appendChild(autoBtn);
    }

    var debugDivider = document.createElement("div");
    debugDivider.textContent = debugLabel;
    debugDivider.style.marginTop = "4px";
    debugDivider.style.padding = "8px 16px 5px";
    debugDivider.style.borderTop = "1px solid rgba(255,255,255,0.28)";
    debugDivider.style.borderBottom = "1px solid rgba(255,255,255,0.16)";
    debugDivider.style.color = "rgba(255,255,255,0.68)";
    debugDivider.style.fontSize = "11px";
    debugDivider.style.fontWeight = "700";
    debugDivider.style.letterSpacing = "0.06em";
    debugDivider.style.textTransform = "uppercase";
    menu.appendChild(debugDivider);

    var ifplayerButton = document.createElement("button");
    ifplayerButton.type = "button";
    ifplayerButton.setAttribute("role", "menuitem");
    ifplayerButton.setAttribute("data-collection-debug-ifplayer-all", "");
    ifplayerButton.style.display = "block";
    ifplayerButton.style.width = "100%";
    ifplayerButton.style.padding = "9px 16px";
    ifplayerButton.style.border = "0";
    ifplayerButton.style.background = "transparent";
    ifplayerButton.style.color = "white";
    ifplayerButton.style.textAlign = "left";
    ifplayerButton.style.font = "inherit";
    ifplayerButton.style.cursor = "pointer";

    var ifplayerTitle = document.createElement("span");
    ifplayerTitle.textContent = ifplayerAllLabel;
    ifplayerTitle.style.display = "block";
    ifplayerButton.appendChild(ifplayerTitle);

    var ifplayerInfo = document.createElement("span");
    ifplayerInfo.textContent = ifplayerAllInfo;
    ifplayerInfo.style.display = "block";
    ifplayerInfo.style.fontSize = "12px";
    ifplayerInfo.style.color = "rgba(255,255,255,0.55)";
    ifplayerInfo.style.marginTop = "2px";
    ifplayerButton.appendChild(ifplayerInfo);

    ifplayerButton.addEventListener("click", function (event) {
      try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
      menu.style.display = "none";
      if (!window.CCollectionDebugMenu || typeof window.CCollectionDebugMenu.LaunchIFPlayerAll !== "function") {
        console.error("[Collection.Debug] IFPlayer launcher is unavailable");
        return false;
      }
      window.CCollectionDebugMenu.LaunchIFPlayerAll(window.Cinter).catch(function (error) {
        console.error("[Collection.Debug] IFPlayer launch failed", error);
        if (window.Cinter && typeof window.Cinter.UpdateStatusBar === "function") {
          window.Cinter.UpdateStatusBar("IFPlayer launch failed: " + String(error && error.message || error), {
            state: "error",
            origin: "Collection.Debug"
          });
        }
      });
      return false;
    });
    menu.appendChild(ifplayerButton);

    var steamDivider = document.createElement("div");
    steamDivider.textContent = "Steam";
    steamDivider.style.marginTop = "4px";
    steamDivider.style.padding = "8px 16px 5px";
    steamDivider.style.borderTop = "1px solid rgba(255,255,255,0.28)";
    steamDivider.style.borderBottom = "1px solid rgba(255,255,255,0.16)";
    steamDivider.style.color = "rgba(255,255,255,0.68)";
    steamDivider.style.fontSize = "11px";
    steamDivider.style.fontWeight = "700";
    steamDivider.style.letterSpacing = "0.06em";
    steamDivider.style.textTransform = "uppercase";
    menu.appendChild(steamDivider);

    for (var i = 0; i < items.length; i++) {
      var def = items[i];
      var btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "menuitem");
      btn.setAttribute("data-steam-surface-action", def.action);
      btn.style.display = "block";
      btn.style.width = "100%";
      btn.style.padding = "9px 16px";
      btn.style.border = "0";
      btn.style.borderBottom = i === items.length - 1 ? "0" : "1px solid rgba(255,255,255,0.16)";
      btn.style.background = "transparent";
      btn.style.color = "white";
      btn.style.textAlign = "left";
      btn.style.font = "inherit";
      btn.style.cursor = "pointer";

      var titleSpan = document.createElement("span");
      titleSpan.textContent = def.label;
      titleSpan.style.display = "block";
      btn.appendChild(titleSpan);

      if (def.info) {
        var infoSpan = document.createElement("span");
        infoSpan.textContent = def.info;
        infoSpan.style.display = "block";
        infoSpan.style.fontSize = "12px";
        infoSpan.style.color = "rgba(255,255,255,0.55)";
        infoSpan.style.marginTop = "2px";
        btn.appendChild(infoSpan);
      }

      (function (itemDef) {
        btn.addEventListener("click", function (event) {
          try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
          menu.style.display = "none";
          controllerThis.callSteamSurfaceAction(itemDef.action, itemDef.label);
          return false;
        });
      })(def);

      menu.appendChild(btn);
    }

    document.body.appendChild(menu);
    this.updateSteamOverlayModeIndicators();

    if (!this._steamOverlayMenuClickBound) {
      this._steamOverlayMenuClickBound = true;
      document.addEventListener("click", function (event) {
        if (!event || !event.target) return;
        var currentMenu = document.getElementById("collection-steam-overlay-menu");
        if (!currentMenu) return;
        if (currentMenu.contains(event.target)) return;
        var trigger = event.target.closest ? event.target.closest("[data-collection-steam-overlay-menu-trigger]") : null;
        if (trigger) return;
        currentMenu.style.display = "none";
      }, true);

      window.addEventListener("resize", function () {
        var currentMenu = document.getElementById("collection-steam-overlay-menu");
        if (currentMenu) currentMenu.style.display = "none";
      });
    }

    return menu;
  },

  showSteamOverlayMenu: function (triggerEl) {
    var menu = this.ensureSteamOverlayMenu();
    if (!menu || !triggerEl || !triggerEl.getBoundingClientRect) return menu;

    // Use fixed positioning and clamp to the viewport. The previous absolute
    // positioning could place the menu above the top edge when the header button
    // was close to the top of the window.
    menu.style.display = "block";
    menu.style.visibility = "hidden";
    menu.style.left = "0px";
    menu.style.top = "0px";
    menu.style.maxHeight = Math.max(180, (window.innerHeight || 600) - 16) + "px";

    var rect = triggerEl.getBoundingClientRect();
    var width = menu.offsetWidth || 260;
    var height = menu.offsetHeight || 320;
    var viewportW = window.innerWidth || document.documentElement.clientWidth || 800;
    var viewportH = window.innerHeight || document.documentElement.clientHeight || 600;

    var left = rect.right - width;
    if (left < 8) left = 8;
    if (left + width > viewportW - 8) left = Math.max(8, viewportW - width - 8);

    var top = rect.bottom + 6;
    if (top + height > viewportH - 8) {
      top = Math.max(8, viewportH - height - 8);
    }
    if (top < 8) top = 8;

    menu.style.left = left + "px";
    menu.style.top = top + "px";
    menu.style.visibility = "visible";
    return menu;
  },

  updateSteamOverlayStatus: function (message, state) {
    try {
      if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") {
        this.gCinter.UpdateStatusBar(message, { origin: "Collection.Steam", state: state || "info" });
        return;
      }
      if (window.Cinter && typeof window.Cinter.UpdateStatusBar === "function") {
        window.Cinter.UpdateStatusBar(message, { origin: "Collection.Steam", state: state || "info" });
        return;
      }
      if (window.Cinter && typeof window.Cinter.UpdateStatus === "function") {
        window.Cinter.UpdateStatus(message);
      }
    } catch (_) { }
  },

  getSteamOverlayCommandForRow: function (sectionKey, folderName) {
    var section = String(sectionKey || "").toLowerCase().trim();
    if (section !== "steam" && section !== "steam stuff") return "";

    var folderKey = String(folderName || "").trim().toLowerCase().replace(/_/g, "-").replace(/\s+/g, "-");
    if (folderKey === "mods") return this.buildSteamSurfaceCommand("mods");
    if (folderKey === "packs") return this.buildSteamSurfaceCommand("packs");
    if (folderKey === "workshop" || folderKey === "workshops") return this.buildSteamSurfaceCommand("workshop");
    if (folderKey === "trading-cards" || folderKey === "trading") return this.buildSteamSurfaceCommand("trading-cards");
    return "";
  },

  normalizeSteamCommandResult: function (response) {
    var envelope = response || {};
    var result = envelope && envelope.result && typeof envelope.result === "object" ? envelope.result : envelope;
    if (result && result.result && typeof result.result === "object" && result.ok === undefined) result = result.result;
    return result || {};
  },

  callSteamOverlayCommand: function (command, label) {
    if (!command || !window.CinterBridge?.isSteamHost?.()) return false;

    var displayLabel = String(label || command || "Steam").trim() || "Steam";
    if (!window.CinterBridge || typeof window.CinterBridge.request !== "function") {
      this.updateSteamOverlayStatus("Steam bridge is not available for " + displayLabel + ".", "error");
      return true;
    }

    var mode = command.indexOf("/steam/window") === 0 ? "Window" : "Overlay";
    this.updateSteamOverlayStatus("Opening Steam " + mode + " " + displayLabel + "…", "loading");

    window.CinterBridge.request("cinter.command", { command: command }, {
      timeoutMs: 15000,
      acceptedTimeoutMs: 15000
    }).then((response) => {
      var result = this.normalizeSteamCommandResult(response);
      var ok = !!(result && result.ok !== false && !result.timeout);
      var steamName = result && (result.steamName || result.steam_name) ? String(result.steamName || result.steam_name) : "";
      var enabled = result && result.overlayEnabled !== undefined ? (" overlay=" + String(result.overlayEnabled)) : "";
      var surface = result && result.surface ? String(result.surface) : (command.indexOf("/steam/window") === 0 ? "window" : "overlay");
      var detail = "";
      if (result && result.error) detail = " — " + String(result.error);
      else if (result && result.reason) detail = " — " + String(result.reason);
      var nameSuffix = steamName ? (" as " + steamName) : "";
      var statusIsDiagnostic = String(displayLabel).toLowerCase() === "status";
      var verb = ok ? (statusIsDiagnostic ? "Steam status" : "Opened") : "Steam command failed for";
      this.updateSteamOverlayStatus(verb + " " + surface + " " + displayLabel + nameSuffix + enabled + detail + ".", ok ? (statusIsDiagnostic && result.overlayEnabled === false ? "warning" : "success") : "error");
      try { console.log("[Collection.Steam]", displayLabel, { command: command, response: response, result: result }); } catch (_) { }
    }).catch((err) => {
      var message = err && err.message ? err.message : String(err || "Steam bridge command failed");
      this.updateSteamOverlayStatus("Steam " + displayLabel + " failed: " + message, "error");
      try { console.warn("[Collection.Steam] command failed", { label: displayLabel, command: command, error: err }); } catch (_) { }
    });

    return true;
  },

  callSteamSurfaceAction: function (action, label) {
    return this.callSteamOverlayCommand(this.buildSteamSurfaceCommand(action), label || action);
  },

  callAutomationMenuAction: function (automationKind, label) {
    var kind = String(automationKind || "").trim();
    var displayLabel = String(label || kind || "Automation").trim() || "Automation";
    if (!kind) {
      this.updateSteamOverlayStatus("Automation action is missing a kind.", "error");
      return false;
    }
    if (!window.CollectionAutomationRunner || typeof window.CollectionAutomationRunner.run !== "function") {
      this.updateSteamOverlayStatus("Automation runner is not loaded for " + displayLabel + ".", "error");
      try { console.warn("[Collection.Automation] runner missing", { kind: kind, label: displayLabel }); } catch (_) { }
      return false;
    }
    this.updateSteamOverlayStatus("Starting " + displayLabel + "…", "loading");
    return window.CollectionAutomationRunner.run(kind, { label: displayLabel });
  },

  callSteamOverlayMenuCommand: function (sectionKey, folderName) {
    var command = this.getSteamOverlayCommandForRow(sectionKey, folderName);
    if (!command) return false;
    var label = String(folderName || "Steam").trim() || "Steam";
    return this.callSteamOverlayCommand(command, label);
  },

  // ============================================================
  //  Sidebar Click Routing
  // ============================================================

  // Routes sidebar folder clicks to the correct gallery scope.
  bindCollectionSectionRouting: function (cardFileBrowser) {
    var root = document.getElementById("collection-workspace") || document;
    if (!root || !root.addEventListener) return;
    this._cardFileBrowser = cardFileBrowser || this._cardFileBrowser || null;

    this.initializeStoryPackCategoryDisclosure(root);

    if (root.__collectionSectionRoutingBound) return;
    root.__collectionSectionRoutingBound = true;

    var controllerThis = this;
    root.addEventListener("click", function (event) {
      var cardFileBrowser = controllerThis._cardFileBrowser;
      if (!event || !event.target) return;
      if (event.target.closest && event.target.closest("[data-virtual-deck-rename-input]")) return;
      var folderBtn = event.target.closest('[data-collection-card-folder]');
      if (!folderBtn) return;

      var sectionKey = folderBtn.getAttribute ? folderBtn.getAttribute("data-collection-card-section") : "";
      var folderName = folderBtn.getAttribute ? folderBtn.getAttribute("data-collection-card-folder") : "";

      // Keep the selected navigation route current while the workspace is
      // active.  The same route is captured again during teardown, but doing
      // this here also covers switches that occur immediately after a click.
      try {
        controllerThis._sidebarState = controllerThis._sidebarState || { selected: null, expanded: {}, scrollTop: 0 };
        controllerThis._sidebarState.selected = controllerThis.getSidebarRowStateKey(folderBtn);
        var parentPanel = folderBtn.closest ? folderBtn.closest("details[data-section-key]") : null;
        while (parentPanel) {
          var parentKey = controllerThis.getSidebarRowStateKey(parentPanel);
          if (parentKey) controllerThis._sidebarState.expanded[parentKey] = true;
          parentPanel = parentPanel.parentElement && parentPanel.parentElement.closest
            ? parentPanel.parentElement.closest("details[data-section-key]")
            : null;
        }
        var collectionWorkspace = controllerThis.workspaceOwner || (controllerThis.gCinter && controllerThis.gCinter.gWorkspaces
          ? controllerThis.gCinter.gWorkspaces.Collection
          : null);
        if (collectionWorkspace && typeof collectionWorkspace.invalidateCollectionRestore === "function") {
          collectionWorkspace.invalidateCollectionRestore();
        }
      } catch (_) { }

      controllerThis.beginGalleryRoute(cardFileBrowser);

      try { console.log("[Collection.Sidebar] Sidebar folder clicked:", { sectionKey: sectionKey, folder: folderName }); } catch (_) { }

      if (sectionKey && folderName && cardFileBrowser) {
        var cardGameMenuTrigger = event && event.target && event.target.closest ? event.target.closest("[data-card-game-menu-trigger]") : null;
        if (cardGameMenuTrigger) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.openCardGameActionMenu(cardGameMenuTrigger);
          return;
        }

        var deckMenuTrigger = event && event.target && event.target.closest ? event.target.closest("[data-virtual-deck-menu-trigger]") : null;
        if (deckMenuTrigger) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.openVirtualDeckActionMenu(deckMenuTrigger);
          return;
        }

        // Sidebar rows are browsing/filter rows. Steam overlay actions now live
        // only in the explicit temporary Steam menu, so clicking Mods/Packs/
        // Workshop/Trading Cards returns to the normal /gallery directory flow.

        var options = cardFileBrowser.options || {};
        if (String(sectionKey || '').toLowerCase() === 'packs' && (folderName === 'Content' || folderName === 'Stories')) {
          event.preventDefault();
          event.stopImmediatePropagation();
          controllerThis.renderPublishedPacks(cardFileBrowser, folderName);
          return;
        }
        if (String(sectionKey || "").toLowerCase() === "stories" && controllerThis.normalizeStoryCatalogKey(folderName) === "library") {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.renderStoryPackGallery(cardFileBrowser, "All");
          return;
        }
        if (String(sectionKey || "").toLowerCase() === "stories" && controllerThis.normalizeStoryCatalogKey(folderName) === "my-stories") {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.renderStoriesOverviewGallery(cardFileBrowser);
          return;
        }
        if (String(sectionKey || "").toLowerCase() === "stories" && controllerThis.isStoryPackCatalogRow(folderName)) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          if (controllerThis.normalizeStoryCatalogKey(folderName) === "story-packs") {
            controllerThis.toggleStoryPackCategoryDisclosure(folderBtn);
          }
          controllerThis.renderStoryPackGallery(cardFileBrowser, folderName);
          return;
        }
        if (String(sectionKey || "").toLowerCase() === "stories" && controllerThis.isOwnedStoryRow(folderName)) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.renderStoryGallery(cardFileBrowser, folderName);
          return;
        }
        if ((String(sectionKey || "").toLowerCase() === "steam" || String(sectionKey || "").toLowerCase() === "steam stuff" || String(sectionKey || "").toLowerCase() === "packs") && controllerThis.isSteamPackRow(folderName)) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.renderPackSectionGallery(cardFileBrowser, folderName);
          return;
        }
        if (String(sectionKey || "").toLowerCase() === "conversations" && folderBtn && folderBtn.getAttribute("data-assistant-row")) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.renderAssistantGallery(cardFileBrowser, folderName);
          return;
        }
        if (controllerThis.isCardGamesVirtualDecksFolderRow(sectionKey, folderName, folderBtn)) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.renderCardGamesVirtualDecksGallery(cardFileBrowser, folderBtn, folderName);
          return;
        }
        if (String(sectionKey || "").toLowerCase() === "collections" && String(folderName || "").toLowerCase() === "card games") {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          if (typeof cardFileBrowser.renderItems === "function") cardFileBrowser.renderItems([], "Card Games");
          if (typeof cardFileBrowser.setGalleryBreadcrumb === "function") cardFileBrowser.setGalleryBreadcrumb("Collections • Card Games");
          return;
        }
        if (controllerThis.isCardGamesVirtualDeckRow(sectionKey, folderName, folderBtn)) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.renderCardGamesVirtualDeck(cardFileBrowser, folderBtn, folderName);
          return;
        }
        if (controllerThis.isCardGamesVirtualCollectionRow(sectionKey, folderName, folderBtn)) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
          else if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          controllerThis.renderCardGamesVirtualCollection(cardFileBrowser, folderName);
          return;
        }
        var contract = controllerThis.getScopeForSidebarRow(sectionKey, folderName, folderBtn);
        if (!contract) return;

        options.scope = contract.scope;
        options.parent = contract.parent || "";
        if (cardFileBrowser.state) cardFileBrowser.state.selectedFolder = contract.folder || null;
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
        else if (event && typeof event.stopPropagation === "function") event.stopPropagation();

        // Some sidebar rows are filter rows, not physical folders.  For those,
        // browse the filtered root so Python can recursively flatten the strict
        // Cards/<userDisplay>(<publisher>)/<TYPE>/<date> tree.
        if (contract.rootBrowse) {
          if (typeof cardFileBrowser.refresh === "function") cardFileBrowser.refresh();
          return;
        }

        if (contract.folder && typeof cardFileBrowser.selectFolder === "function") {
          cardFileBrowser.selectFolder(contract.folder);
        } else if (typeof cardFileBrowser.refresh === "function") {
          cardFileBrowser.refresh();
        }
      }
    }, true);
  },

  getCardGamesVirtualCollectionTarget: function (folderName) {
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

  isCardGamesVirtualCollectionRow: function (sectionKey, folderName, rowEl) {
    var section = String(sectionKey || "").toLowerCase().trim();
    if (section !== "collections focus" && section !== "collections_focus" && section !== "collections") return false;
    var target = this.getCardGamesVirtualCollectionTarget(folderName);
    if (!target) return false;
    var el = rowEl;
    for (var i = 0; el && i < 6; i++) {
      var text = String(el.textContent || "");
      if (text.indexOf("Card Games") !== -1) return true;
      el = el.parentElement;
    }
    return section === "collections" || section === "collections_focus";
  },

  getCardGamesVirtualDeckTargetForId: function (manifestId) {
    var id = String(manifestId || "").trim();
    var match = /^Card Games\/([^/]+)\/Decks\/(.+)$/.exec(id);
    if (!match) return null;
    var target = this.getCardGamesVirtualCollectionTarget(match[1]);
    if (!target) return null;
    return {
      id: id,
      title: match[2],
      game: target.game,
      collection_id: target.id,
      collection_title: target.title
    };
  },

  isCardGamesVirtualDeckRow: function (sectionKey, folderName, rowEl) {
    var section = String(sectionKey || "").toLowerCase().trim();
    if (section !== "collections focus" && section !== "collections_focus" && section !== "collections") return false;
    var manifestId = rowEl && rowEl.getAttribute ? String(rowEl.getAttribute("data-virtual-folder-id") || "").trim() : "";
    return !!this.getCardGamesVirtualDeckTargetForId(manifestId);
  },

  isCardGamesVirtualDecksFolderRow: function (sectionKey, folderName, rowEl) {
    var section = String(sectionKey || "").toLowerCase().trim();
    if (section !== "collections focus" && section !== "collections_focus" && section !== "collections") return false;
    var kind = rowEl && rowEl.getAttribute ? String(rowEl.getAttribute("data-kind") || "").trim() : "";
    if (kind !== "virtual-decks-folder") return false;
    var game = rowEl && rowEl.getAttribute ? String(rowEl.getAttribute("data-card-games-decks-game") || "").trim() : "";
    return !!this.getCardGamesVirtualCollectionTarget(game || folderName);
  },

  renderVirtualFolderManifestGallery: function (cardFileBrowser, manifestId, title, context) {
    if (!cardFileBrowser || !manifestId) return false;
    context = context || {};
    var galleryRouteGeneration = this.beginGalleryRoute(cardFileBrowser);
    var store = window.CinterForgeVirtualFolders;
    if (!store && window.VirtualFolderManifest) {
      store = window.CinterForgeVirtualFolders = new window.VirtualFolderManifest().init();
    }
    var controller = this;
    var renderManifest = function (manifest) {
      if (galleryRouteGeneration !== controller._galleryRouteGeneration) return false;
      manifest = manifest || { id: manifestId, name: title, cards: [] };
      var refs = Array.isArray(manifest.cards) ? manifest.cards : [];
      var items = [];
      for (var i = 0; i < refs.length; i++) {
        var ref = refs[i] || {};
        var snapshot = ref.snapshot || {};
        var uci = String(ref.uci || snapshot.uci || "").trim();
        if (!uci) continue;
        var imageUrl = String(snapshot.card_url || snapshot.image_url || ref.card_url || ref.image_url || "").trim();
        items.push({
          name: uci + ".jpg",
          ext: ".jpg",
          folder: context.folder || title,
          parent: context.parent || "Card Games",
          kind: context.kind || "virtual-reference",
          role: ref.source || "reference",
          scope: "collections",
          uci: uci,
          title: String(snapshot.title || snapshot.card_name || uci),
          displayName: String(snapshot.title || snapshot.card_name || uci),
          image_url: imageUrl,
          card_url: imageUrl,
          virtual_folder_id: manifestId,
          virtual_ref_position: i,
          deck_game: context.game || (context.virtualCollectionTarget && context.virtualCollectionTarget.title) || "",
          publisher_code: ref.publisher_code || "",
          count: ref.count || 1,
          reference: ref
        });
      }
      try {
        cardFileBrowser.options.scope = "collections";
        cardFileBrowser.options.parent = context.parent || "Card Games";
        cardFileBrowser.options.virtualFolderId = manifestId;
        cardFileBrowser.options.collectionDataKind = context.dataKind || "virtual-folder";
        if (context.virtualCollectionTarget) cardFileBrowser.options.virtualCollectionTarget = context.virtualCollectionTarget;
        else delete cardFileBrowser.options.virtualCollectionTarget;
        if (cardFileBrowser.state) cardFileBrowser.state.selectedFolder = title;
      } catch (_) { }
      if (typeof cardFileBrowser.renderItems === "function") cardFileBrowser.renderItems(items, title);
      else if (cardFileBrowser.browser && typeof cardFileBrowser.browser.renderItems === "function") cardFileBrowser.browser.renderItems(items, title);
      controller.setVirtualGalleryBreadcrumb(cardFileBrowser, context, title);
      if (context.kind === "virtual-deck-card") {
        controller.renderVirtualDeckGalleryHeader(cardFileBrowser, manifest, title, context, items[0] || null);
      }
      setTimeout(function () {
        try { controller.loadFirstVirtualCardIfNeeded(items, context); } catch (_) { }
      }, 0);
      return true;
    };
    if (store && typeof store.fetchManifest === "function") {
      store.fetchManifest(manifestId).then(renderManifest).catch(function (error) {
        console.warn("[Collection.Virtual] manifest fetch failed", manifestId, error);
        renderManifest(store.getManifest ? store.getManifest(manifestId) : null);
      });
      return true;
    }
    renderManifest(null);
    return true;
  },

  renderCardGamesVirtualCollection: function (cardFileBrowser, folderName) {
    var target = this.getCardGamesVirtualCollectionTarget(folderName);
    if (!target || !cardFileBrowser) return false;
    return this.renderVirtualFolderManifestGallery(cardFileBrowser, target.id, target.title, {
      folder: target.title,
      parent: "Card Games",
      dataKind: "card-game-virtual-collection",
      virtualCollectionTarget: target
    });
  },

  renderCardGamesVirtualDecksGallery: function (cardFileBrowser, rowEl, fallbackTitle) {
    if (!cardFileBrowser) return false;
    var game = rowEl && rowEl.getAttribute ? String(rowEl.getAttribute("data-card-games-decks-game") || "").trim() : "";
    var target = this.getCardGamesVirtualCollectionTarget(game || fallbackTitle);
    var store = this.getVirtualFolderStore();
    if (!target || !store) return false;

    this.renderVirtualDeckGalleryHeader(cardFileBrowser, null, target.title + " Decks", { game: target.title }, null, true);

    var self = this;
    var renderDecks = function (manifests) {
      manifests = Array.isArray(manifests) ? manifests : [];
      var items = [{
        name: "__deck_import_utility__.jpg",
        ext: ".jpg",
        folder: "Decks",
        parent: "Card Games/" + target.title,
        kind: "virtual-deck-utility",
        role: "deck-import",
        scope: "collections",
        title: "Import Deck",
        displayName: "Import Deck",
        deck_game: target.title,
        deck_card_count: 0
      }];
      var addDeck = function (manifest) {
        manifest = manifest || {};
        var deckTarget = self.getCardGamesVirtualDeckTargetForId(manifest.id);
        if (!deckTarget || deckTarget.collection_title !== target.title) return;
        var refs = Array.isArray(manifest.cards) ? manifest.cards : [];
        var first = refs.length ? (refs[0] || {}) : {};
        var snapshot = first.snapshot || {};
        var imageUrl = String(snapshot.card_url || snapshot.image_url || first.card_url || first.image_url || "").trim();
        var deckName = String(manifest.name || deckTarget.title || "Deck");
        var totalCount = self.countVirtualFolderCards(refs);
        items.push({
          name: deckName + ".jpg",
          ext: ".jpg",
          folder: "Decks",
          parent: "Card Games/" + target.title,
          kind: "virtual-deck",
          role: "deck",
          scope: "collections",
          title: deckName,
          displayName: deckName,
          image_url: imageUrl,
          card_url: imageUrl,
          virtual_folder_id: manifest.id,
          deck_card_count: totalCount,
          deck_game: target.title
        });
      };

      for (var i = 0; i < manifests.length; i++) {
        if (manifests[i] && manifests[i].cards) addDeck(manifests[i]);
      }

      items.sort(function (a, b) {
        if (a && a.kind === "virtual-deck-utility") return -1;
        if (b && b.kind === "virtual-deck-utility") return 1;
        return String(a.title || "").localeCompare(String(b.title || ""));
      });
      try {
        cardFileBrowser.options.scope = "collections";
        cardFileBrowser.options.parent = "Card Games/" + target.title;
        cardFileBrowser.options.collectionDataKind = "card-game-virtual-decks";
        cardFileBrowser.options.virtualCollectionTarget = target;
        if (cardFileBrowser.state) cardFileBrowser.state.selectedFolder = "Decks";
      } catch (_) { }
      if (typeof cardFileBrowser.renderItems === "function") cardFileBrowser.renderItems(items, target.title + " Decks");
      else if (cardFileBrowser.browser && typeof cardFileBrowser.browser.renderItems === "function") cardFileBrowser.browser.renderItems(items, target.title + " Decks");
      self.setVirtualGalleryBreadcrumb(cardFileBrowser, { game: target.title }, target.title + " Decks");
      return true;
    };

    var listPromise = typeof store.listManifestsRemote === "function"
      ? store.listManifestsRemote()
      : Promise.resolve(store.listManifests ? store.listManifests() : []);

    listPromise.then(function (entries) {
      entries = entries || [];
      var loads = [];
      var manifests = [];
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        var id = String((entry && entry.id) || entry || "");
        var deckTarget = self.getCardGamesVirtualDeckTargetForId(id);
        if (!deckTarget || deckTarget.collection_title !== target.title) continue;
        if (entry && entry.cards) {
          manifests.push(entry);
        } else if (typeof store.fetchManifest === "function") {
          loads.push(store.fetchManifest(id).then(function (manifest) {
            if (manifest && manifest.id) manifests.push(manifest);
          }).catch(function () { }));
        }
      }
      if (loads.length) return Promise.all(loads).then(function () { renderDecks(manifests); });
      renderDecks(manifests);
      return null;
    }).catch(function (error) {
      console.warn("[Collection.Virtual] decks gallery failed", error);
      renderDecks([]);
    });
    return true;
  },

  renderCardGamesVirtualDeck: function (cardFileBrowser, rowEl, fallbackTitle) {
    var manifestId = rowEl && rowEl.getAttribute ? String(rowEl.getAttribute("data-virtual-folder-id") || "").trim() : "";
    var target = this.getCardGamesVirtualDeckTargetForId(manifestId);
    if (!target) return false;
    return this.renderVirtualFolderManifestGallery(cardFileBrowser, manifestId, target.title || fallbackTitle, {
      folder: target.title || fallbackTitle,
      parent: "Card Games/" + target.collection_title + "/Decks",
      kind: "virtual-deck-card",
      dataKind: "card-game-virtual-deck",
      game: target.collection_title,
      virtualCollectionTarget: {
        id: target.collection_id,
        title: target.collection_title,
        game: target.game
      }
    });
  },


  // ============================================================
  //  Steam/Pack Manifest Gallery
  // ============================================================

  normalizePackSectionName: function (value) {
    var raw = String(value || "").trim();
    var key = raw.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

    // Manifest rows are authored with install-folder style groups such as
    // "PlugIns-Packs-Cinter" while the visible Collection rows are user-facing
    // labels such as "Cinter Packs".  Normalize both forms to the same small
    // set of section names before filtering the Pack manifest; otherwise the
    // sidebar row renders an empty gallery even though installed payload cards
    // were accepted and mirrored at startup.
    if (key.indexOf("plugins packs maker") >= 0 || key.indexOf("plug ins packs maker") >= 0) return "Collection";
    if (key.indexOf("plugins packs collection") >= 0 || key.indexOf("plug ins packs collection") >= 0) return "Collection";
    if (key.indexOf("plugins packs cinter") >= 0 || key.indexOf("plug ins packs cinter") >= 0) return "Cinter";
    if (key.indexOf("plugins packs forge") >= 0 || key.indexOf("plug ins packs forge") >= 0) return "Forge";
    if (key.indexOf("plugins packs identifire") >= 0 || key.indexOf("plug ins packs identifire") >= 0) return "Collector";

    if (key === "maker") return "Collection";
    if (key === "collection" || key === "collection packs") return "Collection";
    if (key === "cinter" || key === "cinter packs") return "Cinter";
    if (key === "forge" || key === "forge packs") return "Forge";
    if (key === "identifire" || key === "identifire packs") return "Collector";
    if (/^(developer|designer|collector|collectors)( packs)?$/.test(key)) return key.startsWith("developer") ? "Developer" : key.startsWith("designer") ? "Designer" : "Collector";

    return raw ? raw.replace(/\s+Packs$/i, "") : "";
  },

  isSteamPackRow: function (folderName) {
    var normalized = this.normalizePackSectionName(folderName);
    return /^(Cinter|Forge|Identifire|Collection|Developer|Designer|Collector)$/.test(normalized);
  },

  normalizeStoryCatalogKey: function (value) {
    return String(value || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  },

  getStoryGenreColors: function (value) {
    var key = this.normalizeStoryCatalogKey(value);
    var colors = {
      "drama": { bg: "rgba(109, 94, 252, 0.18)", border: "rgba(155, 143, 255, 0.48)", text: "#d9d3ff" },
      "comedy": { bg: "rgba(245, 174, 45, 0.18)", border: "rgba(255, 198, 77, 0.52)", text: "#ffd98a" },
      "action-and-adventure": { bg: "rgba(47, 177, 111, 0.18)", border: "rgba(86, 218, 146, 0.48)", text: "#a9f0c4" },
      "thriller-and-suspense": { bg: "rgba(219, 73, 86, 0.18)", border: "rgba(255, 118, 130, 0.5)", text: "#ffb5bc" },
      "mystery-and-detective": { bg: "rgba(54, 152, 219, 0.18)", border: "rgba(104, 190, 255, 0.48)", text: "#b8e0ff" },
      "romance": { bg: "rgba(226, 83, 153, 0.18)", border: "rgba(255, 128, 188, 0.5)", text: "#ffc1df" },
      "science-fiction-sci-fi": { bg: "rgba(40, 205, 205, 0.18)", border: "rgba(104, 235, 235, 0.48)", text: "#b7f8f8" },
      "fantasy": { bg: "rgba(143, 100, 245, 0.18)", border: "rgba(185, 147, 255, 0.5)", text: "#dfcaff" },
      "horror": { bg: "rgba(185, 61, 201, 0.18)", border: "rgba(226, 112, 239, 0.48)", text: "#f1b8f8" },
      "historical": { bg: "rgba(184, 132, 67, 0.2)", border: "rgba(224, 174, 103, 0.52)", text: "#f4d1a0" },
      "cave-crawl": { bg: "rgba(56, 182, 149, 0.18)", border: "rgba(111, 231, 196, 0.5)", text: "#b7f8e4" },
      "humor": { bg: "rgba(245, 174, 45, 0.18)", border: "rgba(255, 198, 77, 0.52)", text: "#ffd98a" },
      "intro": { bg: "rgba(126, 153, 188, 0.18)", border: "rgba(170, 197, 230, 0.48)", text: "#d1e2f7" },
      "italian": { bg: "rgba(61, 164, 94, 0.18)", border: "rgba(104, 211, 137, 0.5)", text: "#b9f2ca" },
      "mystery": { bg: "rgba(54, 152, 219, 0.18)", border: "rgba(104, 190, 255, 0.48)", text: "#b8e0ff" },
      "religious": { bg: "rgba(208, 162, 68, 0.18)", border: "rgba(244, 202, 109, 0.52)", text: "#ffe1a3" },
      "science-fiction": { bg: "rgba(40, 205, 205, 0.18)", border: "rgba(104, 235, 235, 0.48)", text: "#b7f8f8" },
      "slice-of-life": { bg: "rgba(224, 111, 134, 0.18)", border: "rgba(255, 159, 179, 0.5)", text: "#ffc8d5" },
      "superhero": { bg: "rgba(219, 73, 86, 0.18)", border: "rgba(255, 118, 130, 0.5)", text: "#ffb5bc" },
      "time-travel": { bg: "rgba(105, 108, 238, 0.18)", border: "rgba(151, 155, 255, 0.5)", text: "#d2d4ff" },
      "puzzle": { bg: "rgba(189, 121, 220, 0.18)", border: "rgba(225, 166, 255, 0.5)", text: "#efccff" },
      "adventure": { bg: "rgba(47, 177, 111, 0.18)", border: "rgba(86, 218, 146, 0.48)", text: "#a9f0c4" }
    };
    return colors[key] || { bg: "rgba(255,255,255,0.1)", border: "rgba(255,255,255,0.14)", text: "rgba(255,255,255,0.72)" };
  },

  getStoryRightsShortLabel: function (value) {
    var rights = String(value || "").trim();
    if (!rights) return "";
    return rights.split(/\s+via\s+/i)[0].trim() || rights;
  },

  isStoryPackCatalogRow: function (folderName) {
    var key = this.normalizeStoryCatalogKey(folderName);
    return key === "all" || key === "library" || key === "story-packs"
      || key === "drama"
      || key === "comedy"
      || key === "action-and-adventure"
      || key === "thriller-and-suspense"
      || key === "mystery-and-detective"
      || key === "romance"
      || key === "science-fiction-sci-fi"
      || key === "fantasy"
      || key === "horror"
      || key === "historical";
  },

  isOwnedStoryRow: function (folderName) {
    var key = this.normalizeStoryCatalogKey(folderName);
    return key === "colossal-cave-adventure" || key === "zork";
  },

  getStoryArtworkPaths: function () {
    var packRoot = "/Assets/Images/Packs";
    var storyRoot = "/Assets/Images/Stories";
    return {
      fallbackPack: packRoot + "/artwork-coming-soon.svg",
      fallbackColossal: storyRoot + "/colossal-cave-adventure-card-shell.png",
      fallbackZork: storyRoot + "/zork-card-shell.png",
      packs: {
        foundations: packRoot + "/foundations-of-interactive-fantasy.png",
        mystery: packRoot + "/mystery-case-files.png",
        holmes: packRoot + "/holmes-and-watson-library.png",
        gothic: packRoot + "/gothic-public-domain-shelf.png",
        wonderland: packRoot + "/wonderland-starter-set.png",
        colossalcave: packRoot + "/colossal-cave-adventure-pack.png",
        zork: packRoot + "/zork-i-the-great-underground-empire-pack.png",
        dracula: packRoot + "/dracula-story-pack.png",
        frankenstein: packRoot + "/frankenstein-story-pack.png"
      },
      titles: {
        colossal: storyRoot + "/colossal-cave-adventure-cover.png",
        zork: storyRoot + "/zork-cover.png"
      },
      cards: {
        colossal: {
          sample: storyRoot + "/colossal-cave-adventure-card-sample.png",
          shell: storyRoot + "/colossal-cave-adventure-card-shell.png"
        },
        zork: {
          sample: storyRoot + "/zork-card-sample.png",
          shell: storyRoot + "/zork-card-shell.png"
        }
      }
    };
  },

  initializeStoryPackCategoryDisclosure: function (root) {
    root = root || document;
    var storyRow = root.querySelector ? root.querySelector('[data-collection-card-section="stories"][data-collection-card-folder="Library"]') : null;
    if (!storyRow) return;
    var item = storyRow.closest ? storyRow.closest(".collection-tree__item") : null;
    var children = item && item.querySelector ? item.querySelector(":scope > .collection-tree__children") : null;
    if (!children) return;
    if (item.getAttribute("data-story-pack-disclosure-ready") === "true") return;
    item.setAttribute("data-story-pack-disclosure-ready", "true");
    item.setAttribute("data-story-pack-collapsed", "true");
    children.style.display = "none";
  },

  toggleStoryPackCategoryDisclosure: function (rowEl) {
    var item = rowEl && rowEl.closest ? rowEl.closest(".collection-tree__item") : null;
    var children = item && item.querySelector ? item.querySelector(":scope > .collection-tree__children") : null;
    if (!item || !children) return;
    var collapsed = item.getAttribute("data-story-pack-collapsed") !== "false";
    item.setAttribute("data-story-pack-collapsed", collapsed ? "false" : "true");
    children.style.display = collapsed ? "" : "none";
  },

  getStoryPackPocItems: function () {
    var art = this.getStoryArtworkPaths();
    // This is the source-of-truth allowlist from "IF Titles - Column AB Yes.xlsx".
    // Keep each row, including the two separately sourced Colossal Cave records.
    var seedRows = [
      ["Colossal Cave Adventure", ["Cave crawl"], "BSD-2-Clause via Open Adventure story/data release", "fft6pu91j85y4acv", "https://ifdb.org/viewgame?id=fft6pu91j85y4acv", "https://ifarchive.org/if-archive/games/zcode/Advent.z5"],
      ["Forest Demo", ["Fantasy"], "Public Domain", "ss3dg8l9wka5jwwp", "https://ifdb.org/viewgame?id=ss3dg8l9wka5jwwp", "https://ifarchive.org/if-archive/games/zcode/Forest_Demo.zblorb"],
      ["Oh no, Mr.Crab stole your hat!", ["Fantasy"], "Public Domain", "ug830j33pb9qpe5v", "https://ifdb.org/viewgame?id=ug830j33pb9qpe5v", "https://ifarchive.org/if-archive/games/zcode/Hat.z5"],
      ["Drakmagi", ["Fantasy"], "Public Domain", "wiyoc2qwj3xzgsvq", "https://ifdb.org/viewgame?id=wiyoc2qwj3xzgsvq", "https://ifarchive.org/if-archive/games/zcode/swedish/drakmagi.z5"],
      ["Adventure In Humongous Cave", ["Fantasy"], "Public Domain", "oq5146b12068opvs", "https://ifdb.org/viewgame?id=oq5146b12068opvs", "https://ifarchive.org/if-archive/games/zcode/HugeCave.z8"],
      ["404- Life not Found (Beta)", ["Horror"], "Public Domain", "y5j1fy2h9azhurt1", "https://ifdb.org/viewgame?id=y5j1fy2h9azhurt1", "https://ifarchive.org/if-archive/games/zcode/404-Life_not_found.zblorb"],
      ["The Library of Horror", ["Horror"], "Public Domain", "pzq2r7j7efzm6d3", "https://ifdb.org/viewgame?id=pzq2r7j7efzm6d3", "https://ifarchive.org/if-archive/games/zcode/library_of_horror.z3"],
      ["Bed Time", ["Humor"], "Public Domain", "etm8us6qmr1nwmqe", "https://ifdb.org/viewgame?id=etm8us6qmr1nwmqe", "https://ifarchive.org/if-archive/games/zcode/BedTime.zblorb"],
      ["The Quest for The Magic Muffin", ["Humor"], "Public Domain", "nl6kzqajo2hbsz98", "https://ifdb.org/viewgame?id=nl6kzqajo2hbsz98", "https://ifarchive.org/if-archive/games/zcode/QuestForTheMagicMuffin.zblorb"],
      ["Mercury Trucking Company", ["intro"], "Public Domain", "6y7z0x9obqu0ftpr", "https://ifdb.org/viewgame?id=6y7z0x9obqu0ftpr", "https://ifarchive.org/if-archive/games/zcode/Mercury_Trucking.z5"],
      ["Mini-Cluedo", ["Mystery"], "Public Domain", "zwnijqzwab1d14vh", "https://ifdb.org/viewgame?id=zwnijqzwab1d14vh", "https://ifarchive.org/if-archive/games/zcode/cluedo.z5"],
      ["The Algophilists' Penury", ["Religious"], "Public Domain", "vkwkux39rfr13ary", "https://ifdb.org/viewgame?id=vkwkux39rfr13ary", "https://ifarchive.org/if-archive/games/zcode/TheAlgophilistsPenury.zip"],
      ["The Quest for The Magic Bagel...Err Muffin 3", ["Science Fiction"], "Public Domain", "vki877q2w9t77xk9", "https://ifdb.org/viewgame?id=vki877q2w9t77xk9", "https://ifarchive.org/if-archive/games/zcode/QuestForTheMagicMuffin3.zblorb"],
      ["Hell's Basement", ["Science Fiction"], "Public Domain", "l7qmhsmhjbp9bnge", "https://ifdb.org/viewgame?id=l7qmhsmhjbp9bnge", "https://ifarchive.org/if-archive/games/zcode/HellsBasement.zblorb"],
      ["Antifascista", ["Slice of life"], "Public Domain", "tyzzaiogyhzr3xv", "https://ifdb.org/viewgame?id=tyzzaiogyhzr3xv", "https://ifarchive.org/if-archive/games/mini-comps/coverstories/Antifascista.zblorb"],
      ["When I Was Shot By Elephants III", ["Superhero"], "Public Domain", "7z53z5pkv4cz4ny7", "https://ifdb.org/viewgame?id=7z53z5pkv4cz4ny7", "https://ifarchive.org/if-archive/games/zcode/Elephants.z5"],
      ["All Things Devours", ["Time Travel"], "Public Domain", "5e23lnq25gon9tp3", "https://ifdb.org/viewgame?id=5e23lnq25gon9tp3", "https://ifarchive.org/if-archive/games/zcode/devours.z5"],
      ["Logic Puzzle Sampler", ["Puzzle"], "Public Domain", "aa0isrx1wzsxaujm", "https://ifdb.org/viewgame?id=aa0isrx1wzsxaujm", "https://ifarchive.org/if-archive/games/mini-comps/logic/logicpuz.tar.gz"],
      ["Colossal Cave Adventure", ["Adventure"], "BSD-2-Clause via Open Adventure story/data release", "7tp86kb3ti55l91j", "https://ifdb.org/viewgame?id=7tp86kb3ti55l91j", "https://dwheeler.com/adventure/Advent.z5"]
    ];
    var items = [];
    for (var i = 0; i < seedRows.length; i++) {
      var pack = {
        title: seedRows[i][0],
        genres: seedRows[i][1],
        license: seedRows[i][2],
        count: String(5 + ((i + seedRows[i][1].length) % 8)) + " story cards",
        points: String(600 + ((i + 1) * 35)) + " pts",
        image: "/Assets/Images/Packs/" + this.normalizeStoryCatalogKey(seedRows[i][0]) + ".png",
        featured: i === 0,
        rights: seedRows[i][2]
      };
      items.push({
        name: "STORY-PACK-" + (i < 9 ? "0" : "") + String(i + 1) + ".png",
        displayName: pack.title,
        title: pack.title,
        ext: ".png",
        folder: "Story Packs",
        parent: "Stories",
        created: "2026-08-03T12:00:00Z",
        card_url: pack.image,
        image_url: pack.image,
        fallback_image_url: art.fallbackPack,
        pack_title: pack.title + " Story Pack",
        story_meta: pack.count + " - " + pack.points,
        story_rights_label: this.getStoryRightsShortLabel(pack.rights),
        story_rights: pack.rights,
        story_cta: "View pack",
        story_genre: pack.genres[0] || "",
        story_genres: pack.genres.slice(),
        story_labels: pack.genres.slice(),
        story_featured: pack.featured === true,
        story_pack_style: "foil",
        story_ifdb_id: seedRows[i][3],
        story_ifdb_url: seedRows[i][4],
        story_download_url: seedRows[i][5],
        kind: "story-pack",
        role: "story_catalog",
        scope: "story-packs",
        pack: {
          pack_title: pack.title + " Story Pack",
          pack_name: pack.title,
          pack_section: "Story Packs",
          genre: pack.genres[0] || "",
          genres: pack.genres.slice(),
          contents: pack.count,
          points: pack.points,
          rights: pack.rights,
          ifdb_id: seedRows[i][3],
          ifdb_url: seedRows[i][4],
          download_url: seedRows[i][5]
        }
      });
    }
    return items;
  },

  getStoryPocDefinition: function (storyName) {
    var key = this.normalizeStoryCatalogKey(storyName);
    var art = this.getStoryArtworkPaths();
    var stories = {
      "colossal-cave-adventure": {
        title: "Colossal Cave Adventure",
        deck: "Original Cave Expedition",
        status: "3 plays",
        points: "2,450 pts",
        hero: "Navigate the cave as a stateful card gallery: rooms, treasures, inventory, score, and saved turns.",
        cta: "Start new adventure",
        image: art.titles.colossal,
        fallback_image: art.fallbackColossal,
        sessions: [
          { title: "Lantern Run", image: art.cards.colossal.sample, fallback_image: art.cards.colossal.shell, state: "In progress", points: "840 pts", turns: "126 turns", inventory: "Lamp, keys, black rod", info: "Currently below the grate, tracking treasure and battery state." },
          { title: "Treasure Survey", image: art.cards.colossal.shell, fallback_image: art.cards.colossal.shell, state: "Complete", points: "1,120 pts", turns: "211 turns", inventory: "Lamp, bottle, coins, emerald", info: "Finished as a scoring pass focused on treasure collection." },
          { title: "Maze Notes", image: art.cards.colossal.shell, fallback_image: art.cards.colossal.shell, state: "Paused", points: "490 pts", turns: "74 turns", inventory: "Lamp, food", info: "A branch for mapping the twisty passages and object placement." }
        ]
      },
      "zork": {
        title: "Zork",
        deck: "Great Underground Empire",
        status: "2 plays",
        points: "1,780 pts",
        hero: "A proof pass for Z-format play history, inventory state, and generated story cards.",
        cta: "Start new story",
        image: art.titles.zork,
        fallback_image: art.fallbackZork,
        sessions: [
          { title: "White House Start", image: art.cards.zork.sample, fallback_image: art.cards.zork.shell, state: "In progress", points: "930 pts", turns: "98 turns", inventory: "Leaflet, lamp, sword", info: "At the trap door with early combat and inventory state saved." },
          { title: "Flood Control", image: art.cards.zork.shell, fallback_image: art.cards.zork.shell, state: "Paused", points: "850 pts", turns: "141 turns", inventory: "Lamp, garlic, rope", info: "A utility run testing puzzle state and map memory." }
        ]
      }
    };
    return stories[key] || null;
  },

  getStoryFeaturedUserName: function () {
    var cinter = this.gCinter || window.Cinter || {};
    var name = String(cinter.gSteamDisplayName || cinter.gSteamName || cinter.gSteamUser || "").trim();
    return name || "CAJeepBoy";
  },

  getStoriesOverviewPocItems: function () {
    var titles = [
      this.getStoryPocDefinition("Colossal Cave Adventure"),
      this.getStoryPocDefinition("Zork")
    ];
    var items = [];
    for (var i = 0; i < titles.length; i++) {
      var story = titles[i];
      if (!story) continue;
      items.push({
        name: "STORY-TITLE-" + this.normalizeStoryCatalogKey(story.title) + ".jpg",
        displayName: story.title,
        title: story.title,
        ext: ".jpg",
        folder: "Stories",
        parent: "Stories",
        created: "2026-08-03T12:00:00Z",
        card_url: story.image,
        image_url: story.image,
        fallback_image_url: story.fallback_image || "",
        pack_title: story.title,
        story_title: story.title,
        story_meta: story.status + " - " + story.points,
        story_info: story.deck + " - " + story.hero,
        story_cta: "Open story",
        kind: "story",
        role: "story_title",
        scope: "stories",
        pack: {
          pack_title: story.title,
          pack_name: story.deck,
          pack_section: "Stories",
          points: story.points,
          status: story.status,
          summary: story.hero
        }
      });
    }
    return items;
  },

  buildStoryGalleryItems: function (story) {
    var items = [];
    var sessions = Array.isArray(story && story.sessions) ? story.sessions : [];
    for (var i = 0; i < sessions.length; i++) {
      var session = sessions[i] || {};
      items.push({
        name: "STORY-" + this.normalizeStoryCatalogKey(story.title) + "-" + (i < 9 ? "0" : "") + String(i + 1) + ".png",
        displayName: session.title,
        title: session.title,
        ext: ".png",
        folder: story.title,
        parent: "Stories",
        created: "2026-08-03T12:0" + i + ":00Z",
        card_url: session.image || story.image,
        image_url: session.image || story.image,
        fallback_image_url: session.fallback_image || story.fallback_image || "",
        pack_title: story.title + " - " + session.title,
        story_title: story.title,
        story_meta: session.state + " - " + session.points + " - " + session.turns,
        story_info: session.inventory + " - " + session.info,
        story_cta: session.state === "Complete" ? "Review story" : "Resume",
        kind: "story",
        role: "story_session",
        scope: "stories",
        pack: {
          pack_title: story.title,
          pack_name: session.title,
          pack_section: "Stories",
          points: session.points,
          turns: session.turns,
          inventory: session.inventory,
          state: session.state,
          summary: session.info
        }
      });
    }
    return items;
  },

  decorateStoryGallery: function (cardFileBrowser, story, mode) {
    var browser = cardFileBrowser && cardFileBrowser.browser ? cardFileBrowser.browser : cardFileBrowser;
    var surface = browser && browser.root && browser.root.querySelector ? browser.root.querySelector("[data-story-gallery-surface]") : null;
    if (!surface || !story) return;
    surface.hidden = false;
    surface.innerHTML = "";
    var header = document.createElement("header");
    header.className = "collection-story-surface__header";
    var heading = document.createElement("h1");
    heading.className = "collection-story-surface__title";
    heading.textContent = story.title || "Stories";
    header.appendChild(heading);
    var description = document.createElement("p");
    description.className = "collection-story-surface__description";
    description.textContent = story.hero || "Explore interactive stories and saved adventures from your collection.";
    header.appendChild(description);
    surface.appendChild(header);
    var categories = document.createElement("nav");
    categories.className = "collection-story-surface__categories";
    categories.setAttribute("aria-label", "Story categories");
    categories.hidden = mode !== "packs";
    var selectedCategory = this.normalizeStoryCatalogKey(story.activeCategory || "All");
    var labels = ["All"];
    if (mode === "packs") {
      var seenCategoryKeys = { all: true };
      var catalogItems = this.getStoryPackPocItems();
      for (var catalogIndex = 0; catalogIndex < catalogItems.length; catalogIndex++) {
        var itemLabels = Array.isArray(catalogItems[catalogIndex].story_labels) ? catalogItems[catalogIndex].story_labels : [];
        for (var labelIndex = 0; labelIndex < itemLabels.length; labelIndex++) {
          var itemLabel = String(itemLabels[labelIndex] || "").trim();
          var itemKey = this.normalizeStoryCatalogKey(itemLabel);
          if (!itemLabel || seenCategoryKeys[itemKey]) continue;
          seenCategoryKeys[itemKey] = true;
          labels.push(itemLabel);
        }
      }
    }
    labels.forEach(function (label) {
      var button = document.createElement("button");
      button.type = "button";
      var isActive = mode === "packs" && this.normalizeStoryCatalogKey(label) === selectedCategory;
      button.className = "collection-story-surface__category" + (isActive ? " is-active" : "");
      button.textContent = label;
      var colors = this.getStoryGenreColors(label);
      button.setAttribute("data-story-genre-key", this.normalizeStoryCatalogKey(label));
      button.style.display = "inline-flex";
      button.style.alignItems = "center";
      button.style.padding = "0.22rem 0.55rem";
      button.style.borderRadius = "999px";
      button.style.background = colors.bg;
      button.style.border = "1px solid " + colors.border;
      button.style.color = colors.text;
      button.style.fontSize = "0.72rem";
      button.style.fontWeight = "700";
      button.style.lineHeight = "1.15";
      button.style.whiteSpace = "nowrap";
      if (isActive) button.style.boxShadow = "0 0 0 1px " + colors.border + ", 0 4px 12px " + colors.bg;
      button.setAttribute("aria-pressed", isActive ? "true" : "false");
      if (mode === "packs") button.addEventListener("click", function () { this.renderStoryPackGallery(cardFileBrowser, label); }.bind(this));
      categories.appendChild(button);
    }, this);
    surface.appendChild(categories);
    // Story galleries intentionally keep the compact surface header only;
    // the larger collection-story hero is deferred for a future treatment.

    var grid = browser && browser.galleryGrid ? browser.galleryGrid : null;
    var setLayout = function (layout) {
      if (!grid) return;
      grid.setAttribute("data-story-layout", layout);
    };
    var shelfControls = document.createElement("div");
    shelfControls.className = "collection-story-surface__shelf-controls";
    shelfControls.setAttribute("role", "group");
    shelfControls.setAttribute("aria-label", "Story shelf navigation");
    var previous = document.createElement("button");
    previous.type = "button";
    previous.className = "collection-story-surface__control-button collection-story-surface__control-button--previous";
    previous.textContent = "‹";
    previous.setAttribute("aria-label", "Previous story cards");
    previous.title = "Previous story cards";
    var next = document.createElement("button");
    next.type = "button";
    next.className = "collection-story-surface__control-button collection-story-surface__control-button--next";
    next.textContent = "›";
    next.setAttribute("aria-label", "Next story cards");
    next.title = "Next story cards";
    shelfControls.appendChild(previous);
    shelfControls.appendChild(next);
    surface.appendChild(shelfControls);
    var syncShelfControls = function () {
      if (!grid) return;
      var shelf = grid.getAttribute("data-story-layout") === "shelf";
      shelfControls.hidden = !shelf;
      previous.disabled = !shelf || grid.scrollLeft <= 1;
      next.disabled = !shelf || grid.scrollLeft + grid.clientWidth >= grid.scrollWidth - 1;
    };
    previous.addEventListener("click", function () { grid.scrollBy({ left: -grid.clientWidth, behavior: "smooth" }); });
    next.addEventListener("click", function () { grid.scrollBy({ left: grid.clientWidth, behavior: "smooth" }); });
    if (grid) {
      grid.addEventListener("scroll", syncShelfControls, { passive: true });
      window.addEventListener("resize", syncShelfControls);
    }
    setLayout("grid");
    syncShelfControls();
  },

  buildPublishedStoryPackItems: function (manifest, installed) {
    const byId = new Map(installed.map(story => [story.story_id, story]));
    return manifest.packs.filter(pack => /^PACK-STORY-/i.test(String(pack.template_id || pack.content_id || '')) &&
      /^Catalog\/Packs\/[A-Za-z0-9_. -]+\.jpg$/i.test(String(pack.pack_card_image || ''))).map(pack => {
      const references = (pack.card_references || []).filter(ref => ref.kind === 'interactive-fiction-story-pack');
      const stories = references.map(ref => byId.get(ref.story_id)).filter(Boolean);
      // The authored relationship, not a guessed title or thumbnail, is the authority.
      const item = this.buildPackGalleryItem(Object.assign({}, pack, {
        runtime_pack_card_image: pack.pack_card_image,
        story_outputs: stories, payload_installed: stories.length > 0
      }), 'Stories');
      item.scope = 'published-story-packs';
      return item;
    }).sort((a, b) => a.title.localeCompare(b.title));
  },

  renderPublishedPacks: async function (cardFileBrowser, folder) {
    const generation = this._galleryRouteGeneration;
    const browser = cardFileBrowser.browser || cardFileBrowser;
    const scope = folder === 'Stories' ? 'published-story-packs' : 'published-packs';
    browser.options.scope = scope;
    browser.options.parent = 'Packs';
    browser.state.selectedFolder = folder;
    cardFileBrowser.renderItems([], folder);
    const surface = browser.root.querySelector('[data-story-gallery-surface]');
    if (!surface) return;
    const message = document.createElement('p');
    const showSurface = () => {
      surface.hidden = false;
      surface.removeAttribute('hidden');
      surface.setAttribute('data-published-pack-surface', '');
      if (browser.galleryGrid) browser.galleryGrid.hidden = true;
      const empty = browser.root.querySelector('[data-cardfile-empty]');
      if (empty) empty.hidden = true;
      surface.replaceChildren(message);
    };
    const active = () => generation === this._galleryRouteGeneration && browser.options.scope === scope;
    showSurface();
    if (window.CINTERFORGE_DESKTOP_HOST !== true) {
      message.textContent = 'Open in CinterForge Terminal to browse the published Packs.';
      return;
    }
    if (folder === 'Content') {
      message.textContent = 'Content Packs';
      const frame = document.createElement('iframe');
      frame.title = 'Content Packs'; frame.src = '/assets-library/packs/index.html';
      frame.style.cssText = 'width:100%;height:75vh;min-height:420px;border:0;display:block';
      surface.append(frame);
      return;
    }
    message.textContent = 'Loading Story Pack Cards…';
    try {
      const headers = {'Content-Type': 'application/json'};
      const token = document.documentElement.dataset.cphToken;
      if (token) headers['X-CPH-Token'] = token;
      const [manifest, response] = await Promise.all([
        this.readStaticPackManifestFallback(),
        fetch('/api/collection/story-packs', {headers, cache:'no-store', credentials:'same-origin'})
      ]);
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.packs)) throw new Error(data.error || 'Story Packs unavailable');
      if (!active()) return;
      const items = this.buildPublishedStoryPackItems(manifest, data.packs);
      cardFileBrowser.renderItems(items, folder);
      browser.root.dispatchEvent(new CustomEvent('cardfile:items', {bubbles:true, detail:{folder, items, request:null}}));
      if (!items.length) {
        showSurface(); message.textContent = 'No Story Pack Cards in the current Catalog. Build and Stage Plugins.';
      }
    } catch (error) {
      if (active()) { showSurface(); message.textContent = error.message; }
    }
  },

  renderStoryPackGallery: function (cardFileBrowser) {
    if (!cardFileBrowser) return false;
    var requestedKey = this.normalizeStoryCatalogKey(arguments.length > 1 ? arguments[1] : "Story Packs");
    var requestedGenre = requestedKey === "story-packs" || requestedKey === "all" ? "" : requestedKey;
    var allItems = this.getStoryPackPocItems();
    var items = [];
    for (var i = 0; i < allItems.length; i++) {
      var itemGenres = Array.isArray(allItems[i].story_genres) ? allItems[i].story_genres : [allItems[i].story_genre || ""];
      var matchesGenre = !requestedGenre;
      for (var g = 0; g < itemGenres.length; g++) {
        if (this.normalizeStoryCatalogKey(itemGenres[g]) === requestedGenre) {
          matchesGenre = true;
          break;
        }
      }
      if (matchesGenre) items.push(allItems[i]);
    }
    try {
      cardFileBrowser.options = cardFileBrowser.options || {};
      cardFileBrowser.options.scope = "story-packs";
      cardFileBrowser.options.parent = requestedGenre || "Stories";
      if (cardFileBrowser.browser && cardFileBrowser.browser.options) {
        cardFileBrowser.browser.options.scope = "story-packs";
        cardFileBrowser.browser.options.parent = requestedGenre || "Stories";
      }
      if (cardFileBrowser.state) cardFileBrowser.state.selectedFolder = requestedGenre ? arguments[1] : "Story Packs";
    } catch (_) { }
    var galleryTitle = requestedGenre ? (String(arguments[1] || "Story Packs") + " Story Packs") : "Story Packs";
    if (typeof cardFileBrowser.renderItems === "function") cardFileBrowser.renderItems(items, galleryTitle);
    else if (cardFileBrowser.browser && typeof cardFileBrowser.browser.renderItems === "function") cardFileBrowser.browser.renderItems(items, galleryTitle);
    this.decorateStoryGallery(cardFileBrowser, {
      title: requestedGenre ? galleryTitle : "Story Packs",
      image: items[0] && (items[0].image || items[0].image_url || items[0].card_url) || "",
      deck: requestedGenre ? "Genre storefront" : "CR80 foil mylar packs",
      status: items.length + " card packs",
      points: requestedGenre ? "Filtered catalog" : "Top seeded catalog",
      hero: requestedGenre
        ? String(arguments[1] || "Story") + " story packs from the active Library catalog."
        : "Browse " + items.length + " active interactive-fiction story packs approved for the current Library catalog.",
      cta: requestedGenre ? "View all packs" : "Open featured pack",
      stats: [
        { label: "Card Packs", value: items.length },
        { label: "Categories", value: requestedGenre ? String(arguments[1] || "Story") : "Active categories" },
        { label: "Format", value: "CR80 foil" }
      ],
      activeCategory: arguments.length > 1 ? arguments[1] : "All"
    }, "packs");
    return true;
  },

  renderStoriesOverviewGallery: function (cardFileBrowser) {
    if (!cardFileBrowser) return false;
    var items = this.getStoriesOverviewPocItems();
    try {
      cardFileBrowser.options = cardFileBrowser.options || {};
      cardFileBrowser.options.scope = "stories";
      cardFileBrowser.options.parent = "Stories";
      if (cardFileBrowser.browser && cardFileBrowser.browser.options) {
        cardFileBrowser.browser.options.scope = "stories";
        cardFileBrowser.browser.options.parent = "Stories";
      }
      if (cardFileBrowser.state) cardFileBrowser.state.selectedFolder = "Stories";
    } catch (_) { }
    if (typeof cardFileBrowser.renderItems === "function") cardFileBrowser.renderItems(items, "Stories");
    else if (cardFileBrowser.browser && typeof cardFileBrowser.browser.renderItems === "function") cardFileBrowser.browser.renderItems(items, "Stories");
    this.decorateStoryGallery(cardFileBrowser, {
      title: "Stories",
      deck: "Playable interactive fantasy",
      status: items.length + " stories",
      points: "Player progress",
      hero: "A temporary story catalog for public-domain interactive fiction and Z-format conversions. Selecting a story opens its saved plays, generated cards, points, inventory, and adventure state.",
      cta: "Start new story"
    }, "story");
    return true;
  },

  renderStoryGallery: function (cardFileBrowser, storyName) {
    if (!cardFileBrowser) return false;
    var story = this.getStoryPocDefinition(storyName);
    if (!story) {
      return this.renderStoryPackGallery(cardFileBrowser);
    }
    var items = this.buildStoryGalleryItems(story);
    try {
      cardFileBrowser.options = cardFileBrowser.options || {};
      cardFileBrowser.options.scope = "stories";
      cardFileBrowser.options.parent = story.title;
      if (cardFileBrowser.browser && cardFileBrowser.browser.options) {
        cardFileBrowser.browser.options.scope = "stories";
        cardFileBrowser.browser.options.parent = story.title;
      }
      if (cardFileBrowser.state) cardFileBrowser.state.selectedFolder = story.title;
    } catch (_) { }
    if (typeof cardFileBrowser.renderItems === "function") cardFileBrowser.renderItems(items, story.title);
    else if (cardFileBrowser.browser && typeof cardFileBrowser.browser.renderItems === "function") cardFileBrowser.browser.renderItems(items, story.title);
    this.decorateStoryGallery(cardFileBrowser, story, "story");
    return true;
  },

  isWorkshopRow: function (folderName) {
    var key = String(folderName || "").toLowerCase().replace(/[_\s]+/g, "-");
    return key === "workshop" || key === "workshops";
  },

  normalizeRuntimeTemplateRepoPath: function (path) {
    path = String(path || "").trim();
    // Runtime template cards are installed/hydrated into PlugIns/Templates.
    // Keep older Pack manifest refs working without resurrecting root
    // Builds/Templates as a runtime dependency.
    return path.replace(/^Builds\/Templates\//i, "Builds/PlugIns/Templates/");
  },

  isLocalFilesystemPath: function (path) {
    path = String(path || "").trim();
    // Guard against stale manifests from older builds.  UI data should be
    // repo-relative, but if an absolute OS path slips through, load it through
    // the automation file server instead of letting WebKit resolve it beneath
    // websites/dev.
    return /^(?:\/[A-Za-z0-9_. -]+\/|[A-Za-z]:[\\/])/.test(path)
      && !/^\/(?:automation|data|Code|CinterForge|DLC|Cards|Images|static)\//i.test(path);
  },

  automationFileURLForRepoPath: function (path) {
    path = this.normalizeRuntimeTemplateRepoPath(String(path || "").trim());
    if (!path) return "";
    if (/^https?:\/\//i.test(path) || /^data:/i.test(path) || (path.indexOf("/cinter/file") === 0 || path.indexOf("/automation/file") === 0)) return path;
    if (this.isLocalFilesystemPath(path)) return "/cinter/file?path=" + encodeURIComponent(path);
    if (path.indexOf("/") === 0) return path;
    return "/cinter/file?ref=" + encodeURIComponent("repo:" + path.replace(/^\/+/, ""));
  },

  repoRelativeBuildsPath: function (path) {
    path = String(path || "").trim();
    if (!path) return "";
    path = path.replace(/\\/g, "/");
    var buildsIndex = path.indexOf("/Builds/");
    if (buildsIndex >= 0) return path.substring(buildsIndex + 1);
    if (/^Builds\//i.test(path)) return path;
    return path;
  },

  packFilenameFromPath: function (path) {
    path = String(path || "").trim().replace(/\\/g, "/");
    return path.split("/").pop() || "";
  },

  inferInstalledPackSection: function (entry, supplement) {
    entry = entry || {};
    supplement = supplement || {};
    var explicit = this.normalizePackSectionName(supplement.pack_section || supplement.steam_section || supplement.Type || supplement.pack_type || supplement.pack_kind || entry.pack_section || entry.section || "");
    if (explicit) return explicit;

    var text = [entry.pack_dest, entry.source, entry.pack_title, supplement.pack_name, supplement.pack_title].join(" ").toLowerCase();
    if (/(^|[\/\s_-])identifire[-_]/i.test(text) || text.indexOf("identifire") >= 0) return "Collector";
    if (/(^|[\/\s_-])forge[-_]/i.test(text) || text.indexOf("plug ins packs forge") >= 0) return "Forge";
    if (/(^|[\/\s_-])maker[-_]/i.test(text) || text.indexOf("printing and sharing") >= 0 || text.indexOf("maker") >= 0) return "Collection";
    if (/(^|[\/\s_-])cinter[-_]/i.test(text) || text.indexOf("plug ins packs cinter") >= 0) return "Cinter";
    return "Collection";
  },

  buildPackManifestSupplementIndex: function (manifest) {
    var index = Object.create(null);
    var packs = Array.isArray(manifest && manifest.packs) ? manifest.packs : [];
    var self = this;
    function add(key, pack) {
      key = String(key || "").trim();
      if (!key) return;
      var lower = key.toLowerCase();
      if (!index[lower]) index[lower] = pack;
      var filename = self.packFilenameFromPath(key);
      if (filename) {
        lower = filename.toLowerCase();
        if (!index[lower]) index[lower] = pack;
        lower = filename.replace(/\.(jpg|jpeg|png)$/i, "").toLowerCase();
        if (lower && !index[lower]) index[lower] = pack;
      }
      lower = key.replace(/^CinterForge\s*-\s*/i, "").replace(/\.(jpg|jpeg|png)$/i, "").toLowerCase();
      if (lower && !index[lower]) index[lower] = pack;
    }
    for (var i = 0; i < packs.length; i++) {
      var pack = packs[i] || {};
      add(pack.content_id, pack);
      add(pack.pack_name, pack);
      add(pack.pack_title, pack);
      add(pack.Title, pack);
      add(pack.title, pack);
      add(pack.steam_app_name, pack);
      add(pack.steam_app_id || pack.app_id || pack.appid, pack);
      add(pack.artifact_name, pack);
      add(pack.pack_models_folder, pack);
      add(self.packFilenameFromPath(pack.pack_card_image || pack.pack_card_path || pack.card_path || pack.card), pack);
      var payloadCards = Array.isArray(pack.payload_cards) ? pack.payload_cards : [];
      for (var p = 0; p < payloadCards.length; p++) add(payloadCards[p], pack);
    }
    return index;
  },

  readStaticPackManifestFallback: function () {
    if (typeof window !== "undefined" && window.CINTERFORGE_DESKTOP_HOST === true) {
      return fetch("/cinter/file?ref=" + encodeURIComponent("Catalog/cinterforge_catalog_metadata.json"), { cache: "no-store" }).then(function (response) {
        if (!response.ok) throw new Error("Current Catalog manifest not available: HTTP " + response.status);
        return response.json();
      }).then(function (manifest) {
        if (!manifest.catalog || !Array.isArray(manifest.catalog.collection)) {
          throw new Error("Invalid current Catalog manifest");
        }
        return { packs: manifest.catalog.collection };
      });
    }
    var candidates = [
      "/Code/Workspaces/Collection/cinterforge_packs.json",
      "/data/cinterforge_packs.json"
    ];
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
  },

  installedPluginsManifestURL: function () {
    return "/cinter/file?ref=" + encodeURIComponent("PlugIns/cinterforge_installed_plugins.json");
  },

  convertInstalledPluginsManifestToPackManifest: function (installedManifest, supplementManifest) {
    var entries = Array.isArray(installedManifest && installedManifest.entries) ? installedManifest.entries : [];
    var supplementIndex = this.buildPackManifestSupplementIndex(supplementManifest || {});
    var packs = [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i] || {};
      var packDest = String(entry.pack_dest || "").trim();
      var runtimeSourcePath = String(entry.pack_runtime_ref || (packDest ? ("Builds/PlugIns/Packs/" + packDest) : "")).trim();
      var sourcePath = this.repoRelativeBuildsPath(runtimeSourcePath || entry.source || "");
      var sourceFilename = this.packFilenameFromPath(sourcePath);
      var filename = sourceFilename || packDest || (String(entry.pack_title || "Pack") + ".jpg");
      if (!/\.(jpg|jpeg)$/i.test(filename)) filename += ".jpg";

      var supplement = supplementIndex[String(entry.content_id || "").trim().toLowerCase()] ||
        supplementIndex[filename.toLowerCase()] ||
        supplementIndex[filename.replace(/\.(jpg|jpeg)$/i, "").toLowerCase()] ||
        supplementIndex[packDest.toLowerCase()] ||
        supplementIndex[packDest.replace(/\.(jpg|jpeg)$/i, "").toLowerCase()] ||
        supplementIndex[String(entry.pack_title || "").trim().toLowerCase()] ||
        supplementIndex[String(entry.source_card_name || "").trim().toLowerCase()] ||
        supplementIndex[String(entry.steam_app_id || entry.app_id || entry.appid || "").trim().toLowerCase()] ||
        {};
      var pack = {};
      for (var key in supplement) {
        if (Object.prototype.hasOwnProperty.call(supplement, key)) pack[key] = supplement[key];
      }

      var steamAppName = String(pack.steam_app_name || "").trim();
      if (!steamAppName && sourcePath) {
        var match = sourcePath.match(/^Builds\/Models\/([^\/]+)\/Cards\//i);
        if (match && match[1]) steamAppName = match[1];
      }

      pack.pack_title = String(entry.pack_title || pack.pack_title || pack.Title || filename.replace(/\.(jpg|jpeg)$/i, ""));
      pack.pack_name = String(pack.pack_name || filename.replace(/\.(jpg|jpeg)$/i, ""));
      pack.content_id = String(entry.content_id || pack.content_id || "").trim();
      pack.artifact_name = pack.content_id || filename;
      pack.steam_app_id = String(entry.steam_app_id || entry.app_id || entry.appid || pack.steam_app_id || pack.app_id || pack.appid || "").trim();
      pack.app_id = pack.steam_app_id || String(pack.app_id || pack.appid || "").trim();
      pack.appid = pack.app_id;
      pack.steam_app_name = steamAppName || String(entry.steam_app_name || "").trim();
      pack.pack_models_folder = String(entry.pack_models_folder || entry.models_folder_name || pack.pack_models_folder || pack.models_folder_name || pack.steam_app_name || "").trim();
      pack.models_folder_name = pack.pack_models_folder;
      pack.pack_section = this.inferInstalledPackSection(entry, pack);
      if (!pack.content_id && !pack.steam_app_id) {
        try { console.warn("[Collection.Packs] runtime Pack manifest entry has no content identity", { pack: pack.pack_title, filename: filename, entry: entry }); } catch (_) { }
      }
      var runtimePackCardImage = packDest ? ("Builds/PlugIns/Packs/" + packDest) : sourcePath;
      pack.payload_cards = runtimePackCardImage ? [runtimePackCardImage] : (Array.isArray(pack.payload_cards) ? pack.payload_cards : []);
      pack.installed_pack_card_image = runtimePackCardImage;
      pack.runtime_pack_card_image = runtimePackCardImage;
      pack.payload_source_absolute_debug = entry.source_payload_absolute_debug || entry.source_absolute_debug || "";
      pack.size_bytes = entry.size || pack.size_bytes || pack.pack_size_bytes || "";
      pack.installed_manifest_entry = entry;
      packs.push(pack);
    }
    return {
      schema: "cinterforge.collection.runtime_pack_manifest.v1",
      source_schema: installedManifest && installedManifest.schema || "",
      source: "Builds/PlugIns/cinterforge_installed_plugins.json",
      packs: packs
    };
  },

  mergePackCatalogWithInstalledManifest: function (catalogManifest, installedManifest) {
    var catalogPacks = Array.isArray(catalogManifest && catalogManifest.packs) ? catalogManifest.packs : [];
    var runtimeManifest = this.convertInstalledPluginsManifestToPackManifest(installedManifest || {}, catalogManifest || {});
    var runtimePacks = Array.isArray(runtimeManifest && runtimeManifest.packs) ? runtimeManifest.packs : [];
    var runtimeIndex = this.buildPackManifestSupplementIndex({ packs: runtimePacks });
    var merged = [];

    for (var i = 0; i < catalogPacks.length; i++) {
      var catalogPack = Object.assign({}, catalogPacks[i] || {});
      var artifact = String(catalogPack.artifact_name || catalogPack.pack_name || "").trim();
      var appId = String(catalogPack.steam_app_id || catalogPack.app_id || catalogPack.appid || "").trim();
      var title = String(catalogPack.pack_title || catalogPack.Title || catalogPack.title || "").trim();
      var runtimePack = runtimeIndex[String(catalogPack.content_id || "").toLowerCase()] ||
        runtimeIndex[artifact.toLowerCase()] ||
        runtimeIndex[artifact.replace(/\.(jpg|jpeg)$/i, "").toLowerCase()] ||
        runtimeIndex[appId.toLowerCase()] ||
        runtimeIndex[title.toLowerCase()] || null;

      if (runtimePack) {
        catalogPack = Object.assign(catalogPack, runtimePack);
        catalogPack.payload_installed = true;
      } else {
        catalogPack.payload_installed = false;
        var filename = artifact || String(catalogPack.pack_name || catalogPack.pack_title || "Pack").trim();
        if (!/\.(jpg|jpeg)$/i.test(filename)) filename += ".jpg";
        // The Debug catalog is the persistent complete Pack surface.  It contains
        // every Pack card, including Pack payloads that are currently uninstalled.
        catalogPack.runtime_pack_card_image = "Builds/Catalog/Packs/" + filename;
        catalogPack.installed_pack_card_image = "";
      }
      merged.push(catalogPack);
    }

    // Keep installed payloads that are newer than the checked-in catalog instead
    // of silently dropping them from Collection.
    var mergedIndex = this.buildPackManifestSupplementIndex({ packs: merged });
    for (var r = 0; r < runtimePacks.length; r++) {
      var rp = runtimePacks[r] || {};
      var key = String(rp.artifact_name || rp.pack_name || rp.steam_app_id || rp.app_id || "").trim().toLowerCase();
      if (!key || mergedIndex[key]) continue;
      rp.payload_installed = true;
      merged.push(rp);
    }

    return {
      schema: "cinterforge.collection.complete_pack_manifest.v1",
      source: "catalog+installed",
      packs: merged
    };
  },

  loadPackManifest: function () {
    if (this._packManifestPromise) return this._packManifestPromise;
    var self = this;

    // Collection is a complete Pack catalog, not merely a list of currently
    // installed payloads.  The catalog supplies every installable Pack row; the
    // runtime manifest overlays the installed state and live PlugIns card path.
    this._packManifestPromise = Promise.all([
      self.readStaticPackManifestFallback(),
      fetch(this.installedPluginsManifestURL(), { cache: "no-store" }).then(function (response) {
        if (!response.ok) throw new Error("installed PlugIns manifest not available: HTTP " + response.status);
        return response.json();
      }).catch(function (runtimeError) {
        console.warn("[Collection.Packs] installed Pack manifest unavailable; showing complete catalog as uninstalled", runtimeError);
        return { entries: [] };
      })
    ]).then(function (results) {
      var catalogManifest = results[0] || { packs: [] };
      var installedManifest = results[1] || { entries: [] };
      return self.mergePackCatalogWithInstalledManifest(catalogManifest, installedManifest);
    }).then(function (manifest) {
      self._packManifest = manifest || {};
      try { console.log("[Collection.Packs] complete Pack catalog loaded", { packs: Array.isArray(self._packManifest.packs) ? self._packManifest.packs.length : 0 }); } catch (_) { }
      return self._packManifest;
    }).catch(function (error) {
      self._packManifestPromise = null;
      console.warn("[Collection.Packs] failed to load Pack manifest", error);
      return null;
    });
    return this._packManifestPromise;
  },

  buildPackGalleryItem: function (pack, section) {
    pack = pack || {};

    // Collection Pack rows are runtime/install rows, not automation rows.  Older
    // generated manifests stored PackMaster paths under Builds/Intermediates,
    // which only exist on the machine that generated artwork.  Kevin/customer
    // machines may only have installed DLC payloads plus the runtime PlugIns
    // mirror, so prefer those stable runtime locations for the gallery image and
    // only keep the PackMaster path as a last-ditch developer fallback.
    var manifestCardPath = String(pack.pack_card_image || pack.pack_card_path || pack.card_path || pack.card || "");
    var payloadCards = Array.isArray(pack.payload_cards) ? pack.payload_cards : [];
    var artifact = String(pack.artifact_name || pack.pack_artifact || "").trim();
    var filename = manifestCardPath.split(/[\\/]/).pop() || (payloadCards.length ? String(payloadCards[0]).split(/[\\/]/).pop() : "") || artifact || String(pack.pack_name || pack.pack_title || "Pack") + ".jpg";
    if (!/\.(jpg|jpeg)$/i.test(filename)) filename += ".jpg";

    var payloadCardPath = payloadCards.length ? String(payloadCards[0] || "").trim() : "";
    if (!payloadCardPath && pack.steam_app_name) payloadCardPath = "Packs/" + filename;

    // The installed Steam DLC card is the only path guaranteed to exist on a
    // customer/dev machine that has not run build-time artwork generation.  Use
    // that payload card for both the visible thumbnail and selected card.  The
    // PlugIns/Packs mirror is a derived convenience cache whose filenames are
    // intentionally display-safe and may not match the artifact filename, so it
    // must not be the first image URL the Collection gallery tries to load.
    var runtimeCardPath = String(pack.runtime_pack_card_image || pack.plugin_pack_card_image || pack.installed_pack_card_image || "").trim();
    // The runtime PlugIns mirror is the card image shown in Collection.  Avoid
    // preferring stale absolute Models paths from old manifests.
    var cardPath = runtimeCardPath || payloadCardPath || manifestCardPath || ("Packs/" + filename);

    var imageURL = this.automationFileURLForRepoPath(cardPath);
    var packCardURL = this.automationFileURLForRepoPath(cardPath);
    var packTitle = pack.pack_title || pack["Pack Title"] || pack.Title || pack.pack_name || filename.replace(/\.(jpg|jpeg)$/i, "");
    return {
      name: filename,
      displayName: packTitle,
      title: packTitle,
      ext: ".jpg",
      folder: section,
      parent: "Packs",
      created: pack.generated_at || pack["Publish Date"] || "",
      size: pack.size_bytes || pack.pack_size_bytes || "",
      card_url: packCardURL,
      image_url: imageURL,
      pack_card_url: packCardURL,
      runtime_card_url: imageURL,
      pack: pack,
      payload_installed: pack.payload_installed === true,
      pack_title: packTitle,
      pack_section: section,
      kind: "pack",
      role: "pack_card",
      scope: "steam-packs",
      download_size: pack.download_size || pack["Download Size (text)"] || ""
    };
  },

  normalizeAssistantRowKey: function (value) {
    return String(value || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  },

  packContentLooksLikeConversationCard: function (content) {
    content = content || {};
    var text = [content.title, content.name, content.card, content.card_path, content.template_id, content.card_type, content.kind, content.role].join(" ").toLowerCase();
    return /(^|[\/\s_-])conv[-_]/i.test(text) || text.indexOf("conversation") >= 0;
  },

  buildAssistantRowsFromPackManifest: function (manifest) {
    var rows = [];
    rows.push({
      title: "CinterForge Assistant",
      key: "cinterforge-assistant",
      always: true,
      contents: [{
        title: "CinterForge Assistant",
        name: "CONV-CINTER",
        kind: "conversation",
        role: "assistant",
        platform: "all",
        card: "Builds/PlugIns/Templates/CONV-CINTER.jpg"
      }]
    });

    var packs = Array.isArray(manifest && manifest.packs) ? manifest.packs : [];
    for (var i = 0; i < packs.length; i++) {
      var pack = packs[i] || {};
      var section = this.normalizePackSectionName(pack.pack_section || pack.steam_section || pack.Type || pack.pack_type || "");
      var title = String(pack.pack_title || pack["Pack Title"] || pack.Title || pack.pack_name || "").trim();
      if (section !== "Cinter" || !/assistant/i.test(title)) continue;
      var rawContents = Array.isArray(pack.contents) ? pack.contents : (Array.isArray(pack.included_cards) ? pack.included_cards : []);
      var contents = [];
      for (var c = 0; c < rawContents.length; c++) {
        if (this.packContentLooksLikeConversationCard(rawContents[c])) contents.push(rawContents[c]);
      }
      if (!contents.length && rawContents.length) contents = rawContents.slice();
      rows.push({ title: title, key: this.normalizeAssistantRowKey(title), pack: pack, contents: contents });
    }

    var seen = Object.create(null);
    var deduped = [];
    for (var r = 0; r < rows.length; r++) {
      var key = rows[r].key || this.normalizeAssistantRowKey(rows[r].title);
      if (seen[key]) continue;
      seen[key] = true;
      rows[r].key = key;
      rows[r].count = Array.isArray(rows[r].contents) ? rows[r].contents.length : 0;
      deduped.push(rows[r]);
    }
    return deduped;
  },

  renderAssistantSidebarRows: function () {
    var self = this;
    var root = document.getElementById("collection-workspace") || document;
    var sectionItem = root.querySelector ? root.querySelector('[data-section-key="conversations"], [data-collection-card-section="conversations"]') : null;
    if (!sectionItem) return;
    this.loadPackManifest().then(function (manifest) {
      var rows = self.buildAssistantRowsFromPackManifest(manifest || {});
      var group = self.ensureSidebarChildrenGroup(sectionItem);
      if (!group) return;
      group.innerHTML = "";
      for (var i = 0; i < rows.length; i++) {
        var rowDef = rows[i] || {};
        var count = Number(rowDef.count || (Array.isArray(rowDef.contents) ? rowDef.contents.length : 0));
        if (!isFinite(count) || count < 0) count = 0;

        var item = document.createElement("li");
        item.className = "promptcard-tree__item";
        item.setAttribute("role", "treeitem");
        item.setAttribute("aria-expanded", "false");
        item.setAttribute("data-collection-card-section", "conversations");
        item.setAttribute("data-collection-card-folder", rowDef.title);
        item.setAttribute("data-assistant-row", rowDef.key || "");

        var button = document.createElement("button");
        button.type = "button";
        button.className = "promptcard-tree__toggle";
        button.style.width = "100%";
        button.style.boxSizing = "border-box";
        button.setAttribute("data-collection-card-section", "conversations");
        button.setAttribute("data-collection-card-folder", rowDef.title);
        button.setAttribute("data-assistant-row", rowDef.key || "");
        button.setAttribute("aria-selected", "false");

        var nameSpan = document.createElement("span");
        nameSpan.className = "promptcard-tree__name";
        nameSpan.textContent = rowDef.title;

        var meta = document.createElement("span");
        meta.className = "promptcard-tree__meta";
        meta.textContent = count === 1 ? "1 card" : (count + " cards");

        button.appendChild(nameSpan);
        button.appendChild(meta);
        var wrapper = document.createElement("div");
        wrapper.className = "promptcard-tree__label";
        wrapper.appendChild(button);
        item.appendChild(wrapper);
        group.appendChild(item);
      }
    });
  },

  buildAssistantGalleryItem: function (content, rowTitle) {
    content = content || {};
    var cardPath = String(content.card_ref || content.card_path || content.card || content.path || "");
    var filename = cardPath.split(/[\/]/).pop() || String(content.name || content.title || "Assistant") + ".jpg";
    if (!/\.(jpg|jpeg)$/i.test(filename)) filename += ".jpg";
    var title = String(content.title || content.name || filename.replace(/\.(jpg|jpeg)$/i, ""));
    var imageURL = this.automationFileURLForRepoPath(cardPath || ("Builds/PlugIns/Templates/" + filename));
    return {
      name: filename,
      displayName: title,
      title: title,
      ext: ".jpg",
      folder: rowTitle,
      parent: "Assistant Cards",
      created: content.generated_at || "",
      size: content.size_bytes || "",
      card_url: imageURL,
      image_url: imageURL,
      assistant_title: rowTitle,
      kind: content.kind || "conversation",
      role: content.role || "assistant",
      scope: "assistant-cards",
      platform: content.platform || "all"
    };
  },

  renderAssistantGallery: function (cardFileBrowser, rowName) {
    var self = this;
    if (!cardFileBrowser || !rowName) return false;
    this.loadPackManifest().then(function (manifest) {
      var rows = self.buildAssistantRowsFromPackManifest(manifest || {});
      var wanted = self.normalizeAssistantRowKey(rowName);
      var row = null;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].key === wanted || self.normalizeAssistantRowKey(rows[i].title) === wanted) { row = rows[i]; break; }
      }
      if (!row) return;
      var contents = Array.isArray(row.contents) ? row.contents : [];
      var items = [];
      for (var c = 0; c < contents.length; c++) items.push(self.buildAssistantGalleryItem(contents[c], row.title));
      try {
        cardFileBrowser.options = cardFileBrowser.options || {};
        cardFileBrowser.options.scope = "assistant-cards";
        cardFileBrowser.options.parent = row.title;
        if (cardFileBrowser.browser && cardFileBrowser.browser.options) {
          cardFileBrowser.browser.options.scope = "assistant-cards";
          cardFileBrowser.browser.options.parent = row.title;
        }
        if (cardFileBrowser.state) cardFileBrowser.state.selectedFolder = row.title;
      } catch (_) { }
      if (typeof cardFileBrowser.renderItems === "function") cardFileBrowser.renderItems(items, row.title);
      else if (cardFileBrowser.browser && typeof cardFileBrowser.browser.renderItems === "function") cardFileBrowser.browser.renderItems(items, row.title);
    });
    return true;
  },

  getRuntimePlatformProfile: function () {
    var cinter = this.gCinter || window.Cinter || {};
    var serverPlatform = String(cinter.platform || cinter.gPlatform || cinter.Platform || cinter.serverPlatform || "").toLowerCase();
    var navPlatform = String((navigator && (navigator.platform || navigator.userAgent)) || "").toLowerCase();
    var text = (serverPlatform + " " + navPlatform).toLowerCase();
    var isMac = /mac|darwin/.test(text);
    var isWin = /win/.test(text);
    var isNvidia = /nvidia|cuda|rtx|gtx|geforce/.test(text);
    var isAmd = /amd|radeon|ryzen/.test(text);
    var isRyzen = /ryzen/.test(text);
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
    return { text: text, isMac: isMac, isWin: isWin, isNvidia: isNvidia, isAmd: isAmd, isRyzen: isRyzen };
  },

  isPackDlcSupportedOnCurrentPlatform: function (dlc) {
    dlc = dlc || {};
    var support = String(dlc.support || dlc.platform || dlc.Platform || dlc.compatibility || "ALL").trim();
    if (!support || /^all$/i.test(support) || /^any$/i.test(support)) return true;
    var normalized = support.toLowerCase();
    var profile = this.getRuntimePlatformProfile();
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

  packHasCurrentPlatformContent: function (pack) {
    pack = pack || {};
    var bound = Array.isArray(pack.bound_dlcs || pack.mod_contents || pack.model_contents || pack.install_contents)
      ? (pack.bound_dlcs || pack.mod_contents || pack.model_contents || pack.install_contents)
      : [];
    if (!bound.length) return true;
    for (var i = 0; i < bound.length; i++) {
      if (this.isPackDlcSupportedOnCurrentPlatform(bound[i])) return true;
    }
    return false;
  },

  renderPackSectionGallery: function (cardFileBrowser, sectionName) {
    var self = this;
    var section = this.normalizePackSectionName(sectionName);
    if (!cardFileBrowser || !section) return false;
    this.loadPackManifest().then(function (manifest) {
      var packs = Array.isArray(manifest && manifest.packs) ? manifest.packs : [];
      var items = [];
      for (var i = 0; i < packs.length; i++) {
        var pack = packs[i] || {};
        var packSection = self.normalizePackSectionName(pack.pack_section || pack.steam_section || pack.Type || pack.pack_type || pack.pack_kind || "");
        if (packSection !== section) continue;
        if (!self.packHasCurrentPlatformContent(pack)) continue;
        items.push(self.buildPackGalleryItem(pack, section));
      }
      items.sort(function (a, b) { return String(a.pack_title || a.name).localeCompare(String(b.pack_title || b.name)); });
      try {
        cardFileBrowser.options = cardFileBrowser.options || {};
        cardFileBrowser.options.scope = "steam-packs";
        cardFileBrowser.options.parent = section;
        if (cardFileBrowser.browser && cardFileBrowser.browser.options) {
          cardFileBrowser.browser.options.scope = "steam-packs";
          cardFileBrowser.browser.options.parent = section;
        }
        if (cardFileBrowser.state) cardFileBrowser.state.selectedFolder = section;
      } catch (_) { }
      if (typeof cardFileBrowser.renderItems === "function") cardFileBrowser.renderItems(items, section + " Packs");
      else if (cardFileBrowser.browser && typeof cardFileBrowser.browser.renderItems === "function") cardFileBrowser.browser.renderItems(items, section + " Packs");
    });
    return true;
  },

  // Returns the concrete /gallery request contract for a clicked sidebar row.
  // Rows such as Source/Image, Steam/Workshop, Conversations/Recents, and
  // Vault/In Processing are filters over the UCI tree, not folders named by
  // their labels.  They must refresh the scope root instead of selecting a
  // non-existent folder such as "Recents" or "source-image".
  getScopeForSidebarRow: function (sectionKey, folderName, rowEl) {
    var section = String(sectionKey || "").toLowerCase().trim();
    var folder = String(folderName || "").trim();
    var folderKey = folder.toLowerCase().replace(/_/g, "-").replace(/\s+/g, "-");
    var sourceScope = (rowEl && rowEl.getAttribute) ? rowEl.getAttribute("data-collection-source-scope") : "";
    sourceScope = this.normalizeSourceCardScope(sourceScope || folder);

    if (sourceScope) return { scope: sourceScope, parent: "", folder: "", rootBrowse: true };

    if (section === "steam stuff" || section === "steam" || section === "packs") {
      if (this.isStoryPackCatalogRow && this.isStoryPackCatalogRow(folder)) {
        return { scope: "story-packs", parent: folderKey === "story-packs" ? "Stories" : folder, folder: "", rootBrowse: true };
      }
      if (this.isSteamPackRow && this.isSteamPackRow(folder)) return { scope: "steam-packs", parent: this.normalizePackSectionName(folder), folder: "", rootBrowse: true };
      if (folderKey === "workshop" || folderKey === "workshops") return { scope: "workshop", parent: "", folder: "", rootBrowse: true };
      if (folderKey === "trading-cards" || folderKey === "trading") return { scope: "steam-trading", parent: "", folder: "", rootBrowse: true };
      if (folderKey === "mods") return { scope: "steam-mods", parent: "", folder: "", rootBrowse: true };
      if (folderKey === "packs") return { scope: "steam-packs", parent: "", folder: "", rootBrowse: true };
      return { scope: "steam", parent: "", folder: folder, rootBrowse: false };
    }

    if (section === "stories") {
      return { scope: "stories", parent: folder, folder: "", rootBrowse: true };
    }

    if (section === "conversations") {
      if (folderKey === "recents" || folderKey === "recent") return { scope: "conversations", parent: "", folder: "", rootBrowse: true };
      return { scope: "conversation-placeholder", parent: "", folder: "", rootBrowse: true };
    }

    if (section === "vault") {
      if (folderKey === "vault") return { scope: "vault", parent: "", folder: "", rootBrowse: true };
      if (folderKey === "magic-the-gathering" || folderKey === "magic") return { scope: "magic", parent: "", folder: "", rootBrowse: true };
      if (folderKey === "pokemon" || folderKey === "pokémon") return { scope: "pokemon", parent: "", folder: "", rootBrowse: true };
      if (folderKey === "yugioh!" || folderKey === "yugioh" || folderKey === "yu-gi-oh!") return { scope: "yugioh", parent: "", folder: "", rootBrowse: true };
      if (folderKey === "baseball") return { scope: "baseball", parent: "", folder: "", rootBrowse: true };
      if (folderKey === "cards") return { scope: "cards", parent: "", folder: "", rootBrowse: true };
      if (folderKey === "in-processing") return { scope: "source", parent: "", folder: "", rootBrowse: true };
      return { scope: "vault", parent: "", folder: folder, rootBrowse: false };
    }

    if (section === "experience cards") section = "tcg";
    var contract = this.getScopeForSectionKey(section);
    if (!contract) return null;
    return { scope: contract.scope, parent: contract.parent || "", folder: folder, rootBrowse: false };
  },

  // Returns scope/parent for a section key.
  getScopeForSectionKey: function (sectionKey) {
    var key = String(sectionKey || "").toLowerCase().trim();
    switch (key) {
      case "control":
        return { scope: "control", parent: "" };
      case "source":
        return { scope: "source", parent: "" };
      case "craftmaster":
        return { scope: "craftmaster", parent: "" };
      case "tcg":
      case "experience cards":
        return { scope: "tcg", parent: "" };
      case "packs":
      case "steam":
        return { scope: "steam", parent: "" };
      case "vault":
        return { scope: "vault", parent: "" };
      case "collections":
        return { scope: "collections", parent: "" };
      case "conversations":
        return { scope: "conversations", parent: "" };
      default:
        return null;
    }
  },

  // Project selection is an explicit native Code Story command, never a Forge template.
  openIFProject: async function (project) {
    var cinter = window.Cinter;
    var storyId = String(project && project.story_id || '').trim();
    if (!storyId || !cinter) return;
    try {
      if (window.CINTERFORGE_DESKTOP_HOST !== true) throw new Error('Opening projects requires Terminal');
      if (window.CinterForgeDesktop && !window.CinterForgeDesktop.entitled('Code')) throw new Error('Code entitlement required');
      var headers = {'Content-Type': 'application/json'};
      var token = document.documentElement.dataset.cphToken;
      if (token) headers['X-CPH-Token'] = token;
      var response = await fetch('/api/code/story/open', {method: 'POST', headers, credentials: 'same-origin', body: JSON.stringify({story_id: storyId})});
      var result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'Unable to open Story in Code');
      // The existing Code action queue owns workbench activation and reload.
    } catch (error) {
      console.error('[Collection.Projects]', error);
      cinter.UpdateStatusBar('Open in Code failed: ' + error.message);
    }
  },

  // Load Projects from IFPlayer's authoritative catalog on the shared server.
  loadIFProjects: async function (section) {
    section = section === 'stories' ? 'stories' : 'projects';
    var panel = this.getSidebarSectionByKey(section, 0);
    if (!panel) {
      console.error('[Collection.Projects] Projects panel not found');
      return;
    }

    // Empty Hugo node lists render an empty tree. Locate the panel body and
    // create its list rather than assuming a nonempty static tree exists.
    var body = panel.querySelector(':scope > .collection-panel__body') ||
      panel.querySelector('[data-panel-content]') ||
      panel.querySelector('.collection-sidebar-panel__body');
    if (!body) {
      console.error('[Collection.Projects] Projects panel body not found');
      return;
    }

    // Reuse the sidebar's runtime tree structure so its existing styles apply.
    var list = this.ensureSidebarChildrenGroup(panel);
    if (!list) {
      console.error('[Collection.Projects] Unable to create project list');
      return;
    }

    var controller = this;

    console.info('[Collection.Projects] requesting /ifplayer/api/projects');
    try {
      var response = await fetch('/ifplayer/api/projects', { cache: 'no-store' });
      if (!response.ok) {
        throw new Error('IFPlayer projects HTTP ' + response.status);
      }

      var payload = await response.json();
      if (!Array.isArray(payload.projects)) {
        throw new Error('Invalid IFPlayer project catalog');
      }

      list.replaceChildren();
      payload.projects.forEach(function (project) {
        var item = document.createElement('li');
        item.className = 'promptcard-tree__item';
        item.dataset.collectionCardSection = section;
        item.dataset.collectionCardFolder = project.title;
        item.dataset.ifplayerStoryId = project.story_id;

        var row = document.createElement('div');
        row.className = 'promptcard-tree__row';
        row.style.cssText = 'height:22px;min-height:22px;align-items:center;cursor:pointer;padding-top:0;padding-bottom:0;';
        row.dataset.collectionCardSection = section;
        row.dataset.collectionCardFolder = project.title;
        row.dataset.ifplayerStoryId = project.story_id;

        var label = document.createElement('span');
        label.className = 'promptcard-tree__label';
        var title = document.createElement('span');
        title.className = 'promptcard-tree__text';
        title.textContent = project.title;
        title.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block;font-size:12px;line-height:22px;';
        label.style.cssText = 'min-width:0;flex:1;white-space:nowrap;overflow:hidden;';
        row.title = project.title;
        label.appendChild(title);
        row.appendChild(label);
        row.addEventListener('click', function (event) {
          event.preventDefault();
          event.stopPropagation();
          if (section === 'projects') controller.openIFProject(project);
          else {
            var browser = controller._cardFileBrowser;
            if (browser) {
              browser.options.scope = 'stories';
              browser.options.parent = project.story_id;
              if (browser.state) browser.state.selectedFolder = null;
              browser.renderItems([], project.title);
              controller.gCinter?.UpdateStatusBar?.('Earned Story Cards are not yet exposed by the local player inventory.');
            }
          }
        }, true);
        item.appendChild(row);
        list.appendChild(item);
      });
      console.info('[Collection.Projects] rendered ' + payload.projects.length + ' projects');
    } catch (error) {
      console.error('[Collection.Projects] IFPlayer catalog failed', error);
      list.replaceChildren();
      var failure = document.createElement('li');
      failure.textContent = 'IFPlayer projects unavailable';
      list.appendChild(failure);
    }
  },

  // ============================================================
  //  Public API Summary
  // ============================================================

  // Initialize the controller with references.
  init: function (cinter) {
    this.gCinter = cinter;
    this.initSectionActionRegistry();
    // Collection constructs its controller before the workspace DOM is mounted.
    // Load on the native details toggle, when the actual Projects panel exists.
    if (!this._ifProjectsToggleListener) {
      var controller = this;
      this._ifProjectsToggleListener = function (event) {
        var panel = event.target;
        if (!panel || !panel.matches || !panel.matches('[data-section-key="projects"], [data-section-key="stories"]')) {
          return;
        }
        if (panel.open) {
          controller.loadIFProjects(panel.dataset.sectionKey);
        }
      };
      document.addEventListener('toggle', this._ifProjectsToggleListener, true);
    }
    return this;
  }
};
