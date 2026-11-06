// VirtualFolderManifest.js
// ------------------------
// Virtual folder manifest contract for the Collection workspace.
//
// Virtual folders are JSON-backed reference sets that point to real cards
// instead of copying card files. Examples:
//   - TCG deck: a JSON manifest of real card references
//   - Project: a JSON manifest of project, conversation, control, source, and generated card references
//   - Favorites: a JSON manifest of real card references
//   - Album: a JSON manifest with ordering/grouping metadata
//   - Wishlist: a JSON manifest that may reference missing or not-owned cards
//
// The immediate contract distinguishes `dataKind="virtual-folder"` from
// real `/gallery` folders and reserves an identifier for the manifest.
//
// Manifest schema:
// {
//   "id": "unique-identifier",
//   "name": "Display Name",
//   "kind": "deck" | "project" | "favorites" | "album" | "wishlist",
//   "cards": [
//     { "uci": "card-uci-reference", "count": 1, "position": 0, "role": "project|conversation|control|source|generated|reference" }
//   ],
//   "metadata": {
//     "created": "ISO-8601 timestamp",
//     "modified": "ISO-8601 timestamp",
//     "custom": {}
//   }
// }

var VirtualFolderManifest = function () {
  this._manifests = Object.create(null);
  this._onChange = null;
  this.apiBase = "/api/v1/virtual-folders";
};

