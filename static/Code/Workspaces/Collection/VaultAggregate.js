// VaultAggregate.js
// -----------------
// Aggregate view for the Vault panel.
//
// Aggregate views compute summaries from card metadata and possibly external
// or cached valuation data. Vault is the primary example.
//
// Expected data layers:
//     - Membership rule: cards with a digital twin
//     - Per-card detail: visible price in card details
//     - Panel summary: total collection value in the Vault header
//     - Drilldown rows: logical groupings such as card type, source, collection,
//      or physical storage location

var VaultAggregate = function () {
  this._cards = Object.create(null);
  this._valuations = Object.create(null);
  this._groupings = {
    byType: [],
    bySource: [],
    byCollection: [],
    byStorage: []
  };
  this._totalValue = 0;
  this._onChange = null;
};

VaultAggregate.prototype = {
  constructor: VaultAggregate,

    // Set a callback to notify when aggregate data changes
  onChange: function (callback) {
    this._onChange = callback;
    return this;
    },

    // Notify change listeners
    _notifyChange: function (operation, data) {
    if (typeof this._onChange === "function") {
      this._onChange({ operation: operation, data: data });
      }
    },

    // Add or update a card with digital twin info
  addCard: function (cardData) {
    if (!cardData || !cardData.id) {
      console.warn("[VaultAggregate] Invalid card data:", cardData);
      return null;
      }
    this._cards[cardData.id] = cardData;
    this._recompute();
    this._notifyChange("cardAdded", cardData.id);
    return cardData;
    },

    // Remove a card
  removeCard: function (cardId) {
    if (this._cards[cardId]) {
      delete this._cards[cardId];
      delete this._valuations[cardId];
      this._recompute();
      this._notifyChange("cardRemoved", cardId);
      return true;
      }
    return false;
    },

    // Get a card by ID
  getCard: function (cardId) {
    return this._cards[cardId] || null;
    },

    // Get all cards
  getAllCards: function () {
    return Object.values(this._cards);
    },

    // Get card count
  getCardCount: function () {
    return Object.keys(this._cards).length;
    },

    // Set valuation for a card
  setValuation: function (cardId, valuation) {
    if (!this._cards[cardId]) {
      console.warn("[VaultAggregate] Card not found:", cardId);
      return null;
      }
    this._valuations[cardId] = valuation;
    this._recompute();
    this._notifyChange("valuationChanged", { cardId: cardId, valuation: valuation });
    return valuation;
    },

    // Get valuation for a card
  getValuation: function (cardId) {
    return this._valuations[cardId] || null;
    },

    // Get total collection value
  getTotalValue: function () {
    return this._totalValue;
    },

    // Check if card has a digital twin
  hasDigitalTwin: function (cardId) {
    var card = this._cards[cardId];
    return card && card.hasDigitalTwin === true;
    },

    // Get cards with digital twins
  getCardsWithDigitalTwins: function () {
    var cards = [];
    for (var id in this._cards) {
      if (this._cards.hasOwnProperty(id) && this._cards[id].hasDigitalTwin === true) {
        cards.push(this._cards[id]);
        }
      }
    return cards;
    },

    // Get cards without digital twins
  getCardsWithoutDigitalTwins: function () {
    var cards = [];
    for (var id in this._cards) {
      if (this._cards.hasOwnProperty(id) && this._cards[id].hasDigitalTwin !== true) {
        cards.push(this._cards[id]);
        }
      }
    return cards;
    },

    // Recompute totals and groupings
    _recompute: function () {
      // Compute total value
      this._totalValue = 0;
      var typeMap = {};
      var sourceMap = {};
      var collectionMap = {};
      var storageMap = {};

      for (var id in this._cards) {
        if (!this._cards.hasOwnProperty(id)) continue;
        var card = this._cards[id];
        var value = card.value || 0;
        if (typeof value === "string") {
          value = parseFloat(value.replace(/[^0-9.]/g, "")) || 0;
          }
        this._totalValue += value;

        // Group by type
        var type = card.type || "unknown";
        if (!typeMap[type]) typeMap[type] = { type: type, count: 0, totalValue: 0 };
        typeMap[type].count++;
        typeMap[type].totalValue += value;

        // Group by source
        var source = card.source || "unknown";
        if (!sourceMap[source]) sourceMap[source] = { source: source, count: 0, totalValue: 0 };
        sourceMap[source].count++;
        sourceMap[source].totalValue += value;

        // Group by collection
        var collection = card.collection || "uncategorized";
        if (!collectionMap[collection]) collectionMap[collection] = { collection: collection, count: 0, totalValue: 0 };
        collectionMap[collection].count++;
        collectionMap[collection].totalValue += value;

        // Group by storage location
        var storage = card.storageLocation || "unknown";
        if (!storageMap[storage]) storageMap[storage] = { storage: storage, count: 0, totalValue: 0 };
        storageMap[storage].count++;
        storageMap[storage].totalValue += value;
        }

      this._groupings.byType = Object.values(typeMap);
      this._groupings.bySource = Object.values(sourceMap);
      this._groupings.byCollection = Object.values(collectionMap);
      this._groupings.byStorage = Object.values(storageMap);
      },

    // Get groupings
  getGroupings: function () {
    return this._groupings;
    },

    // Get drilldown rows for a grouping type
  getDrilldownRows: function (groupType) {
    return this._groupings[groupType] || [];
    },

    // Load cards from JSON
  loadCards: function (cardsData) {
    try {
      var cards = typeof cardsData === "string" ? JSON.parse(cardsData) : cardsData;
      if (Array.isArray(cards)) {
        for (var i = 0; i < cards.length; i++) {
          if (cards[i] && cards[i].id) {
            this._cards[cards[i].id] = cards[i];
            }
          }
        }
      this._recompute();
      this._notifyChange("cardsLoaded", null);
      return this._cards;
      } catch (e) {
      console.error("[VaultAggregate] Failed to load cards:", e);
      return null;
      }
    },

    // Load valuations from JSON
  loadValuations: function (valuationsData) {
    try {
      var valuations = typeof valuationsData === "string" ? JSON.parse(valuationsData) : valuationsData;
      if (valuations && typeof valuations === "object") {
        for (var id in valuations) {
          if (valuations.hasOwnProperty(id)) {
            this._valuations[id] = valuations[id];
            }
          }
        }
      this._recompute();
      this._notifyChange("valuationsLoaded", null);
      return this._valuations;
      } catch (e) {
      console.error("[VaultAggregate] Failed to load valuations:", e);
      return null;
      }
    },

    // Save cards to localStorage
  saveCards: function () {
    try {
      if (window.localStorage) {
        window.localStorage.setItem("vault-cards", JSON.stringify(this._cards));
        }
      } catch (e) {
      console.error("[VaultAggregate] Failed to save cards to localStorage:", e);
      }
    },

    // Save valuations to localStorage
  saveValuations: function () {
    try {
      if (window.localStorage) {
        window.localStorage.setItem("vault-valuations", JSON.stringify(this._valuations));
        }
      } catch (e) {
      console.error("[VaultAggregate] Failed to save valuations to localStorage:", e);
      }
    },

    // Initialize from localStorage
  init: function () {
    try {
      if (window.localStorage) {
        var savedCards = window.localStorage.getItem("vault-cards");
        if (savedCards) {
          this.loadCards(savedCards);
          }
        var savedValuations = window.localStorage.getItem("vault-valuations");
        if (savedValuations) {
          this.loadValuations(savedValuations);
          }
        }
      } catch (e) {
      console.error("[VaultAggregate] Failed to initialize from localStorage:", e);
      }
    return this;
    }
};
