/*
CinterSteam.js

JavaScript-facing Steam content API for CinterForge.

This file is intentionally only a thin JS wrapper. It does not talk to
Steamworks directly. All native Steamworks calls must be implemented behind
CinterBridge.request(...), typically in the C++ bridge layer.

Expected native command names:
    steam.app.isAvailable
    steam.app.getAppId
    steam.app.getUser

    steam.workshop.search
    steam.workshop.getDetails
    steam.workshop.publish
    steam.workshop.update
    steam.workshop.subscribe
    steam.workshop.unsubscribe
    steam.workshop.download
    steam.workshop.getInstallInfo
    steam.workshop.getSubscribedItems
    steam.workshop.vote
    steam.workshop.favorite

    cinterforge.dlc.list
    cinterforge.dlc.status
    cinterforge.dlc.install
    cinterforge.dlc.uninstall
    cinterforge.dlc.openStorePage
    cinterforge.feature.inventory

    cinterforge.content.rescan
    steam.content.getMountedPacks
    steam.content.mountWorkshopItem
    steam.content.mountDlc
    steam.content.unmount

The native side should return JSON objects with this broad shape:
    { ok: true, result: ... }
    { ok: false, error: "..." }

CinterBridge may also return phase-based responses:
    { id, t, phase: "accepted", ok: true }
    { id, t, phase: "done", ok: true, result: ... }

This wrapper normalizes both forms.
*/
(function () {
    var global = (function () { return this; }).call();
    global.CinterSteam = global.CinterSteam || {};
})();

CinterSteam = CinterSteam || function () { };

CinterSteam = function (cinter) {
    this.gCinter = cinter || null;
    this.defaultTimeoutMs = 120000;
    this.defaultAcceptedTimeoutMs = 600000;
    this.eventHandlers = {};
    // Native feature inventory is a snapshot. Workspace menu rebuilds may ask
    // for a "force" refresh, but only an actual content mutation may invalidate
    // that snapshot. This prevents event-driven menu refreshes from recursively
    // rescanning the native inventory.
    this._nativeFeatureInventoryInvalidated = true;
};

CinterSteam.prototype = {

    constructor: CinterSteam,

    initialize: function () {
        var self = this;

        if (window.CINTERFORGE_HOST_MODE === "Terminal") return false;
        if (!window.CinterBridge) {
            console.warn("CinterSteam.initialize: CinterBridge is not available");
            return false;
        }

        if (typeof window.CinterBridge.init === "function") {
            window.CinterBridge.init(function () {
                self.emit("ready", { ok: true });
            });
        }

        return true;
    },

    isBridgeAvailable: function () {
        return !!(window.CinterBridge && window.CinterBridge.isSteamHost?.() &&
            typeof window.CinterBridge.request === "function");
    },

    ready: function (timeoutMs) {
        if (!window.CinterBridge || typeof window.CinterBridge.ready !== "function") {
            return Promise.resolve(false);
        }
        return window.CinterBridge.ready(timeoutMs || 5000);
    },

    request: function (command, payload, opts) {
        if (!this.isBridgeAvailable()) {
            return Promise.resolve({
                ok: false,
                error: "Steam host bridge is unavailable",
                command: command
            });
        }

        var options = Object.assign({
            timeoutMs: this.defaultTimeoutMs,
            acceptedTimeoutMs: this.defaultAcceptedTimeoutMs
        }, opts || {});

        return window.CinterBridge.request(command, payload || {}, options).then(function (resp) {
            return CinterSteamNormalizeBridgeResponse(resp);
        }).catch(function (e) {
            return {
                ok: false,
                error: e && e.message ? e.message : String(e || "Bridge request failed"),
                command: command
            };
        });
    },

    on: function (eventName, handler) {
        eventName = String(eventName || "");
        if (!eventName || typeof handler !== "function") return;

        this.eventHandlers[eventName] = this.eventHandlers[eventName] || [];
        this.eventHandlers[eventName].push(handler);
    },

    off: function (eventName, handler) {
        eventName = String(eventName || "");
        var list = this.eventHandlers[eventName];
        if (!list || !list.length) return;

        for (var i = list.length - 1; i >= 0; i--) {
            if (list[i] === handler) list.splice(i, 1);
        }
    },

    emit: function (eventName, payload) {
        eventName = String(eventName || "");
        var list = this.eventHandlers[eventName];
        if (!list || !list.length) return;

        for (var i = 0; i < list.length; i++) {
            try {
                list[i](payload || {});
            } catch (e) {
                console.warn("CinterSteam event handler failed:", eventName, e);
            }
        }
    },

    app: function () {
        var self = this;
        return {
            isAvailable: function (opts) {
                return self.request("steam.app.isAvailable", {}, opts);
            },

            getAppId: function (opts) {
                return self.request("steam.app.getAppId", {}, opts);
            },

            getUser: function (opts) {
                return self.request("steam.app.getUser", {}, opts);
            }
        };
    },

    workshop: function () {
        var self = this;
        return {
            search: function (query, opts) {
                return self.request("steam.workshop.search", {
                    query: CinterSteamNormalizeWorkshopQuery(query)
                }, opts);
            },

            getDetails: function (itemIds, opts) {
                return self.request("steam.workshop.getDetails", {
                    itemIds: CinterSteamNormalizeIdArray(itemIds)
                }, opts);
            },

            publish: function (item, opts) {
                return self.request("steam.workshop.publish", {
                    item: CinterSteamNormalizeWorkshopPublishItem(item)
                }, opts);
            },

            update: function (itemId, item, opts) {
                return self.request("steam.workshop.update", {
                    itemId: String(itemId || ""),
                    item: CinterSteamNormalizeWorkshopPublishItem(item)
                }, opts);
            },

            subscribe: function (itemId, opts) {
                return self.request("steam.workshop.subscribe", {
                    itemId: String(itemId || "")
                }, opts);
            },

            unsubscribe: function (itemId, opts) {
                return self.request("steam.workshop.unsubscribe", {
                    itemId: String(itemId || "")
                }, opts);
            },

            download: function (itemId, highPriority, opts) {
                return self.request("steam.workshop.download", {
                    itemId: String(itemId || ""),
                    highPriority: highPriority !== false
                }, opts);
            },

            getInstallInfo: function (itemId, opts) {
                return self.request("steam.workshop.getInstallInfo", {
                    itemId: String(itemId || "")
                }, opts);
            },

            getSubscribedItems: function (opts) {
                return self.request("steam.workshop.getSubscribedItems", {}, opts);
            },

            vote: function (itemId, voteUp, opts) {
                return self.request("steam.workshop.vote", {
                    itemId: String(itemId || ""),
                    voteUp: voteUp !== false
                }, opts);
            },

            favorite: function (itemId, favorite, opts) {
                return self.request("steam.workshop.favorite", {
                    itemId: String(itemId || ""),
                    favorite: favorite !== false
                }, opts);
            }
        };
    },

    dlc: function () {
        var self = this;
        return {
            list: function (opts) {
                return self.request("cinterforge.dlc.list", {}, opts);
            },

            isInstalled: function (appId, details, opts) {
                var args = CinterSteamDlcArgs(appId, details, opts);
                return self.request("cinterforge.dlc.status", args.payload, args.opts);
            },

            install: function (appId, details, opts) {
                var args = CinterSteamDlcArgs(appId, details, opts);
                return self.request("cinterforge.dlc.install", args.payload, args.opts).then(function (result) {
                    self._nativeFeatureInventoryPromise = null; self.gNativeFeatureInventoryLoaded = false; self._nativeFeatureInventoryInvalidated = true; self._modelManifestPromises = {};
                    return result;
                });
            },

            uninstall: function (appId, details, opts) {
                var args = CinterSteamDlcArgs(appId, details, opts);
                return self.request("cinterforge.dlc.uninstall", args.payload, args.opts).then(function (result) {
                    self._nativeFeatureInventoryPromise = null; self.gNativeFeatureInventoryLoaded = false; self._nativeFeatureInventoryInvalidated = true; self._modelManifestPromises = {};
                    return result;
                });
            },

            openStorePage: function (appId, opts) {
                return self.request("cinterforge.dlc.openStorePage", {
                    appId: CinterSteamNormalizeAppId(appId)
                }, opts);
            }
        };
    },

    content: function () {
        var self = this;
        return {
            rescan: function (opts) {
                // One deterministic post-mutation transaction:
                // 1) let C++ reconcile its provider-specific content state;
                // 2) rebuild the runtime PlugIns manifest from the resulting Models state;
                // 3) invalidate every CinterSteam projection;
                // 4) load and publish one new native feature-inventory snapshot.
                return Promise.resolve(self.request("cinterforge.content.rescan", {}, opts)).then(function (nativeResult) {
                    return fetch('/automation/installed-plugins?force=1', { cache: 'no-store' }).then(function (response) {
                        return response.json().catch(function () { return null; }).then(function (manifest) {
                            if (!response.ok || !manifest || manifest.ok === false) {
                                throw new Error((manifest && manifest.error) || ('installed-plugins rebuild failed: HTTP ' + response.status));
                            }
                            self.gInstalledPluginManifest = manifest;
                            self.gInstalledPluginManifestLoaded = true;
                            self._installedPluginManifestPromise = null;
                            self._nativeFeatureInventoryPromise = null;
                            self.gNativeFeatureInventoryLoaded = false;
                            self._nativeFeatureInventoryInvalidated = true;
                            self._modelManifestPromises = {};
                            return self.loadNativeFeatureInventory(true).then(function (inventory) {
                                return { ok: true, rescanned: true, native: nativeResult, manifest: manifest, inventory: inventory };
                            });
                        });
                    });
                });
            },

            getMountedPacks: function (opts) {
                return self.request("steam.content.getMountedPacks", {}, opts);
            },

            mountWorkshopItem: function (itemId, opts) {
                return self.request("steam.content.mountWorkshopItem", {
                    itemId: String(itemId || "")
                }, opts);
            },

            mountDlc: function (appId, opts) {
                return self.request("steam.content.mountDlc", {
                    appId: CinterSteamNormalizeAppId(appId)
                }, opts);
            },

            unmount: function (sourceId, opts) {
                return self.request("steam.content.unmount", {
                    sourceId: String(sourceId || "")
                }, opts);
            }
        };
    }
};


