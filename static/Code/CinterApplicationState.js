/*
CinterApplicationState.js
-----------------------
Cinter-owned application/session state for CinterForge.

This class is the shared state authority between Collection, Forge, and template
plugins.  It does not render UI, load files, or own plugin behavior.  Instead it
answers questions such as:

- What card type/session type is currently active?
- Which selected card belongs to each card type?
- Which template should be used for a loaded card?
- What selected Collection card should be restored after returning from Forge?
- What Forge session should plugins and template menus respect?

Important rule: a loaded card's own metadata wins over stale session state.
Remembered templates are useful for new cards and default modes, but they must
not rewrite a selected saved card from Gold to Silver or from CraftMaster
Character to AIControl.
*/
(function (global) {
    "use strict";

    function clean(value) { return String(value === undefined || value === null ? "" : value).trim(); }
    function lower(value) { return clean(value).toLowerCase(); }

    function CinterApplicationState(cinter) {
        this.cinter = cinter || global.Cinter || null;
        this.sessionTypes = Object.create(null);
        this.selectedCardsByType = Object.create(null);
        this.selectedTemplatesByType = Object.create(null);
        this.selectedUCIsByType = Object.create(null);
        this.currentCardType = "aictrl-full";
        this.currentForgeSession = null;
        this.currentBrewerySession = null;
        this.selectedCollectionCardIdentity = null;
        this._sessionSerial = 0;
        this.RegisterBuiltInFallbacks();
    }

    CinterApplicationState.prototype = {
        constructor: CinterApplicationState,

        /*
        Registers the built-in session contracts used before plugin scripts have
        had a chance to register richer behavior.  These are routing defaults,
        not property-panel fallbacks.  Plugins may extend these contracts later
        with prepareCard/preparePlugin hooks.
        */
        RegisterBuiltInFallbacks: function () {
            // Minimal defaults so Cinter can route even before template plugin scripts finish loading.
            // Plugins may re-register/extend these contracts when loaded.
            this.RegisterSessionType({
                id: "aictrl-full",
                defaultTemplate: "AICTRL-Full-Silver",
                templatePrefixes: ["AICTRL-Full", "AICTRL"],
                textTokens: ["aictrl", "ai control", "control"]
            });
            this.RegisterSessionType({
                id: "craftmaster-world",
                defaultTemplate: "CRAFTMASTER-World",
                templatePrefixes: ["CRAFTMASTER-World"],
                textTokens: ["craftmaster-world", "craftmaster world", "world"]
            });
            this.RegisterSessionType({
                id: "craftmaster-skin",
                defaultTemplate: "CRAFTMASTER-Skin",
                templatePrefixes: ["CRAFTMASTER-Skin"],
                textTokens: ["craftmaster-skin", "craftmaster skin", "minecraft skin", "skin", "player"]
            });
            this.RegisterSessionType({
                id: "source-image",
                defaultTemplate: "SOURCE-Timestamp",
                templatePrefixes: ["SOURCE-Timestamp"],
                textTokens: ["source-image", "source image", "srci", "images/source", "src-i"]
            });
            this.RegisterSessionType({
                id: "source-text",
                defaultTemplate: "SOURCE-Timestamp",
                templatePrefixes: ["SOURCE-Timestamp"],
                textTokens: ["source-text", "source text", "srct"]
            });
            this.RegisterSessionType({
                id: "source-3d",
                defaultTemplate: "SOURCE-Timestamp",
                templatePrefixes: ["SOURCE-Timestamp"],
                textTokens: ["source-3d", "source 3d", "src3"]
            });
            this.RegisterSessionType({
                id: "source-audio",
                defaultTemplate: "SOURCE-Timestamp",
                templatePrefixes: ["SOURCE-Timestamp"],
                textTokens: ["source-audio", "source audio", "srca"]
            });
            this.RegisterSessionType({
                id: "source-video",
                defaultTemplate: "SOURCE-Timestamp",
                templatePrefixes: ["SOURCE-Timestamp"],
                textTokens: ["source-video", "source video", "srcv"]
            });
            this.RegisterSessionType({
                id: "source-file",
                defaultTemplate: "SOURCE-Timestamp",
                templatePrefixes: ["SOURCE-Timestamp"],
                textTokens: ["source-file", "source file", "srcf", "source"]
            });
            this.RegisterSessionType({
                id: "experience-tcg",
                defaultTemplate: "EXPERIENCE-TCG",
                templateNames: ["EXPERIENCE-TCG"],
                templatePrefixes: ["EXPERIENCE-TCG"],
                textTokens: ["experience-tcg", "experience tcg", "experience card", "expc"]
            });
        },

        RegisterSessionType: function (config) {
            config = config || {};
            var id = this.NormalizeCardType(config.id || config.cardType || config.type || "");
            if (!id) return "";
            var existing = this.sessionTypes[id] || { id: id };
            var merged = Object.assign({}, existing, config, { id: id });
            merged.templatePrefixes = Array.isArray(config.templatePrefixes) ? config.templatePrefixes.slice() : (Array.isArray(existing.templatePrefixes) ? existing.templatePrefixes : []);
            merged.templateNames = Array.isArray(config.templateNames) ? config.templateNames.slice() : (Array.isArray(existing.templateNames) ? existing.templateNames : []);
            merged.textTokens = Array.isArray(config.textTokens) ? config.textTokens.slice() : (Array.isArray(existing.textTokens) ? existing.textTokens : []);
            this.sessionTypes[id] = merged;
            return id;
        },

        NormalizeTemplateName: function (templateName) {
            return clean(templateName);
        },

        NormalizeCardType: function (kind) {
            var value = lower(kind);
            if (!value) return "";
            if (value === "ai" || value === "aictrl" || value === "ai-control" || value === "control" || value === "control-card" || value === "aictrl-full") return "aictrl-full";
            if (value === "craftmaster" || value === "craftmaster-world" || value === "craftmaster-world-card" || value === "world") return "craftmaster-world";
            if (value === "craftmaster-skin" || value === "craftmaster-skin-card" || value === "skin" || value === "player") return "craftmaster-skin";
            if (value === "srci" || value === "src-image" || value === "source-images" || value === "image-source") return "source-image";
            if (value === "srct" || value === "src-text" || value === "text-source") return "source-text";
            if (value === "src3" || value === "src-3d" || value === "3d-source") return "source-3d";
            if (value === "srca" || value === "src-audio" || value === "audio-source") return "source-audio";
            if (value === "srcv" || value === "src-video" || value === "video-source") return "source-video";
            if (value === "srcf" || value === "src-file" || value === "file-source" || value === "source") return "source-file";
            if (value === "expc" || value === "experience" || value === "experience-card" || value === "experience-tcg" || value === "tcg-experience" || value === "tcg") return "experience-tcg";
            return value;
        },

        GetSessionType: function (kind) {
            kind = this.NormalizeCardType(kind);
            return kind ? (this.sessionTypes[kind] || null) : null;
        },

        GetTemplateKindForTemplateName: function (templateName) {
            var name = this.NormalizeTemplateName(templateName);
            var lowerName = lower(name);
            if (!lowerName) return "";

            /*
            Template names are not session ids.  AICTRL-Full-Silver should map
            to the aictrl-full session, not to a synthetic
            aictrl-full-silver kind.  Resolve through registered session
            contracts so Cinter stays generic and plugins own their template
            names/prefixes.
            */
            var ids = Object.keys(this.sessionTypes || {});
            var bestPrefixKind = "";
            var bestPrefixLength = 0;

            // Exact matches take precedence over prefixes, regardless of registration order.
            for (var i = 0; i < ids.length; i++) {
                var id = this.NormalizeCardType(ids[i]);
                var config = this.sessionTypes[ids[i]] || {};
                if (lower(id) === lowerName) return id;

                var names = Array.isArray(config.templateNames) ? config.templateNames : [];
                for (var n = 0; n < names.length; n++) {
                    if (lower(this.NormalizeTemplateName(names[n])) === lowerName) return id;
                }
            }

            // A more specific plugin prefix must not lose to an earlier generic one.
            for (var j = 0; j < ids.length; j++) {
                var sessionKind = this.NormalizeCardType(ids[j]);
                var sessionConfig = this.sessionTypes[ids[j]] || {};
                var prefixes = Array.isArray(sessionConfig.templatePrefixes) ? sessionConfig.templatePrefixes : [];
                for (var p = 0; p < prefixes.length; p++) {
                    var prefix = lower(this.NormalizeTemplateName(prefixes[p]));
                    if (prefix && lowerName.indexOf(prefix) === 0 && prefix.length > bestPrefixLength) {
                        bestPrefixKind = sessionKind;
                        bestPrefixLength = prefix.length;
                    }
                }
            }

            if (bestPrefixKind) return bestPrefixKind;
            return this.NormalizeCardType(lowerName);
        },

        GetDefaultTemplateForType: function (kind) {
            kind = this.NormalizeCardType(kind || "aictrl-full") || "aictrl-full";
            var cfg = this.GetSessionType(kind);
            if (!cfg) {
                throw new Error("No Forge session is registered for card type: " + kind);
            }
            var templateName = this.selectedTemplatesByType[kind] || cfg.defaultTemplate;
            if (!templateName) {
                throw new Error("Forge session has no default template: " + kind);
            }
            return this.NormalizeTemplateName(templateName);
        },

        GetBestSessionTypeForText: function (text) {
            text = lower(text);
            if (!text) return "";

            var ids = Object.keys(this.sessionTypes || {});
            var bestId = "";
            var bestScore = 0;
            for (var i = 0; i < ids.length; i++) {
                var cfg = this.sessionTypes[ids[i]] || {};
                var tokens = Array.isArray(cfg.textTokens) ? cfg.textTokens : [];
                for (var t = 0; t < tokens.length; t++) {
                    var token = lower(tokens[t]);
                    if (!token || text.indexOf(token) < 0) continue;
                    /*
                    Use the longest/most-specific token. This prevents generic
                    tokens such as "craftmaster" from stealing a
                    CraftMaster Skin session before the Skin plugin has
                    a chance to match "craftmaster-skin".
                    */
                    var score = token.length;
                    if (score > bestScore) {
                        bestScore = score;
                        bestId = ids[i];
                    }
                }
            }
            return bestId;
        },

        GetCardTypeForCard: function (card, fallbackKind) {
            card = card || (this.cinter && this.cinter.gCurrentControlCard) || null;
            var metadata = card && card.metadata && typeof card.metadata === "object" ? card.metadata : {};

            /*
            Only fields written on the card are explicit. fallbackKind is merely
            caller context and must not override the card/template/gallery data;
            stale Forge sessions commonly pass "aictrl-full" here.
            */
            var explicit = clean(
                (card && card.collection_card_type) || metadata.collection_card_type ||
                (card && card.forge_template_kind) || metadata.forge_template_kind ||
                (card && card.allowed_template_kind) || metadata.allowed_template_kind ||
                (card && card.card_session_type) || metadata.card_session_type ||
                ""
            );
            if (explicit) return this.NormalizeCardType(explicit);

            var templateName = clean(metadata.template_name || metadata.template || metadata.template_id || metadata.templateId || (card && card.template_name) || (card && card.template));
            var templateKind = this.GetTemplateKindForTemplateName(templateName);
            if (templateKind) return templateKind;

            var text = [
                metadata.cf_card_type, metadata.cardType, card && card.cf_card_type, card && card.cardType,
                metadata.uci_type_code, metadata.type_code, card && card.uci_type_code, card && card.type_code,
                metadata.new_card_mode, card && card.new_card_mode,
                metadata.card_category, card && card.card_category,
                metadata.card_section, card && card.card_section,
                metadata.folder, card && card.folder,
                metadata.source_folder, card && card.source_folder,
                metadata.source_path, card && card.source_path,
                metadata.template_name, metadata.template,
                card && card.file, card && card.name
            ].join(" ");

            var textKind = this.GetBestSessionTypeForText(text);
            if (textKind) return textKind;

            return this.NormalizeCardType(fallbackKind || this.currentCardType || "aictrl-full") || "aictrl-full";
        },

        GetCardTypeForGalleryContext: function (context) {
            context = context || {};
            var explicit = clean(context.cardType || context.kind || context.sessionType);
            if (explicit) return this.NormalizeCardType(explicit);
            var text = [context.folder, context.file, context.parent, context.scope, context.section, context.path].join(" ");
            return this.GetBestSessionTypeForText(text);
        },

        /*
        Stores the selected Collection identity.

        The identity contains browser scope/folder/file/uci plus the normalized
        card type/template.  When a decoded card is provided, the card is also
        remembered by card type so Forge can open the exact selected card without
        Collection and Forge depending on each other's globals.
        */
        RememberCollectionSelection: function (context) {
            context = context || {};
            var kind = this.NormalizeCardType(
                context.cardType || context.kind || this.GetCardTypeForGalleryContext(context) || this.currentCardType || "aictrl-full"
            ) || "aictrl-full";
            var card = context.card || null;
            var templateName = kind === "pack" ? clean(context.templateName || context.template || (card && card.metadata && card.metadata.template_id)) : this.ResolveTemplateForCard(card, kind, context.templateName || context.template || "");
            var identity = {
                scope: clean(context.scope),
                parent: clean(context.parent),
                folder: clean(context.folder),
                file: clean(context.file),
                uci: clean(context.uci || context.base),
                galleryKey: clean(context.galleryKey),
                kind: kind,
                cardType: kind,
                templateName: templateName,
                updatedAt: Date.now()
            };
            this.selectedCollectionCardIdentity = identity;
            // Catalog Packs are Collection selections, not editable Forge sessions.
            if (kind === "pack") return identity;
            this.currentCardType = kind;
            this.selectedTemplatesByType[kind] = templateName;
            if (identity.uci) this.selectedUCIsByType[kind] = identity.uci;
            if (card) {
                this.selectedCardsByType[kind] = card;
                this.ApplySessionTypeToCard(card, kind, templateName);
            }
            this.SyncLegacyGlobals();
            return identity;
        },

        GetCollectionSelection: function () {
            return this.selectedCollectionCardIdentity ? Object.assign({}, this.selectedCollectionCardIdentity) : null;
        },

        RememberSelectedCard: function (card, options) {
            options = options || {};
            if (!card) return "";
            var kind = this.NormalizeCardType(options.cardType || options.kind || this.GetCardTypeForCard(card, options.fallbackKind)) || "aictrl-full";
            var templateName = this.ResolveTemplateForCard(card, kind, options.templateName);
            this.selectedCardsByType[kind] = card;
            this.selectedTemplatesByType[kind] = templateName;
            if (options.uci) this.selectedUCIsByType[kind] = clean(options.uci);
            this.currentCardType = kind;
            this.ApplySessionTypeToCard(card, kind, templateName);
            this.SyncLegacyGlobals();
            return kind;
        },

        /*
        Starts or replaces the active Forge session.

        A Forge session locks together the source card, normalized card type, and
        selected template.  Forge uses this session to filter template menus,
        prepare plugins, and avoid mode bleed when moving between AIControl,
        CraftMaster World, and CraftMaster Skin.
        */
        BeginForgeSession: function (options) {
            options = options || {};
            var card = options.card || null;
            var kind = this.NormalizeCardType(options.cardType || options.kind || this.GetCardTypeForCard(card, options.fallbackKind)) || "aictrl-full";
            var templateName = this.ResolveTemplateForCard(card, kind, options.templateName);
            this._sessionSerial += 1;
            this.currentCardType = kind;
            this.selectedTemplatesByType[kind] = templateName;
            if (card) this.selectedCardsByType[kind] = card;
            if (options.uci) this.selectedUCIsByType[kind] = clean(options.uci);
            if (card) this.ApplySessionTypeToCard(card, kind, templateName);

            this.currentForgeSession = {
                id: "forge-" + this._sessionSerial,
                source: clean(options.source || ""),
                cardType: kind,
                templateName: templateName,
                card: card || null,
                locked: options.locked !== false,
                startedAt: Date.now()
            };
            this.SyncLegacyGlobals();
            return this.currentForgeSession;
        },

        BeginBrewerySession: function (options) {
            options = options || {};
            this._sessionSerial += 1;
            var profile = lower(options.profile || "magic") || "magic";
            var selection = options.selection && typeof options.selection === "object" ? options.selection : null;
            this.currentBrewerySession = {
                id: "brewery-" + this._sessionSerial,
                kind: "brewery",
                source: clean(options.source || ""),
                profile: profile,
                selection: selection,
                deck: options.deck && typeof options.deck === "object" ? options.deck : (selection && selection.deck) || null,
                status: "handoff",
                locked: options.locked !== false,
                startedAt: Date.now()
            };
            return this.currentBrewerySession;
        },

        GetCurrentBrewerySession: function () { return this.currentBrewerySession || null; },

        ConsumeBrewerySession: function () {
            var session = this.currentBrewerySession || null;
            this.currentBrewerySession = null;
            return session;
        },

        SetCurrentBrewerySession: function (session, options) {
            session = session && typeof session === "object" ? session : null;
            if (!session) { this.currentBrewerySession = null; return null; }
            options = options || {};
            this.currentBrewerySession = Object.assign({}, session, {
                kind: "brewery",
                status: options.status || session.status || "working",
                updatedAt: Date.now()
            });
            return this.currentBrewerySession;
        },

        GetCurrentForgeSession: function () {
            if (this.currentForgeSession) return this.currentForgeSession;
            return this.BeginForgeSession({
                source: "implicit",
                card: this.cinter && this.cinter.gCurrentControlCard ? this.cinter.gCurrentControlCard : null,
                cardType: this.currentCardType || "aictrl-full"
            });
        },

        GetCurrentForgeCardType: function (card) {
            /*
            When a caller supplies a card, the card is the subject being routed.
            Do not let an older Forge session force it back to AICTRL. When no
            card is supplied, the active Forge session remains authoritative.
            */
            if (card) return this.GetCardTypeForCard(card, this.currentCardType || "aictrl-full");
            var session = this.currentForgeSession;
            if (session && session.cardType) return this.NormalizeCardType(session.cardType);
            return this.NormalizeCardType(this.currentCardType || "aictrl-full") || "aictrl-full";
        },

        /*
        Resolves the template name for a card.

        Precedence matters.  Explicit caller preference is honored when valid,
        then the loaded card's own template metadata, then remembered session
        defaults.  This keeps saved cards authoritative while still allowing new
        Forge cards to start from the current/default template for their mode.
        */
        ResolveTemplateForCard: function (card, kind, preferredTemplate) {
            kind = this.NormalizeCardType(kind || this.GetCardTypeForCard(card)) || "aictrl-full";
            var metadata = card && card.metadata && typeof card.metadata === "object" ? card.metadata : {};
            var hasCard = !!card;
            // Do not resolve the default eagerly: a saved card can carry a
            // valid template even when its session has no default configured.
            var candidates = [preferredTemplate];
            if (hasCard) {
                candidates.push(
                    metadata.template_name,
                    metadata.template,
                    metadata.template_id,
                    metadata.templateId,
                    card.template_name,
                    card.template
                );
            }
            candidates.push(
                this.selectedTemplatesByType[kind],
                this.cinter && this.cinter.gCurrentTemplateName
            );
            for (var i = 0; i < candidates.length; i++) {
                var candidate = this.NormalizeTemplateName(candidates[i]);
                if (!candidate || this.GetTemplateKindForTemplateName(candidate) !== kind) continue;
                if (this.cinter && typeof this.cinter.ResolveTemplatePluginName === "function") {
                    var resolved = this.cinter.ResolveTemplatePluginName("forge", candidate, candidate);
                    if (resolved && this.GetTemplateKindForTemplateName(resolved) === kind) return this.NormalizeTemplateName(resolved);
                }
                return candidate;
            }
            var fallback = this.GetDefaultTemplateForType(kind);
            if (this.cinter && typeof this.cinter.ResolveTemplatePluginName === "function") {
                var resolvedFallback = this.cinter.ResolveTemplatePluginName("forge", fallback, fallback);
                if (resolvedFallback && this.GetTemplateKindForTemplateName(resolvedFallback) === kind) return this.NormalizeTemplateName(resolvedFallback);
            }
            return fallback;
        },

        /*
        Stamps normalized routing fields onto a card object.

        This supports legacy code that still reads card.template_name,
        card.collection_card_type, or metadata.forge_template_kind directly.  It
        should be called only after ResolveTemplateForCard has picked the correct
        template for the loaded card/session.
        */
        ApplySessionTypeToCard: function (card, kind, templateName) {
            if (!card) return null;
            kind = this.NormalizeCardType(kind || this.GetCardTypeForCard(card)) || "aictrl-full";
            templateName = this.NormalizeTemplateName(templateName || this.ResolveTemplateForCard(card, kind));
            card.metadata = card.metadata || {};
            card.collection_card_type = kind;
            card.card_session_type = kind;
            card.forge_template_kind = kind;
            card.allowed_template_kind = kind;
            card.allowed_template_family = kind;
            card.forge_template_lock = templateName;
            card.template_name = templateName;
            card.metadata.collection_card_type = kind;
            card.metadata.card_session_type = kind;
            card.metadata.forge_template_kind = kind;
            card.metadata.allowed_template_kind = kind;
            card.metadata.allowed_template_family = kind;
            card.metadata.forge_template_lock = templateName;
            card.metadata.template_name = templateName;
            card.metadata.template = templateName;
            card.metadata.template_id = templateName;
            card.metadata.templateId = templateName;
            var cfg = this.GetSessionType(kind);
            if (cfg && typeof cfg.prepareCard === "function") {
                try { cfg.prepareCard(card, this.cinter, this); } catch (e) { console.warn("[CinterApplicationState] prepareCard failed", e); }
            }
            try { card.json_string = JSON.stringify(card.metadata || {}); } catch (_) { }
            return card;
        },

        GetTemplateDescriptorsForSession: function (workspaceName, descriptors) {
            var session = this.GetCurrentForgeSession();
            var kind = this.NormalizeCardType(session && session.cardType || this.currentCardType || "aictrl-full");
            descriptors = Array.isArray(descriptors) ? descriptors : [];
            var out = [];
            for (var i = 0; i < descriptors.length; i++) {
                var descriptor = descriptors[i] || {};
                if (this.GetTemplateKindForTemplateName(descriptor.templateName || descriptor.id || descriptor.name) === kind) out.push(descriptor);
            }
            return out;
        },

        IsTemplateAllowedForCurrentSession: function (templateName) {
            var session = this.GetCurrentForgeSession();
            var kind = this.NormalizeCardType(session && session.cardType || this.currentCardType || "aictrl-full");
            return this.GetTemplateKindForTemplateName(templateName) === kind;
        },

        PreparePluginForForgeSession: function (plugin, workspace, card) {
            var session = this.GetCurrentForgeSession();
            var cfg = this.GetSessionType(session && session.cardType);
            if (cfg && typeof cfg.preparePlugin === "function") {
                return cfg.preparePlugin(plugin, workspace, card, this.cinter, this);
            }
            return null;
        },

        /*
        Mirrors ApplicationState into historical Cinter globals.

        New code should ask CinterApplicationState directly.  These assignments
        keep older workspaces/plugins working during the migration away from
        loose globals such as gCurrentTemplateName and gForgeTemplateLock.
        */
        SyncLegacyGlobals: function () {
            var cinter = this.cinter;
            if (!cinter) return;
            var session = this.currentForgeSession || null;
            var kind = this.currentCardType || (session && session.cardType) || "aictrl-full";
            var templateName = (session && session.templateName) || this.selectedTemplatesByType[kind] || this.GetDefaultTemplateForType(kind);
            cinter.gCollectionCurrentCardType = kind;
            cinter.gCollectionSelectedCardType = kind;
            cinter.gCurrentCollectionCardType = kind;
            cinter.gCollectionSelectedCardsByCardType = this.selectedCardsByType;
            cinter.gCollectionSelectedTemplatesByCardType = this.selectedTemplatesByType;
            cinter.gCollectionSelectedCardUCIsByCardType = this.selectedUCIsByType;
            cinter.gForgeTemplateKind = kind;
            cinter.gForgeTemplateLock = templateName;
            cinter.gForgeSessionMode = kind;
            cinter.gCurrentTemplateName = templateName;
            if (typeof cinter.SyncBodyCardAttributes === "function") {
                cinter.SyncBodyCardAttributes({
                    cardType: kind,
                    templateName: templateName,
                    card: session && session.card ? session.card : (cinter.gCurrentControlCard || null),
                    uci: this.selectedUCIsByType[kind] || (this.selectedCollectionCardIdentity && this.selectedCollectionCardIdentity.uci) || ""
                });
            }
        },

        // Lowercase compatibility accessors for older workspace code. New code should call Cinter methods.
        normalizeTemplateName: function (templateName) { return this.NormalizeTemplateName(templateName); },
        normalizeCardType: function (kind) { return this.NormalizeCardType(kind); },
        getTemplateKindForTemplateName: function (templateName) { return this.GetTemplateKindForTemplateName(templateName); },
        getDefaultTemplateForType: function (kind) { return this.GetDefaultTemplateForType(kind); },
        getCardTypeForCard: function (card, fallbackKind) { return this.GetCardTypeForCard(card, fallbackKind); },
        getCardTypeForGalleryContext: function (context) { return this.GetCardTypeForGalleryContext(context); },
        getCurrentCardType: function (card) { return this.GetCurrentForgeCardType(card); },
        getSelectedCard: function (kind) { kind = this.NormalizeCardType(kind || this.currentCardType || "aictrl-full"); return this.selectedCardsByType[kind] || null; },
        getPreferredTemplateForCard: function (card, kind) { return this.ResolveTemplateForCard(card, kind); },
        applyCardTypeToCard: function (card, kind, templateName) { return this.ApplySessionTypeToCard(card, kind, templateName); },
        rememberSelectedCard: function (card, kind, uci, templateName) { return this.RememberSelectedCard(card, { cardType: kind, uci: uci, templateName: templateName }); },
        setCurrentCardType: function (kind, templateName) {
            kind = this.NormalizeCardType(kind || "aictrl-full") || "aictrl-full";
            this.currentCardType = kind;
            if (templateName) this.selectedTemplatesByType[kind] = this.NormalizeTemplateName(templateName);
            this.SyncLegacyGlobals();
            return kind;
        },
        rememberCollectionSelection: function (context) { return this.RememberCollectionSelection(context || {}); },
        getCollectionSelection: function () { return this.GetCollectionSelection(); },
        syncLegacyGlobals: function () { return this.SyncLegacyGlobals(); },

        DescribeCurrentSession: function () {
            var session = this.GetCurrentForgeSession();
            return {
                id: session.id,
                source: session.source,
                cardType: session.cardType,
                templateName: session.templateName,
                locked: session.locked
            };
        }
    };

    global.CinterApplicationState = CinterApplicationState;
})(typeof window !== "undefined" ? window : this);
