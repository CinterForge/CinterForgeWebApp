/*
CardFileBrowser
---------------
Lightweight card-file browser component. Renders the media folder tree and the
associated file lists by calling the Cinter HTTP `gallery` command (read-only).
*/
(function (global) {
  "use strict";

  function markThumbError(img) {
    img.dataset.thumbState = "error";
    img.hidden = true;
    if (img.__thumbPlaceholder) img.__thumbPlaceholder.hidden = false;
  }

  function setImgSrcSafely(img, dataUrl, reqId) {
    if (img.__thumbReqId !== reqId) return;

    img.hidden = false;
    if (img.__thumbPlaceholder) img.__thumbPlaceholder.hidden = true;

    img.onload = function () {
      if (img.__thumbReqId !== reqId) return;
      // A decode failure can race the load event (notably for the temporary
      // blob URLs used by the Story gallery).  The load event is authoritative
      // here: restore the image and keep the fallback placeholder out of the
      // thumbnail so the two layers cannot be shown together.
      img.hidden = false;
      if (img.__thumbPlaceholder) img.__thumbPlaceholder.hidden = true;
      img.dataset.thumbState = "loaded";
    };
    img.onerror = function () {
      if (img.__thumbReqId !== reqId) return;
      var fallback = img.getAttribute("data-fallback-src") || "";
      if (fallback && fallback !== img.src) {
        img.dataset.thumbState = "loading";
        img.src = fallback;
        return;
      }
      markThumbError(img);
    };

    const oldSrc = img.src;
    img.dataset.thumbState = "loading";
    img.src = dataUrl;

    if (typeof oldSrc === "string" && oldSrc.startsWith("blob:")) {
      // Defer revocation slightly to let the browser paint thread handle transitions safely
      setTimeout(function () {
        URL.revokeObjectURL(oldSrc);
      }, 100);
    }

    if (typeof img.decode === "function") {
      img.decode().catch(() => {
        // Some browsers reject decode() even though the image subsequently
        // loads successfully.  Do not replace an already decoded image with
        // the placeholder in that race.
        if (img.__thumbReqId === reqId && !(img.complete && img.naturalWidth > 0)) markThumbError(img);
      });
    }
  }

  function safeSteamDisplayFolderLabel(value) {
    value = String(value || "").trim().replace(/[\\/:]/g, "_");
    value = value.replace(/[\x00-\x1f\x7f]+/g, "_").replace(/\s+/g, " ").replace(/^[ ._]+|[ ._]+$/g, "");
    return value || "Unknown";
  }

  function currentSteamVisibleName() {
    var cinter = global.Cinter || global.cinter || global.gCinter || null;
    var candidates = [
      cinter && (cinter.gSteamDisplayName || cinter.gSteamName || cinter.gSteamUser),
      global.app_mode && (global.app_mode.steam_display_name || global.app_mode.steam_name || global.app_mode.steam_user),
      global.CinterForgeAppMode && (global.CinterForgeAppMode.steam_display_name || global.CinterForgeAppMode.steam_name || global.CinterForgeAppMode.steam_user)
    ];
    for (var i = 0; i < candidates.length; i++) {
      var value = String(candidates[i] || "").trim();
      if (value) return value;
    }
    return "";
  }

  function normalizeStoryGenreKey(value) {
    return String(value || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  function storyGenreColors(value) {
    var key = normalizeStoryGenreKey(value);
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
  }

  function currentUserCardRootFolder(publisher) {
    var label = safeSteamDisplayFolderLabel(currentSteamVisibleName());
    var pub = String(publisher || "").trim();
    if (!pub) return "";
    if (label.toLowerCase() === pub.toLowerCase()) {
      console.error("[CardFileBrowser][FATAL] Steam visible name is missing; refusing legacy Cards/<publisher> path", { publisher: pub });
      return "";
    }
    return label + " (" + pub + ")";
  }

  function parseCardUciFilename(fileName) {
    var raw = String(fileName || "").trim();
    if (!raw) return null;
    var clean = raw.replace(/\.(jpe?g|png|json)$/i, "");

    // Use the shared UCI parser when it is loaded.  That keeps browser-side path
    // reconstruction aligned with CinterUCI.js instead of maintaining another
    // ad-hoc type-code scanner here.
    if (typeof global.UCI === "function") {
      try {
        var parsedUci = new global.UCI(clean);
        var parserType = String(parsedUci.type_code || parsedUci.typeCode || "").toUpperCase();
        var parserDate = parsedUci.date_string || parsedUci.date || "";
        var parserPublisher = parsedUci.publisher || parsedUci.publisher_id || clean.slice(0, 6);
        var parserIsRegistry = !!parsedUci.is_source_registry_uci || /^(SCRY|PTCG|YGDB)$/.test(parserType);
        var parserIsGenerated = !!parsedUci.is_generated_card_uci || (!!parserDate && !parserIsRegistry);
        if (parserType && (parserIsGenerated || parserIsRegistry)) {
          return {
            raw: raw,
            clean: parsedUci.getCardUCIString ? parsedUci.getCardUCIString() : clean,
            publisher: parserPublisher,
            type: parserType,
            date: parserDate,
            setCode: parsedUci.set_code || parsedUci.setCode || parsedUci.identifier || "",
            isGenerated: parserIsGenerated,
            isRegistry: parserIsRegistry
          };
        }
      } catch (e) {
        console.warn("[CardFileBrowser] UCI parser rejected card filename", { file: raw, error: e && e.message ? e.message : e });
      }
    }

    if (global.Cinter && typeof global.Cinter.ParseGeneratedCardUci === "function") {
      var parsedGenerated = global.Cinter.ParseGeneratedCardUci(clean);
      if (parsedGenerated) {
        return {
          raw: raw,
          clean: parsedGenerated.uci || clean,
          publisher: parsedGenerated.publisher || clean.slice(0, 6),
          type: String(parsedGenerated.type || "").toUpperCase(),
          date: parsedGenerated.date || "",
          setCode: "",
          isGenerated: true,
          isRegistry: false
        };
      }
    }

    var generated = /^([A-Za-z0-9]{6})([A-Za-z0-9]{4})([0-9]{8})([^#]+)#(.+)$/.exec(clean);
    if (generated) {
      return { raw: raw, clean: clean, publisher: generated[1], type: generated[2].toUpperCase(), date: generated[3], setCode: "", isGenerated: true, isRegistry: false };
    }
    var registry = /^([A-Za-z0-9]{6})(SCRY|PTCG|YGDB)([0-9]{4})([^#]+)#(.+)$/i.exec(clean);
    if (registry) {
      return { raw: raw, clean: clean, publisher: registry[1], type: registry[2].toUpperCase(), date: registry[3], setCode: registry[4], isGenerated: false, isRegistry: true };
    }

    return null;
  }

  function returnedFolderIsStrictUserCardPath(folderName, parsed) {
    var folder = String(folderName || "").replace(/\\/g, "/").replace(/^Cards\//i, "").replace(/^\/+|\/+$/g, "");
    if (!folder || !parsed) return false;
    var parts = folder.split("/").filter(Boolean);
    if (parts.length < 3) return false;

    // The physical folder identifies where the card is stored; the UCI publisher
    // identifies who minted it. They are intentionally allowed to differ for
    // received cards and for cards retained after an account-hash correction.
    // Trust the folder returned by the storage service when its type/date shape
    // matches the parsed UCI instead of rebuilding a path from the UCI publisher.
    if (String(parts[1] || "").toUpperCase() !== String(parsed.type || "").toUpperCase()) return false;
    if (parsed.isGenerated) return String(parts[2] || "") === String(parsed.date || "");
    if (parsed.isRegistry) return parts.length >= 3;
    return false;
  }

  function deriveStrictCardPathFromUciFilename(fileName, returnedFolderName) {
    var parsed = parseCardUciFilename(fileName);
    if (!parsed) return null;

    if (returnedFolderIsStrictUserCardPath(returnedFolderName, parsed)) {
      return "user?/Cards/" + String(returnedFolderName || "").replace(/\\/g, "/").replace(/^Cards\//i, "").replace(/^\/+|\/+$/g, "") + "/" + parsed.raw;
    }

    var userRoot = currentUserCardRootFolder(parsed.publisher);
    if (!userRoot) return null;

    if (parsed.isRegistry) {
      return "user?/Cards/" + userRoot + "/" + parsed.type + "/" + parsed.date + parsed.setCode + "/" + parsed.raw;
    }

    if (parsed.isGenerated) {
      // Disk and URL storage use the visible Steam folder name:
      // Cards/CinterAI (1gyTCE)/<TYPE>/<YYYYMMDD>/<UCI>.jpg.
      // The UCI string itself keeps the six-character publisher prefix.
      return "user?/Cards/" + userRoot + "/" + parsed.type + "/" + parsed.date + "/" + parsed.raw;
    }

    return null;
  }

  function makeAiUrl(base, folder, file) {
    const p = new URLSearchParams();
    p.set("folder", folder);
    p.set("file", file);
    p.set("_", Date.now());
    return base.replace(/\/$/, "") + "/ai?" + p.toString();
  }

  function loadAiImageAsObjectUrl(url) {
    if (window.CinterBridge && CinterBridge.enabled && typeof CinterBridge.request === "function") {
      return CinterBridge.request("http.get", { url, type: "arraybuffer" })
        .then((resp) => {
          const payload = (resp && resp.result) ? resp.result : resp;
          if (!payload || payload.ok === false) throw new Error(payload?.error || "http.get failed");

          const b64 = payload.response_data || payload.bodyB64 || payload.b64;
          const mime = payload.mime || "image/jpeg";
          if (typeof b64 !== "string" || !b64.length) throw new Error("http.get: missing base64 payload");

          const bin = atob(b64);
          const u8 = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i) & 0xff;

          const blob = new Blob([u8], { type: mime });
          return URL.createObjectURL(blob);
        })
        .catch((e) => {
          console.warn("AI image via bridge failed; falling back to fetch:", e);
          return fetchFallback(url);
        });
    }
    return fetchFallback(url);
  }

  function fetchFallback(url) {
    return fetch(url, { cache: "no-store" })
      .then(r => {
        if (!r.ok) throw new Error("ai fetch failed " + r.status);
        return r.blob();
      })
      .then(blob => URL.createObjectURL(blob));
  }

  function normalizeBaseList(baseUrls) {
    var result = [];
    if (!Array.isArray(baseUrls)) {
      baseUrls = baseUrls ? [baseUrls] : [];
    }
    for (var i = 0; i < baseUrls.length; i++) {
      var url = baseUrls[i];
      if (!url) continue;
      url = url.replace(/\/+$/, "");
      result.push(url);
    }
    if (!result.length) {
      var host = window.location && window.location.hostname ? window.location.hostname : "127.0.0.1";
      var origin = window.location && window.location.protocol ? window.location.protocol : "http:";
      result.push(origin + "//" + host + ":" + (window.location && window.location.port ? window.location.port : "20380"));
    }
    return result;
  }

  function createEl(tag, className) {
    var el = document.createElement(tag);
    if (className) {
      el.className = className;
    }
    return el;
  }

  function buildSpriteIconNode(name) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "sprite-icon cardfile-selection-icon");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    var use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", getSpriteSymbolId(name));
    use.setAttributeNS("http://www.w3.org/1999/xlink", "href", getSpriteSymbolId(name));
    svg.appendChild(use);
    return svg;
  }

  function getSpriteSymbolId(name) {
    var value = String(name || "").trim();
    if (!value) return "";
    if (value.charAt(0) === "#") return value;
    return "#icon-" + value.toLowerCase();
  }

  function isMagicBasicLandItem(item) {
    item = item || {};
    var snapshot = item.snapshot || {};
    var title = String(snapshot.card_name || snapshot.title || item.displayName || item.title || "").toLowerCase().trim();
    return title === "plains" || title === "island" || title === "swamp" || title === "mountain" || title === "forest" || title === "wastes";
  }

  function sanitizeIdSegment(value) {
    if (!value) return "item";
    return String(value).replace(/[^a-zA-Z0-9\-_:.]/g, "-");
  }

  function getFolderDisplayName(folder) {
    if (!folder) return "";
    return String(folder.displayName || folder.leaf || folder.name || "");
  }

  function getFolderGroup(folder) {
    if (!folder) return "Other";
    if (folder.group) return String(folder.group);
    var section = String(folder.section || "").toLowerCase();
    if (section === "control") return "Control Cards";
    if (section === "tcg") return "TCG";
    if (section === "craftmaster") return "CraftMaster";
    var name = String(folder.name || "").toUpperCase();
    if (name.indexOf("AICTRL-") === 0) return "Control Cards";
    if (name.indexOf("SRCI") === 0 || name.indexOf("SRCT") === 0 || name.indexOf("SRC3") === 0 || name.indexOf("SRCA") === 0 || name.indexOf("SRCV") === 0 || name.indexOf("SRCF") === 0) return "Source Cards";
    if (name.indexOf("TCG") === 0 || name.indexOf("EXPC") === 0) return "TCG";
    if (name.indexOf("CRAFTMASTER") === 0) return "CraftMaster";
    return "Other";
  }

  function getFolderGroupOrder(groupName) {
    var name = String(groupName || "").toLowerCase();
    if (name === "control cards" || name === "control") return 0;
    if (name === "tcg") return 1;
    if (name === "craftmaster") return 2;
    return 99;
  }

  function getSteamStuffFolderNames() {
    return ["Mods", "Packs", "Workshop", "Trading Cards"];
  }

  function getCollectionBadgeTargets() {
    return [
      // Steam catalog rows are explicit product buckets.  Only Workshop maps to
      // generated WRKS cards today; Mods, Packs, and Steam digital Trading Cards
      // deliberately stay empty until their install/API sources exist.
      { section: "steam stuff", folder: "Mods", scope: "steam-mods", parent: "" },
      { section: "steam stuff", folder: "Packs", scope: "steam-packs", parent: "" },
      { section: "steam stuff", folder: "Workshop", scope: "workshop", parent: "" },
      { section: "steam stuff", folder: "Trading Cards", scope: "steam-trading", parent: "" },
      { section: "conversations", folder: "Recents", scope: "conversations", parent: "" },
      { section: "vault", folder: "Magic The Gathering", scope: "magic", parent: "" },
      { section: "vault", folder: "Pokemon", scope: "pokemon", parent: "" },
      { section: "vault", folder: "YuGiOh!", scope: "yugioh", parent: "" },
      // Vault/Cards means all locally generated/user cards, not Steam's earned
      // digital trading cards.
      { section: "vault", folder: "Cards", scope: "cards", parent: "" },
      { section: "vault", folder: "In Processing", scope: "source", parent: "" }
    ];
  }

  function isSourceScope(scope) {
    var value = String(scope || "").trim().toLowerCase();
    return value === "source" || value === "sources" || value === "source_cards" || value === "source-cards" ||
      value === "source-image" || value === "source-text" || value === "source-3d" ||
      value === "source-audio" || value === "source-video" || value === "source-file";
  }

  function countLabel(count, scope) {
    count = Number(count);
    if (!isFinite(count) || count < 0) count = 0;
    var noun = isSourceScope(scope) ? "card" : "image";
    return count === 1 ? ("1 " + noun) : (count + " " + noun + "s");
  }

  function countGalleryCardItems(payload) {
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
  }

  // ============================================================================
  // CardFileBrowser Constructor
  // ============================================================================

  function CardFileBrowser(cinter, rootEl, options) {
    if (!rootEl) return;

    this._reqFolders = 0;
    this._reqItems = 0;
    this.gCinter = cinter;
    this.root = rootEl;
    this.options = Object.assign({
      scope: "cards",
      baseUrl: null,
      baseUrls: null,
      imageBase: null,
      selectionMode: false,
      selectionMultiple: true,
      folderFilter: null,
      itemFilter: null,
      itemSort: null,
      itemGroupLabel: null,
      galleryTitleLabel: null,
      galleryQueryState: null,
      allFolderContentsMode: false,
      allowMetadataItems: false,
      suppressGlobalCommand: false
    }, options || {});

    this.baseUrls = normalizeBaseList(this.options.baseUrls || this.options.baseUrl);
    this.imageBase = this.options.imageBase ? normalizeBaseList([this.options.imageBase])[0] : (this.baseUrls.length ? this.baseUrls[0] : "");
    this.state = {
      folders: [],
      selectedFolder: null,
      isLoading: false,
      latestFolder: null,
      items: []
    };
    this.selectedEntries = Object.create(null);
    this.refreshTimers = [];
    this._steamStuffBadgeReq = 0;
    this._sidebarBadgeReq = 0;
    this._controlTreeReq = 0;
    this._galleryRenderGeneration = 0;
    this._galleryObjectUrls = new Set();
    this._galleryAbortControllers = new Set();

    this.treeList = this.root.querySelector("[data-cardfile-tree]");
    if (!this.treeList && this.root.id) {
      this.treeList = document.querySelector("[data-cardfile-tree][data-cardfile-owner=\"" + this.root.id + "\"]");
    }
    this.gallerySection = this.root.querySelector("[data-cardfile-gallery]");
    this.galleryTitle = this.root.querySelector("[data-cardfile-gallery-title]");
    this.galleryMeta = this.root.querySelector("[data-cardfile-gallery-meta]");
    this.galleryGrid = this.root.querySelector("[data-cardfile-gallery-grid]");
    this.fileList = this.root.querySelector("[data-cardfile-list]");
    this.emptyState = this.root.querySelector("[data-cardfile-empty]");
    this.statusEl = this.root.querySelector("[data-cardfile-status]");
    this.mainPanel = this.root.querySelector("[data-cardfile-main]");

    this._boundTreeHandler = this.onTreeClick.bind(this);
    this._boundCollectionTreeHandler = this.onCollectionTreeClick.bind(this);
    this._boundRefreshHandler = this.onGenerationEvent.bind(this);
    this._boundWorkshopCardCreatedHandler = this.onWorkshopCardCreated.bind(this);

    if (this.treeList) {
      this.treeList.addEventListener("click", this._boundTreeHandler);
      this.treeList.__cardFileBrowserTreeHandlerBound = true;
    }
    this.controlTreeList = this.treeList || null;

    document.addEventListener("click", this._boundCollectionTreeHandler, false);
    document.addEventListener("generate:state", this._boundRefreshHandler);
    document.addEventListener("cinterforge:workshop-card-created", this._boundWorkshopCardCreatedHandler, false);

    this.refresh();
    this.updateSteamStuffBadges();
    this.updateCollectionSidebarBadges();
  }

  CardFileBrowser.prototype.onGenerationEvent = function (evt) {
    const phase = evt?.detail?.phase;
    if (!phase) return;

    if (phase === "complete" && !this._lastWasComplete) {
      this._lastWasComplete = true;
      this.scheduleRefresh(750);
      this.updateSteamStuffBadges();
      this.updateCollectionSidebarBadges();
    }
    if (phase !== "complete") {
      this._lastWasComplete = false;
    }
  };

  CardFileBrowser.prototype.selectSteamStuffRow = function (folderName) {
    var wanted = String(folderName || "").trim().toLowerCase();
    if (!wanted) return;

    var rows = document.querySelectorAll("[data-collection-card-section='steam stuff'][data-collection-card-folder], [data-collection-card-section='Steam Stuff'][data-collection-card-folder]");
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var folder = String(row.getAttribute("data-collection-card-folder") || "").trim().toLowerCase();
      var selected = folder === wanted;
      var item = row.closest ? row.closest(".collection-tree__item") : null;
      var target = item || row;
      if (target && target.classList) {
        if (selected) target.classList.add("is-selected");
        else target.classList.remove("is-selected");
      }
    }
  };

  CardFileBrowser.prototype.showSteamWorkshop = function () {
    this.options.scope = "workshop";
    this.options.parent = "";
    this.state.selectedFolder = null;
    this.state.latestFolder = null;
    this.selectSteamStuffRow("Workshops");
    this.updateSteamStuffBadges();
    this.updateCollectionSidebarBadges();
    this.refresh();
  };

  CardFileBrowser.prototype.onWorkshopCardCreated = function (evt) {
    var detail = evt && evt.detail ? evt.detail : {};
    if (detail && detail.ok === false) return;

    var self = this;
    setTimeout(function () {
      self.showSteamWorkshop();
    }, 250);
  };

  CardFileBrowser.prototype.onTreeClick = function (evt) {
    var target = evt.target;
    if (!target) return;
    if (target.closest && target.closest("[data-collection-card-section][data-collection-card-folder]")) return;
    var button = target.closest("[data-cardfile-folder]");
    if (!button) return;
    var folder = button.getAttribute("data-cardfile-folder");
    if (folder) {
      this.options.scope = "control";
      this.options.parent = "";
      this.treeList = this.ensureControlTreeList() || this.treeList;
      this.selectFolder(folder);
    }
  };

  CardFileBrowser.prototype.resolveCollectionSidebarScope = function (sectionName, folderName) {
    var section = String(sectionName || "").trim().toLowerCase();
    var folder = String(folderName || "").trim();
    var key = folder.toLowerCase().replace(/_/g, "-").replace(/\s+/g, "-");

    if (section === "steam stuff" || section === "steam") {
      if (key === "workshop" || key === "workshops") return { scope: "workshop", parent: "" };
      if (key === "mods") return { scope: "steam-mods", parent: "" };
      if (key === "packs") return { scope: "steam-packs", parent: "" };
      if (key === "trading-cards" || key === "trading-card") return { scope: "steam-trading", parent: "" };
      return null;
    }

    if (section === "conversations") {
      // Recents is the only live Conversations browser today.  Other rows stay
      // visible as Kevin's design placeholders and intentionally do not route.
      if (key === "recents") return { scope: "conversations", parent: "" };
      return null;
    }

    if (section === "vault") {
      if (key === "magic-the-gathering" || key === "magic") return { scope: "magic", parent: "" };
      if (key === "pokemon") return { scope: "pokemon", parent: "" };
      if (key === "yugioh!" || key === "yugioh" || key === "yu-gi-oh") return { scope: "yugioh", parent: "" };
      if (key === "cards") return { scope: "cards", parent: "" };
      if (key === "in-processing") return { scope: "source", parent: "" };
      return null;
    }

    return null;
  };

  CardFileBrowser.prototype.selectCollectionSidebarRow = function (sectionName, folderName) {
    var wantedSection = String(sectionName || "").trim().toLowerCase();
    var wantedFolder = String(folderName || "").trim().toLowerCase();
    if (!wantedSection || !wantedFolder) return;
    var rows = document.querySelectorAll("[data-collection-card-section][data-collection-card-folder]");
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var section = String(row.getAttribute("data-collection-card-section") || "").trim().toLowerCase();
      var folder = String(row.getAttribute("data-collection-card-folder") || "").trim().toLowerCase();
      var selected = section === wantedSection && folder === wantedFolder;
      var item = row.closest ? row.closest(".collection-tree__item,.card__row") : null;
      var target = item || row;
      if (target && target.classList) {
        if (selected) target.classList.add("is-selected");
        else if (section === wantedSection) target.classList.remove("is-selected");
      }
    }
  };

  CardFileBrowser.prototype.onCollectionTreeClick = function (evt) {
    var target = evt && evt.target ? evt.target : null;
    if (!target || !target.closest) return;

    var row = target.closest("[data-collection-card-section][data-collection-card-folder]");
    if (!row) return;

    var section = String(row.getAttribute("data-collection-card-section") || "").trim().toLowerCase();
    var folder = String(row.getAttribute("data-collection-card-folder") || "").trim();
    if (!folder) return;

    var route = this.resolveCollectionSidebarScope(section, folder);
    if (!route) return;

    this.options.scope = route.scope;
    this.options.parent = route.parent || "";
    this.state.selectedFolder = null;
    this.state.latestFolder = null;
    this.selectCollectionSidebarRow(section, folder);

    this.refresh();
    this.updateSteamStuffBadges();
    this.updateCollectionSidebarBadges();
  };

  CardFileBrowser.prototype.findSteamStuffRow = function (folderName) {
    var wanted = String(folderName || "").trim().toLowerCase();
    if (!wanted) return null;
    var rows = document.querySelectorAll("[data-collection-card-section][data-collection-card-folder]");
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var section = String(row.getAttribute("data-collection-card-section") || "").trim().toLowerCase();
      var folder = String(row.getAttribute("data-collection-card-folder") || "").trim().toLowerCase();
      if (section === "steam stuff" && folder === wanted) return row;
    }
    return null;
  };

  CardFileBrowser.prototype.setSteamStuffBadge = function (folderName, count) {
    var row = this.findSteamStuffRow(folderName);
    if (!row) return;

    var displayCount = Number(count);
    if (!isFinite(displayCount) || displayCount < 0) displayCount = 0;

    var badge = row.querySelector(".badge");
    // Keep zero badges visible.  These rows are fixed navigation buckets, so a
    // missing badge looks like a wiring failure rather than an empty category.
    if (!badge) {
      badge = createEl("span", "badge");
      var rowBody = row.matches && row.matches(".collection-tree__row") ? row : row.querySelector(".collection-tree__row");
      (rowBody || row).appendChild(badge);
    }
    badge.textContent = String(displayCount);
  };

  CardFileBrowser.prototype.findCollectionSidebarRow = function (sectionName, folderName) {
    var wantedSection = String(sectionName || "").trim().toLowerCase();
    var wantedFolder = String(folderName || "").trim().toLowerCase();
    if (!wantedSection || !wantedFolder) return null;

    var rows = document.querySelectorAll("[data-collection-card-section][data-collection-card-folder]");
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var section = String(row.getAttribute("data-collection-card-section") || "").trim().toLowerCase();
      var folder = String(row.getAttribute("data-collection-card-folder") || "").trim().toLowerCase();
      if (section === wantedSection && folder === wantedFolder) return row;
    }
    return null;
  };

  CardFileBrowser.prototype.setCollectionSidebarBadge = function (sectionName, folderName, count) {
    var row = this.findCollectionSidebarRow(sectionName, folderName);
    if (!row) return;

    var displayCount = Number(count);
    if (!isFinite(displayCount) || displayCount < 0) displayCount = 0;

    var badge = row.querySelector(".badge");
    // Keep zero badges visible.  These rows are fixed navigation buckets, so a
    // missing badge looks like a wiring failure rather than an empty category.
    if (!badge) {
      badge = createEl("span", "badge");
      var rowBody = row.matches && row.matches(".collection-tree__row") ? row : row.querySelector(".collection-tree__row");
      (rowBody || row).appendChild(badge);
    }
    badge.textContent = String(displayCount);
  };

  CardFileBrowser.prototype.updateCollectionSidebarBadges = function () {
    if (!this.gCinter || typeof this.gCinter.GetFolderList !== "function") return;

    var targets = getCollectionBadgeTargets();
    var req = ++this._sidebarBadgeReq;
    var self = this;

    for (var i = 0; i < targets.length; i++) {
      (function (target) {
        self.gCinter.GetFolderList(function (payload) {
          if (req !== self._sidebarBadgeReq) return;
          self.setCollectionSidebarBadge(target.section, target.folder, countGalleryCardItems(payload));
        }, { scope: target.scope, parent: target.parent || "" });
      })(targets[i]);
    }
  };

  CardFileBrowser.prototype.updateSteamStuffBadges = function () {
    if (!this.gCinter || typeof this.gCinter.GetFolderList !== "function") return;

    var folders = getSteamStuffFolderNames();
    var req = ++this._steamStuffBadgeReq;
    var self = this;

    for (var i = 0; i < folders.length; i++) {
      (function (folderName) {
        self.gCinter.GetFolderList(function (payload) {
          if (req !== self._steamStuffBadgeReq) return;
          self.setSteamStuffBadge(folderName, countGalleryCardItems(payload));
        }, { scope: "steam", parent: folderName });
      })(folders[i]);
    }
  };

  CardFileBrowser.prototype.scheduleRefresh = function (delayMs) {
    if (this._refreshTimer) {
      clearTimeout(this._refreshTimer);
      this._refreshTimer = null;
    }
    this._refreshTimer = setTimeout(() => {
      this._refreshTimer = null;
      this.refresh();
    }, delayMs ?? 2000);
  };

  CardFileBrowser.prototype.ensureControlTreeList = function () {
    var tree = this.controlTreeList || this.treeList || null;
    if ((!tree || (tree.isConnected === false)) && this.root) {
      try { tree = this.root.querySelector("[data-cardfile-tree]") || null; } catch (_) { tree = null; }
      if (!tree && this.root.id) {
        try { tree = document.querySelector("[data-cardfile-tree][data-cardfile-owner=\"" + this.root.id + "\"]") || null; } catch (_) { tree = null; }
      }
    }

    if (tree) {
      this.controlTreeList = tree;
      if (!tree.__cardFileBrowserTreeHandlerBound && this._boundTreeHandler) {
        try {
          tree.addEventListener("click", this._boundTreeHandler);
          tree.__cardFileBrowserTreeHandlerBound = true;
        } catch (_) { }
      }
    }
    return tree || null;
  };

  CardFileBrowser.prototype.refreshControlTree = function () {
    var tree = this.ensureControlTreeList();
    if (!tree || !this.gCinter || typeof this.gCinter.GetFolderList !== "function") return;

    var req = ++this._controlTreeReq;
    this.gCinter.GetFolderList((payload) => {
      if (req !== this._controlTreeReq) return;

      var folders = Array.isArray(payload && payload.folders) ? payload.folders : [];
      var previousTree = this.treeList;
      var previousFolders = this.state.folders;
      var previousSelected = this.state.selectedFolder;
      var previousLatest = this.state.latestFolder;
      var previousSuppress = this._suppressAutoSelectLatest;

      try {
        this.treeList = tree;
        this.state.folders = folders;
        this.state.selectedFolder = this.shouldRenderTreeForCurrentScope() ? previousSelected : "";
        this.state.latestFolder = "";
        this._suppressAutoSelectLatest = true;
        this.renderTree();
      } finally {
        this._suppressAutoSelectLatest = previousSuppress;
        this.treeList = previousTree || tree;
        this.state.folders = previousFolders;
        this.state.selectedFolder = previousSelected;
        this.state.latestFolder = previousLatest;
      }
    }, { scope: "control", parent: "" });
  };

  CardFileBrowser.prototype.shouldRenderTreeForCurrentScope = function () {
    var scope = String((this.options && this.options.scope) || "cards").toLowerCase();
    var parent = String((this.options && this.options.parent) || "").toLowerCase();
    return scope === "cards" || scope === "control" || scope === "control_cards" || scope === "ai" || scope === "aictrl" || parent === "aictrl-full";
  };

  CardFileBrowser.prototype.isFilterRootScope = function () {
    var scope = String((this.options && this.options.scope) || "cards").toLowerCase().replace(/_/g, "-");
    return scope === "workshop" || scope === "workshops" || scope === "steam-workshop" || scope === "steam-workshops"
      || scope === "trading" || scope === "trading-cards" || scope === "steam-trading" || scope === "steam-trading-cards"
      || scope === "steam-mods" || scope === "steam-packs"
      || scope === "dlc" || scope === "dlcs" || scope === "steam-dlc" || scope === "steam-dlcs"
      || scope === "tcg" || scope === "experience" || scope === "experience-cards"
      || scope === "craftmaster" || scope === "source" || scope.indexOf("source-") === 0
      || scope === "cards" || scope === "mycards" || scope === "my-cards" || scope === "vault-cards"
      || scope === "registry" || scope === "magic" || scope === "pokemon" || scope === "yugioh"
      || scope === "conversations" || scope === "conversation" || scope === "conversation-placeholder";
  };

  CardFileBrowser.prototype.refresh = function () {
    if (['published-packs', 'published-story-packs'].includes(this.options.scope)) return;
    const req = ++this._reqFolders;
    this._setBusy(true);

    this.gCinter.GetFolderList((payload) => {
      if (req !== this._reqFolders) return;

      const folders = Array.isArray(payload && payload.folders) ? payload.folders : [];
      this.state.folders = folders;

      if (this.shouldRenderTreeForCurrentScope()) {
        this.ensureControlTreeList();
        this.renderTree();
      } else {
        this.refreshControlTree();
      }

      try {
        this.root.dispatchEvent(new CustomEvent("cardfile:folders", {
          bubbles: true,
          detail: { folders: folders.slice() }
        }));
      } catch (_) { }

      var visibleFolders = this.getVisibleFolders();
      let initial = this.state.selectedFolder;
      var initialVisible = false;
      for (var vf = 0; vf < visibleFolders.length; vf++) {
        if (visibleFolders[vf] && visibleFolders[vf].name === initial) {
          initialVisible = true;
          break;
        }
      }
      if (!initialVisible) initial = "";
      if (!initial && visibleFolders.length) initial = visibleFolders[0].name;

      var scope = String((this.options && this.options.scope) || "cards").toLowerCase();
      var parent = String((this.options && this.options.parent) || "").trim();
      var rootItems = Array.isArray(payload && payload.items) ? payload.items : [];
      var isSteamCategoryView = (scope === "steam" || scope === "steam_cards" || scope === "steam_stuff") && !!parent;
      var isFilterRootView = typeof this.isFilterRootScope === "function" && this.isFilterRootScope();

      if (isSteamCategoryView) {
        this.renderItems(rootItems, parent);
        this._setStatus(rootItems.length ? "" : ("No files in " + parent + "."));
      } else if (isFilterRootView) {
        this.state.selectedFolder = null;
        this.renderItems(rootItems, "");
        this._setStatus(rootItems.length ? "" : "No files in this section.");
      } else if (this.options.allFolderContentsMode) {
        if (visibleFolders.length) {
          this.loadAllVisibleFolders(visibleFolders, { silent: true });
        } else {
          this.renderItems(rootItems, "");
          this._setStatus(rootItems.length ? "" : "No files in this section.");
        }
      } else if (initial) {
        this.selectFolder(initial, { silent: true });
      } else {
        this.renderItems(rootItems);
      }

      this._setBusy(false);
    }, { scope: this.options.scope || "cards", parent: this.options.parent || "" });
  };

  CardFileBrowser.prototype.getScope = function () {
    return this.options.scope || "cards";
  };

  CardFileBrowser.prototype.setScope = function (scope) {
    this.options.scope = scope;
    this.refresh();
  };

  CardFileBrowser.prototype.getState = function () {
    return {
      folders: this.state.folders || [],
      selectedFolder: this.state.selectedFolder,
      isLoading: this.state.isLoading,
      latestFolder: this.state.latestFolder,
      items: this.state.items || []
    };
  };

  CardFileBrowser.prototype.setState = function (partialState) {
    if (partialState.selectedFolder !== undefined) {
      this.state.selectedFolder = partialState.selectedFolder;
      this.highlightSelection();
    }
    if (partialState.folders !== undefined) {
      this.state.folders = partialState.folders;
    }
    if (partialState.items !== undefined) {
      this.state.items = partialState.items;
    }
  };

  CardFileBrowser.prototype.getOptions = function () {
    return Object.assign({}, this.options);
  };

  CardFileBrowser.prototype.setOptions = function (partialOptions) {
    partialOptions = partialOptions || {};
    Object.assign(this.options, partialOptions);
    if (partialOptions.scope !== undefined || partialOptions.parent !== undefined) {
      this.refresh();
    } else {
      var folderSelectionChanged = false;
      if (partialOptions.folderFilter !== undefined || partialOptions.allFolderContentsMode !== undefined) {
        if (this.shouldRenderTreeForCurrentScope()) this.renderTree();
        var visibleFolders = this.getVisibleFolders();
        if (this.options.allFolderContentsMode && visibleFolders.length) {
          folderSelectionChanged = true;
          this.loadAllVisibleFolders(visibleFolders, { silent: true });
        } else if (this.options.allFolderContentsMode && !visibleFolders.length) {
          folderSelectionChanged = true;
          this.renderItems([], "");
        }
        if (!folderSelectionChanged) {
          var selected = false;
          for (var f = 0; f < visibleFolders.length; f++) {
            if (visibleFolders[f] && visibleFolders[f].name === this.state.selectedFolder) {
              selected = true;
              break;
            }
          }
          if (!selected && visibleFolders.length) {
            folderSelectionChanged = true;
            this.selectFolder(visibleFolders[0].name, { silent: true });
          } else if (!visibleFolders.length) {
            folderSelectionChanged = true;
            this.renderItems([], "");
          } else {
            this.highlightSelection();
          }
        }
      }
      if (!folderSelectionChanged && (partialOptions.itemFilter !== undefined || partialOptions.itemSort !== undefined || partialOptions.itemGroupLabel !== undefined || partialOptions.galleryTitleLabel !== undefined)) {
        this.renderItems(this.state.items || [], this.state.selectedFolder || "");
      } else if (!folderSelectionChanged && (partialOptions.selectionMode !== undefined || partialOptions.selectionMultiple !== undefined)) {
        this.syncSelectionState();
      }
    }
  };

  CardFileBrowser.prototype.getTreeList = function () {
    return this.treeList;
  };

  CardFileBrowser.prototype.getGalleryGrid = function () {
    return this.galleryGrid;
  };

  CardFileBrowser.prototype.setGalleryBreadcrumb = function (label) {
    if (this.galleryTitle) this.galleryTitle.textContent = String(label || "No files found");
  };


  CardFileBrowser.prototype.dispatchEvent = function (event) {
    if (this.root) {
      this.root.dispatchEvent(event);
    }
  };

  CardFileBrowser.prototype.getLatestGalleryState = function () {
    return this.latestGalleryState || null;
  };

  CardFileBrowser.prototype.isSelectionModeEnabled = function () {
    return !!(this.options && this.options.selectionMode);
  };

  CardFileBrowser.prototype.getSelectionKeyForEntry = function (entry) {
    if (!entry) return "";
    return [
      String(entry.scope || ""),
      String(entry.parent || ""),
      String(entry.folder || ""),
      String(entry.file || entry.uci || "")
    ].join("|");
  };

  CardFileBrowser.prototype.entryFromCard = function (card) {
    if (!card || !card.getAttribute) return null;
    var sourceItem = card.__cardFileItem && typeof card.__cardFileItem === "object" ? card.__cardFileItem : {};
    var image = card.querySelector ? card.querySelector("img") : null;
    var file = String(card.getAttribute("data-cardfile-file") || card.getAttribute("data-cardInfo-file") || "").trim();
    var base = String(card.getAttribute("data-cardfile-uci") || card.getAttribute("data-cardInfo-base") || file.replace(/\.(jpg|jpeg)$/i, "")).trim();
    var explicitUrl = String(card.getAttribute("data-cardfile-url") || "").trim();
    var imageUrl = image ? String(image.getAttribute("src") || "").trim() : "";
    return Object.assign({}, sourceItem, {
      key: "",
      scope: String(card.getAttribute("data-cardfile-scope") || (this.options && this.options.scope) || "").trim(),
      parent: String(card.getAttribute("data-cardfile-parent") || card.getAttribute("data-cardInfo-parent") || "").trim(),
      folder: String(card.getAttribute("data-cardfile-folder") || card.getAttribute("data-cardInfo-folder") || "").trim(),
      file: file,
      base: base,
      uci: base || file.replace(/\.(jpg|jpeg)$/i, ""),
      kind: String(card.getAttribute("data-cardfile-kind") || "").trim(),
      role: String(card.getAttribute("data-cardfile-role") || "").trim(),
      title: String(card.getAttribute("data-cardfile-title") || card.getAttribute("data-assistant-title") || card.getAttribute("data-pack-title") || base || file || "Source card").trim(),
      imageUrl: imageUrl || explicitUrl,
      cardUrl: explicitUrl || imageUrl,
      item: sourceItem
    });
  };

  CardFileBrowser.prototype.entryFromDetail = function (detail) {
    if (!detail) return null;
    var file = String(detail.file || (detail.item && detail.item.name) || "").trim();
    var uci = String(detail.uci || file.replace(/\.(jpg|jpeg)$/i, "") || "").trim();
    return {
      key: "",
      scope: String(detail.scope || (this.options && this.options.scope) || "").trim(),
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

  CardFileBrowser.prototype.getSelectedEntries = function () {
    var entries = [];
    var keys = Object.keys(this.selectedEntries || {});
    for (var i = 0; i < keys.length; i++) {
      if (this.selectedEntries[keys[i]]) entries.push(this.selectedEntries[keys[i]]);
    }
    return entries;
  };

  CardFileBrowser.prototype.setSelectedEntries = function (entries, opts) {
    this.selectedEntries = Object.create(null);
    entries = Array.isArray(entries) ? entries : [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var key = this.getSelectionKeyForEntry(entry);
      if (!key) continue;
      entry.key = key;
      this.selectedEntries[key] = entry;
      if (!(this.options && this.options.selectionMultiple)) break;
    }
    this.syncSelectionState();
    if (!(opts && opts.silent)) this.dispatchSelectionChange();
  };

  CardFileBrowser.prototype.toggleSelectionEntry = function (entry, opts) {
    if (!entry) return;
    var key = this.getSelectionKeyForEntry(entry);
    if (!key) return;
    entry.key = key;
    if (this.selectedEntries[key]) {
      delete this.selectedEntries[key];
    } else {
      if (!(this.options && this.options.selectionMultiple)) this.selectedEntries = Object.create(null);
      this.selectedEntries[key] = entry;
    }
    this.syncSelectionState();
    if (!(opts && opts.silent)) this.dispatchSelectionChange(entry);
  };

  CardFileBrowser.prototype.clearSelection = function (opts) {
    this.selectedEntries = Object.create(null);
    this.syncSelectionState();
    if (!(opts && opts.silent)) this.dispatchSelectionChange();
  };

  CardFileBrowser.prototype.dispatchSelectionChange = function (changedEntry) {
    var selectedEntries = this.getSelectedEntries();
    var detail = {
      changedEntry: changedEntry || null,
      selectedEntries: selectedEntries,
      selectedCount: selectedEntries.length,
      queryState: this._getGalleryQueryState(),
      scope: this.options && this.options.scope ? this.options.scope : "",
      parent: this.options && this.options.parent ? this.options.parent : ""
    };
    try {
      this.root.dispatchEvent(new CustomEvent("cardfile:selectionchange", {
        bubbles: true,
        detail: detail
      }));
    } catch (_) { }
    try {
      this.root.dispatchEvent(new CustomEvent("gallery:selection-change", {
        bubbles: true,
        detail: detail
      }));
    } catch (_) { }
  };

  CardFileBrowser.prototype.syncSelectionState = function () {
    if (!this.galleryGrid || !this.galleryGrid.querySelectorAll) return;
    var enabled = this.isSelectionModeEnabled();
    var cards = this.galleryGrid.querySelectorAll("[name='cardfile-card']");
    for (var i = 0; i < cards.length; i++) {
      this.syncCardSelectionState(cards[i], enabled);
    }
  };

  CardFileBrowser.prototype.syncCardSelectionState = function (card, enabled) {
    if (!card) return;
    if (!enabled) {
      card.removeAttribute("data-cardfile-select-mode");
      card.removeAttribute("data-cardfile-selected");
      card.removeAttribute("aria-selected");
      if (card.classList) card.classList.remove("is-cardfile-selected");
      return;
    }

    var entry = this.entryFromCard(card);
    var key = this.getSelectionKeyForEntry(entry);
    var selected = !!(key && this.selectedEntries && this.selectedEntries[key]);
    card.setAttribute("data-cardfile-select-mode", "true");
    card.setAttribute("data-cardfile-selected", selected ? "true" : "false");
    card.setAttribute("aria-selected", selected ? "true" : "false");
    if (card.classList) card.classList.toggle("is-cardfile-selected", selected);
    this.ensureCardSelectionToggle(card, selected);
  };

  CardFileBrowser.prototype.ensureCardSelectionToggle = function (card, selected) {
    if (!card || !card.querySelector) return;
    var thumbnail = card.querySelector(".promptcard-card__thumbnail");
    if (!thumbnail) return;

    var overlay = thumbnail.querySelector(".promptcard-card__select-overlay");
    if (!overlay) {
      overlay = createEl("div", "promptcard-card__select-overlay");
      overlay.setAttribute("aria-hidden", "true");
      thumbnail.appendChild(overlay);
    }

    var toggle = thumbnail.querySelector(".promptcard-card__select-toggle");
    if (!toggle) {
      toggle = createEl("span", "promptcard-card__select-toggle");
      toggle.setAttribute("data-cardfile-card-select-toggle", "");
      toggle.setAttribute("aria-hidden", "true");
      thumbnail.appendChild(toggle);
    }

    toggle.innerHTML = "";
    toggle.appendChild(buildSpriteIconNode(selected ? "checkmarkCircleFill" : "checkmarkCircle"));
    toggle.setAttribute("aria-pressed", selected ? "true" : "false");
    toggle.setAttribute("aria-label", selected ? "Deselect card" : "Select card");
    toggle.setAttribute("title", selected ? "Deselect card" : "Select card");
    toggle.setAttribute("data-selected", selected ? "true" : "false");
  };

  CardFileBrowser.prototype.selectFolder = function (folderName, opts) {
    if (!folderName) return;

    const req = ++this._reqItems;
    this.state.selectedFolder = folderName;
    this.highlightSelection();

    if (!(opts && opts.silent)) this._setBusy(true);

    this.gCinter.GetFolderContents(folderName, (payload) => {
      if (req !== this._reqItems) return;

      const items = Array.isArray(payload && payload.items) ? payload.items : [];
      this.renderItems(items, folderName);
      this._setStatus(items.length ? "" : ("No files in " + folderName + "."));
      this._setBusy(false);

      try {
        this.root.dispatchEvent(new CustomEvent("cardfile:items", {
          bubbles: true,
          detail: {
            folder: folderName,
            items: items,
            scope: this.options && this.options.scope ? this.options.scope : "",
            parent: this.options && this.options.parent ? this.options.parent : ""
          }
        }));
      } catch (_) { }
    }, { scope: this.options.scope || "cards", parent: this.options.parent || "" });
  };

  CardFileBrowser.prototype.loadAllVisibleFolders = function (folders, opts) {
    folders = Array.isArray(folders) ? folders.slice() : [];
    const req = ++this._reqItems;
    this.state.selectedFolder = "";
    this.highlightSelection();

    if (!(opts && opts.silent)) this._setBusy(true);

    if (!folders.length) {
      this.renderItems([], "");
      this._setStatus("No folders found.");
      this._setBusy(false);
      return;
    }

    var pending = folders.length;
    var allItems = [];
    var finish = () => {
      this.renderItems(allItems, "");
      this._setStatus(allItems.length ? "" : "No files in these folders.");
      this._setBusy(false);
      try {
        this.root.dispatchEvent(new CustomEvent("cardfile:items", {
          bubbles: true,
          detail: {
            folder: "",
            items: allItems,
            scope: this.options && this.options.scope ? this.options.scope : "",
            parent: this.options && this.options.parent ? this.options.parent : ""
          }
        }));
      } catch (_) { }
    };

    for (var f = 0; f < folders.length; f++) {
      let folderName = String(folders[f] && folders[f].name || "").trim();
      if (!folderName) {
        pending--;
        if (pending === 0) finish();
        continue;
      }
      this.gCinter.GetFolderContents(folderName, (payload) => {
        if (req !== this._reqItems) return;
        var items = Array.isArray(payload && payload.items) ? payload.items : [];
        for (var i = 0; i < items.length; i++) {
          if (!items[i]) continue;
          if (!items[i].folder) items[i].folder = folderName;
          allItems.push(items[i]);
        }
        pending--;
        if (pending === 0) finish();
      }, { scope: this.options.scope || "cards", parent: this.options.parent || "" });
    }
  };

  CardFileBrowser.prototype._releaseGalleryResources = function () {
    this._galleryRenderGeneration = (this._galleryRenderGeneration || 0) + 1;

    if (this._galleryAbortControllers) {
      this._galleryAbortControllers.forEach(function (controller) {
        try { controller.abort(); } catch (_) { }
      });
      this._galleryAbortControllers.clear();
    }

    if (this.galleryGrid) {
      var images = this.galleryGrid.querySelectorAll("img.promptcard-card__image");
      for (var i = 0; i < images.length; i++) {
        try { images[i].removeAttribute("src"); } catch (_) { }
      }
    }

    if (this._galleryObjectUrls) {
      this._galleryObjectUrls.forEach(function (url) {
        try { URL.revokeObjectURL(url); } catch (_) { }
      });
      this._galleryObjectUrls.clear();
    }
  };

  CardFileBrowser.prototype.destroy = function () {
    this._releaseGalleryResources();
    try {
      if (this.treeList && this._boundTreeHandler) {
        this.treeList.removeEventListener("click", this._boundTreeHandler);
      }
    } catch (_) { }
    try {
      document.removeEventListener("click", this._boundCollectionTreeHandler, false);
    } catch (_) { }
    try {
      document.removeEventListener("generate:state", this._boundRefreshHandler);
    } catch (_) { }
    try {
      document.removeEventListener("cinterforge:workshop-card-created", this._boundWorkshopCardCreatedHandler, false);
    } catch (_) { }
    if (this.refreshTimers && this.refreshTimers.length) {
      for (var i = 0; i < this.refreshTimers.length; i++) {
        try { clearTimeout(this.refreshTimers[i]); } catch (_) { }
      }
      this.refreshTimers.length = 0;
    }
  };

  CardFileBrowser.prototype.highlightSelection = function () {
    if (!this.treeList) return;
    var buttons = this.treeList.querySelectorAll("[data-cardfile-folder]");
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      var folder = btn.getAttribute("data-cardfile-folder");
      var li = btn.closest("[role='treeitem']");
      var isSelected = folder === this.state.selectedFolder;
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
      if (li) {
        if (isSelected) li.classList.add("is-selected");
        else li.classList.remove("is-selected");
      }
    }
  };

  CardFileBrowser.prototype.getVisibleFolders = function () {
    var folders = Array.isArray(this.state.folders) ? this.state.folders.slice() : [];
    if (typeof this.options.folderFilter !== "function") return folders;
    return folders.filter((folder) => {
      try { return this.options.folderFilter(folder, this); } catch (_) { return true; }
    });
  };

  CardFileBrowser.prototype.renderTree = function () {
    if (!this.treeList) return;

    var previousLatest = this.state.latestFolder;
    this.treeList.innerHTML = "";

    var folders = this.getVisibleFolders();
    if (folders.length) {
      folders.sort(function (a, b) {
        var ag = getFolderGroupOrder(getFolderGroup(a));
        var bg = getFolderGroupOrder(getFolderGroup(b));
        if (ag !== bg) return ag - bg;

        var aTime = Date.parse(a && a.created);
        var bTime = Date.parse(b && b.created);
        if (!isFinite(aTime)) aTime = 0;
        if (!isFinite(bTime)) bTime = 0;
        if (aTime !== bTime) return bTime - aTime;

        return getFolderDisplayName(a).localeCompare(getFolderDisplayName(b));
      });
    }
    this.state.visibleFolders = folders.slice();

    var latestFolder = null;
    var latestTime = -1;
    for (var lf = 0; lf < folders.length; lf++) {
      var folderTime = Date.parse(folders[lf] && folders[lf].created);
      if (!isFinite(folderTime)) folderTime = 0;
      if (folderTime > latestTime) {
        latestTime = folderTime;
        latestFolder = folders[lf].name;
      }
    }
    this.state.latestFolder = latestFolder;

    if (!folders.length) {
      var empty = createEl("li", "promptcard-tree__empty");
      empty.setAttribute("role", "presentation");
      empty.textContent = "No cards found.";
      this.treeList.appendChild(empty);
      return;
    }

    for (var i = 0; i < folders.length; i++) {
      var folder = folders[i];

      var item = createEl("li", "promptcard-tree__item");
      item.setAttribute("role", "treeitem");
      item.setAttribute("aria-expanded", "false");
      item.dataset.folder = folder.name;
      if (folder.parent) item.dataset.parent = folder.parent;
      if (folder.leaf) item.dataset.leaf = folder.leaf;
      if (folder.section) item.dataset.section = folder.section;

      var button = createEl("button", "promptcard-tree__toggle");
      button.type = "button";
      button.setAttribute("data-cardfile-folder", folder.name);
      button.setAttribute("aria-selected", "false");
      if (folder.parent) button.setAttribute("data-cardfile-parent", folder.parent);
      if (folder.leaf) button.setAttribute("data-cardfile-leaf", folder.leaf);
      if (folder.section) button.setAttribute("data-cardfile-section", folder.section);

      var nameSpan = createEl("span", "promptcard-tree__name");
      nameSpan.textContent = getFolderDisplayName(folder);

      var meta = createEl("span", "promptcard-tree__meta");
      meta.textContent = countLabel(folder.itemCount, this.options && this.options.scope);

      button.appendChild(nameSpan);
      button.appendChild(meta);

      var wrapper = createEl("div", "promptcard-tree__label");
      wrapper.appendChild(button);

      item.appendChild(wrapper);
      this.treeList.appendChild(item);
    }

    this.highlightSelection();
    var latest = this.state.latestFolder;
    if (!this._suppressAutoSelectLatest && latest && latest !== this.state.selectedFolder && previousLatest && latest !== previousLatest) {
      this._autoSelectLatest(latest);
    }
  };

  CardFileBrowser.prototype.renderItems = function (items, folderName) {
    // Physical callbacks can call this directly, bypassing the Collection wrapper.
    const surface = this.root && this.root.querySelector('[data-published-pack-surface]');
    if (surface) {
      surface.hidden = true;
      surface.replaceChildren();
      surface.removeAttribute('data-published-pack-surface');
    }
    if (this.galleryGrid) this.galleryGrid.hidden = false;
    items = Array.isArray(items) ? items : [];
    folderName = folderName || this.state.selectedFolder || "";
    this.state.selectedFolder = folderName || null;
    this.state.items = items.slice();

    var renderItems = items.slice();
    if (typeof this.options.itemFilter === "function") {
      renderItems = renderItems.filter((item) => {
        try { return this.options.itemFilter(item, folderName, this); } catch (_) { return true; }
      });
    }
    if (typeof this.options.itemSort === "function") {
      renderItems.sort((a, b) => {
        try { return this.options.itemSort(a, b, folderName, this); } catch (_) { return 0; }
      });
    }

    if (this.galleryTitle) {
      var selectedFolderInfo = null;
      var folderList = Array.isArray(this.state.folders) ? this.state.folders : [];
      for (var fi = 0; fi < folderList.length; fi++) {
        if (folderList[fi] && folderList[fi].name === folderName) {
          selectedFolderInfo = folderList[fi];
          break;
        }
      }
      var customGalleryTitle = "";
      if (!selectedFolderInfo && typeof this.options.galleryTitleLabel === "function") {
        try { customGalleryTitle = String(this.options.galleryTitleLabel(folderName, this) || ""); } catch (_) { customGalleryTitle = ""; }
      }
      this.galleryTitle.textContent = selectedFolderInfo ? getFolderDisplayName(selectedFolderInfo) : (customGalleryTitle || folderName || "No files found");
    }

    var galleryItems = [];
    for (var i = 0; i < renderItems.length; i++) {
      var entry = renderItems[i];
      if (!entry) continue;
      var ext = String(entry.ext || "").toLowerCase();
      var isStoryPocEntry = entry.kind === "story" || entry.kind === "story-pack" || entry.scope === "stories" || entry.scope === "story-packs";
      var isVirtualEntry = String(entry.kind || "").toLowerCase().indexOf("virtual-") === 0 ||
        !!entry.virtual_folder_id || entry.virtual_ref_position !== undefined ||
        !!entry.uci || !!entry.card_id || !!entry.cardId;
      var hasMetadataEntry = this.options.allowMetadataItems === true && (isVirtualEntry || !!(entry.image_url || entry.card_url || entry.url));
      if (ext !== ".jpg" && ext !== ".jpeg" && !(ext === ".png" && isStoryPocEntry) && !hasMetadataEntry) continue;

      var entryName = String(entry.name || entry.uci || entry.id || entry.title || "Card");
      var base = entryName.replace(/\.(jpg|jpeg|png)$/i, "");
      if (base.endsWith("_original")) continue;

      galleryItems.push({ item: entry, baseName: base });
    }

    if (typeof this.options.itemSort !== "function") {
      galleryItems.sort(function (a, b) {
        var aTime = Date.parse(a.item && a.item.created);
        var bTime = Date.parse(b.item && b.item.created);
        if (!isFinite(aTime)) aTime = 0;
        if (!isFinite(bTime)) bTime = 0;
        if (aTime !== bTime) return bTime - aTime;
        return String(b.baseName).localeCompare(String(a.baseName));
      });
    }

    if (this.galleryMeta) {
      var c = galleryItems.length;
      this.galleryMeta.textContent = countLabel(c, this.options && this.options.scope);
    }

    if (this.galleryGrid) {
      this._releaseGalleryResources();
      var galleryRenderGeneration = this._galleryRenderGeneration;
      this.galleryGrid.innerHTML = "";
      var enableAssetPicker = false;
      if (this.root && this.root.hasAttribute && this.root.hasAttribute("data-cardfile-enable-assets")) {
        var rawEnableAssets = this.root.getAttribute("data-cardfile-enable-assets");
        enableAssetPicker = !(rawEnableAssets === "false" || rawEnableAssets === "0" || rawEnableAssets === "no");
      }

      var previousGroupLabel = "";
      for (var g = 0; g < galleryItems.length; g++) {
        var itemEntry = galleryItems[g];
        var item = itemEntry.item;
        var baseName = itemEntry.baseName;
        var itemFolderName = String(item.folder || folderName || "");
        var itemParentName = String(item.parent || this.options.parent || "");
        var groupLabel = "";
        if (typeof this.options.itemGroupLabel === "function") {
          try { groupLabel = String(this.options.itemGroupLabel(item, itemFolderName, this) || ""); } catch (_) { groupLabel = ""; }
        }
        if (groupLabel && groupLabel !== previousGroupLabel) {
          var separator = createEl("div", "promptcard-gallery__separator");
          separator.setAttribute("role", "separator");
          separator.textContent = groupLabel;
          this.galleryGrid.appendChild(separator);
          previousGroupLabel = groupLabel;
        }
        var assetItems = [
          { key: "card", title: "Card", meta: "UZ3D" },
          { key: "artwork", title: "Artwork", meta: "PNG" }
        ];

        var card = createEl("article", "promptcard-card");
        card.__cardFileItem = item;
        card.setAttribute("role", "listitem");
        card.setAttribute("tabindex", "0");
        card.setAttribute("name", "cardfile-card");
        card.dataset.cardfileAction = "open";
        if (item.kind === "virtual-deck" || item.kind === "virtual-deck-utility") {
          card.dataset.cardfileAction = item.kind;
        } else if (!this.options.suppressGlobalCommand) {
          card.setAttribute("onclick", "return Cinter.HandleCommand(this)");
        }

        card.setAttribute("data-cardInfo-file", item.name);
        card.setAttribute("data-cardInfo-base", baseName);
        card.setAttribute("data-cardfile-file", item.name);
        card.setAttribute("data-cardfile-uci", baseName);
        if (item.card_url || item.url || item.image_url) card.setAttribute("data-cardfile-url", item.card_url || item.url || item.image_url);
        if (item.kind) card.setAttribute("data-cardfile-kind", item.kind);
        if (item.role) card.setAttribute("data-cardfile-role", item.role);
        if (item.scope) card.setAttribute("data-cardfile-scope", item.scope);
        if (item.title || item.displayName) card.setAttribute("data-cardfile-title", item.title || item.displayName);
        if (item.virtual_folder_id) card.setAttribute("data-virtual-folder-id", item.virtual_folder_id);
        if (item.virtual_ref_position !== undefined && item.virtual_ref_position !== null) card.setAttribute("data-virtual-ref-position", item.virtual_ref_position);
        if (item.publisher_code) card.setAttribute("data-publisher-code", item.publisher_code);
        if (item.count !== undefined && item.count !== null) card.setAttribute("data-card-count", item.count);
        if (item.deck_card_count !== undefined && item.deck_card_count !== null) card.setAttribute("data-deck-card-count", item.deck_card_count);
        if (item.deck_game) card.setAttribute("data-deck-game", item.deck_game);
        if (item.pack_section) card.setAttribute("data-pack-section", item.pack_section);
        if (item.pack_title) card.setAttribute("data-pack-title", item.pack_title);
        if (item.assistant_title) card.setAttribute("data-assistant-title", item.assistant_title);
        if (item.story_title) card.setAttribute("data-story-title", item.story_title);
        if (item.story_meta) card.setAttribute("data-story-meta", item.story_meta);
        if (item.story_info) card.setAttribute("data-story-info", item.story_info);
        if (item.story_rights) card.setAttribute("data-story-rights", item.story_rights);
        if (item.story_cta) card.setAttribute("data-story-cta", item.story_cta);
        if (item.story_genre) card.setAttribute("data-story-genre", item.story_genre);
        if (Array.isArray(item.story_genres) && item.story_genres.length) card.setAttribute("data-story-genres", item.story_genres.join(","));
        if (Array.isArray(item.story_labels) && item.story_labels.length) card.setAttribute("data-card-labels", item.story_labels.join(","));
        if (item.story_featured_user) card.setAttribute("data-story-featured-user", item.story_featured_user);
        if (item.story_pack_style) card.setAttribute("data-story-pack-style", item.story_pack_style);
        if (item.kind === "story" || item.kind === "story-pack" || item.scope === "stories" || item.scope === "story-packs") {
          card.classList.add("promptcard-card--story");
        }
        if (item.kind === "story-pack") {
          card.classList.add("promptcard-card--story-pack");
          card.style.border = "1px solid rgba(255,255,255,0.24)";
          card.style.background = "linear-gradient(135deg, rgba(32,36,48,0.96), rgba(78,66,40,0.88) 48%, rgba(28,38,46,0.96))";
          card.style.boxShadow = "inset 0 1px 0 rgba(255,255,255,0.22), 0 10px 24px rgba(0,0,0,0.24)";
        }
        if (item.kind === "virtual-deck" || item.kind === "virtual-deck-utility") {
          card.classList.add("promptcard-card--virtual-deck");
        }
        if (item.kind === "virtual-deck-utility") {
          card.classList.add("promptcard-card--virtual-deck-utility");
        }

        if (itemFolderName) {
          card.setAttribute("data-cardInfo-folder", itemFolderName);
          card.setAttribute("data-cardfile-folder", itemFolderName);
        }
        if (itemParentName) {
          card.setAttribute("data-cardInfo-parent", itemParentName);
          card.setAttribute("data-cardfile-parent", itemParentName);
        }
        if (item.ext) card.setAttribute("data-cardInfo-ext", item.ext);
        if (item.created) card.setAttribute("data-cardInfo-created", item.created);
        if (item.size !== undefined && item.size !== null) card.setAttribute("data-cardInfo-size", item.size);

        card.addEventListener("focus", (function (folder, file, uci, parent, itemRef, cardRef) {
          return () => {
            this.dispatchItemFocus(this.createItemEventDetail(folder, file, uci, parent, itemRef, cardRef));
          };
        }).call(this, itemFolderName, item.name, baseName, itemParentName, item, card));

        card.addEventListener("click", (function (folder, file, uci, parent, itemRef, cardRef) {
          return (event) => {
            if (this.isSelectionModeEnabled()) {
              try {
                if (event) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              } catch (_) { }
              this.toggleSelectionEntry(this.entryFromCard(cardRef));
              return;
            }
            this.dispatchItemOpen(this.createItemEventDetail(folder, file, uci, parent, itemRef, cardRef));
          };
        }).call(this, itemFolderName, item.name, baseName, itemParentName, item, card));

        card.addEventListener("keydown", (function (cardRef) {
          return function (event) {
            if (!this.isSelectionModeEnabled()) return;
            if (!event || (event.key !== "Enter" && event.key !== " ")) return;
            try {
              event.preventDefault();
              event.stopPropagation();
            } catch (_) { }
            this.toggleSelectionEntry(this.entryFromCard(cardRef));
          }.bind(this);
        }).call(this, card));

        var thumb = createEl("div", "promptcard-card__thumbnail");
        let img = createEl("img", "promptcard-card__image");
        img.hidden = true;
        var imagePlaceholder = createEl("span", "promptcard-card__image-placeholder");
        imagePlaceholder.hidden = true;
        imagePlaceholder.setAttribute("aria-hidden", "true");
        img.__thumbPlaceholder = imagePlaceholder;
        img.setAttribute("alt", item.name);
        img.setAttribute("loading", (item.kind === "story-pack" || item.kind === "story") ? "eager" : "lazy");
        img.setAttribute("decoding", "async");
        thumb.appendChild(img);
        thumb.appendChild(imagePlaceholder);

        if (item.kind === "virtual-deck") {
          var deckFace = createEl("button", "promptcard-card__deck-face");
          deckFace.type = "button";
          deckFace.setAttribute("data-cardfile-deck-open", "");
          deckFace.setAttribute("aria-label", "Open deck " + String(item.displayName || item.title || baseName || "Deck"));
          if (item.virtual_folder_id) deckFace.setAttribute("data-virtual-folder-id", item.virtual_folder_id);
          var deckFaceLabel = createEl("span", "promptcard-card__deck-face-label");
          var deckTitle = String(item.displayName || item.title || baseName || "Deck");
          var deckCount = Number(item.deck_card_count || 0);
          deckFaceLabel.textContent = deckCount > 0 ? deckTitle + " · " + deckCount + " cards" : deckTitle;
          deckFace.appendChild(deckFaceLabel);
          deckFace.addEventListener("click", (function (itemRef) {
            return function (event) {
              try {
                if (event) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              } catch (_) { }
              this.dispatchActionRequest("open-virtual-deck", {
                manifestId: itemRef && itemRef.virtual_folder_id ? itemRef.virtual_folder_id : "",
                title: itemRef && (itemRef.displayName || itemRef.title) ? (itemRef.displayName || itemRef.title) : "",
                item: itemRef || null
              }, "cardfile:open-virtual-deck");
            }.bind(this);
          }).call(this, item));
          thumb.appendChild(deckFace);
          if (!(item.image_url || item.card_url || item.url)) img.hidden = true;
        }

        if (item.kind === "virtual-deck-utility") {
          img.hidden = true;
          var deckUtilityFace = createEl("div", "promptcard-card__deck-utility-face");
          var deckUtilityMark = createEl("div", "promptcard-card__deck-utility-mark");
          deckUtilityMark.textContent = "+";
          var deckUtilityFaceLabel = createEl("div", "promptcard-card__deck-utility-label");
          deckUtilityFaceLabel.textContent = "Deck";
          deckUtilityFace.appendChild(deckUtilityMark);
          deckUtilityFace.appendChild(deckUtilityFaceLabel);
          thumb.appendChild(deckUtilityFace);
        }

        if (item.kind === "virtual-deck-card") {
          (function (itemRef) {
            var deckCardCountValue = Number(itemRef.count || 1);
            if (!isFinite(deckCardCountValue) || deckCardCountValue < 1) deckCardCountValue = 1;
            var deckCardCount = createEl("div", "promptcard-card__count-badge promptcard-card__count-stepper");
            deckCardCount.setAttribute("aria-label", String(deckCardCountValue) + " copies");
            deckCardCount.setAttribute("data-cardfile-deck-count", String(deckCardCountValue));
            if (deckCardCountValue >= 4) deckCardCount.setAttribute("data-count-warning", "true");

            var decButton = createEl("button", "promptcard-card__count-stepper-button promptcard-card__count-stepper-button--decrement");
            decButton.type = "button";
            decButton.setAttribute("data-cardfile-deck-count-action", "decrement");
            decButton.setAttribute("aria-label", deckCardCountValue <= 1 ? "Remove card from deck" : "Decrease card count");
            if (deckCardCountValue <= 1) {
              decButton.className += " promptcard-card__count-stepper-button--danger";
              decButton.textContent = "X";
            } else {
              decButton.textContent = "-";
            }

            var countText = createEl("span", "promptcard-card__count-stepper-value");
            countText.textContent = String(deckCardCountValue);

            var incButton = createEl("button", "promptcard-card__count-stepper-button promptcard-card__count-stepper-button--increment");
            incButton.type = "button";
            incButton.setAttribute("data-cardfile-deck-count-action", "increment");
            incButton.setAttribute("aria-label", "Increase card count");
            incButton.textContent = "+";
            if (deckCardCountValue >= 4) incButton.setAttribute("data-count-warning", "true");

            var updateCountStepperVisual = function (countValue) {
              deckCardCount.setAttribute("aria-label", String(countValue) + " copies");
              deckCardCount.setAttribute("data-cardfile-deck-count", String(countValue));
              countText.textContent = String(countValue);
              decButton.setAttribute("aria-label", countValue <= 1 ? "Remove card from deck" : "Decrease card count");
              if (countValue <= 1) {
                if (decButton.className.indexOf("promptcard-card__count-stepper-button--danger") < 0) decButton.className += " promptcard-card__count-stepper-button--danger";
                decButton.textContent = "X";
              } else {
                decButton.className = decButton.className.replace(/\s*promptcard-card__count-stepper-button--danger/g, "");
                decButton.textContent = "-";
              }
              if (countValue >= 4) {
                deckCardCount.setAttribute("data-count-warning", "true");
                incButton.setAttribute("data-count-warning", "true");
              } else {
                deckCardCount.removeAttribute("data-count-warning");
                incButton.removeAttribute("data-count-warning");
              }
            };

            var dispatchCountChange = function (itemRef, delta, countValue, nextCount, mode) {
              mode = mode || "preview";
              return function (event) {
                try {
                  event.preventDefault();
                  event.stopPropagation();
                } catch (_) { }
                this.dispatchActionRequest("update-virtual-deck-card-count", {
                  manifestId: itemRef && itemRef.virtual_folder_id ? itemRef.virtual_folder_id : "",
                  position: itemRef && itemRef.virtual_ref_position !== undefined ? itemRef.virtual_ref_position : null,
                  uci: itemRef && itemRef.uci ? itemRef.uci : "",
                  count: countValue,
                  nextCount: nextCount,
                  delta: delta,
                  mode: mode,
                  game: itemRef && itemRef.deck_game ? itemRef.deck_game : "",
                  title: itemRef && (itemRef.displayName || itemRef.title) ? (itemRef.displayName || itemRef.title) : "",
                  item: itemRef || null
                }, "cardfile:update-virtual-deck-card-count");
              }.bind(this);
            }.bind(this);
            var dispatchDeferredCountCommit = function (itemRef) {
              return function () {
                var pendingCount = Number(deckCardCount.getAttribute("data-cardfile-deck-pending-count") || deckCardCount.getAttribute("data-cardfile-deck-count") || deckCardCountValue);
                var originalCount = Number(deckCardCount.getAttribute("data-cardfile-deck-original-count") || deckCardCountValue);
                if (!isFinite(pendingCount) || pendingCount < 1) pendingCount = 1;
                if (!isFinite(originalCount) || originalCount < 1) originalCount = 1;
                if (pendingCount === originalCount) return;
                deckCardCount.setAttribute("data-cardfile-deck-original-count", String(pendingCount));
                deckCardCount.removeAttribute("data-cardfile-deck-pending-count");
                this.dispatchActionRequest("update-virtual-deck-card-count", {
                  manifestId: itemRef && itemRef.virtual_folder_id ? itemRef.virtual_folder_id : "",
                  position: itemRef && itemRef.virtual_ref_position !== undefined ? itemRef.virtual_ref_position : null,
                  uci: itemRef && itemRef.uci ? itemRef.uci : "",
                  count: pendingCount,
                  nextCount: pendingCount,
                  delta: pendingCount - originalCount,
                  mode: "commit",
                  game: itemRef && itemRef.deck_game ? itemRef.deck_game : "",
                  title: itemRef && (itemRef.displayName || itemRef.title) ? (itemRef.displayName || itemRef.title) : "",
                  item: itemRef || null
                }, "cardfile:update-virtual-deck-card-count");
              }.bind(this);
            }.bind(this);

            deckCardCount.setAttribute("data-cardfile-deck-original-count", String(deckCardCountValue));
            decButton.addEventListener("click", function (event) {
              var currentCount = Number(deckCardCount.getAttribute("data-cardfile-deck-pending-count") || deckCardCount.getAttribute("data-cardfile-deck-count") || deckCardCountValue);
              if (!isFinite(currentCount) || currentCount < 1) currentCount = 1;
              if (currentCount <= 1) {
                dispatchCountChange(itemRef, -1, currentCount, 0, "delete")(event);
                return;
              }
              var nextCount = currentCount - 1;
              deckCardCount.setAttribute("data-cardfile-deck-pending-count", String(nextCount));
              updateCountStepperVisual(nextCount);
              dispatchCountChange(itemRef, -1, currentCount, nextCount, "preview")(event);
            });
            incButton.addEventListener("click", function (event) {
              var currentCount = Number(deckCardCount.getAttribute("data-cardfile-deck-pending-count") || deckCardCount.getAttribute("data-cardfile-deck-count") || deckCardCountValue);
              if (!isFinite(currentCount) || currentCount < 1) currentCount = 1;
              var nextCount = currentCount + 1;
              var gameName = String(itemRef && itemRef.deck_game ? itemRef.deck_game : "").toLowerCase();
              if (currentCount === 4 && gameName === "magic" && !isMagicBasicLandItem(itemRef)) {
                if (!window.confirm("Are you sure you want more than 4 of this type of card?")) {
                  try {
                    event.preventDefault();
                    event.stopPropagation();
                  } catch (_) { }
                  return;
                }
              }
              deckCardCount.setAttribute("data-cardfile-deck-pending-count", String(nextCount));
              updateCountStepperVisual(nextCount);
              dispatchCountChange(itemRef, 1, currentCount, nextCount, "preview")(event);
            });
            deckCardCount.addEventListener("mouseleave", function () {
              dispatchDeferredCountCommit(itemRef)();
              try {
                var active = document.activeElement;
                if (active && deckCardCount.contains(active) && typeof active.blur === "function") active.blur();
              } catch (_) { }
            });
            deckCardCount.addEventListener("focusout", function (event) {
              if (event.relatedTarget && deckCardCount.contains(event.relatedTarget)) return;
              dispatchDeferredCountCommit(itemRef)();
            });

            deckCardCount.appendChild(decButton);
            deckCardCount.appendChild(countText);
            deckCardCount.appendChild(incButton);
            thumb.appendChild(deckCardCount);
          }).call(this, item);
        }

        if (enableAssetPicker) {
          var assetPopoverId = "card-assets-" + sanitizeIdSegment(itemFolderName) + "-" + sanitizeIdSegment(baseName) + "-" + g;
          var assetPicker = createEl("div", "promptcard-card__asset-picker");
          assetPicker.setAttribute("data-popover", "dropdown");
          assetPicker.setAttribute("data-variant", "menu");
          assetPicker.setAttribute("data-density", "compact");
          assetPicker.setAttribute("data-close-on-select", "true");
          assetPicker.setAttribute("data-popover-side", "top");
          assetPicker.setAttribute("data-popover-align", "end");

          var assetTrigger = createEl("button", "promptcard-card__asset-trigger");
          assetTrigger.type = "button";
          assetTrigger.setAttribute("data-role", "trigger");
          assetTrigger.setAttribute("data-trigger", "icon");
          assetTrigger.setAttribute("popovertarget", assetPopoverId);
          assetTrigger.setAttribute("popovertargetaction", "toggle");
          assetTrigger.setAttribute("aria-haspopup", "menu");
          assetTrigger.setAttribute("aria-expanded", "false");
          assetTrigger.setAttribute("aria-label", "Show card assets");
          assetTrigger.title = "Show card assets";

          var triggerLeading = createEl("span", "promptcard-card__asset-trigger-leading");
          triggerLeading.setAttribute("data-slot", "leading");
          var triggerBadge = createEl("span", "promptcard-card__asset-count");
          triggerBadge.textContent = String(assetItems.length);
          triggerLeading.appendChild(triggerBadge);
          assetTrigger.appendChild(triggerLeading);
          assetPicker.appendChild(assetTrigger);

          var assetPanel = createEl("div", "promptcard-card__asset-panel");
          assetPanel.id = assetPopoverId;
          assetPanel.setAttribute("popover", "auto");
          assetPanel.setAttribute("data-role", "panel");
          assetPanel.setAttribute("role", "menu");
          assetPanel.setAttribute("aria-label", "Card assets");

          var assetSurface = createEl("div", "promptcard-card__asset-surface");
          assetSurface.setAttribute("data-role", "surface");
          var assetList = createEl("ul", "promptcard-card__asset-list");
          assetList.setAttribute("data-role", "list");
          assetList.setAttribute("role", "menu");
          assetList.setAttribute("aria-label", "Card assets");

          for (var ai = 0; ai < assetItems.length; ai++) {
            var asset = assetItems[ai];
            var assetItem = createEl("li", "promptcard-card__asset-item");
            assetItem.setAttribute("data-role", "item");

            var assetOption = createEl("button", "promptcard-card__asset-option");
            assetOption.type = "button";
            assetOption.setAttribute("data-role", "option");
            assetOption.setAttribute("data-layout", "menu");
            assetOption.setAttribute("role", "menuitem");
            assetOption.setAttribute("data-value", asset.key);

            var assetCenter = createEl("span", "promptcard-card__asset-option-center");
            assetCenter.setAttribute("data-slot", "center");
            var assetTitle = createEl("span", "promptcard-card__asset-option-title");
            assetTitle.setAttribute("data-slot", "title");
            assetTitle.textContent = asset.title;
            assetCenter.appendChild(assetTitle);
            assetOption.appendChild(assetCenter);

            var assetTrailing = createEl("span", "promptcard-card__asset-option-trailing");
            assetTrailing.setAttribute("data-slot", "trailing");
            var assetMeta = createEl("span", "promptcard-card__asset-option-meta");
            assetMeta.setAttribute("data-slot", "shortcut");
            assetMeta.textContent = asset.meta || "";
            assetTrailing.appendChild(assetMeta);
            assetOption.appendChild(assetTrailing);

            assetOption.addEventListener("click", (function (folder, file, uci, assetKey) {
              return function () {
                this.dispatchActionRequest("asset", { folder: folder, file: file, uci: uci, asset: assetKey }, "cardfile:asset");
              }.bind(this);
            }).call(this, itemFolderName, item.name, baseName, asset.key));

            assetItem.appendChild(assetOption);
            assetList.appendChild(assetItem);
          }

          assetSurface.appendChild(assetList);
          assetPanel.appendChild(assetSurface);
          assetPicker.appendChild(assetPanel);

          assetPicker.addEventListener("pointerdown", function (event) {
            event.stopPropagation();
          });
          assetPicker.addEventListener("click", function (event) {
            event.stopPropagation();
          });

          thumb.appendChild(assetPicker);
        }
        card.appendChild(thumb);

        if (item.kind === "story" || item.kind === "story-pack" || item.scope === "stories" || item.scope === "story-packs") {
          var storyBody = createEl("div", "promptcard-card__story-body");
          storyBody.style.display = "grid";
          storyBody.style.gap = "0.35rem";
          storyBody.style.padding = "0.55rem 0.6rem 0.65rem";
          storyBody.style.alignContent = "start";
          storyBody.style.alignItems = "start";
          storyBody.style.alignSelf = "stretch";

          if (item.kind === "story-pack") {
            var storyBrand = createEl("div", "promptcard-card__story-brand");
            storyBrand.textContent = "CinterForge";
            storyBrand.style.fontSize = "0.62rem";
            storyBrand.style.fontWeight = "800";
            storyBrand.style.letterSpacing = "0.08em";
            storyBrand.style.textTransform = "uppercase";
            storyBrand.style.color = "rgba(255,255,255,0.66)";
            storyBody.appendChild(storyBrand);

            var storyPackHeading = createEl("div", "promptcard-card__story-pack-heading");
            storyPackHeading.textContent = item.story_genre ? (String(item.story_genre) + " Story Pack") : "Story Pack";
            storyPackHeading.style.justifySelf = "start";
            storyPackHeading.style.padding = "0.16rem 0.42rem";
            storyPackHeading.style.borderRadius = "0.28rem";
            storyPackHeading.style.background = "linear-gradient(90deg, rgba(255,255,255,0.22), rgba(255,255,255,0.06))";
            storyPackHeading.style.color = "rgba(255,255,255,0.9)";
            storyPackHeading.style.fontSize = "0.66rem";
            storyPackHeading.style.fontWeight = "800";
            storyBody.appendChild(storyPackHeading);
          }

          var storyTitle = createEl("div", "promptcard-card__story-title");
          storyTitle.textContent = String(item.displayName || item.title || baseName || "Story");
          storyTitle.style.fontWeight = "700";
          storyTitle.style.fontSize = "0.86rem";
          storyTitle.style.lineHeight = "1.15";
          storyTitle.style.color = "rgba(255,255,255,0.94)";
          storyTitle.style.overflow = "hidden";
          storyTitle.style.textOverflow = "ellipsis";
          storyTitle.style.whiteSpace = "nowrap";
          storyBody.appendChild(storyTitle);

          if (item.story_meta) {
            var storyMeta = createEl("div", "promptcard-card__story-meta");
            storyMeta.textContent = String(item.story_meta);
            storyMeta.style.fontSize = "0.72rem";
            storyMeta.style.lineHeight = "1.2";
            storyMeta.style.color = "rgba(255,255,255,0.72)";
            storyMeta.style.overflow = "hidden";
            storyMeta.style.textOverflow = "ellipsis";
            storyMeta.style.whiteSpace = "nowrap";
            storyBody.appendChild(storyMeta);
          }

          if (item.story_info) {
            var storyInfo = createEl("div", "promptcard-card__story-info");
            storyInfo.textContent = String(item.story_info);
            storyInfo.style.fontSize = "0.68rem";
            storyInfo.style.lineHeight = "1.25";
            storyInfo.style.color = "rgba(255,255,255,0.58)";
            storyInfo.style.display = "-webkit-box";
            storyInfo.style.setProperty("-webkit-line-clamp", "2");
            storyInfo.style.setProperty("-webkit-box-orient", "vertical");
            storyInfo.style.overflow = "hidden";
            storyBody.appendChild(storyInfo);
          }

          if (item.story_rights) {
            var storyRights = createEl("span", "promptcard-card__story-rights");
            storyRights.textContent = String(item.story_rights_label || item.story_rights);
            storyRights.setAttribute("title", String(item.story_rights));
            storyRights.setAttribute("aria-label", "License and rights: " + String(item.story_rights));
            storyRights.setAttribute("tabindex", "0");
            storyRights.style.justifySelf = "start";
            storyRights.style.maxWidth = "100%";
            storyRights.style.padding = "0.14rem 0.4rem";
            storyRights.style.borderRadius = "999px";
            storyRights.style.background = "rgba(112, 198, 255, 0.14)";
            storyRights.style.border = "1px solid rgba(131, 211, 255, 0.42)";
            storyRights.style.color = "#c3edff";
            storyRights.style.fontSize = "0.6rem";
            storyRights.style.fontWeight = "700";
            storyRights.style.lineHeight = "1.15";
            storyRights.style.whiteSpace = "nowrap";
            storyRights.style.overflow = "hidden";
            storyRights.style.textOverflow = "ellipsis";
            storyRights.style.cursor = "help";
            storyBody.appendChild(storyRights);
          }

          if (item.story_cta) {
            var storyCta = createEl("span", "promptcard-card__story-cta");
            storyCta.textContent = String(item.story_cta);
            storyCta.style.justifySelf = "start";
            storyCta.style.marginTop = "0.1rem";
            storyCta.style.padding = "0.18rem 0.45rem";
            storyCta.style.borderRadius = "0.35rem";
            storyCta.style.background = "rgba(255,255,255,0.12)";
            storyCta.style.color = "rgba(255,255,255,0.86)";
            storyCta.style.fontSize = "0.68rem";
            storyCta.style.fontWeight = "700";
            storyBody.appendChild(storyCta);
          }

          var labelList = Array.isArray(item.story_labels) ? item.story_labels : (Array.isArray(item.story_genres) ? item.story_genres : []);
          if (labelList.length) {
            var storyChips = createEl("div", "promptcard-card__story-labels");
            storyChips.style.display = "flex";
            storyChips.style.flexWrap = "wrap";
            storyChips.style.gap = "0.25rem";
            storyChips.style.marginTop = "0.05rem";
            for (var li = 0; li < labelList.length; li++) {
              var labelText = String(labelList[li] || "").trim();
              if (!labelText) continue;
              var chip = createEl("span", "promptcard-card__story-label");
              var chipColors = storyGenreColors(labelText);
              chip.textContent = labelText;
              chip.setAttribute("data-story-genre-key", normalizeStoryGenreKey(labelText));
              chip.style.display = "inline-flex";
              chip.style.alignItems = "center";
              chip.style.maxWidth = "100%";
              chip.style.padding = "0.12rem 0.35rem";
              chip.style.borderRadius = "999px";
              chip.style.background = chipColors.bg;
              chip.style.border = "1px solid " + chipColors.border;
              chip.style.color = chipColors.text;
              chip.style.fontSize = "0.58rem";
              chip.style.fontWeight = "700";
              chip.style.lineHeight = "1.15";
              chip.style.whiteSpace = "nowrap";
              storyChips.appendChild(chip);
            }
            if (storyChips.childNodes.length) storyBody.appendChild(storyChips);
          }

          card.appendChild(storyBody);
        }

        if (item.kind === "virtual-deck") {
          var deckBody = createEl("div", "promptcard-card__deck-body");
          var deckKicker = createEl("div", "promptcard-card__deck-kicker");
          deckKicker.textContent = String(item.deck_game || "Card Game") + " Deck";
          var deckTitle = createEl("div", "promptcard-card__deck-title");
          deckTitle.textContent = String(item.displayName || item.title || baseName || "Deck");
          var deckCount = Number(item.deck_card_count || 0);
          var deckMeta = createEl("div", "promptcard-card__deck-meta");
          deckMeta.textContent = deckCount === 1 ? "1 card" : String(deckCount) + " cards";
          var deckExportButton = createEl("button", "promptcard-card__deck-action");
          deckExportButton.type = "button";
          deckExportButton.setAttribute("data-cardfile-deck-export", "");
          deckExportButton.setAttribute("aria-label", "Export deck " + String(item.displayName || item.title || baseName || "Deck"));
          deckExportButton.textContent = "Export Deck";
          deckExportButton.addEventListener("click", (function (itemRef) {
            return function (event) {
              try {
                if (event) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              } catch (_) { }
              this.dispatchActionRequest("export-virtual-deck", {
                manifestId: itemRef && itemRef.virtual_folder_id ? itemRef.virtual_folder_id : "",
                title: itemRef && (itemRef.displayName || itemRef.title) ? (itemRef.displayName || itemRef.title) : "",
                item: itemRef || null
              }, "cardfile:export-virtual-deck");
            }.bind(this);
          }).call(this, item));
          deckBody.appendChild(deckKicker);
          deckBody.appendChild(deckTitle);
          deckBody.appendChild(deckExportButton);
          deckBody.appendChild(deckMeta);
          card.appendChild(deckBody);
        }

        if (item.kind === "virtual-deck-utility") {
          var deckUtilityBody = createEl("div", "promptcard-card__deck-body promptcard-card__deck-utility-body");
          var deckUtilityKicker = createEl("div", "promptcard-card__deck-kicker");
          deckUtilityKicker.textContent = String(item.deck_game || "Card Game") + " Deck Utility";
          var deckUtilityTitle = createEl("div", "promptcard-card__deck-title");
          deckUtilityTitle.textContent = String(item.displayName || item.title || "Import Deck");
          var clipboardButton = createEl("button", "promptcard-card__deck-action");
          clipboardButton.type = "button";
          clipboardButton.setAttribute("data-cardfile-deck-import-clipboard", "");
          clipboardButton.setAttribute("aria-label", "Import " + String(item.deck_game || "card game") + " deck from clipboard");
          clipboardButton.textContent = "Import from Clipboard";
          clipboardButton.addEventListener("click", (function (itemRef) {
            return function (event) {
              try {
                if (event) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              } catch (_) { }
              this.dispatchActionRequest("import-deck-clipboard", {
                game: itemRef && itemRef.deck_game ? itemRef.deck_game : "",
                item: itemRef || null
              }, "cardfile:import-deck-clipboard");
            }.bind(this);
          }).call(this, item));
          var deckUtilityMeta = createEl("div", "promptcard-card__deck-meta");
          deckUtilityMeta.textContent = "Arena text deck";
          deckUtilityBody.appendChild(deckUtilityKicker);
          deckUtilityBody.appendChild(deckUtilityTitle);
          deckUtilityBody.appendChild(clipboardButton);
          deckUtilityBody.appendChild(deckUtilityMeta);
          card.appendChild(deckUtilityBody);
        }

        var shouldLoadCardImage = item.kind !== "virtual-deck" && item.kind !== "virtual-deck-utility";
        if ((item.kind === "virtual-deck" || item.kind === "virtual-deck-utility") && (item.image_url || item.card_url || item.url)) {
          shouldLoadCardImage = true;
        }
        if (!shouldLoadCardImage && (item.image_url || item.card_url || item.url)) shouldLoadCardImage = true;
        if (item.kind === "virtual-deck-card" && !(item.image_url || item.card_url || item.url) && /^arena:/i.test(String(item.uci || item.name || ""))) {
          shouldLoadCardImage = false;
          img.hidden = true;
        }
        if (shouldLoadCardImage && (this.imageBase || item.image_url || item.card_url || item.url)) {
          img.__thumbReqId = (img.__thumbReqId || 0) + 1;
          const reqId = img.__thumbReqId;

          const explicitCardImageURL = item.image_url || item.card_url || item.url || "";
          const relativeCardPath = explicitCardImageURL ? "" : this._resolveJsonPath(itemFolderName, item.name);
          const cardImageURL = explicitCardImageURL || this._buildFileUrl(relativeCardPath, 0);
          const fallbackCardImageURL = item.fallback_image_url || item.placeholder_url || "";
          const useDirectStaticImage = explicitCardImageURL && (/^\/Assets\/Images\//.test(explicitCardImageURL) || /^https?:\/\/images\.ygoprodeck\.com\//i.test(explicitCardImageURL) || item.kind === "story-pack" || item.kind === "story");

          /*
          Persist the exact URL used by the working grid thumbnail onto the item.
          cardfile:items is dispatched after renderItems(), so Collection and the
          shared carousel receive the same authoritative URL instead of rebuilding
          an incompatible /ai?folder=... path from display-folder metadata.
          */
          if (cardImageURL && !explicitCardImageURL) {
            item.card_url = cardImageURL;
            item.image_url = cardImageURL;
          }

          if (useDirectStaticImage) {
            if (fallbackCardImageURL) img.setAttribute("data-fallback-src", fallbackCardImageURL);
            setImgSrcSafely(img, cardImageURL, reqId);
          } else if (cardImageURL && global.CardTransport && typeof global.CardTransport.readInitial === "function") {
            let abortController = new AbortController();
            this._galleryAbortControllers.add(abortController);
            img.dataset.thumbState = "loading";

            var sourceVersion = String(item.created || item.modified || "") + ":" + String(item.size || item.length || "");
            global.CardTransport.readInitial(cardImageURL, { signal: abortController.signal, cacheKey: sourceVersion })
              .then((rangeResult) => {
                this._galleryAbortControllers.delete(abortController);
                if (galleryRenderGeneration !== this._galleryRenderGeneration || img.__thumbReqId !== reqId) return;
                var bytes = rangeResult && rangeResult.bytes;
                if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error("empty initial card range");
                var blob = new Blob([bytes], { type: "image/jpeg" });
                var objectUrl = URL.createObjectURL(blob);
                this._galleryObjectUrls.add(objectUrl);
                setImgSrcSafely(img, objectUrl, reqId);
              })
              .catch((error) => {
                this._galleryAbortControllers.delete(abortController);
                if (error && error.name === "AbortError") return;
                if (galleryRenderGeneration === this._galleryRenderGeneration && img.__thumbReqId === reqId) {
                  markThumbError(img);
                }
                if (fallbackCardImageURL && fallbackCardImageURL !== cardImageURL && global.CardTransport && typeof global.CardTransport.readInitial === "function") {
                  var fallbackAbortController = new AbortController();
                  this._galleryAbortControllers.add(fallbackAbortController);
                  img.dataset.thumbState = "loading";
                  global.CardTransport.readInitial(fallbackCardImageURL, { signal: fallbackAbortController.signal, cacheKey: sourceVersion + ":fallback" })
                    .then((fallbackRangeResult) => {
                      this._galleryAbortControllers.delete(fallbackAbortController);
                      if (galleryRenderGeneration !== this._galleryRenderGeneration || img.__thumbReqId !== reqId) return;
                      var fallbackBytes = fallbackRangeResult && fallbackRangeResult.bytes;
                      if (!(fallbackBytes instanceof Uint8Array) || !fallbackBytes.byteLength) throw new Error("empty fallback card range");
                      var fallbackBlob = new Blob([fallbackBytes], { type: "image/jpeg" });
                      var fallbackObjectUrl = URL.createObjectURL(fallbackBlob);
                      this._galleryObjectUrls.add(fallbackObjectUrl);
                      setImgSrcSafely(img, fallbackObjectUrl, reqId);
                    })
                    .catch((fallbackError) => {
                      this._galleryAbortControllers.delete(fallbackAbortController);
                      if (fallbackError && fallbackError.name === "AbortError") return;
                      if (galleryRenderGeneration === this._galleryRenderGeneration && img.__thumbReqId === reqId) {
                        markThumbError(img);
                      }
                      console.warn("[CardFileBrowser] fallback card range failed", { url: fallbackCardImageURL, error: fallbackError });
                    });
                }
                console.warn("[CardFileBrowser] initial card range failed", { url: cardImageURL, error: error });
              });
          } else if (cardImageURL) {
            console.error("[CardFileBrowser][FATAL] CardTransport unavailable; refusing complete-card image load", cardImageURL);
            markThumbError(img);
          } else {
            markThumbError(img);
          }
        } else {
          // Do not leave an image with no source visible; that produces the
          // browser's broken-image graphic instead of the component state.
          markThumbError(img);
        }

        this.galleryGrid.appendChild(card);
        galleryItems[g].cardEl = card;
      }
      this.syncSelectionState();
    }

    var queryState = this._getGalleryQueryState();
    var emptyState = this._syncEmptyState(renderItems, items, galleryItems, folderName);
    var resultState = this._createResultState(items, renderItems, galleryItems, queryState, emptyState);
    var resultStatus = this._createResultStatus(resultState);
    var renderedDetail = {
      folder: folderName,
      items: renderItems,
      sourceItems: items,
      visibleCount: galleryItems.length,
      queryState: queryState,
      emptyState: emptyState || null,
      resultState: resultState,
      resultStatus: resultStatus,
      scope: this.options && this.options.scope ? this.options.scope : "",
      parent: this.options && this.options.parent ? this.options.parent : ""
    };
    this.latestGalleryState = renderedDetail;

    try {
      this.root.dispatchEvent(new CustomEvent("cardfile:rendered", {
        bubbles: true,
        detail: renderedDetail
      }));
    } catch (_) { }

    try {
      this.root.dispatchEvent(new CustomEvent("gallery:state-change", {
        bubbles: true,
        detail: Object.assign({ reason: "render" }, renderedDetail)
      }));
    } catch (_) { }

    try {
      if (global.CardLabelManager) {
        var labelMgr = this.__cardLabelManager || this.root.__cardLabelManager;
        if (!labelMgr && global.Cinter) {
          labelMgr = new CardLabelManager(global.Cinter, this.root);
          this.__cardLabelManager = labelMgr;
          this.root.__cardLabelManager = labelMgr;
          labelMgr.init();
        } else if (labelMgr) {
          this.__cardLabelManager = labelMgr;
          this.root.__cardLabelManager = labelMgr;
        }
        if (labelMgr) {
          labelMgr.reconcileCards(galleryItems.map(function (gi) { return gi.cardEl; }).filter(Boolean));
        }
      }
    } catch (_) { }

    return Promise.resolve(null);
  };

  // ============================================================================
  // Internal Utility Methods
  // ============================================================================

  CardFileBrowser.prototype._setBusy = function (isBusy) {
    this.state.isLoading = isBusy;
    if (this.mainPanel) {
      if (isBusy) this.mainPanel.setAttribute("aria-busy", "true");
      else this.mainPanel.removeAttribute("aria-busy");
    }
  };

  CardFileBrowser.prototype._setStatus = function (message) {
    if (!this.statusEl) return;
    this.statusEl.textContent = message || "";
  };

  CardFileBrowser.prototype.createItemEventDetail = function (folder, file, uci, parent, itemRef, cardRef) {
    return {
      folder: folder || "",
      file: file || "",
      uci: uci || "",
      parent: parent || "",
      url: itemRef && (itemRef.card_url || itemRef.url || ""),
      image_url: itemRef && (itemRef.image_url || itemRef.card_url || itemRef.url || ""),
      kind: itemRef && itemRef.kind ? itemRef.kind : "",
      role: itemRef && itemRef.role ? itemRef.role : "",
      scope: itemRef && itemRef.scope ? itemRef.scope : (this.options && this.options.scope ? this.options.scope : ""),
      pack_title: itemRef && itemRef.pack_title ? itemRef.pack_title : "",
      pack_section: itemRef && itemRef.pack_section ? itemRef.pack_section : "",
      assistant_title: itemRef && itemRef.assistant_title ? itemRef.assistant_title : "",
      item: itemRef || null,
      cardEl: cardRef || null,
      pack: itemRef && itemRef.pack ? itemRef.pack : null,
      queryState: this._getGalleryQueryState()
    };
  };

  CardFileBrowser.prototype.dispatchItemFocus = function (detail) {
    try {
      this.root.dispatchEvent(new CustomEvent("gallery:item-focus", {
        bubbles: true,
        detail: detail || {}
      }));
    } catch (_) { }
  };

  CardFileBrowser.prototype.dispatchItemOpen = function (detail) {
    detail = detail || {};
    try {
      this.root.dispatchEvent(new CustomEvent("cardfile:select", {
        bubbles: true,
        detail: detail
      }));
    } catch (_) { }
    try {
      this.root.dispatchEvent(new CustomEvent("gallery:item-open", {
        bubbles: true,
        detail: detail
      }));
    } catch (_) { }
  };

  CardFileBrowser.prototype.dispatchActionRequest = function (action, detail, compatibilityEventName) {
    detail = detail || {};
    if (compatibilityEventName) {
      try {
        this.root.dispatchEvent(new CustomEvent(compatibilityEventName, {
          bubbles: true,
          detail: detail
        }));
      } catch (_) { }
    }
    try {
      this.root.dispatchEvent(new CustomEvent("gallery:action-request", {
        bubbles: true,
        detail: {
          action: action || "",
          request: detail,
          queryState: this._getGalleryQueryState(),
          scope: this.options && this.options.scope ? this.options.scope : "",
          parent: this.options && this.options.parent ? this.options.parent : ""
        }
      }));
    } catch (_) { }
  };

  CardFileBrowser.prototype._syncEmptyState = function (renderItems, sourceItems, galleryItems, folderName) {
    var state = this._resolveEmptyState(renderItems, sourceItems, galleryItems, folderName);
    if (!this.emptyState) return state;
    this.emptyState.hidden = !state.visible;
    this.emptyState.setAttribute("data-cardfile-empty-reason", state.reason || "default");
    this.emptyState.setAttribute("aria-live", "polite");
    this._setEmptyStateContent(state);
    return state;
  };

  CardFileBrowser.prototype._resolveEmptyState = function (renderItems, sourceItems, galleryItems, folderName) {
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.resolveEmptyState === "function") {
      return global.CardGalleryQuery.resolveEmptyState({
        renderItems: renderItems,
        sourceItems: sourceItems,
        galleryItems: galleryItems,
        queryState: this._getGalleryQueryState() || {},
        scope: this.options && this.options.scope ? this.options.scope : "",
        folder: folderName || ""
      });
    }
    renderItems = Array.isArray(renderItems) ? renderItems : [];
    sourceItems = Array.isArray(sourceItems) ? sourceItems : [];
    galleryItems = Array.isArray(galleryItems) ? galleryItems : [];
    if (galleryItems.length) return { visible: false, reason: "default" };

    var queryState = this._getGalleryQueryState() || {};
    var search = String(queryState.search || "").trim();
    var filters = Array.isArray(queryState.filters) ? queryState.filters : [];
    var labels = queryState.labels || queryState.labelFilters || [];
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.normalizeLabels === "function") labels = global.CardGalleryQuery.normalizeLabels(labels);
    else labels = Array.isArray(labels) ? labels : [];
    if (sourceItems.length && !renderItems.length && (search || filters.length || labels.length)) {
      return {
        visible: true,
        reason: "no-results",
        title: "No matching cards",
        body: this._getNoResultsMessageDescriptor(search, filters)
      };
    }
    if (sourceItems.length && renderItems.length && !galleryItems.length) {
      return {
        visible: true,
        reason: "no-renderable",
        title: "No renderable cards",
        body: "This view has files, but none can be shown in the card gallery yet."
      };
    }
    return {
      visible: true,
      reason: "empty",
      title: "",
      body: ""
    };
  };

  CardFileBrowser.prototype._getNoResultsMessage = function (search, filters) {
    var descriptor = this._getNoResultsMessageDescriptor(search, filters);
    return typeof descriptor === "object" ? String(descriptor.fallback || descriptor.text || descriptor.message || descriptor.key || "") : String(descriptor || "");
  };

  CardFileBrowser.prototype._getNoResultsMessageDescriptor = function (search, filters) {
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.getNoResultsMessageDescriptor === "function") {
      return global.CardGalleryQuery.getNoResultsMessageDescriptor(search, filters, this._getGalleryQueryState() || {});
    }
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.getNoResultsMessage === "function") {
      return { fallback: global.CardGalleryQuery.getNoResultsMessage(search, filters) };
    }
    var filterCount = Array.isArray(filters) ? filters.length : 0;
    if (search && filterCount) return { fallback: "No cards match this search and filter combination." };
    if (search) return { fallback: "No cards match \"" + search + "\"." };
    if (filterCount === 1) return { fallback: "No cards match the active filter." };
    if (filterCount > 1) return { fallback: "No cards match the active filters." };
    return { fallback: "No cards match the current view." };
  };

  CardFileBrowser.prototype._getGalleryQueryState = function () {
    if (!this.options) return null;
    var value = this.options.galleryQueryState;
    if (typeof value === "function") {
      try {
        return value(this);
      } catch (_) {
        return null;
      }
    }
    return value || null;
  };

  CardFileBrowser.prototype._createResultState = function (sourceItems, renderItems, galleryItems, queryState, emptyState) {
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.createResultState === "function") {
      return global.CardGalleryQuery.createResultState({
        sourceItems: sourceItems,
        renderItems: renderItems,
        galleryItems: galleryItems,
        queryState: queryState || {},
        emptyState: emptyState || null
      });
    }
    sourceItems = Array.isArray(sourceItems) ? sourceItems : [];
    renderItems = Array.isArray(renderItems) ? renderItems : [];
    galleryItems = Array.isArray(galleryItems) ? galleryItems : [];
    queryState = queryState || {};
    var filters = Array.isArray(queryState.filters) ? queryState.filters : [];
    var labels = queryState.labels || queryState.labelFilters || [];
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.normalizeLabels === "function") labels = global.CardGalleryQuery.normalizeLabels(labels);
    else labels = Array.isArray(labels) ? labels : [];
    var search = String(queryState.search || "").trim();
    var constraints = queryState.constraints || (global.CardGalleryQuery && typeof global.CardGalleryQuery.createConstraintSummary === "function" ? global.CardGalleryQuery.createConstraintSummary(queryState) : {
      active: !!(search || filters.length || labels.length),
      activeCount: (search ? 1 : 0) + filters.length + labels.length,
      search: search,
      hasSearch: !!search,
      filterCount: filters.length,
      labelCount: labels.length
    });
    return {
      sourceCount: sourceItems.length,
      matchedCount: renderItems.length,
      visibleCount: galleryItems.length,
      hiddenByQueryCount: Math.max(0, sourceItems.length - renderItems.length),
      nonRenderableCount: Math.max(0, renderItems.length - galleryItems.length),
      hasQuery: !!(search || filters.length),
      hasConstraints: !!(constraints && constraints.active),
      search: search,
      filterCount: filters.length,
      labelCount: labels.length,
      labels: labels,
      constraints: constraints,
      sort: queryState.sort || null,
      profileId: queryState.profile && queryState.profile.id ? queryState.profile.id : "",
      profileName: queryState.profileName || (queryState.profile && queryState.profile.name ? queryState.profile.name : ""),
      itemNouns: queryState.itemNouns || (global.CardGalleryQuery && typeof global.CardGalleryQuery.getProfileNouns === "function" ? global.CardGalleryQuery.getProfileNouns(queryState.profile || null) : { singular: "card", plural: "cards", collection: "cards" }),
      capabilities: queryState.capabilities || (global.CardGalleryQuery && typeof global.CardGalleryQuery.getProfileCapabilities === "function" ? global.CardGalleryQuery.getProfileCapabilities(queryState.profile || null) : {}),
      metadataRequirements: queryState.metadataRequirements || (global.CardGalleryQuery && typeof global.CardGalleryQuery.getProfileMetadataRequirements === "function" ? global.CardGalleryQuery.getProfileMetadataRequirements(queryState.profile || null) : { required: [], recommended: [], fields: [] }),
      metadataRequirementAvailability: queryState.metadataRequirementAvailability || (global.CardGalleryQuery && typeof global.CardGalleryQuery.getMetadataRequirementAvailability === "function" ? global.CardGalleryQuery.getMetadataRequirementAvailability(queryState.metadataRequirements || (global.CardGalleryQuery.getProfileMetadataRequirements ? global.CardGalleryQuery.getProfileMetadataRequirements(queryState.profile || null) : {}), sourceItems) : null),
      context: queryState.context || (global.CardGalleryQuery && typeof global.CardGalleryQuery.normalizeContext === "function" ? global.CardGalleryQuery.normalizeContext(queryState) : { scope: queryState.scope || "", folder: "", parent: "", container: "" }),
      surface: queryState.surface || "",
      scope: queryState.scope || "",
      emptyReason: emptyState && emptyState.reason ? emptyState.reason : ""
    };
  };

  CardFileBrowser.prototype._createResultStatus = function (resultState) {
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.createResultStatus === "function") {
      return global.CardGalleryQuery.createResultStatus(resultState);
    }
    resultState = resultState || {};
    if (resultState.emptyReason === "no-results") return { fallback: "No matching gallery items." };
    if (resultState.emptyReason === "no-renderable") return { fallback: "Some matched items cannot be shown in the gallery." };
    if (!Number(resultState.sourceCount || 0)) return { fallback: "No gallery items loaded." };
    if (resultState.hasQuery) return {
      values: { visible: resultState.visibleCount || 0, source: resultState.sourceCount || 0 },
      fallback: "Showing {visible} of {source} gallery items."
    };
    return {
      values: { visible: resultState.visibleCount || 0 },
      fallback: "Showing {visible} gallery items."
    };
  };

  CardFileBrowser.prototype._resolveGalleryMessage = function (message) {
    if (message === undefined || message === null) return "";
    var cinter = this.gCinter || global.Cinter || global.gCinter || null;
    if (cinter && typeof cinter.ResolveStatusMessage === "function") {
      return cinter.ResolveStatusMessage(message);
    }
    if (typeof message !== "object") return String(message);
    var template = message.fallback || message.text || message.message || message.key || "";
    var values = message.values || message.params || {};
    return String(template || "").replace(/\{([^}]+)\}/g, function (_, key) {
      return values[key] === undefined || values[key] === null ? "" : String(values[key]);
    });
  };

  CardFileBrowser.prototype._setEmptyStateContent = function (state) {
    if (!this.emptyState || !state) return;
    var heading = this.emptyState.querySelector("h3");
    var body = this.emptyState.querySelector("p");
    if (!this.emptyState.__defaultEmptyTitle && heading) {
      this.emptyState.__defaultEmptyTitle = heading.textContent || "";
    }
    if (!this.emptyState.__defaultEmptyBodyHtml && body) {
      this.emptyState.__defaultEmptyBodyHtml = body.innerHTML || "";
    }

    if (state.reason === "empty" || state.reason === "default") {
      if (heading && this.emptyState.__defaultEmptyTitle) heading.textContent = this.emptyState.__defaultEmptyTitle;
      if (body && this.emptyState.__defaultEmptyBodyHtml) body.innerHTML = this.emptyState.__defaultEmptyBodyHtml;
      return;
    }

    if (heading) heading.textContent = this._resolveGalleryMessage(state.title) || this.emptyState.__defaultEmptyTitle || "No cards found";
    if (body) body.textContent = this._resolveGalleryMessage(state.body);
  };

  CardFileBrowser.prototype._autoSelectLatest = function (folderName) {
    if (!folderName) return;
    this.state.selectedFolder = folderName;
    this.highlightSelection();
    var self = this;
    this.gCinter.GetFolderContents(folderName, (payload) => {
      var items = Array.isArray(payload.items) ? payload.items : [];
      self.renderItems(items, folderName);
      self._setStatus(items.length ? "" : "No files in " + folderName + ".");
      self.highlightSelection();
    }, { scope: this.options.scope || "cards", parent: this.options.parent || "" });
  };

  CardFileBrowser.prototype._resolveJsonPath = function (folderName, jsonFileName) {
    if (!jsonFileName) return "";

    var strictCardPath = deriveStrictCardPathFromUciFilename(jsonFileName, folderName);
    if (strictCardPath) {
      return strictCardPath;
    }

    var scope = (this.options && this.options.scope) ? String(this.options.scope).toLowerCase() : "cards";
    if (scope !== "templates") {
      console.error("[CardFileBrowser][FATAL] saved card file is not a valid UCI filename; refusing folder-based path", {
        scope: scope,
        folder: folderName || "",
        file: jsonFileName
      });
      return "";
    }

    var segments = ["user?", "Templates", jsonFileName];
    return segments.join("/");
  };

  CardFileBrowser.prototype._resolveScopeRoot = function () {
    var scope = (this.options && this.options.scope) ? String(this.options.scope).toLowerCase() : "cards";
    if (scope === "templates") return "Templates";
    if (scope === "cards" || scope === "control" || scope === "control_cards" || scope === "ai" || scope === "aictrl" || scope === "tcg" || scope === "craftmaster" || isSourceScope(scope)) return "Cards";
    if (scope === "steam" || scope === "steam_cards" || scope === "steam_stuff") return "Cards";
    if (scope === "workshop" || scope === "workshops" || scope === "steam_workshop" || scope === "steam_workshops") return "Cards";
    if (scope === "dlc" || scope === "dlcs" || scope === "steam_dlc" || scope === "steam_dlcs") return "Cards";
    if (scope === "trading" || scope === "trading_cards" || scope === "steam_trading" || scope === "steam_trading_cards") return "Cards";
    if (scope === "scans") return "Cards/Scans";
    if (scope === "vault") return "Cards/Vault";
    return "Cards";
  };

  CardFileBrowser.prototype._buildFileUrl = function (relativePath, baseIndex) {
    if (!relativePath) return "";
    var baseUrls = Array.isArray(this.baseUrls) ? this.baseUrls : [];
    var base = baseUrls[baseIndex || 0];
    if (!base) return relativePath;
    var encoded = this._encodeRelativePath(relativePath);
    return base.replace(/\/+$/, "") + "/" + encoded;
  };

  CardFileBrowser.prototype._encodeRelativePath = function (path) {
    return String(path).split("/").map(function (segment, idx) {
      if (!segment) return "";
      if (idx === 0 && segment === "user?") return segment;
      return encodeURIComponent(segment);
    }).join("/");
  };

  // ============================================================================
  // DOM Mounting Initializers
  // ============================================================================

  function parseOptionsFromDataset(rootEl) {
    if (!rootEl || !rootEl.dataset) return {};
    var ds = rootEl.dataset;
    var options = {};
    if (ds.cardfileScope) options.scope = ds.cardfileScope;
    if (ds.cardfileSelectionMode) options.selectionMode = !(ds.cardfileSelectionMode === "false" || ds.cardfileSelectionMode === "0" || ds.cardfileSelectionMode === "no");
    if (ds.cardfileSelectionMultiple) options.selectionMultiple = !(ds.cardfileSelectionMultiple === "false" || ds.cardfileSelectionMultiple === "0" || ds.cardfileSelectionMultiple === "no");
    if (ds.cardfileBaseUrl) options.baseUrl = ds.cardfileBaseUrl;
    if (ds.cardfileBaseUrls) {
      var list = ds.cardfileBaseUrls.split(/[,\s]+/);
      options.baseUrls = list.filter(function (entry) { return !!entry; });
    }
    if (ds.cardfileImageBase) options.imageBase = ds.cardfileImageBase;
    return options;
  }

  function resolveElement(elOrSelector) {
    if (!elOrSelector) return null;
    if (typeof elOrSelector === "string") {
      return document.querySelector(elOrSelector);
    }
    return elOrSelector;
  }

  function mountCardFileBrowser(cinter, elOrSelector, opts) {
    var el = resolveElement(elOrSelector);
    if (!el) return null;

    var dataOpts = parseOptionsFromDataset(el);
    var options = Object.assign({}, dataOpts, opts || {});

    var instance = new CardFileBrowser(cinter, el, options);
    el.__cardFileBrowser = instance;
    return instance;
  }

  // Global Exports
  global.CardFileBrowser = CardFileBrowser;
  global.CardFile = global.CardFile || {};
  global.CardFile.mountBrowser = mountCardFileBrowser;

})(window);