CinterSteam.prototype.normalizeDlcStatus = function (resp) {
    return CinterSteamNormalizeDlcStatus(resp);
};

window.CinterSteamNormalizeDlcStatus = CinterSteamNormalizeDlcStatus;
function CinterSteamNormalizeDlcStatus(resp) {
    var source = resp || {};
    if (source.result && typeof source.result === "object") source = source.result;
    if (source.result && typeof source.result === "object") source = source.result;
    if (source.ok === false) {
        return {
            state: "error",
            label: source.error || "DLC unavailable",
            action: "error",
            button: "Unavailable",
            error: source.error || "DLC unavailable",
            mode: source.mode || ""
        };
    }

    var installed = !!(source.installed || source.isInstalled || source.is_installed || source.result === true);
    var owned = !!(source.owned || source.isOwned || source.is_owned);
    var forSale = !!(source.for_sale || source.forSale || source.store);
    var installable = source.installable !== false;
    var progress = Number(source.download_progress || source.downloadProgress || 0);
    var hasProgress = !!(source.download_progress_available || source.downloadProgressAvailable);
    var mode = source.mode || "";

    if (installed) return { state: "installed", label: "Installed", action: "uninstall", button: "Uninstall", progress: 1, mode: mode, raw: source };
    if (!installable) return { state: "unavailable", label: source.error || "Not installed locally", action: "none", button: "Unavailable", progress: 0, mode: mode, raw: source };
    if (forSale && !owned) return { state: "for_sale", label: "For Sale", action: "buy", button: "Buy", progress: 0, mode: mode, raw: source };
    if (hasProgress && progress > 0 && progress < 1) {
        var pct = Math.max(1, Math.min(99, Math.round(progress * 100)));
        return { state: "installing", label: "Installing " + pct + "%", action: "install", button: "Installing…", progress: progress, mode: mode, raw: source };
    }
    return { state: "available", label: "Available For Install", action: "install", button: "Install", progress: 0, mode: mode, raw: source };
}

window.CinterSteamNormalizeBridgeResponse = CinterSteamNormalizeBridgeResponse;
function CinterSteamNormalizeBridgeResponse(resp) {
    if (!resp) {
        return {
            ok: false,
            error: "Empty bridge response"
        };
    }

    if (typeof resp === "string") {
        try {
            resp = JSON.parse(resp);
        } catch (e) {
            return {
                ok: false,
                error: "Invalid bridge JSON",
                raw: resp
            };
        }
    }

    if (resp.ok === false) {
        return resp;
    }

    if (resp.phase === "done") {
        if (resp.ok === false) return resp;
        if (resp.result && typeof resp.result === "object" && resp.result.ok !== undefined) return resp.result;
        return {
            ok: true,
            result: resp.result !== undefined ? resp.result : resp
        };
    }

    if (resp.result && typeof resp.result === "object" && resp.result.ok !== undefined) {
        return resp.result;
    }

    if (resp.ok === true) {
        return resp;
    }

    return {
        ok: true,
        result: resp
    };
}

function CinterSteamNormalizeIdArray(value) {
    if (Array.isArray(value)) {
        return value.map(function (v) { return String(v || ""); }).filter(function (v) { return !!v; });
    }
    if (value === undefined || value === null || value === "") return [];
    return [String(value)];
}

function CinterSteamNormalizeAppId(value) {
    var n = Number(value || 0);
    if (!isFinite(n) || n < 0) return 0;
    return Math.floor(n);
}

function CinterSteamDlcArgs(appId, details, opts) {
    var payload = { appId: CinterSteamNormalizeAppId(appId) };
    var options = opts || null;
    if (details && typeof details === "object") {
        var hasDlcDetail = !!(details.modelsFolderName || details.models_folder_name || details.modelsFolder || details.models_folder || details.expectedInstallPath || details.expected_install_path);
        if (!options && !hasDlcDetail) {
            options = details;
        } else {
            var folder = details.modelsFolderName || details.models_folder_name || details.modelsFolder || details.models_folder || details.expectedInstallPath || details.expected_install_path || "";
            if (folder) {
                payload.modelsFolderName = String(folder);
                payload.models_folder_name = String(folder);
            }
        }
    } else if (typeof details === "string" && details.trim()) {
        payload.modelsFolderName = details.trim();
        payload.models_folder_name = details.trim();
    }
    return { payload: payload, opts: options || undefined };
}

function CinterSteamNormalizeStringArray(value) {
    if (!Array.isArray(value)) return [];
    return value.map(function (v) { return String(v || "").trim(); }).filter(function (v) { return !!v; });
}

