// CinterForge.js
/*
Copyright 2025 CinterForge Inc.

Cinter is the process-wide application dispatcher for CinterForge.

Cinter owns:
- workspace creation and workspace switching
- the singleton CinterApplicationState instance
- bridge/download helpers
- template-card package registration and lookup
- shared template-card resolution used by both Forge and Collection
- the one-shot CraftMaster native initialization gate

Workspaces and plugins should call Cinter for cross-workspace services instead of
reaching into each other's globals.  This keeps Forge, Collection, and plugin
code from each maintaining a different idea of the current card, current
session type, template aliases, or template-card cache.
*/

// Immediately Invoked Function Expression (IIFE) to create a global Cinter object
(function () {
    // Declare global-to-page object to contain global-to-viewer elements.
    var global = (function () { return this; }).call();
    global.Cinter = {};
})();

// Shared account state for both hosts. Same-origin native routes use the
// Server-owned account API; this UI snapshot is never authorization.
Cinter.Accounts = {
    state: {status: "loading", account: null, error: ""},
    epoch: 0,
    pending: null,
    changing: false,
    publish(status, account = null, error = "") {
        const next = {status, account, error};
        if (JSON.stringify(this.state) === JSON.stringify(next)) return this.state;
        this.state = next;
        window.dispatchEvent(new Event("cinterforge-account-changed"));
        return this.state;
    },
    async request(path, body, csrf, signal) {
        const options = {credentials: "same-origin", cache: "no-store", signal};
        if (body !== undefined) {
            options.method = "POST";
            options.headers = {"Content-Type": "application/json"};
            if (csrf) options.headers["X-CSRF-Token"] = csrf;
            options.body = JSON.stringify(body);
        }
        const response = await fetch(path, options);
        let data;
        try { data = await response.json(); }
        catch (_) { data = {}; }
        if (!response.ok || data.success === false) {
            const error = new Error(data.error || "Account HTTP " + response.status);
            error.status = response.status;
            throw error;
        }
        return data;
    },
    refresh({fresh = false} = {}) {
        if (this.changing) return Promise.resolve(this.state);
        if (this.pending && !fresh) return this.pending;
        // A completed mutation must not reuse a GET that began before it.
        // Invalidate first so even a late response cannot publish stale grants.
        const epoch = ++this.epoch;
        this.refreshController?.abort();
        const controller = this.refreshController = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        const previous = this.state.status;
        const task = (async () => {
            try {
                const account = await this.request("/api/v1/accounts/me", undefined, undefined, controller.signal);
                if (!account.cinterforge_id || !account.csrf_token || !Array.isArray(account.owned_skus) || !Array.isArray(account.entitlements))
                    throw new Error("Invalid account snapshot");
                // Hosted account access applies to native consumers as well as
                // the hosted shell. A native account snapshot identifies its authority.
                const hosted = window.CINTERFORGE_PRIVATE_STAGING === true || window.CINTERFORGE_PUBLIC_PRODUCTION === true ||
                    ["staging", "production"].includes(account.account_environment);
                const pending = account.staging_access === false || (hosted && account.staging_access !== true);
                if (epoch === this.epoch) this.publish(pending ? "staging-pending" : "authenticated", account);
            } catch (error) {
                if (epoch === this.epoch) {
                    const expired = ["authenticated", "staging-pending", "expired", "offline"].includes(previous);
                    if (error.status === 401) this.publish(expired ? "expired" : "anonymous");
                    else this.publish("offline", null, controller.signal.aborted ? "Account refresh timed out" : error.message);
                }
            }
            finally { clearTimeout(timeout); }
            return this.state;
        })();
        this.pending = task;
        task.finally(() => { if (this.pending === task) this.pending = null; });
        return task;
    },
    async change(path, body, csrf) {
        if (this.changing) throw new Error("An account change is already in progress.");
        this.changing = true;
        ++this.epoch;
        this.refreshController?.abort();
        this.pending = null;
        this.publish("loading");
        try {
            await this.request(path, body, csrf);
            if (path === "/api/v1/auth/logout") this.publish("anonymous");
        } finally {
            this.changing = false;
            // Re-read the actual cookie-backed session even if a mutation fails.
            await this.refresh();
        }
        return this.state;
    },
    login(email, password) { return this.change("/api/v1/auth/login", {email, password}); },
    signup(email, password, invitation) { return this.change("/api/v1/auth/signup", {email, password, invitation}); },
    logout() {
        const csrf = this.state.account?.csrf_token;
        if (!csrf) return Promise.reject(new Error("No current session"));
        return this.change("/api/v1/auth/logout", {}, csrf);
    },
    start() {
        if (this.started) return;
        this.started = true;
        this.refresh();
        const refreshVisible = () => { if (!document.hidden) this.refresh(); };
        window.addEventListener("focus", refreshVisible);
        window.addEventListener("pageshow", refreshVisible);
        document.addEventListener("visibilitychange", refreshVisible);
        window.setInterval(refreshVisible, 15000);
    }
};

/*
 * Public site capability adapter. The Registry serves the single Python API;
 * CDN origins serve the existing static application. The desktop continues to
 * use its existing 20380 native/HTTP bridge.
 * A single API script is addressable as a CGI query route, avoiding rewrite rules.
 */
Cinter.Web = {
    enabled: typeof window !== "undefined" && /^https?:$/.test(window.location.protocol) &&
        (window.CINTERFORGE_WEB_MODE === true || window.location.port !== "20380" ||
            /^\/websites\/dev(?:\/|$)/.test(window.location.pathname)) &&
        window.CINTERFORGE_WEB_MODE !== false &&
        document.documentElement?.dataset.cinterDesktop !== "true",
    apiBase: function () {
        // All app requests are logical /api routes. Hugo serves files on
        // localhost:1313; Python serves the API on the configured local port.
        // Production /api is forwarded by the hosting boundary to Namecheap.
        var siteAPI = window.CINTERFORGE_WEB_API_URL || "/api";
        if (window.CINTERFORGE_ACCOUNT_GATEWAY === true) return "/api";
        if (window.CINTERFORGE_LIVE_HUGO === true) return siteAPI;
        var selected = new URLSearchParams(window.location.search).get("cinterApi");
        // The corporate website may have confirmed a local 20383 preview API before
        // opening this (same-origin) Hugo WebApp. Honor only the fixed loopback
        // endpoint; never accept an arbitrary API origin from the URL.
        if (selected === "local") {
            return "http://127.0.0.1:20383/api";
        }
        var loopback = /^(localhost|127\.0\.0\.1|::1)$/i.test(window.location.hostname);
        if (!loopback) return siteAPI;
        if (selected === "cloudflare") return window.CINTERFORGE_CLOUD_API_URL || siteAPI;
        var port = String(window.CINTERFORGE_LOCAL_API_PORT || "20383");
        if (window.location.port === port) return siteAPI;
        return window.location.protocol + "//" +
            (window.location.hostname === "::1" ? "[::1]" : window.location.hostname) +
            ":" + port + "/api";
    },
    endpoint: function (route) {
        var script = this.apiBase();
        var parts = String(route || "").split("/").filter(Boolean);
        if (window.CINTERFORGE_ACCOUNT_GATEWAY === true) {
            if (parts[0] !== "api" || parts.some(p => p === "." || p === "..")) throw new Error("Invalid account API route");
            return "/" + parts.join("/");
        }
        var resource = parts[1] || "health";
        var params = "resource=" + encodeURIComponent(resource);
        if (resource === "packs" && parts[2]) {
            params = "resource=pack&id=" + encodeURIComponent(parts[2]);
        } else if (resource === "assets" && parts[2]) {
            params = "resource=asset&id=" + encodeURIComponent(parts[2]);
        }
        return script + (script.indexOf("?") >= 0 ? "&" : "?") + params;
    },
    resolveAssetURLs: function (payload) {
        // The catalog contains ONLY Builds-relative preview URLs. The API
        // origin can differ from Hugo's origin, so resolve them at consumption
        // instead of hardcoding one machine or rewriting generated content.
        var base = new URL(this.apiBase(), window.location.href);
        function resolve(value) {
            if (typeof value === "string" && value.indexOf("/_builds-assets/") === 0) {
                return new URL(value, base).href;
            }
            if (Array.isArray(value)) return value.map(resolve);
            if (value && typeof value === "object") {
                Object.keys(value).forEach(function (key) { value[key] = resolve(value[key]); });
            }
            return value;
        }
        return resolve(payload);
    },
    request: function (route, options) {
        var self = this;
        return fetch(this.endpoint(route), Object.assign({ cache: "no-store", credentials: "same-origin" }, options || {}))
            .then(function (response) {
                return response.json().then(function (data) {
                    if (!response.ok) throw new Error(data.error || ("HTTP " + response.status));
                    data = self.resolveAssetURLs(data);
                    if (data.requires_desktop) Cinter.Web.showDownload(data.operation || "This feature");
                    return data;
                });
            });
    },
    showDownload: function (operation) {
        var dialog = document.getElementById("cinter-web-download-overlay");
        if (!dialog) {
            dialog = document.createElement("div");
            dialog.id = "cinter-web-download-overlay";
            dialog.setAttribute("role", "dialog");
            dialog.setAttribute("aria-modal", "true");
            dialog.setAttribute("aria-label", "Download CinterForge");
            dialog.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(5,9,22,.78);font-family:system-ui,sans-serif;color:#fff";
            var panel = document.createElement("section");
            panel.style.cssText = "position:relative;max-width:440px;width:90%;padding:32px;border-radius:16px;background:#17253b;border:1px solid #5e789e;box-shadow:0 16px 90px #000a";
            var title = document.createElement("h2");
            title.textContent = "Download CinterForge";
            var message = document.createElement("p");
            message.id = "cinter-web-download-message";
            var link = document.createElement("a");
            link.id = "cinter-web-download-link";
            link.textContent = "Get CinterForge";
            link.style.cssText = "display:inline-block;padding:10px 16px;color:white;background:#3868b6;border-radius:8px;text-decoration:none";
            link.hidden = true;
            var dismiss = document.createElement("button");
            dismiss.textContent = "Close";
            dismiss.style.cssText = "margin-left:14px;padding:10px;border-radius:8px";
            dismiss.onclick = function () { dialog.remove(); };
            panel.append(title, message, link, dismiss);
            dialog.appendChild(panel);
            dialog.addEventListener("click", function (event) { if (event.target === dialog) dialog.remove(); });
            document.body.appendChild(dialog);
            dismiss.focus();
        }
        var label = document.getElementById("cinter-web-download-message");
        if (label) label.textContent = String(operation || "This feature") + " requires the CinterForge desktop application.";
        this.requestDownloadURL().then(function (url) {
            var link = document.getElementById("cinter-web-download-link");
            if (link && url) { link.href = url; link.hidden = false; }
        });
        return false;
    },
    requestDownloadURL: function () {
        if (this._downloadURL !== undefined) return Promise.resolve(this._downloadURL);
        var self = this;
        return this.request("/api/capabilities").then(function (result) {
            self._downloadURL = result.download_url || "";
            return self._downloadURL;
        }).catch(function () { return ""; });
    }
};

// Checks for initial load, triggers database load or UI setup
var kInitStageBegin = 0
var kInitStageLoadingUCReg = 1
var kInitStageLoadingCraftMaster = 2
var kInitStageLoadingMasterWorkspaceJSON = 3
var kInitStageLoadingWorkspaceJSONs = 4
var kInitStageLoadingAppModeJSON = 5
var kInitStageLoadingInteractiveFiction = 6
var kInitStageInitialize3D = 7
var kInitStageInitializeApplication = 8

function dataUrlToBlob(dataUrl) {
    // data:image/jpeg;base64,XXXX
    const m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl || "");
    if (!m) return null;

    const mime = m[1];
    const b64 = m[2];
    const binStr = atob(b64);

    const len = binStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = binStr.charCodeAt(i);

    return new Blob([bytes], { type: mime });
}

// Initializes Cinter application state and event listeners
Cinter.Initialize = function () {

    /*
        Cinter is initialized
    */

    if (window.__cinterInitialized) return;
    // Staging admission precedes all workspace initialization. The existing
    // Settings overlay is the only login and pending-approval screen.
    if (window.CINTERFORGE_PUBLIC_PRODUCTION === true && !this._productionStarted) {
        this._productionStarted = true;
        const account = this.Accounts;
        account.refresh().then(() => {
            this._stagingAdmitted = account.state.status === "authenticated";
            document.body.toggleAttribute("data-production-anonymous", !this._stagingAdmitted);
            window.addEventListener("cinterforge-account-changed", () => {
                if (account.state.status === "loading") return;
                const admitted = account.state.status === "authenticated";
                if (this._stagingAdmitted !== admitted) {
                    document.body.setAttribute("data-production-anonymous", "true");
                    window.location.reload();
                }
            });
            this.Initialize();
        });
        return;
    }
    if (window.CINTERFORGE_PRIVATE_STAGING === true && !this._stagingStarted) {
        this._stagingStarted = true;
        const account = this.Accounts;
        account.refresh().then(() => {
            this._stagingAdmitted = account.state.status === "authenticated";
            window.addEventListener("cinterforge-account-changed", () => {
                if (account.state.status === "loading" && account.changing) return;
                const admitted = account.state.status === "authenticated";
                if (this._stagingAdmitted !== admitted) {
                    document.body.setAttribute("data-staging-locked", "true");
                    // Reuse the ordinary lifecycle only after verified admission.
                    window.location.reload();
                }
            });
            if (!this._stagingAdmitted) {
                document.body.setAttribute("data-staging-locked", "true");
                this._stagingWorkspaceReady = true;
                window.CinterSettingsPanel.open("account-federation");
                account.start();
                return;
            }
            document.body.removeAttribute("data-staging-locked");
            this.Initialize();
        });
        return;
    }
    if (window.CINTERFORGE_PRIVATE_STAGING === true && !this._stagingAdmitted) return;
    // Native identity is asserted by the authenticated shell itself, not by
    // a port or an optional browser script. Never fall back to ViewAR/Web.
    if (document.documentElement?.dataset.cinterDesktop === "true" &&
        (window.CINTERFORGE_DESKTOP_HOST !== true || !window.CinterForgeDesktopStartup)) {
        this.ReportDesktopStartupError(new Error("Missing integrated Desktop bootstrap"));
        return;
    }
    const startup = window.CinterForgeDesktopStartup;
    if (startup?.settled && !startup.isReady) return;
    window.__cinterInitialized = true;
    this.cinterParentObject = parent.window;

    /*
        Workspaces and other UI
   */
    this.gWorkspaceSettings = new Object();
    this.gMessagesInProgress = new Array();
    this.gWorkspaces = new Object();
    this.gComponents = new Object();
    this.gActiveWorkspaces = new Array()
    this.gUCRegData = new Object()

    this.numWorkspacesLoaded = 0;
    this.gMouseIsDown = false;
    this.gForcedURL = "";
    this.gWorkspaceButtonsVisible = true
    this.gStatusBarVisible = true
    this.gHelpButtonVisible = true
    this.gCinterButtonVisible = true
    // this.gCraftMastetClient = new CinterCraftMasterClient(this)

    /*
        Current State
    */

    this.gCurrentNumber = 1
    this.gCurrentRegistryUCI = null
    this.gCurrentControlCardUCI = null
    this.gCurrentControlCard = null
    this.gSteamUser = ""; // User
    this.gSteamID = ""; // Steam account id / short id when available
    this.gSteamID64 = ""; // Steam 64-bit id when available
    this.gSteamIdHashed = ""; // 6-character Steam id hash when available
    this.gMachineName = ""; // Machine
    this.gCurrentSteamUser = ""; // User on card
    this.gCurrentMachineName = ""; // Machine on card
    this.gCurrentTemplateName = ""; // Template
    if (typeof this.SyncBodyCardAttributes === "function") {
        this.SyncBodyCardAttributes({ cardType: "", templateName: "", uci: "" });
    }
    this.templateCache = {}
    this.templateSourceCache = {}
    this.gUCIMode = "generate"
    this.gHostName = ""
    this.gPlugins = {}
    this.gIdentifirePlugins = {};
    this.gIdentifirePluginOrder = [];
    this.gCurrentIdentifirePluginId = "UCREG-SCRY";

    this.serviceHost = (window.location && window.location.hostname) ? window.location.hostname : "";
    if (this.Web.enabled) {
        // Static content is rooted at the current website directory, which
        // is /websites/dev/ on R2. Desktop bridge URLs remain unchanged.
        this.viewerServiceBase = new URL("./", document.baseURI).href.replace(/\/$/, "");
    } else if (this.serviceHost != "" && this.serviceHost != ".") {
        this.viewerServiceBase = window.CINTERFORGE_DESKTOP_HOST === true
            ? window.location.origin + "/card-service"
            : "http://" + this.serviceHost + ":20380";
    } else {
        this.viewerServiceBase = window.location.href.substring(0, window.location.href.lastIndexOf('/') + 1).replace("file:", "cinterforge:")
    }
    console.log(" this.viewerServiceBase = " + this.viewerServiceBase)
    /*
        Droploader
    */
    this.importedImages = {}
    this.cinterParentObject.DropUploader.init(this, (cinter, file_info, file, text, words, lines, paragraphs) => {
        cinter.FileImported(file_info, file, text, words, lines, paragraphs)

    });

    /*
        3D
    */
    this.g3D = new Cinter3D(this);

    /*
        Downloads and Bridge
    */
    if (this.gDownladManager) {
        this.gDownladManager.destroy?.();
    }
    this.gDownladManager = new CinterDownloadManager(this);

    /*
        Generate progress
    */
    if (this.progressDownloadManager) {
        this.progressDownloadManager.destroy?.();
    }
    this.progressDownloadManager = new CinterProgressDownloadManager(this);

    /*
        Steam Workshop uploader
    */
    this.cinterForgeWorkshopUploader = new CinterForgeWorkshopUploader({ autoInit: true });
    this.RegisterCinterForgePlugin("CinterForgeWorkshopUploader", this.cinterForgeWorkshopUploader);

    /*
        Start idling the initializder
    */
    this.initializationStage = kInitStageBegin;
    this.IdleAppInitialization();

};
Cinter.GetViewerServiceBase = function () {
    return this.viewerServiceBase
}


/*
Cinter-owned application/session state dispatcher.
Workspaces/plugins call Cinter; Cinter owns the singleton and delegates storage to
CinterApplicationState when that class is available.
*/
/*
Returns the Cinter-owned ApplicationState singleton.

ApplicationState is created lazily so older load orders still work.  Once it
exists, it is the canonical place for card/session/template selection state:
Collection selection, Forge sessions, selected cards by card type, selected
UCIs, and compatibility globals are synchronized through it.
*/
Cinter.GetApplicationState = function () {
    if (!this.ApplicationState) {
        if (typeof CinterApplicationState === "function") {
            this.ApplicationState = new CinterApplicationState(this);
        } else if (typeof window !== "undefined" && typeof window.CinterApplicationState === "function") {
            this.ApplicationState = new window.CinterApplicationState(this);
        } else {
            console.warn("[Cinter] CinterApplicationState.js is not loaded.");
            return null;
        }
    }
    return this.ApplicationState;
};

Cinter.RegisterForgeSessionType = function (config) {
    var state = this.GetApplicationState();
    return state && typeof state.RegisterSessionType === "function" ? state.RegisterSessionType(config || {}) : "";
};

Cinter.SetCurrentApplicationCardType = function (cardType, options) {
    var state = this.GetApplicationState();
    if (!state || typeof state.setCurrentCardType !== "function") return "";
    options = options || {};
    return state.setCurrentCardType(cardType, options.templateName || options.template || "");
};

Cinter.RememberSelectedApplicationCard = function (card, options) {
    var state = this.GetApplicationState();
    return state && typeof state.RememberSelectedCard === "function" ? state.RememberSelectedCard(card, options || {}) : "";
};

Cinter.BeginForgeSession = function (options) {
    var state = this.GetApplicationState();
    if (!state || typeof state.BeginForgeSession !== "function") return null;
    var session = state.BeginForgeSession(options || {});
    if (session && session.card) {
        this.gCurrentControlCard = session.card;
        this.gCurrentTemplateName = session.templateName || this.gCurrentTemplateName;
    }
    try {
        console.log("[Cinter.ApplicationState] BeginForgeSession", state.DescribeCurrentSession ? state.DescribeCurrentSession() : session);
    } catch (_) { }
    return session;
};

Cinter.GetCurrentForgeSession = function () {
    var state = this.GetApplicationState();
    return state && typeof state.GetCurrentForgeSession === "function" ? state.GetCurrentForgeSession() : null;
};

/*
 * PROPOSED (Hunk 3b parallel to Begin/Get ForgeSession ~line 211-229)
 *
 * Brewery cross-workspace handoff session storage on Cinter, in parallel to
 * gCurrentControlCard / gCurrentForgeSession.  Safe no-ops until the sender-side
 * source builder (Collection.js / Hunk 5) starts producing requests.
 */
Cinter.BeginBrewerySession = function (options) {
    var state = this.GetApplicationState();
    if (!state || typeof state.BeginBrewerySession !== "function") return null;
    var session = state.BeginBrewerySession(options || {});
    this.log("[Cinter.ApplicationState] BeginBrewerySession", session.source, session.profile,
        ((session.selection && session.selection.ids || []).length) + " cards");
    return session;
};

Cinter.GetCurrentBrewerySession = function () {
    var state = this.GetApplicationState();
    return state && typeof state.GetCurrentBrewerySession === "function" ? state.GetCurrentBrewerySession() : null;
};

Cinter.ConsumeBrewerySession = function () {
    var state = this.GetApplicationState();
    return state && typeof state.ConsumeBrewerySession === "function" ? state.ConsumeBrewerySession() : null;
};

Cinter.SetCurrentBrewerySession = function (session, options) {
    var state = this.GetApplicationState();
    return state && typeof state.SetCurrentBrewerySession === "function"
        ? state.SetCurrentBrewerySession(session, options || {})
        : null;
};

Cinter.GetCurrentForgeCardType = function (card) {
    var state = this.GetApplicationState();
    return state && typeof state.GetCurrentForgeCardType === "function" ? state.GetCurrentForgeCardType(card) : "aictrl-full";
};

Cinter.GetCurrentApplicationCardTypeForBody = function (card) {
    var state = this.GetApplicationState ? this.GetApplicationState() : null;
    var session = state && state.currentForgeSession ? state.currentForgeSession : null;
    var selection = state && state.selectedCollectionCardIdentity ? state.selectedCollectionCardIdentity : null;
    var currentCard = card || (session && session.card) || this.gCurrentControlCard || null;

    if (state && currentCard && typeof state.GetCardTypeForCard === "function") {
        return state.GetCardTypeForCard(currentCard, "");
    }
    if (session && session.cardType) return state && state.NormalizeCardType ? state.NormalizeCardType(session.cardType) : String(session.cardType || "").trim();
    if (selection && selection.cardType) return state && state.NormalizeCardType ? state.NormalizeCardType(selection.cardType) : String(selection.cardType || "").trim();
    if (selection && selection.kind) return state && state.NormalizeCardType ? state.NormalizeCardType(selection.kind) : String(selection.kind || "").trim();
    return "";
};

Cinter.GetCurrentApplicationTemplateForBody = function (card) {
    var state = this.GetApplicationState ? this.GetApplicationState() : null;
    var session = state && state.currentForgeSession ? state.currentForgeSession : null;
    var selection = state && state.selectedCollectionCardIdentity ? state.selectedCollectionCardIdentity : null;
    var currentCard = card || (session && session.card) || this.gCurrentControlCard || null;
    var metadata = currentCard && currentCard.metadata && typeof currentCard.metadata === "object" ? currentCard.metadata : {};
    return String(
        (session && session.templateName) ||
        metadata.template_name ||
        metadata.template ||
        metadata.template_id ||
        metadata.templateId ||
        (currentCard && (currentCard.template_name || currentCard.template || currentCard.template_id || currentCard.templateId)) ||
        (selection && selection.templateName) ||
        this.gCurrentTemplateName ||
        ""
    ).trim();
};

Cinter.GetCurrentApplicationUCIForBody = function (card) {
    var state = this.GetApplicationState ? this.GetApplicationState() : null;
    var session = state && state.currentForgeSession ? state.currentForgeSession : null;
    var selection = state && state.selectedCollectionCardIdentity ? state.selectedCollectionCardIdentity : null;
    var currentCard = card || (session && session.card) || this.gCurrentControlCard || null;
    var metadata = currentCard && currentCard.metadata && typeof currentCard.metadata === "object" ? currentCard.metadata : {};

    if (this.gCurrentControlCardUCI && typeof this.gCurrentControlCardUCI.getCardUCIString === "function") {
        return String(this.gCurrentControlCardUCI.getCardUCIString() || "").trim();
    }
    return String(
        metadata.uci ||
        metadata.card_uci ||
        (currentCard && (currentCard.uci || currentCard.card_uci)) ||
        (selection && (selection.uci || selection.file)) ||
        ""
    ).replace(/\.(jpg|jpeg|png|webp)$/i, "").trim();
};

Cinter.SyncBodyCardAttributes = function (options) {
    options = options || {};
    var body = document.getElementById("mainBody") || document.body;
    if (!body) return;

    var card = options.card || null;
    var cardType = String(options.cardType !== undefined ? options.cardType : this.GetCurrentApplicationCardTypeForBody(card)).trim();
    var templateName = String(options.templateName !== undefined ? options.templateName : this.GetCurrentApplicationTemplateForBody(card)).trim();
    var explicitUci = options.uci !== undefined ? String(options.uci || "").trim() : "";
    var uci = String(explicitUci || this.GetCurrentApplicationUCIForBody(card)).replace(/\.(jpg|jpeg|png|webp)$/i, "").trim();

    body.setAttribute("data-card-type", cardType);
    body.setAttribute("data-card-template-loaded", templateName);
    body.setAttribute("data-card-loaded-uci", uci);
};

Cinter.RememberLastLoadedCard = function (uci) {
    var value = String(uci || "").replace(/\.(jpg|jpeg|png|webp)$/i, "").trim();
    if (!value || !this.viewerServiceBase) return;
    fetch(this.viewerServiceBase + "/lastLoadedCard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uci: value }),
        cache: "no-store"
    }).catch(function (error) {
        console.warn("[CinterForgeCardStorage] failed to remember last loaded card", error);
    });
};

Cinter.GetGalleryCardType = function (context) {
    var state = this.GetApplicationState();
    return state && typeof state.GetCardTypeForGalleryContext === "function" ? state.GetCardTypeForGalleryContext(context || {}) : "";
};

Cinter.ResolveTemplateForForgeSession = function (card, preferredTemplate) {
    var state = this.GetApplicationState();
    if (!state) return preferredTemplate || this.gCurrentTemplateName || "";
    var session = state.currentForgeSession || null;
    var kind = session && session.cardType ? session.cardType : state.GetCardTypeForCard(card);
    return state.ResolveTemplateForCard(card, kind, preferredTemplate);
};

Cinter.PrepareCardForForgeSession = function (card, options) {
    options = options || {};
    var state = this.GetApplicationState();
    if (!state || !card) return card;
    var session = state.currentForgeSession || null;
    var kind = options.cardType || (session && session.cardType) || state.GetCardTypeForCard(card);
    var templateName = options.templateName || (session && session.templateName) || state.ResolveTemplateForCard(card, kind);
    return state.ApplySessionTypeToCard(card, kind, templateName);
};

Cinter.GetTemplatePluginsForCurrentForgeSession = function (workspaceName) {
    var descriptors = this.GetTemplatePluginsForWorkspace(workspaceName || "forge") || [];
    var state = this.GetApplicationState();
    if (!state || typeof state.GetTemplateDescriptorsForSession !== "function") return descriptors;
    var filtered = state.GetTemplateDescriptorsForSession(workspaceName || "forge", descriptors);
    return filtered;
};

Cinter.IsTemplateAllowedForCurrentForgeSession = function (templateName) {
    var state = this.GetApplicationState();
    return state && typeof state.IsTemplateAllowedForCurrentSession === "function" ? state.IsTemplateAllowedForCurrentSession(templateName) : true;
};

Cinter.PreparePluginForForgeSession = function (plugin, workspace, card) {
    var state = this.GetApplicationState();
    if (!state || typeof state.PreparePluginForForgeSession !== "function") return Promise.resolve();
    try {
        var result = state.PreparePluginForForgeSession(plugin, workspace, card);
        if (result && typeof result.then === "function") return result;
        if (result === null || result === undefined) return Promise.resolve();
        return Promise.resolve(result);
    } catch (e) {
        console.warn("[Cinter] PreparePluginForForgeSession failed", e);
        return Promise.resolve();
    }
};

/*
Prepares a Forge session before a workspace switch tears down the source view.

The source workspace, usually Collection, is asked to build an explicit session
request for the currently selected card.  If it cannot, Cinter preserves the
existing Forge session instead of inferring a new AIControl session from stale
state.  This prevents returning from CraftMaster modes from corrupting Control
Card selection or template identity.
*/
Cinter.PrepareForgeSessionForWorkspaceSwitch = function (fromWorkspaceName, toWorkspaceName) {
    if (String(toWorkspaceName || "").toLowerCase() !== "forge") return null;

    /*
    Explicit launch commands, such as Collection's CraftMaster Skin/World
    create-menu actions, already created the authoritative Forge session before
    triggering the workspace switch.  Do not let the generic workspace-switch
    probe rebuild that request from stale Collection selection state, because
    that can demote the session back to AICTRL and lose the CraftMaster template
    lock.
    */
    var existingBeforeSource = this.GetCurrentForgeSession ? this.GetCurrentForgeSession() : null;
    var fromName = String(fromWorkspaceName || this.gCurrentWorkspaceName || "");
    var fromNameLower = fromName.trim().toLowerCase();
    // Only a pending explicit New Card command may override the carousel.
    // A previous New Card session must never override a later click on the
    // Collection -> Forge workspace button.
    var sourceWorkspace = this.gWorkspaces && fromName ? this.gWorkspaces[fromName] : null;
    var pendingExplicitRequest = fromNameLower === "collection" && sourceWorkspace &&
        sourceWorkspace._pendingExplicitForgeSessionRequest;
    if (pendingExplicitRequest) {
        sourceWorkspace._pendingExplicitForgeSessionRequest = null;
        return this.BeginForgeSession(pendingExplicitRequest);
    }

    var request = null;

    try {
        if (sourceWorkspace && typeof sourceWorkspace.BuildForgeSessionRequestForCurrentSelection === "function") {
            request = sourceWorkspace.BuildForgeSessionRequestForCurrentSelection({ source: "workspace-switch", toWorkspace: toWorkspaceName });
        }
    } catch (e) {
        console.warn("[Cinter.ApplicationState] source workspace failed to build Forge session", fromName, e);
        request = null;
    }

    if (request && (request.card || request.cardType)) {
        request.source = request.source || (fromName ? (fromName + "->Forge") : "workspace-switch");
        request.locked = request.locked !== false;
        return this.BeginForgeSession(request);
    }

    /*
    Do not ask Collection as a fallback when the workspace being left did not
    provide a Forge request.  Returning to Forge should preserve the existing
    Forge session instead of letting stale Collection state infer AICTRL/control.
    */
    var existing = this.GetCurrentForgeSession ? this.GetCurrentForgeSession() : null;
    if (existing && existing.card) {
        var existingSource = String(existing.source || "");
        if (existing.locked && (existingSource.indexOf("collection-create-menu") >= 0 || existingSource.indexOf("collection-explicit-launch") >= 0) && fromNameLower !== "collection" && fromNameLower !== "forge") {
            return this.BeginForgeSession({
                source: "workspace-switch-default",
                card: null,
                cardType: "aictrl-full",
                templateName: "AICTRL-Full-Purple",
                locked: false
            });
        }
        this.gCurrentControlCard = existing.card;
        if (existing.templateName) this.gCurrentTemplateName = existing.templateName;
        return existing;
    }

    return null;
};

/*
 * PROPOSED (Hunk 1 parallel to PrepareForgeSessionForWorkspaceSwitch, ~line 363)
 *
 * Brewery cross-workspace handoff. Mirrors the Forge PrepareForgeSession path
 * but gates on toWorkspace === "brewery" instead of "forge".  Forge's
 * Prepare short-circuits to null for to != "forge", so the two never
 * collide: a Collection -> Forge switch only reaches PrepareForge; a
 * Collection -> Brewery switch only reaches this.  The existing Forge
 * function is NOT modified by this hunk.
 */
Cinter.PrepareBrewerySessionForWorkspaceSwitch = function (fromWorkspaceName, toWorkspaceName) {
    if (String(toWorkspaceName || "").toLowerCase() !== "brewery") return null;

    var fromName = String(fromWorkspaceName || this.gCurrentWorkspaceName || "");
    var sourceWorkspace = this.gWorkspaces && fromName ? this.gWorkspaces[fromName] : null;

    var request = null;
    try {
        if (sourceWorkspace &&
            typeof sourceWorkspace.BuildBrewerySessionRequestForCurrentSelection === "function") {
            request = sourceWorkspace.BuildBrewerySessionRequestForCurrentSelection({
                source: "workspace-switch",
                toWorkspace: toWorkspaceName
            });
        }
    } catch (e) {
        console.warn("[Cinter.ApplicationState] source workspace failed to build Brewery session",
            fromName, e);
        request = null;
    }

    if (request && request.selection && request.selection.ids &&
        request.selection.ids.length > 0) {
        request.source = request.source ||
            (fromName ? (fromName + "->Brewery") : "workspace-switch");
        return this.BeginBrewerySession(request);
    }

    var existing = this.GetCurrentBrewerySession();
    if (existing && existing.status === "handoff" && existing.selection && existing.selection.ids &&
        existing.selection.ids.length > 0) {
        return existing;
    }

    return null;
};



/*
Generic one-shot runtime initialization gate.

Plugins own runtime-specific endpoints and labels. Cinter only owns the process-wide
queue/cache semantics so two viewers cannot initialize the same native singleton
at the same time.
*/
Cinter.EnsureRuntimeInitialized = function (key, initFn, options) {
    key = String(key || "").trim().toLowerCase();
    options = options || {};
    if (!key) return Promise.resolve(false);

    this._runtimeInitState = this._runtimeInitState || {};
    var state = this._runtimeInitState[key] || (this._runtimeInitState[key] = {
        initialized: false,
        initializing: false,
        callbacks: [],
        promise: null
    });

    if (state.initialized === true) {
        if (typeof options.callback === "function") {
            try { options.callback(true); } catch (e) { console.warn("Runtime init callback failed", key, e); }
        }
        return Promise.resolve(true);
    }

    if (typeof options.callback === "function") state.callbacks.push(options.callback);
    if (state.initializing === true) return state.promise || Promise.resolve(false);

    var self = this;
    var label = String(options.label || key || "Runtime");
    var origin = String(options.origin || ("runtime." + key + ".initialize"));
    var dots = 0;

    function updateStatus(message, statusState) {
        try {
            if (self.UpdateStatusBar) self.UpdateStatusBar(message, { origin: origin, state: statusState || "loading" });
            else if (self.UpdateStatus) self.UpdateStatus(message);
        } catch (_) { }
    }

    function finish(ok) {
        try { if (state.pump) clearInterval(state.pump); } catch (_) { }
        state.initialized = ok === true;
        state.initializing = false;
        updateStatus(label + (ok ? " initialized" : " initialization failed"), ok ? "success" : "error");
        var callbacks = state.callbacks || [];
        state.callbacks = [];
        for (var i = 0; i < callbacks.length; i++) {
            try { callbacks[i](ok === true); } catch (e) { console.warn("Runtime init callback failed", key, e); }
        }
        return ok === true;
    }

    state.initializing = true;
    updateStatus(label + " initializing", "loading");
    state.pump = setInterval(function () {
        dots = (dots + 1) % 21;
        updateStatus(label + " initializing" + new Array(dots + 1).join("."), "loading");
    }, Number(options.statusIntervalMs || 350));

    state.promise = Promise.resolve()
        .then(function () {
            if (typeof initFn !== "function") throw new Error("Missing runtime init function for " + key);
            return initFn();
        })
        .then(function (result) { return finish(result !== false); })
        .catch(function (err) {
            console.warn("Runtime initialize failed", key, err);
            return finish(false);
        });

    return state.promise;
};

Cinter.IsCraftMasterWorkspaceActive = function () {
    var current = String(this.gCurrentWorkspaceName || this.gCurrentWorkspace || "").toLowerCase();
    if (current !== "forge") return false;

    var forge = this.gWorkspaces && this.gWorkspaces.Forge;
    if (!forge || typeof forge.GetTemplateKindForCard !== "function") return false;
    try {
        return String(forge.GetTemplateKindForCard() || "").indexOf("craftmaster-") === 0;
    } catch (_) {
        return false;
    }
};

Cinter.RefreshCraftMasterWorkspaceIfActive = function () {
    if (!this.IsCraftMasterWorkspaceActive || !this.IsCraftMasterWorkspaceActive()) return;
    var workspace = this.gWorkspaces && this.gWorkspaces[this.gCurrentWorkspace];
    if (workspace && typeof workspace.FillOptions === "function") {
        try { workspace.FillOptions(); } catch (e) { console.warn("CraftMaster workspace refresh failed", e); }
    }
};

Cinter.UpdateCraftMasterInitializationStatus = function (status) {
    status = status || {};
    var state = String(status.state || "initializing");
    var active = this.IsCraftMasterWorkspaceActive && this.IsCraftMasterWorkspaceActive();

    if (active && status.ready !== true) {
        this.UpdateStatusBar("Waiting for initialization...", {
            origin: "Cinter.CraftMasterInitialization",
            state: "loading"
        });
        return;
    }

    var message = "CraftMaster initializing";
    if (state === "ready") message = "CraftMaster initialized";
    else if (state === "refreshing") message = "CraftMaster refreshing worlds and players...";
    else if (state === "complete") message = "CraftMaster initialized";
    else if (state === "failed") message = "CraftMaster initialization failed";

    this.UpdateStatusBar(message, {
        origin: "Cinter.CraftMasterInitialization",
        state: state === "failed" ? "error" : (state === "complete" || state === "ready" ? "success" : "loading")
    });
};

Cinter.EnsureCraftMasterInitialized = function (callback, options) {
    /*
    Native initialization is asynchronous. MCInitialize starts it; the status
    request is the single source of truth for readiness and launch refresh.
    */
    options = options || {};
    var self = this;

    return this.EnsureRuntimeInitialized("craftmaster", function () {
        return new Promise(function (resolve, reject) {
            var bridge = (typeof window !== "undefined") ? window.CinterBridge : null;
            if (!bridge || typeof bridge.request !== "function") {
                reject(new Error("CinterBridge.request is unavailable for CraftMaster initialization"));
                return;
            }

            function request(command, timeoutMs) {
                return bridge.request("cinter.command", { command: command }, {
                    timeoutMs: Number(timeoutMs || 15000),
                    acceptedTimeoutMs: Number(timeoutMs || 15000)
                }).then(function (response) {
                    var payload = response && response.result !== undefined ? response.result : response;
                    if (payload && payload.ok === false) throw new Error(payload.error || "CraftMaster native request failed");
                    return payload;
                });
            }

            function normalizeStatus(payload) {
                if (payload && payload.result !== undefined) payload = payload.result;
                if (typeof payload === "string") {
                    try { payload = JSON.parse(payload); } catch (_) { payload = { state: payload }; }
                }
                return payload || {};
            }

            function pollUntilReady() {
                var readyResolved = false;
                var lastState = "";

                function poll() {
                    request("/craftmaster?MCInitializationStatus", 15000).then(function (payload) {
                        var status = normalizeStatus(payload);
                        var state = String(status.state || "initializing");
                        self.UpdateCraftMasterInitializationStatus(status);

                        if (state !== lastState) {
                            if (state === "ready" || state === "complete") self.RefreshCraftMasterWorkspaceIfActive();
                            if (state === "complete") self.RefreshCraftMasterWorkspaceIfActive();
                            lastState = state;
                        }

                        if (status.ready === true && !readyResolved) {
                            readyResolved = true;
                            resolve(true);
                        }

                        if (state === "failed") {
                            if (!readyResolved) reject(new Error("CraftMaster initialization failed"));
                            return;
                        }

                        // Keep polling through the launch inventory refresh so the
                        // status remains continuous and the active UI refreshes when
                        // the updated snapshots are committed.
                        if (state !== "complete") setTimeout(poll, Number(options.pollIntervalMs || 500));
                    }).catch(function (error) {
                        if (!readyResolved) reject(error);
                        else console.warn("CraftMaster status polling failed", error);
                    });
                }
                poll();
            }

            function startInitialize() {
                if (!bridge.enabled) {
                    reject(new Error("native CinterBridge is not enabled for CraftMaster initialization"));
                    return;
                }
                request("/craftmaster?MCInitialize", Number(options.timeoutMs || 15000))
                    .then(pollUntilReady)
                    .catch(reject);
            }

            try {
                if (typeof bridge.ready === "function" && !bridge.enabled) {
                    bridge.ready(Number(options.readyTimeoutMs || 2500)).then(startInitialize).catch(reject);
                } else {
                    startInitialize();
                }
            } catch (e) {
                reject(e);
            }
        });
    }, {
        label: options.label || "CraftMaster",
        origin: options.origin || "Cinter.EnsureCraftMasterInitialized",
        callback: callback,
        statusIntervalMs: 1000
    }).catch(function (error) {
        console.warn("[Cinter.CraftMaster] native initialization failed", error);
        if (callback) {
            try { callback(false); } catch (e) { console.warn("CraftMaster init callback failed", e); }
        }
        return false;
    });
};

Cinter.IsCraftMasterTemplateInstalled = function () {
    var templates = Array.isArray(this.gTemplateList) ? this.gTemplateList : [];
    for (var i = 0; i < templates.length; i++) {
        var entry = templates[i] || {};
        var id = String(entry.id || entry.name || entry.title || "").trim();
        if (id.indexOf("CRAFTMASTER-World") === 0 || id.indexOf("CRAFTMASTER-Skin") === 0) return true;
        var kind = String(entry.kind || entry.cardType || entry.card_type || "").toLowerCase();
        if (kind.indexOf("craftmaster-world") >= 0 || kind.indexOf("craftmaster-skin") >= 0) return true;
    }
    return false;
};

Cinter.InitializeInstalledCraftMasterRuntime = function (callback) {
    /*
    The retired CraftMaster workspace used to warm native CraftMaster state.
    With the workspace gone, launch owns only the shared native runtime warmup.
    Template plugins still own their own JSON/menu loading when opened.
    */
    if (!this.IsCraftMasterTemplateInstalled || !this.IsCraftMasterTemplateInstalled()) {
        console.log("[Cinter.CraftMaster] no installed CraftMaster template plugin; skipping native runtime initialization");
        if (callback) callback(false);
        return Promise.resolve(false);
    }

    var initializationPromise = this.EnsureCraftMasterInitialized(null, {
        origin: "Cinter.InitializeInstalledCraftMasterRuntime",
        label: "CraftMaster"
    });

    // Launch must never wait for Minecraft inventory discovery. The shared
    // status monitor keeps running and refreshes an active CraftMaster UI when
    // snapshots become ready and again after the launch refresh completes.
    if (callback) callback(true);
    return initializationPromise;
};
Cinter.InitializeRegistryPreflight = function (callback) {
    var self = this;
    function finish(ok, payload) {
        if (callback) callback(ok, payload);
        return payload;
    }

    if (!Array.isArray(this.gTemplateList) || this.gTemplateList.length === 0) {
        var noTemplates = { ok: false, error: "Registry preflight requires initialized template/plugin cards" };
        console.error("[Cinter.Registry] startup preflight failed", noTemplates.error);
        return Promise.resolve(finish(false, noTemplates));
    }

    var service = window.CinterForgeSteam && window.CinterForgeSteam.installedContent;
    if (!service || typeof service.loadManifest !== "function" || typeof service.getIdentifirePluginIds !== "function") {
        var noInventory = { ok: false, error: "Registry preflight requires native installed-content inventory" };
        console.error("[Cinter.Registry] startup preflight failed", noInventory.error);
        return Promise.resolve(finish(false, noInventory));
    }

    console.log("[Cinter.Registry] startup preflight begin");
    return Promise.resolve(service.loadManifest(false)).then(function (inventory) {
        if (!inventory || inventory.ok === false) throw new Error((inventory && inventory.error) || "native installed-content inventory unavailable");
        var ids = service.getIdentifirePluginIds().map(function (v) { return String(v || ""); }).filter(Boolean);
        var expected = [];
        for (var i = 0; i < ids.length; i++) {
            var plugin = self.GetIdentifirePlugin ? self.GetIdentifirePlugin(ids[i]) : null;
            if (!plugin) throw new Error("installed Identifire plugin descriptor unavailable: " + ids[i]);
            expected.push(plugin);
        }
        var expectedPublishers = expected.map(function (p) { return String(p.publisher_code || "").toUpperCase(); }).filter(Boolean);
        console.log("[Cinter.Registry] startup preflight expected publishers", expectedPublishers);

        if (expected.length === 0) {
            return finish(true, { ok: true, expected_publishers: [], verified_publishers: [], active_publisher: "" });
        }

        /*
        Registry runtime intentionally keeps one large publisher resident at a
        time.  Startup preflight therefore proves installed publishers one by
        one instead of asking gUCRegData to retain WIZCST + POKEMN + KONAMI.
        Each load must independently produce non-zero Cards.csv data.  Loading
        the next publisher unloads the previous one.  Finally restore the
        publisher that was active before preflight (or the normal default).
        */
        var originalPublisher = String(self.gActiveRegistryPublisher || "").toUpperCase();
        var originalPluginId = String(self.gCurrentIdentifirePluginId || "");
        var restorePlugin = self.GetRegistryPublisherPlugin ? self.GetRegistryPublisherPlugin(originalPublisher || originalPluginId) : null;
        if (!restorePlugin && self.GetDefaultIdentifirePlugin) restorePlugin = self.GetDefaultIdentifirePlugin();
        if (!restorePlugin) restorePlugin = expected[0];

        var verified = [];
        var failures = [];
        var results = [];
        var chain = Promise.resolve();
        expected.forEach(function (plugin) {
            chain = chain.then(function () {
                var publisher = String(plugin.publisher_code || "").toUpperCase();
                console.log("[Cinter.Registry] startup preflight verifying", publisher, plugin.plugin_id || "");
                return self.LoadIdentifirePluginRegistry(plugin, null, {
                    // Preflight proves the installed card on disk, not a bundle
                    // cached by earlier template discovery.  Force an exact
                    // reload for every publisher so UCREG-PTCG must fetch and
                    // decode UCREG-PTCG.jpg/POKEMN.zip itself.
                    force: true,
                    unload_others: true,
                    load_recognition: false,
                    retry: false,
                    reason: "startup registry preflight verify " + publisher
                }).then(function (result) {
                    results.push(result || {});
                    var cards = Number(result && (result.cards || result.count) || 0);
                    var resident = self.HasRegistryCardsForPublisher && self.HasRegistryCardsForPublisher(publisher);
                    if (!result || result.ok !== true || cards <= 0 || !resident) {
                        var failure = { publisher: publisher, plugin_id: plugin.plugin_id || "", cards: cards, resident: !!resident, error: String(result && result.error || "no registry cards loaded"), result: result || {} };
                        failures.push(failure);
                        console.error("[Cinter.Registry] startup preflight publisher failed; continuing diagnostics", failure);
                        return result;
                    }
                    verified.push(publisher);
                    console.log("[Cinter.Registry] startup preflight verified", publisher, "cards=" + cards);
                    return result;
                }).catch(function (error) {
                    var failure = { publisher: publisher, plugin_id: plugin.plugin_id || "", cards: 0, resident: false, error: String(error && error.message || error || "registry load exception") };
                    failures.push(failure);
                    results.push({ ok: false, publisher_code: publisher, plugin_id: plugin.plugin_id || "", error: failure.error });
                    console.error("[Cinter.Registry] startup preflight publisher exception; continuing diagnostics", failure);
                    return null;
                });
            });
        });

        return chain.then(function () {
            var restorePublisher = String(restorePlugin && restorePlugin.publisher_code || "").toUpperCase();
            if (!restorePlugin) {
                failures.push({ publisher: "", plugin_id: "", cards: 0, resident: false, error: "registry preflight could not resolve active/default publisher to restore" });
                var noRestore = { ok: false, expected_publishers: expectedPublishers, verified_publishers: verified, failures: failures, active_publisher: "", results: results };
                console.error("[Cinter.Registry] startup preflight complete with failures", noRestore);
                return finish(false, noRestore);
            }
            console.log("[Cinter.Registry] startup preflight restoring active publisher", restorePublisher);
            return self.LoadIdentifirePluginRegistry(restorePlugin, null, {
                // Restore from the installed card too; do not reuse a stale
                // pre-preflight bundle after the publisher walk.
                force: true,
                unload_others: true,
                load_recognition: false,
                retry: false,
                reason: "startup registry preflight restore active publisher"
            }).then(function (restoreResult) {
                var restoreCards = Number(restoreResult && (restoreResult.cards || restoreResult.count) || 0);
                var resident = self.HasRegistryCardsForPublisher && self.HasRegistryCardsForPublisher(restorePublisher);
                if (!restoreResult || restoreResult.ok !== true || restoreCards <= 0 || !resident) {
                    failures.push({ publisher: restorePublisher, plugin_id: restorePlugin.plugin_id || "", cards: restoreCards, resident: !!resident, error: String(restoreResult && restoreResult.error || "no registry cards loaded"), phase: "restore", result: restoreResult || {} });
                } else {
                    self.gActiveRegistryPublisher = restorePublisher;
                    if (self.SetCurrentIdentifirePlugin) self.SetCurrentIdentifirePlugin(restorePlugin.plugin_id || restorePublisher);
                }
                var payload = { ok: failures.length === 0, expected_publishers: expectedPublishers, verified_publishers: verified, failures: failures, active_publisher: restorePublisher, results: results, restore_result: restoreResult };
                if (payload.ok) console.log("[Cinter.Registry] startup preflight complete", { expected: expectedPublishers, verified: verified, active: restorePublisher });
                else console.error("[Cinter.Registry] startup preflight complete with failures", payload);
                return finish(payload.ok, payload);
            }).catch(function (error) {
                failures.push({ publisher: restorePublisher, plugin_id: restorePlugin.plugin_id || "", cards: 0, resident: false, error: String(error && error.message || error || "restore exception"), phase: "restore" });
                var payload = { ok: false, expected_publishers: expectedPublishers, verified_publishers: verified, failures: failures, active_publisher: restorePublisher, results: results };
                console.error("[Cinter.Registry] startup preflight restore failed; diagnostics complete", payload);
                return finish(false, payload);
            });
        });
    }).catch(function (error) {
        var payload = { ok: false, error: String(error && error.message || error || "registry preflight failed") };
        console.error("[Cinter.Registry] startup preflight failed", payload.error);
        return finish(false, payload);
    });
};

/*
Interactive Fiction is process-wide runtime state, not Cinter-workspace state.

Cinter owns native bridge initialization and loads the Z-machine inventory once
during application startup. Workspaces consume this cached state instead of
racing CinterBridge initialization independently.
*/
Cinter.RequestInteractiveFictionControl = function (command) {
    return fetch('/cinter.command', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: String(command || '') })
    }).then(function (response) {
        return response.json().catch(function () { return null; }).then(function (payload) {
            if (!response.ok || !payload) {
                throw new Error((payload && payload.error) || ('Interactive Fiction control request failed: HTTP ' + response.status));
            }
            return payload;
        });
    });
};

Cinter.InitializeInteractiveFictionRuntime = function (callback) {
    // IF inventory is part of application initialization.  Use the synchronous
    // HTTP cinter.command control route here: the backend returns the inventory
    // in this request, so startup must not enter the native bridge's asynchronous
    // accepted->done worker protocol for this request/response operation.
    var self = this;
    this.gInteractiveFiction = this.gInteractiveFiction || {
        initialized: false, stories: [], active: false, story: "", error: ""
    };
    return this.RefreshInteractiveFictionInventory().then(function () {
        if (callback) callback(true);
        return self.gInteractiveFiction;
    }).catch(function (error) {
        self.gInteractiveFiction.initialized = false;
        self.gInteractiveFiction.error = String(error && error.message || error || "Interactive Fiction initialization failed");
        console.error("[Cinter.IF] initialization failed", self.gInteractiveFiction.error);
        if (callback) callback(false);
        return self.gInteractiveFiction;
    });
};

Cinter.RefreshInteractiveFictionInventory = function () {
    var self = this;
    console.log("[Cinter.IF] refreshing /interactive-fiction/list");
    return this.RequestInteractiveFictionControl("/interactive-fiction/list").then(function (result) {
        while (result && result.result && typeof result.result === "object") {
            result = result.result;
        }
        result = result || {};
        if (result.ok === false || result.success === false) {
            throw new Error(result.error || "Interactive Fiction inventory refresh failed");
        }
        self.gInteractiveFiction = self.gInteractiveFiction || {};
        self.gInteractiveFiction.stories = Array.isArray(result.stories) ? result.stories : [];
        self.gInteractiveFiction.initialized = true;
        self.gInteractiveFiction.error = "";
        console.log("[Cinter.IF] inventory refreshed", { stories: self.gInteractiveFiction.stories.length });
        return self.gInteractiveFiction.stories;
    });
};

/*
    This is the Initializion Idler
    When one stage of intialization completes, it calls this and we advance to the next sage
    Eventually all of the data is here and we can initialize the application
*/
Cinter.IdleAppInitialization = function () {
    var self = this
    if (this.initializationStage == kInitStageBegin) {

        self.LoadDatabase(() => {
            self.initializationStage = kInitStageLoadingUCReg;
            self.LoadMasterWorkspaceJSON(() => {
                self.initializationStage = kInitStageLoadingMasterWorkspaceJSON;
                self.IdleAppInitialization()
            });
        });
    }
    else if (this.initializationStage == kInitStageLoadingCraftMaster) {
        this.InitializeInstalledCraftMasterRuntime(() => {
            self.initializationStage = kInitStageLoadingMasterWorkspaceJSON;
            self.IdleAppInitialization()
        });
    }
    else if (this.initializationStage == kInitStageLoadingMasterWorkspaceJSON) {
        if (self.numWorkspacesLoaded >= self.gWorkspaces.workspaces.length) {
            self.initializationStage = kInitStageLoadingAppModeJSON;
            self.IdleAppInitialization()
        } else {
            const entry = this.gWorkspaces.workspaces[this.numWorkspacesLoaded];
            if (entry.nativeWorkspace || entry.sharedWorkspace || entry.viewOf ||
                ((window.CINTERFORGE_PRIVATE_STAGING === true || window.CINTERFORGE_PUBLIC_PRODUCTION === true) && !this._stagingAdmitted && entry.name !== "Universe")) {
                self.numWorkspacesLoaded++;
                self.IdleAppInitialization();
                return;
            }
            this.LoadWorkspacesJSON(entry.name, () => {
                self.numWorkspacesLoaded++
                if (self.numWorkspacesLoaded >= self.gWorkspaces.workspaces.length) {
                    self.initializationStage = kInitStageLoadingAppModeJSON;
                }
                self.IdleAppInitialization()
            })
        }
    } else if (this.initializationStage == kInitStageLoadingAppModeJSON) {
        // Requesting app_mode.json initializes the server and returns installed template cards.
        this.InitializedCinterServer(() => {
            if (window.CINTERFORGE_DESKTOP_HOST === true) {
                self.initializationStage = kInitStageInitializeApplication;
                self.IdleAppInitialization();
                return;
            }
            if (self.Web.enabled) {
                // Published Collection uses the Registry's public catalog, not
                // a native Steam inventory or local CraftMaster installer.
                self.initializationStage = kInitStageInitializeApplication;
                self.IdleAppInitialization();
                return;
            }
            self.InitializeInstalledCraftMasterRuntime(() => {
                self.InitializeRegistryPreflight(function (registryOk, registryResult) {
                    if (!registryOk) {
                        console.error("[Cinter.Registry] startup preflight failed; continuing application initialization for complete diagnostics", registryResult || {});
                    }
                    // Interactive Fiction inventory is optional application content.
                    // Do not make packaged story installation a CinterForge launch preflight;
                    // the Cinter workspace refreshes the inventory when IF is actually used.
                    self.initializationStage = kInitStageInitializeApplication;
                    self.IdleAppInitialization();
                });
            })
        })
    } else if (this.initializationStage == kInitStageLoadingInteractiveFiction) {
        this.InitializeInteractiveFictionRuntime(function (ok) {
            if (!ok) {
                console.error("[Cinter.IF] startup preflight failed; continuing application initialization for complete diagnostics", self.gInteractiveFiction || {});
            }
            self.initializationStage = kInitStageInitializeApplication;
            self.IdleAppInitialization();
        });
    } else if (this.initializationStage == kInitStageInitialize3D) {
        //Requesing app_mode.json initializes the server
        self.initializationStage = kInitStageInitializeApplication
        this.Initialize3D(() => {

            self.IdleAppInitialization()
        })
    } else {

        this.InitializeApplication()
    }
};

/*
This calls the server initCinter call
Server loads teh app_mode file, gathers up a bunch of system data, initializees itself and returns the data
*/
Cinter.base36_to_base10 = function (base26_str) {
    decimal_num = 0
    power = 0
    for (char in reversed(base26_str)) {
        // Map A-Z to 0-25
        value = ord(char) - ord('<')
        if (value < 0) {
            value = ord(char) - ord('2') + 31
        }
        decimal_num += value * (39 ** power)
        power += 1
    }
    return decimal_num
}
Cinter.IsIOS = function () {
    // Check for iPhone/iPod via User Agent
    const isIPhone = /iPhone|iPod/.test(navigator.userAgent);

    // Check for iPad (Newer iPads report as 'Macintosh' but have touch support)
    const isIPad = /iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;

    return isIPhone || isIPad;
}

Cinter.ReportDesktopStartupError = function (error) {
    console.error("[Cinter.Desktop] startup failed", error);
    const message = String(error && error.message || error);
    const splash = document.getElementById("SplashFrame");
    const target = splash && splash.querySelector(".message");
    if (target) {
        splash.style.display = "";
        target.setAttribute("role", "alert");
        target.style.whiteSpace = "pre-wrap";
        target.style.overflowWrap = "anywhere";
        target.textContent = "CinterForge Desktop initialization failed:\n" + message;
    }
    window.CinterForgeDesktopStartup?.complete(error);
};

Cinter.FetchDesktopInitialization = async function (url) {
    // The normal download queue treats an HTTP error as a null resource and
    // has a short per-file timeout. Native startup can take longer; consume
    // the one real service response, without a fallback, cache or retry.
    const response = await fetch(url, { cache: "no-store", credentials: "same-origin" });
    const text = await response.text();
    let payload;
    try {
        payload = JSON.parse(text);
    } catch (error) {
        throw new Error("Desktop initialization HTTP " + response.status + ": " + text.slice(0, 2000));
    }
    if (!response.ok) {
        throw new Error("Desktop initialization HTTP " + response.status + ": " + (payload?.error || text.slice(0, 2000)));
    }
    if (!payload || payload.app_mode !== "Desktop" || payload.default_workspace !== "Terminal") {
        throw new Error("Invalid Desktop initialization response: expected Desktop/Terminal");
    }
    return payload;
};

Cinter.InitializedCinterServer = function (callback) {
    console.log("InitializedCinterServer called", performance.now(), new Error().stack);

    if (this._initServerPromise) {
        if (callback) this._initServerPromise.then(() => callback(), error => {
            if (window.CINTERFORGE_DESKTOP_HOST === true) this.ReportDesktopStartupError(error);
            else console.error("[Cinter] initialization failed", error);
        });
        return this._initServerPromise;
    }

    this._initServerPromise = (async () => {
        this.app_mode = "Internal";

        // Do NOT block forever. This is only a bridge-mode hint.
        let bridgeReady = false;
        if (window.CINTERFORGE_HOST_MODE !== "Terminal" &&
            window.CinterBridge && typeof window.CinterBridge.ready === "function") {
            try {
                bridgeReady = await window.CinterBridge.ready(500);
            } catch (e) {
                bridgeReady = false;
                console.warn("CinterBridge.ready failed:", e);
            }
        }

        if (window.CINTERFORGE_DESKTOP_HOST === true) {
            this.app_mode = "Desktop";
        } else if (window.uxpHost != undefined) {
            this.app_mode = "Photoshop";
        } else if (window.CinterBridge?.isSteamHost?.() && (window.CinterBridge.enabled || bridgeReady)) {
            this.app_mode = "Desktop";
        } else if (this.IsIOS()) {
            this.app_mode = "Mobile";
        }

        // Preserve native bundled initialization. Web and standalone Builds
        // previews request the same app-mode response via CinterRuntime.
        const fileToLoad = this.Web.enabled
            ? this.Web.endpoint((window.CINTERFORGE_PRIVATE_STAGING === true || window.CINTERFORGE_PUBLIC_PRODUCTION === true) && !this._stagingAdmitted
                ? "/api/universe/initialize" : "/api/initialize")
            : this.viewerServiceBase + "/Code/Workspaces/app_mode.json?mode=" +
            encodeURIComponent(this.app_mode);

        this.host_mode = window.CINTERFORGE_HOST_MODE || (this.Web.enabled ? "Web" : this.app_mode);
        console.log("InitializedCinterServer - Mode: " + this.app_mode + ", host: " + this.host_mode);

        var self = this;
        return new Promise((resolve, reject) => {
            const initialize = (response) => {
                try {
                    var app_mode = self.Web.enabled ? self.Web.resolveAssetURLs(response) : response;
                    if (window.CINTERFORGE_DESKTOP_HOST === true &&
                        (!app_mode || app_mode.app_mode !== "Desktop" || app_mode.default_workspace !== "Terminal")) {
                        throw new Error("Native initialization requires Desktop/Terminal");
                    }
                    console.log("app_mode = " + app_mode);

                    var i;
                    var workspaceCount = self.gWorkspaces.workspaces.length;
                    self.log(JSON.stringify(response));

                    if (app_mode != null) {
                        self.app_mode = app_mode["app_mode"];
                        self.gBuildMode = String(app_mode["build_mode"] || app_mode["buildMode"] || "");
                        self.build_mode = self.gBuildMode;
                        self.gCurrentWorkspaceName = app_mode["default_workspace"];
                        if (self.app_mode === "Desktop" && self.gCurrentWorkspaceName === "Terminal" && window.CINTERFORGE_DESKTOP_HOST !== true) {
                            self.gCurrentWorkspaceName = "Collection";
                        }
                        self.gWorkspaceButtonsVisible = app_mode["workspace_buttons"];
                        self.gStatusBarVisible = app_mode["status_bar"];
                        self.gHelpButtonVisible = app_mode["help_button"];
                        self.gCinterButtonVisible = app_mode["cinter_button"];
                        self.gOriginalWorkspacesJSON.current = self.gCurrentWorkspaceName;
                        self.gSteamUser = "";
                        self.gCollectionOwnerFolder = String(app_mode["collection_owner_folder"] || "");
                        self.gCinterForgeID = String(app_mode["cinterforge_id"] || "");
                        self.gPublisherCode = String(app_mode["active_publisher_code"] || "");

                        if ("machine_name" in app_mode) {
                            self.gHostName = app_mode["machine_name"];
                            self.gMachineName = app_mode["machine_name"].replace(".local", "");
                            self.gMachineNameHashed = self.gPublisherCode || app_mode["steam_id_hashed"];
                            self.gSteamIdHashed = app_mode["steam_id_hashed"];
                            self.gSteamDisplayName = app_mode["steam_display_name"] || app_mode["steam_name"] || app_mode["steam_user"] || "";
                            self.gSteamName = self.gSteamDisplayName;
                            // Product storage and card metadata use the visible Steam persona, not SteamAppUser/account name.
                            self.gSteamUser = self.gSteamDisplayName;
                            self.gSteamID64 = String(app_mode["steam_id_64"] || "");
                            self.gSteamID = String(app_mode["steam_id"] || self.gSteamID64 || "");
                            self.gCurrentPlatform = app_mode["platform"];
                            self.gCurrentNumber = Number(app_mode["current_number"]);
                            self.gTemplateList = app_mode["templates"];
                            // Startup registry loading is a blocking preflight performed after
                            // app_mode and native installed-content inventory are both ready.  Do
                            // not start background/retry registry work from this assignment; that
                            // races the authoritative preflight and can project an empty target set.
                            self._registryLoadDeferredUntilTemplates = false;
                        }

                        if (self.gSteamUser == "") {
                            self.gSteamUser = self.gMachineName;
                        }

                        var lastLoadedCard = String(app_mode["last_loaded_card"] || app_mode["last_control_card"] || "").trim();
                        if (lastLoadedCard !== "") {
                            self.gCurrentControlCardUCI = new UCI(lastLoadedCard);
                        } else {
                            self.gCurrentControlCardUCI = null;
                            self.gCurrentControlCard = null;
                        }

                        self.gDesktopEntitlements = new Set(Array.isArray(app_mode.entitlements) ? app_mode.entitlements : []);
                        self.gDesktopDevelopmentAccess = window.CINTERFORGE_DESKTOP_HOST === true &&
                            self.app_mode === "Desktop" && app_mode.entitlement_policy === "developer";
                        self.gDesktopFullAccess = self.gDesktopDevelopmentAccess &&
                            app_mode.workspace_access === "Full";
                        self.gDesktopEntitlementTest = self.gDesktopDevelopmentAccess && app_mode.test_mode === true;
                        self.gDesktopAccountPolicy = window.CINTERFORGE_DESKTOP_HOST === true &&
                            (!self.gDesktopDevelopmentAccess || app_mode.account_mode === true);
                        self._entitlementRevision = app_mode.revision;
                        self.gWorkspaceCapabilities = app_mode.capabilities || {};
                        self.gWebExecutionMode = self.Web.enabled && app_mode.execution_mode === "dev" &&
                            app_mode.local_preview === true &&
                            /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname)
                            ? "dev" : "website";
                        self.gWorkspaceLocalPreview = self.gWebExecutionMode === "dev";
                        self.gWebFullAccess = self.gWorkspaceLocalPreview && app_mode.entitlement_policy === "developer";
                        document.body.setAttribute("data-execution-mode", self.Web.enabled
                            ? self.gWebExecutionMode : "terminal");
                        self.gActiveWorkspaces = [];
                        for (i = 0; i < workspaceCount; i++) {
                            var workspaceEntry = self.gWorkspaces.workspaces[i];
                            if (workspaceEntry == undefined) continue;

                            if (self.IsWorkspaceAvailable(workspaceEntry)) {
                                var buttonIDString = "workspaceBtn" + i;
                                var workspaceName = workspaceEntry.name;
                                var iconPath = workspaceEntry.png ? "./Code/Workspaces/" + workspaceName + "/" + workspaceEntry.png : "";
                                self.gActiveWorkspaces.push(workspaceName);
                                self.EnsureWorkspaceControl(workspaceName, buttonIDString, iconPath);
                            }
                        }
                    }

                    if (window.CINTERFORGE_DESKTOP_HOST !== true &&
                        (app_mode == null || (self.IsIOS() && !self.Web.enabled))) {
                        var workspaceName = "ViewAR";
                        var buttonIDString = "workspaceBtn0";
                        self.gCurrentWorkspaceName = workspaceName;
                        self.gOriginalWorkspacesJSON.current = self.gCurrentWorkspaceName;
                        self.gWorkspaceButtonsVisible = false;
                        self.gStatusBarVisible = true;
                        self.gHelpButtonVisible = true;
                        self.gCinterButtonVisible = true;

                        var iconPath = "./Code/Workspaces/" + workspaceName + "/" + workspaceName + ".png";
                        self.gActiveWorkspaces.push(workspaceName);
                        self.EnsureWorkspaceControl(workspaceName, buttonIDString, iconPath);
                    }

                    if (self.app_mode === "Desktop" && !self.gActiveWorkspaces.includes(self.gCurrentWorkspaceName)) {
                        throw new Error("Desktop default workspace is not available: " + self.gCurrentWorkspaceName);
                    }
                    self.UpdateProfileIdentityUI();
                    resolve(response);
                } catch (x) {
                    reject(x);
                }
            };
            if (window.CINTERFORGE_DESKTOP_HOST === true) {
                this.FetchDesktopInitialization(fileToLoad).then(initialize, reject);
            } else {
                this.DownloadItem(fileToLoad, fileToLoad, "json", initialize);
            }
        });
    })();

    if (callback) this._initServerPromise.then(() => callback(), error => {
            if (window.CINTERFORGE_DESKTOP_HOST === true) this.ReportDesktopStartupError(error);
            else console.error("[Cinter] initialization failed", error);
        });
    return this._initServerPromise;
};


Cinter.GetCardIO = function () {
    if (!this.controlCardIO) this.controlCardIO = new CinterCardIO(this);
    return this.controlCardIO;
};

Cinter.LoadCinterCardFromMemory = function (img, file, callback) {
    return this.GetCardIO().LoadCinterCardFromMemory(img, file, callback);
};

Cinter._readCardDataAttr = function (cardElement, keySuffix) {
    if (!cardElement || !keySuffix) {
        return '';
    }
    var dataset = cardElement.dataset || {};
    var camelKey = 'cardInfo' + keySuffix.charAt(0).toUpperCase() + keySuffix.slice(1);
    if (dataset[camelKey]) {
        return dataset[camelKey];
    }
    // TEMP workaround: legacy components emit mixed-case data-cardInfo-* attributes.
    // Normalize lookups here, but we should either standardize on lowercase data attrs
    // or move this helper into a shared utility so other workspaces don't reimplement it.
    var hexKey = keySuffix.replace(/([A-Z])/g, function (m) { return '-' + m.toLowerCase(); }).toLowerCase();
    var candidates = [
        'data-cardInfo-' + keySuffix,
        'data-cardinfo-' + keySuffix,
        'data-cardInfo-' + hexKey,
        'data-cardinfo-' + hexKey
    ];
    for (var i = 0; i < candidates.length; i++) {
        var value = cardElement.getAttribute(candidates[i]);
        if (value) {
            return value;
        }
    }
    return '';
}



Cinter.buildCardImageUrl = function (cardElement) {
    if (!cardElement) {
        return '';
    }
    var folder = this._readCardDataAttr(cardElement, 'folder');
    var file = this._readCardDataAttr(cardElement, 'file');
    var created = this._readCardDataAttr(cardElement, 'created');
    if (!folder || !file) {
        return '';
    }
    var folderParam = encodeURIComponent(folder);
    var fileParam = encodeURIComponent(file);
    var cacheToken = created ? new Date(created).getTime() : Date.now();

    this.templateBaseURL = this.viewerServiceBase + "/user?/Templates/";
    return this.viewerServiceBase + "/ai?folder=" + folderParam + "&file=" + fileParam + "&_=" + cacheToken;
}
Cinter.UncacheItem = function (url) {
    this.gDownladManager.uncacheItem(url)
}
Cinter.DownloadProgressItem = function (url, path, type, completion, progress) {
    this.progressDownloadManager.downloadItem(url, path, type, completion, progress)
}
Cinter.GetFolderList = function (options, callback) {
    if (typeof options === "function") {
        var oldCallback = options;
        var maybeOptions = (arguments.length > 1 && callback && typeof callback === "object") ? callback : {};
        callback = oldCallback;
        options = maybeOptions;
    }
    options = options || {};
    var query = options;
    try {
        if (window.CinterSteamInstance && typeof window.CinterSteamInstance.getGalleryQuery === "function") {
            query = window.CinterSteamInstance.getGalleryQuery(options.scope || "cards", options.parent || "");
        }
    } catch (error) {
        console.error("[Cinter.Gallery] query resolution failed", error);
        if (typeof callback === "function") callback({ ok: false, folders: [], items: [], error: String(error && error.message ? error.message : error) });
        return;
    }
    var params = new URLSearchParams();
    params.set("scope", query.scope || "cards");
    if (options.parent) params.set("parent", options.parent);
    if (query.types && query.types.length) params.set("types", query.types.join(","));
    if (query.families && query.families.length) params.set("families", query.families.join(","));
    if (query.empty === true) params.set("empty", "1");
    var url = this.viewerServiceBase + "/gallery?" + params.toString();
    if (this.Web.enabled) {
        // Browser personal Cards must come from the authenticated synchronized
        // Collection, not the public catalog or the developer's local filesystem.
        if (this.IsHostedBrowser() && !["packs", "published-packs", "published-story-packs"].includes(String(options.scope || "").toLowerCase())) {
            if (typeof callback === "function") callback({ok:true, folders:[], items:[], scope:options.scope || "cards"});
            return;
        }
        this.Web.request("/api/gallery").then(function (data) {
            if (typeof callback === "function") callback(data);
        }).catch(function (error) {
            if (typeof callback === "function") callback({ ok: false, folders: [], items: [], error: String(error) });
        });
        return;
    }
    this.UncacheItem(url)
    this.DownloadItem(url, url, 'json', (response, path_written, url_retrieved) => {
        if (typeof callback === "function") callback(response)
    })
}

Cinter.GetFolderContents = function (folderName, options, callback) {
    if (typeof options === "function") {
        var oldCallback = options;
        var maybeOptions = (arguments.length > 2 && callback && typeof callback === "object") ? callback : {};
        callback = oldCallback;
        options = maybeOptions;
    }
    options = options || {};

    var scope = String(options.scope || "cards").trim();
    var parent = String(options.parent || "").trim();
    var folder = String(folderName || "").trim();
    var scopeLower = scope.toLowerCase();

    // Product v1.0: folder values are Cards-relative paths in the strict
    // Cards/<Publisher>/<Type>/<YYYYMMDD> tree. Scope/parent are filters only.
    folder = folder.replace(/^Cards\//i, "");

    var query = options;
    try {
        if (window.CinterSteamInstance && typeof window.CinterSteamInstance.getGalleryQuery === "function") {
            query = window.CinterSteamInstance.getGalleryQuery(scope || "cards", parent);
        }
    } catch (error) {
        console.error("[Cinter.Gallery] query resolution failed", error);
        if (typeof callback === "function") callback({ ok: false, folders: [], items: [], error: String(error && error.message ? error.message : error) });
        return;
    }
    var params = new URLSearchParams();
    params.set("scope", query.scope || "cards");
    if (parent) params.set("parent", parent);
    if (query.types && query.types.length) params.set("types", query.types.join(","));
    if (query.families && query.families.length) params.set("families", query.families.join(","));
    if (query.empty === true) params.set("empty", "1");
    params.set("folder", folder);
    var url = this.viewerServiceBase + "/gallery?" + params.toString();

    this.UncacheItem(url)
    this.DownloadItem(url, url, 'json', (response, path_written, url_retrieved) => {
        if (typeof callback === "function") callback(response)
    })
}

// Cinter.DownloadFailed = function (url, callback) {
//     var self = this
//     setTimeout(function () {
//         self.DownloadCard(url, callback)
//     }, 20)
// }

Cinter.LoadCardFromFileBlob = function (blob_data, cb_data, callback) {
    const reader = new FileReader();

    reader.onload = function () {
        const dataUrl = reader.result;

        const img = new Image();
        img.onload = function () {
            try {
                callback && callback(cb_data, dataUrl, img, blob_data);
            } catch (e) {
                console.warn("LoadCardFromFileBlob callback error:", e);
            }
        };

        img.onerror = function (e) {
            console.warn("LoadCardFromFileBlob decode failed:", e);
            // MUST call callback so UI can fall back (or at least stop waiting)
            try {
                callback && callback(cb_data, null, null, blob_data);
            } catch (err) {
                console.warn("LoadCardFromFileBlob callback error:", err);
            }
        };

        img.src = dataUrl;
    };

    reader.onerror = function (e) {
        console.warn("FileReader failed:", e);
        try { callback && callback(cb_data, null, null, blob_data); } catch (_) { }
    };

    reader.readAsDataURL(blob_data);
};


function bytesToDataUrl(u8, mime) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
        binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return `data:${mime};base64,${btoa(binary)}`;
}
function b64ToBlob(b64, mime) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime || "application/octet-stream" });
}

Cinter.DownloadItem = function (url, path, type, completion, progress) {
    this.gDownladManager.downloadItem(url, path, type, completion, progress)
}
Cinter.DownloadCard = function (commandOrUrl, cb_data, callback) {
    const self = this;

    function done(dataURL, extra) {
        try { callback && callback(cb_data, dataURL, commandOrUrl, extra); }
        catch (e) { console.warn("DownloadCard callback error:", e); }
    }

    // BRIDGE PATH: /ai?... -> cinter.command returns { mime, b64 }
    if (typeof commandOrUrl === "string" && commandOrUrl.startsWith("/ai?")) {
        if (window.CinterBridge && CinterBridge.enabled && typeof CinterBridge.request === "function") {
            return CinterBridge.request("cinter.command", { command: commandOrUrl })
                .then((resp) => {
                    const payload = resp && resp.result ? resp.result : resp;
                    if (!payload || payload.ok === false) throw new Error(payload?.error || "ai bridge failed");

                    const mime = payload.mime || "image/jpeg";
                    const b64 = payload.b64;
                    if (!b64) throw new Error("ai bridge missing b64");

                    const dataURL = `data:${mime};base64,${b64}`;
                    done(dataURL, payload);
                })
                .catch((e) => {
                    console.warn("DownloadCard bridge /ai failed:", e);
                    done(null, { kind: "bridge_error", error: String(e) });
                });
        }

        // no bridge available -> fall through to HTTP below
    }

    // HTTP fallback (optional): keep your existing blob path
    try {
        this.DownloadItem(commandOrUrl, commandOrUrl, "blob", (response) => {
            try {
                if (response && response.ok === false) return done(null, response);
                if (response instanceof Blob) {
                    self.LoadCardFromFileBlob(response, cb_data, callback);
                    return;
                }
                return done(null, { kind: "unexpected", responseType: Object.prototype.toString.call(response) });
            } catch (e) {
                return done(null, { kind: "exception", error: String(e) });
            }
        });
    } catch (e) {
        return done(null, { kind: "exception", error: String(e) });
    }
};



Cinter.Initialize3D = function (callback) {
    var gltfURL = "./Assets/3D/Card/Card.gltf"
    var binURL = "./Assets/3D/Card/card.bin"
    this.g3D.initialize(document.getElementById("ThreeDContainerMaster"), gltfURL, binURL, callback)
}

/*
Components initialized here - only 1 for now
*/

Cinter.InitializeComponents = function () {
    // Workspace controls can be created during app-mode loading before this
    // method runs. Preserve that early-created switcher instance so its DOM
    // and listeners survive the normal component-registration pass.
    var existingWorkspaceSwitcher = this.gComponents && this.gComponents["WorkspaceSwitcher"];
    this.gComponents = new Object()

    this.gComponents["StatusBar"] = new StatusBarController(this)
    this.gComponents["StatusBar"].Initialize()

    this.gComponents["HelperOverlay"] = new HelperOverlay(this)
    this.gComponents["HelperOverlay"].Initialize()

    if (typeof SoundManager === "function") {
        this.gComponents["SoundManager"] = window.SoundManagerInstance || new SoundManager()
        this.gComponents["SoundManager"].init()
        window.SoundManagerInstance = this.gComponents["SoundManager"]
    }

    if (typeof WorkspaceSwitcher === "function") {
        this.gComponents["WorkspaceSwitcher"] = existingWorkspaceSwitcher || new WorkspaceSwitcher(this)
        if (!existingWorkspaceSwitcher) this.gComponents["WorkspaceSwitcher"].Initialize()
    }
}

Cinter.UpdateProfileIdentityUI = function () {
    var identityEl = document.getElementById("ProfileIdentity");
    if (identityEl == null) return;

    var displayNameEl = identityEl.querySelector("[data-steam-display-name]");
    var steamHashEl = identityEl.querySelector("[data-steam-id-hash]");
    var profileButtonEl = document.getElementById("ProfileButton");
    var displayName = this.gSteamDisplayName || this.gSteamName || this.gSteamUser || "Steam User";
    var steamHash = this.gSteamIdHashed || this.gMachineNameHashed || "";
    if (this.Web.enabled || window.CINTERFORGE_DESKTOP_HOST === true) {
        const account = this.Accounts.state.account;
        displayName = account ? (account.email || account.display_name || account.cinterforge_id) : "Signed out";
        steamHash = account?.cinterforge_id || "";
        if (account && ["development", "staging"].includes(account.account_environment)) displayName += " · " + account.account_environment;
    }

    if (displayNameEl != null) {
        displayNameEl.textContent = displayName;
    }

    if (steamHashEl != null) {
        steamHashEl.textContent = steamHash || "------";
    }

    identityEl.setAttribute("title", displayName + " - " + (steamHash || "------"));

    if (profileButtonEl != null) {
        profileButtonEl.setAttribute("data-steam-user", displayName);
        profileButtonEl.setAttribute("data-steam-id-hash", steamHash);
    }
}

/*
InitializeApplication: Everything should be loaded.  
Hide splash, set up stage, components and workspaces
Go to default workspace
*/

Cinter.InitializeApplication = function () {

    var self = this
    this.InitializeStage()
    this.InitializeComponents()
    this.InitializeWorkspaces(() => {
        if (self.Web.enabled || window.CINTERFORGE_DESKTOP_HOST === true) {
            let promptedJavaOffer = null;
            const promptJavaConnection = () => {
                const offer = self.Accounts.state.account?.java_connection_offer;
                if (window.CINTERFORGE_DESKTOP_HOST !== true || !offer || offer.id === promptedJavaOffer || !window.CinterSettingsPanel) return;
                promptedJavaOffer = offer.id;
                window.CinterSettingsPanel.open("account-federation");
            };
            window.addEventListener("cinterforge-account-changed", () => {
                promptJavaConnection();
                self.UpdateProfileIdentityUI();
                if ((self.Web.enabled && !self.gWebFullAccess) || self.gDesktopAccountPolicy) self.ReconcileWorkspaceAccess();
            });
            // Account state can already have been loaded during workspace setup.
            promptJavaConnection();
            self.UpdateProfileIdentityUI();
            if ((self.Web.enabled && !self.gWebFullAccess) || self.gDesktopAccountPolicy) self.ReconcileWorkspaceAccess();
            self.Accounts.start();
        }
        var self2 = self
        setTimeout(function () {
            const initial = self2.gOriginalWorkspacesJSON.current;
            const selection = self2.WorkspaceButtonClicked(self2.gActiveWorkspaces.includes(initial) ? initial :
                (self2.gActiveWorkspaces.includes("Universe") ? "Universe" : "Terminal"));
            // Invitations still open Account immediately; ordinary UCReg URLs do not.
            if (window.CINTERFORGE_PRIVATE_STAGING === true || window.CINTERFORGE_PUBLIC_PRODUCTION === true) {
                self2._stagingWorkspaceReady = true;
                window.CinterSettingsPanel?.openStagingInvitation();
            }
            if (new URLSearchParams(window.location.search).get("account") === "1") {
                Promise.resolve(selection).then(() => {
                    window.CinterSettingsPanel?.openAccountReturn();
                    const url = new URL(window.location.href);
                    url.searchParams.delete("account");
                    window.history.replaceState(window.history.state, "", url.href);
                }).catch(error => console.error("Account return could not open Settings", error));
            }
            if (window.CINTERFORGE_DESKTOP_HOST === true) {
                Promise.resolve(selection).then(() => {
                    if (self2.gCurrentWorkspace !== "Terminal" ||
                        (!self2.IsTerminalPlayOnly() && !window.CinterForgeDesktop?.isVisible()) ||
                        (self2.IsTerminalPlayOnly() && !document.querySelector("#workspace iframe[data-play-only-terminal]"))) {
                        throw new Error("Desktop did not select its Terminal workspace");
                    }
                    window.CinterForgeDesktopStartup?.complete();
                }).catch(error => self2.ReportDesktopStartupError(error));
            }
            var soundManager = self2.gComponents && self2.gComponents["SoundManager"];
            if (soundManager && typeof soundManager.unlock === "function") {
                console.log('[Cinter.Application] automatic SoundManager unlock requested', {
                    context: soundManager.context ? soundManager.context.state : 'unavailable'
                });
                Promise.resolve(soundManager.unlock()).then(function (unlocked) {
                    console.log('[Cinter.Application] automatic SoundManager unlock completed', {
                        unlocked: unlocked,
                        context: soundManager.context ? soundManager.context.state : 'unavailable'
                    });
                }).catch(function (error) {
                    console.warn('[Cinter.Application] automatic SoundManager unlock failed', error);
                });
            } else {
                console.warn('[Cinter.Application] SoundManager unavailable for automatic unlock');
            }
        }, 20)
    })
}

// Plugins call this when they load.
Cinter.RegisterCinterForgePlugin = function (name, plugin) {
    var key = this.NormalizeTemplateName ? this.NormalizeTemplateName(name) : String(name || "").trim();
    if (!key) return "";
    this.gPlugins[key] = plugin;
    return key;
}

Cinter.GetCinterForgePlugin = function (name) {
    var key = this.NormalizeTemplateName ? this.NormalizeTemplateName(name) : String(name || "").trim();
    if (!key || !this.gPlugins) return null;
    if (this.gPlugins[key]) return this.gPlugins[key];

    // Generic variant support: Family-Variant can share the Family plugin.
    // This keeps variant handling out of Forge/Cinter3D and out of family-specific
    // branches. Exact plugin registrations still win.
    var stem = key;
    while (stem.indexOf("-") > 0) {
        stem = stem.substring(0, stem.lastIndexOf("-"));
        if (this.gPlugins[stem]) return this.gPlugins[stem];
    }
    return null;
}

Cinter.GetEmbeddedTemplateBundle = function (cardData) {
    if (!cardData) return null;
    if (!this.controlCardIO) {
        this.controlCardIO = new CinterCardIO(this);
    }
    if (!this.controlCardIO || !this.controlCardIO.GetEmbeddedTemplateBundle) {
        return null;
    }
    return this.controlCardIO.GetEmbeddedTemplateBundle(cardData);
}

Cinter.GetCardPackage = function (cardData) {
    if (!cardData) return null;
    if (!this.controlCardIO) {
        this.controlCardIO = new CinterCardIO(this);
    }
    if (!this.controlCardIO || !this.controlCardIO.GetCardPackage) {
        return null;
    }
    return this.controlCardIO.GetCardPackage(cardData);
}

Cinter.GetCardPackageBundle = function (cardData) {
    if (!cardData) return null;
    if (!this.controlCardIO) {
        this.controlCardIO = new CinterCardIO(this);
    }
    if (!this.controlCardIO || !this.controlCardIO.GetCardPackageBundle) {
        return null;
    }
    return this.controlCardIO.GetCardPackageBundle(cardData);
}

Cinter.RegisterTemplateSourceBundle = function (bundle) {
    if (!bundle || !bundle.cacheKey) return "";
    this.templateSourceCache = this.templateSourceCache || {};
    this.templateSourceCache[bundle.cacheKey] = bundle;
    return bundle.cacheKey;
}

Cinter.GetRegisteredTemplateSourceBundle = function (cacheKey) {
    if (!cacheKey || !this.templateSourceCache) return null;
    return this.templateSourceCache[cacheKey] || null;
}

Cinter.GetTemplateSourceForCard = function (cardData) {
    var bundle = this.GetCardPackageBundle(cardData) || this.GetEmbeddedTemplateBundle(cardData);
    if (!bundle) return "";
    return this.RegisterTemplateSourceBundle(bundle);
}

Cinter._templatePluginRoleSetForName = function (templateName, raw) {
    var roles = ["template", "collection"];
    var upperName = String(templateName || "").toUpperCase();
    var kind = raw && raw.kind ? String(raw.kind).toLowerCase() : "";
    var cardType = raw && raw.cardType ? String(raw.cardType).toLowerCase() : "";

    if (Array.isArray(raw && raw.workspaceRoles) && raw.workspaceRoles.length) {
        return raw.workspaceRoles.slice();
    }
    if (Array.isArray(raw && raw.roles) && raw.roles.length) {
        return raw.roles.slice();
    }

    if (kind === "scan" || cardType === "import-card" || upperName.indexOf("IMPORT-") === 0 || upperName.indexOf("IMPORT_") === 0) {
        roles.push("identifire-scan");
        return roles;
    }

    if (kind === "registry" || cardType === "source-registry-card" || upperName.indexOf("SCRY-") === 0 || upperName.indexOf("SCRY_") === 0 || upperName.indexOf("YGDB-") === 0 || upperName.indexOf("YGDB_") === 0 || upperName.indexOf("PTCG-") === 0 || upperName.indexOf("PTCG_") === 0) {
        roles.push("identifire-registry");
        return roles;
    }

    roles.push("forge");
    return roles;
}

Cinter._normalizeTemplatePluginDescriptor = function (raw, index) {
    var isObject = raw && typeof raw === "object" && !Array.isArray(raw);
    var pluginRaw = isObject && raw.templatePlugin && typeof raw.templatePlugin === "object"
        ? raw.templatePlugin
        : raw;
    var templateName = "";

    if (typeof raw === "string") {
        templateName = raw;
    } else if (isObject) {
        templateName = String(
            pluginRaw.templateName ||
            pluginRaw.template_name ||
            pluginRaw.template ||
            pluginRaw.value ||
            raw.templateName ||
            raw.template_name ||
            raw.template ||
            raw.value ||
            pluginRaw.id ||
            pluginRaw.name ||
            pluginRaw.label ||
            raw.id ||
            raw.name ||
            raw.label ||
            ""
        ).trim();
    }

    templateName = String(templateName || "").trim();
    if (!templateName) return null;

    var id = isObject
        ? String(pluginRaw.id || raw.id || raw.plugin_id || raw.pluginId || templateName).trim()
        : templateName;
    var name = isObject
        ? String(pluginRaw.label || pluginRaw.name || raw.label || raw.name || templateName).trim()
        : templateName;
    var description = isObject
        ? String(pluginRaw.description || raw.description || raw.descriptor || "").trim()
        : "";
    var priority = isObject ? parseInt(pluginRaw.priority != null ? pluginRaw.priority : raw.priority, 10) : index;
    if (!isFinite(priority)) priority = index;

    var aliases = [];
    if (isObject && Array.isArray(pluginRaw.aliases)) {
        aliases = pluginRaw.aliases.slice();
    } else if (isObject && Array.isArray(raw.aliases)) {
        aliases = raw.aliases.slice();
    }
    aliases.push(templateName, id, name);

    var dedupedAliases = [];
    var seenAliases = {};
    for (var i = 0; i < aliases.length; i++) {
        var alias = String(aliases[i] || "").trim();
        if (!alias) continue;
        var key = alias.toLowerCase();
        if (seenAliases[key]) continue;
        seenAliases[key] = true;
        dedupedAliases.push(alias);
    }

    return {
        id: id,
        name: name,
        label: name,
        templateName: templateName,
        description: description,
        kind: isObject && (pluginRaw.kind || raw.kind) ? String(pluginRaw.kind || raw.kind) : "",
        pluginType: isObject && (pluginRaw.pluginType || raw.pluginType) ? String(pluginRaw.pluginType || raw.pluginType) : "",
        cardType: isObject && (pluginRaw.cardType || raw.cardType) ? String(pluginRaw.cardType || raw.cardType) : "",
        workspaceRoles: this._templatePluginRoleSetForName(templateName, pluginRaw || raw),
        aliases: dedupedAliases,
        priority: priority,
        raw: raw
    };
}

Cinter.GetTemplatePluginDescriptors = function () {
    var source = Array.isArray(this.gTemplateList) ? this.gTemplateList : [];
    var descriptors = [];
    var seen = {};

    for (var i = 0; i < source.length; i++) {
        var descriptor = this._normalizeTemplatePluginDescriptor(source[i], i);
        if (!descriptor) continue;

        var key = String(descriptor.templateName || descriptor.id || "").toLowerCase();
        if (!key || seen[key]) continue;
        seen[key] = true;
        descriptors.push(descriptor);
    }

    descriptors.sort(function (a, b) {
        if (a.priority !== b.priority) return a.priority - b.priority;
        return String(a.label || a.templateName).localeCompare(String(b.label || b.templateName));
    });

    return descriptors;
}

Cinter.GetTemplatePluginsForWorkspace = function (workspaceName) {
    var role = String(workspaceName || "").trim().toLowerCase();
    if (!role) return this.GetTemplatePluginDescriptors();

    var descriptors = this.GetTemplatePluginDescriptors();
    var filtered = descriptors.filter(function (descriptor) {
        var roles = Array.isArray(descriptor.workspaceRoles) ? descriptor.workspaceRoles : [];
        return roles.map(function (item) { return String(item || "").toLowerCase(); }).indexOf(role) >= 0;
    });

    return filtered.length ? filtered : descriptors;
}

Cinter.GetTemplatePluginDescriptorByName = function (name, workspaceName) {
    var target = String(name || "").trim().toLowerCase();
    if (!target) return null;

    var descriptors = workspaceName
        ? this.GetTemplatePluginsForWorkspace(workspaceName)
        : this.GetTemplatePluginDescriptors();

    for (var i = 0; i < descriptors.length; i++) {
        var descriptor = descriptors[i];
        var templateName = String(descriptor.templateName || descriptor.id || descriptor.name || "").trim().toLowerCase();
        if (templateName === target) return descriptor;

        var aliases = Array.isArray(descriptor.aliases) ? descriptor.aliases : [];
        for (var j = 0; j < aliases.length; j++) {
            if (String(aliases[j] || "").trim().toLowerCase() === target) {
                return descriptor;
            }
        }
    }

    return null;
}

Cinter.ResolveTemplatePluginName = function (workspaceName, preferredName, fallbackName) {
    var preferred = String(preferredName || "").trim();
    var fallback = String(fallbackName || "").trim();

    var preferredDescriptor = this.GetTemplatePluginDescriptorByName(preferred, workspaceName);
    if (preferredDescriptor && preferredDescriptor.templateName) {
        return preferredDescriptor.templateName;
    }

    var fallbackDescriptor = this.GetTemplatePluginDescriptorByName(fallback, workspaceName);
    if (fallbackDescriptor && fallbackDescriptor.templateName) {
        return fallbackDescriptor.templateName;
    }

    var descriptors = this.GetTemplatePluginsForWorkspace(workspaceName);

    function resolveFamily(familyName) {
        familyName = String(familyName || "").trim();
        if (!familyName) return "";
        var familyLower = familyName.toLowerCase();
        for (var i = 0; i < descriptors.length; i++) {
            var name = String(descriptors[i] && descriptors[i].templateName || "").trim();
            if (!name) continue;
            var lowerName = name.toLowerCase();
            if (lowerName.indexOf(familyLower + "-") === 0 || lowerName.indexOf(familyLower) === 0) {
                return name;
            }
        }
        return "";
    }

    var familyResolved = resolveFamily(preferred) || resolveFamily(fallback);
    if (familyResolved) {
        console.log("[Cinter.Template] resolved template family", preferred || fallback, "->", familyResolved);
        return familyResolved;
    }

    if (descriptors.length && descriptors[0].templateName) {
        return descriptors[0].templateName;
    }

    if (preferred) return preferred;
    if (fallback) return fallback;
    return "";
}

// Simple log wrapper
Cinter.log = function (message) {
    // Optional: Add timestamp to logs
    const timestamp = new Date().toLocaleString();
    console.log(`[${timestamp}] ${message}`);
}


Cinter.GetStatusBarController = function () {
    this.gComponents = this.gComponents || new Object();
    if (!this.gComponents["StatusBar"] && typeof StatusBarController === "function") {
        this.gComponents["StatusBar"] = new StatusBarController(this);
        this.gComponents["StatusBar"].Initialize();
    }
    return this.gComponents["StatusBar"] || null;
};

Cinter.FormatStatusMessage = function (template, values) {
    var message = template === undefined || template === null ? "" : String(template);
    var replacements = values || {};
    return message.replace(/\{([^}]+)\}/g, function (match, key) {
        key = String(key || "").trim();
        if (replacements[key] === undefined || replacements[key] === null) return "";
        return String(replacements[key]);
    });
};

Cinter.ResolveStatusMessage = function (statusMessage) {
    if (statusMessage === undefined || statusMessage === null) return "";
    if (typeof statusMessage !== "object") return String(statusMessage);

    var key = String(statusMessage.key || statusMessage.i18nKey || "").trim();
    var values = statusMessage.values || statusMessage.params || {};
    var fallback = statusMessage.fallback;
    if (fallback === undefined || fallback === null) fallback = statusMessage.text || statusMessage.message || key || "";

    var template = "";
    try {
        var catalog = typeof window !== "undefined" ? window.CinterForgeI18n : null;
        if (catalog && key) {
            if (catalog.status && catalog.status[key] !== undefined) template = catalog.status[key];
            else if (catalog.messages && catalog.messages[key] !== undefined) template = catalog.messages[key];
            else if (catalog[key] !== undefined) template = catalog[key];
        }
    } catch (_) { }

    return this.FormatStatusMessage(template || fallback, values);
};

// Legacy wrapper. StatusBarController owns timing/state; callers keep this API.
Cinter.UpdateStatus = function (statusMessage, options) {
    var controller = this.GetStatusBarController ? this.GetStatusBarController() : null;
    if (controller && typeof controller.UpdateStatus === "function") {
        var token = controller.UpdateStatus(statusMessage, options || {});
        console.log(this.ResolveStatusMessage ? this.ResolveStatusMessage(statusMessage) : statusMessage)
        return token;
    }
    var el = document.getElementById("status");
    var resolvedStatusMessage = this.ResolveStatusMessage ? this.ResolveStatusMessage(statusMessage) : statusMessage;
    if (el != undefined) el.textContent = resolvedStatusMessage;
    console.log(resolvedStatusMessage)
    return "";
}

// Structured wrapper. Keep this as the public API for state, timing, task, and hover.
Cinter.UpdateStatusBar = function (statusMessage, options) {
    var controller = this.GetStatusBarController ? this.GetStatusBarController() : null;
    if (controller && typeof controller.UpdateStatusBar === "function") {
        return controller.UpdateStatusBar(statusMessage, options || {});
    }
    return this.UpdateStatus(statusMessage, options || {});
};

Cinter.ClearStatusBarMode = function (mode, token) {
    var controller = this.GetStatusBarController ? this.GetStatusBarController() : null;
    if (controller && typeof controller.ClearStatusBarMode === "function") {
        controller.ClearStatusBarMode(mode, token || "");
    }
};

Cinter.IsHoverStatusEnabled = function () {
    var controller = this.GetStatusBarController ? this.GetStatusBarController() : null;
    if (controller && typeof controller.IsHoverStatusEnabled === "function") {
        return controller.IsHoverStatusEnabled();
    }
    return true;
};

Cinter.SetHoverStatusEnabled = function (enabled) {
    var controller = this.GetStatusBarController ? this.GetStatusBarController() : null;
    if (controller && typeof controller.SetHoverStatusEnabled === "function") {
        controller.SetHoverStatusEnabled(enabled);
    }
};

Cinter.ResetStatusBar = function () {
    var controller = this.GetStatusBarController ? this.GetStatusBarController() : null;
    if (controller && typeof controller.ResetStatusBar === "function") {
        controller.ResetStatusBar();
        return;
    }
    this.UpdateStatusBar("", { mode: "default" });
};



// Handles quitting the app, shows confirmation dialog
Cinter.QuitCinter = function () {
    this.g3D.UnloadScene();
}

// Handles confirmation of quit
Cinter.QuitConfirmed = function (response) {
    if (response == true) {
        // TODO
        // Cinter.CallHost("MCQuit.Current", "");
    }
    else {
        this.HideDialog();
    }
}


/*
 
Workspaces
 
*/
Cinter.IsHostedBrowser = function () {
    return this.Web?.enabled === true && window.CINTERFORGE_DESKTOP_HOST !== true;
};

Cinter.InitializeWorkspaces = function (callback) {
    console.log('[CinterForgeRuntime] workspace initialization begin');
    this.gWorkspaces = new Object()
    // The browser and desktop use the same authored workspace controllers.
    // In the browser do not instantiate the native Plugin workspace or start
    // native inventory preflights; each owner gates its unsupported operations.
    if (this.IsHostedBrowser()) {
        const owners = (window.CINTERFORGE_PRIVATE_STAGING === true || window.CINTERFORGE_PUBLIC_PRODUCTION === true) && !this._stagingAdmitted
            ? [["Universe", UniverseWorkspace]] : [
            ["Collection", CollectionWorkspace], ["Vault", VaultWorkspace],
            ["Identifire", IdentifireWorkspace], ["Forge", ForgeWorkspace],
            ["Cinter", CinterWorkspace], ["Universe", UniverseWorkspace]
        ];
        for (const [name, Owner] of owners) this.gWorkspaces[name] = new Owner();
        const initialize = index => {
            if (index === owners.length) { callback(); return; }
            const name = owners[index][0];
            this.gWorkspaces[name].init(this, this.gWorkspaceSettings[name]?.workspaces || {},
                () => initialize(index + 1));
        };
        initialize(0);
        return;
    }
    this.gWorkspaces["Collection"] = new CollectionWorkspace()
    // Vault has its own workspace lifecycle, backed by shared Collection components.
    this.gWorkspaces["Vault"] = new VaultWorkspace()
    this.gWorkspaces["Identifire"] = new IdentifireWorkspace()
    this.gWorkspaces["Help"] = new CinterHelp()
    this.gWorkspaces["Mosaic"] = new MosaicWorkspace()
    this.gWorkspaces["Forge"] = new ForgeWorkspace()
    this.gWorkspaces["Brewery"] = new BreweryWorkspace()
    this.gWorkspaces["Cinter"] = new CinterWorkspace()
    this.gWorkspaces["Lobby"] = new LobbyWorkspace()
    this.gWorkspaces["DS"] = new DesignSystemWorkspace()
    this.gWorkspaces["Research"] = new ResearchWorkspace()
    this.gWorkspaces["ViewAR"] = new ViewARWorkspace()
    this.gWorkspaces["Plugin"] = new PluginWorkspace()
    this.gWorkspaces["Template"] = new TemplateWorkspace()
    this.gWorkspaces["Universe"] = new UniverseWorkspace()

    var self = this
    this.gWorkspaces["Collection"].init(this, this.gWorkspaceSettings["Collection"]["workspaces"], () => { })
    this.gWorkspaces["Vault"].init(this, this.gWorkspaceSettings["Vault"]["workspaces"], () => { })
    this.gWorkspaces["Help"].init(this, this.gWorkspaceSettings["Help"]["workspaces"], () => { })
    this.gWorkspaces["Mosaic"].init(this, this.gWorkspaceSettings["Mosaic"]["workspaces"], () => { })
    this.gWorkspaces["Forge"].init(this, this.gWorkspaceSettings["Forge"]["workspaces"], () => { })
    this.gWorkspaces["Brewery"].init(this, this.gWorkspaceSettings["Brewery"]["workspaces"], () => { })
    this.gWorkspaces["Cinter"].init(this, this.gWorkspaceSettings["Cinter"]["workspaces"], () => { })
    this.gWorkspaces["DS"].init(this, this.gWorkspaceSettings["DS"]["workspaces"], () => { })
    var researchWorkspaceSettings = this.gWorkspaceSettings["Research"] || {};
    var researchWorkspaces = researchWorkspaceSettings["workspaces"] || {};
    this.gWorkspaces["Research"].init(this, researchWorkspaces, () => { })
    this.gWorkspaces["ViewAR"].init(this, this.gWorkspaceSettings["ViewAR"]["workspaces"], () => { })
    this.gWorkspaces["Plugin"].init(this, this.gWorkspaceSettings["Plugin"]["workspaces"], () => { })
    this.gWorkspaces["Template"].init(this, this.gWorkspaceSettings["Template"]["workspaces"], () => { })
    this.gWorkspaces["Universe"].init(this, this.gWorkspaceSettings["Universe"]["workspaces"], () => {
        this.gWorkspaces["Identifire"].init(self, self.gWorkspaceSettings["Identifire"]["workspaces"], () => {
            this.gWorkspaces["Lobby"].init(self, self.gWorkspaceSettings["Lobby"]["workspaces"], () => {
                console.log('[CinterForgeRuntime] workspace initialization complete', { workspaces: Object.keys(self.gWorkspaces || {}) });
                callback();
                if (self.gDesktopDevelopmentAccess && !self._entitlementPoll) {
                    self._entitlementPoll = window.setInterval(() => self.RefreshDevelopmentEntitlements(), 1000);
                }
            })
        })
    })
}

/*
Loads Workspace.json to get a list of all Workspaces and their properties
*/
Cinter.LoadMasterWorkspaceJSON = function (callback) {
    const self = this;
    const url = "./Code/Workspaces/Workspaces.json";
    const desktop = window.CINTERFORGE_DESKTOP_HOST === true;
    const accept = function (response) {
        if (!response || !Array.isArray(response.workspaces)) throw new Error("Invalid workspace registry");
        if (desktop) {
            const names = response.workspaces.map(entry => entry && entry.name);
            const required = ["Terminal", "Collection", "Cinter", "Forge", "Identifire", "Vault", "Universe", "Code", "Publish", "Media", "Voxel"];
            const missing = required.filter(name => !names.includes(name));
            if (missing.length || new Set(names).size !== names.length)
                throw new Error("Invalid staged Desktop workspace registry: " + (missing.length ? "missing " + missing.join(", ") : "duplicate names"));
            console.info("[Cinter.Desktop] staged workspace registry", names.join(", "));
        }
        // Loads the master workspace file and seeds application workspace metadata
        self.gWorkspaces = response;
        var workspaceCount = self.gWorkspaces.workspaces.length;
        var i;
        var indexAlertString = workspaceCount + " CB Workspaces By Index: ";

        if (self.gOriginalWorkspacesJSON == undefined) {
            self.gOriginalWorkspacesJSON = response;
        }
        for (i = 0; i < workspaceCount; i++) {
            var workspaceEntry = self.gWorkspaces.workspaces[i];
            if (workspaceEntry == undefined)
                continue;
            self.gWorkspaceSettings[workspaceEntry.name] = new Object();
            self.gWorkspaceSettings[workspaceEntry.name] = workspaceEntry;
            indexAlertString += self.gWorkspaceSettings[workspaceEntry.name]["name"] + ",";
            if (self.gWorkspaceSettings[workspaceEntry.name].featureFlag == "0") {
                var buttonIDString = "workspaceBtn" + i;
                var workspaceName = workspaceEntry.name;
                var iconPath = "./Code/Workspaces/" + workspaceName + "/" + workspaceEntry.png;
                self.EnsureWorkspaceControl(workspaceName, buttonIDString, iconPath);
            }
        }
        callback();
    };
    if (desktop) {
        return fetch(url, {cache: "no-store"}).then(async response => {
            if (!response.ok) throw new Error("Workspace registry HTTP " + response.status);
            accept(JSON.parse(await response.text()));
        }).catch(error => { self.ReportDesktopStartupError(error); });
    }
    this.DownloadItem(url, url, "json", response => {
        try { accept(response); }
        catch (error) { console.error("[Cinter] workspace registry failed", error); }
    });
};

/*
    Loads workspace metadata JSON and hand to workspace
*/
Cinter.LoadWorkspacesJSON = function (whichWorkspace, callback) {
    //Cinter.log("LoadWorkspacesJSON " + whichWorkspace);
    var workspacesLoadedCallback = callback
    var fileToLoad = "./Code/Workspaces/" + whichWorkspace + "/" + whichWorkspace + ".json"
    var workspaceSwitcherEl = document.querySelector('[data-workspace-switcher]');
    var workspaceSwitcherStyle = "resizing-icons";
    if (workspaceSwitcherEl != null && workspaceSwitcherEl.dataset != undefined) {
        workspaceSwitcherStyle = workspaceSwitcherEl.dataset.workspaceSwitcherStyle || "resizing-icons";
    }
    var self = this
    this.DownloadItem(fileToLoad, fileToLoad, 'json', (response, path_written, url_retrieved) => {
        // Handles the response when the request is complete\
        try {
            // Loads a specific workspace JSON and updates application state
            var workspaceJSON = new Object();
            if (response != null && response != undefined)
                workspaceJSON = response;

            self.gWorkspaceSettings[whichWorkspace] = new Object()
            self.gWorkspaceSettings[whichWorkspace].workspaces = new Object();
            self.gWorkspaceSettings[whichWorkspace].workspaces = workspaceJSON;
        } catch (x) {
            // alert("JSON Workspace Error: " + x);
        }
        callback()

    })
}

/*
 
EnsureWorkspaceControl - Sets up workspace switcher
 
*/
Cinter.EnsureWorkspaceControl = function (workspaceName, buttonID, iconPath) {
    // LoadMasterWorkspaceJSON/InitializedCinterServer may request controls before
    // InitializeApplication reaches InitializeComponents. Lazily registering
    // the switcher here keeps metadata-driven controls from being skipped.
    if ((!this.gComponents || !this.gComponents["WorkspaceSwitcher"]) && typeof WorkspaceSwitcher === "function") {
        this.gComponents = this.gComponents || new Object();
        this.gComponents["WorkspaceSwitcher"] = new WorkspaceSwitcher(this);
        this.gComponents["WorkspaceSwitcher"].Initialize();
    }
    if (this.gComponents && this.gComponents["WorkspaceSwitcher"] &&
        typeof this.gComponents["WorkspaceSwitcher"].EnsureControl === "function") {
        this.gComponents["WorkspaceSwitcher"].EnsureControl(workspaceName, buttonID, iconPath);
    }
};

/*
// Initializes the workspace by calling its initializer function if it exists
*/

Cinter.InitializeWorkspace = function (workspaceName) {
    console.log('[CinterForgeRuntime] workspace enter requested', { workspace: String(workspaceName || ''), previous: String(this.gCurrentWorkspaceName || '') });
    this.gCurrentWorkspaceName = workspaceName
    var event = new Object;
    event.type = "enter";
    event.workspaceName = workspaceName;
    this.HandleEvent(event)
}

/*
// Handles click on a workspace button, updates UI and saves state
*/
// Browser workspace previews are not commercial entitlements. Native desktop
// access retains the account gate; native operations additionally need a real
// backend capability. Shared workspace metadata is the single navigation list.
Cinter.IsTerminalPlayOnly = function () {
    return window.CINTERFORGE_DESKTOP_HOST === true && this.gDesktopAccountPolicy === true;
};
Cinter.IsWorkspaceAvailable = function (entry) {
    const desktop = window.CINTERFORGE_DESKTOP_HOST === true;
    const flags = entry.featureFlag || [];
    if (!desktop && window.CINTERFORGE_PRIVATE_STAGING === true &&
        (!this._stagingAdmitted || this.Accounts.state.status !== "authenticated")) return false;
    if (!desktop && window.CINTERFORGE_PUBLIC_PRODUCTION === true &&
        (!this._stagingAdmitted || this.Accounts.state.status !== "authenticated")) return entry.name === "Universe";
    const accountPolicy = desktop ? this.gDesktopAccountPolicy : this.Web?.enabled && this.app_mode === "Web" && !this.gWebFullAccess;
    if (accountPolicy && entry.name !== (desktop ? "Terminal" : "Universe") && this.Accounts.state.status !== "authenticated") return false;
    const full = desktop && this.gDesktopFullAccess &&
        ["Terminal", "Collection", "Cinter", "Forge", "Identifire", "Vault", "Universe", "Code", "Publish", "Media", "Voxel"].includes(entry.name);
    if (!desktop && this.Web?.enabled && this.app_mode === "Web") {
        if (!["Terminal", "Collection", "Cinter", "Forge", "Universe", "Code", "Publish", "Media", "Voxel", "Identifire", "Vault"].includes(entry.name)) return false;
        if (!entry.entitlement || this.gWebFullAccess) return true;
        const capability = ({"code-editor": "code", converter: "media"})[entry.entitlement] || entry.entitlement;
        return this.Accounts.state.status === "authenticated" && this.Accounts.state.account.entitlements.includes(capability);
    }
    if (desktop && this.gDesktopFullAccess && !full) return false;
    if (!full && !flags.includes(this.app_mode)) return false;
    if (entry.nativeWorkspace && !entry.sharedWorkspace && !desktop && !(this.Web.enabled && entry.name === "Terminal")) return false;
    if (entry.entitlement && this.app_mode !== "Web") {
        const capability = ({"code-editor": "code", converter: "media"})[entry.entitlement] || entry.entitlement;
        if (desktop && this.gDesktopAccountPolicy) return this.Accounts.state.status === "authenticated" && this.Accounts.state.account.entitlements.includes(capability);
        return Boolean((desktop && this.gDesktopFullAccess) ||
            (this.gDesktopEntitlements && (this.gDesktopEntitlements.has(capability) || this.gDesktopEntitlements.has(entry.entitlement))));
    }
    return true;
};

// The native owner is authoritative; the browser never grants itself a SKU.
Cinter.ApplyDevelopmentEntitlements = function (snapshot) {
    if (!this.gDesktopDevelopmentAccess || !snapshot || !Array.isArray(snapshot.entitlements) ||
        !Number.isInteger(snapshot.revision) || snapshot.revision <= (this._entitlementRevision ?? -1)) return;
    // gWorkspaces is replaced by InitializeWorkspaces with live instances.
    // The retained master registry is the navigation metadata for this lifetime.
    const wasPlayOnly = this.IsTerminalPlayOnly();
    this.gDesktopEntitlementTest = snapshot.test_mode === true;
    this.gDesktopAccountPolicy = snapshot.account_mode === true;
    this.gDesktopFullAccess = !this.gDesktopEntitlementTest && !this.gDesktopAccountPolicy;
    this.gDesktopEntitlements = new Set(snapshot.entitlements);
    this.ReconcileWorkspaceAccess();
    if (wasPlayOnly !== this.IsTerminalPlayOnly()) {
        window.CinterForgeDesktop?.synchronize();
        if (this.gCurrentWorkspace === "Terminal") this.WorkspaceButtonClicked("Terminal");
    }
    this._entitlementRevision = snapshot.revision;
    window.CinterStorePanel?.refreshTestMode();
};

Cinter.ReconcileWorkspaceAccess = function () {
    const entries = this.gOriginalWorkspacesJSON?.workspaces;
    const switcher = this.gComponents?.WorkspaceSwitcher;
    if (!Array.isArray(entries) || !switcher) return;
    this.gActiveWorkspaces = entries.filter(entry => this.IsWorkspaceAvailable(entry)).map(entry => entry.name);
    entries.forEach((entry, index) => {
        if (!this.gActiveWorkspaces.includes(entry.name)) switcher?.RemoveSession(entry.name);
        else this.EnsureWorkspaceControl(entry.name, "workspaceBtn" + index,
            entry.png ? "./Code/Workspaces/" + entry.name + "/" + entry.png : "");
    });
    // Keep canonical static order, ahead of the independent native session tabs.
    if (switcher?.track) {
        const fragment = document.createDocumentFragment();
        entries.forEach((entry, index) => {
            const control = document.getElementById("workspaceBtn" + index);
            if (control && this.gActiveWorkspaces.includes(entry.name)) fragment.appendChild(control);
        });
        switcher.track.prepend(fragment);
    }
    const current = this.gCurrentWorkspace || this.gCurrentWorkspaceName;
    if (entries.some(entry => entry.name === current) && !this.gActiveWorkspaces.includes(current)) {
        const fallback = window.CINTERFORGE_DESKTOP_HOST === true ? "Terminal" : "Universe";
        this.WorkspaceButtonClicked(this.gActiveWorkspaces.includes(fallback) ? fallback : this.gActiveWorkspaces[0]);
    }
    window.dispatchEvent(new Event("cinterforge-entitlements-changed"));
};

Cinter.RefreshDevelopmentEntitlements = async function () {
    if (this._entitlementRefreshInFlight) return;
    this._entitlementRefreshInFlight = true;
    try {
        const response = await fetch("/api/dev/entitlements", {cache: "no-store", credentials: "same-origin"});
        if (!response.ok) throw new Error("Entitlement test HTTP " + response.status);
        this.ApplyDevelopmentEntitlements(await response.json());
        this._entitlementRefreshError = false;
    } catch (error) {
        if (!this._entitlementRefreshError) console.error("[Cinter] entitlement test refresh failed", error);
        this._entitlementRefreshError = true;
    } finally {
        this._entitlementRefreshInFlight = false;
    }
};

Cinter.RenderSharedWorkspace = function (entry, navigation) {
    // A re-render also replaces the native content slot, even when it is
    // not initiated by a workspace button.
    if (this._craftmasterPaneCleanup) {
        this._craftmasterPaneCleanup();
        this._craftmasterPaneCleanup = null;
    }
    const container = document.getElementById("workspace");
    const panel = document.createElement("section");
    panel.className = "shared-product-workspace";
    panel.setAttribute("aria-label", entry.name + " workspace");
    const header = document.createElement("header");
    const heading = document.createElement("h2");
    heading.textContent = entry.name;
    header.appendChild(heading);
    const actions = document.createElement("nav");
    actions.setAttribute("aria-label", entry.name + " tools");
    actions.dataset.pageWorkspace = entry.name;
    header.appendChild(actions);
    const body = document.createElement("div");
    body.className = "shared-product-workspace__body";
    panel.append(header, body);
    const hasAppRail = ["Terminal", "Code", "Publish", "Media", "Voxel"].includes(entry.name);
    if (hasAppRail) {
        const workspaceUI = document.createElement("div");
        workspaceUI.id = "WorkspaceUI";
        workspaceUI.className = "has-app-nav-rail";
        const rail = document.createElement("nav");
        rail.id = "NavRail";
        rail.className = "appNavRail";
        rail.setAttribute("aria-label", "Workspaces");
        const railList = document.createElement("div");
        railList.className = "appNavRail__workspace-list";
        railList.dataset.appWorkspaceRailList = "";
        rail.appendChild(railList);
        workspaceUI.append(rail, panel);
        container.replaceChildren(workspaceUI);
    } else {
        container.replaceChildren(panel);
    }
    const message = (text) => {
        const paragraph = document.createElement("p");
        paragraph.textContent = text;
        body.appendChild(paragraph);
        return paragraph;
    };
    const link = (parent, label, href) => {
        const element = document.createElement("a");
        element.textContent = label;
        element.href = href;
        element.target = "_blank";
        element.rel = "noopener noreferrer";
        parent.appendChild(element);
    };
    // The public site has no Converter capability. In the standalone local
    // preview, verify the actual separate owner service only when needed.
    const capabilities = Object.assign({}, this.gWorkspaceCapabilities || {});
    const localPreview = this.Web.enabled && this.gWebExecutionMode === "dev" && this.gWorkspaceLocalPreview === true &&
        /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);
    const nativeHost = window.CINTERFORGE_DESKTOP_HOST === true;
    const terminalDebug = nativeHost && document.documentElement.dataset.cinterBrowserDebug === "true";
    const styleModeBar = () => {
        panel.className += " media-workspace";
        header.className = "media-workspace__header";
        actions.className = "media-workspace__modes";
        const mark = document.createElement("span");
        mark.className = "media-workspace__mark";
        mark.setAttribute("aria-hidden", "true"); mark.textContent = "CF";
        heading.textContent = "";
        heading.append(mark, document.createElement("span"));
        heading.children[1].textContent = entry.name;
    };
    if (entry.name === "Code" || (entry.name === "Terminal" && (!nativeHost || this.IsTerminalPlayOnly()))) {
        // The owner web app already supplies its own menus and chrome.
        // Do not wrap it in a second title bar or a fake Lobby workspace.
        header.remove();
        const frame = document.createElement("iframe");
        frame.className = "shared-product-workspace__tool";
        frame.title = entry.name === "Code" ? "CinterForge Code" : "CinterForge Terminal";
        if (entry.name === "Terminal") frame.dataset.playOnlyTerminal = "true";
        frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-downloads");
        frame.src = new URL(entry.tools[0].route, window.location.href).href;
        body.appendChild(frame);
        return;
    }
    if (entry.name === "Publish" || entry.name === "Voxel") styleModeBar();
    if (entry.name === "Media") {
        panel.className += " media-workspace";
        header.className = "media-workspace__header";
        actions.className = "media-workspace__modes";
        const mark = document.createElement("span");
        mark.className = "media-workspace__mark";
        mark.setAttribute("aria-hidden", "true");
        mark.textContent = "CF";
        const identity = document.createElement("span");
        identity.className = "media-workspace__identity";
        const title = document.createElement("span");
        title.textContent = "Media";
        identity.append(title);
        heading.textContent = "";
        heading.append(mark, identity);
        const modes = entry.tools || [];
        const buttons = new Map();
        const frame = document.createElement("iframe");
        frame.className = "shared-product-workspace__tool";
        frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-downloads allow-popups allow-popups-to-escape-sandbox");
        const local = (nativeHost && (terminalDebug || this.gDesktopDevelopmentAccess === true)) || localPreview;
        const show = (mode) => {
            for (const [id, button] of buttons) button.setAttribute("aria-pressed", String(id === mode));
            const tool = modes.find(item => item.mode === mode);
            if (!tool) throw new Error("Unknown Media mode: " + mode);
            this._lastMediaMode = mode;
            if (mode === "suite") {
                const suite = document.createElement("section");
                suite.className = "media-suite";
                const title = document.createElement("h3");
                title.textContent = "Creative Suite";
                const description = document.createElement("p");
                description.className = "media-suite__intro";
                description.textContent = "Original open-source applications. Download from each publisher; install using its native installer.";
                const grid = document.createElement("div");
                grid.className = "media-suite__grid";
                for (const app of entry.suiteApps || []) {
                    const card = document.createElement("article");
                    card.className = "media-suite__card";
                    const appHeading = document.createElement("div");
                    appHeading.className = "media-suite__heading";
                    // The historical logos were remote Google favicons. Keep the
                    // native UI offline and its existing CSP intact until local
                    // publisher artwork is available.
                    const icon = document.createElement("span");
                    icon.className = "media-suite__icon";
                    icon.setAttribute("aria-hidden", "true");
                    icon.textContent = app.name.slice(0, 2);
                    icon.setAttribute("data-category", app.category);
                    const identity = document.createElement("div");
                    const name = document.createElement("h4"); name.textContent = app.name;
                    const category = document.createElement("span");
                    category.className = "media-suite__category";
                    category.textContent = app.category;
                    const summary = document.createElement("p");
                    summary.className = "media-suite__summary";
                    summary.textContent = app.description;
                    identity.append(name, category, summary);
                    appHeading.append(icon, identity);
                    const links = document.createElement("nav");
                    links.className = "media-suite__actions";
                    links.setAttribute("aria-label", app.name + " links");
                    for (const [key, label, symbol] of [
                        ["downloads", "Downloads", "↓"], ["product", "Product page", "◎"],
                        ["donate", "Support the project", "♡"],
                        ["windows", "Windows x64 · archived installer link", "⊞"],
                        ["macos", "macOS ARM64 · archived installer link", "●"]
                    ]) {
                        const href = app.links?.[key];
                        if (!href) continue;
                        const action = document.createElement("a");
                        action.className = "media-suite__action" + (key === "downloads" ? " media-suite__action--primary" : "");
                        action.href = href;
                        action.target = "_blank";
                        action.rel = "noopener noreferrer";
                        const glyph = document.createElement("span");
                        glyph.className = "media-suite__glyph";
                        glyph.setAttribute("aria-hidden", "true"); glyph.textContent = symbol;
                        const text = document.createElement("span"); text.textContent = label;
                        const arrow = document.createElement("span");
                        arrow.className = "media-suite__arrow";
                        arrow.setAttribute("aria-hidden", "true"); arrow.textContent = "↗";
                        action.append(glyph, text, arrow);
                        links.append(action);
                    }
                    card.append(appHeading, links);
                    if (app.note) {
                        const note = document.createElement("p");
                        note.className = "media-suite__note"; note.textContent = app.note;
                        card.append(note);
                    }
                    grid.append(card);
                }
                const footer = document.createElement("p");
                footer.className = "media-suite__intro";
                footer.textContent = "Archived platform links are from the original Suite catalog and may no longer be current. Use Downloads for the publisher’s latest release. Native install and launch are not connected.";
                suite.append(title, description, grid, footer);
                body.replaceChildren(suite);
                return;
            }
            if (!local) {
                const info = document.createElement("p");
                info.textContent = mode === "search" ? "Asset Search requires the local Media service and prepared databases." : "Conversion requires the local Media service.";
                body.replaceChildren(info);
                return;
            }
            frame.title = mode === "search" ? "Asset Search" : "Conversion Queue";
            frame.src = new URL(tool.route, window.location.href).href;
            body.replaceChildren(frame);
        };
        for (const tool of modes) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = tool.label;
            button.className = "filter-chip media-workspace__mode";
            button.addEventListener("click", () => show(tool.mode));
            buttons.set(tool.mode, button);
            actions.append(button);
        }
        show(modes.some(tool => tool.mode === this._lastMediaMode) ? this._lastMediaMode : (entry.defaultTool || "convert"));
        return;
    }
    if (entry.name === "Publish" && (nativeHost || localPreview)) {
        const admin = "http://127.0.0.1:20330/admin/";
        const status = message("Starting local CraftMaster Admin…");
        const frame = document.createElement("iframe");
        frame.className = "shared-product-workspace__tool";
        frame.title = "CraftMaster Admin Console";
        frame.referrerPolicy = "no-referrer";
        const current = () => this._workspaceNavigation === navigation;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Admin";
        button.className = "filter-chip media-workspace__mode";
        button.setAttribute("aria-pressed", "true");
        actions.appendChild(button);
        const back = document.createElement("button"), forward = document.createElement("button");
        back.type = forward.type = "button";
        back.textContent = "‹"; forward.textContent = "›";
        back.title = "CraftMaster Back"; forward.title = "CraftMaster Forward";
        const map = document.createElement("button"), site = document.createElement("button"), game = document.createElement("button");
        const modeButtons = {admin: button, map, site, game};
        for (const [mode, control] of [["map", map], ["site", site], ["game", game]]) {
            control.type = "button"; control.textContent = mode[0].toUpperCase() + mode.slice(1);
            control.className = "filter-chip media-workspace__mode";
            control.setAttribute("aria-pressed", "false"); control.disabled = true;
            actions.append(control);
        }
        let adminURL = "";
        const destinations = {map:"", site:"", game:""};
        let onlineHost = "", onlineSelected = false, onlineAdmin = "";
        const hostedAdminURL = host => {
            if (!/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(host)) return "";
            try { const url = new URL("https://" + host + "/admin/"); return url.hostname === host ? url.href : ""; }
            catch (_) { return ""; }
        };
        // The remote server retains its own first-party TLS session. Its actual
        // Admin document occupies the existing content slot through the native
        // shell; it never receives the local document's privileged bridges.
        const hostedInventory = new Map();
        let hostedPaneURL = "", hostedSessionURL = "", paneSignature = "", paneFailed = false;
        let hostedAccountID = this.Accounts?.state?.account?.cinterforge_id || "";
        const paneAction = request => typeof window.cinterHostedAdmin === "function"
            ? window.cinterHostedAdmin(request) : Promise.resolve("Native hosted Admin is not available on this platform");
        const publishInventory = () => {
            if (!current() || !frame.contentWindow || !adminURL || frame.src !== adminURL) return;
            frame.contentWindow.postMessage({type:"cinterforge-admin-hosted-inventory", servers:[...hostedInventory.values()]}, "http://127.0.0.1:20330");
        };
        const syncHostedPane = () => {
            if (!current() || !hostedPaneURL || paneFailed) return;
            const rect = frame.getBoundingClientRect();
            // Native sibling views cannot sit under HTML dialogs or popovers.
            // Hide the remote view while the existing shell overlay is open.
            const overlay = document.body.matches('[data-settings-panel-open],[data-store-panel-open],[data-help-panel-open]') ||
                document.querySelector('dialog[open], [data-role="panel"][data-open="true"]');
            const x = Math.max(0, rect.left), y = Math.max(0, rect.top);
            const width = Math.min(innerWidth, rect.right) - x, height = Math.min(innerHeight, rect.bottom) - y;
            const request = overlay || document.hidden || !frame.isConnected || width <= 0 || height <= 0
                ? {action:"hide"} : {action:"show",url:hostedPaneURL,x,y,width,height,viewportWidth:innerWidth,viewportHeight:innerHeight};
            const signature = JSON.stringify(request);
            if (signature === paneSignature) return;
            paneSignature = signature;
            paneAction(request).then(result => {
                if (current() && hostedPaneURL && paneSignature === signature && result !== "ok") hostedPaneError();
            }).catch(() => { if (current() && hostedPaneURL && paneSignature === signature) hostedPaneError(); });
        };
        const hostedPaneError = event => {
            if (!current() || !hostedPaneURL) return;
            paneFailed = true;
            hostedSessionURL = "";
            hostedInventory.clear();
            publishInventory();
            void paneAction({action:"close"});
            status.hidden = false;
            status.textContent = (typeof event?.detail === "string" ? event.detail : "Hosted Admin could not be displayed securely in this workspace.") + " Use Back to return to Worlds.";
        };
        const receiveHostedInventory = event => {
            if (!current()) return;
            const data = event.detail;
            if (!data || typeof data.url !== "string") return;
            let host;
            try { host = new URL(data.url).hostname; } catch (_) { return; }
            if (data.url !== hostedAdminURL(host) || data.url !== hostedSessionURL) return;
            if (data.authorized === true && Array.isArray(data.worlds)) hostedInventory.set(host, {host,worlds:data.worlds});
            else hostedInventory.delete(host);
            publishInventory();
        };
        const hideHostedPane = ({refresh = false} = {}) => {
            const url = hostedPaneURL;
            hostedPaneURL = ""; paneSignature = ""; paneFailed = false;
            frame.style.opacity = "";
            if (url) {
                void paneAction({action:"hide"});
                if (refresh) void paneAction({action:"inventory",url});
            }
        };
        const paneResize = typeof ResizeObserver === "function" ? new ResizeObserver(syncHostedPane) : null;
        paneResize?.observe(frame);
        const paneOverlay = new MutationObserver(syncHostedPane);
        paneOverlay.observe(document.body, {subtree:true, attributes:true, attributeFilter:["data-settings-panel-open","data-store-panel-open","data-help-panel-open","data-open","open","hidden","class","style"]});
        window.addEventListener("resize", syncHostedPane);
        window.addEventListener("scroll", syncHostedPane, true);
        document.addEventListener("visibilitychange", syncHostedPane);
        window.addEventListener("cinterforge-hosted-inventory", receiveHostedInventory);
        window.addEventListener("cinterforge-hosted-pane-error", hostedPaneError);
        frame.addEventListener("load", publishInventory);
        this._craftmasterPaneCleanup = () => {
            hideHostedPane();
            void paneAction({action:"close"});
            hostedInventory.clear();
            paneResize?.disconnect(); paneOverlay.disconnect();
            window.removeEventListener("resize",syncHostedPane);
            window.removeEventListener("scroll",syncHostedPane,true);
            document.removeEventListener("visibilitychange",syncHostedPane);
            window.removeEventListener("cinterforge-hosted-inventory",receiveHostedInventory);
            window.removeEventListener("cinterforge-hosted-pane-error",hostedPaneError);
        };
        const openOnlineAdmin = () => {
            if (!onlineAdmin) return;
            if (!nativeHost) { window.location.assign(onlineAdmin); return; }
            if (typeof window.cinterHostedAdmin !== "function") {
                status.textContent = "Embedded hosted Admin is not supported by this native platform yet."; status.hidden = false; return;
            }
            navigate(onlineAdmin,"admin",true);
        };
        const publicWorldURL = (value, host, mode) => {
            if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(host)) return "";
            try {
                const url = new URL(value), path = decodeURIComponent(url.pathname);
                if (url.origin !== "http://"+host+":20330" || url.username || url.password || url.search || url.hash || path.includes("\\") || path.split("/").some(part=>part==="." || part==="..")) return "";
                const allowed = mode === "map" ? /^\/(?:published\/[^/]+\/Output\/[^/]+\.htm|atlas\/[a-f0-9]{24}\/(?:live\/|Worlds\/[^/]+\/[^/]+\.htm))$/.test(path) : mode === "site" && path === "/";
                return allowed ? url.href : "";
            } catch (_) { return ""; }
        };
        const setMode = mode => Object.entries(modeButtons).forEach(([key, control]) => control.setAttribute("aria-pressed", String(key === mode)));
        // The Admin inventory provides the actual Atlas and built Story outputs.
        for (const mode of Object.keys(destinations)) modeButtons[mode].onclick = async () => {
            if (destinations[mode]) { navigate(destinations[mode], mode); return; }
            if (onlineSelected || mode === "map" || !nativeHost) return;
            const headers = {"Content-Type":"application/json"};
            const token = document.documentElement.dataset.cphToken;
            if (token) headers["X-CPH-Token"] = token;
            const control = modeButtons[mode]; control.disabled = true;
            try {
                const response = await fetch("/api/collection/story-packs/open", {method:"POST", headers, credentials:"same-origin", body:JSON.stringify({active_story:true, mode})});
                const result = await response.json();
                if (!response.ok || !/^\/code\/preview\/[a-f0-9]{48}\//.test(result.url || "")) throw new Error(result.error || "Built Story output unavailable");
                if (current()) navigate(new URL(result.url, window.location.origin).href, mode);
            } catch (error) { if (current()) {status.hidden=false; status.textContent=error.message;} }
            finally { control.disabled=false; }
        };
        back.className = forward.className = "filter-chip media-workspace__mode";
        actions.append(back, forward);
        const history = []; let index = -1;
        const show = () => {
            const item = history[index], destination = new URL(item.url);
            setMode(item.mode);
            frame.hidden = false;
            status.hidden = true;
            if (item.hosted) {
                if (hostedSessionURL && hostedSessionURL !== destination.href) {
                    // The native pane owns one authenticated hosted session.
                    // Discard the previous server's private projection when
                    // that session is replaced, not just when a card is removed.
                    hostedInventory.clear(); publishInventory();
                }
                hostedPaneURL = hostedSessionURL = destination.href; paneSignature = ""; paneFailed = false;
                frame.style.opacity = "0";
                syncHostedPane();
            } else {
                hideHostedPane({refresh:true});
                if (destination.origin === "http://127.0.0.1:20330" || destination.origin === window.location.origin) frame.removeAttribute("sandbox");
                else frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
                if (frame.src !== destination.href) frame.src = destination.href;
                publishInventory();
            }
            back.disabled = index <= 0; forward.disabled = index >= history.length - 1;
        };
        // A blocked frame can leave the previous Admin document visible even
        // though Map is selected. Report the real policy failure instead.
        if (this._craftmasterFramePolicyHandler) window.removeEventListener("securitypolicyviolation", this._craftmasterFramePolicyHandler);
        this._craftmasterFramePolicyHandler = event => {
            const item = history[index];
            if (!current() || !item || !["frame-src", "child-src"].includes(event.effectiveDirective)) return;
            try {
                const target = new URL(item.url), blocked = new URL(event.blockedURI);
                // Route an older Atlas Admin link into the same hosted pane,
                // rather than trying to authenticate in its cross-site frame.
                if (item.mode === "map" && onlineAdmin && blocked.origin === new URL(onlineAdmin).origin) {
                    openOnlineAdmin();
                    return;
                }
                if (target.origin !== blocked.origin) return;
                frame.hidden = true;
                status.textContent = "CraftMaster " + item.mode + " blocked by the desktop frame policy (" + target.origin + ").";
                status.hidden = false;
            } catch (_) { /* Not a URL for the active CraftMaster frame. */ }
        };
        window.addEventListener("securitypolicyviolation", this._craftmasterFramePolicyHandler);
        const navigate = (url, mode, hosted = false) => { if (history[index]?.url === url && history[index]?.hosted === hosted) { if (hosted && paneFailed) show(); return; } const path = new URL(url).pathname; mode ||= path.startsWith("/story-game/") ? "game" : path.startsWith("/story-site/") ? "site" : path.startsWith("/atlas/") ? "map" : "admin"; history.splice(index + 1); history.push({url,mode,hosted}); index = history.length - 1; show(); };
        back.disabled = forward.disabled = true;
        back.onclick = () => { if (index > 0) { index--; show(); } };
        forward.onclick = () => { if (index + 1 < history.length) { index++; show(); } };
        // Same launch owner and navigation context as the Terminal craftmaster
        // command, but no extra dynamic Terminal tab for this workspace.
        let pending = false;
        const open = async () => {
            if (pending || !current()) return;
            pending = true; button.disabled = true;
            status.hidden = false; status.textContent = "Starting local CraftMaster Admin…";
            try {
                const headers = {"Content-Type": "application/json"};
                const token = document.documentElement.dataset.cphToken;
                if (token) headers["X-CPH-Token"] = token;
                const response = await fetch(nativeHost ? "/api/bedrock/report/open" : "/api/live/craftmaster/open", {
                    method: "POST", credentials: "same-origin", cache: "no-store",
                    headers, body: JSON.stringify({workspace: "Publish"})
                });
                const result = await response.json();
                if (!response.ok || result.kind !== "craftmaster-admin" || result.url !== admin)
                    throw new Error(result.error || "Invalid CraftMaster Admin response (HTTP " + response.status + ")");
                if (!current()) return;
                const url = new URL(admin);
                url.search = new URLSearchParams({view: result.request_id, navigation_parent: window.location.origin, publish_embed: "1"}).toString();
                if (!frame.parentNode) body.appendChild(frame);
                history.length = 0; index = -1;
                adminURL = url.href;
                onlineHost = ""; onlineSelected = false; onlineAdmin = ""; button.title = "Local CraftMaster Admin";
                for (const mode of Object.keys(destinations)) { destinations[mode] = ""; modeButtons[mode].disabled = mode === "map" || !nativeHost; }
                navigate(adminURL); status.hidden = true;
            } catch (error) {
                if (current()) { status.textContent = "CraftMaster Admin unavailable: " + error.message; console.error("[Publish]", error); }
            } finally { pending = false; button.disabled = false; }
        };
        if (this._publishNavigationHandler) window.removeEventListener("message", this._publishNavigationHandler);
        const sendDiscordState = () => {
            if (!current() || !frame.contentWindow) return;
            const account = this.Accounts?.state;
            if (!account) return;
            const linked = account.status === "authenticated" && account.account?.connected_providers?.includes("discord") === true;
            frame.contentWindow.postMessage({type:"cinterforge-admin-discord-state", status:account.status, linked}, "http://127.0.0.1:20330");
        };
        this._publishNavigationHandler = event => {
            if (!current() || event.origin !== "http://127.0.0.1:20330" || event.source !== frame.contentWindow) return;
            if (event.data?.type === "cinterforge-admin-discord") {
                sendDiscordState();
                return;
            }
            if (event.data?.type === "cinterforge-admin-discord-connect") {
                window.CinterSettingsPanel?.open("account-federation");
                return;
            }
            if (event.data?.type === "cinterforge-admin-open-server") {
                if (onlineAdmin && event.data.url === onlineAdmin) openOnlineAdmin();
                return;
            }
            if (event.data?.type === "cinterforge-admin-hosted-inventory-request") {
                publishInventory();
                if (hostedSessionURL) void paneAction({action:"inventory",url:hostedSessionURL});
                return;
            }
            if (event.data?.type === "cinterforge-admin-online-map") {
                const target=publicWorldURL(event.data.url, onlineHost, "map");
                if(target && event.data.hostname===onlineHost && target===destinations.map) navigate(target,"map");
                return;
            }
            if (event.data?.type === "cinterforge-admin-world") {
                if (hostedPaneURL) return;
                onlineHost=typeof event.data.online_host==="string" ? event.data.online_host : "";
                onlineSelected=event.data.online_selected===true || Boolean(onlineHost);
                onlineAdmin=onlineSelected && event.data.admin === hostedAdminURL(onlineHost) ? event.data.admin : "";
                button.disabled=onlineSelected && !onlineAdmin;
                button.title=onlineSelected ? (onlineAdmin ? "Open full hosted Admin here" : "Hosted Admin unavailable: no server IP") : "Local CraftMaster Admin";
                for (const [mode, field, prefix] of [["map","map","atlas"],["site","website","story-site"],["game","game","story-game"]]) {
                    let target = "";
                    if(onlineSelected) target=mode === "map" ? publicWorldURL(event.data[field],onlineHost,mode) : "";
                    else try {
                        const url = new URL(event.data[field] || "", event.origin);
                        if (url.origin === event.origin && !url.username && !url.password && new RegExp("^/" + prefix + "/[a-f0-9]{24}/").test(url.pathname)) target = url.href;
                    } catch (_) { }
                    destinations[mode] = target;
                    modeButtons[mode].disabled = (onlineSelected || mode === "map" || !nativeHost) && !target;
                    modeButtons[mode].title = target ? "Current " + mode : onlineSelected ? "Not available for this online world" : mode === "map" ? "No Atlas for the current world" : "Open current Code Story output";
                }
                return;
            }
            if (event.data?.type !== "cinterforge-admin-navigate") return;
            try {
                const destination = new URL(event.data.url, event.origin);
                if (destination.origin === event.origin && !destination.username && !destination.password &&
                    (destination.pathname === "/server-log/" || /^\/(?:atlas|story-site|story-game)\/[a-f0-9]{24}\//.test(destination.pathname))) navigate(destination.href);
            } catch (_) { /* Ignore malformed navigation requests. */ }
        };
        window.addEventListener("message", this._publishNavigationHandler);
        if (this._craftmasterAccountHandler) window.removeEventListener("cinterforge-account-changed", this._craftmasterAccountHandler);
        this._craftmasterAccountHandler = () => {
            const accountID = this.Accounts?.state?.status === "authenticated" ? this.Accounts.state.account?.cinterforge_id || "" : "";
            if (accountID !== hostedAccountID || !accountID) {
                hideHostedPane(); hostedSessionURL = ""; hostedInventory.clear(); void paneAction({action:"close"}); publishInventory();
                if (adminURL && history[index]?.hosted) { history.length = 0; index = -1; navigate(adminURL,"admin"); }
            }
            hostedAccountID = accountID;
            sendDiscordState();
        };
        window.addEventListener("cinterforge-account-changed", this._craftmasterAccountHandler);
        button.onclick = () => onlineSelected ? openOnlineAdmin() : adminURL ? navigate(adminURL) : open();
        return open();
    }
    const frame = document.createElement("iframe");
    frame.className = "shared-product-workspace__tool";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-downloads");
    const select = (tool, button) => {
        for (const child of actions.children) child.setAttribute("aria-pressed", String(child === button));
        frame.title = tool.label;
        const destination = new URL(tool.url || tool.route, window.location.href);
        // These two authored public surfaces need their own origin to access
        // their own APIs. They remain cross-origin to the private Terminal.
        const approvedPublic = ["https://candlewood.ucreg.io", "https://cinterforge.ucreg.io"].includes(destination.origin);
        frame.setAttribute("sandbox", !tool.url || approvedPublic
            ? "allow-scripts allow-same-origin allow-forms allow-downloads"
            : "allow-scripts allow-forms allow-downloads");
        frame.src = destination.href;
    };
    const mounted = new Set();
    const addTools = () => {
        for (const tool of entry.tools || []) {
            const key = tool.route || tool.url;
            // Dev shows the authored local tool surface regardless of commercial
            // ownership. The tool's owner still reports actual service readiness.
            if (mounted.has(key) || (terminalDebug && tool.capability) ||
                (tool.nativeOnly && !nativeHost) || (tool.previewOnly && !localPreview) ||
                (tool.hostedOnly && (nativeHost || localPreview)) ||
                (tool.localOnly && !nativeHost && !localPreview) ||
                (tool.capability && !localPreview && capabilities[tool.capability] !== true)) continue;
            if (tool.localOnly && tool.url) {
                link(actions, tool.label, tool.url);
                mounted.add(key);
                continue;
            }
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = tool.label;
            if (entry.name === "Voxel" || entry.name === "Publish") button.className = "filter-chip media-workspace__mode";
            button.setAttribute("aria-pressed", "false");
            button.addEventListener("click", () => select(tool, button));
            actions.appendChild(button);
            if (!mounted.size) {
                body.appendChild(frame);
                select(tool, button);
            }
            if (tool.url && entry.name !== "Voxel" && entry.name !== "Publish") link(actions, "Open " + tool.label, tool.url);
            mounted.add(key);
        }
    };
    addTools();
    if (localPreview && entry.name === "Voxel") {
        const status = message("Checking local Converter service…");
        fetch("/creative-suite/media-encoder/api/health", {cache: "no-store", credentials: "same-origin"})
            .then(async response => {
                const result = await response.json();
                if (!response.ok || result.ok !== true || result.schema !== "cinterforge.cfconverter.api.v1" || result.mode !== "local") {
                    throw new Error(result.error || "Invalid Converter health response (HTTP " + response.status + ")");
                }
                if (this._workspaceNavigation !== navigation) return;
                capabilities.convertAssets = result.converter === true;
                capabilities.searchAssets = true;
                status.textContent = result.converter === true ? "Local Converter connected." : "Local Converter connected; native conversion executable is not installed.";
                addTools();
            }).catch(error => {
                if (this._workspaceNavigation === navigation) status.textContent = "Local Converter unavailable: " + error.message;
            });
    }
};

Cinter.WorkspaceButtonClicked = function (buttonName) {
    const desktop = window.CinterForgeDesktop;
    if (this.app_mode === "Desktop" || (this.app_mode === "Web" && Array.isArray(this.gActiveWorkspaces))) {
        const dynamic = desktop && desktop.hasSession(buttonName);
        if (!dynamic && !this.gActiveWorkspaces.includes(buttonName)) {
            console.error("Workspace is not available:", buttonName);
            return;
        }
    }
    const navigation = (this._workspaceNavigation || 0) + 1;
    this._workspaceNavigation = navigation;
    if (this._craftmasterPaneCleanup) {
        this._craftmasterPaneCleanup();
        this._craftmasterPaneCleanup = null;
    }
    if (this._craftmasterAccountHandler) {
        window.removeEventListener("cinterforge-account-changed", this._craftmasterAccountHandler);
        this._craftmasterAccountHandler = null;
    }
    if (this._craftmasterFramePolicyHandler) {
        window.removeEventListener("securitypolicyviolation", this._craftmasterFramePolicyHandler);
        this._craftmasterFramePolicyHandler = null;
    }
    //This is making first launch not work....hmmm.... falco
    // // Check to see that the clicked button is not the current workspace
    // const current = (this.gCurrentWorkspaceName || '').trim().toLowerCase();
    // Cinter.log("WorkspaceButtonClicked " + buttonName + " current=" + current);
    // const next = (buttonName || '').trim().toLowerCase();
    // Cinter.log("WorkspaceButtonClicked next=" + next);
    // if (current && current === next) {
    //     // Optional: ensure the "highlight" stays correct
    //     const workspaceSwitcher = document.querySelector('[data-workspace-switcher]');
    //     if (workspaceSwitcher) workspaceSwitcher.className = buttonName;
    //     return; // No change, do nothing
    // }

    document.getElementById("MouseBlocker").style.height = 0;
    document.getElementById("MouseBlocker").style.overflow = "hidden";
    var splashFrame = document.getElementById("SplashFrame");
    if (splashFrame) {
        var animationBridge =
            (Cinter &&
                Cinter.cinterParentObject &&
                Cinter.cinterParentObject.Animation &&
                typeof Cinter.cinterParentObject.Animation.play === "function")
                ? Cinter.cinterParentObject.Animation
                : (window.__AnimationManager && typeof window.__AnimationManager.play === "function"
                    ? window.__AnimationManager
                    : null);
        if (animationBridge) {
            animationBridge.play(splashFrame, "fadeOut", { durationMs: 500, iter: 1 });
            setTimeout(function () {
                splashFrame.style.display = 'none';
            }, 500);
        } else {
            splashFrame.style.display = 'none';
        }
    }
    this.gCurrentHTMLCallback = undefined;

    /*
    Cinter owns workspace-to-workspace session handoff. If the user switches from
    Collection (or any future card-owning workspace) into Forge using the global
    workspace switcher, prepare the Forge session before the source workspace is
    torn down. Forge consumes the resulting Cinter-owned session; it does not infer
    or change modes itself.
    */
    try {
        if ((!this.Web.enabled || window.CINTERFORGE_DESKTOP_HOST === true) && typeof this.PrepareForgeSessionForWorkspaceSwitch === "function") {
            this.PrepareForgeSessionForWorkspaceSwitch(this.gCurrentWorkspaceName, buttonName);
        }
    } catch (sessionError) {
        console.warn("[Cinter.ApplicationState] workspace switch session preparation failed", sessionError);
    }

    if (this.gWorkspaces != undefined && this.gCurrentWorkspaceName != undefined) {
        var event = new Object;
        event.type = "exit";
        event.workspaceName = this.gCurrentWorkspaceName

        Z.showImage("ZoomifyContainerMaster", "");
        this.HandleEvent(event)
    }

    this.gOriginalWorkspacesJSON.current = buttonName;  // e.g., buttonName = "Universe"

    const nativeWorkspace = desktop && desktop.isNativeWorkspace(buttonName) &&
        !(buttonName === "Terminal" && this.IsTerminalPlayOnly());
    const entry = (this.gOriginalWorkspacesJSON.workspaces || []).find(item => item.name === buttonName);
    const sharedWorkspace = !nativeWorkspace && entry && entry.sharedWorkspace;
    const contentWorkspace = entry && entry.viewOf || buttonName;
    var url = nativeWorkspace || sharedWorkspace ? "" : "./Code/Workspaces/" + contentWorkspace + "/" + contentWorkspace + ".html";

    // document.getElementById("workspace").src = url;
    document.getElementById("workspace").setAttribute("data-src", url);

    document.getElementById("workspace").className = buttonName;
    const workspaceSwitcherEl = document.querySelector('[data-workspace-switcher]');
    if (workspaceSwitcherEl) {
        workspaceSwitcherEl.setAttribute("data-current-workspace", buttonName);
    }
    if (this.gComponents && this.gComponents["WorkspaceSwitcher"] &&
        typeof this.gComponents["WorkspaceSwitcher"].SetActiveWorkspace === "function") {
        this.gComponents["WorkspaceSwitcher"].SetActiveWorkspace(buttonName);
    }

    document.getElementById("mainBody").setAttribute("data-workspace", buttonName);
    if (typeof this.SyncBodyCardAttributes === "function") {
        this.SyncBodyCardAttributes();
    }

    /*
        Cinter Button Motion Cue
        - Let CSS apply workspace-specific left offset first.
        - Then play a short AnimationManager cue for polish.
    */
    requestAnimationFrame(() => {
        try {
            if (this.gCinterButtonVisible == false) return;
            var cinterButton = document.getElementById("CinterButton");
            if (cinterButton == null) return;
            var animationBridge =
                (Cinter &&
                    Cinter.cinterParentObject &&
                    Cinter.cinterParentObject.Animation &&
                    typeof Cinter.cinterParentObject.Animation.play === "function")
                    ? Cinter.cinterParentObject.Animation
                    : null;
            if (animationBridge != null) {
                animationBridge.play(cinterButton, "slideInLeft", { durationMs: 180, iter: 1 });
            }
        } catch (x) {
            // no-op: motion cue should never block workspace switching
        }
    });

    this.gCurrentWorkspace = buttonName;
    desktop?.recordWorkspace(buttonName);

    if (workspaceSwitcherEl) {
        var deprecatedSwitcher = this.gComponents && this.gComponents.WorkspaceSwitcher;
        var deprecatedSwitcherVisible = !deprecatedSwitcher || deprecatedSwitcher.visible !== false;
        workspaceSwitcherEl.style.display = this.gWorkspaceButtonsVisible == false || !deprecatedSwitcherVisible ? 'none' : '';
    }
    if (this.gStatusBarVisible == false) {
        document.getElementById("status").style.display = 'none';
    }
    var helpButtonEl = document.getElementById("HelpButton");
    if (helpButtonEl) helpButtonEl.style.display = this.gHelpButtonVisible == false ? "none" : "";
    var cinterButtonEl = document.getElementById("CinterButton");
    if (cinterButtonEl) cinterButtonEl.style.display = this.gCinterButtonVisible == false ? "none" : "";

    if (desktop) desktop.setVisible(Boolean(nativeWorkspace));
    if (nativeWorkspace) {
        document.getElementById("workspace").replaceChildren();
        this.gCurrentWorkspaceName = buttonName;
        const selection = desktop.select(buttonName);
        selection.catch(error => {
            console.error("Native workspace selection failed", error);
            this.UpdateStatusBar(String(error.message || error));
        });
        return selection;
    }

    if (sharedWorkspace) {
        this.gCurrentWorkspaceName = buttonName;
        this.RenderSharedWorkspace(entry, navigation);
        return;
    }

    // Note: Replaces the innerHTML of a div with the content of another file. [KB]
    var self = this
    this.DownloadItem(url, url, "text", (response, path_written, url_retrieved) => {

        // Handles the response when the request is complete
        // if (xobj.readyState == 4) {
        try {
            if (self._workspaceNavigation !== navigation) return;
            document.getElementById("workspace").innerHTML = response;
            if (window.CinterPopoverDropdown && typeof window.CinterPopoverDropdown.refresh === "function") {
                window.CinterPopoverDropdown.refresh(document.getElementById("workspace"));
            }
            self.InitializeWorkspace(buttonName);
        } catch (x) {
            document.getElementById("workspace").innerHTML = "<p>Failed to load content.</p>";
            console.error(x);
        }
        // }
    })

}

/*
Command Dispatch
*/

Cinter.HandleEvent = function (event) {

    //Check for doc command first - then check workspaces
    // if (CNTLDocument.HandleEvent(event)) {
    //     return true
    // }
    // if (UCIDocument.HandleEvent(event)) {
    //     return false
    // }

    for (component in this.gComponents) {
        this.gComponents[component].HandleEvent(this, event);
    }

    if (this.gWorkspaces[this.gCurrentWorkspace] != undefined &&
        this.gWorkspaces[this.gCurrentWorkspace].HandleEvent != undefined) {
        return this.gWorkspaces[this.gCurrentWorkspace].HandleEvent(this, event)
    }

    return false
}

Cinter.HandleCommand = function (commandDict) {
    var commandName = String(
        (commandDict && (commandDict.name || commandDict.action || commandDict.value)) || ""
    );

    // Commands emitted by the Hugo menus are DOM elements. Their command is
    // carried by data-action, not by a JavaScript `action` property. Normalize
    // that here at the application command boundary so menu commands do not
    // silently disappear before they reach their owning workspace.
    var dataAction = "";
    if (commandDict) {
        if (commandDict.dataset && commandDict.dataset.action) {
            dataAction = String(commandDict.dataset.action);
        } else if (typeof commandDict.getAttribute === "function") {
            dataAction = String(commandDict.getAttribute("data-action") || "");
        }
    }
    // For DOM-driven menu controls, data-action is the command contract.
    // Element.name is form metadata and can otherwise steal commands such as
    // New Card > Experience before they reach the application router.
    if (dataAction) commandName = dataAction;

    // Experience-card creation is a Collection-owned application action. Route
    // it through the registered Collection workspace directly instead of
    // depending on whichever workspace name happens to be current while the
    // sidebar menu is handling the click. Existing EXPC cards still enter Forge
    // through the normal selected-card path.
    if (commandName === "new-tcg-card" ||
        commandName === "new-game-card" ||
        commandName === "new-experience-card") {
        var collectionWorkspace = this.gWorkspaces && this.gWorkspaces.Collection;
        console.log("[CinterForge Experience] menu command", {
            action: commandName,
            currentWorkspace: this.gCurrentWorkspace,
            collectionReady: !!collectionWorkspace
        });
        if (collectionWorkspace && typeof collectionWorkspace.OpenForgeForTCGMode === "function") {
            return collectionWorkspace.OpenForgeForTCGMode();
        }
        console.error("[CinterForge Experience] Collection workspace is not ready", { action: commandName });
        return false;
    }

    // The Collection New Card menu is an application-level command surface.
    // Route every creation action to its owner regardless of current workspace.
    if (/^new-(control-card|image-card|craftmaster-(skin|world)-card|source-(image|3d|audio|text|video|file)-card|magic-card|pokemon-card|yugioh-card)$/.test(commandName)) {
        console.log("[CinterForge.NewCard] dispatch", commandName);
        var owner = this.gWorkspaces && this.gWorkspaces.Collection;
        if (!owner || typeof owner.HandleCommand !== "function") {
            console.error("[CinterForge.NewCard] Collection unavailable", commandName);
            return false;
        }
        return owner.HandleCommand({ action: commandName });
    }

    if (commandName === "switch-workspace") {
        var targetWorkspace = String(commandDict && commandDict.targetWorkspace || "").trim();
        if (targetWorkspace && typeof this.WorkspaceButtonClicked === "function") {
            this.WorkspaceButtonClicked(targetWorkspace);
            return true;
        }
        return false;
    }

    if (commandName === "open-store-panel") {
        if (window.CinterStorePanel && typeof window.CinterStorePanel.open === "function") {
            return window.CinterStorePanel.open(commandDict);
        }
        console.error("[Store] Global Store overlay is unavailable");
        return false;
    }

    if (commandName === "open-settings" || commandName === "open-account") {
        if (window.CinterSettingsPanel && typeof window.CinterSettingsPanel.open === "function") {
            window.CinterSettingsPanel.open(commandName === "open-account" ? "account-federation" : undefined);
            return true;
        }
        return false;
    }

    if (this.gWorkspaces[this.gCurrentWorkspace]?.HandleCommand != undefined) {
        return this.gWorkspaces[this.gCurrentWorkspace].HandleCommand(commandDict)
    }

    return false
}

Cinter.UpdateCurrentWorkspace = function (commandDict) {

    if (this.gWorkspaces[this.gCurrentWorkspace]?.UpdateView != undefined) {
        return this.gWorkspaces[this.gCurrentWorkspace].UpdateView(commandDict)
    }

    return false
}
Cinter.HandleNotification = function (commandDict) {
    //Document notifications will come in here
    if (this.gWorkspaces[this.gCurrentWorkspace]?.HandleNotification != undefined) {
        return this.gWorkspaces[this.gCurrentWorkspace].HandleNotification(commandDict)
    }

    return false
}

Cinter.ResolveMetadataExactProperty = function (metadata, propName) {
    if (!metadata || typeof metadata !== "object") return "";

    function clean(value) {
        return value === undefined || value === null ? "" : String(value).trim();
    }

    var name = clean(propName);
    if (!name) return "";

    // Direct metadata keys win.  This is intentionally generic: Cinter may honor
    // exact template/binding names, but it must not know plugin-specific terms
    // such as oracle_text, collector_number, source_image_name, etc.
    if (metadata[name] !== undefined && metadata[name] !== null && clean(metadata[name]) !== "") return metadata[name];

    if (name.indexOf("meta.") === 0) {
        var metaName = name.substring(5);
        if (metadata[metaName] !== undefined && metadata[metaName] !== null && clean(metadata[metaName]) !== "") return metadata[metaName];
    }

    // Case-insensitive exact fallback only.  Semantic aliases belong to the
    // active template/plugin contract, not Cinter.
    var lowerName = name.toLowerCase();
    for (var key in metadata) {
        if (!Object.prototype.hasOwnProperty.call(metadata, key)) continue;
        if (String(key || "").toLowerCase() !== lowerName) continue;
        if (metadata[key] !== undefined && metadata[key] !== null && clean(metadata[key]) !== "") return metadata[key];
    }

    return "";
};

Cinter.ResolveMetadataAliasProperty = function (metadata, propName, aliasMap) {
    if (!metadata || typeof metadata !== "object" || !aliasMap || typeof aliasMap !== "object") return "";

    function clean(value) {
        return value === undefined || value === null ? "" : String(value).trim();
    }
    function first(keys) {
        if (!Array.isArray(keys)) return "";
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            if (!key) continue;
            var exact = Cinter.ResolveMetadataExactProperty ? Cinter.ResolveMetadataExactProperty(metadata, key) : "";
            if (clean(exact) !== "") return exact;
        }
        return "";
    }

    var name = clean(propName);
    if (!name) return "";

    var direct = aliasMap[name];
    if (!direct) direct = aliasMap[name.toLowerCase()];

    if (!direct) {
        var normalized = name.replace(/[\s_\-]+/g, "").toLowerCase();
        for (var mapKey in aliasMap) {
            if (!Object.prototype.hasOwnProperty.call(aliasMap, mapKey)) continue;
            if (String(mapKey || "").replace(/[\s_\-]+/g, "").toLowerCase() === normalized) {
                direct = aliasMap[mapKey];
                break;
            }
        }
    }

    return first(direct);
};

Cinter.GetTemplateRenderPluginForProperty = function (cinter3D, renderBindings) {
    try {
        if (renderBindings && renderBindings.plugin && typeof renderBindings.plugin === "object") return renderBindings.plugin;
        if (cinter3D) {
            if (cinter3D._activeRenderPlugin && typeof cinter3D._activeRenderPlugin === "object") return cinter3D._activeRenderPlugin;
            if (cinter3D.currentPlugin && typeof cinter3D.currentPlugin === "object") return cinter3D.currentPlugin;
        }
        var templateName = "";
        if (renderBindings) {
            templateName = String(renderBindings.templateName || renderBindings.template_name || renderBindings.template || "").trim();
        }
        if (!templateName && this._activeTemplateRenderBindings) {
            templateName = String(this._activeTemplateRenderBindings.templateName || this._activeTemplateRenderBindings.template_name || this._activeTemplateRenderBindings.template || "").trim();
        }
        if (templateName && this.GetCinterForgePlugin) return this.GetCinterForgePlugin(templateName) || null;
    } catch (e) {
        console.warn("[Cinter] template render plugin lookup failed", e);
    }
    return null;
};

Cinter.ResolveTemplateRenderBindingProperty = function (propName, renderBindings, context) {
    renderBindings = renderBindings || this._activeTemplateRenderBindings || null;
    context = context || {};
    var metadata = renderBindings && renderBindings.metadata ? renderBindings.metadata : null;
    if (!metadata || typeof metadata !== "object") return "";

    function clean(value) {
        return value === undefined || value === null ? "" : String(value).trim();
    }

    var exact = this.ResolveMetadataExactProperty ? this.ResolveMetadataExactProperty(metadata, propName) : "";
    if (clean(exact) !== "") return exact;

    var plugin = context.plugin || (this.GetTemplateRenderPluginForProperty ? this.GetTemplateRenderPluginForProperty(context.cinter3D || null, renderBindings) : null);
    if (plugin && typeof plugin.ResolveCardProperty === "function") {
        try {
            var pluginValue = plugin.ResolveCardProperty(propName, metadata, {
                cinter: this,
                cinter3D: context.cinter3D || null,
                renderBindings: renderBindings,
                plugin: plugin
            });
            if (clean(pluginValue) !== "") return pluginValue;
        } catch (e) {
            console.warn("[Cinter] plugin ResolveCardProperty failed", { propName: propName, pluginName: plugin && plugin.constructor ? plugin.constructor.name : "", error: e });
        }
    }

    if (plugin && typeof plugin.GetCardPropertyAliases === "function") {
        try {
            var aliasMap = plugin.GetCardPropertyAliases({ cinter: this, cinter3D: context.cinter3D || null, renderBindings: renderBindings, metadata: metadata }) || null;
            var aliasValue = this.ResolveMetadataAliasProperty ? this.ResolveMetadataAliasProperty(metadata, propName, aliasMap) : "";
            if (clean(aliasValue) !== "") return aliasValue;
        } catch (e) {
            console.warn("[Cinter] plugin GetCardPropertyAliases failed", { propName: propName, pluginName: plugin && plugin.constructor ? plugin.constructor.name : "", error: e });
        }
    }

    return "";
};

Cinter.GetCardProperty = function (cinter3D, propName) {
    var renderBindings = this._activeTemplateRenderBindings || null;
    var plugin = this.GetTemplateRenderPluginForProperty ? this.GetTemplateRenderPluginForProperty(cinter3D || null, renderBindings) : null;
    var fromBindings = this.ResolveTemplateRenderBindingProperty ? this.ResolveTemplateRenderBindingProperty(propName, renderBindings, { cinter3D: cinter3D || null, plugin: plugin }) : "";
    if (fromBindings !== undefined && fromBindings !== null && String(fromBindings).trim() !== "") return fromBindings;

    var workspace = this.gWorkspaces && this.gCurrentWorkspace ? this.gWorkspaces[this.gCurrentWorkspace] : null;
    if (workspace && workspace.GetCardProperty != undefined) {
        var fromWorkspace = workspace.GetCardProperty(cinter3D, propName);
        if (fromWorkspace !== undefined && fromWorkspace !== null) return fromWorkspace;
    }
    return "";
}

Cinter.NormalizeTemplateName = function (templateName) {
    if (!this.controlCardIO) {
        this.controlCardIO = new CinterCardIO(this);
    }
    if (this.controlCardIO && this.controlCardIO.NormalizeTemplateName) {
        return this.controlCardIO.NormalizeTemplateName(templateName);
    }
    return String(templateName || "").trim();
}

Cinter.NormalizeLegacyCardMetadata = function (metadata, options) {
    if (!this.controlCardIO) {
        this.controlCardIO = new CinterCardIO(this);
    }
    if (this.controlCardIO && this.controlCardIO.NormalizeLegacyCardMetadata) {
        return this.controlCardIO.NormalizeLegacyCardMetadata(metadata, options);
    }
    return metadata || {};
}


/*
Universal Card Registry
*/

Cinter.EnsureSixCharacters = function (str) {
    const maxLength = 6;
    var value = String(str || "").trim().replace(/\s+/g, "");

    if (value.length > maxLength) {
        return value.slice(0, maxLength);
    } else if (value.length < maxLength) {
        return value.padEnd(maxLength, '0');
    } else {
        return value;
    }
}
Cinter.SafeUCIIdentifier = function (value, maxLength) {
    var text = String(value || "").trim().replace(/\.local$/i, "");
    var out = "";
    for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        if (/^[A-Za-z0-9_-]$/.test(ch)) out += ch;
    }
    if (!out) throw new Error("[CinterForgeUCI][FATAL] local UCI identifier is empty");
    return out.substring(0, maxLength || 8);
}

Cinter.TypeCodeForCategory = function (category) {
    var key = String(category || "Control").trim().toLowerCase().replace(/_/g, "-").replace(/\s+/g, "-");
    var map = {
        "plugin": "PLGN", "template": "PLGN", "plgn": "PLGN",
        "source-3d": "SRC3", "src3": "SRC3", "3d": "SRC3", "model": "SRC3", "models": "SRC3", "mesh": "SRC3", "meshes": "SRC3",
        "source-audio": "SRCA", "srca": "SRCA", "audio": "SRCA", "sound": "SRCA", "sounds": "SRCA",
        "source-file": "SRCF", "srcf": "SRCF", "file": "SRCF", "files": "SRCF", "binary": "SRCF", "document": "SRCF", "documents": "SRCF", "unknown-binary": "SRCF",
        "import": "SRCI", "source": "SRCF", "sources": "SRCF", "source-image": "SRCI", "srci": "SRCI", "image": "SRCI", "images": "SRCI", "picture": "SRCI", "pictures": "SRCI", "photo": "SRCI", "photos": "SRCI", "scan": "SRCI", "scans": "SRCI",
        "source-text": "SRCT", "srct": "SRCT", "text": "SRCT", "txt": "SRCT", "json": "SRCT", "html": "SRCT", "csv": "SRCT", "markdown": "SRCT", "md": "SRCT",
        "source-video": "SRCV", "srcv": "SRCV", "video": "SRCV", "videos": "SRCV", "movie": "SRCV", "movies": "SRCV",
        "control": "CTRL", "control-card": "CTRL", "ai": "CTRL", "aictrl": "CTRL", "aictrl-full": "CTRL", "ctrl": "CTRL", "crtl": "CTRL",
        // CONV/MAKR are not active saved-card types in v1.0.
        "vault-item": "VLTI", "vault": "VLTI", "vlti": "VLTI",
        "craftmaster": "CRFT", "craft-master": "CRFT", "craftmaster-world": "CRFT", "craftmaster-world": "CRFT", "map": "CRFT", "world": "CRFT", "crft": "CRFT",
        "craftmaster-skin": "SKIN", "craftmaster-player": "SKIN", "skin": "SKIN", "player": "SKIN", "skins": "SKIN", "skin-card": "SKIN", "skin-cards": "SKIN",
        // Identified registry cards are saved as local Vault Items.
        // SCRY/YGDB/PTCG remain source-registry family metadata, not generated UCI types.
        "scry": "VLTI", "scryfall": "VLTI", "magic": "VLTI", "wizcst": "VLTI",
        "ygdb": "VLTI", "yugioh": "VLTI", "yu-gi-oh": "VLTI", "konami": "VLTI",
        "ptcg": "VLTI", "pokemon": "VLTI", "pokemon-tcg": "VLTI",
        "experience": "EXPC", "experience-card": "EXPC", "experience-tcg": "EXPC", "expc": "EXPC", "tcg": "EXPC", "tcg-experience": "EXPC",
        // TBLT/GAME/UNIV are placeholders only in v1.0.
        "workshop": "WRKS", "workshops": "WRKS", "steam-workshop": "WRKS", "steam-workshops": "WRKS", "wrks": "WRKS"
    };
    var inactive = {
        "conversation": true, "conv": true, "maker": true, "makr": true,
        "game": true, "game-card": true,
        "universe": true, "univ": true
    };
    if (inactive[key]) throw new Error("[CinterForgeUCI][FATAL] inactive v1 saved-card type requested: " + String(category));
    if (!map[key]) throw new Error("[CinterForgeUCI][FATAL] unknown UCI category: " + String(category));
    return map[key];
}

Cinter.SourceSubfolderForCategory = function (category) {
    var key = String(category || "").trim().toLowerCase().replace(/_/g, "-").replace(/\s+/g, "-");
    if (key === "source-3d" || key === "src3" || key === "3d" || key === "model" || key === "models" || key === "mesh" || key === "meshes") return "3D";
    if (key === "source-audio" || key === "srca" || key === "audio" || key === "sound" || key === "sounds") return "Audio";
    if (key === "source-image" || key === "srci" || key === "image" || key === "images" || key === "picture" || key === "pictures" || key === "photo" || key === "photos" || key === "import" || key === "scan" || key === "scans") return "Images";
    if (key === "source-text" || key === "srct" || key === "text" || key === "txt" || key === "json" || key === "html" || key === "csv" || key === "markdown" || key === "md") return "Text";
    if (key === "source-video" || key === "srcv" || key === "video" || key === "videos" || key === "movie" || key === "movies") return "Video";
    if (key === "source-file" || key === "srcf" || key === "file" || key === "files" || key === "document" || key === "documents" || key === "binary" || key === "source" || key === "sources") return "Files";
    throw new Error("[CinterForgeUCI][FATAL] source card category must identify one of 3D, Audio, Images, Text, Video, Files. Got: " + String(category));
};

Cinter.SourceRegistryPublisherForGeneratedUCI = function (metadata) {
    metadata = metadata || {};
    var candidates = [
        metadata.source_registry_publisher,
        metadata.sourceRegistryPublisher,
        metadata.source_registry_pub_id,
        metadata.sourceRegistryPubID,
        metadata.registry_publisher,
        metadata.registryPublisher,
        metadata.identifire_publisher_code,
        metadata.publisher_code,
        metadata.registry_uci,
        metadata.source_registry_uci,
        metadata.identifire_registry_uci
    ];
    for (var i = 0; i < candidates.length; i++) {
        var raw = String(candidates[i] || "").trim();
        if (!raw) continue;
        if (raw.indexOf("#") >= 0 && raw.length >= 6) raw = raw.slice(0, 6);
        raw = raw.toUpperCase();
        if (/^[A-Z0-9]{6}$/.test(raw)) return raw;
    }
    return "";
};

Cinter.GenerateUCILocally = function (category, metadata) {
    var activePublisher = this.gPublisherCode || this.gMachineNameHashed;
    if (!activePublisher) throw new Error("[CinterForgeUCI][FATAL] Cannot generate UCI: missing publisher id");
    var publisher = this.EnsureSixCharacters(activePublisher);
    var typeCode = this.TypeCodeForCategory(category || "Control");
    /*
    Identifire saves local reconstructed registry cards as Vault Items (VLTI).
    The source registry publisher (WIZCST/POKEMN/KONAMI) is now the generated
    UCI identity segment so Vault family filters can use the filename alone.
    */
    var currentDate = new Date();
    var y = String(currentDate.getFullYear());
    var m = String(currentDate.getMonth() + 1).padStart(2, "0");
    var d = String(currentDate.getDate()).padStart(2, "0");
    var dateString = y + m + d;
    var identifier = "";
    if (typeCode.indexOf("SRC") === 0) {
        identifier = this.SourceSubfolderForCategory(category || "source");
    } else if (typeCode === "VLTI") {
        identifier = this.SourceRegistryPublisherForGeneratedUCI(metadata || {});
        if (!identifier) throw new Error("[CinterForgeUCI][FATAL] VLTI UCI requires source registry publisher; not using machine name");
    } else {
        identifier = this.SafeUCIIdentifier(this.gMachineName || "", 8);
    }
    var cardNumber = this.gCurrentNumber++;
    var uci = new UCI("");
    uci.initialize_from_generated_card(publisher, typeCode, dateString, identifier, cardNumber, "en");
    this.gCurrentControlCardUCI = uci;
    if (typeof this.SyncBodyCardAttributes === "function") {
        this.SyncBodyCardAttributes();
    }
    return uci;
}

/* TEMPORARY: local deck UCI generation until Pete reviews and determines the
 * final shared ownership and contract for deck/container identities. */
Cinter.GenerateDeckUCILocally = function (game, deckType, existingDecks, language) {
    var publisherByGame = { magic: "WIZCST", pokemon: "POKEMN", "yu-gi-oh!": "KONAMI", "yu-gi-oh": "KONAMI", yugioh: "KONAMI" };
    var normalizedGame = String(game || "magic").toLowerCase();
    var publisher = publisherByGame[normalizedGame] || "WIZCST";
    var userHash = String(this.gPublisherCode || this.gSteamIdHashed || this.gMachineNameHashed || "").trim();
    if (!userHash) throw new Error("[CinterForgeUCI][FATAL] Cannot generate deck UCI: missing hashed user id");
    userHash = userHash.slice(0, 6);
    var date = new Date();
    var dateString = date.getFullYear().toString() + String(date.getMonth() + 1).padStart(2, "0") + String(date.getDate()).padStart(2, "0");
    var prefix = publisher + String(deckType || "VDEK").toUpperCase() + dateString + userHash;
    var highest = 0;
    (existingDecks || []).forEach(function (deck) {
        var uci = String(deck && deck.manifest && deck.manifest.uci || "");
        var match = new RegExp("^" + prefix + "(\\d{3})", "i").exec(uci);
        if (match) highest = Math.max(highest, parseInt(match[1], 10) || 0);
    });
    return prefix + String(highest + 1).padStart(3, "0") + String(language || "EN").toUpperCase();
};

/* FUTURE: Binder identities should use BNDR rather than a deck family such as
 * VDEK/RDEK/HDEK, with the same publisher/date/user/sequence structure. */

Cinter.RequestNextControlCardUCI = function (category, templateName, metadata) {
    var self = this;
    var params = [];
    var categoryValue = category;
    var templateValue = templateName;
    if (category && typeof category === "object") {
        metadata = category;
        categoryValue = category.category || category.cardCategory || category.cf_card_type || category.cardType || category.kind || "";
        templateValue = category.template || category.template_name || category.templateName || templateValue || "";
    }
    if (categoryValue) params.push("category=" + encodeURIComponent(String(categoryValue)));
    if (templateValue) params.push("template=" + encodeURIComponent(String(templateValue)));
    var sourceRegistryPublisher = this.SourceRegistryPublisherForGeneratedUCI(metadata || {});
    if (sourceRegistryPublisher) params.push("source_registry_publisher=" + encodeURIComponent(sourceRegistryPublisher));
    var categoryQuery = params.length ? ("?" + params.join("&")) : "";
    return fetch(this.viewerServiceBase + "/nextControlCardUCI" + categoryQuery, {
        method: "GET",
        cache: "no-store"
    }).then(function (response) {
        return response.text().then(function (text) {
            var payload = null;
            try { payload = text ? JSON.parse(text) : null; } catch (_) { payload = null; }
            if (!response.ok) {
                var serverError = payload && payload.error ? payload.error : String(text || "").trim();
                throw new Error("nextControlCardUCI failed: " + response.status + (serverError ? (" - " + serverError) : ""));
            }
            return payload || {};
        });
    }).then(function (payload) {
        if (!payload || payload.ok === false || !payload.uci) {
            throw new Error(payload && payload.error ? payload.error : "Missing UCI payload");
        }
        self.gCurrentControlCardUCI = new UCI(payload.uci);
        if (payload.next_number != null) {
            self.gCurrentNumber = Number(payload.next_number);
        } else if (payload.current_number != null) {
            self.gCurrentNumber = Number(payload.current_number) + 1;
        }
        return self.gCurrentControlCardUCI;
    });
}

Cinter.GenerateUCI = function (category, templateName, metadata) {
    return this.RequestNextControlCardUCI(category, templateName, metadata);
}

/*
//Set the global UCI
*/
Cinter.SetUCI = function (uci_string) {
    if (this.gUCIMode == "generate") {
        this.SetCurrentUserCard(uci_string)
        // Need to update 
    } else {
        this.gCurrentRegistryUCI = new UCI(uci_string)
    }

}

Cinter.SetCurrentUserCard = function (uci_string) {
    this.gCurrentControlCardUCI = new UCI(uci_string)

}

Cinter.SetCurrentRegistryCard = function (uci_string) {
    this.gCurrentRegistryUCI = new UCI(uci_string)
}
/*
//Get the global UCI
*/
Cinter.GetCurrentUCI = function () {
    if (this.gUCIMode == "generate") {
        return this.gCurrentControlCardUCI
    } else {
        return this.gCurrentRegistryUCI
    }
}

Cinter.GetArtworkForCard = function () {

}




Cinter._safeCardCreateString = function (value) {
    return String(value == null ? "" : value).trim();
};

Cinter._encodeUserFilePath = function (path) {
    return String(path || "").split("/").map(function (segment) {
        if (!segment) return segment;
        if (segment === "user?") return segment;
        return encodeURIComponent(segment);
    }).join("/");
};

Cinter.ExtractRegistryCardUCIFromURLOrText = function (value) {
    var text = this._safeCardCreateString ? this._safeCardCreateString(value) : String(value || "").trim();
    if (!text) return "";

    /*
    Registry card QR codes must encode the UCI as a single path component.
    UCIs contain '#', so raw string concatenation creates a URL fragment that
    App Clips / universal-link routing will not deliver as part of the path.
    This helper accepts either a raw UCI or an already-built registry URL and
    always returns the decoded UCI token, including a fragment that may have
    been accidentally supplied as a raw '#...' suffix.
    */
    try {
        if (/^https?:\/\//i.test(text)) {
            var parsed = new URL(text);
            var parts = String(parsed.pathname || "").split("/").filter(Boolean);
            var idx = -1;
            for (var i = 0; i < parts.length; i++) {
                if (String(parts[i]).toLowerCase() === "cards") idx = i;
            }
            var token = idx >= 0 && idx + 1 < parts.length ? parts.slice(idx + 1).join("/") : (parts.length ? parts[parts.length - 1] : "");
            try { token = decodeURIComponent(token); } catch (_) { }
            if (parsed.hash && token.indexOf("#") < 0) token += "#" + String(parsed.hash || "").replace(/^#/, "");
            return String(token || "").replace(/\.(jpg|jpeg|png|webp)$/i, "").trim();
        }
    } catch (_) { }

    var marker = "/reg/cards/";
    var markerIndex = text.toLowerCase().indexOf(marker);
    if (markerIndex >= 0) text = text.substring(markerIndex + marker.length);
    text = text.split(/[?&]/)[0];
    try { text = decodeURIComponent(text); } catch (_) { }
    return String(text || "").replace(/\.(jpg|jpeg|png|webp)$/i, "").trim();
};

Cinter.BuildRegistryCardURL = function (uci, options) {
    options = options || {};
    var text = this.ExtractRegistryCardUCIFromURLOrText ? this.ExtractRegistryCardUCIFromURLOrText(uci) : String(uci || "").trim();
    if (!text) return "";
    var base = this._safeCardCreateString ? this._safeCardCreateString(options.base || options.baseUrl || "") : String(options.base || options.baseUrl || "").trim();
    if (!base) base = "https://ucreg.io";
    base = base.replace(/\/+$/, "");
    return base + "/reg/cards/" + encodeURIComponent(text);
};

Cinter.BuildRegistryCardJSONURL = function (uci, options) {
    options = options || {};
    var text = this.ExtractRegistryCardUCIFromURLOrText ? this.ExtractRegistryCardUCIFromURLOrText(uci) : String(uci || "").trim();
    if (!text) return "";
    var base = this._safeCardCreateString ? this._safeCardCreateString(options.jsonBase || options.base || options.baseUrl || "") : String(options.jsonBase || options.base || options.baseUrl || "").trim();
    if (!base) base = "https://json.ucreg.io";
    base = base.replace(/\/+$/, "");
    return base + "/uci/" + encodeURIComponent(text) + ".json";
};

Cinter.BuildRegistryCardQRCodeBlobAsync = function (uci, options) {
    options = options || {};
    var url = "";
    if (options.url) {
        url = String(options.url || "").trim();
        if (options.target === "json" || options.json === true || options.jsonUrl === true) url = this.BuildRegistryCardJSONURL(url, options);
        else url = /^https?:\/\//i.test(url) ? url : this.BuildRegistryCardURL(url, options);
    } else if (options.target === "json" || options.json === true || options.jsonUrl === true) {
        url = this.BuildRegistryCardJSONURL(uci, options);
    } else {
        url = this.BuildRegistryCardURL(uci, options);
    }
    if (!url || typeof this.CreateQRCodeBlobAsync !== "function") return Promise.resolve(null);
    try { console.log("[Registry QR] generating card QRCode", { url: url, target: (options.target || (options.json || options.jsonUrl ? "json" : "card")) }); } catch (_) { }
    return this.CreateQRCodeBlobAsync(url, { size: options.qrSize || options.size || 512, margin: options.margin });
};

Cinter.ParseGeneratedCardUci = function (value) {
    var text = this._safeCardCreateString(value);
    if (!text) return null;
    try { text = decodeURIComponent(text); } catch (_) { }
    text = text.split("/").pop();
    text = text.replace(/\.(jpg|jpeg)$/i, "");
    var m = /^([A-Za-z0-9]{6})([A-Za-z0-9]{4})([0-9]{8})([^#]+)#(.+)$/.exec(text);
    if (!m) return null;
    return {
        uci: text,
        publisher: m[1],
        type: m[2].toUpperCase(),
        date: m[3],
        file: text + ".jpg"
    };
};

Cinter.SafeSteamDisplayFolderLabel = function (value) {
    value = this._safeCardCreateString(value).replace(/[\\/:]/g, "_");
    value = value.replace(/[\u0000-\u001f\u007f]+/g, "_").replace(/\s+/g, " ").replace(/^[ ._]+|[ ._]+$/g, "");
    return value || "Unknown";
};

Cinter.GetSteamVisibleDisplayName = function () {
    return this._safeCardCreateString(this.gSteamDisplayName || this.gSteamName || this.gSteamUser || "");
};

// The UCI publisher is provenance. The current Collection owner is supplied
// by initialization, or (on existing native deployments) the current Steam
// session. Never use the selected Card's publisher to construct an owner path.
Cinter.IsCollectionOwnerFolder = function (folder) {
    return /^.+ \([A-Za-z0-9-]+\)$/.test(folder) && !/[\\/:\u0000-\u001f\u007f]/.test(folder);
};

Cinter.GetUserCardRootFolder = function () {
    var explicitOwner = this._safeCardCreateString(this.gCollectionOwnerFolder);
    if (explicitOwner) {
        if (!this.IsCollectionOwnerFolder(explicitOwner)) throw new Error("Invalid Collection owner folder");
        return explicitOwner;
    }
    var ownerId = this._safeCardCreateString(this.gSteamIdHashed || this.gMachineNameHashed);
    var displayName = this.GetSteamVisibleDisplayName();
    if (!/^[A-Za-z0-9]{6}$/.test(ownerId) || !displayName) return "";
    var label = this.SafeSteamDisplayFolderLabel(displayName);
    if (label.toLowerCase() === ownerId.toLowerCase()) return "";
    return label + " (" + ownerId + ")";
};

// Return an unencoded relative Card URL. Use the exact folder returned by
// the storage service when present, including a previous local display name.
// An inconsistent folder is an error; do not guess a replacement path.
Cinter.ResolveCollectionCardPath = function (filename, returnedFolder) {
    var raw = this._safeCardCreateString(filename);
    if (!raw || /[\\/\u0000-\u001f\u007f]/.test(raw)) return "";
    if (!/\.jpe?g$/i.test(raw)) raw += ".jpg";
    var parsed;
    try {
        parsed = new UCI(raw);
    } catch (error) {
        console.error("Invalid Collection Card UCI:", error.message);
        return "";
    }
    if (!parsed.is_generated_card_uci && !parsed.is_source_registry_uci) return "";
    var group = parsed.getStorageFolder();
    var folder = this._safeCardCreateString(returnedFolder);
    var owner;
    if (folder) {
        var parts = folder.replace(/^Cards\//i, "").split("/");
        if (parts.length !== 3 || !this.IsCollectionOwnerFolder(parts[0]) ||
            parts[1] !== parsed.type_code || parts[2] !== group) {
            console.error("Collection Card folder does not match the storage contract:", folder, raw);
            return "";
        }
        owner = parts[0];
    } else {
        owner = this.GetUserCardRootFolder();
    }
    if (!owner) return "";
    return ["user?/Cards", owner, parsed.type_code, group, raw].join("/");
};

Cinter.BuildCardFileUrlFromEntry = function (entry) {
    entry = entry || {};
    var direct = this._safeCardCreateString(entry.card_url || entry.image_url || entry.imageUrl || entry.url || entry.src);
    if (direct) return direct;
    var base = this.GetViewerServiceBase ? this.GetViewerServiceBase() : this.viewerServiceBase;
    if (!base) return "";
    var filename = this._safeCardCreateString(entry.file || entry.name || entry.uci);
    var explicitUci = this._safeCardCreateString(entry.uci);
    if (explicitUci) {
        // Some entries use name as a human-readable caption. Preserve a real
        // filename (including .jpeg), but never discard the explicit identity.
        var supplied;
        var expected;
        try { expected = new UCI(explicitUci); }
        catch (error) { console.error("Invalid Collection Card identity:", error.message); return ""; }
        try { supplied = new UCI(filename); }
        catch (error) { supplied = null; }
        if (!expected.is_generated_card_uci && !expected.is_source_registry_uci) return "";
        if (!supplied || (!supplied.is_generated_card_uci && !supplied.is_source_registry_uci)) {
            filename = expected.getCardUCIString() + ".jpg";
        } else if (supplied.getCardUCIString() !== expected.getCardUCIString()) {
            console.error("Collection Card filename and UCI disagree:", filename, explicitUci);
            return "";
        }
    }
    var relative = this.ResolveCollectionCardPath(filename, entry.folder);
    if (!relative) return "";
    return String(base).replace(/\/+$/, "") + "/" + this._encodeUserFilePath(relative);
};

Cinter.FetchCardBlobFromEntryAsync = async function (entry) {
    var url = this.BuildCardFileUrlFromEntry(entry);
    if (!url) throw new Error("Missing card image URL for new card creation.");

    var response = await fetch(url + (url.indexOf("?") >= 0 ? "&" : "?") + "_=" + Date.now(), { cache: "no-store" });
    if (!response || !response.ok) {
        throw new Error("Card image fetch failed: " + (response ? response.status : "no response"));
    }

    var blob = await response.blob();
    if (!(blob instanceof Blob) || !blob.size) {
        throw new Error("Card image fetch returned no bytes.");
    }
    return blob;
};



Cinter.BlobToDataUrlAsync = function (blob) {
    return new Promise(function (resolve, reject) {
        if (!(blob instanceof Blob)) {
            reject(new Error("BlobToDataUrlAsync requires a Blob."));
            return;
        }
        var reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result || "")); };
        reader.onerror = function () { reject(reader.error || new Error("BlobToDataUrlAsync failed.")); };
        reader.readAsDataURL(blob);
    });
};

Cinter.DataUrlToBlob = function (dataUrl) {
    return dataUrlToBlob(dataUrl);
};

Cinter.BlobToImageElementAsync = function (blob) {
    return new Promise(function (resolve, reject) {
        if (!(blob instanceof Blob) || !blob.size) {
            reject(new Error("BlobToImageElementAsync requires a non-empty Blob."));
            return;
        }

        var url = URL.createObjectURL(blob);
        var img = new Image();
        img.onload = function () {
            try { URL.revokeObjectURL(url); } catch (_) { }
            resolve(img);
        };
        img.onerror = function () {
            try { URL.revokeObjectURL(url); } catch (_) { }
            reject(new Error("BlobToImageElementAsync failed to load image."));
        };
        img.src = url;
    });
};

Cinter.CreateHiddenRenderCanvas = function (options) {
    options = options || {};
    var canvas = document.createElement("canvas");
    canvas.width = Number(options.width || 1024) || 1024;
    canvas.height = Number(options.height || 1463) || 1463;
    canvas.setAttribute("data-cinterforge-offscreen-render", "true");
    canvas.style.position = "fixed";
    canvas.style.left = "-10000px";
    canvas.style.top = "-10000px";
    canvas.style.width = String(canvas.width) + "px";
    canvas.style.height = String(canvas.height) + "px";
    canvas.style.opacity = "0";
    canvas.style.pointerEvents = "none";
    document.body.appendChild(canvas);
    return canvas;
};

Cinter.CreateQRCodeBlobAsync = function (text, options) {
    options = options || {};
    text = String(text || "").trim();
    if (!text) {
        console.warn("[Workshop QR] no QR text supplied");
        return Promise.resolve(null);
    }

    var size = Number(options.size || 512) || 512;
    var margin = Number(options.margin || 0) || 0;

    console.log("[Workshop QR] generating QRCode", { text: text, size: size, margin: margin });

    return new Promise(function (resolve) {
        var host = null;
        var finished = false;

        function cleanup() {
            try {
                if (host && host.parentNode) host.parentNode.removeChild(host);
            } catch (_) { }
        }

        function finish(blob, reason) {
            if (finished) return;
            finished = true;
            if (blob && blob.size) {
                console.log("[Workshop QR] generated QR blob", { bytes: blob.size, reason: reason || "ok" });
            } else {
                console.warn("[Workshop QR] failed to generate QR blob", { reason: reason || "unknown" });
            }
            cleanup();
            resolve(blob && blob.size ? blob : null);
        }

        function paintFromSource(sourceCanvas, sourceImg) {
            try {
                var canvas = document.createElement("canvas");
                canvas.width = size + margin * 2;
                canvas.height = size + margin * 2;
                var ctx = canvas.getContext("2d");
                if (!ctx) {
                    finish(null, "no-canvas-context");
                    return;
                }
                ctx.fillStyle = "#fff";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                if (sourceCanvas) {
                    ctx.drawImage(sourceCanvas, margin, margin, size, size);
                } else if (sourceImg && sourceImg.complete) {
                    ctx.drawImage(sourceImg, margin, margin, size, size);
                } else {
                    finish(null, "no-ready-qrcode-source");
                    return;
                }
                canvas.toBlob(function (blob) {
                    finish(blob, "toBlob");
                }, "image/png");
            } catch (e) {
                console.warn("[Workshop QR] paint failed", e);
                finish(null, "paint-exception");
            }
        }

        function tryReadSource(tries) {
            tries = Number(tries || 0);
            try {
                var sourceCanvas = host ? host.querySelector("canvas") : null;
                var sourceImg = host ? host.querySelector("img") : null;
                if (sourceCanvas) {
                    paintFromSource(sourceCanvas, null);
                    return;
                }
                if (sourceImg) {
                    if (sourceImg.complete) {
                        paintFromSource(null, sourceImg);
                        return;
                    }
                    sourceImg.onload = function () { paintFromSource(null, sourceImg); };
                    sourceImg.onerror = function () { finish(null, "qrcode-img-error"); };
                    return;
                }
                if (tries < 20) {
                    setTimeout(function () { tryReadSource(tries + 1); }, 25);
                    return;
                }
                finish(null, "qrcode-source-not-created");
            } catch (e) {
                console.warn("[Workshop QR] source read failed", e);
                finish(null, "source-read-exception");
            }
        }

        try {
            host = document.createElement("div");
            host.style.position = "fixed";
            host.style.left = "-10000px";
            host.style.top = "-10000px";
            host.style.width = size + "px";
            host.style.height = size + "px";
            host.style.pointerEvents = "none";
            host.setAttribute("data-cinterforge-offscreen-qr", "true");
            document.body.appendChild(host);

            if (typeof QRCode !== "function") {
                finish(null, "QRCode-constructor-missing");
                return;
            }

            var correctLevel = (QRCode.CorrectLevel && QRCode.CorrectLevel.L) || undefined;
            var requestedTypeNumber = Number(options.typeNumber || 0) || 0;
            var typeCandidates = [];
            if (requestedTypeNumber > 0) {
                typeCandidates.push(requestedTypeNumber);
            } else {
                // Use the smallest QR version that can hold the Workshop URL.
                // Version 10 was unnecessarily dense for normal Steam Workshop URLs.
                for (var tn = 4; tn <= 10; tn++) typeCandidates.push(tn);
            }

            var constructed = false;
            var lastError = null;
            for (var ti = 0; ti < typeCandidates.length; ti++) {
                var typeNumber = typeCandidates[ti];
                try {
                    host.innerHTML = "";
                    console.log("[Workshop QR] constructing QRCode", {
                        textLength: text.length,
                        size: size,
                        typeNumber: typeNumber,
                        correctLevel: "L"
                    });

                    new QRCode(host, {
                        text: text,
                        width: size,
                        height: size,
                        typeNumber: typeNumber,
                        correctLevel: correctLevel
                    });

                    console.log("[Workshop QR] QRCode constructed", { typeNumber: typeNumber, correctLevel: "L" });
                    constructed = true;
                    break;
                } catch (candidateError) {
                    lastError = candidateError;
                    console.warn("[Workshop QR] QRCode candidate failed", { typeNumber: typeNumber, error: candidateError && candidateError.message ? candidateError.message : String(candidateError) });
                }
            }

            if (!constructed) {
                throw lastError || new Error("QRCode construction failed for all type candidates");
            }

            tryReadSource(0);
        } catch (e) {
            console.warn("[Workshop QR] QRCode construction failed", e);
            finish(null, "constructor-exception");
        }
    });
};

Cinter.RenderCardWithTemplateAsync = async function (options) {
    options = options || {};
    var templateName = this._safeCardCreateString(options.templateName || options.template_name || "");
    var artworkBlob = options.artworkBlob || options.cardBlob || options.imageBlob || null;
    var allowNoArtworkBlob = !!(options.allowNoArtworkBlob || options.templateOnlyRender || options.noArtworkRequired);
    if (!templateName) throw new Error("RenderCardWithTemplateAsync requires templateName.");
    if (!(artworkBlob instanceof Blob) || !artworkBlob.size) {
        if (!allowNoArtworkBlob) throw new Error("RenderCardWithTemplateAsync requires artworkBlob.");
        // Pack/DLC container cards can be rendered from a self-contained PSD/template
        // without an external artwork payload.  Cinter3D still expects an artwork URL
        // during Load(), so provide a transparent image only as a renderer shim.
        var transparentPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";
        var transparentBytes = Uint8Array.from(atob(transparentPngBase64), function (c) { return c.charCodeAt(0); });
        artworkBlob = new Blob([transparentBytes], { type: "image/png" });
    }
    if (typeof Cinter3D !== "function") throw new Error("RenderCardWithTemplateAsync requires Cinter3D.");

    var canvas = null;
    var artworkUrl = "";
    var viewer = null;
    try {
        // Use the canonical SVG package reader before creating the offscreen
        // viewer. The legacy Cinter3D JSON package lookup cannot load SVG-only
        // CONV Cards and must not execute script bytes from a portable Card.
        var templateURL = options.templateSource || options.templateBundle || options.templateURL || ("template-card://" + templateName);
        if (typeof templateURL === "string" && templateURL.indexOf("template-card://") === 0) {
            templateURL = await this.LoadTemplateCardBundle(templateURL.substring("template-card://".length));
        }
        if (templateURL && typeof templateURL === "object" && templateURL.svgSource) {
            await this.EnsureTemplateHostPluginLoaded(templateName);
        }
        canvas = this.CreateHiddenRenderCanvas({ width: options.width || 1024, height: options.height || 1463 });
        artworkUrl = URL.createObjectURL(artworkBlob);
        viewer = new Cinter3D(this);
        var gltfURL = "./Assets/3D/Card/Card.gltf";
        var binURL = "./Assets/3D/Card/card.bin";
        // Automation may already have decoded the template-card payload from the
        // source card.  Pass that bundle straight to Cinter3D so rendering uses the
        // embedded template JSON/assets instead of resolving loose layer files.
        await new Promise(function (resolve, reject) {
            var done = false;
            var timer = setTimeout(function () {
                if (done) return;
                done = true;
                reject(new Error("Timed out initializing offscreen card renderer."));
            }, Number(options.timeoutMs || 15000) || 15000);
            try {
                viewer.initialize(canvas, gltfURL, binURL, templateName, function () {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    resolve(true);
                });
            } catch (e) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                reject(e);
            }
        });

        var renderBindings = options.renderBindings || options.bindings || null;
        if (renderBindings && typeof renderBindings === "object") {
            // Property resolution during compositing may be called through the
            // compositor object rather than the Cinter3D viewer, so keep the
            // template/plugin identity with the render binding packet itself.
            if (!renderBindings.templateName) renderBindings.templateName = templateName;
            if (!renderBindings.template_name) renderBindings.template_name = templateName;
            if (!renderBindings.pluginName) renderBindings.pluginName = templateName;
            this._activeTemplateRenderBindings = renderBindings;

            // Offscreen automation rendering preloads template layer images during
            // viewer.Load(), before plugin.Render() receives renderBindings.  The
            // compositor cannot reach into a card payload during that preload, so
            // copy caller-supplied data-URL assets into the template source bundle
            // before Load().  This keeps /automation/stage-template-assets as the
            // only bridge between embedded card assets and browser compositing and
            // prevents stale loose /layers/*.png fetches from driving the render.
            try {
                var bindingAssets = renderBindings.assetMap || renderBindings.asset_map || null;
                var exactPackSidecar = !!(renderBindings.__skipTemplateAssetPreloadMerge || renderBindings.__packExactSidecar);
                if (bindingAssets && typeof bindingAssets === "object" && templateURL && typeof templateURL === "object") {
                    var targetAssets = templateURL.assets || templateURL.assetMap || templateURL.asset_map || {};
                    templateURL.assets = targetAssets;
                    templateURL.assetMap = targetAssets;
                    templateURL.asset_map = targetAssets;
                    var addedBindingAssets = 0;
                    var overriddenBindingAssets = 0;
                    Object.keys(bindingAssets).forEach(function (assetKey) {
                        var value = bindingAssets[assetKey];
                        if (!assetKey || !value) return;

                        // Automation bindings are intentional layer overrides.  Template
                        // payloads already contain placeholder layer rasters for slots such
                        // as "0008 Artwork-Framed (artwork).png"; preserving those values
                        // blocks the real DLC artwork even though the text bindings render.
                        // Always let the explicit binding asset win, and log the collision so
                        // missing artwork cannot fail silently again.
                        if (Object.prototype.hasOwnProperty.call(targetAssets, assetKey)) {
                            if (targetAssets[assetKey] !== value) {
                                overriddenBindingAssets += 1;
                                try {
                                    console.log("[RenderCardWithTemplateAsync] overriding template asset from automation binding", {
                                        template: templateName,
                                        layer: assetKey
                                    });
                                } catch (_) { }
                            }
                        } else {
                            addedBindingAssets += 1;
                        }
                        targetAssets[assetKey] = value;
                    });
                    try {
                        console.log("[RenderCardWithTemplateAsync] preload asset map merged", {
                            template: templateName,
                            exactPackSidecar: exactPackSidecar,
                            bindingAssets: Object.keys(bindingAssets).length,
                            templateAssets: Object.keys(targetAssets).length,
                            addedBindingAssets: addedBindingAssets,
                            overriddenBindingAssets: overriddenBindingAssets
                        });
                    } catch (_) { }
                } else if (exactPackSidecar) {
                    try {
                        console.warn("[RenderCardWithTemplateAsync] exact Pack sidecar had no preload asset map to merge", {
                            template: templateName
                        });
                    } catch (_) { }
                }
            } catch (mergeError) {
                console.warn("[RenderCardWithTemplateAsync] preload asset map merge failed", mergeError);
            }
        }

        var artworkImage = await new Promise(function (resolve, reject) {
            var done = false;
            var timer = setTimeout(function () {
                if (done) return;
                done = true;
                reject(new Error("Timed out loading offscreen card artwork."));
            }, Number(options.timeoutMs || 15000) || 15000);
            try {
                viewer.Load(templateURL, artworkUrl, function (loadedArtwork) {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    resolve(loadedArtwork);
                });
            } catch (e) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                reject(e);
            }
        });

        var rendered = await new Promise(function (resolve, reject) {
            var done = false;
            var timer = setTimeout(function () {
                if (done) return;
                done = true;
                reject(new Error("Timed out rendering offscreen card."));
            }, Number(options.timeoutMs || 15000) || 15000);
            try {
                viewer.Render("card", artworkImage, renderBindings || null, function (jpegData) {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    if (typeof jpegData === "string" && jpegData.indexOf("data:image/") === 0) {
                        resolve(jpegData);
                    } else if (jpegData instanceof Blob && jpegData.size) {
                        resolve(jpegData);
                    } else {
                        reject(new Error("Offscreen card renderer returned no JPEG."));
                    }
                });
            } catch (e) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                reject(e);
            }
        });

        if (renderBindings && this._activeTemplateRenderBindings === renderBindings) {
            this._activeTemplateRenderBindings = null;
        }

        return rendered;
    } finally {
        try { if (this._activeTemplateRenderBindings) this._activeTemplateRenderBindings = null; } catch (_) { }
        // RenderCardWithTemplateAsync creates a throwaway hidden Cinter3D/Babylon
        // viewer for each offscreen card render.  Dispose that viewer before
        // removing the canvas so a 50-card automation run does not exhaust the
        // browser's WebGL context limit.
        try {
            if (viewer) {
                if (viewer.scene && typeof viewer.scene.dispose === "function") viewer.scene.dispose();
                if (viewer.engine && typeof viewer.engine.dispose === "function") viewer.engine.dispose();
            }
        } catch (disposeError) {
            console.warn("RenderCardWithTemplateAsync viewer dispose failed", disposeError);
        }
        try { if (artworkUrl) URL.revokeObjectURL(artworkUrl); } catch (_) { }
        try { if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas); } catch (_) { }
    }
};

Cinter.BuildCardAssetFromEntryAsync = async function (entry, options) {
    entry = entry || {};
    options = options || {};

    var blob = options.blob instanceof Blob ? options.blob : await this.FetchCardBlobFromEntryAsync(entry);
    if (!(blob instanceof Blob) || !blob.size) {
        throw new Error("Card asset fetch returned no bytes.");
    }

    var fileName = this._safeCardCreateString(
        options.fileName ||
        entry.file ||
        entry.name ||
        entry.uci ||
        ("source_card_" + Date.now() + ".jpg")
    );
    if (!/\.[a-z0-9]+$/i.test(fileName)) fileName += ".jpg";

    var safePathName = fileName.replace(/[\\/:*?"<>|]+/g, "_");
    var assetPath = this._safeCardCreateString(options.path || ("workshop/original_cards/" + safePathName));

    return {
        id: this._safeCardCreateString(options.id || entry.uci || assetPath),
        name: fileName,
        path: assetPath,
        role: this._safeCardCreateString(options.role || "workshop-source-card"),
        kind: this._safeCardCreateString(options.kind || "card"),
        mime: this._safeCardCreateString(options.mime || blob.type || "image/jpeg"),
        blob: blob,
        metadata: Object.assign({}, options.metadata || {}, {
            uci: this._safeCardCreateString(entry.uci),
            folder: this._safeCardCreateString(entry.folder),
            file: this._safeCardCreateString(entry.file),
            base: this._safeCardCreateString(entry.base),
            imageUrl: this._safeCardCreateString(entry.imageUrl || entry.url || entry.src)
        })
    };
};

Cinter.CreateCardFromImageAndMetadataAsync = async function (options) {
    options = options || {};

    var metadata = Object.assign({}, options.metadata || {});
    var sourceEntry = options.sourceEntry || options.entry || null;
    var cardBlob = options.cardBlob || options.imageBlob || null;

    if (!(cardBlob instanceof Blob)) {
        if (!sourceEntry) throw new Error("CreateCardFromImageAndMetadataAsync requires a sourceEntry or cardBlob.");
        cardBlob = await this.FetchCardBlobFromEntryAsync(sourceEntry);
    }

    var cardAssets = [];
    if (Array.isArray(metadata.card_assets)) cardAssets = cardAssets.concat(metadata.card_assets);
    if (Array.isArray(metadata.cardAssets)) cardAssets = cardAssets.concat(metadata.cardAssets);
    if (Array.isArray(options.cardAssets)) cardAssets = cardAssets.concat(options.cardAssets);
    if (Array.isArray(options.card_assets)) cardAssets = cardAssets.concat(options.card_assets);

    if (options.embedSourceCardsAsAssets === true || options.embedSourceCardAsAsset === true) {
        var payloadEntries = Array.isArray(options.payloadEntries) ? options.payloadEntries : (sourceEntry ? [sourceEntry] : []);
        var seenAssetKeys = {};
        for (var pei = 0; pei < payloadEntries.length; pei++) {
            var payloadEntry = payloadEntries[pei] || {};
            var key = this._safeCardCreateString(payloadEntry.uci || ((payloadEntry.folder || "") + "/" + (payloadEntry.file || payloadEntry.name || "")));
            if (key && seenAssetKeys[key]) continue;
            if (key) seenAssetKeys[key] = true;

            var reusePrimaryBlob = false;
            if (sourceEntry && payloadEntry && cardBlob instanceof Blob) {
                var sourceKey = this._safeCardCreateString(sourceEntry.uci || ((sourceEntry.folder || "") + "/" + (sourceEntry.file || sourceEntry.name || "")));
                reusePrimaryBlob = key && sourceKey && key === sourceKey;
            }

            cardAssets.push(await this.BuildCardAssetFromEntryAsync(payloadEntry, {
                blob: reusePrimaryBlob ? cardBlob : null,
                role: "workshop-source-card",
                kind: "card",
                path: "workshop/original_cards/" + String(payloadEntry.file || payloadEntry.name || payloadEntry.uci || ("source_card_" + pei + ".jpg")).replace(/[\/:*?"<>|]+/g, "_"),
                metadata: {
                    sourceIndex: String(pei),
                    embeddedFor: this._safeCardCreateString(options.embeddedFor || "steam_workshop")
                }
            }));
        }
    }

    var qrText = this._safeCardCreateString(
        options.qrText ||
        metadata.qr_text ||
        metadata.qrText ||
        metadata.workshop_page_url ||
        metadata.workshop_url ||
        metadata.workshopPageUrl ||
        ""
    );
    var qrImageElement = null;
    if (qrText) {
        var qrBlob = await this.CreateQRCodeBlobAsync(qrText, { size: options.qrSize || 512 });
        console.log("[Workshop QR] CreateCard QR blob result", { hasBlob: qrBlob instanceof Blob, bytes: qrBlob && qrBlob.size ? qrBlob.size : 0, text: qrText });
        if (qrBlob instanceof Blob && qrBlob.size) {
            cardAssets.push({
                id: "workshop_qr_code",
                name: "workshop_qr_code.png",
                path: "workshop/qr_code.png",
                role: "workshop-qr-code",
                kind: "image",
                mime: "image/png",
                blob: qrBlob,
                metadata: { text: qrText }
            });
            metadata.qr_text = qrText;
            metadata.qr_code_asset = "workshop/qr_code.png";
            try {
                qrImageElement = await this.BlobToImageElementAsync(qrBlob);
                console.log("[Workshop QR] QR image element ready", { width: qrImageElement && qrImageElement.width, height: qrImageElement && qrImageElement.height });
            } catch (e) {
                console.warn("CreateCardFromImageAndMetadataAsync could not load QRCode image for render.", e);
            }
        }
    }

    if (cardAssets.length) {
        metadata.card_assets = cardAssets;
        metadata.cardAssets = cardAssets;
    }

    /*
    Collection/Identifire card creation does not have Forge's Progress image state.
    The source image blob is the artwork for the new card, so send it explicitly
    as art_original.  Otherwise the backend waits for Progress/Images/current_image_original.jpg.
    */
    if (!(metadata.art_original instanceof Blob) && cardBlob instanceof Blob) {
        metadata.art_original = cardBlob;
    }
    if (!(metadata.source_image instanceof Blob) && cardBlob instanceof Blob) {
        metadata.source_image = cardBlob;
    }

    var category = this._safeCardCreateString(options.cardCategory || options.card_category || metadata.cardCategory || metadata.card_category || "Control");
    metadata.save_intent = this._safeCardCreateString(options.saveIntent || metadata.save_intent || "new-card");
    metadata.card_category = category;
    metadata.cardCategory = category;

    // Normalize the generated UCI category immediately from the final template
    // and metadata contract.  This prevents stale generated_card_category values
    // from a previously selected card from allocating the wrong UCI family.
    try {
        var normalizedGeneratedCategory = this.NormalizeGeneratedCardCategoryForSave(category, metadata);
        if (normalizedGeneratedCategory) {
            metadata.generated_card_category = normalizedGeneratedCategory;
            metadata.generatedCardCategory = normalizedGeneratedCategory;
        }
    } catch (e) {
        console.warn('[CinterForgeUCI] generated category normalization failed; using explicit category', { category: category, template: metadata.template_name || metadata.template || '', error: e });
    }

    /*
    Product v1.0: Steam Workshop cards are generated cards with type WRKS.
    Physical storage is UCI-derived; these metadata fields keep the category
    explicit for backend validation and panel display.
    */
    if (category.toLowerCase().replace(/_/g, "-").replace(/\s+/g, "-") === "steam-workshop" || category.toUpperCase() === "WRKS") {
        metadata.card_section = "WRKS";
        metadata.cardSection = "WRKS";
        metadata.card_folder = "WRKS";
        metadata.cardFolder = "WRKS";
    }

    var upperCategory = String(category || "").trim().toUpperCase();
    var explicitRegistryType = String(metadata.identifire_uci_type_code || metadata.registry_type_code || metadata.uci_type_code || "").trim().toUpperCase();
    var registryType = /^(SCRY|PTCG|YGDB)$/.test(upperCategory) ? upperCategory : (/^(SCRY|PTCG|YGDB)$/.test(explicitRegistryType) ? explicitRegistryType : "");
    if (registryType) {
        // Identified registry cards are local Vault Items.  The source registry
        // family remains metadata; storage/Collection section is VLTI.
        metadata.card_section = "VLTI";
        metadata.cardSection = "VLTI";
        metadata.card_folder = "VLTI";
        metadata.cardFolder = "VLTI";
        metadata.collection_card_type = metadata.collection_card_type || ("registry-" + registryType.toLowerCase());
        metadata.card_session_type = metadata.card_session_type || metadata.collection_card_type;
    }

    if (!metadata.card_title && !metadata.title) {
        metadata.card_title = this._safeCardCreateString(options.title || (sourceEntry && (sourceEntry.base || sourceEntry.uci || sourceEntry.file)) || "New Card");
        metadata.title = metadata.card_title;
    } else if (!metadata.card_title) {
        metadata.card_title = metadata.title;
    } else if (!metadata.title) {
        metadata.title = metadata.card_title;
    }

    if (!metadata.template_name && options.templateName) metadata.template_name = this._safeCardCreateString(options.templateName);
    if (!metadata.template && metadata.template_name) metadata.template = metadata.template_name;
    if (!metadata.template_id && metadata.template_name) metadata.template_id = metadata.template_name;
    if (!metadata.templateId && metadata.template_name) metadata.templateId = metadata.template_name;

    if (!metadata.source_uci && sourceEntry && sourceEntry.uci) metadata.source_uci = this._safeCardCreateString(sourceEntry.uci);
    if (!metadata.source_image_uri && sourceEntry && sourceEntry.folder && sourceEntry.file) {
        metadata.source_image_uri = String(sourceEntry.folder).replace(/\\/g, "/").replace(/^\/+/, "") + "/" + sourceEntry.file;
    }

    if (!metadata.machine_name && this.gMachineName) metadata.machine_name = this.gMachineName;
    if (!metadata.steam_name && (this.gSteamDisplayName || this.gSteamName || this.gSteamUser)) metadata.steam_name = this.gSteamDisplayName || this.gSteamName || this.gSteamUser;
    if (!metadata.powered_by) metadata.powered_by = "Powered by CinterForge";

    var prepared = await this.PrepareSaveRequest(metadata);

    var renderedCard = cardBlob;
    var templateForRender = this._safeCardCreateString(options.templateName || prepared.template_name || prepared.template || "");
    if (options.renderTemplate !== false && templateForRender) {
        try {
            var renderBindings = {
                metadata: prepared,
                allowArtworkFallback: true,
                artworkFitMode: options.artworkFitMode || "stretch",
                artworkFillStyle: options.artworkFillStyle || prepared.artwork_fill_style || prepared.artworkFillStyle || "",
                artworkTargetAspect: options.artworkTargetAspect || options.artworkCanonicalAspect || prepared.artwork_target_aspect || prepared.artworkTargetAspect || 0
            };
            if (qrImageElement) {
                renderBindings.assetMap = {
                    QRCode: qrImageElement
                };
                console.log("[Workshop QR] render binding prepared", { layer: "QRCode", width: qrImageElement.width, height: qrImageElement.height, allowArtworkFallback: true });
            }

            renderedCard = await this.RenderCardWithTemplateAsync({
                templateName: templateForRender,
                artworkBlob: cardBlob,
                metadata: prepared,
                renderBindings: renderBindings,
                timeoutMs: options.renderTimeoutMs || 15000
            });
        } catch (renderError) {
            console.warn("CreateCardFromImageAndMetadataAsync template render failed; saving artwork image fallback.", renderError);
            if (options.requireRenderedTemplate === true) throw renderError;
            renderedCard = cardBlob;
        }
    }

    var savedPath = await this.SaveCardWithMetadataAsync(prepared, renderedCard);
    return {
        ok: true,
        savedPath: savedPath,
        uci: prepared.uci || "",
        metadata: prepared
    };
};

Cinter.SaveCardWithMetadataAsync = function (controlCard, jpeg_data) {
    return new Promise((resolve, reject) => {
        this.SaveCardWithMetadata(controlCard, jpeg_data, (resp) => {
            resolve(resp);
        }, reject);
    });
};

Cinter.NormalizeSaveIntent = function (saveData) {
    var intent = "";
    if (saveData && saveData["save_intent"] != null) {
        intent = String(saveData["save_intent"]).trim().toLowerCase();
    }
    if (intent === "new" || intent === "new_card" || intent === "fork") {
        return "new-card";
    }
    if (intent === "overwrite" || intent === "update" || intent === "replace") {
        return "overwrite";
    }
    return intent || "auto";
};


Cinter.NormalizeGeneratedCardCategoryForSave = function (category, saveData) {
    saveData = saveData || {};
    var raw = String(category || "").trim();
    var key = raw.toLowerCase().replace(/_/g, "-").replace(/\s+/g, "-");
    var templateName = String(
        saveData.template_name ||
        saveData.template ||
        saveData.template_id ||
        saveData.templateId ||
        ""
    ).trim();
    var templateUpper = templateName.toUpperCase();

    function normalizeKey(value) {
        return String(value || "").trim().toLowerCase().replace(/_/g, "-").replace(/\s+/g, "-");
    }

    function sourceCategoryFromTemplate() {
        // SOURCE-Timestamp is the SRCI/image source-card template. Future source
        // templates can still pass an explicit source-* category and win below.
        if (templateUpper === "SOURCE-TIMESTAMP" || templateUpper.indexOf("SOURCE-TIMESTAMP-") === 0 || templateUpper.indexOf("SOURCE-IMAGE") === 0 || templateUpper.indexOf("IMPORT-") === 0) return "source-image";
        return "";
    }

    function registryCategoryFromTemplate() {
        if (templateUpper.indexOf("UCREG-MAGIC") === 0 || templateUpper.indexOf("UCREG-SCRY") === 0 || templateUpper.indexOf("SCRY-") === 0 || templateUpper.indexOf("SCRY_") === 0) return "vault-item";
        if (templateUpper.indexOf("UCREG-POKEMON") === 0 || templateUpper.indexOf("UCREG-PTCG") === 0 || templateUpper.indexOf("PTCG-") === 0 || templateUpper.indexOf("PTCG_") === 0) return "vault-item";
        if (templateUpper.indexOf("UCREG-YUGIOH") === 0 || templateUpper.indexOf("UCREG-YGDB") === 0 || templateUpper.indexOf("YGDB-") === 0 || templateUpper.indexOf("YGDB_") === 0) return "vault-item";
        return "";
    }

    function generatedCategoryFromTemplate() {
        if (templateUpper.indexOf("EXPERIENCE-TCG") === 0 || templateUpper.indexOf("EXPC-") === 0 || templateUpper === "EXPC") return "experience";
        if (templateUpper.indexOf("CRAFTMASTER-SKIN") === 0) return "craftmaster-skin";
        if (templateUpper.indexOf("CRAFTMASTER-WORLD") === 0) return "craftmaster-world";
        return "";
    }

    function isSourceKey(k) {
        return /^(source-3d|src3|3d|model|models|mesh|meshes|source-audio|srca|audio|sound|sounds|source-image|srci|image|images|picture|pictures|photo|photos|import|scan|scans|source-text|srct|text|txt|json|html|csv|markdown|md|source-video|srcv|video|videos|movie|movies|source-file|srcf|file|files|document|documents|binary|source|sources)$/.test(k);
    }

    var explicitCardCategory = String(saveData.card_category || saveData.cardCategory || "").trim();
    var explicitCardKey = normalizeKey(explicitCardCategory);
    var sourceTemplateCategory = sourceCategoryFromTemplate();
    var registryTemplateCategory = registryCategoryFromTemplate();

    /*
    Template/category consistency wins over stale generated_card_category.

    This is the bug that produced:
        template='SOURCE-Timestamp' category='experience' -> EXPC UCI
    A SOURCE-Timestamp save is an SRCI source card no matter what stale
    generated_card_category leaked in from the previously selected card.
    */
    // Template identity beats stale generated_card_category/current-card state.
    // This keeps SOURCE-Timestamp -> SRCI even if an EXPC/CTRL card was selected
    // immediately before Identifire saved the source card.
    if (sourceTemplateCategory) return sourceTemplateCategory;
    if (isSourceKey(explicitCardKey)) return explicitCardCategory || raw || "source-image";

    var registryType = String(
        saveData.registry_type_code ||
        saveData.identifire_uci_type_code ||
        saveData.registry_card_family ||
        saveData.source_registry_type_code ||
        saveData.card_section ||
        saveData.cardSection ||
        ""
    ).trim().toUpperCase();

    var generatedTemplateCategory = generatedCategoryFromTemplate();
    if (generatedTemplateCategory) return generatedTemplateCategory;

    if (registryTemplateCategory) return registryTemplateCategory;
    if (/^(SCRY|PTCG|YGDB)$/.test(registryType)) return "vault-item";
    if (/^(SCRY|PTCG|YGDB)$/.test(raw.toUpperCase())) return "vault-item";
    if (/^(scry|scryfall|magic|wizcst)$/.test(key)) return "vault-item";
    if (/^(ptcg|pokemon|pokemon-tcg)$/.test(key)) return "vault-item";
    if (/^(ygdb|yugioh|yu-gi-oh|konami)$/.test(key)) return "vault-item";

    if (isSourceKey(key)) return raw || "source-image";

    return raw || "Control";
};


Cinter.ParseSourceRegistryUCIForSave = function (uciString) {
    var text = String(uciString || "").trim();
    var m = /^([A-Za-z0-9]{6})(SCRY|PTCG|YGDB)([^#]+)#([^#]+)([a-z]{2})$/i.exec(text);
    if (!m) return null;
    return {
        publisher: m[1],
        type_code: m[2].toUpperCase(),
        set_code: m[3],
        identifier: m[3],
        number: m[4],
        language: m[5].toLowerCase(),
        is_source_registry: true
    };
};

Cinter.PrepareSaveRequest = async function (saveData) {
    if (saveData && saveData.__cinterforgePreparedSaveRequest === true) {
        return saveData;
    }
    var prepared = Object.assign({}, saveData || {});
    var intent = this.NormalizeSaveIntent(prepared);
    var currentUciString = String(prepared["uci"] || "").trim();
    if (currentUciString === "UCI" || currentUciString === "Number" || currentUciString === "Card Number") {
        currentUciString = "";
    }
    var sourceUciString = String(
        prepared["source_uci"] ||
        prepared["base_uci"] ||
        prepared["original_uci"] ||
        ""
    ).trim();

    /*
    Save intent policy:
    - Collection/Template metadata-panel edits should normally overwrite the
      currently selected card container so the same UCI remains authoritative.
    - Forge generation and explicit "new card" flows should fork to a fresh UCI,
      leaving the source card intact.
    - If a workflow does not specify intent, reuse the existing UCI when one is
      already present; otherwise allocate a new UCI.
    */
    if (intent === "auto") {
        /*
        Generic policy only. Workspaces/plugins that create new generated cards
        must pass save_intent/new-card explicitly. Cinter no longer infers intent
        from template family names.
        */
        intent = currentUciString ? "overwrite" : "new-card";
    }

    if (intent === "overwrite") {
        if (!currentUciString && sourceUciString) {
            currentUciString = sourceUciString;
        }
        if (!currentUciString) {
            var overwriteUci = await this.GenerateUCI(
                this.NormalizeGeneratedCardCategoryForSave(prepared["generated_card_category"] || prepared["generatedCardCategory"] || prepared["card_category"] || prepared["cardCategory"] || "Control", prepared),
                prepared["template_name"] || prepared["template"] || prepared["template_id"] || prepared["templateId"] || "",
                prepared
            );
            currentUciString = overwriteUci && overwriteUci.getCardUCIString ? overwriteUci.getCardUCIString() : String(overwriteUci || "");
        }
    } else if (intent === "new-card") {
        // A new-card save creates a new generated card. Do not reuse the current
        // selection/template/startup UCI; the save metadata owns the type code.
        var freshUci = await this.GenerateUCI(
            this.NormalizeGeneratedCardCategoryForSave(prepared["generated_card_category"] || prepared["generatedCardCategory"] || prepared["card_category"] || prepared["cardCategory"] || "Control", prepared),
            prepared["template_name"] || prepared["template"] || prepared["template_id"] || prepared["templateId"] || "",
            prepared
        );
        currentUciString = freshUci && freshUci.getCardUCIString ? freshUci.getCardUCIString() : String(freshUci || "");
    }

    if (currentUciString) {
        prepared["uci"] = currentUciString;
        try {
            this.gCurrentControlCardUCI = new UCI(currentUciString);
            if (this.gCurrentControlCardUCI && this.gCurrentControlCardUCI.number != null) {
                prepared["number"] = String(this.gCurrentControlCardUCI.number);
                prepared["card_number"] = String(this.gCurrentControlCardUCI.number);
            }
            prepared["date"] = this.gCurrentControlCardUCI.date_string;
            prepared["uci_publisher"] = this.gCurrentControlCardUCI.publisher;
            prepared["uci_type_code"] = this.gCurrentControlCardUCI.type_code;
            prepared["uci_identifier"] = this.gCurrentControlCardUCI.identifier;
        } catch (e) {
            var sourceRegistry = this.ParseSourceRegistryUCIForSave ? this.ParseSourceRegistryUCIForSave(currentUciString) : null;
            if (sourceRegistry) {
                prepared["number"] = String(sourceRegistry.number || "");
                prepared["card_number"] = String(sourceRegistry.number || "");
                prepared["uci_publisher"] = sourceRegistry.publisher;
                prepared["uci_type_code"] = sourceRegistry.type_code;
                prepared["uci_identifier"] = sourceRegistry.identifier;
                prepared["registry_set_code"] = sourceRegistry.set_code;
            } else {
                console.error("[CinterForgeUCI][FATAL] failed to parse current UCI before save", e);
                throw e;
            }
        }
    }

    prepared["save_intent"] = intent;
    if (!prepared["source_uci"] && sourceUciString) {
        prepared["source_uci"] = sourceUciString;
    }
    try {
        Object.defineProperty(prepared, "__cinterforgePreparedSaveRequest", {
            value: true,
            enumerable: false,
            configurable: true
        });
    } catch (_) {
        prepared.__cinterforgePreparedSaveRequest = true;
    }
    return prepared;
};


Cinter.GuessTemplateAssetMime = function (path) {
    var lower = String(path || "").toLowerCase();
    if (/\.json$/.test(lower)) return "application/json";
    if (/\.js$|\.mjs$/.test(lower)) return "text/javascript";
    if (/\.png$/.test(lower)) return "image/png";
    if (/\.jpe?g$/.test(lower)) return "image/jpeg";
    if (/\.webp$/.test(lower)) return "image/webp";
    if (/\.svg$/.test(lower)) return "image/svg+xml";
    return "application/octet-stream";
};

Cinter.GuessTemplateAssetRole = function (path, mime, definitionPath) {
    var lower = String(path || "").toLowerCase();
    var def = String(definitionPath || "").toLowerCase();
    if (def && lower === def) return "properties-json";
    if (mime === "application/json" && lower.indexOf("template") >= 0) return "template-definition";
    if (mime === "application/json") return "json";
    if (mime === "text/javascript" || /\.js$|\.mjs$/.test(lower)) return "runtime-script";
    if (mime.indexOf("image/") === 0) return "image";
    return "resource";
};

Cinter.BuildTemplateBundleSaveAssets = function (templateName) {
    var name = this.NormalizeTemplateName(templateName || this.gCurrentTemplateName || "");
    if (!name) return Promise.resolve([]);
    var self = this;
    return this.LoadTemplateCardBundle(name, false).then(function (bundle) {
        if (!bundle) return [];
        var manifest = (bundle.package && bundle.package.manifest) || bundle.manifest || {};
        var entrypoints = manifest.entrypoints || {};
        var definitionPath = String(entrypoints.definition || entrypoints.properties_json || entrypoints.template_properties_json || "").replace(/^\.\//, "");
        var paths = [];
        var seen = {};
        function addPath(path) {
            path = String(path || "").replace(/^\.\//, "").trim();
            if (!path || seen[path]) return;
            seen[path] = true;
            paths.push(path);
        }
        addPath(definitionPath);
        addPath(entrypoints.runtime_script || entrypoints.runtimeScript || "");
        var assetEntries = bundle.assetEntries || bundle.asset_entries || {};
        Object.keys(assetEntries).forEach(addPath);
        var assetMap = bundle.assets || bundle.assetMap || {};
        Object.keys(assetMap).forEach(addPath);

        var assets = [];
        for (var i = 0; i < paths.length; i++) {
            var path = paths[i];
            var bytes = self.GetTemplateBundleAssetBytes ? self.GetTemplateBundleAssetBytes(bundle, path) : null;
            if (!bytes || !bytes.length) continue;
            var mime = self.GuessTemplateAssetMime(path);
            var role = self.GuessTemplateAssetRole(path, mime, definitionPath);
            try {
                assets.push({
                    id: "template/" + path,
                    name: path.split("/").pop() || ("template_asset_" + i),
                    path: "template/" + path,
                    role: role,
                    kind: mime.indexOf("image/") === 0 ? "image" : (mime === "application/json" ? "json" : "file"),
                    type: role === "properties-json" ? "properties_json" : (mime === "application/json" ? "json" : "file"),
                    mime: mime,
                    blob: new Blob([bytes], { type: mime }),
                    metadata: { template_name: name, source_path: path }
                });
            } catch (e) {
                try { console.warn("[Cinter] skipped template save asset", { template: name, path: path, error: e }); } catch (_) { }
            }
        }
        return assets;
    }).catch(function (error) {
        try { console.warn("[Cinter] could not collect template save assets", { template: name, error: error }); } catch (_) { }
        return [];
    });
};

Cinter.SaveCardWithMetadata = function (saveData, jpeg_data, callback, onerror) {
    var preparePromise = (saveData && saveData.__cinterforgePreparedSaveRequest === true)
        ? Promise.resolve(saveData)
        : this.PrepareSaveRequest(saveData);

    preparePromise.then(async (preparedSaveData) => {
        const form = new FormData();
        const appendedKeys = {};
        const self = this;
        function appendValue(key, value) {
            if (value === undefined || value === null) return;
            appendedKeys[key] = true;
            form.append(key, value);
        }

        // Output - Card Rendering and Generated Artwork
        if (jpeg_data) {
            var cardBlob = null;
            if (jpeg_data instanceof Blob) {
                cardBlob = jpeg_data;
            } else if (typeof jpeg_data === "string" && jpeg_data.indexOf("data:image/") === 0) {
                cardBlob = dataUrlToBlob(jpeg_data);
            } else {
                throw new Error("SaveCardWithMetadata: card JPEG must be a Blob or a data:image data URL. Got " + Object.prototype.toString.call(jpeg_data));
            }

            if (!(cardBlob instanceof Blob) || !cardBlob.size) {
                throw new Error("SaveCardWithMetadata: card JPEG conversion produced no Blob bytes.");
            }

            form.append("card", cardBlob, "card.jpg");
        }
        if (preparedSaveData && preparedSaveData["art_original"] instanceof Blob) {
            form.append("art_original", preparedSaveData["art_original"], "art_original.jpg");
        }
        if (preparedSaveData && preparedSaveData["source_image"] instanceof Blob) {
            var sourceImageName = String(
                preparedSaveData["source_image_name"] ||
                preparedSaveData["source_image_uri"] ||
                "source_image.bin"
            );
            form.append("source_image", preparedSaveData["source_image"], sourceImageName);
        }

        // Generic embedded card assets.
        // Each asset is sent as a separate multipart file and described by asset_manifest.
        var cardAssets = [];
        if (preparedSaveData && Array.isArray(preparedSaveData.card_assets)) cardAssets = preparedSaveData.card_assets.slice();
        else if (preparedSaveData && Array.isArray(preparedSaveData.cardAssets)) cardAssets = preparedSaveData.cardAssets.slice();

        if (preparedSaveData && preparedSaveData.embed_template_bundle !== false) {
            var saveTemplateName = String(
                preparedSaveData.template_name ||
                preparedSaveData.template ||
                preparedSaveData.template_id ||
                preparedSaveData.templateId ||
                ""
            ).trim();
            if (saveTemplateName && typeof self.BuildTemplateBundleSaveAssets === "function") {
                var templateAssets = await self.BuildTemplateBundleSaveAssets(saveTemplateName);
                if (Array.isArray(templateAssets) && templateAssets.length) {
                    var existingAssetPaths = {};
                    for (var eai = 0; eai < cardAssets.length; eai++) {
                        existingAssetPaths[String((cardAssets[eai] && (cardAssets[eai].path || cardAssets[eai].id || cardAssets[eai].name)) || "")] = true;
                    }
                    for (var tai = 0; tai < templateAssets.length; tai++) {
                        var templateAssetPath = String(templateAssets[tai].path || templateAssets[tai].id || templateAssets[tai].name || "");
                        if (!templateAssetPath || existingAssetPaths[templateAssetPath]) continue;
                        existingAssetPaths[templateAssetPath] = true;
                        cardAssets.push(templateAssets[tai]);
                    }
                }
            }
        }

        if (cardAssets.length) {
            var assetManifest = [];
            for (var ai = 0; ai < cardAssets.length; ai++) {
                var asset = cardAssets[ai] || {};
                var blob = asset.blob || asset.file || asset.data || null;
                if (!(blob instanceof Blob)) continue;

                var assetPath = String(asset.path || asset.id || asset.name || ("assets/asset_" + ai + ".bin")).replace(/\\/g, "/").replace(/^\/+/, "");
                var assetName = String(asset.name || assetPath.split("/").pop() || ("asset_" + ai + ".bin"));
                var fieldName = "card_asset_" + ai;
                var mime = String(asset.mime || blob.type || "application/octet-stream");

                form.append(fieldName, blob, assetName);
                assetManifest.push({
                    field: fieldName,
                    id: String(asset.id || assetPath),
                    path: assetPath,
                    name: assetName,
                    mime: mime,
                    kind: String(asset.kind || (mime.indexOf("image/") === 0 ? "image" : "file")),
                    role: String(asset.role || ""),
                    metadata: asset.metadata && typeof asset.metadata === "object" ? asset.metadata : {}
                });
            }
            if (assetManifest.length) {
                form.append("asset_manifest", JSON.stringify(assetManifest));
            }
        }

        // Provenance
        appendValue("uci", preparedSaveData["uci"]);
        appendValue("date", preparedSaveData["date"]);
        appendValue("steam_name", preparedSaveData["steam_name"]);

        appendValue("card_title", preparedSaveData["card_title"]);
        appendValue("template_name", preparedSaveData["template_name"]);

        //Model
        appendValue("model_id", preparedSaveData["model_id"]);
        appendValue("model_file_name", preparedSaveData["model_file_name"]);
        appendValue("model_single_file", preparedSaveData["model_single_file"]);

        // Generation Params
        appendValue("prompt_text", preparedSaveData["prompt_text"]);
        appendValue("avoid_text", preparedSaveData["avoid_text"]);
        appendValue("steps_amount", preparedSaveData["steps_amount"]);
        appendValue("match_amount", preparedSaveData["match_amount"]);
        appendValue("seed_value", preparedSaveData["seed_value"]);
        appendValue("width", preparedSaveData["width"]);
        appendValue("height", preparedSaveData["height"]);

        // Style Descr[ption - Follows CII LoRA conventions
        appendValue("style_name", preparedSaveData["style_name"]);
        appendValue("style_description", preparedSaveData["style_description"]);

        // Image To Image
        appendValue("source_image_uri", preparedSaveData["source_image_uri"]);
        appendValue("source_image_strength", preparedSaveData["source_image_strength"]);

        if (preparedSaveData && typeof preparedSaveData === "object") {
            Object.keys(preparedSaveData).forEach(function (key) {
                if (appendedKeys[key]) return;
                if (key === "art_original" || key === "source_image" || key === "source_image_name" || key === "card_assets" || key === "cardAssets" || key === "asset_manifest") return;
                var value = preparedSaveData[key];
                if (value === undefined || value === null) return;
                if (typeof value === "object") return;
                appendValue(key, value);
            });
        }

        const targetUCI = String(
            (preparedSaveData && preparedSaveData["uci"]) ||
            (this.gCurrentControlCardUCI && this.gCurrentControlCardUCI.getCardUCIString ? this.gCurrentControlCardUCI.getCardUCIString() : "")
        );
        const xhr2 = new XMLHttpRequest();
        const saveBase = window.CINTERFORGE_DESKTOP_HOST === true
            ? window.location.origin + "/card-service" : this.viewerServiceBase;
        const saveUrl = saveBase + "/saveCard?" + encodeURIComponent(targetUCI);
        xhr2.open("POST", saveUrl, true);
        xhr2.responseType = "text";

        // Do NOT set Content-Type for FormData
        xhr2.onload = function () {
            if (xhr2.status < 200 || xhr2.status >= 300) {
                var err = new Error("SaveCardWithMetadata failed: " + xhr2.status + " " + (xhr2.responseText || ""));
                console.error(err.message);
                if (onerror) onerror(err);
                return;
            }
            try {
                var targetUrl = "";
                if (preparedSaveData && preparedSaveData["uci"] && self.viewerServiceBase) {
                    targetUrl = new UCI(String(preparedSaveData["uci"])).getURL(self.viewerServiceBase);
                }
                if (targetUrl && self.gDownladManager) {
                    self.gDownladManager.removeFile(targetUrl);
                }
            } catch (_) { }
            console.log("SaveCardWithMetadata onload " + xhr2.responseText);
            callback?.(xhr2.responseText);
        };
        function saveTransportFailure(kind) {
            const error = new Error("Card save " + kind + ": POST " + saveUrl +
                " (HTTP " + xhr2.status + "; response " + (xhr2.responseText || "unavailable") + ")");
            console.error(error.message);
            if (onerror) onerror(error);
            else callback?.();
        }
        xhr2.onerror = () => saveTransportFailure("network error");
        xhr2.onabort = () => saveTransportFailure("aborted");
        xhr2.ontimeout = () => saveTransportFailure("timed out");

        xhr2.send(form);
    }).catch(function (e) {
        console.error("SaveCardWithMetadata prepare failed", e);
        if (onerror) onerror(e);
        else callback?.();
    });
};

/*
// Loads registry data for Universe and other UCReg browser views.
//
// Product v1.0 no longer relies on one monolithic database.zip.  The runtime
// registry is distributed as publisher archives under the user-served runtime
// folder, beside Cards, Templates, Models, and other Application Support /
// Steam-adjacent data:
//
//   <viewerServiceBase>/user?/Registry/zips/WIZCST.zip
//   <viewerServiceBase>/user?/Registry/zips/KONAMI.zip
//   <viewerServiceBase>/user?/Registry/zips/POKEMN.zip
//
// Each publisher archive contains the same folder layout used by the upload
// zips, for example WIZCST/Cards.csv, KONAMI/Sets.csv, POKEMN/PokemonCompact.jsonl.
// The browser only needs Cards.csv/Sets.csv for Universe navigation today, but
// this loader tracks every zip entry name so AddData can parse header-based CSV
// safely and ignore signatures/prices/recognition files without corrupting
// gUCRegData.
//
// No production runtime fallback to loose registry zips is allowed.
*/
Cinter.GetIdentifireBuiltInPluginSpecs = function () {
    return [
        {
            plugin_id: "UCREG-SCRY",
            mode: "magic",
            card_game_name: "Magic: The Gathering",
            data_source_name: "Scryfall",
            display_name: "Magic: The Gathering / Scryfall",
            scan_menu_label: "Scan a Magic Card",
            vault_label: "Magic: The Gathering / Scryfall",
            publisher_code: "WIZCST",
            uci_type_code: "SCRY",
            api_docs_url: "https://scryfall.com/docs/api",
            template_name: "UCREG-MAGIC",
            source_template_name: "SOURCE-Timestamp",
            collection_scope: "identifire-scry",
            registry_archive: "WIZCST.zip",
            priority: 10
        },
        {
            plugin_id: "UCREG-PTCG",
            mode: "pokemon",
            card_game_name: "Pokémon TCG",
            data_source_name: "Pokemon",
            display_name: "Pokémon TCG / Pokemon",
            scan_menu_label: "Scan Pokémon Card",
            vault_label: "Pokémon TCG / Pokemon",
            publisher_code: "POKEMN",
            uci_type_code: "PTCG",
            api_docs_url: "https://docs.pokemontcg.io/",
            template_name: "UCREG-POKEMON",
            source_template_name: "SOURCE-Timestamp",
            collection_scope: "identifire-ptcg",
            registry_archive: "POKEMN.zip",
            priority: 20
        },
        {
            plugin_id: "UCREG-YGDB",
            mode: "yugioh",
            card_game_name: "Yu-Gi-Oh!",
            data_source_name: "YGOPRODeck",
            display_name: "Yu-Gi-Oh! / YGOPRODeck",
            scan_menu_label: "Scan Yu-Gi-Oh! Card",
            vault_label: "Yu-Gi-Oh! / YGOPRODeck",
            publisher_code: "KONAMI",
            uci_type_code: "YGDB",
            api_docs_url: "https://ygoprodeck.com/api-guide/",
            template_name: "UCREG-YUGIOH",
            source_template_name: "SOURCE-Timestamp",
            collection_scope: "identifire-ygdb",
            registry_archive: "KONAMI.zip",
            priority: 30
        }
    ];
};

Cinter._normalizeIdentifirePluginConfig = function (pluginId, config) {
    config = Object.assign({}, config || {});
    var id = String(pluginId || config.plugin_id || config.id || "").trim();
    if (!id) return null;
    config.plugin_id = id;
    config.id = id;
    config.display_name = String(config.display_name || ((config.card_game_name || id) + (config.data_source_name ? (" / " + config.data_source_name) : ""))).trim();
    config.publisher_code = String(config.publisher_code || "").trim().toUpperCase();
    config.uci_type_code = String(config.uci_type_code || "").trim().toUpperCase();
    config.collection_scope = String(config.collection_scope || (config.uci_type_code ? ("identifire-" + config.uci_type_code.toLowerCase()) : id.toLowerCase())).trim();
    config.priority = Number(config.priority || 9999);
    if (!isFinite(config.priority)) config.priority = 9999;
    return config;
};

Cinter._identifirePluginSignature = function (config) {
    config = config || {};
    var stable = {
        plugin_id: config.plugin_id || "",
        mode: config.mode || "",
        card_game_name: config.card_game_name || "",
        data_source_name: config.data_source_name || "",
        display_name: config.display_name || "",
        scan_menu_label: config.scan_menu_label || "",
        vault_label: config.vault_label || "",
        publisher_code: config.publisher_code || "",
        uci_type_code: config.uci_type_code || "",
        template_name: config.template_name || "",
        source_template_name: config.source_template_name || "",
        collection_scope: config.collection_scope || "",
        registry_archive: config.registry_archive || "",
        priority: config.priority || 9999
    };
    try { return JSON.stringify(stable); } catch (_) { return String(stable.plugin_id || ""); }
};

Cinter.RegisterIdentifirePlugin = function (pluginId, config) {
    this.gIdentifirePlugins = this.gIdentifirePlugins || {};
    this.gIdentifirePluginOrder = this.gIdentifirePluginOrder || [];
    config = this._normalizeIdentifirePluginConfig ? this._normalizeIdentifirePluginConfig(pluginId, config) : Object.assign({}, config || {});
    if (!config || !config.plugin_id) return "";

    var id = config.plugin_id;
    var previous = this.gIdentifirePlugins[id] || null;
    var previousSig = previous && previous.__identifireSignature ? previous.__identifireSignature : (previous ? this._identifirePluginSignature(previous) : "");
    var nextSig = this._identifirePluginSignature ? this._identifirePluginSignature(config) : String(id);

    if (previous && previousSig === nextSig) {
        // Idempotent registration: plugin scripts, built-in fallbacks, and UI
        // refreshes may all ask for the same descriptor.  Re-registering the
        // same contract must be silent and side-effect free.
        return id;
    }

    config.__identifireSignature = nextSig;
    this.gIdentifirePlugins[id] = config;
    if (this.gIdentifirePluginOrder.indexOf(id) < 0) this.gIdentifirePluginOrder.push(id);
    this.gIdentifirePluginOrder.sort((a, b) => {
        var ap = Number((this.gIdentifirePlugins[a] || {}).priority || 9999);
        var bp = Number((this.gIdentifirePlugins[b] || {}).priority || 9999);
        if (ap !== bp) return ap - bp;
        return String((this.gIdentifirePlugins[a] || {}).display_name || a).localeCompare(String((this.gIdentifirePlugins[b] || {}).display_name || b));
    });
    if (!this.gCurrentIdentifirePluginId) this.gCurrentIdentifirePluginId = id;
    console.log(previous ? "[Cinter.Identifire] updated plugin" : "[Cinter.Identifire] registered plugin", id, config.display_name);
    try { document.dispatchEvent(new CustomEvent("cinter:identifire-plugins-changed", { detail: { plugin_id: id, updated: !!previous } })); } catch (_) { }
    return id;
};

Cinter.EnsureBuiltInIdentifirePluginsRegistered = function () {
    if (this._identifireBuiltInsRegistered === true) {
        var currentMap = this.gIdentifirePlugins || {};
        var currentOrder = this.gIdentifirePluginOrder || Object.keys(currentMap);
        return currentOrder.map(function (id) { return currentMap[id]; }).filter(Boolean);
    }
    this._identifireBuiltInsRegistered = true;
    var specs = this.GetIdentifireBuiltInPluginSpecs ? this.GetIdentifireBuiltInPluginSpecs() : [];
    for (var i = 0; i < specs.length; i++) this.RegisterIdentifirePlugin(specs[i].plugin_id, specs[i]);
    if (!this.gCurrentIdentifirePluginId) this.gCurrentIdentifirePluginId = "UCREG-SCRY";
    var map = this.gIdentifirePlugins || {};
    var order = this.gIdentifirePluginOrder || Object.keys(map);
    return order.map(function (id) { return map[id]; }).filter(Boolean);
};

Cinter.GetIdentifirePlugins = function () {
    this.EnsureBuiltInIdentifirePluginsRegistered && this.EnsureBuiltInIdentifirePluginsRegistered();
    var map = this.gIdentifirePlugins || {};
    var order = this.gIdentifirePluginOrder || Object.keys(map);
    return order.map(function (id) { return map[id]; }).filter(Boolean);
};


Cinter.LoadInstalledPluginManifest = function (force) {
    // Installed feature state is owned by the runtime PlugIns manifest derived
    // from installed Pack cards.  Workspaces use this generic manifest to decide
    // which already-local features to expose; Collection/Steam remains the only
    // place that manages installation.
    if (!force && this._installedPluginManifestPromise) return this._installedPluginManifestPromise;
    if (!force && this.gInstalledPluginManifest && this.gInstalledPluginManifestLoaded) return Promise.resolve(this.gInstalledPluginManifest);
    var self = this;
    if (this.Web && this.Web.enabled) {
        // A browser has no local installation inventory. Do not hit the
        // desktop-only endpoint or claim remotely published Packs are installed.
        this.gInstalledPluginManifest = { ok: true, entries: [], source: "public_web" };
        this.gInstalledPluginManifestLoaded = true;
        return Promise.resolve(this.gInstalledPluginManifest);
    }
    this._installedPluginManifestPromise = fetch('/automation/installed-plugins', { cache: 'no-store' })
        .then(function (response) {
            return response.json().catch(function () { return null; }).then(function (json) {
                if (!response.ok || !json || json.ok === false) throw new Error((json && json.error) || ('installed-plugins ' + response.status));
                self.gInstalledPluginManifest = json;
                self.gInstalledPluginManifestLoaded = true;
                try { document.dispatchEvent(new CustomEvent('cinter:installed-plugins-changed', { detail: json })); } catch (_) { }
                return json;
            });
        })
        .catch(function (error) {
            // An unreadable inventory is not an empty installed inventory. In
            // particular, do not cache a fabricated manifest after a Pack
            // install/uninstall: callers must be able to retry the real read.
            self.gInstalledPluginManifestLoaded = false;
            console.error('[Cinter.PlugIns] installed manifest load failed', error);
            throw error;
        })
        .finally(function () {
            // Never retain a completed request as the installed-state authority.
            // Install/uninstall can rebuild the manifest while the app remains open.
            self._installedPluginManifestPromise = null;
        });
    return this._installedPluginManifestPromise;
};

Cinter.GetInstalledPluginManifestEntries = function () {
    var manifest = this.gInstalledPluginManifest || {};
    return Array.isArray(manifest.entries) ? manifest.entries : [];
};

Cinter.InstalledPluginEntryIdentityText = function (entry) {
    entry = entry || {};
    var parts = [
        entry.source_card_name, entry.pack_title, entry.pack_dest, entry.pack_runtime_ref,
        entry.steam_app_name, entry.steam_app_id, entry.artifact_name, entry.pack_name,
        entry.pack_template, entry.pack_card_template, entry.template_id, entry.content_template
    ];
    return parts.map(function (value) { return String(value || ''); }).join(' ').toLowerCase();
};

Cinter.PluginDescriptorLooksInstalled = function (descriptor) {
    descriptor = descriptor || {};
    var entries = this.GetInstalledPluginManifestEntries ? this.GetInstalledPluginManifestEntries() : [];
    if (!entries.length) return false;
    var tokens = [
        descriptor.plugin_id, descriptor.id, descriptor.template_name, descriptor.template,
        descriptor.uci_type_code, descriptor.publisher_code, descriptor.collection_scope,
        descriptor.mode, descriptor.card_game_name
    ].map(function (value) { return String(value || '').trim().toLowerCase(); })
        .filter(function (value) { return value.length >= 4; });
    if (!tokens.length) return false;
    for (var i = 0; i < entries.length; i++) {
        var text = this.InstalledPluginEntryIdentityText ? this.InstalledPluginEntryIdentityText(entries[i]) : JSON.stringify(entries[i] || {}).toLowerCase();
        for (var t = 0; t < tokens.length; t++) {
            if (text.indexOf(tokens[t]) >= 0) return true;
        }
    }
    return false;
};

Cinter.TemplateCardLooksInstalled = function (templateName) {
    var name = this.NormalizeTemplateName ? this.NormalizeTemplateName(templateName || "") : String(templateName || "").trim();
    if (!name) return false;
    var list = Array.isArray(this.gTemplateList) ? this.gTemplateList : [];
    for (var i = 0; i < list.length; i++) {
        var t = list[i] || {};
        var ids = [t.id, t.name, t.title, t.template_name, t.template, t.source_image_uri, t.template_card_uri];
        for (var j = 0; j < ids.length; j++) {
            var v = String(ids[j] || "").replace(/\.jpg$/i, "").trim();
            if (!v) continue;
            v = this.NormalizeTemplateName ? this.NormalizeTemplateName(v) : v;
            if (v === name) return true;
        }
    }
    var entries = this.GetInstalledPluginManifestEntries ? this.GetInstalledPluginManifestEntries() : [];
    for (var e = 0; e < entries.length; e++) {
        var entry = entries[e] || {};
        var templateDests = Array.isArray(entry.template_dests) ? entry.template_dests : [];
        for (var d = 0; d < templateDests.length; d++) {
            var tv = String(templateDests[d] || "").replace(/\.jpg$/i, "").trim();
            tv = this.NormalizeTemplateName ? this.NormalizeTemplateName(tv) : tv;
            if (tv === name) return true;
        }
    }
    return false;
};

Cinter.IsIdentifirePluginInstalled = function (pluginOrMode) {
    var plugin = pluginOrMode && pluginOrMode.plugin_id ? pluginOrMode : (this.GetIdentifirePlugin ? this.GetIdentifirePlugin(pluginOrMode) : null);
    if (!plugin) return false;
    var service = window.CinterForgeSteam && window.CinterForgeSteam.installedContent;
    var ids = (service && typeof service.getIdentifirePluginIds === "function") ? service.getIdentifirePluginIds() : [];
    return ids.indexOf(String(plugin.plugin_id || "")) >= 0;
};

Cinter.GetInstalledIdentifirePlugins = function () {
    var plugins = this.GetIdentifirePlugins ? this.GetIdentifirePlugins() : [];
    var installed = [];
    for (var i = 0; i < plugins.length; i++) {
        if (this.IsIdentifirePluginInstalled && this.IsIdentifirePluginInstalled(plugins[i])) installed.push(plugins[i]);
    }
    return installed;
};

// Availability is distinct from a native Pack installation. Browser selection
// uses the product's three authored recognizers, not the native inventory.
Cinter.IsIdentifireRecognizerAvailable = function (pluginOrMode) {
    if (!this.IsHostedBrowser()) return this.IsIdentifirePluginInstalled(pluginOrMode);
    var plugin = this.GetIdentifirePlugin(pluginOrMode);
    return !!plugin && this.GetIdentifireBuiltInPluginSpecs().some(spec => spec.plugin_id === plugin.plugin_id && spec.template_name === plugin.template_name);
};
Cinter.GetAvailableIdentifireRecognizers = function () {
    return this.IsHostedBrowser() ? this.GetIdentifirePlugins().filter(plugin=>this.IsIdentifireRecognizerAvailable(plugin)) : this.GetInstalledIdentifirePlugins();
};

Cinter.GetDefaultIdentifirePluginId = function () {
    return "UCREG-SCRY";
};

Cinter.GetDefaultIdentifirePlugin = function () {
    var preferred = this.GetIdentifirePlugin ? this.GetIdentifirePlugin(this.GetDefaultIdentifirePluginId()) : null;
    if (preferred && (!this.IsIdentifireRecognizerAvailable || this.IsIdentifireRecognizerAvailable(preferred))) return preferred;
    var installed = this.GetAvailableIdentifireRecognizers ? this.GetAvailableIdentifireRecognizers() : [];
    return installed.length ? installed[0] : null;
};

Cinter.GetIdentifirePlugin = function (pluginOrMode) {
    this.EnsureBuiltInIdentifirePluginsRegistered && this.EnsureBuiltInIdentifirePluginsRegistered();
    var map = this.gIdentifirePlugins || {};

    // Registry callers already carry canonical plugin descriptors.  Resolve an
    // object by plugin_id instead of stringifying it to "[object Object]" and
    // silently falling back to the current plugin.  Startup preflight passes
    // these descriptors while walking installed publishers sequentially.
    if (pluginOrMode && typeof pluginOrMode === "object") {
        var objectId = String(pluginOrMode.plugin_id || pluginOrMode.id || "").trim();
        if (objectId && map[objectId]) return map[objectId];
        if (objectId) pluginOrMode = objectId;
        else return null;
    }

    var key = String(pluginOrMode || "").trim();
    if (map[key]) return map[key];
    var lower = key.toLowerCase();
    var ids = Object.keys(map);
    for (var i = 0; i < ids.length; i++) {
        var p = map[ids[i]] || {};
        if (String(p.template_name || "").toLowerCase() === lower || String(p.mode || "").toLowerCase() === lower || String(p.uci_type_code || "").toLowerCase() === lower || String(p.publisher_code || "").toLowerCase() === lower || String(p.collection_scope || "").toLowerCase() === lower) return p;
    }
    return null;
};

Cinter.SetCurrentIdentifirePlugin = function (pluginOrMode) {
    var plugin = this.GetIdentifirePlugin(pluginOrMode);
    if (!plugin || (this.IsIdentifireRecognizerAvailable && !this.IsIdentifireRecognizerAvailable(plugin))) {
        var installed = this.GetAvailableIdentifireRecognizers ? this.GetAvailableIdentifireRecognizers() : [];
        plugin = installed.length ? installed[0] : null;
    }
    if (!plugin) return null;
    var previousId = this.gCurrentIdentifirePluginId || "";
    this.gCurrentIdentifirePluginId = plugin.plugin_id;
    try { window.localStorage && window.localStorage.setItem("cinter.identifire.currentPlugin", plugin.plugin_id); } catch (_) { }
    if (previousId !== plugin.plugin_id || this._lastLoggedCurrentIdentifirePluginId !== plugin.plugin_id) {
        this._lastLoggedCurrentIdentifirePluginId = plugin.plugin_id;
        console.log("[Cinter.Identifire] active plugin", plugin.plugin_id, plugin.display_name);
    }
    return plugin;
};

Cinter.GetCurrentIdentifirePlugin = function () {
    this.EnsureBuiltInIdentifirePluginsRegistered && this.EnsureBuiltInIdentifirePluginsRegistered();
    // Product default is Magic/Scryfall, but only if the UCREG card is installed.
    // A stale persisted mode must not expose a publisher whose card bundle is gone.
    var id = this.gCurrentIdentifirePluginId || "UCREG-SCRY";
    var plugin = this.GetIdentifirePlugin(id);
    if (plugin && (!this.IsIdentifireRecognizerAvailable || this.IsIdentifireRecognizerAvailable(plugin))) return plugin;
    var fallback = this.GetDefaultIdentifirePlugin ? this.GetDefaultIdentifirePlugin() : null;
    if (fallback && fallback.plugin_id) {
        this.gCurrentIdentifirePluginId = fallback.plugin_id;
        return fallback;
    }
    return null;
};


Cinter.GetIdentifireRegistryAssetCandidates = function (plugin) {
    /*
    Embedded-package candidate names only.  These are not filesystem paths.
    Runtime registry archives are loaded through /user?/Registry/... below,
    relative to the CinterForge app/source storage root.
    */
    plugin = plugin || {};
    var archive = String(plugin.registry_archive || (plugin.publisher_code ? (plugin.publisher_code + ".zip") : "")).trim();
    var pluginId = String(plugin.plugin_id || plugin.template_name || "").trim();
    var registry = plugin.registry && typeof plugin.registry === "object" ? plugin.registry : {};
    var configured = String(
        plugin.registry_asset_path ||
        plugin.registry_packaged_path ||
        plugin.registry_relative_asset_path ||
        registry.asset_path ||
        registry.relative_asset_path ||
        registry.packaged_path ||
        registry.archive_path ||
        ""
    ).trim().replace(/\\/g, "/").replace(/^\/+/, "");
    var candidates = [];
    function add(value) {
        value = String(value || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
        if (!value || candidates.indexOf(value) >= 0) return;
        candidates.push(value);
    }
    add(configured);
    if (archive) {
        add(archive);
        add("Registry/" + archive);
        add("Registry/zips/" + archive);
        add("Assets/Registry/" + archive); // package-internal legacy/staged asset name only
        if (pluginId) add(pluginId + "/Assets/Registry/" + archive); // current packaged UCREG template-card path
    }
    return candidates;
};

Cinter.GetIdentifireRegistryAssetFromBundle = function (plugin, bundle) {
    if (!plugin || !bundle) return null;
    var candidates = this.GetIdentifireRegistryAssetCandidates ? this.GetIdentifireRegistryAssetCandidates(plugin) : [];
    var seen = {};
    function addCandidate(value) {
        value = String(value || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
        if (!value || seen[value]) return;
        seen[value] = true;
        candidates.push(value);
    }
    function addCandidateList(list) {
        if (!Array.isArray(list)) return;
        for (var li = 0; li < list.length; li++) addCandidate(list[li]);
    }

    /*
    Use the package manifest before falling back to conventional names.  UCREG
    template cards write the embedded publisher archive under the template folder
    (for example UCREG-SCRY/Assets/Registry/WIZCST.zip); that explicit manifest
    path is the contract between the build writer and runtime reader.
    */
    var manifest = (bundle.package && bundle.package.manifest) || bundle.manifest || {};
    var entrypoints = manifest.entrypoints || {};
    var roles = manifest.roles || {};
    addCandidate(entrypoints.registry_archive);
    addCandidate(entrypoints.registryArchive);
    addCandidate(entrypoints.registry_asset);
    addCandidate(entrypoints.registryAsset);
    addCandidateList(roles["identifire-registry-archive"]);
    addCandidateList(roles.identifire_registry_archive);
    addCandidateList(roles["registry-archive"]);
    addCandidateList(roles.registry_archive);

    /*
    Do not consume broad package roles such as roles.resource here.  Those roles
    can legitimately contain CSS, images, or other plugin support files, and the
    registry loader must never hand non-zip bytes to JSZip as publisher data.
    Registry archives are selected only from registry-specific manifest fields or
    from keys whose path matches the configured publisher archive name.
    */

    var archive = String(plugin.registry_archive || (plugin.publisher_code ? (plugin.publisher_code + ".zip") : "")).trim();
    var archiveLower = archive.toLowerCase();
    var containers = [
        bundle.assetEntries || bundle.asset_entries || (bundle.package && (bundle.package.assetEntries || bundle.package.asset_entries)) || {},
        bundle.assets || bundle.assetMap || bundle.asset_map || (bundle.package && (bundle.package.assetMap || bundle.package.asset_map)) || {}
    ];
    if (archiveLower) {
        for (var ci = 0; ci < containers.length; ci++) {
            var keys = Object.keys(containers[ci] || {});
            for (var ki = 0; ki < keys.length; ki++) {
                var key = String(keys[ki] || "").replace(/\\/g, "/");
                var lower = key.toLowerCase();
                if (lower === archiveLower || lower.endsWith("/" + archiveLower)) addCandidate(key);
            }
        }
    }

    function looksLikeZipArchive(bytes) {
        if (!bytes || bytes.length < 4) return false;
        return bytes[0] === 0x50 && bytes[1] === 0x4b &&
            (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
            (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);
    }

    for (var i = 0; i < candidates.length; i++) {
        var candidatePath = String(candidates[i] || "");
        if (archiveLower && candidatePath.toLowerCase().split("?")[0].indexOf(archiveLower) < 0) continue;

        var bytes = this.GetTemplateBundleAssetBytes ? this.GetTemplateBundleAssetBytes(bundle, candidatePath) : null;
        if (bytes && bytes.length) {
            if (!looksLikeZipArchive(bytes)) {
                console.warn("[Cinter.Registry] embedded registry candidate is not a zip archive; skipping", {
                    plugin_id: plugin.plugin_id,
                    publisher_code: plugin.publisher_code,
                    candidate: candidatePath,
                    size: bytes.length
                });
                continue;
            }
            return {
                ok: true,
                plugin_id: plugin.plugin_id,
                publisher_code: plugin.publisher_code,
                asset_path: candidatePath,
                bytes: bytes,
                size: bytes.length,
                bundle: bundle
            };
        }
    }
    console.warn("[Cinter.Registry] no embedded registry archive asset found in plugin bundle", plugin.plugin_id, candidates, {
        assetKeys: Object.keys((bundle && (bundle.assets || bundle.assetMap || bundle.asset_map)) || {}),
        entryKeys: Object.keys((bundle && (bundle.assetEntries || bundle.asset_entries || (bundle.package && (bundle.package.assetEntries || bundle.package.asset_entries)))) || {})
    });
    return null;
};


/*
Loose runtime Registry archives are intentionally not a registry source for
Identifire/Universe. Publisher data must be embedded in the installed UCREG
template-card bundle.
*/

Cinter.ComputeRegistryBytesFingerprint = function (bytes) {
    if (!bytes || !bytes.length) return "empty";
    var len = Number(bytes.length || 0);
    var h = 2166136261 >>> 0;
    var sampleCount = Math.min(len, 4096);
    for (var i = 0; i < sampleCount; i++) {
        var idx = sampleCount === len ? i : Math.floor((i * (len - 1)) / Math.max(1, sampleCount - 1));
        h ^= (bytes[idx] || 0) & 0xff;
        h = Math.imul(h, 16777619) >>> 0;
    }
    return len + ":" + h.toString(16);
};

Cinter.HasRegistryCardsForPublisher = function (publisherCode) {
    var code = String(publisherCode || "").trim().toUpperCase();
    var pub = this.gUCRegData && this.gUCRegData[code];
    var index = pub && pub.Cards && Array.isArray(pub.Cards.index) ? pub.Cards.index : [];
    return index.length > 0;
};

Cinter.ClearRegistryPublisherRuntimeData = function (publisherCode, reason) {
    var code = String(publisherCode || "").trim().toUpperCase();
    if (!code) return;
    this.gUCRegData = this.gUCRegData || {};
    this.gIdentifireRecognitionData = this.gIdentifireRecognitionData || {};
    if (this.gUCRegData[code]) delete this.gUCRegData[code];
    if (this.gIdentifireRecognitionData[code]) delete this.gIdentifireRecognitionData[code];
    if (this._registryZipLoadPromises) delete this._registryZipLoadPromises[code];
    if (this._registryLoadedFingerprints) delete this._registryLoadedFingerprints[code];
    this._registryLoadStates = this._registryLoadStates || {};
    this._registryLoadStates[code] = { status: "cleared", reason: reason || "runtime invalidation", time: Date.now() };
};

Cinter.ClearIdentifirePluginRuntimeCaches = function (pluginOrMode, reason) {
    var plugin = this.GetIdentifirePlugin ? this.GetIdentifirePlugin(pluginOrMode) : null;
    if (!plugin && pluginOrMode && pluginOrMode.plugin_id) plugin = pluginOrMode;
    if (!plugin) return;
    var templateName = String(plugin.template_name || plugin.plugin_id || "").trim();
    if (templateName) {
        var norm = this.NormalizeTemplateName ? this.NormalizeTemplateName(templateName) : templateName;
        if (this._templateCardBundleCache) delete this._templateCardBundleCache[norm];
        if (this.templateSourceBundles) {
            delete this.templateSourceBundles[norm];
            delete this.templateSourceBundles["template-card://" + norm];
        }
        if (this.templateSourceCache) {
            delete this.templateSourceCache[norm];
            delete this.templateSourceCache["template-card://" + norm];
        }
    }
    if (this._identifirePluginBundlePromises) delete this._identifirePluginBundlePromises[plugin.plugin_id];
    delete plugin.__templateBundle;
    delete plugin.__registryAsset;
    /*
    Do not clear gUCRegData here.  This cache clear is used while template cards
    are being regenerated.  If the old UCREG card has already been loaded and the
    replacement card is temporarily missing, clearing publisher data here leaves
    Universe/Identifire with nothing and no stable fallback.

    Registry publisher data is invalidated only after new registry bytes are
    actually available and LoadRegistryZipBytesForPublisher sees a changed
    fingerprint.  That gives us: old data remains usable during update; new data
    replaces it atomically once the regenerated plugin card exists.
    */
};


Cinter.DispatchRegistryLifecycleEvent = function (eventName, detail) {
    try { document.dispatchEvent(new CustomEvent(eventName, { detail: detail || {} })); } catch (_) { }
};


Cinter.OnTemplatePluginCardsMayHaveChanged = function (reason) {
    reason = reason || "template/plugin cards changed";
    this._templatePluginCardGenerationEpoch = (this._templatePluginCardGenerationEpoch || 0) + 1;
    var epoch = this._templatePluginCardGenerationEpoch;
    this._registryLoadStates = this._registryLoadStates || {};
    this._registryLoadRetryAttempts = 0;
    this._pluginRegistryDataLoadPromise = null;
    if (this._registryLoadRetryTimer) {
        try { clearTimeout(this._registryLoadRetryTimer); } catch (_) { }
        this._registryLoadRetryTimer = null;
    }
    this.DispatchRegistryLifecycleEvent && this.DispatchRegistryLifecycleEvent("cinter:registry-data-invalidated", { reason: reason, epoch: epoch });

    var self = this;
    function activePublisherOptions(label, force) {
        var plugin = self.GetRegistryPublisherPlugin ? self.GetRegistryPublisherPlugin(self.gActiveRegistryPublisher || self.gCurrentIdentifirePluginId || "UCREG-SCRY") : null;
        if (!plugin && self.GetCurrentIdentifirePlugin) plugin = self.GetCurrentIdentifirePlugin();
        var publisher = plugin && plugin.publisher_code ? String(plugin.publisher_code).toUpperCase() : "WIZCST";
        return {
            publisher_code: publisher,
            force: force === true,
            retry: true,
            reason: reason + " / " + label,
            generationEpoch: epoch,
            retryDelayMs: 1500
        };
    }
    function pass(delay, label, force) {
        setTimeout(function () {
            if (self._templatePluginCardGenerationEpoch !== epoch) return;
            if (self.EnsureRegistryReadyForPublisher) {
                var opts = activePublisherOptions(label, force);
                self.EnsureRegistryReadyForPublisher(opts.publisher_code, opts);
            }
        }, delay);
    }

    // Lazy, single-publisher retry.  Do not load all TCG archives during startup.
    // Also do not schedule multiple forced WIZCST reloads: that archive is huge and
    // repeated JSZip passes can exhaust the embedded browser.  One delayed forced
    // pass is enough to catch regenerated template/plugin cards after startup.
    pass(0, "active-registry-immediate", false);
    pass(3500, "active-registry-post-template-generation", true);
};

Cinter.EnsureRegistryReadyForPublisher = function (publisherOrPlugin, options) {
    options = Object.assign({ retry: true }, options || {});
    var plugin = this.GetRegistryPublisherPlugin ? this.GetRegistryPublisherPlugin(publisherOrPlugin) : null;
    var publisher = plugin ? String(plugin.publisher_code || "").toUpperCase() : String(publisherOrPlugin || "").toUpperCase();
    if (!publisher) return Promise.resolve({ ok: false, error: "missing registry publisher" });
    if (this.HasRegistryCardsForPublisher && this.HasRegistryCardsForPublisher(publisher) && options.force !== true) {
        return Promise.resolve({ ok: true, cached: true, publisher_code: publisher, data: this.gUCRegData && this.gUCRegData[publisher] });
    }
    var self = this;
    return this.EnsurePluginRegistryDataLoaded(null, Object.assign({}, options, {
        publisher_code: publisher,
        force: options.force === true,
        retry: options.retry !== false,
        reason: options.reason || ("registry requested for " + publisher)
    })).then(function (result) {
        var ok = self.HasRegistryCardsForPublisher && self.HasRegistryCardsForPublisher(publisher);
        if (ok) return { ok: true, publisher_code: publisher, data: self.gUCRegData && self.gUCRegData[publisher], result: result };
        return { ok: false, retryable: true, publisher_code: publisher, result: result, error: "registry publisher not loaded" };
    });
};


Cinter.GetRegistryLoadTargets = function (options) {
    options = options || {};
    this.EnsureBuiltInIdentifirePluginsRegistered && this.EnsureBuiltInIdentifirePluginsRegistered();
    var plugins = this.GetInstalledIdentifirePlugins ? this.GetInstalledIdentifirePlugins() : (this.GetIdentifirePlugins ? this.GetIdentifirePlugins() : []);
    var wanted = String(options.publisher_code || options.publisher || options.plugin_id || options.plugin || "").trim();
    var wantedUpper = wanted.toUpperCase();
    var result = [];

    function matches(p) {
        p = p || {};
        var pub = String(p.publisher_code || "").toUpperCase();
        var pid = String(p.plugin_id || "");
        var type = String(p.uci_type_code || "").toUpperCase();
        if (!wanted) return true;
        return pid === wanted || pub === wantedUpper || type === wantedUpper;
    }

    for (var i = 0; i < plugins.length; i++) {
        var p = plugins[i] || {};
        if (matches(p)) result.push(p);
    }

    if (wanted) return result;

    /*
    Do not load every registry archive by default.  WIZCST is ~90 MB compressed;
    loading WIZCST + POKEMN + KONAMI concurrently via JSZip can exhaust the
    embedded browser.  Universe and Identifire expose all publisher choices from
    plugin descriptors, then load one publisher lazily when selected.
    */
    if (options.load_all === true || options.loadAll === true) return result;

    var active = this.GetRegistryPublisherPlugin ? this.GetRegistryPublisherPlugin(this.gActiveRegistryPublisher || this.gCurrentIdentifirePluginId || "UCREG-SCRY") : null;
    if (!active && this.GetCurrentIdentifirePlugin) active = this.GetCurrentIdentifirePlugin();
    if (!active && this.GetDefaultIdentifirePlugin) active = this.GetDefaultIdentifirePlugin();
    return active ? [active] : (result.length ? [result[0]] : []);
};

Cinter.GetMissingRegistryPublishers = function (options) {
    var targets = this.GetRegistryLoadTargets ? this.GetRegistryLoadTargets(options || {}) : [];
    var missing = [];
    for (var i = 0; i < targets.length; i++) {
        var pub = String(targets[i].publisher_code || "").toUpperCase();
        if (!pub) continue;
        if (!this.HasRegistryCardsForPublisher || !this.HasRegistryCardsForPublisher(pub)) missing.push(pub);
    }
    return missing;
};

Cinter.ScheduleRegistryLoadRetry = function (options, reason) {
    options = Object.assign({}, options || {}, { force: true, retry: true, reason: reason || (options && options.reason) || "scheduled retry" });
    this._registryLoadRetryAttempts = (this._registryLoadRetryAttempts || 0) + 1;
    if (this._registryLoadRetryAttempts > 20) {
        console.warn("[Cinter.Registry] registry retry limit reached", options.reason);
        return;
    }
    if (this._registryLoadRetryTimer) return;
    var self = this;
    var delay = Number(options.retryDelayMs || Math.min(6000, 750 + (this._registryLoadRetryAttempts * 250)));
    if (!isFinite(delay) || delay < 250) delay = 1250;
    this._registryLoadRetryTimer = setTimeout(function () {
        self._registryLoadRetryTimer = null;
        if (self.EnsurePluginRegistryDataLoaded) self.EnsurePluginRegistryDataLoaded(null, options);
    }, delay);
};

Cinter.EnsureIdentifirePluginBundleLoaded = function (pluginOrMode, callback, options) {
    if (callback && typeof callback === "object" && options === undefined) { options = callback; callback = null; }
    options = options || {};
    var plugin = this.GetIdentifirePlugin(pluginOrMode);
    // Only an omitted selector means "current plugin".  An explicit descriptor
    // or id that cannot be resolved is a real error; never redirect it to a
    // different publisher because that hides the failing preflight target.
    if (!plugin && (pluginOrMode === undefined || pluginOrMode === null || String(pluginOrMode).trim() === "")) {
        plugin = this.GetCurrentIdentifirePlugin();
    }
    if (!plugin) {
        var missing = { ok: false, error: "missing Identifire plugin: " + String(pluginOrMode && (pluginOrMode.plugin_id || pluginOrMode.id) || pluginOrMode || "") };
        if (callback) callback(missing);
        return Promise.resolve(missing);
    }
    if (this.IsIdentifirePluginInstalled && !this.IsIdentifirePluginInstalled(plugin)) {
        var notInstalled = { ok: false, retryable: false, plugin: plugin, plugin_id: plugin.plugin_id, publisher_code: plugin.publisher_code, error: "Identifire Pack payload is not installed" };
        if (callback) callback(notInstalled);
        return Promise.resolve(notInstalled);
    }
    this._identifirePluginBundlePromises = this._identifirePluginBundlePromises || {};
    var forceReload = options.force === true || options.forceReload === true;
    if (forceReload) {
        this.ClearIdentifirePluginRuntimeCaches && this.ClearIdentifirePluginRuntimeCaches(plugin, options.reason || "forced bundle reload");
        if (this._identifirePluginBundlePromises) delete this._identifirePluginBundlePromises[plugin.plugin_id];
    }
    if (!forceReload && plugin.__templateBundle && plugin.__registryAsset) {
        var cached = { ok: true, plugin: plugin, bundle: plugin.__templateBundle, registryAsset: plugin.__registryAsset, cached: true };
        if (callback) callback(cached);
        return Promise.resolve(cached);
    }
    if (!forceReload && this._identifirePluginBundlePromises[plugin.plugin_id]) {
        if (callback) this._identifirePluginBundlePromises[plugin.plugin_id].then(callback);
        return this._identifirePluginBundlePromises[plugin.plugin_id];
    }
    var self = this;
    var templateName = String(plugin.template_name || plugin.plugin_id || "").trim();
    var promise = this.LoadTemplateCardBundle(templateName, forceReload).then(function (bundle) {
        if (!bundle) {
            self._registryLoadStates = self._registryLoadStates || {};
            self._registryLoadStates[String(plugin.publisher_code || plugin.plugin_id || "").toUpperCase()] = { status: "missing-template-card", plugin_id: plugin.plugin_id, template_name: templateName, time: Date.now() };
            return { ok: false, retryable: true, plugin: plugin, error: "plugin card bundle unavailable", template_name: templateName };
        }

        var embeddedContract = null;
        try {
            embeddedContract = (bundle.template && (bundle.template.identifireContract || bundle.template.identifire_contract)) ||
                (bundle.package && bundle.package.card && (bundle.package.card.identifireContract || bundle.package.card.identifire_contract)) ||
                null;
        } catch (_) { embeddedContract = null; }
        if (embeddedContract && typeof self.RegisterIdentifirePlugin === "function") {
            var merged = Object.assign({}, plugin, embeddedContract, { plugin_id: plugin.plugin_id || embeddedContract.plugin_id });
            self.RegisterIdentifirePlugin(merged.plugin_id, merged);
            plugin = self.GetIdentifirePlugin(merged.plugin_id) || merged;
        }

        var asset = self.GetIdentifireRegistryAssetFromBundle(plugin, bundle);
        if (asset) {
            plugin.__templateBundle = bundle;
            plugin.__registryAsset = asset;
            self.gIdentifireRegistryAssets = self.gIdentifireRegistryAssets || {};
            self.gIdentifireRegistryAssets[plugin.publisher_code] = asset;
            self.gIdentifireRegistryAssets[plugin.plugin_id] = asset;
            return { ok: true, plugin: plugin, bundle: bundle, registryAsset: asset, source: "embedded-template-card" };
        }

        self._registryLoadStates = self._registryLoadStates || {};
        self._registryLoadStates[String(plugin.publisher_code || plugin.plugin_id || "").toUpperCase()] = { status: "missing-registry-asset", plugin_id: plugin.plugin_id, template_name: templateName, time: Date.now() };
        console.warn("[Cinter.Registry] embedded registry archive missing from UCREG template card", {
            plugin_id: plugin.plugin_id,
            publisher_code: plugin.publisher_code,
            template_name: templateName
        });
        return { ok: false, retryable: false, plugin: plugin, bundle: bundle, error: "registry archive missing from UCREG template card" };
    }).then(function (result) {
        if (!result || result.ok === false) {
            if (self._identifirePluginBundlePromises) delete self._identifirePluginBundlePromises[plugin.plugin_id];
        }
        return result;
    }).catch(function (error) {
        if (self._identifirePluginBundlePromises) delete self._identifirePluginBundlePromises[plugin.plugin_id];
        console.warn("[Cinter.Registry] failed loading Identifire plugin bundle", plugin.plugin_id, error);
        return { ok: false, retryable: true, plugin: plugin, error: String(error) };
    });
    this._identifirePluginBundlePromises[plugin.plugin_id] = promise;
    if (callback) promise.then(callback);
    return promise;
};

Cinter.ShouldLoadRegistryEntryForUniverse = function (publisherCode, entryName) {
    var name = String(entryName || "").replace(/\\/g, "/");
    var base = name.split("/").pop().toLowerCase();
    // Universe menus need Cards.csv today.  Sets are derived from card UCIs and
    // set names while parsing Cards.csv.  Avoid reading massive recognition,
    // signature, price, and compact JSONL files into the browser at launch.
    return base === "cards.csv";
};


Cinter.ShouldLoadRegistryEntryForRecognition = function (publisherCode, entryName) {
    var name = String(entryName || "").replace(/\\/g, "/");
    var base = name.split("/").pop().toLowerCase();
    return base === "cardrecognitionindex.jsonl";
};

Cinter.ShouldLoadRegistryEntryForImageSignatures = function (publisherCode, entryName) {
    var name = String(entryName || "").replace(/\\/g, "/").toLowerCase();
    var base = name.split("/").pop();
    // Accept both the current compact registry name and older/generated variants.
    // Some generated registries include the publisher or compact suffix in the file name.
    return (base.indexOf("signature") >= 0 && base.indexOf("image") >= 0 && /\.jsonl?$/.test(base)) ||
        base === "cardimagesignatures.jsonl" || base === "card_image_signatures.jsonl" || base === "imagesignatures.jsonl";
};

Cinter.NormalizeImageSignatureHex = function (value) {
    if (value === null || value === undefined) return "";
    if (Array.isArray(value)) value = value.join("");
    if (typeof value === "object") {
        value = value.hex || value.hash || value.value || value.signature || "";
    }
    var s = String(value || "").trim().toLowerCase();
    if (!s) return "";
    s = s.replace(/^0x/, "").replace(/[^0-9a-f]/g, "");
    return s.length >= 8 ? s : "";
};

Cinter.AddImageSignatureData = function (publisherCode, data, sourceName) {
    publisherCode = String(publisherCode || "").trim().toUpperCase();
    if (!publisherCode || !data) return { ok: false, count: 0 };
    this.gIdentifireImageSignatureData = this.gIdentifireImageSignatureData || {};
    var store = this.gIdentifireImageSignatureData[publisherCode] || (this.gIdentifireImageSignatureData[publisherCode] = { records: [], byUci: {} });
    if (store.loadedSource === sourceName && store.records && store.records.length) return { ok: true, cached: true, count: store.records.length };

    var self = this;
    function clean(v) { return String(v === undefined || v === null ? "" : v).trim(); }
    function firstNonEmpty(row, names) {
        for (var i = 0; i < names.length; i++) {
            var path = String(names[i] || "").split(".");
            var cur = row;
            for (var p = 0; p < path.length && cur != null; p++) cur = cur[path[p]];
            if (cur !== undefined && cur !== null && clean(cur) !== "") return cur;
        }
        return "";
    }
    function normalizeHex(value) { return self.NormalizeImageSignatureHex ? self.NormalizeImageSignatureHex(value) : clean(value).toLowerCase().replace(/^0x/, "").replace(/[^0-9a-f]/g, ""); }
    function looksLikeUci(value) { return /^[A-Z0-9]{4,}[^\s]*#?\d*/i.test(clean(value)) && /[A-Z]{3,}/i.test(clean(value)); }
    function firstHexFromArray(values, preferredName) {
        if (!Array.isArray(values)) return "";
        preferredName = String(preferredName || "").toLowerCase();
        var generic = "";
        for (var i = 0; i < values.length; i++) {
            var item = values[i];
            if (item == null) continue;
            if (typeof item === "string" || typeof item === "number") {
                var h = normalizeHex(item);
                if (h && !generic) generic = h;
                continue;
            }
            if (typeof item === "object") {
                var alg = clean(item.algorithm || item.alg || item.kind || item.type || item.name || item.hash_type || item.hashType).toLowerCase();
                var h2 = normalizeHex(item.hex || item.hash || item.value || item.signature || item.bytes || item.bits);
                if (h2 && preferredName && alg && alg.indexOf(preferredName) >= 0) return h2;
                if (h2 && !generic) generic = h2;
            }
        }
        return generic;
    }
    function extractRows(payload) {
        var rows = [];
        var text = String(payload || "");
        try {
            var parsed = JSON.parse(text);
            if (Array.isArray(parsed)) return parsed;
            if (parsed && typeof parsed === "object") {
                var arrays = [parsed.records, parsed.signatures, parsed.image_signatures, parsed.imageSignatures, parsed.cards, parsed.data, parsed.items];
                for (var a = 0; a < arrays.length; a++) if (Array.isArray(arrays[a])) rows = rows.concat(arrays[a]);
                if (!rows.length) {
                    Object.keys(parsed).forEach(function (key) {
                        var value = parsed[key];
                        if (value && typeof value === "object" && !Array.isArray(value)) {
                            var row = Object.assign({}, value);
                            if (!row.uci && !row.registry_id && !row.registryId) row.uci = key;
                            rows.push(row);
                        }
                    });
                }
                if (rows.length) return rows;
            }
        } catch (_) { }
        var lines = text.split(/\r?\n/g);
        for (var i = 0; i < lines.length; i++) {
            var line = String(lines[i] || "").trim();
            if (!line) continue;
            try { rows.push(JSON.parse(line)); } catch (_) { }
        }
        return rows;
    }

    var records = [];
    var byUci = {};
    var rows = extractRows(data);
    for (var i = 0; i < rows.length; i++) {
        var row = rows[i] || {};
        var arrayRow = Array.isArray(row) ? row : null;
        if (arrayRow) {
            var mapped = {};
            for (var ai = 0; ai < arrayRow.length; ai++) {
                var av = arrayRow[ai];
                if (!mapped.uci && looksLikeUci(av)) mapped.uci = clean(av);
                var ah = normalizeHex(av);
                if (ah && !mapped.hash) mapped.hash = ah;
            }
            row = mapped;
        }
        var card = row.card || row.registry_card || row.registryCard || {};
        var sigObj = row.signature || row.signatures || row.image_signature || row.imageSignature || row.hashes || row.image_hashes || row.imageHashes || {};
        var sigArray = Array.isArray(sigObj) ? sigObj : (Array.isArray(row.signatures) ? row.signatures : (Array.isArray(row.hashes) ? row.hashes : null));
        var uci = clean(firstNonEmpty(row, ["registry_id", "registryId", "registry_uci", "registryUci", "registryIdString", "registry_id_string", "id", "card_id", "cardId", "image_id", "imageId", "uci", "UCI", "uci_string", "uciString", "card_uci", "cardUci", "cardUCI", "card.uci", "card.registry_id", "card.registryId", "card.id"]));
        if (!uci && card && typeof card === "object") uci = clean(card.uci || card.registry_id || card.registryId || card.id || "");
        if (!uci && arrayRow) {
            for (var ui = 0; ui < arrayRow.length; ui++) { if (looksLikeUci(arrayRow[ui])) { uci = clean(arrayRow[ui]); break; } }
        }
        if (!uci) continue;
        var ahash = normalizeHex(firstNonEmpty(row, ["ahash", "aHash", "ahash64", "aHash64", "a_hash", "average_hash", "averageHash", "avg_hash", "avgHash", "hash_a", "hashA", "a"]) || firstNonEmpty(sigObj, ["ahash", "aHash", "ahash64", "aHash64", "a_hash", "average_hash", "averageHash", "avg_hash", "avgHash", "hash_a", "hashA", "a"]) || firstHexFromArray(sigArray, "a"));
        var dhash = normalizeHex(firstNonEmpty(row, ["dhash", "dHash", "dhash64", "dHash64", "d_hash", "difference_hash", "differenceHash", "diff_hash", "diffHash", "hash_d", "hashD", "d"]) || firstNonEmpty(sigObj, ["dhash", "dHash", "dhash64", "dHash64", "d_hash", "difference_hash", "differenceHash", "diff_hash", "diffHash", "hash_d", "hashD", "d"]) || firstHexFromArray(sigArray, "d"));
        var phash = normalizeHex(firstNonEmpty(row, ["phash", "pHash", "phash64", "pHash64", "p_hash", "perceptual_hash", "perceptualHash", "hash_p", "hashP", "p"]) || firstNonEmpty(sigObj, ["phash", "pHash", "phash64", "pHash64", "p_hash", "perceptual_hash", "perceptualHash", "hash_p", "hashP", "p"]) || firstHexFromArray(sigArray, "p"));
        var generic = normalizeHex(firstNonEmpty(row, ["hash", "image_hash", "imageHash", "signature_hex", "signatureHex", "signature", "image_signature", "imageSignature", "hash64", "signature64", "value", "hex"]) || firstNonEmpty(sigObj, ["hash", "hex", "value", "image_hash", "imageHash", "signature_hex", "signatureHex", "hash64", "signature64"]) || firstHexFromArray(sigArray, ""));
        if (!ahash && !dhash && !phash && !generic) continue;
        var rec = {
            uci: uci,
            registry_id: uci,
            name: clean(row.name || row.card_name || row.cardName || card.name || card.card_name || card.cardName || ""),
            set: clean(row.set || row.set_code || row.setCode || card.set || card.set_code || card.setCode || ""),
            set_name: clean(row.set_name || row.setName || card.set_name || card.setName || ""),
            number: clean(row.number || row.collector_number || row.collectorNumber || card.number || card.collector_number || card.collectorNumber || ""),
            ahash: ahash,
            dhash: dhash,
            phash: phash,
            hash: generic
        };
        records.push(rec);
        if (!byUci[uci]) byUci[uci] = [];
        byUci[uci].push(rec);
    }
    store.records = records;
    store.byUci = byUci;
    store.loadedSource = sourceName || "";
    this._registryLoadLogState = this._registryLoadLogState || {};
    var logKey = "image-signatures:" + publisherCode + ":" + records.length + ":" + String(sourceName || "");
    if (!this._registryLoadLogState[logKey]) {
        this._registryLoadLogState[logKey] = true;
        console.log("[Cinter.Registry] loaded image signatures", publisherCode, "records=", records.length, "rows=", rows.length, "source=", sourceName || "embedded-plugin");
        if (!records.length && rows.length) console.warn("[Cinter.Registry] image signature rows found but none parsed; check field names", { publisher: publisherCode, source: sourceName || "embedded-plugin", sample: rows.slice(0, 2) });
    }
    return { ok: records.length > 0, count: records.length, rows: rows.length };
};

Cinter.AddRecognitionIndexData = function (publisherCode, data, sourceName) {
    publisherCode = String(publisherCode || "").trim().toUpperCase();
    if (!publisherCode || !data) return { ok: false, count: 0 };
    this.gIdentifireRecognitionData = this.gIdentifireRecognitionData || {};
    var store = this.gIdentifireRecognitionData[publisherCode] || (this.gIdentifireRecognitionData[publisherCode] = { records: [], byUci: {} });
    if (store.loadedSource === sourceName && store.records && store.records.length) return { ok: true, cached: true, count: store.records.length };

    var lines = String(data || "").split(/\r?\n/g);
    var records = [];
    var byUci = {};
    for (var i = 0; i < lines.length; i++) {
        var line = String(lines[i] || "").trim();
        if (!line) continue;
        try {
            var row = JSON.parse(line);
            var uci = String(row.registry_id || row.uci || row.registryId || "").trim();
            if (!uci) continue;
            var rec = {
                uci: uci,
                registry_id: uci,
                name: String(row.name || row.card_name || ""),
                normalized_name: String(row.normalized_name || row.normalizedName || ""),
                set: String(row.set || row.set_code || ""),
                set_name: String(row.set_name || row.setName || ""),
                number: String(row.number || row.collector_number || ""),
                image_large: String(row.image_large || row.image_url || row.image || ""),
                image_small: String(row.image_small || row.small_image || ""),
                search_text: String(row.search_text || row.searchText || row.name || ""),
                search_tokens: Array.isArray(row.search_tokens) ? row.search_tokens.slice(0, 80) : []
            };
            records.push(rec);
            byUci[uci] = rec;
        } catch (_) { }
    }
    store.records = records;
    store.byUci = byUci;
    store.loadedSource = sourceName || "";
    this._registryLoadLogState = this._registryLoadLogState || {};
    var logKey = "recognition:" + publisherCode + ":" + records.length;
    if (!this._registryLoadLogState[logKey]) {
        this._registryLoadLogState[logKey] = true;
        console.log("[Cinter.Registry] loaded recognition index", publisherCode, "records=", records.length, "source=", sourceName || "embedded-plugin");
    }
    return { ok: records.length > 0, count: records.length };
};


Cinter.ReleaseIdentifirePluginRegistryByteCopies = function (pluginOrPublisher, reason) {
    var plugin = this.GetRegistryPublisherPlugin ? this.GetRegistryPublisherPlugin(pluginOrPublisher) : null;
    if (!plugin && pluginOrPublisher && pluginOrPublisher.plugin_id) plugin = pluginOrPublisher;
    if (!plugin) return;
    if (plugin.__registryAsset) {
        // Keep the decoded template bundle itself registered for rendering, but do
        // not keep an extra Uint8Array copy of the compressed registry archive.
        // The bundle asset data URL remains the single source of truth and can be
        // decoded again if this publisher is selected later.
        delete plugin.__registryAsset.bytes;
        delete plugin.__registryAsset.bundle;
        plugin.__registryAsset.released = true;
        plugin.__registryAsset.release_reason = reason || "registry bytes parsed";
    }
    if (this.gIdentifireRegistryAssets) {
        var pub = String(plugin.publisher_code || "").toUpperCase();
        if (pub && this.gIdentifireRegistryAssets[pub]) {
            delete this.gIdentifireRegistryAssets[pub].bytes;
            delete this.gIdentifireRegistryAssets[pub].bundle;
            this.gIdentifireRegistryAssets[pub].released = true;
        }
        if (plugin.plugin_id && this.gIdentifireRegistryAssets[plugin.plugin_id]) {
            delete this.gIdentifireRegistryAssets[plugin.plugin_id].bytes;
            delete this.gIdentifireRegistryAssets[plugin.plugin_id].bundle;
            this.gIdentifireRegistryAssets[plugin.plugin_id].released = true;
        }
    }
};

Cinter.UnloadInactiveRegistryPublishers = function (activePublisher, reason) {
    var active = String(activePublisher || "").toUpperCase();
    if (!active) return;
    var data = this.gUCRegData || {};
    Object.keys(data).forEach((publisher) => {
        var pub = String(publisher || "").toUpperCase();
        if (pub && pub !== active) this.ClearRegistryPublisherRuntimeData && this.ClearRegistryPublisherRuntimeData(pub, reason || ("unloaded inactive registry; active=" + active));
    });
};

Cinter.LoadRegistryZipBytesForPublisher = function (publisherCode, bytes, sourceLabel, callback, options) {
    if (callback && typeof callback === "object" && options === undefined) { options = callback; callback = null; }
    options = options || {};
    var self = this;
    publisherCode = String(publisherCode || "").trim().toUpperCase();
    if (!publisherCode) {
        var missing = { ok: false, error: "missing publisher_code" };
        if (callback) callback(missing);
        return Promise.resolve(missing);
    }
    this.gUCRegData = this.gUCRegData || {};
    this._registryLoadedFingerprints = this._registryLoadedFingerprints || {};
    var fingerprint = this.ComputeRegistryBytesFingerprint ? this.ComputeRegistryBytesFingerprint(bytes) : String(bytes && bytes.length || 0);
    var oldFingerprint = this._registryLoadedFingerprints[publisherCode] || "";
    var forceReload = options.force === true || options.forceReload === true || (oldFingerprint && fingerprint && oldFingerprint !== fingerprint);
    if (forceReload) {
        this.ClearRegistryPublisherRuntimeData && this.ClearRegistryPublisherRuntimeData(publisherCode, options.reason || "registry bytes changed");
        if (this._registryZipLoadPromises) delete this._registryZipLoadPromises[publisherCode];
    }
    var wantRecognitionAtTop = options.load_recognition === true || options.loadRecognition === true || options.recognition === true;
    var recognitionStoreAtTop = this.gIdentifireRecognitionData && this.gIdentifireRecognitionData[publisherCode];
    var recognitionLoadedAtTop = !!(recognitionStoreAtTop && Array.isArray(recognitionStoreAtTop.records) && recognitionStoreAtTop.records.length);
    var signatureStoreAtTop = this.gIdentifireImageSignatureData && this.gIdentifireImageSignatureData[publisherCode];
    var imageSignaturesLoadedAtTop = !!(signatureStoreAtTop && Array.isArray(signatureStoreAtTop.records) && signatureStoreAtTop.records.length);
    if (!forceReload && this.gUCRegData[publisherCode] && this.gUCRegData[publisherCode].Cards && Array.isArray(this.gUCRegData[publisherCode].Cards.index) && this.gUCRegData[publisherCode].Cards.index.length && (!wantRecognitionAtTop || (recognitionLoadedAtTop && imageSignaturesLoadedAtTop))) {
        this.gActiveRegistryPublisher = publisherCode;
        var cachedCount = this.gUCRegData[publisherCode].Cards.index.length;
        var cached = { ok: true, publisher_code: publisherCode, cached: true, cards: cachedCount, recognition_records: recognitionLoadedAtTop ? recognitionStoreAtTop.records.length : 0, image_signature_records: imageSignaturesLoadedAtTop ? signatureStoreAtTop.records.length : 0 };
        if (callback) callback(cached);
        return Promise.resolve(cached);
    }
    if (!forceReload && wantRecognitionAtTop && this.gUCRegData[publisherCode] && this.gUCRegData[publisherCode].Cards && Array.isArray(this.gUCRegData[publisherCode].Cards.index) && this.gUCRegData[publisherCode].Cards.index.length && (!recognitionLoadedAtTop || !imageSignaturesLoadedAtTop)) {
        try { console.log("[Cinter.Registry] Cards.csv already loaded for", publisherCode, "but recognition assets are missing; re-reading embedded archive", { needRecognitionIndex: !recognitionLoadedAtTop, needImageSignatures: !imageSignaturesLoadedAtTop }); } catch (_) { }
    }
    if (!bytes || !bytes.length) {
        var empty = { ok: false, publisher_code: publisherCode, retryable: true, error: "missing embedded registry archive bytes" };
        if (callback) callback(empty);
        return Promise.resolve(empty);
    }
    this._registryZipLoadPromises = this._registryZipLoadPromises || {};
    if (!forceReload && this._registryZipLoadPromises[publisherCode]) {
        if (callback) this._registryZipLoadPromises[publisherCode].then(callback);
        return this._registryZipLoadPromises[publisherCode];
    }
    var promise = new Promise(function (resolve) {
        try {
            var jszip = new JSZip();
            var buffer = bytes instanceof Uint8Array ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes;
            jszip.loadAsync(new Blob([buffer], { type: 'application/zip' })).then(function (zip) {
                var entries = [];
                Object.keys(zip.files || {}).forEach(function (name) {
                    var entry = zip.files[name];
                    if (!entry || entry.dir) return;
                    var normalized = String(name || "").replace(/\\/g, "/").replace(/^\.\//, "");
                    var base = normalized.split("/").pop();
                    var belongsToPublisher = normalized.indexOf(publisherCode + "/") === 0 || normalized.indexOf("Registry/" + publisherCode + "/") === 0;
                    if (!belongsToPublisher && normalized.indexOf("/") >= 0) return;
                    var pathForParsing = belongsToPublisher ? normalized : (publisherCode + "/" + base);
                    var loadForUniverse = self.ShouldLoadRegistryEntryForUniverse(publisherCode, pathForParsing);
                    var wantRecognition = options.load_recognition === true || options.loadRecognition === true || options.recognition === true;
                    var loadForRecognition = wantRecognition && self.ShouldLoadRegistryEntryForRecognition && self.ShouldLoadRegistryEntryForRecognition(publisherCode, pathForParsing);
                    var loadForImageSignatures = wantRecognition && self.ShouldLoadRegistryEntryForImageSignatures && self.ShouldLoadRegistryEntryForImageSignatures(publisherCode, pathForParsing);
                    if (!loadForUniverse && !loadForRecognition && !loadForImageSignatures) return;
                    entries.push(entry.async('string').then(function (fileData) {
                        if (loadForUniverse) self.AddData(fileData, pathForParsing, sourceLabel || "embedded-plugin");
                        if (loadForRecognition && self.AddRecognitionIndexData) self.AddRecognitionIndexData(publisherCode, fileData, pathForParsing);
                        if (loadForImageSignatures && self.AddImageSignatureData) self.AddImageSignatureData(publisherCode, fileData, pathForParsing);
                    }));
                });
                Promise.all(entries).then(function () {
                    var count = 0;
                    try { count = (self.gUCRegData[publisherCode] && self.gUCRegData[publisherCode].Cards && self.gUCRegData[publisherCode].Cards.index || []).length; } catch (_) { count = 0; }
                    if (count > 0) {
                        self.gActiveRegistryPublisher = publisherCode;
                        self._registryLoadedFingerprints = self._registryLoadedFingerprints || {};
                        self._registryLoadedFingerprints[publisherCode] = fingerprint;
                        self._registryLoadStates = self._registryLoadStates || {};
                        self._registryLoadStates[publisherCode] = { status: "loaded", publisher_code: publisherCode, cards: count, entries: entries.length, fingerprint: fingerprint, source: sourceLabel || "embedded-plugin", time: Date.now() };
                    }
                    self._registryLoadLogState = self._registryLoadLogState || {};
                    var loadKey = "registry:" + publisherCode + ":" + count + ":" + entries.length + ":" + fingerprint;
                    if (!self._registryLoadLogState[loadKey]) {
                        self._registryLoadLogState[loadKey] = true;
                        console.log("[Cinter.Registry] loaded embedded plugin registry", publisherCode, "entries=", entries.length, "cards=", count, "source=", sourceLabel || "embedded-plugin");
                    }
                    if (count > 0 && options.unload_others === true && self.UnloadInactiveRegistryPublishers) self.UnloadInactiveRegistryPublishers(publisherCode, "active registry loaded");
                    if (self.ReleaseIdentifirePluginRegistryByteCopies) self.ReleaseIdentifirePluginRegistryByteCopies(publisherCode, "registry archive parsed");
                    if (self._registryZipLoadPromises) delete self._registryZipLoadPromises[publisherCode];
                    resolve({ ok: count > 0, retryable: count <= 0, publisher_code: publisherCode, source: sourceLabel || "embedded-plugin", count: entries.length, cards: count, fingerprint: fingerprint });
                }).catch(function (e) {
                    console.warn("[Cinter.Registry] failed reading embedded registry", publisherCode, e);
                    if (self._registryZipLoadPromises) delete self._registryZipLoadPromises[publisherCode];
                    resolve({ ok: false, retryable: true, publisher_code: publisherCode, source: sourceLabel || "embedded-plugin", error: String(e) });
                });
            }).catch(function (e) {
                console.warn("[Cinter.Registry] failed opening embedded registry zip", publisherCode, sourceLabel, e);
                if (self._registryZipLoadPromises) delete self._registryZipLoadPromises[publisherCode];
                resolve({ ok: false, retryable: true, publisher_code: publisherCode, source: sourceLabel || "embedded-plugin", error: String(e) });
            });
        } catch (e) {
            console.warn("[Cinter.Registry] embedded registry exception", publisherCode, sourceLabel, e);
            if (self._registryZipLoadPromises) delete self._registryZipLoadPromises[publisherCode];
            resolve({ ok: false, retryable: true, publisher_code: publisherCode, source: sourceLabel || "embedded-plugin", error: String(e) });
        }
    });
    this._registryZipLoadPromises[publisherCode] = promise;
    if (callback) promise.then(callback);
    return promise;
};

Cinter.GetRegistryPublisherPlugin = function (publisherOrPlugin) {
    var key = String(publisherOrPlugin || "").trim();
    if (!key) return null;
    var plugin = this.GetIdentifirePlugin ? this.GetIdentifirePlugin(key) : null;
    if (plugin) return plugin;
    var upper = key.toUpperCase();
    var plugins = this.GetIdentifirePlugins ? this.GetIdentifirePlugins() : [];
    for (var i = 0; i < plugins.length; i++) {
        var p = plugins[i] || {};
        if (String(p.publisher_code || "").toUpperCase() === upper || String(p.uci_type_code || "").toUpperCase() === upper) return p;
    }
    return null;
};

Cinter.SetActiveRegistryPublisher = function (publisherOrPlugin, callback) {
    var plugin = this.GetRegistryPublisherPlugin ? this.GetRegistryPublisherPlugin(publisherOrPlugin) : null;
    if (!plugin) {
        var missing = { ok: false, error: "unknown registry publisher", publisher_code: String(publisherOrPlugin || "") };
        if (callback) callback(missing);
        return Promise.resolve(missing);
    }
    this.gActiveRegistryPublisher = String(plugin.publisher_code || "").toUpperCase();
    if (this.SetCurrentIdentifirePlugin) this.SetCurrentIdentifirePlugin(plugin.plugin_id || plugin.publisher_code);
    return this.LoadIdentifirePluginRegistry(plugin, callback, { unload_others: true, load_recognition: false, reason: 'active registry publisher changed' });
};

Cinter.GetFirstRegistryUCIForPublisher = function (publisherCode) {
    var pub = this.gUCRegData && this.gUCRegData[String(publisherCode || "").toUpperCase()];
    var index = pub && pub.Cards && Array.isArray(pub.Cards.index) ? pub.Cards.index : [];
    return index.length ? index[0] : "";
};

Cinter.LoadIdentifirePluginRegistry = function (pluginOrMode, callback, options) {
    if (callback && typeof callback === "object" && options === undefined) { options = callback; callback = null; }
    options = options || {};
    var self = this;
    var plugin = this.GetIdentifirePlugin(pluginOrMode);
    // Only an omitted selector means "current plugin".  An explicit descriptor
    // or id that cannot be resolved is a real error; never redirect it to a
    // different publisher because that hides the failing preflight target.
    if (!plugin && (pluginOrMode === undefined || pluginOrMode === null || String(pluginOrMode).trim() === "")) {
        plugin = this.GetCurrentIdentifirePlugin();
    }
    if (!plugin) {
        var missing = { ok: false, error: "missing Identifire plugin: " + String(pluginOrMode && (pluginOrMode.plugin_id || pluginOrMode.id) || pluginOrMode || "") };
        if (callback) callback(missing);
        return Promise.resolve(missing);
    }
    if (this.IsHostedBrowser()) {
        return PublicRegistrySearch.load(this).then(archive=>PublicRegistrySearch.publisher(this,archive,plugin.publisher_code)).then(data=>{
            self.gUCRegData = self.gUCRegData || {};
            self.gUCRegData[plugin.publisher_code] = data;
            self.gActiveRegistryPublisher = plugin.publisher_code;
            var result={ok:true,publisher_code:plugin.publisher_code,cards:data.Cards.index.length};
            if (callback) callback(result);
            return result;
        }).catch(error=>{
            var failed={ok:false,publisher_code:plugin.publisher_code,error:String(error.message || error)};
            if (callback) callback(failed);
            return failed;
        });
    }
    if (window.CINTERFORGE_DESKTOP_HOST === true && this.gDesktopDevelopmentAccess === true) {
        var url = '/card-service/identifire/registry?publisher=' + encodeURIComponent(plugin.publisher_code);
        return fetch(url, {cache: 'no-store', credentials: 'same-origin'}).then(async function (response) {
            if (!response.ok) throw new Error('UCReg ' + response.status + ': ' + await response.text());
            var bytes = new Uint8Array(await response.arrayBuffer());
            return self.LoadRegistryZipBytesForPublisher(plugin.publisher_code, bytes, url, callback, options);
        }, function (error) { throw error; }).catch(function (error) {
            var failed = {ok: false, plugin_id: plugin.plugin_id, publisher_code: plugin.publisher_code, error: String(error.message || error)};
            console.error('[Identifire] prepared registry load failed', failed);
            if (callback) callback(failed);
            return failed;
        });
    }
    return this.EnsureIdentifirePluginBundleLoaded(plugin, null, options).then(function (result) {
        if (!result || result.ok === false || !result.registryAsset) {
            var failed = Object.assign({ ok: false, retryable: true, plugin_id: plugin.plugin_id, publisher_code: plugin.publisher_code }, result || {}, { error: (result && result.error) || "registry asset unavailable" });
            if (callback) callback(failed);
            return failed;
        }
        if ((!result.registryAsset.bytes || !result.registryAsset.bytes.length) && result.bundle && self.GetIdentifireRegistryAssetFromBundle) {
            var freshAsset = self.GetIdentifireRegistryAssetFromBundle(plugin, result.bundle);
            if (freshAsset && freshAsset.bytes && freshAsset.bytes.length) result.registryAsset = freshAsset;
        }
        if (!result.registryAsset.bytes || !result.registryAsset.bytes.length) {
            var noBytes = { ok: false, retryable: true, plugin_id: plugin.plugin_id, publisher_code: plugin.publisher_code, error: 'embedded registry archive bytes unavailable' };
            if (callback) callback(noBytes);
            return noBytes;
        }
        return self.LoadRegistryZipBytesForPublisher(plugin.publisher_code, result.registryAsset.bytes, "plugin-card://" + plugin.plugin_id + "/" + result.registryAsset.asset_path, callback, options);
    });
};


Cinter.LoadIdentifirePluginRegistriesFromBundles = function (callback, options) {
    if (callback && typeof callback === "object" && options === undefined) { options = callback; callback = null; }
    options = options || {};
    this.EnsureBuiltInIdentifirePluginsRegistered && this.EnsureBuiltInIdentifirePluginsRegistered();
    var plugins = this.GetRegistryLoadTargets ? this.GetRegistryLoadTargets(options) : (this.GetIdentifirePlugins ? this.GetIdentifirePlugins() : []);
    var self = this;
    var results = [];

    // Load sequentially.  JSZip inflates archives in memory; parallel publisher
    // loads are exactly how we get runaway memory and app restarts.
    var chain = Promise.resolve();
    plugins.forEach(function (plugin) {
        chain = chain.then(function () {
            var pub = String(plugin.publisher_code || "").toUpperCase();
            if (options.force !== true && pub && self.HasRegistryCardsForPublisher && self.HasRegistryCardsForPublisher(pub)) {
                var cached = { ok: true, cached: true, plugin_id: plugin.plugin_id, publisher_code: pub, cards: (self.gUCRegData[pub].Cards.index || []).length };
                results.push(cached);
                return cached;
            }
            return self.LoadIdentifirePluginRegistry(plugin, null, options).catch(function (error) {
                console.warn("[Cinter.Registry] registry load failed", plugin && plugin.plugin_id, error);
                return { ok: false, retryable: true, plugin_id: plugin && plugin.plugin_id, publisher_code: plugin && plugin.publisher_code, error: String(error) };
            }).then(function (result) {
                results.push(result);
                return result;
            });
        });
    });
    return chain.then(function () {
        var summary = results.map(function (r) { return { publisher: r.publisher_code, ok: r.ok, cards: r.cards || 0, cached: !!r.cached, retryable: !!r.retryable }; });
        console.log("[Cinter.Registry] plugin registry load pass complete", summary);
        if (callback) callback(results);
        return results;
    });
};

Cinter.HasAnyRegistryCardsLoaded = function () {
    var data = this.gUCRegData || {};
    var publishers = Object.keys(data);
    for (var i = 0; i < publishers.length; i++) {
        var cards = data[publishers[i]] && data[publishers[i]].Cards;
        if (cards && Array.isArray(cards.index) && cards.index.length) return true;
    }
    return false;
};

Cinter.CanLoadTemplateBundleRegistries = function () {
    return Array.isArray(this.gTemplateList) && this.gTemplateList.length > 0;
};

Cinter.EnsurePluginRegistryDataLoaded = function (callback, options) {
    options = options || {};
    this.gUCRegData = this.gUCRegData || {};

    // Installed Identifire targets come from CinterSteam's native feature inventory.
    // app_mode/template initialization can reach this function before that async
    // inventory has loaded; treating the temporary empty projection as a failed
    // registry pass caused the 20-pass startup retry storm.  Resolve the native
    // inventory first, then make exactly one target decision from that snapshot.
    var installedContent = window.CinterForgeSteam && window.CinterForgeSteam.installedContent;
    if (options._installedInventoryReady !== true && installedContent && typeof installedContent.loadManifest === "function") {
        var self = this;
        return Promise.resolve(installedContent.loadManifest(false)).then(function () {
            var nextOptions = Object.assign({}, options, { _installedInventoryReady: true });
            return self.EnsurePluginRegistryDataLoaded(callback, nextOptions);
        });
    }
    try { this.EnsureBuiltInIdentifirePluginsRegistered && this.EnsureBuiltInIdentifirePluginsRegistered(); }
    catch (e) { console.warn("[Cinter.Registry] Identifire plugin registration failed", e); }

    if (!this.CanLoadTemplateBundleRegistries || !this.CanLoadTemplateBundleRegistries()) {
        this._registryLoadDeferredUntilTemplates = true;
        var deferred = { ok: false, deferred: true, retryable: true, reason: "template list not loaded yet" };
        if (options.retry !== false) this.ScheduleRegistryLoadRetry && this.ScheduleRegistryLoadRetry(options, deferred.reason);
        if (callback) setTimeout(function () { callback(deferred); }, 0);
        return Promise.resolve(deferred);
    }

    var registryTargets = this.GetRegistryLoadTargets ? this.GetRegistryLoadTargets(options) : [];
    if (registryTargets.length === 0) {
        var noTargets = { ok: true, cached: true, data: this.gUCRegData, missing: [], targets: [] };
        this._registryLoadRetryAttempts = 0;
        if (this._registryLoadRetryTimer) { clearTimeout(this._registryLoadRetryTimer); this._registryLoadRetryTimer = null; }
        if (callback) setTimeout(function () { callback(noTargets); }, 0);
        return Promise.resolve(noTargets);
    }

    var missingPublishers = this.GetMissingRegistryPublishers ? this.GetMissingRegistryPublishers(options) : [];
    if (missingPublishers.length === 0 && options.force !== true) {
        var loaded = { ok: true, cached: true, data: this.gUCRegData, missing: [] };
        if (callback) setTimeout(function () { callback(loaded); }, 0);
        return Promise.resolve(loaded);
    }

    // Never start a second JSZip/template-card decode pass while one is already
    // active.  A forced retry should wait for the current pass, not duplicate the
    // 90MB registry archive in memory.
    if (this._pluginRegistryDataLoadPromise) {
        if (callback) this._pluginRegistryDataLoadPromise.then(callback);
        return this._pluginRegistryDataLoadPromise;
    }

    if (options.force === true) {
        var targets = this.GetRegistryLoadTargets ? this.GetRegistryLoadTargets(options) : [];
        for (var t = 0; t < targets.length; t++) this.ClearIdentifirePluginRuntimeCaches && this.ClearIdentifirePluginRuntimeCaches(targets[t], options.reason || "forced registry reload");
    }


    var self = this;
    if (!this.LoadIdentifirePluginRegistriesFromBundles) {
        var unavailable = { ok: false, error: "registry bundle loader unavailable" };
        if (callback) setTimeout(function () { callback(unavailable); }, 0);
        return Promise.resolve(unavailable);
    }

    this._pluginRegistryDataLoadPromise = this.LoadIdentifirePluginRegistriesFromBundles(null, options).then(function (results) {
        var stillMissing = self.GetMissingRegistryPublishers ? self.GetMissingRegistryPublishers(options) : [];
        var any = self.HasAnyRegistryCardsLoaded ? self.HasAnyRegistryCardsLoaded() : false;
        // A requested registry pass succeeds only when every requested publisher
        // is present.  Zero targets are handled before this load path; an empty
        // result here must never convert a failed preflight into success.
        var requestedTargets = self.GetRegistryLoadTargets ? self.GetRegistryLoadTargets(options) : [];
        var ok = requestedTargets.length > 0 && stillMissing.length === 0 && any;
        var loadedPublishers = [];
        try {
            var keys = Object.keys(self.gUCRegData || {});
            for (var lp = 0; lp < keys.length; lp++) {
                if (self.HasRegistryCardsForPublisher && self.HasRegistryCardsForPublisher(keys[lp])) loadedPublishers.push(keys[lp]);
            }
        } catch (_) { }
        var payload = { ok: ok, partial: any && stillMissing.length > 0, results: results || [], missing: stillMissing, loaded_publishers: loadedPublishers, data: self.gUCRegData || {} };
        self._pluginRegistryDataLoadPromise = null;
        if (ok) {
            self._registryLoadRetryAttempts = 0;
            if (self._registryLoadRetryTimer) { clearTimeout(self._registryLoadRetryTimer); self._registryLoadRetryTimer = null; }
        }
        try { document.dispatchEvent(new CustomEvent("cinter:registry-data-loaded", { detail: payload })); } catch (_) { }
        if (!ok && options.retry !== false) self.ScheduleRegistryLoadRetry && self.ScheduleRegistryLoadRetry(options, "registry publishers missing: " + stillMissing.join(","));
        if (callback) callback(payload);
        return payload;
    }).catch(function (e) {
        console.warn("[Cinter.Registry] plugin registry bundle load failed", e);
        self._pluginRegistryDataLoadPromise = null;
        var payload = { ok: false, retryable: true, error: String(e) };
        try { document.dispatchEvent(new CustomEvent("cinter:registry-data-loaded", { detail: payload })); } catch (_) { }
        if (options.retry !== false) self.ScheduleRegistryLoadRetry && self.ScheduleRegistryLoadRetry(options, "registry load exception");
        if (callback) callback(payload);
        return payload;
    });
    return this._pluginRegistryDataLoadPromise;
};

Cinter.LoadDatabase = function (callback) {
    /*
    The historical database stage runs before app_mode, template cards, and the
    native installed-content inventory exist.  Registry bytes are plugin-owned,
    so there is nothing authoritative to load at this point.  Initialize the
    container only; InitializeRegistryPreflight performs the mandatory load and
    validation after those prerequisites are ready.
    */
    this.gUCRegData = this.gUCRegData || {};
    if (callback) callback();
};
/*
// Adds registry CSV data to gCinter.gUCRegData.
//
// The old database.zip format was positional CSV.  The new publisher archives
// contain header-based Cards.csv/Sets.csv files, and they also contain many
// non-navigation artifacts.  This function accepts both formats:
//
//   old: UCI,Name,Type,SetName,ImageURL,CardFileName,CroppedImageURL
//   new: header-driven Cards.csv with UCI/CardName/CardType/SetName/Image fields
//
// Prices, signatures, recognition indices, and compact JSONL files are ignored
// here; they belong to search/recognition/price systems, not Universe menus.
*/
Cinter._parseRegistryCsvLine = function (line) {
    var out = [];
    var cur = "";
    var inQuotes = false;
    line = String(line || "");
    for (var i = 0; i < line.length; i++) {
        var ch = line.charAt(i);
        if (ch === '"') {
            if (inQuotes && line.charAt(i + 1) === '"') {
                cur += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === ',' && !inQuotes) {
            out.push(cur);
            cur = "";
        } else {
            cur += ch;
        }
    }
    out.push(cur);
    return out;
}


Cinter._parseRegistryCsvRows = function (text) {
    var rows = [];
    var row = [];
    var cur = "";
    var inQuotes = false;
    text = String(text || "").replace(/^\uFEFF/, "");

    for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        if (ch === '"') {
            if (inQuotes && text.charAt(i + 1) === '"') {
                cur += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === ',' && !inQuotes) {
            row.push(cur);
            cur = "";
        } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
            row.push(cur);
            cur = "";
            var hasValue = false;
            for (var c = 0; c < row.length; c++) {
                if (String(row[c] || "").trim() !== "") { hasValue = true; break; }
            }
            if (hasValue) rows.push(row);
            row = [];
            if (ch === '\r' && text.charAt(i + 1) === '\n') i++;
        } else {
            cur += ch;
        }
    }

    row.push(cur);
    var hasTailValue = false;
    for (var t = 0; t < row.length; t++) {
        if (String(row[t] || "").trim() !== "") { hasTailValue = true; break; }
    }
    if (hasTailValue) rows.push(row);
    return rows;
}

Cinter._normalizeRegistryCsvHeader = function (value) {
    return String(value || "").trim().replace(/^\uFEFF/, "").replace(/[^A-Za-z0-9]+/g, "").toLowerCase();
}

Cinter._rowValueByNames = function (rowObject, names) {
    for (var i = 0; i < names.length; i++) {
        var key = this._normalizeRegistryCsvHeader(names[i]);
        if (rowObject && rowObject[key] !== undefined && rowObject[key] !== null && String(rowObject[key]).trim() !== "") {
            return rowObject[key];
        }
    }
    return "";
}

Cinter._addRegistryCardRow = function (rowObject, sourceName, fallbackValues) {
    var uciValue = this._rowValueByNames(rowObject, ["UCI", "CardUCI", "Card UCI", "uci_string", "uci"]);
    var name = this._rowValueByNames(rowObject, ["CardName", "Card Name", "Name", "name", "card_name"]);
    var cardType = this._rowValueByNames(rowObject, ["CardType", "Card Type", "Type", "type", "card_type"]);
    var setName = this._rowValueByNames(rowObject, ["SetName", "Set Name", "set_name", "Set"]);
    var cardUri = this._rowValueByNames(rowObject, ["ImageURL", "Image URL", "ImageURI", "Image URI", "image_url", "image_uri", "image_large", "image_normal", "ImageUrl", "imageUrl", "CardURI", "card_uri", "LargeImage", "images.large", "Large"]);
    var cardFileName = this._rowValueByNames(rowObject, ["CardFileName", "Card File Name", "card_file_name", "registry_image_filename", "FileName", "file_name", "filename"]);
    var croppedUri = this._rowValueByNames(rowObject, ["CroppedImageURL", "Cropped Image URL", "CroppedImageURI", "Cropped Image URI", "image_url_cropped", "image_uri_cropped", "image_art_crop", "ImageUrlCropped", "cropped_image_url", "SmallImageURL", "Small Image URL", "SmallImage", "images.small", "Small"]);
    var setCodeFromRow = this._rowValueByNames(rowObject, ["SetCode", "Set Code", "set_code"]);
    var yearFromRow = this._rowValueByNames(rowObject, ["Year", "year", "ReleaseYear", "Release Year"]);

    if (!uciValue && fallbackValues && fallbackValues.length >= 4) {
        uciValue = fallbackValues[0] || "";
        name = fallbackValues[1] || name;
        cardType = fallbackValues[2] || cardType;
        setName = fallbackValues[3] || setName;
        cardUri = fallbackValues.length > 4 ? (fallbackValues[4] || cardUri) : cardUri;
        cardFileName = fallbackValues.length > 5 ? (fallbackValues[5] || cardFileName) : cardFileName;
        croppedUri = fallbackValues.length > 6 ? (fallbackValues[6] || croppedUri) : croppedUri;
    }

    var cardUci;
    try {
        cardUci = new UCI(String(uciValue || ""));
    } catch (e) {
        return { ok: false, reason: e && e.message ? e.message : String(e), uci: String(uciValue || "") };
    }

    var publisher = String(cardUci.publisher);
    var cardKey = cardUci.getCardUCIString();
    var setCode = String(setCodeFromRow || cardUci.identifier || cardUci.set_code || "");
    var year = String(yearFromRow || cardUci.year || "0");
    var setUciString = cardUci.is_source_registry_uci ? (publisher + cardUci.type_code + String(year) + setCode) : (publisher + cardUci.type_code + setCode);

    if (this.gUCRegData[publisher] === undefined) this.gUCRegData[publisher] = {};
    if (this.gUCRegData[publisher].Cards === undefined) this.gUCRegData[publisher].Cards = {};
    if (this.gUCRegData[publisher].Cards.index === undefined) this.gUCRegData[publisher].Cards.index = [];
    if (this.gUCRegData[publisher].Sets === undefined) this.gUCRegData[publisher].Sets = {};
    if (this.gUCRegData[publisher].Sets[year] === undefined) this.gUCRegData[publisher].Sets[year] = {};
    if (this.gUCRegData[publisher].startYear === undefined || String(this.gUCRegData[publisher].startYear) === "0") this.gUCRegData[publisher].startYear = year;

    var uciData = new UCIData();
    uciData.init(cardUci, name, cardType, setName);
    uciData.card_uri = cardUri;
    uciData.image_url = cardUri;
    uciData.imageUrl = cardUri;
    uciData.image_uri = cardUri;
    uciData.card_file_name = cardFileName;
    uciData.cardFileName = cardFileName;
    uciData.image_uri_cropped = croppedUri;
    uciData.image_url_cropped = croppedUri;
    uciData.set_code = setCode;
    uciData.year = year;
    uciData.source_file = sourceName || "";
    uciData.raw = rowObject || {};

    if (!this.gUCRegData[publisher].Cards[cardKey]) {
        this.gUCRegData[publisher].Cards.index.push(cardKey);
    }
    this.gUCRegData[publisher].Cards[cardKey] = uciData;

    if (this.gUCRegData[publisher].Sets[year][setUciString] === undefined) {
        this.gUCRegData[publisher].Sets[year][setUciString] = {
            set_count: 0,
            set_offset: 0,
            set_name: setName || setCode,
            set_code: setCode,
            set_uci: setUciString,
            first_card_uci: cardKey,
            cards: []
        };
    }
    var setEntry = this.gUCRegData[publisher].Sets[year][setUciString];
    if (setEntry.cards.indexOf(cardKey) < 0) {
        setEntry.cards.push(cardKey);
        setEntry.set_count = setEntry.cards.length;
    }
    if (!setEntry.first_card_uci) setEntry.first_card_uci = cardKey;
    if (!setEntry.set_name && setName) setEntry.set_name = setName;

    return { ok: true, publisher: publisher, uci: cardKey };
}

Cinter.AddData = function (data, sourceName, sourceZipUrl) {
    sourceName = String(sourceName || "");
    var lowerSource = sourceName.toLowerCase();

    if (lowerSource && lowerSource.indexOf("cards.csv") < 0) {
        return;
    }

    /*
    IMPORTANT: use the real CSV row parser here.  KONAMI/Yu-Gi-Oh card text
    contains quoted embedded newlines and commas.  Splitting Cards.csv with
    text.split("\n") turns rules text into fake card rows and makes the UCI
    parser reject thousands of perfectly valid records.
    */
    var rows = this._parseRegistryCsvRows(data || "");
    if (!rows.length) return;

    var headerValues = rows[0] || [];
    var headerMap = {};
    var hasHeader = false;
    for (var h = 0; h < headerValues.length; h++) {
        var normalized = this._normalizeRegistryCsvHeader(headerValues[h]);
        if (!normalized) continue;
        headerMap[normalized] = h;
        if (normalized === "uci" || normalized === "carduci" || normalized === "cardname" || normalized === "cardfilename") hasHeader = true;
    }

    var skippedCount = 0;
    var skippedExamples = [];
    var addedCount = 0;
    var startRow = hasHeader ? 1 : 0;

    for (var r = startRow; r < rows.length; r++) {
        var values = Array.isArray(rows[r]) ? rows[r] : [];
        var hasValue = false;
        for (var vi = 0; vi < values.length; vi++) {
            if (String(values[vi] || "").trim() !== "") { hasValue = true; break; }
        }
        if (!hasValue) continue;

        var rowObject = {};
        if (hasHeader) {
            Object.keys(headerMap).forEach(function (key) {
                rowObject[key] = values[headerMap[key]] !== undefined ? values[headerMap[key]] : "";
            });
        }

        var result = this._addRegistryCardRow(rowObject, sourceName, hasHeader ? null : values);
        if (result.ok) {
            addedCount++;
        } else {
            skippedCount++;
            if (skippedExamples.length < 5) {
                skippedExamples.push({ row: r + 1, uci: result.uci, error: result.reason });
            }
        }
    }

    if (addedCount > 0) {
        this._registryLoadLogState = this._registryLoadLogState || {};
        var addKey = "adddata:" + String(sourceName || sourceZipUrl || "database") + ":" + addedCount;
        if (!this._registryLoadLogState[addKey]) {
            this._registryLoadLogState[addKey] = true;
            console.log("[Cinter.AddData] loaded registry cards", { source: sourceName || sourceZipUrl || "database", cards: addedCount });
        }
    }
    if (skippedCount) {
        console.warn("[Cinter.AddData] skipped unsupported/legacy registry rows", {
            source: sourceName || sourceZipUrl || "database",
            count: skippedCount,
            examples: skippedExamples
        });
    }
}

/*
Stage Manager
*/
Cinter.InitializeStage = function () {
    if (this.g3D && typeof this.g3D.SuspendRendering === "function") this.g3D.SuspendRendering("Cinter.InitializeStage");
    document.getElementById("ThreeDContainerMaster").style.display = 'none';
    document.getElementById("HTMLTargetFrame").style.display = 'none';
    document.getElementById("MouseBlocker").style.height = '0%';
    document.getElementById("MouseBlocker").style.display = 'none';
    // document.getElementById("CustomDialogFrame").style.display = 'none';
    // document.getElementById("CustomDialogFrame2").style.display = 'none';
}
Cinter.Show3D = function (folder) {
    if (this.g3D && typeof this.g3D.ResumeRendering === "function") this.g3D.ResumeRendering("Cinter.Show3D");
    document.getElementById("ThreeDContainerMaster").style.display = 'initial';
    document.getElementById("ZoomifyContainerMaster").style.display = 'none';
    document.getElementById("HTMLTargetFrame").style.display = 'none';
    document.getElementById("SplashFrame").style.display = 'none';
}
Cinter.ShowZoomify = function () {
    if (this.g3D && typeof this.g3D.SuspendRendering === "function") this.g3D.SuspendRendering("Cinter.ShowZoomify");
    document.getElementById("ThreeDContainerMaster").style.display = 'none';
    document.getElementById("ZoomifyContainerMaster").style.display = 'initial';
    document.getElementById("HTMLTargetFrame").style.display = 'none';
    document.getElementById("SplashFrame").style.display = 'none';
}
Cinter.ShowHTML = function () {
    if (this.g3D && typeof this.g3D.SuspendRendering === "function") this.g3D.SuspendRendering("Cinter.ShowHTML");
    document.getElementById("ThreeDContainerMaster").style.display = 'none';
    document.getElementById("ZoomifyContainerMaster").style.display = 'none';
    document.getElementById("HTMLTargetFrame").style.display = 'initial';
    document.getElementById("SplashFrame").style.display = 'none';
}

/*
Opens given folder in Finder?/Explorer
*/

Cinter.OpenFolder = function (folder_name) {
    console.log("OpenFolder")

    var url = this.viewerServiceBase + "/of?" + folder_name;
    // console.log("Opening folder...")

    var self = this
    this.DownloadItem(url, url, 'json', (response, path_written, url_retrieved) => {
        self.UpdateStatus("Folder Opened: " + folder_name)
    })
}

/*
Shared Source Card import contract.

Drop targets remain workspace-local: Forge and Identifire receive the drop, this
helper classifies and saves/reuses a typed Source Card, then reports status
without switching to Collection. Collection will discover the card on its next
normal refresh because storage is still Cards/<Publisher>/<TYPE>/<YYYYMMDD>.
*/
Cinter.SourceAssetTypeCodeForFamily = function (family) {
    var key = String(family || "").trim().toLowerCase();
    var map = { "3d": "SRC3", "audio": "SRCA", "file": "SRCF", "image": "SRCI", "text": "SRCT", "video": "SRCV" };
    return map[key] || "SRCF";
};

Cinter.SourceAssetCategoryForFamily = function (family) {
    var key = String(family || "").trim().toLowerCase();
    if (key === "3d") return "source-3d";
    if (key === "audio") return "source-audio";
    if (key === "image") return "source-image";
    if (key === "text") return "source-text";
    if (key === "video") return "source-video";
    return "source-file";
};

Cinter.ClassifySourceAsset = function (fileInfo, file) {
    fileInfo = fileInfo || {};
    var name = String(fileInfo.name || fileInfo.fileName || fileInfo.file_name || (file && file.name) || "").trim();
    var mime = String(fileInfo.type || fileInfo.mime || fileInfo.mimeType || (file && file.type) || "").trim().toLowerCase();
    var ext = "";
    var dot = name.lastIndexOf(".");
    if (dot >= 0) ext = name.substring(dot + 1).toLowerCase();

    var image = { jpg: 1, jpeg: 1, png: 1, heic: 1, webp: 1, gif: 1, tif: 1, tiff: 1, bmp: 1 };
    var text = { txt: 1, md: 1, markdown: 1, json: 1, csv: 1, html: 1, htm: 1, xml: 1, js: 1, css: 1, yaml: 1, yml: 1, toml: 1 };
    var model3d = { usdz: 1, usd: 1, usda: 1, usdc: 1, glb: 1, gltf: 1, obj: 1, fbx: 1, dae: 1, stl: 1 };
    var audio = { wav: 1, mp3: 1, m4a: 1, aac: 1, ogg: 1, flac: 1, aiff: 1, aif: 1 };
    var video = { mp4: 1, mov: 1, webm: 1, m4v: 1, avi: 1, mkv: 1 };

    var family = "file";
    if (mime.indexOf("image/") === 0 || image[ext]) family = "image";
    else if (mime.indexOf("text/") === 0 || text[ext] || mime.indexOf("json") >= 0 || mime.indexOf("xml") >= 0) family = "text";
    else if (mime.indexOf("audio/") === 0 || audio[ext]) family = "audio";
    else if (mime.indexOf("video/") === 0 || video[ext]) family = "video";
    else if (model3d[ext] || mime.indexOf("model/") === 0) family = "3d";

    var typeCode = this.SourceAssetTypeCodeForFamily(family);
    return {
        family: family,
        sourceFamily: family,
        typeCode: typeCode,
        uciType: typeCode,
        category: this.SourceAssetCategoryForFamily(family),
        originalFilename: name || "imported-source",
        mimeType: mime || "application/octet-stream",
        extension: ext
    };
};

Cinter.ComputeBlobSHA256 = function (blob) {
    if (!blob || !window.crypto || !window.crypto.subtle || typeof blob.arrayBuffer !== "function") {
        return Promise.resolve("");
    }
    return blob.arrayBuffer().then(function (buffer) {
        return window.crypto.subtle.digest("SHA-256", buffer);
    }).then(function (digest) {
        var bytes = new Uint8Array(digest);
        var out = "";
        for (var i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
        return out;
    }).catch(function () { return ""; });
};


Cinter.SourceImportCropVersion = "crop-v6";

Cinter.SourceImportKeyForFile = function (fileInfo, sha256, blob) {
    fileInfo = fileInfo || {};
    var sourcePath = String(fileInfo.path || fileInfo.filePath || fileInfo.absolutePath || fileInfo.webkitRelativePath || fileInfo.src_path || fileInfo.source_path || "").trim();
    var name = String(fileInfo.name || fileInfo.fileName || fileInfo.file_name || "").trim();
    var size = blob && blob.size ? String(blob.size) : String(fileInfo.size || "");
    var modified = String(fileInfo.lastModified || fileInfo.last_modified || fileInfo.modified || "");
    var isImage = String((blob && blob.type) || fileInfo.mimeType || fileInfo.mime_type || "").toLowerCase().indexOf("image/") === 0;
    var version = isImage ? (":" + String(this.SourceImportCropVersion || "crop-v1")) : ":raw-v1";
    if (sourcePath) return "path:" + sourcePath + version;
    if (sha256) return "sha256:" + sha256 + version;
    return "name:" + name + ":" + size + ":" + modified + version;
};

Cinter.SourceImportPersistentCacheKey = "cinter.sourceImport.results.v1";

Cinter.LoadPersistentSourceImportResults = function () {
    if (this._persistentSourceImportResults) return this._persistentSourceImportResults;
    var parsed = {};
    try {
        var raw = window.localStorage ? String(window.localStorage.getItem(this.SourceImportPersistentCacheKey) || "") : "";
        if (raw) {
            var data = JSON.parse(raw);
            if (data && typeof data === "object") parsed = data;
        }
    } catch (e) {
        console.warn("[SourceImport] failed loading persistent source import cache", e);
    }
    this._persistentSourceImportResults = parsed;
    return parsed;
};

Cinter.SavePersistentSourceImportResults = function () {
    try {
        if (!window.localStorage) return;
        var cache = this._persistentSourceImportResults || {};
        var keys = Object.keys(cache);
        // Keep the cache bounded; it is a convenience de-dupe index, not the
        // authoritative card database.  Newest entries win.
        if (keys.length > 500) {
            keys.sort(function (a, b) { return Number((cache[b] || {}).updatedAt || 0) - Number((cache[a] || {}).updatedAt || 0); });
            var trimmed = {};
            for (var i = 0; i < Math.min(500, keys.length); i++) trimmed[keys[i]] = cache[keys[i]];
            this._persistentSourceImportResults = trimmed;
            cache = trimmed;
        }
        window.localStorage.setItem(this.SourceImportPersistentCacheKey, JSON.stringify(cache));
    } catch (e) {
        console.warn("[SourceImport] failed saving persistent source import cache", e);
    }
};

Cinter.GetCachedSourceImportResult = function (key) {
    this._sourceImportResultsByKey = this._sourceImportResultsByKey || {};
    if (!key) return null;
    if (this._sourceImportResultsByKey[key]) return this._sourceImportResultsByKey[key];
    var persistent = this.LoadPersistentSourceImportResults ? this.LoadPersistentSourceImportResults() : {};
    var cached = persistent && persistent[key] ? persistent[key] : null;
    if (cached) {
        this._sourceImportResultsByKey[key] = cached;
        return cached;
    }
    return null;
};

Cinter.RememberSourceImportResult = function (key, payload) {
    this._sourceImportResultsByKey = this._sourceImportResultsByKey || {};
    if (key && payload && payload.ok !== false) {
        var stored = Object.assign({}, payload || {}, { updatedAt: Date.now() });
        this._sourceImportResultsByKey[key] = stored;
        var persistent = this.LoadPersistentSourceImportResults ? this.LoadPersistentSourceImportResults() : null;
        if (persistent) {
            persistent[key] = stored;
            this.SavePersistentSourceImportResults && this.SavePersistentSourceImportResults();
        }
    }
    return payload;
};

Cinter.SourceImportCropVersion = "crop-v32-mesh-camera-fit-border20-cache";

Cinter.CropImageBlobToCardAspectAsync = function (blob, options) {
    options = options || {};
    var targetAspect = Number(options.aspect || options.cropAspect || (2.5 / 3.5));
    if (!isFinite(targetAspect) || targetAspect <= 0) targetAspect = 2.5 / 3.5;
    if (!(blob instanceof Blob) || !blob.size || String(blob.type || "").indexOf("image/") !== 0) return Promise.resolve(blob);
    if (options.preserveOriginal === true || options.preserveOriginalArtwork === true) return Promise.resolve(blob);

    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    function median(values) {
        values = (values || []).slice().sort(function (a, b) { return a - b; });
        return values.length ? values[Math.floor(values.length / 2)] : 255;
    }
    function expandToAspect(rect, iw, ih, aspect, pad) {
        var sx = Number(rect.sx || 0), sy = Number(rect.sy || 0), sw = Number(rect.sw || 1), sh = Number(rect.sh || 1);
        pad = isFinite(pad) ? pad : 0.035;
        var px = Math.round(sw * pad), py = Math.round(sh * pad);
        sx -= px; sy -= py; sw += px * 2; sh += py * 2;
        var current = sw / sh;
        if (current > aspect) { var wantedH = Math.round(sw / aspect); sy -= Math.round((wantedH - sh) / 2); sh = wantedH; }
        else if (current < aspect) { var wantedW = Math.round(sh * aspect); sx -= Math.round((wantedW - sw) / 2); sw = wantedW; }
        if (sw > iw) { sw = iw; sx = 0; }
        if (sh > ih) { sh = ih; sy = 0; }
        sx = clamp(sx, 0, Math.max(0, iw - sw));
        sy = clamp(sy, 0, Math.max(0, ih - sh));
        sw = clamp(sw, 1, iw - sx);
        sh = clamp(sh, 1, ih - sy);
        return { sx: Math.round(sx), sy: Math.round(sy), sw: Math.round(sw), sh: Math.round(sh), detected: !!rect.detected, method: rect.method || "aspect" };
    }
    function clampRect(rect, iw, ih, pad) {
        rect = rect || {};
        var sx = Number(rect.sx || 0), sy = Number(rect.sy || 0), sw = Number(rect.sw || 1), sh = Number(rect.sh || 1);
        pad = isFinite(pad) ? pad : 0;
        var px = Math.round(sw * pad), py = Math.round(sh * pad);
        sx -= px; sy -= py; sw += px * 2; sh += py * 2;
        sx = clamp(Math.round(sx), 0, Math.max(0, iw - 1));
        sy = clamp(Math.round(sy), 0, Math.max(0, ih - 1));
        sw = clamp(Math.round(sw), 1, iw - sx);
        sh = clamp(Math.round(sh), 1, ih - sy);
        return { sx: sx, sy: sy, sw: sw, sh: sh, detected: !!rect.detected, method: rect.method || "rect" };
    }
    function makeAspectCanvasPlan(rect, aspect, maxHeight) {
        var srcW = Math.max(1, Math.round(rect.sw || 1));
        var srcH = Math.max(1, Math.round(rect.sh || 1));
        var canvasW = srcW, canvasH = srcH;
        var current = srcW / Math.max(1, srcH);
        if (current > aspect) canvasH = Math.max(srcH, Math.round(srcW / aspect));
        else if (current < aspect) canvasW = Math.max(srcW, Math.round(srcH * aspect));
        var scale = 1;
        if (isFinite(maxHeight) && maxHeight > 0 && Math.max(canvasW, canvasH) > maxHeight) scale = maxHeight / Math.max(canvasW, canvasH);
        return {
            sourceW: srcW,
            sourceH: srcH,
            canvasW: Math.max(1, Math.round(canvasW * scale)),
            canvasH: Math.max(1, Math.round(canvasH * scale)),
            drawW: Math.max(1, Math.round(srcW * scale)),
            drawH: Math.max(1, Math.round(srcH * scale)),
            drawX: Math.round((Math.max(1, Math.round(canvasW * scale)) - Math.max(1, Math.round(srcW * scale))) * 0.5),
            drawY: Math.round((Math.max(1, Math.round(canvasH * scale)) - Math.max(1, Math.round(srcH * scale))) * 0.5),
            scale: scale
        };
    }
    function estimateEdgeFillStyle(img, rect) {
        try {
            var sx = Math.max(0, Math.floor(rect.sx || 0)), sy = Math.max(0, Math.floor(rect.sy || 0));
            var sw = Math.max(1, Math.floor(rect.sw || 1)), sh = Math.max(1, Math.floor(rect.sh || 1));
            var sampleW = Math.min(sw, 240), sampleH = Math.min(sh, 340);
            var c = document.createElement("canvas");
            c.width = sampleW; c.height = sampleH;
            var ctx = c.getContext("2d", { willReadFrequently: true });
            if (!ctx) return "#050505";
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sampleW, sampleH);
            var data = ctx.getImageData(0, 0, sampleW, sampleH).data;
            var band = Math.max(2, Math.round(Math.min(sampleW, sampleH) * 0.045));
            var pixels = [];
            for (var y = 0; y < sampleH; y++) {
                for (var x = 0; x < sampleW; x++) {
                    if (x > band && x < sampleW - band - 1 && y > band && y < sampleH - band - 1) continue;
                    var i = (y * sampleW + x) * 4;
                    var r = data[i], g = data[i + 1], b = data[i + 2];
                    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
                    var bright = (r + g + b) / 3;
                    var sat = mx - mn;
                    if (bright > 242 && sat < 22) continue; // ignore paper/background leakage
                    pixels.push({ r: r, g: g, b: b, key: bright - sat * 0.35 });
                }
            }
            if (!pixels.length) return "#050505";
            pixels.sort(function (a, b) { return a.key - b.key; });
            pixels = pixels.slice(0, Math.max(12, Math.floor(pixels.length * 0.45)));
            function med(name) { var arr = pixels.map(function (p) { return p[name]; }).sort(function (a, b) { return a - b; }); return arr[Math.floor(arr.length / 2)] || 0; }
            var rr = med('r'), gg = med('g'), bb = med('b');
            return 'rgb(' + rr + ',' + gg + ',' + bb + ')';
        } catch (_) { return "#050505"; }
    }
    function parseCssRgb(style) {
        var m = /rgba?\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(String(style || ""));
        if (m) return { r: clamp(parseInt(m[1], 10) || 0, 0, 255), g: clamp(parseInt(m[2], 10) || 0, 0, 255), b: clamp(parseInt(m[3], 10) || 0, 0, 255) };
        var hex = String(style || "").trim().replace(/^#/, "");
        if (hex.length === 3) hex = hex.replace(/(.)/g, "$1$1");
        if (/^[0-9a-f]{6}$/i.test(hex)) return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
        return { r: 5, g: 5, b: 5 };
    }
    function floodFillCanvasBackground(canvas, fillStyle, floodOptions) {
        try {
            if (!canvas || !canvas.width || !canvas.height) return { filled: 0, background: null };
            var floodOpts = floodOptions || {};
            var ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (!ctx) return { filled: 0, background: null };
            var w = canvas.width, h = canvas.height;
            var imgData = ctx.getImageData(0, 0, w, h);
            var data = imgData.data;
            var sample = Math.max(2, Math.round(Math.min(w, h) * 0.018));
            var rs = [], gs = [], bs = [];
            function addSample(px, py) { var i = (py * w + px) * 4; rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]); }
            for (var y = 0; y < sample; y++) for (var x = 0; x < sample; x++) { addSample(x, y); addSample(w - 1 - x, y); addSample(x, h - 1 - y); addSample(w - 1 - x, h - 1 - y); }
            var br = median(rs), bg = median(gs), bb = median(bs);
            var fill = parseCssRgb(fillStyle || "#050505");
            var tol = Number(floodOpts.tolerance || 42);
            if (!isFinite(tol) || tol <= 0) tol = 42;
            var forceLightBackground = floodOpts.forceLightBackground === true;
            var visited = new Uint8Array(w * h);
            var stack = [];
            function similarAt(x, y) {
                if (x < 0 || y < 0 || x >= w || y >= h) return false;
                var p = y * w + x;
                if (visited[p]) return false;
                var i = p * 4;
                var dr = data[i] - br, dg = data[i + 1] - bg, db = data[i + 2] - bb;
                var dist = Math.sqrt(dr * dr + dg * dg + db * db);
                var bright = (data[i] + data[i + 1] + data[i + 2]) / 3;
                var bgBright = (br + bg + bb) / 3;
                var sat = Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
                return dist <= tol || (bgBright > 225 && bright > 220 && sat < 42) || (forceLightBackground && bright > 196 && sat < 64);
            }
            function seed(x, y) { if (similarAt(x, y)) { visited[y * w + x] = 1; stack.push(y * w + x); } }
            for (var sx = 0; sx < w; sx += Math.max(1, Math.floor(w / 80))) { seed(sx, 0); seed(sx, h - 1); }
            for (var sy = 0; sy < h; sy += Math.max(1, Math.floor(h / 80))) { seed(0, sy); seed(w - 1, sy); }
            seed(0, 0); seed(w - 1, 0); seed(0, h - 1); seed(w - 1, h - 1);
            var filled = 0;
            while (stack.length) {
                var idx = stack.pop();
                var yy = Math.floor(idx / w), xx = idx - yy * w;
                var di = idx * 4;
                data[di] = fill.r; data[di + 1] = fill.g; data[di + 2] = fill.b; data[di + 3] = 255;
                filled++;
                var n;
                if (xx > 0) { n = idx - 1; if (!visited[n] && similarAt(xx - 1, yy)) { visited[n] = 1; stack.push(n); } }
                if (xx + 1 < w) { n = idx + 1; if (!visited[n] && similarAt(xx + 1, yy)) { visited[n] = 1; stack.push(n); } }
                if (yy > 0) { n = idx - w; if (!visited[n] && similarAt(xx, yy - 1)) { visited[n] = 1; stack.push(n); } }
                if (yy + 1 < h) { n = idx + w; if (!visited[n] && similarAt(xx, yy + 1)) { visited[n] = 1; stack.push(n); } }
            }
            if (filled > 0) ctx.putImageData(imgData, 0, 0);
            return { filled: filled, background: { r: br, g: bg, b: bb }, fill: fill };
        } catch (_) { return { filled: 0, background: null }; }
    }
    function paintOuterBorder(canvas, fillStyle, pixels) {
        try {
            if (!canvas || !canvas.width || !canvas.height) return { pixels: 0, fill: null };
            var ctx = canvas.getContext("2d");
            if (!ctx) return { pixels: 0, fill: null };
            var w = canvas.width, h = canvas.height;
            var px = Math.max(0, Math.min(Math.floor(Number(pixels || 5) || 0), Math.floor(Math.min(w, h) / 2)));
            if (!px) return { pixels: 0, fill: null };
            ctx.save();
            ctx.fillStyle = fillStyle || "#050505";
            ctx.fillRect(0, 0, w, px);
            ctx.fillRect(0, h - px, w, px);
            ctx.fillRect(0, 0, px, h);
            ctx.fillRect(w - px, 0, px, h);
            ctx.restore();
            return { pixels: px, fillStyle: fillStyle || "#050505" };
        } catch (_) { return { pixels: 0, fill: null }; }
    }

    function getTextFromBox(box) {
        return String((box && (box.text || box.word || box.value || box.symbol || box.rawText)) || "").trim();
    }
    function normalizeOCRBoxesForImage(boxes, iw, ih) {
        boxes = Array.isArray(boxes) ? boxes : [];
        var out = [];
        for (var i = 0; i < boxes.length; i++) {
            var b = boxes[i] || {};
            var bb = b.bbox || b.boundingBox || b.bounds || b.rect || b;
            var x0 = Number(bb.x0 != null ? bb.x0 : (bb.left != null ? bb.left : bb.x));
            var y0 = Number(bb.y0 != null ? bb.y0 : (bb.top != null ? bb.top : bb.y));
            var x1 = Number(bb.x1 != null ? bb.x1 : (bb.right != null ? bb.right : (x0 + Number(bb.width || 0))));
            var y1 = Number(bb.y1 != null ? bb.y1 : (bb.bottom != null ? bb.bottom : (y0 + Number(bb.height || 0))));
            if (![x0, y0, x1, y1].every(isFinite)) continue;
            if (Math.max(x0, y0, x1, y1) <= 1.5) { x0 *= iw; x1 *= iw; y0 *= ih; y1 *= ih; }
            if (x1 < x0) { var tx = x0; x0 = x1; x1 = tx; }
            if (y1 < y0) { var ty = y0; y0 = y1; y1 = ty; }
            x0 = clamp(x0, 0, iw); x1 = clamp(x1, 0, iw); y0 = clamp(y0, 0, ih); y1 = clamp(y1, 0, ih);
            var w = x1 - x0, h = y1 - y0;
            var text = getTextFromBox(b);
            if (w < 2 || h < 2) continue;
            if (w * h > iw * ih * 0.45) continue;
            if (text && text.length === 1 && /[^A-Za-z0-9]/.test(text)) continue;
            out.push({ x0: x0, y0: y0, x1: x1, y1: y1, text: text });
        }
        return out;
    }
    function likelyBackText(ocrText, boxes) {
        var text = String(ocrText || "").toLowerCase();
        if (!text && Array.isArray(boxes)) text = boxes.map(function (b) { return getTextFromBox(b); }).join(" ").toLowerCase();
        var compact = text.replace(/[^a-z0-9]+/g, " ");
        var brand = compact.indexOf("magic") >= 0 || compact.indexOf("deckmaster") >= 0 || compact.indexOf("pokemon") >= 0 || compact.indexOf("yugioh") >= 0 || compact.indexOf("yu gi oh") >= 0;
        if (!brand) return false;
        var words = compact.split(/\s+/).filter(Boolean);
        return words.length <= 12 || compact.indexOf("deckmaster") >= 0 || compact.indexOf("trading card game") >= 0;
    }
    function makeScanData(img, iw, ih) {
        var scanMax = 620;
        var scale = Math.min(1, scanMax / Math.max(iw, ih));
        var sw = Math.max(1, Math.round(iw * scale));
        var sh = Math.max(1, Math.round(ih * scale));
        var canvas = document.createElement("canvas");
        canvas.width = sw; canvas.height = sh;
        var ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, sw, sh);
        var data;
        try { data = ctx.getImageData(0, 0, sw, sh).data; } catch (_) { return null; }
        var sample = Math.max(8, Math.round(Math.min(sw, sh) * 0.08));
        var rs = [], gs = [], bs = [];
        function addCorner(x0, y0) {
            for (var yy = y0; yy < Math.min(sh, y0 + sample); yy++) {
                for (var xx = x0; xx < Math.min(sw, x0 + sample); xx++) {
                    var idx = (yy * sw + xx) * 4;
                    rs.push(data[idx]); gs.push(data[idx + 1]); bs.push(data[idx + 2]);
                }
            }
        }
        addCorner(0, 0); addCorner(Math.max(0, sw - sample), 0); addCorner(0, Math.max(0, sh - sample)); addCorner(Math.max(0, sw - sample), Math.max(0, sh - sample));
        var br = median(rs), bg = median(gs), bb = median(bs);
        var rowCounts = new Uint16Array(sh), colCounts = new Uint16Array(sw);
        var mask = new Uint8Array(sw * sh);
        var minX = sw, minY = sh, maxX = -1, maxY = -1, total = 0;
        for (var y = 0; y < sh; y++) {
            for (var x = 0; x < sw; x++) {
                var i = (y * sw + x) * 4;
                var r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
                if (a < 32) continue;
                var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
                var bright = (r + g + b) / 3;
                var sat = mx - mn;
                var bgDist = Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb);
                var foreground = bgDist > 50 || bright < 218 || (sat > 34 && bright < 245);
                if (!foreground) continue;
                mask[y * sw + x] = 1;
                rowCounts[y]++; colCounts[x]++; total++;
                if (x < minX) minX = x; if (x > maxX) maxX = x;
                if (y < minY) minY = y; if (y > maxY) maxY = y;
            }
        }
        return { sw: sw, sh: sh, scale: scale, rowCounts: rowCounts, colCounts: colCounts, mask: mask, minX: minX, minY: minY, maxX: maxX, maxY: maxY, total: total };
    }
    function refineSeedWithDensity(seed, scan) {
        if (!seed || !scan || !scan.total) return seed;
        var sw = scan.sw, sh = scan.sh;
        var x0 = clamp(Math.floor(seed.x0), 0, sw - 1), y0 = clamp(Math.floor(seed.y0), 0, sh - 1);
        var x1 = clamp(Math.ceil(seed.x1), 0, sw - 1), y1 = clamp(Math.ceil(seed.y1), 0, sh - 1);
        var colThresh = Math.max(2, Math.round(sh * 0.010));
        var rowThresh = Math.max(2, Math.round(sw * 0.010));
        var gapLimit = Math.max(4, Math.round(Math.min(sw, sh) * 0.018));
        var gap = 0;
        for (var x = x0; x >= 0; x--) { if (scan.colCounts[x] > colThresh) { x0 = x; gap = 0; } else if (++gap > gapLimit) break; }
        gap = 0;
        for (x = x1; x < sw; x++) { if (scan.colCounts[x] > colThresh) { x1 = x; gap = 0; } else if (++gap > gapLimit) break; }
        gap = 0;
        for (var y = y0; y >= 0; y--) { if (scan.rowCounts[y] > rowThresh) { y0 = y; gap = 0; } else if (++gap > gapLimit) break; }
        gap = 0;
        for (y = y1; y < sh; y++) { if (scan.rowCounts[y] > rowThresh) { y1 = y; gap = 0; } else if (++gap > gapLimit) break; }
        return { x0: x0, y0: y0, x1: x1, y1: y1, method: seed.method || "ocr-density" };
    }
    function buildEdgeScan(img, iw, ih) {
        var scanMax = 760;
        var scale = Math.min(1, scanMax / Math.max(iw, ih));
        var sw = Math.max(1, Math.round(iw * scale));
        var sh = Math.max(1, Math.round(ih * scale));
        var canvas = document.createElement("canvas");
        canvas.width = sw; canvas.height = sh;
        var ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, sw, sh);
        var data;
        try { data = ctx.getImageData(0, 0, sw, sh).data; } catch (_) { return null; }
        var gray = new Uint8Array(sw * sh);
        for (var y = 0; y < sh; y++) {
            for (var x = 0; x < sw; x++) {
                var i = (y * sw + x) * 4;
                gray[y * sw + x] = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
            }
        }
        var vertical = new Float32Array(sw), horizontal = new Float32Array(sh);
        for (y = 1; y < sh - 1; y++) {
            var row = y * sw;
            for (x = 1; x < sw - 1; x++) {
                vertical[x] += Math.abs(gray[row + x + 1] - gray[row + x - 1]);
                horizontal[y] += Math.abs(gray[row + sw + x] - gray[row - sw + x]);
            }
        }
        function smooth(values, radius) {
            var out = new Float32Array(values.length);
            radius = Math.max(1, radius || 2);
            for (var i = 0; i < values.length; i++) {
                var sum = 0, n = 0;
                for (var k = -radius; k <= radius; k++) {
                    var j = i + k;
                    if (j >= 0 && j < values.length) { sum += values[j]; n++; }
                }
                out[i] = n ? (sum / n) : values[i];
            }
            return out;
        }
        return { sw: sw, sh: sh, scale: scale, vertical: smooth(vertical, 2), horizontal: smooth(horizontal, 2) };
    }

    function strongestPeak(values, start, end, minDistanceFromSeedEdge) {
        if (!values || !values.length) return -1;
        var lo = clamp(Math.floor(Math.min(start, end)), 0, values.length - 1);
        var hi = clamp(Math.ceil(Math.max(start, end)), 0, values.length - 1);
        var best = -1, bestScore = -1;
        for (var i = lo; i <= hi; i++) {
            var score = values[i] || 0;
            if (minDistanceFromSeedEdge && score < minDistanceFromSeedEdge) continue;
            if (score > bestScore) { bestScore = score; best = i; }
        }
        return best;
    }


    function tightenRectToNearbyEdges(img, iw, ih, rect, methodSuffix) {
        if (!rect || !rect.detected) return rect;
        var edge = buildEdgeScan(img, iw, ih);
        if (!edge) return rect;
        var sx = rect.sx * edge.scale, sy = rect.sy * edge.scale;
        var ex = (rect.sx + rect.sw) * edge.scale, ey = (rect.sy + rect.sh) * edge.scale;
        var padX = Math.max(5, Math.round(edge.sw * 0.035));
        var padY = Math.max(5, Math.round(edge.sh * 0.035));
        var left = strongestPeak(edge.vertical, sx - padX, sx + padX);
        var right = strongestPeak(edge.vertical, ex - padX, ex + padX);
        var top = strongestPeak(edge.horizontal, sy - padY, sy + padY);
        var bottom = strongestPeak(edge.horizontal, ey - padY, ey + padY);
        if (left < 0 || right < 0 || top < 0 || bottom < 0 || right <= left || bottom <= top) return rect;
        var w = right - left + 1, h = bottom - top + 1;
        if (w < edge.sw * 0.20 || h < edge.sh * 0.25) return rect;
        var aspect = w / Math.max(1, h);
        if (aspect < 0.42 || aspect > 0.98) return rect;
        return clampRect({
            sx: Math.floor(left / edge.scale),
            sy: Math.floor(top / edge.scale),
            sw: Math.ceil((right - left + 1) / edge.scale),
            sh: Math.ceil((bottom - top + 1) / edge.scale),
            detected: true,
            method: String(rect.method || "edge") + (methodSuffix || "-tight")
        }, iw, ih, 0.004);
    }

    function extendRectToImageBoundaryIfContentContinues(img, iw, ih, rect) {
        if (!rect || !rect.detected) return rect;
        var scan = makeScanData(img, iw, ih);
        if (!scan || !scan.mask || !scan.mask.length) return rect;
        var scale = scan.scale || 1;
        var sw = scan.sw, sh = scan.sh;
        var x0 = clamp(Math.floor((rect.sx || 0) * scale), 0, Math.max(0, sw - 1));
        var y0 = clamp(Math.floor((rect.sy || 0) * scale), 0, Math.max(0, sh - 1));
        var x1 = clamp(Math.ceil(((rect.sx || 0) + Math.max(1, rect.sw || 1)) * scale), 1, sw);
        var y1 = clamp(Math.ceil(((rect.sy || 0) + Math.max(1, rect.sh || 1)) * scale), 1, sh);
        if (x1 <= x0 || y1 <= y0) return rect;

        var cardW = Math.max(1, x1 - x0);
        var cardH = Math.max(1, y1 - y0);
        var insetX = Math.max(1, Math.round(cardW * 0.035));
        var insetY = Math.max(1, Math.round(cardH * 0.035));
        var minRow = Math.max(2, Math.round(cardW * 0.010));
        var minCol = Math.max(2, Math.round(cardH * 0.010));
        var edgeTolerance = Math.max(2, Math.round(Math.min(sw, sh) * 0.010));
        var changed = false;

        function rowCount(y, ax0, ax1) {
            y = clamp(y, 0, sh - 1);
            ax0 = clamp(ax0, 0, sw - 1); ax1 = clamp(ax1, ax0 + 1, sw);
            var count = 0, row = y * sw;
            for (var x = ax0; x < ax1; x++) if (scan.mask[row + x]) count++;
            return count;
        }
        function colCount(x, ay0, ay1) {
            x = clamp(x, 0, sw - 1);
            ay0 = clamp(ay0, 0, sh - 1); ay1 = clamp(ay1, ay0 + 1, sh);
            var count = 0;
            for (var y = ay0; y < ay1; y++) if (scan.mask[y * sw + x]) count++;
            return count;
        }
        function lastForegroundRow(startY, endY, step) {
            var last = -1;
            var ax0 = x0 + insetX, ax1 = x1 - insetX;
            if (ax1 <= ax0) { ax0 = x0; ax1 = x1; }
            for (var y = startY; step > 0 ? y < endY : y >= endY; y += step) {
                if (rowCount(y, ax0, ax1) >= minRow) last = y;
            }
            return last;
        }
        function lastForegroundCol(startX, endX, step) {
            var last = -1;
            var ay0 = y0 + insetY, ay1 = y1 - insetY;
            if (ay1 <= ay0) { ay0 = y0; ay1 = y1; }
            for (var x = startX; step > 0 ? x < endX : x >= endX; x += step) {
                if (colCount(x, ay0, ay1) >= minCol) last = x;
            }
            return last;
        }

        function boundaryBandHasCardPixels(side) {
            var nearFrac = 0.14;
            var bandCount = 0, hitCount = 0;
            function countMaskRect(ax0, ay0, ax1, ay1) {
                ax0 = clamp(Math.floor(ax0), 0, sw - 1); ax1 = clamp(Math.ceil(ax1), ax0 + 1, sw);
                ay0 = clamp(Math.floor(ay0), 0, sh - 1); ay1 = clamp(Math.ceil(ay1), ay0 + 1, sh);
                var total = 0, hits = 0;
                for (var yy = ay0; yy < ay1; yy++) {
                    var row = yy * sw;
                    for (var xx = ax0; xx < ax1; xx++) { total++; if (scan.mask[row + xx]) hits++; }
                }
                return { total: total, hits: hits, ratio: total ? hits / total : 0 };
            }
            if (side === 'bottom') {
                if ((sh - y1) > sh * nearFrac) return false;
                var b = countMaskRect(x0 + insetX, y1, x1 - insetX, sh);
                bandCount = b.total; hitCount = b.hits;
            } else if (side === 'top') {
                if (y0 > sh * nearFrac) return false;
                var t = countMaskRect(x0 + insetX, 0, x1 - insetX, y0);
                bandCount = t.total; hitCount = t.hits;
            } else if (side === 'right') {
                if ((sw - x1) > sw * nearFrac) return false;
                var r = countMaskRect(x1, y0 + insetY, sw, y1 - insetY);
                bandCount = r.total; hitCount = r.hits;
            } else if (side === 'left') {
                if (x0 > sw * nearFrac) return false;
                var l = countMaskRect(0, y0 + insetY, x0, y1 - insetY);
                bandCount = l.total; hitCount = l.hits;
            }
            return bandCount > 0 && (hitCount / Math.max(1, bandCount)) >= 0.006;
        }

        // If a card edge is flush with the scanner/photo boundary, there may be
        // no exterior contrast line for the edge detector to grab. In that case,
        // never trim inward: extend that side to the image boundary. This is
        // symmetric for all sides so scanner placement does not matter.
        var bottomLast = lastForegroundRow(y1, sh, 1);
        if ((bottomLast >= 0 && (bottomLast >= sh - 1 - edgeTolerance || y1 >= sh - 1 - edgeTolerance)) || boundaryBandHasCardPixels('bottom')) { y1 = sh; changed = true; }
        var topLast = lastForegroundRow(y0 - 1, 0, -1);
        if ((topLast >= 0 && (topLast <= edgeTolerance || y0 <= edgeTolerance)) || boundaryBandHasCardPixels('top')) { y0 = 0; changed = true; }
        var rightLast = lastForegroundCol(x1, sw, 1);
        if ((rightLast >= 0 && (rightLast >= sw - 1 - edgeTolerance || x1 >= sw - 1 - edgeTolerance)) || boundaryBandHasCardPixels('right')) { x1 = sw; changed = true; }
        var leftLast = lastForegroundCol(x0 - 1, 0, -1);
        if ((leftLast >= 0 && (leftLast <= edgeTolerance || x0 <= edgeTolerance)) || boundaryBandHasCardPixels('left')) { x0 = 0; changed = true; }

        if (!changed) return rect;
        return clampRect({
            sx: Math.floor(x0 / scale),
            sy: Math.floor(y0 / scale),
            sw: Math.ceil((x1 - x0) / scale),
            sh: Math.ceil((y1 - y0) / scale),
            detected: true,
            method: String(rect.method || 'edge') + '-boundary'
        }, iw, ih, 0);
    }

    function detectEdgeCardRectFromTextSeed(img, iw, ih, boxes) {
        var normalized = normalizeOCRBoxesForImage(boxes, iw, ih).filter(function (b) {
            var area = (b.x1 - b.x0) * (b.y1 - b.y0);
            return area > iw * ih * 0.00002 && (!b.text || b.text.length >= 2 || area > iw * ih * 0.00006);
        });
        if (normalized.length < 1) return null;
        var minX = iw, minY = ih, maxX = 0, maxY = 0;
        for (var i = 0; i < normalized.length; i++) {
            var b = normalized[i];
            minX = Math.min(minX, b.x0); minY = Math.min(minY, b.y0);
            maxX = Math.max(maxX, b.x1); maxY = Math.max(maxY, b.y1);
        }
        var unionW = Math.max(1, maxX - minX), unionH = Math.max(1, maxY - minY);
        if (unionW < iw * 0.025 && unionH < ih * 0.025) return null;
        var edge = buildEdgeScan(img, iw, ih);
        if (!edge) return null;
        var sx0 = minX * edge.scale, sx1 = maxX * edge.scale, sy0 = minY * edge.scale, sy1 = maxY * edge.scale;
        var sw = edge.sw, sh = edge.sh;
        var minCardW = Math.max(40, Math.min(sw * 0.28, unionW * edge.scale * 1.8));
        var minCardH = Math.max(60, Math.min(sh * 0.34, unionH * edge.scale * 1.8));
        var searchPadX = Math.max(12, Math.round(sw * 0.06));
        var searchPadY = Math.max(12, Math.round(sh * 0.06));
        var left = strongestPeak(edge.vertical, 0, sx0 - searchPadX);
        var right = strongestPeak(edge.vertical, sx1 + searchPadX, sw - 1);
        var top = strongestPeak(edge.horizontal, 0, sy0 - searchPadY);
        var bottom = strongestPeak(edge.horizontal, sy1 + searchPadY, sh - 1);
        if (left < 0 || right < 0 || top < 0 || bottom < 0 || right <= left || bottom <= top) return null;
        var w = right - left + 1, h = bottom - top + 1;
        if (w < minCardW || h < minCardH) return null;
        var aspect = w / h;
        if (aspect < 0.42 || aspect > 0.95) return null;
        // Reject huge full-frame crops unless the detected border is actually close to card aspect.
        if (w > sw * 0.98 && h > sh * 0.98 && Math.abs(aspect - targetAspect) > 0.12) return null;
        var rect = {
            sx: Math.floor(left / edge.scale),
            sy: Math.floor(top / edge.scale),
            sw: Math.ceil((right - left + 1) / edge.scale),
            sh: Math.ceil((bottom - top + 1) / edge.scale),
            detected: true,
            method: "edge-ocr-seed"
        };
        return clampRect(rect, iw, ih, 0.004);
    }

    function detectTextSeedAspectRect(img, iw, ih, boxes) {
        var normalized = normalizeOCRBoxesForImage(boxes, iw, ih).filter(function (b) {
            var w = Math.max(0, b.x1 - b.x0), h = Math.max(0, b.y1 - b.y0);
            var area = w * h;
            if (area <= iw * ih * 0.000015) return false;
            if (b.text && String(b.text).trim().length < 2 && area <= iw * ih * 0.00006) return false;
            return true;
        });
        if (!normalized.length) return null;

        var minX = iw, minY = ih, maxX = 0, maxY = 0;
        for (var i = 0; i < normalized.length; i++) {
            var b = normalized[i];
            minX = Math.min(minX, b.x0); minY = Math.min(minY, b.y0);
            maxX = Math.max(maxX, b.x1); maxY = Math.max(maxY, b.y1);
        }
        var unionW = Math.max(1, maxX - minX), unionH = Math.max(1, maxY - minY);
        if (unionW < iw * 0.018 && unionH < ih * 0.018) return null;

        // OCR is used only as a rough locator.  The scanner bed is not a stable
        // background and card borders vary by game, so do not sweep the whole
        // image looking for foreground.  Estimate a card-sized box from the text
        // cluster, then optionally snap only to nearby edge peaks.
        var cx = (minX + maxX) * 0.5;
        var cy = (minY + maxY) * 0.5;
        var hFromWidth = (unionW / 0.78) / targetAspect;
        var hFromHeight = unionH / 0.70;
        var targetH = Math.max(hFromWidth, hFromHeight, ih * 0.32);
        targetH = Math.min(targetH, ih * 0.96);
        var targetW = targetH * targetAspect;
        if (targetW < unionW * 1.16) {
            targetW = Math.min(iw * 0.96, unionW * 1.16);
            targetH = targetW / targetAspect;
        }
        if (targetH < unionH * 1.16) {
            targetH = Math.min(ih * 0.96, unionH * 1.16);
            targetW = targetH * targetAspect;
        }

        var raw = {
            sx: cx - targetW * 0.5,
            sy: cy - targetH * 0.5,
            sw: targetW,
            sh: targetH,
            detected: true,
            method: "ocr-seed-aspect"
        };
        var rect = expandToAspect(raw, iw, ih, targetAspect, 0.010);
        var tightened = tightenRectToNearbyEdges(img, iw, ih, rect, "-nearby-edge");
        return tightened || rect;
    }

    function detectEdgeCardRectGlobal(img, iw, ih) {
        var edge = buildEdgeScan(img, iw, ih);
        if (!edge) return null;
        var sw = edge.sw, sh = edge.sh;
        function topPeaks(values, start, end, count) {
            var lo = clamp(Math.floor(Math.min(start, end)), 0, values.length - 1);
            var hi = clamp(Math.ceil(Math.max(start, end)), 0, values.length - 1);
            var peaks = [];
            var guard = Math.max(4, Math.round(values.length * 0.012));
            for (var i = lo + 1; i < hi; i++) {
                var v = values[i] || 0;
                if (v <= 0 || v < (values[i - 1] || 0) || v < (values[i + 1] || 0)) continue;
                var tooClose = false;
                for (var p = 0; p < peaks.length; p++) {
                    if (Math.abs(peaks[p].i - i) < guard) { tooClose = true; if (v > peaks[p].v) peaks[p] = { i: i, v: v }; break; }
                }
                if (!tooClose) peaks.push({ i: i, v: v });
            }
            peaks.sort(function (a, b) { return b.v - a.v; });
            return peaks.slice(0, count || 14);
        }
        var leftPeaks = topPeaks(edge.vertical, 0, sw * 0.55, 14);
        var rightPeaks = topPeaks(edge.vertical, sw * 0.45, sw - 1, 14);
        var topPeaksY = topPeaks(edge.horizontal, 0, sh * 0.55, 14);
        var bottomPeaksY = topPeaks(edge.horizontal, sh * 0.45, sh - 1, 14);
        var best = null;
        for (var li = 0; li < leftPeaks.length; li++) for (var ri = 0; ri < rightPeaks.length; ri++) {
            var l = leftPeaks[li].i, r = rightPeaks[ri].i;
            if (r <= l) continue;
            var w = r - l + 1;
            if (w < sw * 0.22 || w > sw * 0.98) continue;
            for (var ti = 0; ti < topPeaksY.length; ti++) for (var bi = 0; bi < bottomPeaksY.length; bi++) {
                var t = topPeaksY[ti].i, b = bottomPeaksY[bi].i;
                if (b <= t) continue;
                var h = b - t + 1;
                if (h < sh * 0.28 || h > sh * 0.98) continue;
                var aspect = w / h;
                if (aspect < 0.45 || aspect > 0.95) continue;
                var areaFrac = (w * h) / Math.max(1, sw * sh);
                if (areaFrac < 0.08) continue;
                var cx = (l + r) * 0.5 / sw, cy = (t + b) * 0.5 / sh;
                var centerScore = 1 - Math.min(1, Math.abs(cx - 0.5) * 1.3 + Math.abs(cy - 0.5) * 0.9);
                var aspectScore = 1 - Math.min(1, Math.abs(aspect - targetAspect) / 0.35);
                var edgeScore = leftPeaks[li].v + rightPeaks[ri].v + topPeaksY[ti].v + bottomPeaksY[bi].v;
                var score = edgeScore * (0.55 + aspectScore * 0.35 + centerScore * 0.10);
                if (!best || score > best.score) best = { l: l, r: r, t: t, b: b, score: score };
            }
        }
        if (!best) return null;
        return clampRect({
            sx: Math.floor(best.l / edge.scale),
            sy: Math.floor(best.t / edge.scale),
            sw: Math.ceil((best.r - best.l + 1) / edge.scale),
            sh: Math.ceil((best.b - best.t + 1) / edge.scale),
            detected: true,
            method: "edge-global"
        }, iw, ih, 0.004);
    }

    function detectTextSeedCardRect(img, iw, ih, boxes) {
        var normalized = normalizeOCRBoxesForImage(boxes, iw, ih).filter(function (b) {
            return !b.text || b.text.length >= 2 || ((b.x1 - b.x0) * (b.y1 - b.y0) > iw * ih * 0.00003);
        });
        if (normalized.length < 2) return null;
        var minX = iw, minY = ih, maxX = 0, maxY = 0;
        for (var i = 0; i < normalized.length; i++) {
            var b = normalized[i]; minX = Math.min(minX, b.x0); minY = Math.min(minY, b.y0); maxX = Math.max(maxX, b.x1); maxY = Math.max(maxY, b.y1);
        }
        var unionW = Math.max(1, maxX - minX), unionH = Math.max(1, maxY - minY);
        if (unionW < iw * 0.04 && unionH < ih * 0.04) return null;
        var cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5;
        var targetH = Math.max(unionH * 2.35, (unionW / targetAspect) * 1.35, ih * 0.36);
        var targetW = targetH * targetAspect;
        if (targetW < unionW * 1.35) { targetW = unionW * 1.35; targetH = targetW / targetAspect; }
        targetW = Math.min(targetW, iw); targetH = Math.min(targetH, ih);
        var raw = { sx: cx - targetW * 0.5, sy: cy - targetH * 0.5, sw: targetW, sh: targetH, detected: true, method: "ocr-seed" };
        var initial = expandToAspect(raw, iw, ih, targetAspect, 0.02);
        var scan = makeScanData(img, iw, ih);
        if (scan && scan.total) {
            var seed = { x0: initial.sx * scan.scale, y0: initial.sy * scan.scale, x1: (initial.sx + initial.sw) * scan.scale, y1: (initial.sy + initial.sh) * scan.scale, method: "ocr-density" };
            var refined = refineSeedWithDensity(seed, scan);
            var sx = Math.floor(refined.x0 / scan.scale), sy = Math.floor(refined.y0 / scan.scale);
            var ex = Math.ceil((refined.x1 + 1) / scan.scale), ey = Math.ceil((refined.y1 + 1) / scan.scale);
            return clampRect({ sx: sx, sy: sy, sw: Math.max(1, ex - sx), sh: Math.max(1, ey - sy), detected: true, method: refined.method }, iw, ih, 0.006);
        }
        return initial;
    }
    function detectComponentCardRect(img, iw, ih) {
        var scan = makeScanData(img, iw, ih);
        if (!scan || scan.total < scan.sw * scan.sh * 0.01) return null;
        var sw = scan.sw, sh = scan.sh;

        // Prefer the largest card-shaped connected foreground component.
        // This avoids black title text / QR in a source template header causing
        // the crop to include a huge white gap above the actual physical card.
        if (scan.mask && scan.mask.length === sw * sh) {
            var visited = new Uint8Array(sw * sh);
            var best = null;
            var minArea = Math.max(80, Math.round(sw * sh * 0.025));
            var stack = [];
            for (var yy0 = 0; yy0 < sh; yy0++) {
                for (var xx0 = 0; xx0 < sw; xx0++) {
                    var start = yy0 * sw + xx0;
                    if (!scan.mask[start] || visited[start]) continue;
                    var minCx = xx0, maxCx = xx0, minCy = yy0, maxCy = yy0, area = 0;
                    stack.length = 0;
                    stack.push(start);
                    visited[start] = 1;
                    while (stack.length) {
                        var idx = stack.pop();
                        var cy = Math.floor(idx / sw);
                        var cx = idx - cy * sw;
                        area++;
                        if (cx < minCx) minCx = cx; if (cx > maxCx) maxCx = cx;
                        if (cy < minCy) minCy = cy; if (cy > maxCy) maxCy = cy;
                        var n;
                        if (cx > 0) { n = idx - 1; if (scan.mask[n] && !visited[n]) { visited[n] = 1; stack.push(n); } }
                        if (cx + 1 < sw) { n = idx + 1; if (scan.mask[n] && !visited[n]) { visited[n] = 1; stack.push(n); } }
                        if (cy > 0) { n = idx - sw; if (scan.mask[n] && !visited[n]) { visited[n] = 1; stack.push(n); } }
                        if (cy + 1 < sh) { n = idx + sw; if (scan.mask[n] && !visited[n]) { visited[n] = 1; stack.push(n); } }
                    }
                    if (area < minArea) continue;
                    var cw = Math.max(1, maxCx - minCx + 1);
                    var ch = Math.max(1, maxCy - minCy + 1);
                    var aspect = cw / ch;
                    // Front/back trading cards are portrait. Allow perspective/photo slop.
                    if (aspect < 0.42 || aspect > 1.05) continue;
                    var fill = area / Math.max(1, cw * ch);
                    if (fill < 0.08) continue;
                    var aspectScore = 1 - Math.min(1, Math.abs(aspect - targetAspect) / 0.45);
                    var sizeScore = Math.min(1, area / Math.max(1, scan.total));
                    var lowerScore = ((minCy + maxCy) * 0.5) / Math.max(1, sh);
                    var score = area * (0.55 + aspectScore * 0.35 + lowerScore * 0.10 + sizeScore * 0.10);
                    if (!best || score > best.score) best = { minX: minCx, maxX: maxCx, minY: minCy, maxY: maxCy, area: area, score: score, aspect: aspect };
                }
            }
            if (best) {
                var csx = Math.floor(best.minX / scan.scale), csy = Math.floor(best.minY / scan.scale);
                var cex = Math.ceil((best.maxX + 1) / scan.scale), cey = Math.ceil((best.maxY + 1) / scan.scale);
                return clampRect({ sx: csx, sy: csy, sw: Math.max(1, cex - csx), sh: Math.max(1, cey - csy), detected: true, method: "component-card" }, iw, ih, 0.006);
            }
        }
        var rowThreshold = Math.max(3, Math.round(sw * 0.018));
        var colThreshold = Math.max(3, Math.round(sh * 0.018));
        function spanFromCounts(counts, threshold, maxLen) {
            var best = null, cur = null;
            for (var i = 0; i < maxLen; i++) {
                if (counts[i] >= threshold) { if (!cur) cur = { start: i, end: i }; else cur.end = i; }
                else if (cur) { if (!best || (cur.end - cur.start) > (best.end - best.start)) best = cur; cur = null; }
            }
            if (cur && (!best || (cur.end - cur.start) > (best.end - best.start))) best = cur;
            return best;
        }
        var rowSpan = spanFromCounts(scan.rowCounts, rowThreshold, sh);
        var colSpan = spanFromCounts(scan.colCounts, colThreshold, sw);
        if (rowSpan && colSpan) {
            var sx = Math.floor(colSpan.start / scan.scale), sy = Math.floor(rowSpan.start / scan.scale);
            var ex = Math.ceil((colSpan.end + 1) / scan.scale), ey = Math.ceil((rowSpan.end + 1) / scan.scale);
            return clampRect({ sx: sx, sy: sy, sw: Math.max(1, ex - sx), sh: Math.max(1, ey - sy), detected: true, method: "density" }, iw, ih, 0.006);
        }
        if (scan.maxX >= scan.minX && scan.maxY >= scan.minY) {
            sx = Math.floor(scan.minX / scan.scale); sy = Math.floor(scan.minY / scan.scale);
            ex = Math.ceil((scan.maxX + 1) / scan.scale); ey = Math.ceil((scan.maxY + 1) / scan.scale);
            return clampRect({ sx: sx, sy: sy, sw: Math.max(1, ex - sx), sh: Math.max(1, ey - sy), detected: true, method: "foreground" }, iw, ih, 0.006);
        }
        return null;
    }

    return new Promise(function (resolve) {
        try {
            var boxes = [];
            if (Array.isArray(options.textBoxes)) boxes = boxes.concat(options.textBoxes);
            if (Array.isArray(options.words)) boxes = boxes.concat(options.words);
            if (Array.isArray(options.lines)) boxes = boxes.concat(options.lines);
            if (Array.isArray(options.paragraphs)) boxes = boxes.concat(options.paragraphs);
            if (likelyBackText(options.ocrText || options.text || "", boxes)) { resolve(blob); return; }
            var objectUrl = URL.createObjectURL(blob);
            var img = new Image();
            img.onload = function () {
                try {
                    var iw = img.naturalWidth || img.width;
                    var ih = img.naturalHeight || img.height;
                    if (!iw || !ih) { URL.revokeObjectURL(objectUrl); resolve(blob); return; }
                    var textBoxCount = Array.isArray(options.textBoxes) ? options.textBoxes.length : 0;
                    var wordBoxCount = Array.isArray(options.words) ? options.words.length : 0;
                    var lineBoxCount = Array.isArray(options.lines) ? options.lines.length : 0;
                    var paragraphBoxCount = Array.isArray(options.paragraphs) ? options.paragraphs.length : 0;
                    var ocrBoxCount = boxes.length;
                    var rect = null;
                    var rectSource = "none";
                    if (ocrBoxCount > 0 && options.preferTextSeedCrop === true) {
                        rect = detectTextSeedAspectRect(img, iw, ih, boxes);
                        if (rect) rectSource = "ocr-boxes+aspect";
                        if (!rect) {
                            rect = detectTextSeedCardRect(img, iw, ih, boxes);
                            if (rect) rectSource = "ocr-boxes+density";
                        }
                    } else if (ocrBoxCount > 0) {
                        rect = detectEdgeCardRectFromTextSeed(img, iw, ih, boxes);
                        if (rect) rectSource = "ocr-boxes+edge";
                        if (!rect) {
                            rect = detectTextSeedCardRect(img, iw, ih, boxes);
                            if (rect) rectSource = "ocr-boxes+density";
                        }
                    }
                    if (!rect && options.disableGlobalCardDetection !== true) {
                        rect = detectEdgeCardRectGlobal(img, iw, ih);
                        if (rect) rectSource = "image-edges";
                    }
                    if (!rect && options.disableGlobalCardDetection !== true) {
                        rect = detectComponentCardRect(img, iw, ih);
                        if (rect) rectSource = "foreground-component";
                    }
                    if (!rect) {
                        rect = expandToAspect({ sx: 0, sy: 0, sw: iw, sh: ih, detected: false, method: "full" }, iw, ih, targetAspect, 0);
                        rectSource = "full-image";
                    }
                    var methodBeforeBoundary = rect && rect.method ? String(rect.method) : "";
                    rect = extendRectToImageBoundaryIfContentContinues(img, iw, ih, rect) || rect;
                    if (rect && methodBeforeBoundary && rect.method !== methodBeforeBoundary) rectSource += "+boundary";
                    var maxHeight = Number(options.maxHeight || 1400);
                    var plan = makeAspectCanvasPlan(rect, targetAspect, maxHeight);
                    var rotateToPortrait = rect.sw > rect.sh;
                    var fillStyle = options.fillStyle || options.borderFillStyle || estimateEdgeFillStyle(img, rect);
                    var tmp = document.createElement("canvas");
                    tmp.width = plan.canvasW;
                    tmp.height = plan.canvasH;
                    var tmpCtx = tmp.getContext("2d");
                    if (!tmpCtx) { URL.revokeObjectURL(objectUrl); resolve(blob); return; }
                    tmpCtx.fillStyle = fillStyle || "#050505";
                    tmpCtx.fillRect(0, 0, tmp.width, tmp.height);
                    tmpCtx.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, plan.drawX, plan.drawY, plan.drawW, plan.drawH);
                    var floodInfo = floodFillCanvasBackground(tmp, fillStyle || "#050505");

                    var out = document.createElement("canvas");
                    out.width = Math.max(1, rotateToPortrait ? tmp.height : tmp.width);
                    out.height = Math.max(1, rotateToPortrait ? tmp.width : tmp.height);
                    var outCtx = out.getContext("2d");
                    if (!outCtx) { URL.revokeObjectURL(objectUrl); resolve(blob); return; }
                    if (rotateToPortrait) {
                        outCtx.save();
                        outCtx.translate(out.width * 0.5, out.height * 0.5);
                        outCtx.rotate(Math.PI / 2);
                        outCtx.drawImage(tmp, -tmp.width * 0.5, -tmp.height * 0.5);
                        outCtx.restore();
                    } else {
                        outCtx.drawImage(tmp, 0, 0);
                    }
                    // Reset the canvas transform before painting final cleanup.
                    // Without this, portrait-rotation crops could paint the 5px cleanup band
                    // through the previous rotated transform and miss the visible top edge.
                    try { outCtx.setTransform(1, 0, 0, 1, 0, 0); } catch (_) { }
                    // Run the perimeter-connected background fill again after rotation.
                    // The pre-rotation flood handles scanner background in the source crop;
                    // this second pass catches rotated/interpolated edge pixels so card
                    // corners become the family border color in the final stored card image.
                    var finalFloodInfo = floodFillCanvasBackground(out, fillStyle || "#050505", { tolerance: 76, forceLightBackground: true });
                    var outerBorderInfo = paintOuterBorder(out, fillStyle || "#050505", options.outerBorderPixels == null ? 20 : options.outerBorderPixels);
                    URL.revokeObjectURL(objectUrl);
                    out.toBlob(function (cropped) {
                        if (cropped instanceof Blob && cropped.size) {
                            cropped.__cinterforgeCrop = { sx: rect.sx, sy: rect.sy, sw: rect.sw, sh: rect.sh, method: rect.method || "component", rectSource: rectSource, rotated: rotateToPortrait, version: Cinter.SourceImportCropVersion || "crop-v30-final-flood-border-generated-registry-save", inputWidth: iw, inputHeight: ih, outputWidth: out.width, outputHeight: out.height, aspectFill: true, fillStyle: fillStyle, floodFill: floodInfo || null, finalFloodFill: finalFloodInfo || null, outerBorder: outerBorderInfo || null, drawX: plan.drawX, drawY: plan.drawY, drawW: plan.drawW, drawH: plan.drawH, ocrBoxCount: ocrBoxCount, textBoxCount: textBoxCount, wordBoxCount: wordBoxCount, lineBoxCount: lineBoxCount, paragraphBoxCount: paragraphBoxCount };
                            try { console.log("[SourceImport] crop rect", cropped.__cinterforgeCrop); } catch (_) { }
                            resolve(cropped);
                        } else resolve(blob);
                    }, "image/jpeg", 0.94);
                } catch (e) {
                    try { URL.revokeObjectURL(objectUrl); } catch (_) { }
                    console.warn("[SourceImport] image crop failed; using original image", e);
                    resolve(blob);
                }
            };
            img.onerror = function () { try { URL.revokeObjectURL(objectUrl); } catch (_) { } resolve(blob); };
            img.src = objectUrl;
        } catch (e) {
            console.warn("[SourceImport] crop setup failed; using original image", e);
            resolve(blob);
        }
    });
};


Cinter.GetSourceCardArtworkBlobForRender = function (classification, sourceBlob) {
    var family = String(classification && (classification.family || classification.sourceFamily) || "").toLowerCase();
    if (family === "image" && sourceBlob instanceof Blob && sourceBlob.size) {
        return Promise.resolve(sourceBlob);
    }

    var placeholderUrl = "./Assets/Images/ArtworkPlaceHolder.png";
    return fetch(placeholderUrl, { cache: "no-store" }).then(function (response) {
        if (!response.ok) throw new Error("Source card placeholder artwork missing: " + placeholderUrl);
        return response.blob();
    });
};

Cinter.BuildSourceCardAssetForSave = function (classification, sourceBlob, sha256) {
    classification = classification || {};
    var originalFilename = String(classification.originalFilename || classification.original_filename || classification.name || "source.bin");
    var family = String(classification.family || classification.sourceFamily || "file");
    var typeCode = String(classification.typeCode || classification.uciType || "SRCF");
    var safeName = originalFilename.replace(/[\\/:*?"<>|]+/g, "_").replace(/^\.+/, "_") || "source.bin";
    return {
        id: "original-source",
        name: originalFilename,
        path: "source/original/" + safeName,
        role: "original-source",
        kind: family,
        mime: String(classification.mimeType || classification.mime_type || (sourceBlob && sourceBlob.type) || "application/octet-stream"),
        blob: sourceBlob,
        metadata: {
            sourceFamily: family,
            source_family: family,
            uciType: typeCode,
            uci_type: typeCode,
            category: String(classification.category || "source-file"),
            originalFilename: originalFilename,
            original_filename: originalFilename,
            byteSize: sourceBlob && sourceBlob.size ? sourceBlob.size : 0,
            byte_size: sourceBlob && sourceBlob.size ? sourceBlob.size : 0,
            sha256: sha256 || "",
            checksum: sha256 || ""
        }
    };
};

Cinter.BuildScannedSourceCardAssetsForSave = function (classification, originalBlob, artworkBlob, sha256, ocrText, options) {
    options = options || {};
    classification = classification || {};
    var assets = [];
    if (artworkBlob instanceof Blob && artworkBlob.size) {
        assets.push({
            id: "card_front",
            name: "Scanned Card Front",
            path: "Media/card_front.jpg",
            role: "scanned_card_front",
            kind: "image",
            mime: "image/jpeg",
            blob: artworkBlob,
            metadata: {
                physical_width_m: 0.0635,
                physical_height_m: 0.0889,
                ocr_text_path: "Media/card_front.ocr.txt",
                source: "desktop_identifire_scan"
            }
        });
    }
    var canonicalCropBlob = options.canonicalCropBlob instanceof Blob ? options.canonicalCropBlob : null;
    if (canonicalCropBlob && canonicalCropBlob.size) {
        assets.push({
            id: "card_canonical_crop",
            name: "Canonical Card Crop",
            path: "Media/card_canonical.jpg",
            role: "canonical_card_crop",
            kind: "image",
            mime: String(canonicalCropBlob.type || "image/jpeg"),
            blob: canonicalCropBlob,
            metadata: {
                physical_width_m: 0.0635,
                physical_height_m: 0.0889,
                source: "desktop_identifire_stage1",
                crop_rect: options.canonicalCropMetadata || (canonicalCropBlob && canonicalCropBlob.__cinterforgeCrop) || null
            }
        });
    }

    var text = String(ocrText || "");
    assets.push({
        id: "card_front_ocr",
        name: "OCR Text",
        path: "Media/card_front.ocr.txt",
        role: "ocr_text",
        kind: "text",
        mime: "text/plain",
        blob: new Blob([text], { type: "text/plain" }),
        metadata: { source: "desktop_ocr" }
    });
    if (originalBlob instanceof Blob && originalBlob.size) {
        assets.push(this.BuildSourceCardAssetForSave(classification, originalBlob, sha256));
    }
    return assets;
};

Cinter.CreateOrReuseSourceCardFromFile = function (fileInfo, file, options) {
    var self = this;
    options = options || {};
    fileInfo = fileInfo || {};
    var blob = file instanceof Blob ? file : (file && file.blob instanceof Blob ? file.blob : null);
    if (!blob) {
        return Promise.resolve({ ok: false, error: "Imported file bytes are not available." });
    }

    var classification = this.ClassifySourceAsset(fileInfo, blob);
    this.UpdateStatusBar && this.UpdateStatusBar("Rendering " + classification.typeCode + " source card…", { origin: "SourceImport", state: "loading" });

    return this.ComputeBlobSHA256(blob).then(function (sha256) {
        var importKey = self.SourceImportKeyForFile ? self.SourceImportKeyForFile(fileInfo, sha256, blob) : (sha256 || String(classification.originalFilename || ""));
        var cached = self.GetCachedSourceImportResult ? self.GetCachedSourceImportResult(importKey) : null;
        if (cached) {
            return cached;
        }
        self._sourceImportPromisesByKey = self._sourceImportPromisesByKey || {};
        if (self._sourceImportPromisesByKey[importKey]) {
            return self._sourceImportPromisesByKey[importKey];
        }
        var artworkSourcePromise = (classification.family === "image")
            ? (options.preserveOriginalArtwork === true
                ? Promise.resolve(blob)
                : self.CropImageBlobToCardAspectAsync(blob, { aspect: 2.5 / 3.5, maxHeight: 1400, detectCard: true, textBoxes: options.textBoxes || options.words || [], ocrText: options.ocrText || options.text || '', preserveOriginal: false, fillStyle: options.fillStyle || options.borderFillStyle || '#050505', outerBorderPixels: options.outerBorderPixels == null ? 20 : options.outerBorderPixels }))
            : Promise.resolve(blob);
        var importPromise = artworkSourcePromise.then(function (normalizedBlob) {
            var artworkBlob = normalizedBlob;
            if (classification.family !== "image") {
                return self.GetSourceCardArtworkBlobForRender(classification, blob).then(function (placeholderBlob) {
                    return { artworkBlob: placeholderBlob, sourceAssetBlob: blob, normalizedBlob: normalizedBlob };
                });
            }
            return { artworkBlob: artworkBlob, sourceAssetBlob: blob, normalizedBlob: normalizedBlob };
        }).then(function (preparedBlobs) {
            var artworkBlob = preparedBlobs.artworkBlob;
            var normalizedBlob = preparedBlobs.normalizedBlob || blob;
            var metadata = {
                cardKind: "source-card",
                card_kind: "source-card",
                card_category: classification.category,
                cardCategory: classification.category,
                collection_card_type: classification.category,
                card_session_type: classification.category,
                card_type: "source-card",
                kind: "source-card",
                sourceFamily: classification.family,
                source_family: classification.family,
                uciType: classification.typeCode,
                uci_type: classification.typeCode,
                category: classification.category,
                originalFilename: classification.originalFilename,
                original_filename: classification.originalFilename,
                mimeType: classification.mimeType,
                mime_type: classification.mimeType,
                extension: classification.extension,
                byteSize: blob.size || 0,
                byte_size: blob.size || 0,
                sha256: sha256 || "",
                checksum: sha256 || "",
                source_import_key: importKey || "",
                source_path: String(fileInfo.path || fileInfo.filePath || fileInfo.absolutePath || fileInfo.webkitRelativePath || ""),
                src_path: String(fileInfo.path || fileInfo.filePath || fileInfo.absolutePath || fileInfo.webkitRelativePath || ""),
                original_source_path: String(fileInfo.path || fileInfo.filePath || fileInfo.absolutePath || fileInfo.webkitRelativePath || ""),
                workspace: options.workspace || self.gCurrentWorkspaceName || "",
                identifire_plugin_id: options.identifirePlugin && options.identifirePlugin.plugin_id ? String(options.identifirePlugin.plugin_id) : "",
                identifire_mode: options.identifirePlugin && options.identifirePlugin.mode ? String(options.identifirePlugin.mode) : "",
                identifire_publisher_code: options.identifirePlugin && options.identifirePlugin.publisher_code ? String(options.identifirePlugin.publisher_code) : "",
                identifire_uci_type_code: options.identifirePlugin && options.identifirePlugin.uci_type_code ? String(options.identifirePlugin.uci_type_code) : "",
                payloadRole: "original-source",
                payload_role: "original-source",
                template_name: "SOURCE-Timestamp",
                template: "SOURCE-Timestamp",
                template_id: "SOURCE-Timestamp",
                templateId: "SOURCE-Timestamp",
                save_intent: "new-card",
                card_title: classification.originalFilename || classification.typeCode || "Source Card",
                title: classification.originalFilename || classification.typeCode || "Source Card",
                prompt_text: classification.originalFilename || "",
                prompt: classification.originalFilename || "",
                source: "cinterforge_desktop_identifire_scan",
                physical_width_m: 0.0635,
                physical_height_m: 0.0889,
                scan_media_folder: "Media",
                scan_image_path: "Media/card_front.jpg",
                ocr_text_path: "Media/card_front.ocr.txt",
                recognized_text: String(options.ocrText || options.text || "")
            };

            if (classification.family === "image") {
                metadata.source_image_uri = classification.originalFilename || "source-image";
                metadata.source_image = normalizedBlob;
                metadata.source_image_name = classification.originalFilename || "source-image";
                metadata.art_original = normalizedBlob;
                metadata.cropped_source_image = options.preserveOriginalArtwork === true ? false : true;
                metadata.crop_aspect = options.preserveOriginalArtwork === true ? "original" : "2.5:3.5";
                if (normalizedBlob && normalizedBlob.__cinterforgeCrop) metadata.crop_rect = normalizedBlob.__cinterforgeCrop;
            } else {
                metadata.source_image_uri = "Assets/Images/ArtworkPlaceHolder.png";
            }

            // Source cards use the same client-rendered template/save path as
            // every other card: render SOURCE-Timestamp in the browser, then
            // POST the rendered JPEG plus the original-source asset to /saveCard.
            return self.CreateCardFromImageAndMetadataAsync({
                templateName: "SOURCE-Timestamp",
                cardBlob: artworkBlob,
                metadata: metadata,
                cardAssets: self.BuildScannedSourceCardAssetsForSave ? self.BuildScannedSourceCardAssetsForSave(classification, blob, artworkBlob, sha256, options.ocrText || options.text || "", options) : [self.BuildSourceCardAssetForSave(classification, blob, sha256)],
                renderTemplate: true,
                requireRenderedTemplate: true,
                artworkFitMode: "contain",
                artworkTargetAspect: 2.5 / 3.5,
                artworkFillStyle: options.fillStyle || options.borderFillStyle || '#050505',
                renderTimeoutMs: 15000
            }).then(function (payload) {
                var uci = payload && payload.uci ? String(payload.uci) : "";
                if (!payload || payload.ok !== true || !uci) {
                    throw new Error("Source card save returned no saved card identity.");
                }
                try { payload.cropped_source_blob = normalizedBlob; payload.source_artwork_blob = artworkBlob; } catch (_) { }
                if (self.UpdateStatusBar) {
                    self.UpdateStatusBar("Imported " + classification.typeCode + " source card " + uci + ".", { origin: "SourceImport", state: "success" });
                }
                try {
                    if (self.RememberSourceImportResult) self.RememberSourceImportResult(importKey, payload);
                    document.dispatchEvent(new CustomEvent("cinterforge:source-card-imported", {
                        detail: Object.assign({ classification: classification, sha256: sha256, source_import_key: importKey, stayedInWorkspace: true }, payload || {})
                    }));
                } catch (_) { }
                return payload;
            });
        });
        self._sourceImportPromisesByKey[importKey] = importPromise;
        return importPromise.finally(function () {
            if (self._sourceImportPromisesByKey && self._sourceImportPromisesByKey[importKey] === importPromise) {
                delete self._sourceImportPromisesByKey[importKey];
            }
        });
    }).catch(function (err) {
        console.warn("[SourceImport] failed", err);
        if (self.UpdateStatusBar) self.UpdateStatusBar("Source import failed: " + (err && err.message ? err.message : String(err)), { origin: "SourceImport", state: "error" });
        return { ok: false, error: err && err.message ? err.message : String(err) };
    });
};

/*
A file has been dropped and ocr scanned, add to list.  Will be checked later
*/

Cinter.FileImported = function (file_info, file, text, words, lines, paragraphs) {
    file_info = file_info || {};
    console.log("Cinter FileImported " + (file_info.name || ""))

    /*
    Store image and other data for later retrieval
    */

    this.importedImages[file_info.name] = {}
    this.importedImages[file_info.name].file_info = file_info
    this.importedImages[file_info.name].file = file
    this.importedImages[file_info.name].text = text
    this.importedImages[file_info.name].words = words
    this.importedImages[file_info.name].lines = lines
    this.importedImages[file_info.name].paragraphs = paragraphs

    /*
    Central import notification.  DropUploader already calls Cinter.FileImported,
    so workspace code should listen here instead of guessing from DOM state at
    submit time.
    */
    try {
        document.dispatchEvent(new CustomEvent('cinter:file-imported', {
            detail: {
                file_info: file_info,
                file: file,
                text: text,
                words: words,
                lines: lines,
                paragraphs: paragraphs,
                name: file_info.name || '',
                fileName: file_info.fileName || file_info.file_name || file_info.name || '',
                file_name: file_info.file_name || file_info.fileName || file_info.name || '',
                path: file_info.path || file_info.filePath || file_info.absolutePath || '',
                scansPath: file_info.scansPath || file_info.scanPath || file_info.path || '',
                url: file_info.url || file_info.src || '',
                src: file_info.src || file_info.url || ''
            }
        }));
    } catch (e) {
        console.warn('Cinter.FileImported event dispatch failed', e);
    }

    /*
    Workspace-local Source Card import hook.  The active workspace may return
    true to consume the drop itself.  Otherwise the shared default creates or
    reuses a typed Source Card and stays in the current workspace.
    */
    try {
        var workspaceName = String(this.gCurrentWorkspaceName || "");
        var workspace = this.gWorkspaces && workspaceName ? this.gWorkspaces[workspaceName] : null;
        if (workspace && typeof workspace.HandleSourceFileImported === "function") {
            var consumed = workspace.HandleSourceFileImported(file_info, file, text, words, lines, paragraphs);
            if (consumed === true) return;
        }
        if (this.CreateOrReuseSourceCardFromFile) {
            this.CreateOrReuseSourceCardFromFile(file_info, file, { workspace: workspaceName });
        }
    } catch (e2) {
        console.warn('[SourceImport] workspace/default import handling failed', e2);
    }
}

// Shows help window
Cinter.ShowHelp = function () {
    if (window.CinterHelpPanel && typeof window.CinterHelpPanel.open === "function") {
        window.CinterHelpPanel.open();
        return;
    }

    if (this.gHelpWindow != undefined)
        this.gHelpWindow.close();
    this.gHelpWindow = window.open("./Code/Workspaces/Help/Help.html", "HelpWindow", "top=100,width=1000,height=800");
    this.gHelpWindow.Cinter = this

}

// Hides in-app help panel overlay.
Cinter.HideHelp = function () {
    if (window.CinterHelpPanel && typeof window.CinterHelpPanel.close === "function") {
        window.CinterHelpPanel.close();
    }
}

// Shows in-app settings panel overlay.
Cinter.ShowSettingsPanel = function () {
    if (window.CinterSettingsPanel && typeof window.CinterSettingsPanel.open === "function") {
        window.CinterSettingsPanel.open();
    }
}

// Hides in-app settings panel overlay.
Cinter.HideSettingsPanel = function () {
    if (window.CinterSettingsPanel && typeof window.CinterSettingsPanel.close === "function") {
        window.CinterSettingsPanel.close();
    }
}

/*
Shared template-card bundle/runtime helpers.
Collection and Forge both need to resolve a selected card's template panel from
real template-card packages, not from workspace-specific guesses. These helpers
are intentionally Cinter-owned so workspaces can share the same package cache.
*/
Cinter.NormalizeTemplateName = function (templateName) {
    var name = String(templateName === undefined || templateName === null ? "" : templateName).trim();
    if (name.indexOf("template-card://") === 0) name = name.substring("template-card://".length);
    return name;
};

/*
Registers a decoded template-card source bundle.

The registry accepts both historical call shapes:
  RegisterTemplateSourceBundle(bundle)
  RegisterTemplateSourceBundle(cacheKey, bundle)

A bundle is the decoded template-card package that contains the template
metadata, CinterUI schema, assets, and optional runtime/plugin source.  Registering
through Cinter gives Forge and Collection one shared source of truth instead of
separate per-workspace caches.
*/
Cinter.RegisterTemplateSourceBundle = function (cacheKeyOrBundle, maybeBundle) {
    var bundle = maybeBundle || cacheKeyOrBundle;
    var explicitKey = maybeBundle ? String(cacheKeyOrBundle || "").trim() : "";
    if (!bundle || typeof bundle !== "object") return "";

    var templateName = this.NormalizeTemplateName(bundle.templateName || bundle.name || explicitKey || bundle.cacheKey || "");
    var cacheKey = explicitKey || bundle.cacheKey || (templateName ? ("template-card://" + templateName) : "");
    if (!cacheKey && !templateName) return "";

    this.templateSourceCache = this.templateSourceCache || {};
    this.templateSourceBundles = this.templateSourceBundles || {};

    if (cacheKey) {
        bundle.cacheKey = cacheKey;
        this.templateSourceCache[cacheKey] = bundle;
        this.templateSourceBundles[cacheKey] = bundle;
    }
    if (templateName) {
        bundle.templateName = templateName;
        this.templateSourceCache[templateName] = bundle;
        this.templateSourceCache["template-card://" + templateName] = bundle;
        this.templateSourceBundles[templateName] = bundle;
        this.templateSourceBundles["template-card://" + templateName] = bundle;
    }
    return cacheKey || (templateName ? ("template-card://" + templateName) : "");
};

Cinter.GetRegisteredTemplateSourceBundle = function (cacheKey) {
    var raw = String(cacheKey || "").trim();
    if (!raw) return null;
    var bare = this.NormalizeTemplateName(raw);
    var keys = [raw, bare, bare ? ("template-card://" + bare) : ""];
    for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        if (!key) continue;
        if (this.templateSourceCache && this.templateSourceCache[key]) return this.templateSourceCache[key];
        if (this.templateSourceBundles && this.templateSourceBundles[key]) return this.templateSourceBundles[key];
    }
    return null;
};

Cinter.BuildTemplateCardUrl = function (templateName) {
    var name = this.NormalizeTemplateName(templateName || this.gCurrentTemplateName || "");
    if (!name) return "";
    if (this.IsHostedBrowser() && /^(SOURCE-Timestamp|UCREG-(MAGIC|POKEMON|YUGIOH))$/.test(name)) {
        if (window.CINTERFORGE_LIVE_HUGO === true || window.CINTERFORGE_ACCOUNT_GATEWAY === true) return '/api/live/identifire-template?name='+encodeURIComponent(name);
        const record=(this.gTemplateList || []).find(t=>String(t.name || t.id)===name);
        return record && (record.template_card_uri || record.source_image_uri) || '';
    }

    /*
    Runtime template-card URLs must preserve exact installed card names.  The
    previous code routed every request through Forge's family resolver; when a
    non-Forge card such as UCREG-SCRY was requested, the resolver could fall
    through to Forge's first template (for example AICTRL-Full-Gold).  That made
    the registry loader inspect the wrong card bundle and try to treat Forge CSS
    as a registry ZIP.  Only perform the family resolution when Forge actually
    has an exact descriptor or a real family-prefix match; otherwise use the
    requested template name unchanged.
    */
    try {
        var descriptors = (typeof this.GetTemplatePluginsForWorkspace === "function") ? this.GetTemplatePluginsForWorkspace("forge") : [];
        var lowerName = name.toLowerCase();
        var resolved = "";
        for (var i = 0; i < descriptors.length; i++) {
            var descriptor = descriptors[i] || {};
            var templateNameValue = String(descriptor.templateName || descriptor.id || descriptor.name || "").trim();
            if (!templateNameValue) continue;
            if (templateNameValue.toLowerCase() === lowerName) {
                resolved = String(descriptor.templateName || templateNameValue).trim();
                break;
            }
            var aliases = Array.isArray(descriptor.aliases) ? descriptor.aliases : [];
            for (var ai = 0; ai < aliases.length; ai++) {
                if (String(aliases[ai] || "").trim().toLowerCase() === lowerName) {
                    resolved = String(descriptor.templateName || templateNameValue).trim();
                    break;
                }
            }
            if (resolved) break;
        }
        if (!resolved && lowerName) {
            for (var fi = 0; fi < descriptors.length; fi++) {
                var familyTemplate = String(descriptors[fi] && descriptors[fi].templateName || "").trim();
                if (!familyTemplate) continue;
                var lowerTemplate = familyTemplate.toLowerCase();
                if (lowerTemplate.indexOf(lowerName + "-") === 0) {
                    resolved = familyTemplate;
                    console.log("[Cinter.Template] resolved template family", name, "->", resolved);
                    break;
                }
            }
        }
        if (resolved) name = this.NormalizeTemplateName(resolved);
    } catch (error) {
        console.warn("[Cinter.Template] template-card URL resolution failed; using requested name", name, error);
    }



    // UCREG cards are installed Pack runtime assets.  /user?/Templates points
    // at the user-template surface and returns 404 for these cards even though
    // they exist under PlugIns/Templates.  Serve them through the explicit
    // repository/runtime asset endpoint used by the Pack manager.
    if (/^UCREG-/i.test(name)) {
        return "/cinter/file?ref=" + encodeURIComponent("PlugIns/Templates/" + name + ".jpg");
    }
    return this.GetViewerServiceBase().replace(/\/+$/, "") + "/user?/Templates/" + encodeURIComponent(name) + ".jpg";
};

Cinter.DecodeTemplateDataUrlText = function (dataUrl) {
    if (!dataUrl || typeof dataUrl !== "string") return "";
    var comma = dataUrl.indexOf(",");
    if (comma < 0) return "";
    var header = dataUrl.substring(0, comma).toLowerCase();
    var body = dataUrl.substring(comma + 1);
    try {
        if (header.indexOf(";base64") >= 0) {
            var binary = atob(body);
            var bytes = new Uint8Array(binary.length);
            for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            return new TextDecoder("utf-8").decode(bytes);
        }
        return decodeURIComponent(body);
    } catch (error) {
        console.warn("[Cinter] failed to decode embedded template asset", error);
        return "";
    }
};

Cinter.DecodeTemplateDataUrlBytes = function (dataUrl) {
    if (!dataUrl || typeof dataUrl !== "string") return null;
    var comma = dataUrl.indexOf(",");
    if (comma < 0) return null;
    var header = dataUrl.substring(0, comma).toLowerCase();
    var body = dataUrl.substring(comma + 1);
    try {
        var bytes;
        if (header.indexOf(";base64") >= 0) {
            var binary = atob(body);
            bytes = new Uint8Array(binary.length);
            for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i) & 0xff;
            return bytes;
        }
        var text = decodeURIComponent(body);
        return new TextEncoder().encode(text);
    } catch (error) {
        console.warn("[Cinter] failed to decode embedded template asset bytes", error);
        return null;
    }
};

Cinter.FindTemplateBundleAsset = function (bundle, assetName) {
    if (!bundle || !assetName) return null;
    var name = String(assetName || "").trim();
    var normalized = name.replace(/^\.\//, "");
    var baseName = normalized.split("/").pop();
    var candidates = [name, normalized, baseName];

    var assetEntries = bundle.assetEntries || bundle.asset_entries || (bundle.package && (bundle.package.assetEntries || bundle.package.asset_entries)) || {};
    for (var i = 0; i < candidates.length; i++) {
        if (candidates[i] && assetEntries[candidates[i]]) return assetEntries[candidates[i]];
    }
    var entryKeys = Object.keys(assetEntries || {});
    for (var ei = 0; ei < entryKeys.length; ei++) {
        var entryKey = String(entryKeys[ei] || "").trim();
        if (!entryKey) continue;
        var entryNorm = entryKey.replace(/^\.\//, "");
        for (var ec = 0; ec < candidates.length; ec++) {
            var candidate = String(candidates[ec] || "").trim();
            if (!candidate) continue;
            if (entryNorm === candidate || entryNorm.endsWith("/" + candidate)) return assetEntries[entryKeys[ei]];
        }
    }

    var assets = bundle.assets || bundle.assetMap || bundle.asset_map || (bundle.package && (bundle.package.assetMap || bundle.package.asset_map)) || {};
    for (var j = 0; j < candidates.length; j++) {
        if (candidates[j] && assets[candidates[j]]) return { dataUrl: assets[candidates[j]] };
    }
    var assetKeys = Object.keys(assets || {});
    for (var ai = 0; ai < assetKeys.length; ai++) {
        var assetKey = String(assetKeys[ai] || "").trim();
        if (!assetKey) continue;
        var assetNorm = assetKey.replace(/^\.\//, "");
        for (var ac = 0; ac < candidates.length; ac++) {
            var target = String(candidates[ac] || "").trim();
            if (!target) continue;
            if (assetNorm === target || assetNorm.endsWith("/" + target)) return { dataUrl: assets[assetKeys[ai]] };
        }
    }
    return null;
};

Cinter.GetTemplateBundleAssetText = function (bundle, assetName) {
    var asset = this.FindTemplateBundleAsset(bundle, assetName);
    if (!asset) return "";
    if (typeof asset === "string") return asset.indexOf("data:") === 0 ? this.DecodeTemplateDataUrlText(asset) : asset;
    if (typeof asset.text === "string") return asset.text;
    if (typeof asset.data === "string") return asset.data;
    if (asset.bytes instanceof Uint8Array) {
        try { return new TextDecoder("utf-8").decode(asset.bytes); } catch (_) { return ""; }
    }
    if (asset.bytes instanceof ArrayBuffer) {
        try { return new TextDecoder("utf-8").decode(new Uint8Array(asset.bytes)); } catch (_) { return ""; }
    }
    if (asset.data instanceof Uint8Array) {
        try { return new TextDecoder("utf-8").decode(asset.data); } catch (_) { return ""; }
    }
    if (asset.data instanceof ArrayBuffer) {
        try { return new TextDecoder("utf-8").decode(new Uint8Array(asset.data)); } catch (_) { return ""; }
    }
    if (typeof asset.dataUrl === "string") return this.DecodeTemplateDataUrlText(asset.dataUrl);
    if (typeof asset.dataURL === "string") return this.DecodeTemplateDataUrlText(asset.dataURL);
    return "";
};

Cinter.GetTemplateBundleAssetBytes = function (bundle, assetName) {
    var asset = this.FindTemplateBundleAsset(bundle, assetName);
    if (!asset) return null;
    if (typeof asset === "string") return asset.indexOf("data:") === 0 ? this.DecodeTemplateDataUrlBytes(asset) : new TextEncoder().encode(asset);
    if (asset.bytes instanceof Uint8Array) return asset.bytes;
    if (asset.bytes instanceof ArrayBuffer) return new Uint8Array(asset.bytes);
    if (asset.data instanceof Uint8Array) return asset.data;
    if (asset.data instanceof ArrayBuffer) return new Uint8Array(asset.data);
    if (typeof asset.dataUrl === "string") return this.DecodeTemplateDataUrlBytes(asset.dataUrl);
    if (typeof asset.dataURL === "string") return this.DecodeTemplateDataUrlBytes(asset.dataURL);
    if (typeof asset.data === "string") return asset.data.indexOf("data:") === 0 ? this.DecodeTemplateDataUrlBytes(asset.data) : new TextEncoder().encode(asset.data);
    return null;
};

/* The template panel is metadata embedded in the canonical SVG, not a
 * separate renderable JSON document. Only accept the parsed SVG bundle. */
Cinter.GetTemplateDefinitionFromBundle = function (templateName, bundle) {
    const name = this.NormalizeTemplateName(templateName);
    if (!bundle || !bundle.svgSource || bundle.templateName !== name) {
        throw new Error("SVG template bundle required: " + name);
    }
    if (!bundle.template || !bundle.template.cinterui ||
        !bundle.template.cinterui.panel || !Array.isArray(bundle.template.cinterui.panel.sections)) {
        throw new Error("SVG template missing embedded CinterUI panel: " + name);
    }
    return bundle.template;
};

Cinter.GetTemplateRuntimeScriptText = function (templateName, bundle) {
    var name = this.NormalizeTemplateName(templateName || this.gCurrentTemplateName || "");
    if (!name || !bundle) return "";

    var candidates = [];
    var seen = {};
    function addCandidate(candidate) {
        candidate = String(candidate || "").trim();
        if (!candidate || seen[candidate]) return;
        seen[candidate] = true;
        candidates.push(candidate);
    }
    function addCandidateList(list) {
        if (!Array.isArray(list)) return;
        for (var li = 0; li < list.length; li++) addCandidate(list[li]);
    }
    function addScriptStem(stem) {
        stem = String(stem || "").trim();
        if (!stem) return;
        addCandidate(stem + ".js");
        addCandidate("./" + stem + ".js");
    }

    /*
    Template-card packages now write explicit asset entrypoints.  Use the
    manifest contract first so readers follow what the writer stored instead of
    relying on basename aliases.  The stem fallback below remains for older
    cards whose packages predate package_manifest.entrypoints.runtime_script.
    */
    var manifest = (bundle.package && bundle.package.manifest) || bundle.manifest || {};
    var entrypoints = manifest.entrypoints || {};
    var roles = manifest.roles || {};
    addCandidate(entrypoints.runtime_script);
    addCandidate(entrypoints.runtimeScript);
    addCandidate(entrypoints.plugin_script);
    addCandidate(entrypoints.pluginScript);
    addCandidateList(roles["runtime-script"]);
    addCandidateList(roles.runtime_script);
    addCandidateList(roles.script);

    addScriptStem(name);
    var stem = name;
    while (stem.indexOf("-") > 0) {
        stem = stem.substring(0, stem.lastIndexOf("-"));
        addScriptStem(stem);
    }

    for (var i = 0; i < candidates.length; i++) {
        var text = this.GetTemplateBundleAssetText(bundle, candidates[i]);
        if (text) return text;
    }
    return "";
};

/*
Loads and decodes the template-card bundle for a template name.

This loads the template card itself, not loose template JSON.  The decoded card
package is registered in Cinter's template-source cache and reused by Forge and
Collection.  forceReload is reserved for cases where the caller knows the
underlying template card changed and wants to bypass the cache.
*/
Cinter.LoadTemplateCardBundle = function (templateName, forceReload) {
    var name = this.NormalizeTemplateName(templateName || this.gCurrentTemplateName || "");
    if (!name) return Promise.resolve(null);

    this._templateCardBundleCache = this._templateCardBundleCache || {};
    if (forceReload === true) {
        delete this._templateCardBundleCache[name];
        if (this.templateSourceBundles) {
            delete this.templateSourceBundles[name];
            delete this.templateSourceBundles["template-card://" + name];
        }
        if (this.templateSourceCache) {
            delete this.templateSourceCache[name];
            delete this.templateSourceCache["template-card://" + name];
        }
    }

    if (this._templateCardBundleCache[name]) return this._templateCardBundleCache[name];

    const existing = this.GetRegisteredTemplateSourceBundle(name);
    if (existing) {
        if (!existing.svgSource || existing.templateName !== name) {
            return Promise.reject(new Error("Registered template is not a canonical SVG bundle: " + name));
        }
        return Promise.resolve(existing);
    }

    const cardUrl = this.BuildTemplateCardUrl(name);
    if (!cardUrl) return Promise.reject(new Error("Missing SVG template Card URL: " + name));
    if (forceReload === true && this.UncacheItem) this.UncacheItem(cardUrl);

    const request = new Promise((resolve, reject) => {
        this.DownloadItem(cardUrl, cardUrl, "blob", blob => {
            if (!blob) {
                reject(new Error("Missing template Card: " + name + " (" + cardUrl + ")"));
                return;
            }
            const objectUrl = URL.createObjectURL(blob);
            const img = new Image();
            img.onload = () => {
                try {
                    const cardIO = this.GetCardIO();
                    if (!cardIO || typeof cardIO.LoadCinterCardFromMemory !== "function") {
                        throw new Error("Card reader unavailable: " + name);
                    }
                    cardIO.LoadCinterCardFromMemory(img, blob, cardData => {
                        URL.revokeObjectURL(objectUrl);
                        try {
                            const bundle = cardIO.GetSVGTemplateBundle(cardData, name);
                            bundle.cardUrl = cardUrl;
                            this.RegisterTemplateSourceBundle("template-card://" + name, bundle);
                            resolve(bundle);
                        } catch (error) {
                            reject(error);
                        }
                    });
                } catch (error) {
                    URL.revokeObjectURL(objectUrl);
                    reject(error);
                }
            };
            img.onerror = () => {
                URL.revokeObjectURL(objectUrl);
                reject(new Error("Template Card image decode failed: " + name));
            };
            img.src = objectUrl;
        });
    });
    this._templateCardBundleCache[name] = request;
    return request;
};

Cinter.GetTemplateHostPlugin = function (templateName) {
    var name = this.NormalizeTemplateName(templateName || this.gCurrentTemplateName || "");
    if (!name || typeof this.GetCinterForgePlugin !== "function") return null;
    return this.GetCinterForgePlugin(name) || null;
};

Cinter.GetTemplateHostConfig = function (templateName) {
    var plugin = this.GetTemplateHostPlugin(templateName);
    if (!plugin) return null;
    if (typeof plugin.GetHostConfig === "function") {
        try { return plugin.GetHostConfig(templateName) || null; }
        catch (error) { console.warn("[Cinter] GetHostConfig failed", templateName, error); }
    }
    return plugin.hostConfig || null;
};

/*
Ensures the runtime/plugin source embedded in a template-card bundle has been
loaded for the host.

AIControl, CraftMaster Map, and CraftMaster Character all keep plugin-specific
behavior in their plugin files.  Cinter only resolves and loads the template's
host plugin; it does not implement plugin semantics itself.
*/
Cinter.EnsureTemplateHostPluginLoaded = function (templateName, options) {
    var name = this.NormalizeTemplateName(templateName || this.gCurrentTemplateName || "");
    if (!name) return Promise.reject(new Error("Template plugin name is missing"));

    var registered = this.GetTemplateHostPlugin(name);
    if (registered) return Promise.resolve(registered);

    // The runtime serves the executable file staged by the installed Pack.
    // Never execute JavaScript carried by a template card in the browser.
    this._templatePluginLoadPromises = this._templatePluginLoadPromises || {};
    if (this._templatePluginLoadPromises[name]) return this._templatePluginLoadPromises[name];

    var self = this;
    var scriptUrl = "/cinter/plugin-script?template=" + encodeURIComponent(name);
    if (this.IsHostedBrowser() && /^(SOURCE-Timestamp|UCREG-(MAGIC|POKEMON|YUGIOH))$/.test(name)) {
        // Reviewed, owner-authored rendering code; never execute embedded Pack scripts.
        scriptUrl = '/identifire/renderers/' + encodeURIComponent(name) + '.js';
    }
    var loading = new Promise(function (resolve, reject) {
        var script = document.createElement("script");
        script.async = true;
        script.src = scriptUrl;
        script.onload = function () {
            var plugin = self.GetTemplateHostPlugin(name);
            if (!plugin) {
                reject(new Error("Plugin script loaded without registration: " + name));
                return;
            }
            console.info("[Cinter.PlugIns] registered staged template plugin", name);
            resolve(plugin);
        };
        script.onerror = function () {
            reject(new Error("Failed to load staged template plugin: " + name + " (" + scriptUrl + ")"));
        };
        document.head.appendChild(script);
    });
    this._templatePluginLoadPromises[name] = loading.catch(function (error) {
        delete self._templatePluginLoadPromises[name];
        throw error;
    });
    return this._templatePluginLoadPromises[name];
};

/*
Shared card-to-CinterUI schema resolver.

Given a selected card and an intended template name, this returns the real
CinterUI template definition used to render properties.  Resolution order is:
1. the selected card's embedded package/template bundle, when present and usable
2. the registered/loaded template-card bundle for the selected template
3. loading that template-card bundle through Cinter.LoadTemplateCardBundle

The selected card remains the source of values.  This resolver only provides the
schema.  It intentionally does not fabricate generic panels or read loose
/user?/Templates JSON.
*/
Cinter.GetTemplateJsonForCard = function (card, templateName, options) {
    var name = this.NormalizeTemplateName(
        templateName ||
        (card && card.metadata && (card.metadata.template_name || card.metadata.template || card.metadata.template_id || card.metadata.templateId)) ||
        (card && (card.template_name || card.template || card.template_id || card.templateId)) ||
        this.gCurrentTemplateName || ""
    );
    if (!name) return Promise.resolve(null);

    // A saved Card can carry its original SVG; an ordinary content Card may
    // instead reference the installed template. Never use its content JSON as
    // artwork or hide a malformed embedded SVG behind the installed template.
    return Promise.resolve().then(() => {
        if (card) {
            const io = this.GetCardIO();
            const pkg = io.GetCardPackage(card);
            const svgPath = name + ".svg";
            if (pkg && pkg.assets.some(asset =>
                asset.path === svgPath || asset.path === "template/" + svgPath)) {
                const bundle = io.GetSVGTemplateBundle(card, name);
                return this.GetTemplateDefinitionFromBundle(name, bundle);
            }
        }
        return this.LoadTemplateCardBundle(name, options && options.forceReload === true)
            .then(bundle => this.GetTemplateDefinitionFromBundle(name, bundle));
    });
};