VirtualFolderManifest.prototype = {
  constructor: VirtualFolderManifest,

  // Set a callback to notify when manifests change
  onChange: function (callback) {
    this._onChange = callback;
    return this;
  },

  // Notify change listeners
  _notifyChange: function (operation, manifestId) {
    if (typeof this._onChange === "function") {
      this._onChange({ operation: operation, manifestId: manifestId });
    }
  },

  // Load a manifest from a JSON string
  loadManifest: function (manifestId, json) {
    try {
      var manifest = typeof json === "string" ? JSON.parse(json) : json;
      if (!manifest || !manifest.id) {
        console.warn("[VirtualFolderManifest] Invalid manifest: missing id");
        return null;
      }
      this._manifests[manifestId] = manifest;
      this._notifyChange("load", manifestId);
      return manifest;
    } catch (e) {
      console.error("[VirtualFolderManifest] Failed to load manifest:", e);
      return null;
    }
  },

  // Save a manifest to localStorage
  saveManifest: function (manifestId, manifest) {
    try {
      if (!manifest) {
        return this.removeManifest(manifestId);
      }
      manifest.id = manifestId;
      manifest.metadata = manifest.metadata || {};
      manifest.metadata.modified = new Date().toISOString();
      this._manifests[manifestId] = manifest;
      window.localStorage.setItem("vfm:" + manifestId, JSON.stringify(manifest));
      this._notifyChange("save", manifestId);
      return manifest;
    } catch (e) {
      console.error("[VirtualFolderManifest] Failed to save manifest:", e);
      return null;
    }
  },

  // Get a manifest by ID
  getManifest: function (manifestId) {
    return this._manifests[manifestId] || null;
  },

  // Remove a manifest
  removeManifest: function (manifestId) {
    if (this._manifests[manifestId]) {
      delete this._manifests[manifestId];
      window.localStorage.removeItem("vfm:" + manifestId);
      this._notifyChange("remove", manifestId);
      return true;
    }
    return false;
  },

  // List all manifest IDs
  listManifests: function () {
    return Object.keys(this._manifests);
  },

  listManifestsRemote: function () {
    var self = this;
    return fetch(this.apiBase, { cache: "no-store" })
      .then(function (response) {
        if (!response.ok) throw new Error("virtual folder list failed: " + response.status);
        return response.json();
      })
      .then(function (payload) {
        var ids = payload && Array.isArray(payload.ids) ? payload.ids : null;
        if (ids) return ids;
        var manifests = payload && Array.isArray(payload.manifests) ? payload.manifests : [];
        for (var i = 0; i < manifests.length; i++) {
          var manifest = manifests[i];
          if (manifest && manifest.id) self._manifests[manifest.id] = manifest;
        }
        return manifests;
      })
      .catch(function (error) {
        console.warn("[VirtualFolderManifest] Remote list failed; using local fallback", error);
        var ids = self.listManifests();
        var local = [];
        for (var i = 0; i < ids.length; i++) {
          var manifest = self.getManifest(ids[i]);
          if (manifest) local.push(manifest);
        }
        return local;
      });
  },

  // Get all manifests
  getAllManifests: function () {
    return Object.assign({}, this._manifests);
  },

  // Add a card to a manifest
  addCard: function (manifestId, cardRef) {
    var manifest = this._manifests[manifestId];
    if (!manifest) {
      console.warn("[VirtualFolderManifest] Manifest not found:", manifestId);
      return null;
    }
    manifest.cards = manifest.cards || [];
    var card = {
      uci: cardRef.uci || cardRef,
      count: cardRef.count || 1,
      position: manifest.cards.length
    };
    manifest.cards.push(card);
    manifest.metadata.modified = new Date().toISOString();
    window.localStorage.setItem("vfm:" + manifestId, JSON.stringify(manifest));
    this._notifyChange("addCard", manifestId);
    return card;
  },

  fetchManifest: function (manifestId) {
    var self = this;
    var id = String(manifestId || "").trim();
    if (!id) return Promise.reject(new Error("manifest id is required"));
    return fetch(this.apiBase + "/" + encodeURIComponent(id), { cache: "no-store" })
      .then(function (response) {
        if (!response.ok) throw new Error("virtual folder fetch failed: " + response.status);
        return response.json();
      })
      .then(function (payload) {
        var manifest = payload && (payload.manifest || payload);
        if (manifest && manifest.id) {
          self._manifests[id] = manifest;
          self._notifyChange("fetch", id);
        }
        return manifest || null;
      });
  },

  saveManifestRemote: function (manifestId, manifest) {
    var self = this;
    var id = String(manifestId || "").trim();
    if (!id) return Promise.reject(new Error("manifest id is required"));
    return fetch(this.apiBase, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: id, manifest: manifest || {} })
    })
      .then(function (response) {
        return response.text().then(function (body) {
          var payload = null;
          try { payload = body ? JSON.parse(body) : null; } catch (_) { }
          if (!response.ok) {
            var detail = payload && (payload.error || payload.message) ? (": " + (payload.error || payload.message)) : "";
            throw new Error("virtual folder save failed: " + response.status + detail);
          }
          return payload;
        });
      })
      .then(function (payload) {
        if (!payload || payload.ok === false) {
          throw new Error((payload && payload.error) || "virtual folder save was rejected");
        }
        var saved = payload && payload.manifest;
        if (saved && saved.id) {
          self._manifests[id] = saved;
          self._notifyChange("saveRemote", id);
        }
        return saved || null;
      });
  },

  updateCardMetadataRemote: function (manifestId, updates) {
    var self = this;
    var id = String(manifestId || "").trim();
    if (!id) return Promise.reject(new Error("manifest id is required"));
    return fetch(this.apiBase + "/" + encodeURIComponent(id) + "/metadata", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates: Array.isArray(updates) ? updates : [] })
    }).then(function (response) {
      return response.text().then(function (body) {
        var payload = null;
        try { payload = body ? JSON.parse(body) : null; } catch (_) { }
        if (!response.ok || !payload || payload.ok === false) {
          throw new Error((payload && payload.error) || "virtual folder metadata update failed: " + response.status);
        }
        if (payload.manifest && payload.manifest.id) self._manifests[id] = payload.manifest;
        self._notifyChange("updateCardMetadataRemote", id);
        return payload;
      });
    });
  },

  addCardRemote: function (manifestId, cardRef) {
    var self = this;
    var id = String(manifestId || "").trim();
    if (!id) return Promise.reject(new Error("manifest id is required"));
    return fetch(this.apiBase + "/" + encodeURIComponent(id) + "/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ card: cardRef || {} })
    })
      .then(function (response) {
        if (!response.ok) throw new Error("virtual folder add-card failed: " + response.status);
        return response.json();
      })
      .then(function (payload) {
        var manifest = payload && payload.manifest;
        if (manifest && manifest.id) {
          self._manifests[id] = manifest;
          self._notifyChange("addCardRemote", id);
        }
        return payload;
      })
      .catch(function (error) {
        console.warn("[VirtualFolderManifest] Remote add failed; using local fallback", error);
        if (!self._manifests[id]) {
          self.saveManifest(id, {
            id: id,
            name: id.split("/").slice(-2, -1)[0] || id,
            kind: "collection",
            cards: [],
            metadata: { created: new Date().toISOString() }
          });
        }
        var card = self.addCard(id, cardRef || {});
        return { ok: !!card, id: id, card: card, manifest: self.getManifest(id), fallback: "localStorage" };
      });
  },

  deleteManifestRemote: function (manifestId) {
    var self = this;
    var id = String(manifestId || "").trim();
    if (!id) return Promise.reject(new Error("manifest id is required"));
    return fetch(this.apiBase + "/" + encodeURIComponent(id), {
      method: "DELETE"
    })
      .then(function (response) {
        if (!response.ok) throw new Error("virtual folder delete failed: " + response.status);
        return response.json();
      })
      .then(function (payload) {
        if (payload && payload.ok) {
          delete self._manifests[id];
          try { window.localStorage.removeItem("vfm:" + id); } catch (_) { }
          self._notifyChange("deleteRemote", id);
        }
        return payload;
      });
  },

  // Remove a card from a manifest by index
  removeCard: function (manifestId, index) {
    var manifest = this._manifests[manifestId];
    if (!manifest || !manifest.cards) return false;
    if (index < 0 || index >= manifest.cards.length) return false;
    manifest.cards.splice(index, 1);
     // Reindex remaining cards
    for (var i = index; i < manifest.cards.length; i++) {
      manifest.cards[i].position = i;
    }
    manifest.metadata.modified = new Date().toISOString();
    window.localStorage.setItem("vfm:" + manifestId, JSON.stringify(manifest));
    this._notifyChange("removeCard", manifestId);
    return true;
  },

  // Get card count in a manifest
  getCardCount: function (manifestId) {
    var manifest = this._manifests[manifestId];
    return manifest && manifest.cards ? manifest.cards.length : 0;
  },

  // Check if a manifest exists
  hasManifest: function (manifestId) {
    return !!this._manifests[manifestId];
  },

  // Initialize from localStorage
  init: function () {
    try {
      var keys = window.localStorage ? Object.keys(window.localStorage) : [];
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf("vfm:") === 0) {
          var manifestId = keys[i].substring(4);
          var json = window.localStorage.getItem(keys[i]);
          if (json) {
            try {
              this._manifests[manifestId] = JSON.parse(json);
            } catch (e) {
              console.warn("[VirtualFolderManifest] Failed to parse manifest:", manifestId);
            }
          }
        }
      }
    } catch (e) {
      console.error("[VirtualFolderManifest] Failed to initialize:", e);
    }
    return this;
  }
};

window.VirtualFolderManifest = VirtualFolderManifest;