function CinterSteamNormalizeWorkshopQuery(query) {
    query = query || {};

    return {
        text: String(query.text || query.searchText || ""),
        tags: CinterSteamNormalizeStringArray(query.tags || query.requiredTags),
        excludeTags: CinterSteamNormalizeStringArray(query.excludeTags || query.excludedTags),
        requiredKeyValueTags: query.requiredKeyValueTags || {},
        page: Math.max(1, Number(query.page || 1) | 0),
        pageSize: Math.max(1, Math.min(100, Number(query.pageSize || query.numPerPage || 50) | 0)),
        sort: String(query.sort || "trend"),
        returnMetadata: query.returnMetadata !== false,
        returnTags: query.returnTags !== false,
        returnKeyValueTags: query.returnKeyValueTags !== false,
        returnLongDescription: query.returnLongDescription === true,
        onlySubscribed: query.onlySubscribed === true,
        onlyFavorited: query.onlyFavorited === true,
        onlyCreatedByUser: query.onlyCreatedByUser === true,
        creatorSteamId: query.creatorSteamId ? String(query.creatorSteamId) : ""
    };
}

function CinterSteamNormalizeWorkshopPublishItem(item) {
    item = item || {};

    var metadata = item.metadata || {};
    if (typeof metadata !== "string") {
        try {
            metadata = JSON.stringify(metadata || {});
        } catch (_) {
            metadata = "{}";
        }
    }

    return {
        itemId: item.itemId ? String(item.itemId) : "",
        folder: String(item.folder || item.contentFolder || ""),
        title: String(item.title || ""),
        description: String(item.description || ""),
        preview: String(item.preview || item.previewImage || ""),
        tags: CinterSteamNormalizeStringArray(item.tags),
        keyValueTags: item.keyValueTags || {},
        metadata: metadata,
        visibility: String(item.visibility || "public"),
        changeNote: String(item.changeNote || item.changeNotes || "")
    };
}


/*
Shared installed/compatible content resolver.

All workspace menus should use this instead of each workspace guessing from
static JSON, template lists, or Steam-only state.  The runtime source of truth is:
  1. cinterforge.feature.inventory from CinterSteam/C++ for actual installed content
  2. native JSON manifests returned by that same C++ bridge response
*/
CinterSteam.prototype.installedContent = function () {
    var self = this;
    return {
        loadManifest: function (force) { return self.loadNativeFeatureInventory(force); },
        refreshAfterNativeModelInstall: function () {
            return Promise.resolve(self._nativeFeatureInventoryPromise).then(function () {
                self._nativeFeatureInventoryInvalidated = true;
                return self.loadNativeFeatureInventory(true);
            }).then(function (inventory) {
                if (!inventory || inventory.ok === false) throw new Error(inventory && inventory.error || 'Native model inventory refresh failed');
                return inventory;
            });
        },
        getManifest: function () { return self.gNativeFeatureInventory || {}; },
        getEntries: function () { return []; },
        templateInstalled: function (templateName) { return self.templateCardLooksInstalled(templateName); },
        descriptorInstalled: function (descriptor) { return self.pluginDescriptorLooksInstalled(descriptor); },
        getConversationTypes: function (fallbackOrder) { return self.getInstalledConversationTypes(fallbackOrder); },
        getAssistants: function (visibleOnly) { return self.getAssistantRegistryEntries(visibleOnly); },
        getAssistant: function (assistantIdOrConvType) { return self.getAssistantRegistryEntry(assistantIdOrConvType); },
        getIdentifirePluginIds: function () { return self.getInstalledIdentifirePluginIds(); },
        loadDlcStatus: function (force) { return self.loadDlcStatus(force); },
        resolveDlcStatus: function (appId, details) { return self.resolveDlcStatus(appId, details); },
        loadModelManifest: function (payload, force) { return self.loadModelManifest(payload, force); },
        filterModelManifest: function (manifest, selectionKind) { return self.filterInstalledModelManifest(manifest, selectionKind); },
        filterModelManifestBuckets: function (manifest, selectionKind) { return self.filterInstalledModelManifestBuckets(manifest, selectionKind); },
        loadFilteredModelManifest: function (payload, selectionKind, force) { return self.loadFilteredModelManifest(payload, selectionKind, force); },
        formatModelMenu: function (manifest, menuKind) { return self.formatModelMenu(manifest, menuKind); },
        loadModelMenu: function (payload, menuKind, force) { return self.loadModelMenu(payload, menuKind, force); },
        getInventory: function (query, force) { return self.getInstalledContentInventory(query, force); },
        getMenu: function (query, force) { return self.getInstalledContentMenu(query, force); }
    };
};


CinterSteam.prototype.getGalleryQuery = function (queryId, parent) {
    // One authoritative projection from stable Collection query IDs to exact
    // storage fields. CinterFileIO never interprets UI labels or product names.
    var id = String(queryId || "cards").trim().toLowerCase();
    var queries = {
        "cards": { scope: "cards" },
        "control": { scope: "cards", types: ["CRTL"] },
        "conversations": { scope: "cards", types: ["CONV"] },
        "conversation-placeholder": { scope: "cards", empty: true },
        "craftmaster": { scope: "cards", types: ["CRFT", "SKIN"] },
        "tcg": { scope: "cards", types: ["EXPC"] },
        "source": { scope: "cards", types: ["SRC3", "SRCA", "SRCF", "SRCI", "SRCT", "SRCV"] },
        "source-3d": { scope: "cards", types: ["SRC3"] },
        "source-audio": { scope: "cards", types: ["SRCA"] },
        "source-file": { scope: "cards", types: ["SRCF"] },
        "source-image": { scope: "cards", types: ["SRCI"] },
        "source-text": { scope: "cards", types: ["SRCT"] },
        "source-video": { scope: "cards", types: ["SRCV"] },
        "workshop": { scope: "cards", types: ["WRKS"] },
        "magic": { scope: "cards", types: ["SCRY", "VLTI"], families: ["WIZCST"] },
        "pokemon": { scope: "cards", types: ["PTCG", "VLTI"], families: ["POKEMN"] },
        "yugioh": { scope: "cards", types: ["YGDB", "VLTI"], families: ["KONAMI"] },
        "steam": { scope: "cards", empty: true },
        "steam-mods": { scope: "cards", empty: true },
        "steam-packs": { scope: "cards", empty: true },
        "steam-trading": { scope: "cards", empty: true },
        "templates": { scope: "templates" },
        "vault": { scope: "vault" },
        "scans": { scope: "scans" }
    };
    var query = queries[id];
    if (!query) throw new Error("Unknown gallery query id: " + id);
    return {
        scope: query.scope,
        types: Array.isArray(query.types) ? query.types.slice() : [],
        families: Array.isArray(query.families) ? query.families.slice() : [],
        empty: query.empty === true,
        parent: String(parent || "")
    };
};

