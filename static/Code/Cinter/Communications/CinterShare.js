/*

CinterShare - Communication utility that links system-level action sheets (macOS/Windows) 
to workspace runtime states using a unified command-interceptor pattern.

----------------------------------------------------------------------------
IMPLEMENTATION AND IMPLEMENTOR CALL SAMPLES
----------------------------------------------------------------------------
To deploy this across your application architecture, integrate the utility 
directly into the main command orchestration loop of your workspace files.

Sample 1: Integration inside a Workspace File (e.g., /Code/Workspaces/ResearchWorkspace.js)
============================================================================
HandleCommand: function (control_element) {
    try {
        if (!control_element) return;

        // Pass the element context to CinterShare. 
        // Using .call(this) passes the workspace instance down as 'this'.
        if (typeof CinterShare !== "undefined" && 
            CinterShare.HandleWorkspaceCommand.call(this, control_element)) {
            return false; // Intercepted! Halt standard workspace execution flow.
        }

        // Standard command checks continue here...
        if (control_element.id === "research-send") {
            this.SendMessage();
            return false;
        }
    } catch (e) {
        console.error("ResearchWorkspace HandleCommand error", e);
    }
}

Sample 2: Declarative HTML Call Variants (Drop anywhere inside the Workspace DOM)
============================================================================
A) Attribute-driven approach:
<button data-command="share-context" class="btn">📤 Share View</button>

B) Class-driven style element link:
<a href="#" class="action-share" title="Export snapshot data">Share Workspace</a>

*/

(function () {
    /*
    Expose the share helper namespace on the page-global object.
    This module uses a singleton-style object rather than a constructed class.
    */
    var global = (function () { return this; }).call();
    global.CinterShare = {};
})();

/*
----------------------------------------------------------------------------
init
----------------------------------------------------------------------------
Initializes the base architecture configuration state.
*/
CinterShare.init = function () {
    console.log("[CinterShare] Unified context-driven communications bridge loaded.");
};

/*
----------------------------------------------------------------------------
HandleWorkspaceCommand
----------------------------------------------------------------------------
Evaluates commands triggered by user actions, dynamically reflects inward 
on the calling workspace's state to assemble metadata, and dispatches it out 
to native platform layers.

Parameters:
    - control_element: The target DOM node passed down from HandleCommand.

Returns:
    - Boolean: true if it intercepted and handled a share event, false otherwise.
    
Context Requirements:
    - MUST be invoked using: CinterShare.HandleWorkspaceCommand.call(this, element)
      so 'this' safely maps to the workspace state footprint.
*/
CinterShare.HandleWorkspaceCommand = function (control_element) {
    if (!control_element) return false;

    // Evaluate if the clicked element has our custom data command hook or signature class
    var isShareIntent = control_element.getAttribute('data-command') === "share-context" ||
        control_element.classList.contains("action-share");

    if (!isShareIntent) return false; // Hand back the execution thread immediately

    console.log("[CinterShare] Intercepted user action event. Compiling workspace footprint.");

    // 1. Establish structural fallback defaults
    var sharePayload = {
        title: "Cinter Application Link",
        text: "Sharing a live application workspace view snapshot.",
        url: window.location.href
    };

    // // 2. Context Reflection Sweep
    // // Inspect properties of the calling workspace ('this') to customize names dynamically
    // if (this.profile && this.profile.name) {
    //     sharePayload.title = "Collection Workspace: " + this.profile.name;
    // } else if (this.currentPlugin && this.currentPlugin.plugin) {
    //     sharePayload.title = "Research Workspace: " + (this.currentPlugin.plugin.name || "Active Channel");
    // }

    // 2. Context Reflection Sweep (Updated to explicitly capture Collection cards)
    if (this.currentCard && this.currentCard.meta) {
        // If inspecting a loaded card entry inside Collection workspace
        var cardName = this.currentCard.meta.name || this.currentCard.meta.title || "Untitled Card";
        sharePayload.title = "Collection: " + cardName;
        sharePayload.text = "Inspecting saved asset data within the catalog.";
    } else if (this.profile && this.profile.name) {
        sharePayload.title = "Collection Workspace: " + this.profile.name;
    } else if (this.currentPlugin && this.currentPlugin.plugin) {
        sharePayload.title = "Research Workspace: " + (this.currentPlugin.plugin.name || "Active Channel");
    }

    // // 3. Active State Parameter Scraping
    // // Safely pull state information depending on what is populated within the running layout
    // if (this.searchQuery) {
    //     sharePayload.text += " Filtered query matching: '" + this.searchQuery + "'";
    // } else if (this.values && this.values.prompt) {
    //     sharePayload.text += " Current focus prompt details: \"" + this.values.prompt + "\"";
    // }

    // 3. Param / Selection Scraper Extension
    if (this.cardfileSelectMode && this.cardfileSelectedCardKeys) {
        var selectedCount = Object.keys(this.cardfileSelectedCardKeys).length;
        if (selectedCount > 0) {
            sharePayload.text += " (" + selectedCount + " batch items currently highlighted)";
        }
    } else if (this.values && this.values.prompt) {
        sharePayload.text += " Current focus prompt details: \"" + this.values.prompt + "\"";
    }

    return CinterShare.share(sharePayload);
};

