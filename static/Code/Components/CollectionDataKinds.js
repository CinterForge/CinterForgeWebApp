/**
 * CollectionDataKinds.js
 * * Central registry for Collection workspace data kinds and gallery modes.
 * * This module formalizes the contracts between:
 * - Sidebar sections and their data sources
 * - Gallery modes and their item normalization
 * - Catalog overlay states and their visual treatments
 * - Forge template kind mappings
 * * Phase 6: Data-Kind and Gallery-Mode Contracts
 */

(function (global) {
  "use strict";

  // ============================================================================
  // DATA KINDS
  // Each sidebar section has exactly one declared data kind.
  // ============================================================================

  var DataKinds = {
    REAL: "real",
    VIRTUAL: "virtual",
    CATALOG: "catalog",
    AGGREGATE: "aggregate",
    STATIC: "static"
  };

  // ============================================================================
  // GALLERY MODES
  // Each gallery mode defines how items are normalized, filtered, sorted, and selected.
  // ============================================================================

  var GalleryModes = {
    OWNED: {
      name: "owned",
      dataKind: DataKinds.REAL,
      acceptsFiles: true,
      filtersExtensions: [".jpg", ".jpeg"],
      excludesSuffix: "_original",
      sortBy: "created",
      sortReverse: true,
      selectionMode: "folder"
    },
    CATALOG_OVERLAY: {
      name: "catalog-overlay",
      dataKind: DataKinds.CATALOG,
      acceptsFiles: false,
      filtersExtensions: [],
      sortBy: "name",
      sortReverse: false,
      selectionMode: "catalog-item",
      overlayStates: [
        { name: "not-owned", label: "Not Owned", badge: "gray" },
        { name: "owned", label: "Owned", badge: "blue" },
        { name: "downloaded", label: "Downloaded", badge: "green" },
        { name: "loaded", label: "Loaded", badge: "yellow" },
        { name: "active", label: "Active", badge: "purple" }
      ]
    },
    VIRTUAL_REFERENCE: {
      name: "virtual-reference",
      dataKind: DataKinds.VIRTUAL,
      acceptsFiles: false,
      filtersExtensions: [],
      sortBy: "name",
      sortReverse: false,
      selectionMode: "reference"
    },
    AGGREGATE: {
      name: "aggregate",
      dataKind: DataKinds.AGGREGATE,
      acceptsFiles: false,
      filtersExtensions: [],
      sortBy: "value",
      sortReverse: true,
      selectionMode: "drill-down"
    },
    STATIC: {
      name: "static",
      dataKind: DataKinds.STATIC,
      acceptsFiles: false,
      filtersExtensions: [],
      sortBy: null,
      sortReverse: false,
      selectionMode: "none"
    }
  };

  // ============================================================================
  // SECTION DATA KIND CONTRACTS
  // Each sidebar section maps to exactly one data kind and gallery mode.
  // ============================================================================

  var SectionContracts = [
    {
      sectionKey: "control",
      dataKind: DataKinds.REAL,
      galleryMode: GalleryModes.OWNED,
      scope: "control",
      parent: "",
      cardType: "aictrl-full",
      defaultTemplate: "AICTRL-Full-Purple",
      description: "AI Control Cards - physical folder with card files"
    },
    {
      sectionKey: "source",
      dataKind: DataKinds.REAL,
      galleryMode: GalleryModes.OWNED,
      scope: "source",
      parent: "",
      cardType: "source",
      defaultTemplate: "",
      description: "Source Cards - physical folder with source files (3D, audio, image, text, video, file)"
    },
    {
      sectionKey: "craftmaster",
      dataKind: DataKinds.REAL,
      galleryMode: GalleryModes.OWNED,
      scope: "craftmaster",
      parent: "",
      cardType: "craftmaster-world",
      defaultTemplate: "CRAFTMASTER-World",
      description: "CraftMaster cards - physical folder with card files (world or skin based on folder name)"
    },
    {
      sectionKey: "tcg",
      dataKind: DataKinds.REAL,
      galleryMode: GalleryModes.OWNED,
      scope: "tcg",
      parent: "",
      cardType: "experience-tcg",
      defaultTemplate: "EXPERIENCE-TCG",
      description: "Experience Cards - physical folder with generated EXPC card files"
    },
    {
      sectionKey: "steam",
      dataKind: DataKinds.CATALOG,
      galleryMode: GalleryModes.CATALOG_OVERLAY,
      scope: "steam",
      parent: "",
      cardType: "steam",
      defaultTemplate: "",
      description: "Steam cards - catalog overlay with local state (DLC, Workshop, Trading Cards)"
    },
    {
      sectionKey: "vault",
      dataKind: DataKinds.AGGREGATE,
      galleryMode: GalleryModes.AGGREGATE,
      scope: "",
      parent: "",
      cardType: "",
      defaultTemplate: "",
      description: "Vault - aggregate view of totals and statistics"
    },
    {
      sectionKey: "collections",
      dataKind: DataKinds.VIRTUAL,
      galleryMode: GalleryModes.VIRTUAL_REFERENCE,
      scope: "",
      parent: "",
      cardType: "",
      defaultTemplate: "",
      description: "Collections - virtual references to user-made collections/decks"
    },
    {
      sectionKey: "conversations",
      dataKind: DataKinds.VIRTUAL,
      galleryMode: GalleryModes.VIRTUAL_REFERENCE,
      scope: "",
      parent: "",
      cardType: "",
      defaultTemplate: "",
      description: "Conversations - virtual references to conversation threads"
    },
    {
      sectionKey: "collections_focus",
      dataKind: DataKinds.VIRTUAL,
      galleryMode: GalleryModes.VIRTUAL_REFERENCE,
      scope: "",
      parent: "",
      cardType: "",
      defaultTemplate: "",
      description: "Collections Focus - virtual references to focused collection views"
    }
  ];

  // ============================================================================
  // FORGE TEMPLATE KIND MAPPINGS
  // Maps inferred scope to Forge template kind for gallery context.
  // ============================================================================

  var TemplateKindMappings = {
    control: {
      kind: "aictrl-full",
      defaultTemplate: "AICTRL-Full-Purple"
    },
    craftmaster: {
      kind: "craftmaster-world",
      skinKind: "craftmaster-skin",
      skinFolderPattern: "character",
      defaultTemplate: "CRAFTMASTER-World",
      skinTemplate: "CRAFTMASTER-Skin"
    },
    tcg: {
      kind: "tcg",
      experienceKind: "experience-tcg",
      experienceFolderPattern: "EXPC",
      defaultTemplate: "EXPERIENCE-TCG"
    },
    source: {
      kind: "source",
      subtypes: ["source-3d", "source-audio", "source-image", "source-text", "source-video", "source-file"]
    },
    steam: {
      kind: "steam",
      subtypes: ["steam-dlc", "steam-workshop", "steam-trading-cards"]
    },
    workshop: {
      kind: "steam-workshop",
      scope: "workshop"
    }
  };

  // ============================================================================
  // PERFORMANCE LOOKUP OPTIMIZATIONS
  // Pre-mapping indexes to ensure O(1) workspace switches instead of O(N) array sweeps.
  // ============================================================================

  var SectionContractMap = {};
  for (var i = 0; i < SectionContracts.length; i++) {
    SectionContractMap[SectionContracts[i].sectionKey] = SectionContracts[i];
  }

  var GalleryModeMap = {};
  for (var modeKey in GalleryModes) {
    if (GalleryModes.hasOwnProperty(modeKey)) {
      GalleryModeMap[GalleryModes[modeKey].name] = GalleryModes[modeKey];
    }
  }

  // ============================================================================
  // PUBLIC API
  // ============================================================================

  var CollectionDataKinds = {
    /**
     * Get data kind for a section key.
     * @param {string} sectionKey - Section key (e.g., "control", "steam")
     * @returns {object|null} Data kind contract or null
     */
    getSectionContract: function (sectionKey) {
      if (!sectionKey) return null;
      var key = String(sectionKey).toLowerCase().trim();
      return SectionContractMap[key] || null;
    },

    /**
     * Get all section contracts.
     * @returns {Array} Array of section contracts
     */
    getAllSectionContracts: function () {
      return SectionContracts.slice();
    },

    /**
     * Get gallery mode by name.
     * @param {string} modeName - Gallery mode name (e.g., "owned", "catalog-overlay")
     * @returns {object|null} Gallery mode definition or null
     */
    getGalleryMode: function (modeName) {
      if (!modeName) return null;
      var name = String(modeName).toLowerCase().trim().replace(/\s+/g, "-");
      return GalleryModeMap[name] || null;
    },

    /**
     * Get template kind for a scope/folder context.
     * @param {string} scope - Card scope (e.g., "control", "craftmaster")
     * @param {string} folder - Folder name (optional, for subtype detection)
     * @returns {object} Template kind mapping
     */
    getTemplateKindForScope: function (scope, folder) {
      if (!scope) return TemplateKindMappings.control;
      var key = String(scope).toLowerCase().trim();
      return TemplateKindMappings[key] || TemplateKindMappings.control;
    },

    /**
     * Resolve Forge template kind from folder/parent/scope context.
     * @param {string} folderName - Folder name
     * @param {string} parentName - Parent folder
     * @param {string} scopeName - Scope
     * @returns {string} Forge template kind (e.g., "aictrl-full", "craftmaster-skin")
     */
    resolveTemplateKind: function (folderName, parentName, scopeName) {
      var folder = String(folderName || "").trim();
      var parent = String(parentName || "").trim();
      var scope = String(scopeName || "").trim().toLowerCase();

      switch (scope) {
        case "control": 
          return "aictrl-full";
        
        case "craftmaster":
          var joined = [parent, scope, folder].join("/").toLowerCase();
          return (joined.indexOf("character") >= 0) ? "craftmaster-skin" : "craftmaster-world";
        
        case "tcg":
          return (folder.toUpperCase() === "EXPC") ? "experience-tcg" : "tcg";
        
        case "source": 
          return "source";
        
        case "steam": 
          return "steam";
        
        case "workshop": 
          return "steam-workshop";
        
        default:
          return "";
      }
    },

    /**
     * Check if a section key exists in the registry.
     * @param {string} sectionKey - Section key
     * @returns {boolean} True if section exists
     */
    hasSection: function (sectionKey) {
      return this.getSectionContract(sectionKey) !== null;
    },

    /**
     * Get data kind constant by name.
     * @param {string} kindName - Data kind name
     * @returns {string|null} Data kind value or null
     */
    getDataKind: function (kindName) {
      if (!kindName) return null;
      var name = String(kindName).toUpperCase().trim().replace(/[-\s]+/g, "_");
      return DataKinds[name] || null;
    },

    /**
     * Get gallery mode constant by name.
     * @param {string} modeName - Gallery mode name
     * @returns {string|null} Gallery mode value or null
     */
    getGalleryModeValue: function (modeName) {
      var mode = this.getGalleryMode(modeName);
      return mode ? mode.name : null;
    }
  };

  // Export to global
  if (typeof global.CollectionDataKinds === "undefined") {
    global.CollectionDataKinds = CollectionDataKinds;
  }

})(window);