CinterSteam.prototype.logRuntimeDiagnosticSnapshot = function (reason, inventory) {
    inventory = inventory || this.gNativeFeatureInventory || {};
    var modelManifest = inventory.model_manifest || {};
    var buckets = Array.isArray(modelManifest.buckets) ? modelManifest.buckets : [];
    var modelRows = 0;
    var modelKinds = Object.create(null);
    buckets.forEach(function (bucket) {
        (Array.isArray(bucket.models) ? bucket.models : []).forEach(function (row) {
            modelRows += 1;
            var kind = String((row && row.selection_kind) || 'unknown');
            modelKinds[kind] = (modelKinds[kind] || 0) + 1;
        });
    });
    var diagnostic = {
        reason: String(reason || ''),
        schema: String(inventory.schema || ''),
        mode: String(inventory.mode || ''),
        ok: inventory.ok !== false,
        cinterVisible: inventory.cinter_visible === true,
        cinterAvailable: inventory.cinter_available === true,
        conversationTypes: Array.isArray(inventory.conversation_types) ? inventory.conversation_types.slice() : [],
        assistants: Array.isArray(inventory.assistants) ? inventory.assistants.map(function (entry) {
            var runtime = entry && entry.runtime || {};
            return { id: entry && entry.assistant_id, convType: runtime.conv_type, visible: entry && entry.visible, installed: entry && entry.installed, ragAvailable: entry && entry.rag_available };
        }) : [],
        identifirePlugins: Array.isArray(inventory.identifire_plugins) ? inventory.identifire_plugins.slice() : [],
        payloadCards: Array.isArray(inventory.payload_cards) ? inventory.payload_cards.slice() : [],
        modelFolders: Array.isArray(inventory.model_folders) ? inventory.model_folders.slice() : [],
        modelBucketCount: buckets.length,
        modelRowCount: modelRows,
        modelKinds: modelKinds,
        modelManifestPath: String(inventory.model_manifest_path || ''),
        packManifestPath: String(inventory.pack_manifest_path || ''),
        stylePresetsPath: String(inventory.style_presets_path || '')
    };
    if (window.CinterBridge && typeof CinterBridge.runtimeAudit === 'function') CinterBridge.runtimeAudit('cintersteam.snapshot', diagnostic);
    else console.log('[CinterSteam.Diagnostics] runtime snapshot', diagnostic);
};

CinterSteam.prototype.loadNativeFeatureInventory = function (force) {
    // Always coalesce an in-flight native inventory request. A caller's `force`
    // request only bypasses the completed cache after an actual install,
    // uninstall, or content rescan has invalidated it. Menu/event refreshes are
    // projections of the same snapshot and must never trigger another scan.
    if (this._nativeFeatureInventoryPromise) return this._nativeFeatureInventoryPromise;
    var mustReload = !this.gNativeFeatureInventoryLoaded || this._nativeFeatureInventoryInvalidated === true;
    if (!mustReload) return Promise.resolve(this.gNativeFeatureInventory || {});
    var self = this;
    // The shared installed-content projection is independent of Steam transport.
    var request = window.CINTERFORGE_HOST_MODE === "Terminal"
        ? fetch('/card-service/native/feature-inventory', { cache: 'no-store' }).then(async function (response) {
            var result = await response.json();
            if (!response.ok) throw new Error(result.error || 'Native inventory HTTP ' + response.status);
            return result;
        })
        : this.request('cinterforge.feature.inventory', {}, { timeoutMs: 30000 });
    this._nativeFeatureInventoryPromise = request
        .then(function (response) {
            var inventory = response && response.result ? response.result : response;
            if (!inventory || inventory.ok === false) throw new Error((inventory && inventory.error) || 'Native feature inventory unavailable');
            self.gNativeFeatureInventory = inventory;
            self.gNativeFeatureInventoryLoaded = true;
            self._nativeFeatureInventoryInvalidated = false;
            try { document.dispatchEvent(new CustomEvent('cinter:native-feature-inventory-changed', { detail: inventory })); } catch (_) { }
            self.logRuntimeDiagnosticSnapshot('native-feature-inventory-loaded', inventory);
            return inventory;
        }).catch(function (error) {
            self.gNativeFeatureInventory = { ok: false, assistants: [], payload_cards: [], model_folders: [], cinter_available: false, error: error && error.message ? error.message : String(error || '') };
            self.gNativeFeatureInventoryLoaded = true;
            self._nativeFeatureInventoryInvalidated = false;
            console.error('[CinterSteam.Native] installed feature inventory failed', error);
            return self.gNativeFeatureInventory;
        });
    // Keep the completed value in gNativeFeatureInventory, but release the
    // in-flight slot so a later explicit force refresh can perform one new scan.
    this._nativeFeatureInventoryPromise = this._nativeFeatureInventoryPromise.then(function (value) {
        self._nativeFeatureInventoryPromise = null;
        return value;
    }, function (error) {
        self._nativeFeatureInventoryPromise = null;
        throw error;
    });
    return this._nativeFeatureInventoryPromise;
};

CinterSteam.prototype.loadInstalledPluginManifest = function (force, rebuild) {
    if (!force && this._installedPluginManifestPromise) return this._installedPluginManifestPromise;
    if (!force && this.gInstalledPluginManifest && this.gInstalledPluginManifestLoaded) return Promise.resolve(this.gInstalledPluginManifest);
    var self = this;
    var manifestUrl = '/automation/installed-plugins' + (rebuild ? '?force=1' : '');
    this._installedPluginManifestPromise = fetch(manifestUrl, { cache: 'no-store' })
        .then(function (response) {
            return response.json().catch(function () { return null; }).then(function (json) {
                if (!response.ok || !json || json.ok === false) throw new Error((json && json.error) || ('installed-plugins ' + response.status));
                self.gInstalledPluginManifest = json || { entries: [] };
                self.gInstalledPluginManifestLoaded = true;
                // Installed content changed: every derived model/menu projection is stale.
                self._modelManifestPromises = {};
                try { document.dispatchEvent(new CustomEvent('cinter:installed-plugins-changed', { detail: self.gInstalledPluginManifest })); } catch (_) { }
                return self.gInstalledPluginManifest;
            });
        })
        .catch(function (error) {
            console.warn('[CinterSteam.Installed] installed manifest load failed', error);
            self.gInstalledPluginManifest = self.gInstalledPluginManifest || { ok: false, entries: [], error: error && error.message ? error.message : String(error || 'installed manifest failed') };
            self.gInstalledPluginManifestLoaded = true;
            return self.gInstalledPluginManifest;
        });
    return this._installedPluginManifestPromise;
};

CinterSteam.prototype.getInstalledPluginEntries = function () {
    var manifest = this.gInstalledPluginManifest || {};
    return Array.isArray(manifest.entries) ? manifest.entries : [];
};

CinterSteam.prototype.normalizeTemplateName = function (templateName) {
    var name = String(templateName || '').trim().replace(/\.jpg$/i, '');
    if (name.indexOf('AICTRLCT') === 0) name = 'AICTRL' + name.substring(8);
    return name;
};

CinterSteam.prototype.installedEntryIdentityText = function (entry) {
    entry = entry || {};
    var parts = [
        entry.source_card_name, entry.pack_title, entry.pack_dest, entry.pack_runtime_ref,
        entry.steam_app_name, entry.steam_app_id, entry.app_id, entry.appid, entry.artifact_name,
        entry.pack_name, entry.pack_template, entry.pack_card_template, entry.template_id,
        entry.content_template, entry.pack_models_folder, entry.models_folder_name
    ];
    var templateDests = Array.isArray(entry.template_dests) ? entry.template_dests : [];
    for (var i = 0; i < templateDests.length; i++) parts.push(templateDests[i]);
    return parts.map(function (value) { return String(value || ''); }).join(' ').toLowerCase();
};

CinterSteam.prototype.templateCardLooksInstalled = function (templateName) {
    var name = this.normalizeTemplateName(templateName);
    if (!name) return false;
    var entries = this.getInstalledPluginEntries();
    for (var e = 0; e < entries.length; e++) {
        var entry = entries[e] || {};
        var templateDests = Array.isArray(entry.template_dests) ? entry.template_dests : [];
        for (var d = 0; d < templateDests.length; d++) {
            var tv = this.normalizeTemplateName(String(templateDests[d] || '').split(/[\\/]/).pop());
            if (tv === name) return true;
        }
        // Pack payload cards can themselves be selected in Collection; allow exact
        // payload-card matching without enabling unrelated sibling templates.
        var cardNames = [entry.source_card_name, entry.pack_dest, entry.pack_runtime_ref, entry.pack_template, entry.pack_card_template, entry.template_id, entry.content_template];
        for (var c = 0; c < cardNames.length; c++) {
            var cv = this.normalizeTemplateName(String(cardNames[c] || '').split(/[\\/]/).pop());
            if (cv === name) return true;
        }
    }
    return false;
};

