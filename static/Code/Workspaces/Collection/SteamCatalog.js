// SteamCatalog.js
// ---------------
// Steam catalog view with local state overlay.
//
// Catalog views need a complete catalog plus a local state overlay.
// Steam Stuff is the primary example.
//
// Expected data layers:
//    - Catalog row: all available cards/items for a Steam category, whether or
//      not the user has downloaded them.
//    - Local state: downloaded, loaded, active, available on this machine.
//    - Gallery treatment: card appears in the grid even when not downloaded,
//      with visual state indicating whether the local asset exists or is active.
//
// This is different from /gallery folder browsing, which only sees what exists
// on disk.

var SteamCatalog = function () {
  this._catalog = null;
  this._localState = Object.create(null);
  this._onChange = null;
};

SteamCatalog.prototype = {
  constructor: SteamCatalog,

   // Set a callback to notify when catalog or local state changes
  onChange: function (callback) {
    this._onChange = callback;
    return this;
   },

   // Notify change listeners
   _notifyChange: function (operation, itemId) {
    if (typeof this._onChange === "function") {
      this._onChange({ operation: operation, itemId: itemId });
     }
   },

   // Load catalog from JSON
  loadCatalog: function (catalogData) {
    try {
      this._catalog = typeof catalogData === "string" ? JSON.parse(catalogData) : catalogData;
      this._notifyChange("load", null);
      return this._catalog;
     } catch (e) {
      console.error("[SteamCatalog] Failed to load catalog:", e);
      return null;
     }
   },

   // Get the catalog
  getCatalog: function () {
    return this._catalog;
   },

   // Get all catalog items
  getAllItems: function () {
    if (!this._catalog) return [];
    var items = [];
    var categories = this._catalog.categories || {};
    for (var catKey in categories) {
      if (categories.hasOwnProperty(catKey)) {
        var category = categories[catKey];
        if (Array.isArray(category.items)) {
          for (var i = 0; i < category.items.length; i++) {
            var item = category.items[i];
            item.category = catKey;
            items.push(item);
           }
         }
       }
     }
    return items;
   },

   // Get items by category
  getItemsByCategory: function (category) {
    if (!this._catalog || !this._catalog.categories) return [];
    var cat = this._catalog.categories[category];
    return cat && Array.isArray(cat.items) ? cat.items : [];
   },

   // Get a specific item by ID
  getItem: function (itemId) {
    var items = this.getAllItems();
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === itemId) return items[i];
     }
    return null;
   },

   // Set local state for an item
   // States: not-owned, owned, downloaded, loaded, active
  setLocalState: function (itemId, state) {
    this._localState[itemId] = state;
    this._notifyChange("stateChange", itemId);
   },

   // Get local state for an item
  getLocalState: function (itemId) {
    return this._localState[itemId] || "not-owned";
   },

   // Check if item is downloaded
  isDownloaded: function (itemId) {
    var state = this.getLocalState(itemId);
    return state === "downloaded" || state === "loaded" || state === "active";
   },

   // Check if item is loaded
  isLoading: function (itemId) {
    var state = this.getLocalState(itemId);
    return state === "loaded" || state === "active";
   },

   // Check if item is active
  isActive: function (itemId) {
    return this.getLocalState(itemId) === "active";
   },

   // Mark item as downloaded
  markDownloaded: function (itemId) {
    this.setLocalState(itemId, "downloaded");
   },

   // Mark item as loaded
  markLoaded: function (itemId) {
    this.setLocalState(itemId, "loaded");
   },

   // Mark item as active
  markActive: function (itemId) {
    this.setLocalState(itemId, "active");
   },

   // Mark item as not-owned
  markNotOwned: function (itemId) {
    this.setLocalState(itemId, "not-owned");
   },

   // Mark item as owned
  markOwned: function (itemId) {
    this.setLocalState(itemId, "owned");
   },

   // Get state class for CSS styling
  getStateClass: function (itemId) {
    return this.getLocalState(itemId) || "not-owned";
   },

   // Initialize from localStorage
  init: function () {
    try {
      var saved = window.localStorage ? window.localStorage.getItem("steam-catalog-state") : null;
      if (saved) {
        var state = JSON.parse(saved);
        if (state && typeof state === "object") {
          this._localState = state;
         }
       }
     } catch (e) {
      console.error("[SteamCatalog] Failed to initialize from localStorage:", e);
     }
    return this;
   },

   // Save local state to localStorage
  saveState: function () {
    try {
      if (window.localStorage) {
        window.localStorage.setItem("steam-catalog-state", JSON.stringify(this._localState));
       }
     } catch (e) {
      console.error("[SteamCatalog] Failed to save state to localStorage:", e);
     }
   }
};