/*
----------------------------------------------------------------------------
share
----------------------------------------------------------------------------
Dispatches an explicit workspace-owned payload through the native share API.
Workspaces own payload preparation; CinterShare owns platform capability checks,
native action-sheet dispatch, and fallback behavior.
*/
CinterShare.share = function (payload) {
    payload = payload || {};

    var nativePayload = {};
    if (payload.title) nativePayload.title = String(payload.title);
    if (payload.text) nativePayload.text = String(payload.text);
    if (Array.isArray(payload.files) && payload.files.length) {
        nativePayload.files = payload.files;
    } else if (payload.url) {
        nativePayload.url = String(payload.url);
    }

    /*
    Execute synchronously when called from a workspace click handler so the
    browser retains the transient user activation required by navigator.share.
    */
    var canNativeShare = false;
    try {
        canNativeShare = !!(navigator.share && navigator.canShare && navigator.canShare(nativePayload));
    } catch (capabilityError) {
        console.warn("[CinterShare] Native share capability check failed.", capabilityError);
    }

    if (!canNativeShare) {
        CinterShare.executeFallback(payload);
        return true;
    }

    try {
        navigator.share(nativePayload)
            .then(function () {
                console.log("[CinterShare] Native action sheets successfully handled payload distribution.");
            })
            .catch(function (err) {
                if (err.name === "AbortError") {
                    console.log("[CinterShare] Sharing process dismissed cleanly by platform user.");
                } else {
                    console.warn("[CinterShare] Native handling failed at execution runtime. Swapping to fallback.", err);
                    CinterShare.executeFallback(payload);
                }
            });
    } catch (shareError) {
        console.warn("[CinterShare] Native share dispatch failed. Swapping to fallback.", shareError);
        CinterShare.executeFallback(payload);
    }

    return true;
};

/*
----------------------------------------------------------------------------
executeFallback
----------------------------------------------------------------------------
Fallback behavioral path linking outward to adjacent CinterClipboard modules 
if native modern action windows are inaccessible.
*/
CinterShare.executeFallback = function (payload) {
    payload = payload || {};

    /*
    A file share must preserve the selected file. Copying the application URL
    would discard the card payload and expose a local runtime address instead.
    */
    if (Array.isArray(payload.files) && payload.files.length) {
        console.warn("[CinterShare] Native file sharing unavailable in this environment.");
        alert("Native file sharing is unavailable in this environment.");
        return;
    }

    console.warn("[CinterShare] Native action sheets unavailable. Routing data to clipboard fallback chain.");
    var fallbackText = String(payload.url || payload.text || "");

    // Look for the page-global clipboard sequence wrapper
    if (typeof CinterCopyTextToClipboard === "function") {
        CinterCopyTextToClipboard(fallbackText);
        alert("Platform sharing limitations are applied in this environment. Share details have been copied to your clipboard.");
    } else {
        // Bare fallback string print if everything else fails
        alert("Share parameters: " + fallbackText);
    }
};

/*
Initialize share engine defaults immediately when the module loads into memory.
*/
CinterShare.init();