CinterSteam.prototype.pluginDescriptorLooksInstalled = function (descriptor) {
    descriptor = descriptor || {};
    var entries = this.getInstalledPluginEntries();
    if (!entries.length) return false;
    var templateName = String(descriptor.template_name || descriptor.template || descriptor.plugin_id || '').trim();
    if (templateName && this.templateCardLooksInstalled(templateName)) return true;

    function token(value) { return String(value || '').trim().toLowerCase(); }
    function compact(value) { return token(value).replace(/[^a-z0-9]+/g, ''); }
    var strongTokens = [];
    [descriptor.plugin_id, descriptor.uci_type_code, descriptor.publisher_code, descriptor.registry_archive, descriptor.collection_scope, descriptor.pack_name, descriptor.steam_app_name].forEach(function (value) {
        var v = token(value);
        if (v && v.length >= 4) strongTokens.push(v);
        var c = compact(value);
        if (c && c.length >= 4 && strongTokens.indexOf(c) < 0) strongTokens.push(c);
    });
    if (!strongTokens.length) return false;
    for (var i = 0; i < entries.length; i++) {
        var text = this.installedEntryIdentityText(entries[i]);
        var compactText = compact(text);
        for (var t = 0; t < strongTokens.length; t++) {
            var st = strongTokens[t];
            if (text.indexOf(st) >= 0 || compactText.indexOf(st) >= 0) return true;
        }
    }
    return false;
};

CinterSteam.prototype.installedPayloadCardNames = function () {
    var names = Object.create(null);
    var inventory = this.gNativeFeatureInventory || {};
    (Array.isArray(inventory.payload_cards) ? inventory.payload_cards : []).forEach(function (value) {
        value = String(value || '').replace(/\\/g, '/');
        var slash = value.lastIndexOf('/');
        if (slash >= 0) value = value.substring(slash + 1);
        value = value.trim().toLowerCase();
        if (value) names[value] = true;
    });
    return names;
};


CinterSteam.prototype.getAssistantRegistryEntries = function (visibleOnly) {
    var inventory = this.gNativeFeatureInventory || {};
    var rows = Array.isArray(inventory.assistants) ? inventory.assistants.slice() : [];
    rows.sort(function (a, b) {
        var ar = a && a.runtime || {}, br = b && b.runtime || {};
        var ao = Number.isFinite(Number(ar.sort_order)) ? Number(ar.sort_order) : 1000000;
        var bo = Number.isFinite(Number(br.sort_order)) ? Number(br.sort_order) : 1000000;
        if (ao !== bo) return ao - bo;
        return String(a && a.assistant_id || '').localeCompare(String(b && b.assistant_id || ''));
    });
    if (visibleOnly === false) return rows;
    return rows.filter(function (entry) { return entry && entry.visible === true; });
};

CinterSteam.prototype.getAssistantRegistryEntry = function (assistantIdOrConvType) {
    var wanted = String(assistantIdOrConvType || '').trim().toUpperCase();
    if (!wanted) return null;
    var rows = this.getAssistantRegistryEntries(false);
    for (var i = 0; i < rows.length; i++) {
        var entry = rows[i] || {};
        var runtime = entry.runtime || {};
        if (String(entry.assistant_id || '').toUpperCase() === wanted ||
            String(runtime.conv_type || '').toUpperCase() === wanted) return entry;
    }
    return null;
};

CinterSteam.prototype.getInstalledConversationTypes = function (fallbackOrder) {
    var inventory = this.gNativeFeatureInventory || {};
    var nativeTypes = Array.isArray(inventory.conversation_types) ? inventory.conversation_types.map(function (v) { return String(v || '').toUpperCase(); }) : [];
    var order = Array.isArray(fallbackOrder) && fallbackOrder.length ? fallbackOrder.slice() : nativeTypes.slice();
    return order.filter(function (type) { return nativeTypes.indexOf(String(type || '').toUpperCase()) >= 0; });
};

CinterSteam.prototype.getInstalledIdentifirePluginIds = function () {
    var inventory = this.gNativeFeatureInventory || {};
    return Array.isArray(inventory.identifire_plugins) ? inventory.identifire_plugins.map(function (v) { return String(v || ''); }).filter(Boolean) : [];
};

CinterSteam.prototype.loadDlcStatus = function (force) {
    if (!force && this._dlcStatusPromise) return this._dlcStatusPromise;
    if (!force && this.gDlcStatus && this.gDlcStatusLoaded) return Promise.resolve(this.gDlcStatus);
    var self = this;
    this._dlcStatusPromise = fetch('/automation/dlc-status', { cache: 'no-store' })
        .then(function (response) {
            return response.json().catch(function () { return null; }).then(function (json) {
                if (!response.ok || !json || json.ok === false) throw new Error((json && json.error) || ('dlc-status ' + response.status));
                self.gDlcStatus = json || { packs: [], by_app_id: {}, by_expected_path: {} };
                self.gDlcStatusLoaded = true;
                try { document.dispatchEvent(new CustomEvent('cinter:dlc-status-changed', { detail: self.gDlcStatus })); } catch (_) { }
                return self.gDlcStatus;
            });
        })
        .catch(function (error) {
            console.warn('[CinterSteam.Installed] dlc status load failed', error);
            self.gDlcStatus = self.gDlcStatus || { ok: false, packs: [], by_app_id: {}, by_expected_path: {}, error: error && error.message ? error.message : String(error || 'dlc status failed') };
            self.gDlcStatusLoaded = true;
            return self.gDlcStatus;
        });
    return this._dlcStatusPromise;
};

CinterSteam.prototype.resolveDlcStatus = function (appId, details) {
    var self = this;
    details = details || {};
    var wantedApp = String(appId || details.app_id || details.appId || '').trim();
    var wantedFolder = String(details.modelsFolderName || details.models_folder_name || details.modelsFolder || details.models_folder || details.expectedInstallPath || details.expected_install_path || '').trim().replace(/\\/g, '/').toLowerCase();
    function sameFolder(status) {
        if (!wantedFolder) return false;
        var values = [status.models_folder_name, status.expected_install_path, status.resolved_path, status.name];
        for (var i = 0; i < values.length; i++) {
            var v = String(values[i] || '').replace(/\\/g, '/').toLowerCase();
            if (!v) continue;
            if (v === wantedFolder || v.endsWith('/' + wantedFolder) || wantedFolder.endsWith('/' + v)) return true;
        }
        return false;
    }
    return this.loadDlcStatus(false).then(function (status) {
        status = status || {};
        var row = null;
        var byApp = status.by_app_id || status.byAppId || {};
        if (wantedApp && byApp[wantedApp]) row = byApp[wantedApp];
        if (!row) {
            var packs = Array.isArray(status.packs) ? status.packs : [];
            outer: for (var p = 0; p < packs.length; p++) {
                var rows = Array.isArray(packs[p].supported_dlcs) ? packs[p].supported_dlcs : [];
                for (var r = 0; r < rows.length; r++) {
                    var candidate = rows[r] || {};
                    if (wantedApp && String(candidate.app_id || '') === wantedApp) { row = candidate; break outer; }
                    if (sameFolder(candidate)) { row = candidate; break outer; }
                }
            }
        }
        if (!row) return { ok: true, installed: false, owned: !!wantedApp, app_id: wantedApp, missing_status: true };
        return Object.assign({ ok: true, owned: !!wantedApp }, row, { installed: row.installed === true });
    });
};

CinterSteam.prototype.loadModelManifest = function (payload, force) {
    var self = this;
    return this.loadNativeFeatureInventory(force === true).then(function (inventory) {
        var manifest = inventory && inventory.model_manifest;
        if (!manifest || !Array.isArray(manifest.buckets)) {
            throw new Error('Native C++ feature inventory did not return model_manifest');
        }
        return manifest;
    });
};

CinterSteam.prototype.currentModelPlatformKey = function () {
    var raw = '';
    try {
        raw = String(
            (this.gCinter && (this.gCinter.platform || this.gCinter.gPlatform || this.gCinter.os || this.gCinter.operatingSystem)) ||
            (window.Cinter && (window.Cinter.platform || window.Cinter.gPlatform || window.Cinter.os || window.Cinter.operatingSystem)) ||
            (navigator && (navigator.userAgentData && navigator.userAgentData.platform || navigator.platform || navigator.userAgent)) ||
            ''
        ).toLowerCase();
    } catch (_) { raw = ''; }
    if (raw.indexOf('mac') >= 0 || raw.indexOf('darwin') >= 0 || raw.indexOf('iphone') >= 0 || raw.indexOf('ipad') >= 0) return 'mac';
    if (raw.indexOf('win') >= 0) return 'win';
    if (raw.indexOf('linux') >= 0 || raw.indexOf('steam deck') >= 0) return 'linux';
    return raw || 'unknown';
};

CinterSteam.prototype.modelRowSupportsCurrentPlatform = function (row) {
    row = row || {};
    var raw = row.supported_platforms;
    if (raw === undefined || raw === null || raw === '') raw = row.platforms;
    if (raw === undefined || raw === null || raw === '') raw = row.platform;
    if (raw === undefined || raw === null || raw === '') raw = row.support;
    if (raw === undefined || raw === null || raw === '') return true;

    var values = Array.isArray(raw) ? raw : String(raw).split(/[,;/|]+/);
    var tokens = values.map(function (value) {
        return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
    }).filter(Boolean);
    if (!tokens.length) return true;

    var platform = this.currentModelPlatformKey();
    var aliases = {
        mac: { mac: true, macos: true, darwin: true, osx: true, apple: true, all: true, any: true },
        win: { win: true, windows: true, pc: true, all: true, any: true },
        linux: { linux: true, steamdeck: true, all: true, any: true }
    };
    var allowed = aliases[platform] || {};
    allowed[platform.replace(/[^a-z0-9]+/g, '')] = true;
    return tokens.some(function (token) { return allowed[token] === true; });
};


CinterSteam.prototype.currentModelHardwareProfile = function () {
    var platform = this.currentModelPlatformKey();
    var text = '';
    try {
        var cinter = this.gCinter || window.Cinter || {};
        text = [cinter.platform, cinter.gPlatform, cinter.Platform, cinter.serverPlatform, cinter.machineName,
        cinter.cpu, cinter.cpuName, cinter.processor, cinter.gpu, cinter.gpuName,
        navigator && navigator.platform, navigator && navigator.userAgent].join(' ').toLowerCase();
    } catch (_) { text = ''; }

    var gpuText = '';
    try {
        var canvas = document.createElement('canvas');
        var gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
        if (gl) {
            var dbg = gl.getExtension('WEBGL_debug_renderer_info');
            gpuText = [
                dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
                dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)
            ].join(' ').toLowerCase();
        }
    } catch (_) { gpuText = ''; }

    var hardware = (text + ' ' + gpuText).toLowerCase();
    return {
        platform: platform,
        isMac: platform === 'mac',
        isWin: platform === 'win',
        isAmd: /amd|radeon|ryzen/.test(hardware),
        isRyzen: /ryzen/.test(hardware),
        isNvidia: /nvidia|cuda|rtx|gtx|geforce/.test(hardware)
    };
};

CinterSteam.prototype.modelRowSupportsCurrentHardware = function (row) {
    row = row || {};
    var kind = String(row.selection_kind || row.model_kind || row.kind || '').toLowerCase();
    if (kind === 'imaging_model') return true;

    var runtime = String(row.model_runtime || row.runtime || '').trim().toLowerCase();
    var profile = this.currentModelHardwareProfile();
    if (runtime === 'ryzenai') return profile.isWin && profile.isAmd && profile.isRyzen;
    if (runtime === 'onnx') return profile.isWin && profile.isAmd;

    // Standard Diffusers/PyTorch image models are supported on Metal/MPS Mac
    // and CUDA/NVIDIA Windows. They are not offered on AMD Windows.
    if (kind === 'sd_model') {
        if (profile.isMac) return true;
        if (profile.isWin && profile.isAmd) return false;
        if (profile.isWin) return profile.isNvidia || !profile.isAmd;
    }
    return true;
};

CinterSteam.prototype.modelRowLooksInstalled = function (row) {
    // The native C++ model_manifest is already the authoritative installed,
    // local and platform-valid projection.  JavaScript must not guess Pack
    // ownership from filenames, folder fragments, or hard-coded aliases.
    row = row || {};
    return row.installed === true && row.local_available !== false;
};

CinterSteam.prototype.filterInstalledModelManifestBuckets = function (manifest, selectionKind) {
    var wanted = String(selectionKind || '').toLowerCase();
    if (!manifest || !Array.isArray(manifest.buckets)) return null;

    var self = this;
    var filtered = Object.assign({}, manifest);
    var emittedIds = Object.create(null);
    filtered.buckets = [];

    (manifest.buckets || []).forEach(function (bucket) {
        bucket = bucket || {};
        var models = (Array.isArray(bucket.models) ? bucket.models : []).filter(function (model) {
            model = model || {};
            var kind = String(model.selection_kind || model.model_kind || model.kind || '').toLowerCase();
            if (wanted && kind !== wanted) return false;
            if (model.available === false || String(model.available || '').toLowerCase() === 'false') return false;
            // Style presets are compatibility metadata for an installed base model.
            // Only require a separate installed payload when the style row explicitly
            // declares its own DLC binding.
            if (!self.modelRowLooksInstalled(model)) return false;
            // The native CinterSteam manifest is already the installed and
            // platform-valid projection. Do not reclassify hardware from
            // browser or WebGL strings and hide valid AMD/Ryzen rows here.
            return true;
        }).map(function (model) {
            var copy = Object.assign({}, model);
            var id = String(copy.id || copy.value || copy.name || '').trim();
            if (id) emittedIds[id] = true;
            return copy;
        });
        if (!models.length) return;
        var outBucket = Object.assign({}, bucket);
        outBucket.models = models;
        filtered.buckets.push(outBucket);
    });

    var defaults = Object.assign({}, filtered.defaults || {});
    var defaultKey = wanted === 'style_lora' ? 'style_lora_id' : (wanted === 'llm' ? 'llm_model_id' : 'sd_model_id');
    if (defaults[defaultKey] && !emittedIds[String(defaults[defaultKey])]) {
        var first = filtered.buckets.length && filtered.buckets[0].models.length ? filtered.buckets[0].models[0] : null;
        defaults[defaultKey] = first ? String(first.id || first.value || first.name || '') : '';
    }
    filtered.defaults = defaults;
    filtered.ui_filter = {
        installed_only: true,
        local_only: true,
        selection_kind: wanted || '',
        platform: this.currentModelPlatformKey()
    };
    return filtered;
};

CinterSteam.prototype.filterInstalledModelManifest = function (manifest, selectionKind) {
    var filtered = this.filterInstalledModelManifestBuckets(manifest, selectionKind);
    if (!filtered) return [];
    var out = [];
    filtered.buckets.forEach(function (bucket) {
        (bucket.models || []).forEach(function (model) { out.push(model); });
    });
    return out;
};

CinterSteam.prototype.loadFilteredModelManifest = function (payload, selectionKind, force) {
    var self = this;
    // Installed Pack state is a required input to model filtering.  Load the
    // shared authoritative manifest before evaluating any DLC-bound model row;
    // otherwise an empty, not-yet-loaded entry list incorrectly rejects every
    // installed model during workspace startup.
    return Promise.all([
        this.loadNativeFeatureInventory(force === true),
        this.loadModelManifest(payload || {}, force === true)
    ]).then(function (results) {
        var manifest = results[1];
        var filtered = self.filterInstalledModelManifestBuckets(manifest, selectionKind);
        try {
            var count = 0;
            (filtered && filtered.buckets || []).forEach(function (bucket) {
                count += Array.isArray(bucket.models) ? bucket.models.length : 0;
            });
            console.log('[CinterSteam.Installed] filtered model inventory', {
                selectionKind: String(selectionKind || ''),
                installedPacks: Array.isArray((self.gNativeFeatureInventory || {}).payload_cards) ? self.gNativeFeatureInventory.payload_cards.length : 0,
                models: count,
                platform: self.currentModelPlatformKey()
            });
        } catch (_) { }
        return filtered;
    });
};



CinterSteam.prototype.modelMenuOption = function (model, kind, displayName, logicalId, extra) {
    model = model || {};
    extra = extra || {};
    var bucket = model.__bucket || {};
    var manifestId = String(model.id || model.value || '').trim();
    var id = String(logicalId || manifestId || displayName || '').trim();
    var name = String(displayName || model.name || model.label || id).trim();
    var size = String(model.size || '').trim();
    var label = name + (size ? ' • ' + size : '');
    return {
        value: id, id: id, label: label, name: name,
        manifest_model_id: manifestId, manifestModelId: manifestId,
        desc: String(model.description || 'Installed/local'),
        title: String(model.repo_id || model.model_path || name),
        bucket: String(bucket.name || bucket.key || model.dlc_name || ''),
        bucket_key: String(bucket.key || ''), bucket_kind: String(bucket.kind || bucket.key || ''),
        selection_kind: String(kind || model.selection_kind || ''), is_group_header: 'false',
        logical_model_id: logicalId || id,
        canonical_base_model_id: extra.canonicalBaseId || String(model.base_model_id || model.model_base_model_id || id),
        available: 'true', installed: 'true', local_available: 'true', state: 'downloaded', size: size,
        tested: model.tested, updatable: model.updatable,
        dlc_name: model.dlc_name || '', dlcName: model.dlc_name || '', dlc_path: model.dlc_path || '', dlcPath: model.dlc_path || '',
        card_uri: model.card_uri || '', cardUri: model.card_uri || '', model_uri: model.model_uri || '', modelUri: model.model_uri || '',
        repo_id: model.repo_id || '', file_name: model.file_name || '', fileName: model.file_name || '',
        model_path: model.model_path || '', modelPath: model.model_path || '', model_file_path: model.model_file_path || '', modelFilePath: model.model_file_path || '',
        model_runtime: extra.modelRuntime || model.model_runtime || '', modelRuntime: extra.modelRuntime || model.model_runtime || '',
        model_family: extra.modelFamily || model.model_family || '', modelFamily: extra.modelFamily || model.model_family || '',
        onnx_dir: model.onnx_dir || '', onnxDir: model.onnx_dir || '', baked_diffusers_dir: model.baked_diffusers_dir || '', bakedDiffusersDir: model.baked_diffusers_dir || '',
        base_model_id: model.base_model_id || '', baseModelId: model.base_model_id || '', model_base_model_id: model.model_base_model_id || '', modelBaseModelId: model.model_base_model_id || '',
        base_path: model.base_path || '', basePath: model.base_path || '', model_base_path: model.model_base_path || '', modelBasePath: model.model_base_path || '',
        lora_path: model.lora_path || '', loraPath: model.lora_path || '', prompt_key: model.prompt_key || '', promptKey: model.prompt_key || '',
        prompt_injection: model.prompt_injection || '', promptInjection: model.prompt_injection || '', descriptor_token: model.descriptor_token || '', descriptorToken: model.descriptor_token || '',
        requires_source_image: extra.requiresSourceImage ? 'true' : String(model.requires_source_image || ''),
        requiresSourceImage: extra.requiresSourceImage ? 'true' : String(model.requires_source_image || ''),
        imaging_operation: extra.imagingOperation || model.imaging_operation || '', imagingOperation: extra.imagingOperation || model.imaging_operation || ''
    };
};

CinterSteam.prototype.modelMenuHeader = function (label, key) {
    return {
        value: '__group__' + String(key || label || 'group'),
        label: String(label || 'Models'),
        disabled: 'true',
        static: 'true',
        is_group_header: 'true',
        bucket: String(label || ''),
        bucket_kind: 'section',
        selection_kind: 'group'
    };
};

CinterSteam.prototype.formatModelMenu = function (manifest, menuKind) {
    var kind = String(menuKind || '').trim().toLowerCase();
    if (!kind) throw new Error('CinterSteam model menu requires an explicit menu kind.');

    var filtered = this.filterInstalledModelManifestBuckets(manifest, '');
    if (!filtered) return [];

    var self = this;
    function rowsFor(selectionKind) {
        return self.filterInstalledModelManifest(filtered, selectionKind).map(function (model) {
            return self.modelMenuOption(
                model,
                selectionKind,
                model.name || model.label || model.id,
                model.id || model.value || '',
                { canonicalBaseId: model.base_model_id || model.model_base_model_id || model.id || '' }
            );
        });
    }

    if (kind === 'forge-image') {
        var generation = rowsFor('sd_model');
        var editing = rowsFor('imaging_model');
        var out = [];
        if (generation.length) out = out.concat([this.modelMenuHeader('AI Image Generation', 'ai-image-generation')], generation);
        if (editing.length) out = out.concat([this.modelMenuHeader('AI Image Editing', 'ai-image-editing')], editing);
        return out;
    }

    return rowsFor(kind);
};


CinterSteam.prototype.loadModelMenu = function (payload, menuKind, force) {
    var self = this;
    // CinterSteam native inventory is the sole install-state authority.  Do not
    // reload the complete generated catalog here: doing so discards the native
    // installed/uninstalled projection and makes Forge show every model.
    return this.loadNativeFeatureInventory(force === true).then(function (inventory) {
        var manifest = inventory && inventory.model_manifest;
        if (!manifest || !Array.isArray(manifest.buckets)) return [];
        return self.formatModelMenu(manifest, menuKind);
    });
};


CinterSteam.prototype.getInstalledContentInventory = function (query, force) {
    query = query || {};
    var type = String(query.type || '').toLowerCase();
    var payload = Object.assign({}, query.payload || {}, { workspace: query.workspace || '' });
    if (type === 'forge-models') return this.loadModelMenu(payload, 'forge-image', force === true);
    if (type === 'forge-loras') {
        var requestedBaseIds = [query.baseModelId, query.base_model_id, query.manifestModelId, query.manifest_model_id, query.canonicalBaseModelId, query.canonical_base_model_id]
            .map(function (value) { return String(value || '').trim(); }).filter(Boolean);
        function normalizeModelId(value) { return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ''); }
        var requestedNormalized = Object.create(null);
        requestedBaseIds.forEach(function (value) { requestedNormalized[normalizeModelId(value)] = true; });
        return this.loadFilteredModelManifest(payload, 'style_lora', force === true).then(function (manifest) {
            if (!manifest || !requestedBaseIds.length) return manifest;
            manifest.buckets = (manifest.buckets || []).map(function (bucket) {
                var copy = Object.assign({}, bucket);
                copy.models = (bucket.models || []).filter(function (row) {
                    var bindings = row.base_model_ids || row.baseModelIds || row.base_model_id || row.baseModelId || row.model_base_model_id || row.modelBaseModelId || '';
                    var values = Array.isArray(bindings) ? bindings : String(bindings || '').split(/[,;|]+/);
                    values = values.map(function (value) { return String(value || '').trim(); }).filter(Boolean);
                    if (!values.length) return true;
                    return values.some(function (value) { return requestedNormalized[normalizeModelId(value)] === true; });
                });
                return copy;
            }).filter(function (bucket) { return bucket.models.length; });
            var first = manifest.buckets.length && manifest.buckets[0].models.length ? manifest.buckets[0].models[0] : null;
            manifest.defaults = Object.assign({}, manifest.defaults || {}, { style_lora_id: first ? String(first.id || first.value || first.name || '') : '' });
            return manifest;
        });
    }
    if (type === 'cinter-llms') return this.loadFilteredModelManifest(payload, 'llm', force === true);
    if (type === 'model-catalog') return this.loadFilteredModelManifest(payload, query.selectionKind || '', force === true);
    // Pack/template/assistant/Identifire projections are sourced from the same
    // installed Pack manifest. Return entries now; typed formatting can evolve
    // without changing workspace ownership.
    return this.loadNativeFeatureInventory(force === true).then(function (inventory) {
        return { schema: 'cinterforge.installed-content-inventory.v2', type: type, payload_cards: (inventory.payload_cards || []).slice(), model_folders: (inventory.model_folders || []).slice(), cinter_available: inventory.cinter_available === true };
    });
};


CinterSteam.prototype.getNativeCompatibleStylePresetMenu = function (query, force) {
    query = query || {};
    function norm(value) { return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ''); }

    // Forge supplies one authoritative selected base-model identity. Do not union
    // stale aliases from previous selections: a LoRA is compatible only when its
    // declared base binding exactly matches this selected model.
    var selectedBaseModelId = String(
        query.selectedBaseModelId || query.selected_base_model_id ||
        query.manifestModelId || query.manifest_model_id ||
        query.baseModelId || query.base_model_id || ''
    ).trim();
    var selectedBaseKey = norm(selectedBaseModelId);
    if (!selectedBaseKey) throw new Error('Forge LoRA menu requires an authoritative selected base-model id.');

    return this.loadNativeFeatureInventory(force === true).then(function (inventory) {
        var baseOption = {
            value: 'Base',
            id: 'Base',
            label: 'Base',
            name: 'Base',
            title: 'Base model only',
            desc: '',
            descriptor: '',
            selection_kind: 'style_base'
        };
        var manifest = inventory && inventory.model_manifest;
        if (!manifest || !Array.isArray(manifest.buckets)) return [baseOption];

        var out = [baseOption];
        var seen = Object.create(null);
        manifest.buckets.forEach(function (bucket) {
            (bucket.models || []).forEach(function (row) {
                if (String(row.selection_kind || '').toLowerCase() !== 'style_lora') return;

                var bindings = row.base_model_ids || row.baseModelIds || row.model_base_model_id || row.modelBaseModelId || row.base_model_id || row.baseModelId || '';
                var bindingValues = Array.isArray(bindings) ? bindings : String(bindings || '').split(/[,;|]+/);
                bindingValues = bindingValues.map(function (value) { return String(value || '').trim(); }).filter(Boolean);
                if (!bindingValues.length) return;
                if (!bindingValues.some(function (value) { return norm(value) === selectedBaseKey; })) return;

                var id = String(row.id || row.value || '').trim();
                if (!id) throw new Error('Installed style_lora row is missing id/value.');
                var path = String(row.lora_path || row.model_file_path || '').replace(/\\/g, '/').trim();
                if (!path) throw new Error('Installed style_lora row "' + id + '" is missing its local LoRA path.');
                var key = norm(id) + '|' + path.toLowerCase();
                if (seen[key]) return;
                seen[key] = true;

                out.push({
                    value: id,
                    id: id,
                    label: String(row.name || row.label || id),
                    name: String(row.name || row.label || id),
                    title: String(row.description || row.title || ''),
                    desc: String(row.descriptor || ''),
                    descriptor: String(row.descriptor || ''),
                    group: String(bucket.name || row.dlc_name || ''),
                    selection_kind: 'style_lora',
                    style_preset_value: id,
                    manifest_model_id: id,
                    file_name: String(row.file_name || ''),
                    lora_path: path,
                    model_file_path: path,
                    base_model_id: selectedBaseModelId,
                    model_base_model_id: selectedBaseModelId,
                    base_path: String(row.base_path || row.model_base_path || ''),
                    model_base_path: String(row.model_base_path || row.base_path || '')
                });
            });
        });
        return out;
    });
};

CinterSteam.prototype.getInstalledContentMenu = function (query, force) {
    query = query || {};
    var type = String(query.type || '').toLowerCase();
    if (type === 'forge-models') return this.loadModelMenu({ workspace: query.workspace || 'Forge' }, 'forge-image', force === true);
    if (type === 'forge-loras') return this.getNativeCompatibleStylePresetMenu(query, force === true);
    var self = this;
    return this.getInstalledContentInventory(query, force === true).then(function (inventory) {
        var result = type === 'cinter-llms' ? self.formatModelMenu(inventory, 'llm') : inventory;
        var diagnostic = {
            workspace: String(query.workspace || ''),
            type: type,
            force: force === true,
            resultCount: Array.isArray(result) ? result.length : null,
            resultIds: Array.isArray(result) ? result.map(function (row) { return String((row && (row.id || row.value || row.name || row.plugin || row.conv_type)) || ''); }).filter(Boolean) : [],
            schema: result && !Array.isArray(result) ? String(result.schema || '') : ''
        };
        if (window.CinterBridge && typeof CinterBridge.runtimeAudit === 'function') CinterBridge.runtimeAudit('cintersteam.menu.projection', diagnostic);
        else console.log('[CinterSteam.Diagnostics] menu projection', diagnostic);
        return result;
    });
};


(function () {
    if (!window.CinterSteamInstance) {
        window.CinterSteamInstance = new CinterSteam(window.Cinter || null);
    }

    window.CinterForgeSteam = {
        app: window.CinterSteamInstance.app(),
        workshop: window.CinterSteamInstance.workshop(),
        dlc: window.CinterSteamInstance.dlc(),
        content: window.CinterSteamInstance.content(),
        installedContent: window.CinterSteamInstance.installedContent(),

        initialize: function () {
            return window.CinterSteamInstance.initialize();
        },

        ready: function (timeoutMs) {
            return window.CinterSteamInstance.ready(timeoutMs);
        },

        isBridgeAvailable: function () {
            return window.CinterSteamInstance.isBridgeAvailable();
        },

        request: function (command, payload, opts) {
            return window.CinterSteamInstance.request(command, payload, opts);
        },

        on: function (eventName, handler) {
            return window.CinterSteamInstance.on(eventName, handler);
        },

        off: function (eventName, handler) {
            return window.CinterSteamInstance.off(eventName, handler);
        },

        emit: function (eventName, payload) {
            return window.CinterSteamInstance.emit(eventName, payload);
        }
    };
})();
