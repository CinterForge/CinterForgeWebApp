// CollectionAutomationRunner.js
// -----------------------------
// Frontend-driven batch automation entry point for Collection.
//
// Keep this file isolated from the rest of the app: planners and filesystem
// discovery live on the Python side, while card rendering/saving stays in the
// existing JavaScript path.  The first pass wires safe dry-run planning for Pack
// and MOD refacing so the UI can prove the seam before overwriting card files.

var CollectionAutomationRunner = (function () {
  "use strict";

  var DEFAULT_TIMEOUT_MS = 120000;

  function safeString(value) {
    return String(value == null ? "" : value).trim();
  }

  function getCinter() {
    return window.Cinter || window.gCinter || null;
  }

  function getServiceBase() {
    var cinter = getCinter();
    try {
      if (cinter && typeof cinter.GetViewerServiceBase === "function") {
        var base = safeString(cinter.GetViewerServiceBase());
        if (base) return base.replace(/\/$/, "");
      }
    } catch (_) { }
    try {
      if (cinter && cinter.viewerServiceBase) return safeString(cinter.viewerServiceBase).replace(/\/$/, "");
    } catch (_) { }
    if (window.location && window.location.origin) return window.location.origin.replace(/\/$/, "");
    return "";
  }

  function updateStatus(message, state) {
    var text = safeString(message);
    var cinter = getCinter();
    try {
      if (cinter && typeof cinter.UpdateStatusBar === "function") {
        cinter.UpdateStatusBar(text, { origin: "Collection.Automation", state: state || "info" });
        return;
      }
    } catch (_) { }
    try { console.log("[Collection.Automation] " + text); } catch (_) { }
  }

  function yieldToBrowser(delayMs) {
    // Long automation runs must give the WebView a chance to paint, process
    // input, and service timers between cards.  This does not make a single
    // compositor render interruptible, but it prevents the whole batch from
    // becoming one long main-thread turn.
    return new Promise(function (resolve) {
      window.setTimeout(resolve, Math.max(0, Number(delayMs || 0) || 0));
    });
  }

  function normalizeKind(kind) {
    var clean = safeString(kind).toLowerCase().replace(/_/g, "-");
    if (!clean) return "update-dlc-artwork";
    return clean;
  }

  function requestBody(path, body, options) {
    options = options || {};
    var base = getServiceBase();
    if (!base) return Promise.reject(new Error("Missing viewer service base for automation request."));

    var controller = (typeof AbortController !== "undefined") ? new AbortController() : null;
    var timer = null;
    var timeoutMs = Number(options.timeoutMs || DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
    if (controller && timeoutMs > 0) {
      timer = setTimeout(function () {
        try { controller.abort(); } catch (_) { }
      }, timeoutMs);
    }

    return fetch(base + path, {
      method: "POST",
      cache: "no-store",
      body: body,
      signal: controller ? controller.signal : undefined
    }).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { ok: false, error: text || "Invalid JSON response" }; }
        if (!response.ok || !data || data.ok === false) {
          throw new Error((data && data.error) || ("Automation request failed: " + response.status));
        }
        return data;
      });
    }).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function requestJson(path, payload, options) {
    var headers = { "Content-Type": "application/json" };
    var body = JSON.stringify(payload || {});
    options = Object.assign({}, options || {}, { headers: headers });

    var base = getServiceBase();
    if (!base) return Promise.reject(new Error("Missing viewer service base for automation request."));
    var controller = (typeof AbortController !== "undefined") ? new AbortController() : null;
    var timer = null;
    var timeoutMs = Number(options.timeoutMs || DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
    if (controller && timeoutMs > 0) {
      timer = setTimeout(function () { try { controller.abort(); } catch (_) { } }, timeoutMs);
    }
    return fetch(base + path, {
      method: "POST",
      cache: "no-store",
      headers: headers,
      body: body,
      signal: controller ? controller.signal : undefined
    }).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { ok: false, error: text || "Invalid JSON response" }; }
        if (!response.ok || !data || data.ok === false) {
          throw new Error((data && data.error) || ("Automation request failed: " + response.status));
        }
        return data;
      });
    }).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function requestForm(path, fields, file, options) {
    var form = new FormData();
    Object.keys(fields || {}).forEach(function (key) {
      form.append(key, fields[key] == null ? "" : String(fields[key]));
    });
    if (file) form.append("spreadsheet", file, file.name || "Batch Generate Cards.xlsx");
    return requestBody(path, form, options);
  }

  function promptForSpreadsheet(kind) {
    return new Promise(function (resolve) {
      var input = document.createElement("input");
      input.type = "file";
      input.accept = ".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv";
      input.style.position = "fixed";
      input.style.left = "-10000px";
      input.style.top = "-10000px";
      input.setAttribute("aria-hidden", "true");
      var done = false;
      var focusTimer = null;
      function cleanup(file) {
        if (done) return;
        done = true;
        if (focusTimer) window.clearTimeout(focusTimer);
        try { window.removeEventListener("focus", onFocus); } catch (_) { }
        try { if (input.parentNode) input.parentNode.removeChild(input); } catch (_) { }
        resolve(file || null);
      }
      function onFocus() {
        focusTimer = window.setTimeout(function () {
          if (!done && (!input.files || !input.files.length)) cleanup(null);
        }, 350);
      }
      input.addEventListener("change", function () {
        cleanup(input.files && input.files.length ? input.files[0] : null);
      });
      window.addEventListener("focus", onFocus);
      window.setTimeout(function () {
        try { document.body.appendChild(input); input.click(); } catch (_) { cleanup(null); }
      }, 0);
    });
  }

  function automationNeedsSpreadsheet(kind) {
    kind = normalizeKind(kind);
    return kind === "batch-create-cards";
  }

  function normalizeArtworkSlotKey(value) {
    return safeString(value).toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  }

  function addArtworkSlotMapKey(assetMap, key, image) {
    key = safeString(key);
    if (!key || !image || assetMap[key]) return;
    assetMap[key] = image;
  }

  function artworkSlotNames(slot) {
    slot = slot || {};
    var names = [];
    function add(value) {
      value = safeString(value);
      if (value && names.indexOf(value) < 0) names.push(value);
    }
    add(slot.name);
    add(slot.label);
    add(slot.slot);
    add(slot.id);
    var matches = Array.isArray(slot.match_names) ? slot.match_names : [];
    for (var i = 0; i < matches.length; i++) add(matches[i]);
    var copy = names.slice();
    for (var n = 0; n < copy.length; n++) {
      var clean = safeString(copy[n]).replace(/\s*\([^)]*\)\s*$/g, "").trim();
      add(clean);
      add(clean + " (artwork)");
      add(clean + " (image)");
      add(normalizeArtworkSlotKey(clean));
    }
    return names;
  }

  function fetchArtworkSlotAssetMap(item) {
    var slots = Array.isArray(item && item.artwork_slots) ? item.artwork_slots : [];
    if (!slots.length) return Promise.resolve(null);
    var assetMap = {};
    var loaded = 0;
    var chain = Promise.resolve();
    slots.forEach(function (slot) {
      chain = chain.then(function () {
        var url = safeString(slot && (slot.url || slot.ref || slot.path));
        if (!url) return null;
        return fetchBlob(url, "PSD artwork slot").then(function (blob) {
          if (!(blob instanceof Blob) || !blob.size) return null;
          return loadImageFromBlob(blob).then(function (img) {
            var names = artworkSlotNames(slot);
            for (var i = 0; i < names.length; i++) addArtworkSlotMapKey(assetMap, names[i], img);
            loaded += 1;
            return null;
          });
        }).catch(function (err) {
          console.warn("[Collection.Automation] PSD artwork slot unavailable", slot, err);
          return null;
        });
      });
    });
    return chain.then(function () {
      if (!loaded) return null;
      console.log("[Collection.Automation] loaded PSD artwork slots", { id: safeString(item && item.id), slots: loaded });
      return assetMap;
    });
  }

  function dataUrlToBlob(dataUrl) {
    var match = /^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,(.*)$/i.exec(String(dataUrl || ""));
    if (!match) return null;
    var bin = atob(match[2]);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: match[1] || "application/octet-stream" });
  }

  function fetchBlob(url, label) {
    var text = safeString(url);
    if (!text) return Promise.reject(new Error("Missing " + (label || "file") + " URL."));
    return fetch(text, { cache: "no-store" }).then(function (response) {
      if (!response.ok) throw new Error("Failed fetching " + (label || text) + ": " + response.status);
      return response.blob();
    });
  }

  function revokeAutomationObjectUrl(img) {
    try {
      if (img && img.__automationObjectUrl) {
        URL.revokeObjectURL(img.__automationObjectUrl);
        img.__automationObjectUrl = "";
      }
    } catch (_) { }
  }

  function loadImageFromBlob(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();

      /*
      Keep the object URL alive after image.onload.  The card decode path calls
      through the existing Cinter/EXIF reader, and that reader may re-open
      img.src asynchronously after the initial browser image decode completes.
      Revoking on onload races that path and produces intermittent
      blob:... ERR_FILE_NOT_FOUND failures.  The caller revokes after the card
      payload callback has completed.
      */
      img.__automationObjectUrl = url;
      img.onload = function () { resolve(img); };
      img.onerror = function () {
        revokeAutomationObjectUrl(img);
        reject(new Error("Failed decoding image blob."));
      };
      img.src = url;
    });
  }

  function addCommonArtworkAliases(assetMap, image) {
    if (!assetMap || !image) return;

    // Keep generic artwork aliases generic.  Do not manufacture PSD layer-name
    // aliases such as "Artwork-Framed (artwork)" here: those names are also used
    // by Kevin-authored template raster/smart-object layers.  Exact replacement
    // slot names must come from backend artwork_slots, while template-owned PSD
    // layer images keep resolving to the staged Builds/Templates/Output pixels.
    [
      "art", "artwork", "image", "preview", "thumbnail",
      "art_original", "artwork_original", "source_image"
    ].forEach(function (key) {
      addArtworkSlotMapKey(assetMap, key, image);
      addAutomationAssetAlias(assetMap, key, image, true);
    });
  }

  function externalArtworkAssetMapFromBlob(blob) {
    if (!(blob instanceof Blob) || !blob.size) return Promise.resolve(null);
    return loadImageFromBlob(blob).then(function (img) {
      var assetMap = {};
      addCommonArtworkAliases(assetMap, img);
      return assetMap;
    });
  }


  function packContentArtworkAssetMapFromAssets(assets) {
    // Pack rows do not have spreadsheet artwork_path values. Their visible face
    // is still rendered in-app, and Pack templates that contain artwork/smart
    // object slots should receive the freshly fetched child/content cards as the
    // artwork source. This keeps generate_build_assets.py out of the visual-face
    // business while allowing Kevin's Pack PSDs to show their contained card art.
    assets = Array.isArray(assets) ? assets : [];
    if (!assets.length) return Promise.resolve(null);
    var assetMap = {};
    var loaded = 0;
    var chain = Promise.resolve();
    assets.forEach(function (asset, index) {
      chain = chain.then(function () {
        asset = asset || {};
        var blob = asset.blob || asset.file || asset.data || null;
        if (!(blob instanceof Blob) || !blob.size) return null;
        return loadImageFromBlob(blob).then(function (img) {
          loaded += 1;
          // Pack content cards are payload children, not a blanket replacement
          // for every PSD layer whose name contains "artwork".  Bind them by
          // their real ids/paths/roles only; otherwise a single child card can
          // overwrite authored background/frame/map smart-object pixels.
          [
            asset.id,
            asset.name,
            asset.path,
            asset.role,
            "pack_content",
            "pack_content_card",
            "content_card",
            "child_card",
            "payload_card",
            "card_" + index,
            "pack_content_" + index
          ].forEach(function (key) {
            key = safeString(key);
            if (!key) return;
            addArtworkSlotMapKey(assetMap, key, img);
            addAutomationAssetAlias(assetMap, key, img, true);
          });
          return null;
        });
      });
    });
    return chain.then(function () {
      if (!loaded) return null;
      console.log("[Collection.Automation] loaded Pack content artwork assets", { count: loaded });
      return assetMap;
    });
  }

  function revokeAssetMapObjectUrls(assetMap) {
    if (!assetMap || typeof assetMap !== "object") return;
    var seen = [];
    Object.keys(assetMap).forEach(function (key) {
      var value = assetMap[key];
      if (!value || seen.indexOf(value) >= 0) return;
      seen.push(value);
      revokeAutomationObjectUrl(value);
    });
  }

  function decodeCardBlob(cinter, blob, item, decodeOptions) {
    decodeOptions = decodeOptions || {};
    return loadImageFromBlob(blob).then(function (img) {
      return new Promise(function (resolve, reject) {
        var io = (cinter && cinter.controlCardIO) || cinter;
        var priorSkipPayloadAssetDataUrls = io ? io._skipPayloadAssetDataUrls : undefined;
        if (io && decodeOptions.skipPayloadAssetDataUrls === true) io._skipPayloadAssetDataUrls = true;

        function restoreDecodeMode() {
          if (!io) return;
          if (priorSkipPayloadAssetDataUrls === undefined) {
            try { delete io._skipPayloadAssetDataUrls; } catch (_) { io._skipPayloadAssetDataUrls = false; }
          } else {
            io._skipPayloadAssetDataUrls = priorSkipPayloadAssetDataUrls;
          }
        }

        function fail(err) {
          restoreDecodeMode();
          revokeAutomationObjectUrl(img);
          reject(err);
        }
        try {
          cinter.LoadCinterCardFromMemory(img, blob, function (cardData) {
            restoreDecodeMode();
            if (!cardData) { fail(new Error("Card payload decode returned no data.")); return; }
            try { cardData.metadata = JSON.parse(cardData.json_string || "{}"); } catch (_) { cardData.metadata = {}; }
            cardData.file = blob;
            cardData.img = img;
            cardData.__automationItem = item || null;
            revokeAutomationObjectUrl(img);
            resolve(cardData);
          });
        } catch (e) { fail(e); }
      });
    });
  }


  function syntheticAutomationCardData(item) {
    // Pack master cards can be very large because they carry embedded Pack
    // payloads/registry cards.  Update DLC Artwork does not need to decode the
    // existing Pack master to re-render the visible face; the backend plan
    // already supplies the target path, template, generated number/date fields,
    // and current pack_contents.  Decoding the old Pack JPEG here can block the
    // WebView before the first Pack template is staged, which looks like the
    // automation simply stopped at Packs.
    var meta = {};
    var bindings = item && item.render_bindings && typeof item.render_bindings === "object" ? item.render_bindings : {};
    Object.keys(bindings || {}).forEach(function (key) {
      if (bindings[key] !== undefined && bindings[key] !== null) meta[key] = bindings[key];
    });
    [
      "template_name", "template", "template_id", "title", "name", "type",
      "description", "version", "publish_date", "number",
      "download_size", "pack_content_count", "content_count"
    ].forEach(function (key) {
      if (item && item[key] !== undefined && item[key] !== null && safeString(item[key]) !== "") meta[key] = item[key];
    });
    return {
      metadata: meta,
      extra_json_blobs: {},
      file: null,
      img: null,
      __automationItem: item || null,
      __syntheticPackCardData: true
    };
  }

  function assetDataUrlToAsset(asset, index) {
    asset = asset || {};
    var dataUrl = asset.dataUrl || asset.dataURL || "";
    var blob = dataUrlToBlob(dataUrl);
    if (!(blob instanceof Blob) || !blob.size) return null;
    var mime = safeString(asset.mime || blob.type || "application/octet-stream");
    var kind = safeString(asset.kind || asset.type || (mime.indexOf("image/") === 0 ? "image" : "file"));
    var role = safeString(asset.role || "");
    var key = (kind + " " + role + " " + safeString(asset.path || asset.name || asset.id)).toLowerCase();
    if (key.indexOf("card_thumbnail") >= 0 || key.indexOf("cardthumb") >= 0) return null;
    if (key.indexOf("artwork_thumbnail") >= 0 || key.indexOf("artthumb") >= 0) return null;
    if (key.indexOf("artwork_original") >= 0 || key.indexOf("artworkoriginal") >= 0) return null;
    return {
      id: safeString(asset.id || asset.path || asset.name || ("preserved_asset_" + index)),
      path: safeString(asset.path || asset.id || asset.name || ("assets/preserved_asset_" + index)),
      name: safeString(asset.name || (safeString(asset.path || asset.id).split("/").pop()) || ("preserved_asset_" + index)),
      mime: mime,
      kind: kind,
      role: role,
      blob: blob,
      metadata: asset.metadata && typeof asset.metadata === "object" ? asset.metadata : {}
    };
  }

  function automationAssetPath(asset) {
    asset = asset || {};
    return safeString(asset.path || asset.id || asset.key || asset.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
  }

  function isGeneratedOrTemplatePayloadAsset(asset) {
    // Re-facing should not re-embed old generated thumbnails/artwork, nor old
    // PSD/template layer payloads from a previously rewritten card. The current
    // template is fetched from Builds/Templates/Output for rendering only; Pack/MOD
    // cards store template refs instead of carrying private template bundles.
    asset = asset || {};
    var path = automationAssetPath(asset).toLowerCase();
    var role = safeString(asset.role).toLowerCase();
    var kind = safeString(asset.kind || asset.type).toLowerCase();
    var haystack = [path, role, kind].join(" ");
    if (!path && !role && !kind) return true;
    if (/^(card|artwork|source_image)\//.test(path)) return true;
    if (haystack.indexOf("card_thumbnail") >= 0 || haystack.indexOf("cardthumb") >= 0) return true;
    if (haystack.indexOf("artwork_thumbnail") >= 0 || haystack.indexOf("artthumb") >= 0) return true;
    if (haystack.indexOf("artwork_original") >= 0 || haystack.indexOf("artworkoriginal") >= 0) return true;
    if (path === "template.json" || /(^|\/)template\.json$/.test(path)) return true;
    if (/^layers\//.test(path) || /\/layers\//.test(path)) return true;
    if (role === "layer" || role.indexOf("template") >= 0 || role.indexOf("psd") >= 0) return true;
    return false;
  }

  function preservedAssetsFromCard(cardData) {
    var extra = (cardData && cardData.extra_json_blobs) || {};
    var list = Array.isArray(extra.asset_list) ? extra.asset_list : (Array.isArray(extra.assets) ? extra.assets : []);
    var out = [];
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      if (isGeneratedOrTemplatePayloadAsset(list[i])) continue;
      var asset = assetDataUrlToAsset(list[i], i);
      if (!asset || isGeneratedOrTemplatePayloadAsset(asset)) continue;
      var key = automationAssetPath(asset).toLowerCase();
      if (key && seen[key]) continue;
      if (key) seen[key] = true;
      out.push(asset);
    }
    return out;
  }


  function fetchFreshPackContentAssets(item) {
    var group = safeString(item && (item.automation_group || item.group));
    var contents = Array.isArray(item && item.pack_contents) ? item.pack_contents : [];
    if (group !== "pack" || !contents.length) return Promise.resolve([]);

    var fetched = [];
    var chain = Promise.resolve();
    contents.forEach(function (content, index) {
      chain = chain.then(function () {
        var url = safeString(content && (content.card_url || content.url));
        if (!url) return null;
        return fetchBlob(url, "pack content card").then(function (blob) {
          if (!(blob instanceof Blob) || !blob.size) return null;
          var explicitPath = safeString(content.asset_path || content.card_path || content.card || "");
          var rawPath = safeString(explicitPath || content.name || ("pack_content_" + index + ".jpg"));
          var fileName = safeString((rawPath.split(/[\/]/).pop()) || content.name || ("pack_content_" + index + ".jpg"));
          fetched.push({
            id: safeString(content.id || content.name || content.title || rawPath || ("pack_content_" + index)),
            path: safeString(explicitPath || ("pack_contents/" + fileName)),
            explicitPath: explicitPath,
            name: fileName,
            mime: safeString(blob.type || "image/jpeg"),
            kind: "card",
            role: safeString(content.asset_role || content.role || "pack_content_card"),
            blob: blob,
            sourceUrl: url,
            metadata: content && typeof content === "object" ? Object.assign({}, content) : {}
          });
          return null;
        }).catch(function (err) {
          console.warn("[Collection.Automation] pack content card unavailable; preserving existing embedded content", content, err);
          return null;
        });
      });
    });
    return chain.then(function () {
      if (fetched.length) console.log("[Collection.Automation] fetched fresh pack content cards", { id: safeString(item && item.id), count: fetched.length });
      return fetched;
    });
  }

  function exactPackContentArtworkMapFromAssets(assets, templateBundle) {
    // Pack child cards are allowed to feed a Pack thumbnail only when the Pack
    // sidecar JSON explicitly names that card file/ref. This is still a data
    // contract, not a search: no basename sweep, no artwork-slot fallback, and
    // no sibling PACK/INSTALL aliases are generated here.
    assets = Array.isArray(assets) ? assets : [];
    if (!assets.length) return Promise.resolve(null);
    var wanted = collectPackExactTemplateAssetKeys(templateBundle);
    if (!wanted || !Object.keys(wanted).length) return Promise.resolve(null);
    var out = {};
    var chain = Promise.resolve();

    function addExactIfWanted(key, dataUrl) {
      automationExactAssetLookupKeys(key).forEach(function (candidate) {
        if (candidate && wanted[candidate] && !out[candidate]) out[candidate] = dataUrl;
      });
    }

    assets.forEach(function (asset) {
      chain = chain.then(function () {
        if (!asset || !(asset.blob instanceof Blob) || !asset.blob.size) return null;
        return blobToDataUrl(asset.blob).then(function (dataUrl) {
          if (!dataUrl) return null;
          var meta = asset.metadata && typeof asset.metadata === "object" ? asset.metadata : {};
          [
            asset.explicitPath,
            asset.path,
            asset.sourceUrl,
            meta.asset_path,
            meta.card_path,
            meta.card,
            meta.card_ref,
            meta.card_url,
            meta.url
          ].forEach(function (key) { addExactIfWanted(key, dataUrl); });
          return null;
        });
      });
    });

    return chain.then(function () {
      var count = Object.keys(out).length;
      if (count) {
        try {
          console.log("[Collection.Automation] Pack content cards bound by exact sidecar references", { keys: count });
        } catch (_) { }
      }
      return count ? out : null;
    });
  }

  function isoDateToday() {
    var d = new Date();
    var mm = String(d.getMonth() + 1).padStart(2, "0");
    var dd = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + mm + "-" + dd;
  }


  function makeFallbackArtworkBlob() {
    return new Promise(function (resolve) {
      try {
        var canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 32;
        var ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        canvas.toBlob(function (blob) {
          resolve(blob || null);
        }, "image/jpeg", 0.92);
      } catch (_) {
        resolve(null);
      }
    });
  }

  function normalizedMetadataKey(value) {
    return safeString(value).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  }

  function unwrapBindingValue(raw) {
    // Backend plan bindings are objects like { source, value, rule }.  The
    // renderer needs the concrete value, not the string "[object Object]".
    // Keep this local to automation so the shared compositor/text renderer
    // remains unchanged.
    var guard = 0;
    while (raw && typeof raw === "object" && !(raw instanceof Blob) && guard < 4) {
      guard += 1;
      if (Object.prototype.hasOwnProperty.call(raw, "value")) { raw = raw.value; continue; }
      if (Object.prototype.hasOwnProperty.call(raw, "text")) { raw = raw.text; continue; }
      if (Object.prototype.hasOwnProperty.call(raw, "display")) { raw = raw.display; continue; }
      if (Object.prototype.hasOwnProperty.call(raw, "name")) { raw = raw.name; continue; }
      break;
    }
    return raw;
  }

  function bindingValue(item, key) {
    var bindings = item && item.render_bindings && typeof item.render_bindings === "object" ? item.render_bindings : {};
    var fields = item && item.fields && typeof item.fields === "object" ? item.fields : {};
    var cleanKey = stripTemplateUiHint(key);
    var raw = unwrapBindingValue(bindings[key]);
    if (raw == null || raw === "") raw = unwrapBindingValue(bindings[cleanKey]);
    if (raw == null || raw === "") raw = unwrapBindingValue(fields[normalizedMetadataKey(key)]);
    if (raw == null || raw === "") raw = unwrapBindingValue(fields[normalizedMetadataKey(cleanKey)]);
    if (raw == null || raw === "") raw = unwrapBindingValue(fields[key]);
    if (raw == null || raw === "") raw = unwrapBindingValue(fields[cleanKey]);

    // The visible PSD field is now "Number (display)".  Keep "Number" as a
    // tolerance alias, but always look for the display field first so new pack
    // and MOD templates get the generated sequence number.
    if ((raw == null || raw === "") && key === "Number") raw = unwrapBindingValue(bindings["Number (display)"]);
    if ((raw == null || raw === "") && key === "Number (display)") raw = unwrapBindingValue(bindings.Number);
    if ((raw == null || raw === "") && (key === "Number" || key === "Number (display)") && item && item.automation_number != null) raw = item.automation_number;

    if ((raw == null || raw === "") && key === "Publish Date") raw = unwrapBindingValue(bindings["Publish Date (display)"]);
    if ((raw == null || raw === "") && key === "Publish Date (display)") raw = unwrapBindingValue(bindings["Publish Date"]);
    if ((raw == null || raw === "") && (key === "Publish Date" || key === "Publish Date (display)") && item && item.automation_publish_date != null) raw = item.automation_publish_date;

    raw = safeString(raw);
    if (raw === "${build_date}") return isoDateToday();
    if (raw === "${machine_name}") { var h = getCinter(); return safeString(h && (h.gMachineName || h.machineName)); }
    if (raw === "${steam_name}") { var hs = getCinter(); return safeString(hs && (hs.gSteamDisplayName || hs.gSteamName || hs.gSteamUser)); }
    if (raw === "${powered_by}") return "Powered by CinterForge";
    if (raw === "${uci}") return "";
    return raw;
  }

  function putMetadataAlias(meta, key, value) {
    value = safeString(value);
    if (!key || !value) return;
    meta[key] = value;
    var clean = stripTemplateUiHint(key);
    if (clean && clean !== key) meta[clean] = value;
    var normalized = normalizedMetadataKey(key);
    if (normalized) meta[normalized] = value;
    var cleanNormalized = normalizedMetadataKey(clean);
    if (cleanNormalized) meta[cleanNormalized] = value;
  }

  function downloadSizeValue(item, meta) {
    var keys = ["Download Size (text)", "Download Size", "Download Size (display)", "Size", "Size (text)", "Size (display)", "download_size", "download_size_text", "download_size_display", "size"];
    for (var i = 0; i < keys.length; i++) {
      var v = bindingValue(item, keys[i]);
      if (v) return v;
    }
    meta = meta || {};
    for (var m = 0; m < keys.length; m++) {
      var key = keys[m];
      if (meta[key] !== undefined && meta[key] !== null && safeString(meta[key]) !== "") return safeString(meta[key]);
      var normalized = normalizedMetadataKey(key);
      if (normalized && meta[normalized] !== undefined && meta[normalized] !== null && safeString(meta[normalized]) !== "") return safeString(meta[normalized]);
    }
    return "";
  }

  function applyPlanRenderBindingMetadataAliases(meta, item) {
    var bindings = item && item.render_bindings && typeof item.render_bindings === "object" ? item.render_bindings : {};
    Object.keys(bindings).forEach(function (key) {
      putMetadataAlias(meta, key, bindingValue(item, key));
    });
  }

  function buildRenderMetadata(item, cardData) {
    var existing = Object.assign({}, (cardData && cardData.metadata) || {});
    var group = safeString(item.automation_group || item.group || "");
    var meta = Object.assign({}, existing);
    function put(k, v) { v = safeString(v); if (v) meta[k] = v; }
    if (group === "mod-dlc") {
      put("name", bindingValue(item, "Name"));
      put("title", bindingValue(item, "Name"));
      put("card_title", bindingValue(item, "Name"));
      put("category", bindingValue(item, "Category"));
      put("type", bindingValue(item, "Category"));
      var enriched = bindingValue(item, "Enriched Description");
      put("enriched_description", enriched);
      put("description", enriched);
      put("number", bindingValue(item, "Number (display)") || bindingValue(item, "Number"));
    } else {
      put("title", bindingValue(item, "Title"));
      put("card_title", bindingValue(item, "Title"));
      put("type", bindingValue(item, "Type"));
      put("description", bindingValue(item, "Description"));
      put("number", bindingValue(item, "Number (display)") || bindingValue(item, "Number"));
    }
    put("download_size", downloadSizeValue(item, meta));
    put("publish_date", bindingValue(item, "Publish Date (display)") || bindingValue(item, "Publish Date") || isoDateToday());
    put("version", bindingValue(item, "Version") || "1.0");
    if (!safeString(meta.number) && item && item.automation_number != null) meta.number = safeString(item.automation_number);
    if (!safeString(meta.publish_date)) meta.publish_date = isoDateToday();
    put("machine_name", bindingValue(item, "Machine Name"));
    put("steam_name", bindingValue(item, "Steam Name"));
    put("powered_by", bindingValue(item, "Powered By") || "Powered by CinterForge");
    put("template_name", item.template_name || meta.template_name || meta.template);
    meta.template = meta.template_name;
    meta.template_id = meta.template_name;
    meta.templateId = meta.template_name;

    // Generic PSD templates can bind either to clean metadata keys, literal PSD
    // layer names, or sanitized keys exported from the PSD converter.  Populate
    // all forms so fields like "Number (display)" and "Publish Date (display)"
    // resolve even when the template JSON stored a normalized binding key.
    var titleValue = meta.title || meta.card_title || meta.name;
    var typeValue = meta.type || meta.category;
    var descValue = meta.description || meta.enriched_description;
    var dateValue = meta.publish_date;
    var downloadSize = meta.download_size || downloadSizeValue(item, meta);
    var numberValue = meta.number;
    var versionValue = meta.version || "1.0";
    applyPlanRenderBindingMetadataAliases(meta, item);
    putMetadataAlias(meta, "Title", titleValue);
    putMetadataAlias(meta, "Title (text)", titleValue);
    putMetadataAlias(meta, "Name", titleValue);
    putMetadataAlias(meta, "Name (text)", titleValue);
    putMetadataAlias(meta, "Type", typeValue);
    putMetadataAlias(meta, "Type(text)", typeValue);
    putMetadataAlias(meta, "Type (text)", typeValue);
    putMetadataAlias(meta, "Category", typeValue);
    putMetadataAlias(meta, "Category (display)", typeValue);
    putMetadataAlias(meta, "Description", descValue);
    putMetadataAlias(meta, "Description (textarea)", descValue);
    putMetadataAlias(meta, "Enriched Description", descValue);
    putMetadataAlias(meta, "Enriched Description (textarea)", descValue);
    putMetadataAlias(meta, "Download Size", downloadSize);
    putMetadataAlias(meta, "Download Size (text)", downloadSize);
    putMetadataAlias(meta, "Download Size (display)", downloadSize);
    putMetadataAlias(meta, "Size", downloadSize);
    putMetadataAlias(meta, "Size (text)", downloadSize);
    putMetadataAlias(meta, "Size (display)", downloadSize);
    putMetadataAlias(meta, "download_size", downloadSize);
    putMetadataAlias(meta, "download_size_text", downloadSize);
    putMetadataAlias(meta, "download_size_display", downloadSize);
    putMetadataAlias(meta, "size", downloadSize);
    putMetadataAlias(meta, "Publish Date", dateValue);
    putMetadataAlias(meta, "publishDate", dateValue);
    putMetadataAlias(meta, "publish_date", dateValue);
    putMetadataAlias(meta, "publish_date_display", dateValue);
    putMetadataAlias(meta, "publish_date_layer", dateValue);
    putMetadataAlias(meta, "publish_date_date", dateValue);
    putMetadataAlias(meta, "display_date", dateValue);
    putMetadataAlias(meta, "card_date", dateValue);
    putMetadataAlias(meta, "current_day", dateValue);
    putMetadataAlias(meta, "date", dateValue);
    putMetadataAlias(meta, "Date", dateValue);
    putMetadataAlias(meta, "Date (date)", dateValue);
    putMetadataAlias(meta, "Date (display)", dateValue);
    putMetadataAlias(meta, "Current Day", dateValue);
    putMetadataAlias(meta, "Current Day (date)", dateValue);
    putMetadataAlias(meta, "Publish Date (date)", dateValue);
    putMetadataAlias(meta, "Publish Date(display)", dateValue);
    putMetadataAlias(meta, "Publish Date (display)", dateValue);
    putMetadataAlias(meta, "Version", versionValue);
    putMetadataAlias(meta, "Version (display)", versionValue);
    putMetadataAlias(meta, "Number (display)", numberValue);
    putMetadataAlias(meta, "Number", numberValue);
    putMetadataAlias(meta, "number", numberValue);
    putMetadataAlias(meta, "number_display", numberValue);
    putMetadataAlias(meta, "number_layer", numberValue);
    putMetadataAlias(meta, "display_number", numberValue);
    putMetadataAlias(meta, "card_number", numberValue);
    putMetadataAlias(meta, "cardNumber", numberValue);
    putMetadataAlias(meta, "current_number", numberValue);
    putMetadataAlias(meta, "Number (text)", numberValue);
    putMetadataAlias(meta, "Machine Name", meta.machine_name);
    putMetadataAlias(meta, "Machine Name (text)", meta.machine_name);
    putMetadataAlias(meta, "Steam Name", meta.steam_name);
    putMetadataAlias(meta, "Steam Name (display)", meta.steam_name);
    putMetadataAlias(meta, "Powered By", meta.powered_by);
    putMetadataAlias(meta, "Powered By (display)", meta.powered_by);
    var planCount = item && (item.pack_content_count || item.content_count);
    if (planCount !== undefined && planCount !== null && safeString(planCount) !== "") {
      putPackCardCountAliases(meta, planCount);
    }

    meta.save_intent = "overwrite";
    return meta;
  }



  function packCardCountDisplay(count) {
    var n = parseInt(count, 10);
    if (!isFinite(n) || n < 0) n = 0;
    return "Contains " + n + " " + (n === 1 ? "Card" : "Cards");
  }

  function putPackCardCountAliases(meta, count) {
    if (!meta) return;
    var display = packCardCountDisplay(count);
    putMetadataAlias(meta, "Card Count", display);
    putMetadataAlias(meta, "Card Count (display)", display);
    putMetadataAlias(meta, "Card Count (text)", display);
    putMetadataAlias(meta, "card_count", display);
    putMetadataAlias(meta, "card_count_display", display);
    putMetadataAlias(meta, "content_count", String(parseInt(count, 10) || 0));
    putMetadataAlias(meta, "pack_content_count", String(parseInt(count, 10) || 0));
  }

  function stripTemplateUiHint(name) {
    return safeString(name).replace(/\s*\([^)]*\)\s*$/g, "").trim();
  }


  function normalizeAutomationAssetKey(key) {
    var value = safeString(key).replace(/\\+/g, "/").trim();
    if (!value) return "";
    try { value = decodeURIComponent(value); } catch (_) { }
    value = value.replace(/^file:\/\/+/, "").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+/g, "/");
    return value;
  }

  function striptAutomationExtension(value) {
    value = safeString(value);
    return value ? value.replace(/\.[^.\/]+$/g, "") : "";
  }

  function addAutomationAssetAlias(map, key, dataUrl, overwrite) {
    if (!map || !key || !dataUrl) return;
    var normalized = normalizeAutomationAssetKey(key);
    if (!normalized) return;
    var basename = normalized.split("/").pop();
    var basenameNoExt = basename ? basename.replace(/\.[^.]+$/g, "") : "";
    var layerNameNoIndex = basenameNoExt
      ? basenameNoExt.replace(/^\s*\d+[_\-.\s]+/g, "").trim()
      : "";

    // PSD/template packages usually store rendered image layers by filename
    // (for example layers/0008 Artwork-Framed (artwork).png), while the
    // compositor asks assetMap by the live PSD layer name
    // (Artwork-Framed (artwork)).  Pack cards are text-only automation renders:
    // external artwork is intentionally not supplied, so explicit artwork/image
    // layers must resolve back to their authored template image instead of
    // drawing blank.  These aliases let Pack rendering keep template-owned art,
    // while MOD rendering can still override the same layer names with the
    // spreadsheet/DLC artwork map later in the merge order.
    var aliases = [
      key,
      normalized,
      "/" + normalized,
      basename,
      basename ? ("layers/" + basename) : "",
      basename ? ("/layers/" + basename) : "",
      basenameNoExt,
      basenameNoExt ? ("layers/" + basenameNoExt) : "",
      layerNameNoIndex,
      layerNameNoIndex ? ("layers/" + layerNameNoIndex) : ""
    ];
    aliases.forEach(function (alias) {
      alias = safeString(alias);
      if (!alias) return;
      if (!overwrite && map[alias]) return;
      map[alias] = dataUrl;
    });
  }

  function enrichAutomationTemplateBundleAssetAliases(bundle) {
    if (!bundle || typeof bundle !== "object") return bundle;
    var assets = bundle.assets || bundle.assetMap || bundle.asset_map || {};
    var entries = bundle.assetEntries || bundle.asset_entries || (bundle.package && (bundle.package.assetEntries || bundle.package.asset_entries)) || {};
    bundle.assets = assets;
    bundle.assetMap = assets;
    bundle.asset_map = assets;

    Object.keys(assets || {}).forEach(function (key) {
      addAutomationAssetAlias(assets, key, assets[key]);
    });

    Object.keys(entries || {}).forEach(function (key) {
      var entry = entries[key] || {};
      var dataUrl = entry.dataUrl || entry.dataURL || entry.url || entry.href || "";
      if (!dataUrl && typeof entry === "string" && entry.indexOf("data:") === 0) dataUrl = entry;
      addAutomationAssetAlias(assets, key, dataUrl);
      addAutomationAssetAlias(assets, entry.path, dataUrl);
      addAutomationAssetAlias(assets, entry.name, dataUrl);
      addAutomationAssetAlias(assets, entry.id, dataUrl);
    });

    var packageAssets = bundle.package && Array.isArray(bundle.package.assets) ? bundle.package.assets : [];
    packageAssets.forEach(function (entry) {
      if (!entry) return;
      var dataUrl = entry.dataUrl || entry.dataURL || "";
      addAutomationAssetAlias(assets, entry.path, dataUrl);
      addAutomationAssetAlias(assets, entry.name, dataUrl);
      addAutomationAssetAlias(assets, entry.id, dataUrl);
    });

    var aliasCount = 0;
    try { aliasCount = Object.keys(assets || {}).length; } catch (_) { aliasCount = 0; }
    bundle.automationAssetAliasCount = aliasCount;
    return bundle;
  }


  function automationTemplateCardRef(templateName, item) {
    var explicit = safeString(item && (item.template_card_ref || item.templateCardRef || item.template_source_ref || item.templateSourceRef));
    if (explicit) return explicit;
    var name = safeString(templateName || (item && (item.template_name || item.template || item.template_id)));
    if (!name) return "";
    return "repo:Builds/Templates/Output/" + name + ".jpg";
  }

  function automationTemplateCardUrl(templateName, item) {
    var explicit = safeString(item && (item.template_card_url || item.templateCardUrl || item.template_source_url || item.templateSourceUrl));
    if (explicit) return explicit;
    var ref = automationTemplateCardRef(templateName, item);
    return ref ? automationFileUrlForRef(ref) : "";
  }

  function fetchAutomationTemplateCardData(cinter, templateName, item) {
    var name = safeString(templateName);
    var url = automationTemplateCardUrl(name, item);
    if (!url) return Promise.reject(new Error("Missing authoritative template card URL for " + name + "."));
    return fetchBlob(url, "automation template card " + name)
      .then(function (templateBlob) {
        return decodeCardBlob(
          cinter,
          templateBlob,
          { id: "template:" + name, source_card_ref: automationTemplateCardRef(name, item) },
          { skipPayloadAssetDataUrls: true }
        );
      })
      .then(function (templateCardData) {
        console.log("[Collection.Automation] decoded authoritative automation template card", {
          template: name,
          source: automationTemplateCardRef(name, item),
          bytes: templateCardData && templateCardData.blob ? templateCardData.blob.size : 0
        });
        return templateCardData;
      });
  }

  function requestAutomationStageTemplateAssets(templateName, item, options) {
    var name = safeString(templateName);
    if (!name) return Promise.reject(new Error("Missing automation template name for asset staging."));
    var templateRef = automationTemplateCardRef(name, item);
    var templatePath = safeString(item && (item.template_path || item.templatePath || item.pack_path || item.packPath || item.pack_template_path || item.packTemplatePath));
    var payload = {
      template: name,
      template_name: name,
      template_id: name,
      template_path: templatePath,
      pack_path: templatePath,
      pack_template_path: templatePath,
      // Stage from the authoritative generated template card, not from the
      // previous Pack/MOD thumbnail being refaced.  The thumbnail may contain
      // only payload assets or stale template fragments; the compositor needs
      // every PSD-exported layer image from Builds/Templates/Output/<template>.jpg.
      source_card_path: templateRef,
      source_card_ref: templateRef,
      target_card_ref: safeString(item && (item.target_card_ref || item.target_card_path || item.source_card_ref || item.source_card_path))
    };
    return requestJson("/automation/stage-template-assets", payload, { timeoutMs: (options && options.timeoutMs) || DEFAULT_TIMEOUT_MS }).then(function (result) {
      console.log("[Collection.Automation] staged automation template assets", {
        template: name,
        count: result && result.count,
        source: result && result.source,
        templatePath: templatePath,
        intermediateFiles: result && result.intermediate_files
      });
      return result;
    });
  }

  function automationFileUrlForRef(ref) {
    var value = safeString(ref);
    if (!value) return "";
    return "/automation/file?ref=" + encodeURIComponent(value);
  }

  var automationDataUrlCache = {};

  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      try {
        var reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result || "")); };
        reader.onerror = function () { reject(reader.error || new Error("Failed converting blob to data URL.")); };
        reader.readAsDataURL(blob);
      } catch (e) {
        reject(e);
      }
    });
  }

  function fetchAsDataUrl(url, label) {
    var text = safeString(url);
    if (!text) return Promise.resolve("");
    if (text.indexOf("data:") === 0) return Promise.resolve(text);
    if (automationDataUrlCache[text]) return Promise.resolve(automationDataUrlCache[text]);
    return fetchBlob(text, label || "automation template asset").then(function (blob) {
      return blobToDataUrl(blob);
    }).then(function (dataUrl) {
      if (dataUrl) automationDataUrlCache[text] = dataUrl;
      return dataUrl;
    });
  }

  function stagedTemplateAssetRelativePath(filePath) {
    var value = safeString(filePath).replace(/\\+/g, "/");
    if (!value) return "";
    try { value = decodeURIComponent(value); } catch (_) { }

    // The backend now writes automation-only PSD/template layer files into
    // Builds/Intermediates/MODS/<Template>/... or
    // Builds/Intermediates/Packs/<TemplateOrCard>/....  Preserve the authored
    // path under that isolated template/card folder; collapsing everything to a
    // basename makes different layer files look like the same asset and lets
    // later artwork aliases stomp template-owned pixels.
    var intermediateMarkers = ["/Builds/Intermediates/MODS/", "/Builds/Intermediates/Packs/"];
    for (var m = 0; m < intermediateMarkers.length; m++) {
      var im = intermediateMarkers[m];
      var ii = value.indexOf(im);
      if (ii >= 0) {
        var tail = value.substring(ii + im.length).replace(/^\/+/, "");
        var parts = tail.split("/");
        if (parts.length > 1) return parts.slice(1).join("/");
        return tail;
      }
    }

    // Legacy staged files may still appear in older template payloads; keep the
    // old behavior only for those explicit dev-site paths.
    var marker = "/websites/dev/";
    var idx = value.indexOf(marker);
    if (idx >= 0) return value.substring(idx + marker.length).replace(/^\/+/, "");

    marker = "/Builds/websites/dev/";
    idx = value.indexOf(marker);
    if (idx >= 0) return value.substring(idx + marker.length).replace(/^\/+/, "");

    return value.split("/").pop() || "";
  }

  function applyStagedTemplateJsonToBundle(bundle, stageResult, templateName) {
    if (!bundle || !stageResult || typeof stageResult !== "object") return 0;
    var stagedJson = stageResult.template_json || stageResult.templateJson || null;
    if (!stagedJson || typeof stagedJson !== "object") return 0;

    // Update DLC Artwork must draw the PSD layer tree that setup emitted beside
    // the Intermediate MOD/Pack sidecar pixels.  The authoritative template card
    // supplies metadata/package identity, but the isolated sidecar JSON is the
    // exact layer graph whose paths point at Builds/Intermediates/MODS or
    // Builds/Intermediates/Packs.  Mutate only the automation-registered bundle.
    var replacementTemplate = (stagedJson.template && typeof stagedJson.template === "object")
      ? stagedJson.template
      : stagedJson;
    if (!replacementTemplate || typeof replacementTemplate !== "object") return 0;

    bundle.template = replacementTemplate;
    bundle.templateName = safeString(templateName || bundle.templateName || bundle.name || stageResult.template);
    bundle.name = bundle.templateName || bundle.name;
    bundle.pluginName = bundle.templateName || bundle.pluginName;
    normalizeAutomationTemplateBundleForCompositor(bundle, bundle.templateName);
    try {
      console.log("[Collection.Automation] applied intermediate template JSON", {
        template: bundle.templateName,
        path: safeString(stageResult.template_json_path || stageResult.templateJsonPath),
        hasLayers: !!(bundle.template && Array.isArray(bundle.template.layers)),
        layers: bundle.template && Array.isArray(bundle.template.layers) ? bundle.template.layers.length : 0
      });
    } catch (_) { }
    return 1;
  }

  function mergeStagedTemplateAssetsIntoBundle(bundle, stageResult) {
    if (!bundle || !stageResult) return Promise.resolve(0);
    var packExactSidecar = !!(stageResult.pack_exact_sidecar || stageResult.packExactSidecar);
    var assets = packExactSidecar ? {} : (bundle.assets || bundle.assetMap || bundle.asset_map || {});
    bundle.assets = assets;
    bundle.assetMap = assets;
    bundle.asset_map = assets;

    var added = 0;

    function putExactAsset(key, value) {
      key = safeString(key);
      value = safeString(value);
      if (!key || !value) return;
      if (assets[key] !== value) added += 1;
      assets[key] = value;
    }

    function addAliases(rel, assetRef) {
      rel = stagedTemplateAssetRelativePath(rel);
      assetRef = safeString(assetRef);
      if (!rel || !assetRef) return;

      // Pack sidecars are an exact data contract. setup/generate wrote the JSON
      // and the layer files, so Update DLC Artwork must use those paths as
      // written and fail when they are wrong. Do not derive basename/thumb/name
      // aliases for Packs; those aliases let sibling PACK/INSTALL art stomp the
      // current Pack face.
      if (packExactSidecar) {
        putExactAsset(rel, assetRef);
        putExactAsset("/" + rel, assetRef);
        var relNoExt = striptAutomationExtension(rel);
        if (relNoExt && relNoExt !== rel) {
          putExactAsset(relNoExt, assetRef);
          putExactAsset("/" + relNoExt, assetRef);
        }
        return;
      }

      // MOD template renders still need the legacy aliases because compositor
      // lookup may ask for the exported layer filename, the live PSD layer name,
      // or a no-template-folder path. MOD artwork replacement remains explicit
      // through backend artwork_slots and external artwork bindings.
      var before = Object.keys(assets || {}).length;
      addAutomationAssetAlias(assets, rel, assetRef, true);
      var base = rel.split("/").pop();
      addAutomationAssetAlias(assets, base, assetRef, true);
      if (base) addAutomationAssetAlias(assets, "layers/" + base, assetRef, true);

      var parts = rel.split("/");
      if (parts.length > 1) {
        var withoutFirst = parts.slice(1).join("/");
        addAutomationAssetAlias(assets, withoutFirst, assetRef, true);
        addAutomationAssetAlias(assets, "/" + withoutFirst, assetRef, true);
      }
      var layerIdx = parts.lastIndexOf("layers");
      if (layerIdx > 0 && layerIdx < parts.length - 1) {
        var fromLayers = parts.slice(layerIdx).join("/");
        addAutomationAssetAlias(assets, fromLayers, assetRef, true);
        addAutomationAssetAlias(assets, "/" + fromLayers, assetRef, true);
      }

      var after = Object.keys(assets || {}).length;
      added += Math.max(1, after - before);
    }

    var directAssets = stageResult.assets || stageResult.asset_map || {};

    var files = Array.isArray(stageResult.files) ? stageResult.files : [];
    var fileChain = Promise.resolve();
    files.forEach(function (filePath) {
      fileChain = fileChain.then(function () {
        var rel = stagedTemplateAssetRelativePath(filePath);
        var url = automationFileUrlForRef(filePath);
        if (!rel || !url) return null;
        return fetchAsDataUrl(url, "automation template layer " + rel).then(function (dataUrl) {
          if (!dataUrl) throw new Error("Automation staged template layer produced no data URL: " + rel);
          addAliases(rel, dataUrl);
          return null;
        });
      });
    });

    return fileChain.then(function () {
      // Direct backend asset-map entries include the automation-only
      // Builds/Intermediates/MODS and Builds/Intermediates/Packs URLs.  Apply
      // them last so they remain authoritative if any older staged-file fallback
      // exists for the same authored layer key.
      Object.keys(directAssets || {}).forEach(function (key) {
        addAliases(key, directAssets[key]);
      });
      bundle.automationStagedAssetAliasCount = added;
      if (added) {
        try {
          console.log("[Collection.Automation] merged staged template asset data URLs", {
            template: safeString(bundle.templateName || bundle.name || bundle.pluginName || bundle.cacheKey),
            files: files.length,
            directDataUrls: Object.keys(directAssets || {}).length,
            aliases: added
          });
        } catch (_) { }
      }
      return added;
    });
  }



  function automationAssetLookupKeys(value) {
    var raw = safeString(value);
    if (!raw) return [];
    var normalized = normalizeAutomationAssetKey(raw);
    var keys = [];
    function add(v) {
      v = safeString(v);
      if (!v || keys.indexOf(v) >= 0) return;
      keys.push(v);
    }
    add(raw);
    add(normalized);
    if (normalized) add("/" + normalized);
    var parts = normalized ? normalized.split("/") : [];
    var base = parts.length ? parts[parts.length - 1] : "";
    var baseNoExt = base ? base.replace(/\.[^.]+$/g, "") : "";
    var layerNameNoIndex = baseNoExt ? baseNoExt.replace(/^\s*\d+[_\-.\s]+/g, "").trim() : "";
    add(base);
    add(baseNoExt);
    add(layerNameNoIndex);
    if (base) { add("layers/" + base); add("/layers/" + base); }
    if (baseNoExt) add("layers/" + baseNoExt);
    if (layerNameNoIndex) add("layers/" + layerNameNoIndex);
    if (parts.length > 1) {
      var withoutFirst = parts.slice(1).join("/");
      add(withoutFirst);
      add("/" + withoutFirst);
    }
    var layerIdx = parts.lastIndexOf("layers");
    if (layerIdx >= 0 && layerIdx < parts.length - 1) {
      var fromLayers = parts.slice(layerIdx).join("/");
      add(fromLayers);
      add("/" + fromLayers);
    }
    return keys;
  }

  function automationResolveAssetValue(assetMap, candidates) {
    if (!assetMap || typeof assetMap !== "object") return "";
    for (var i = 0; i < candidates.length; i++) {
      var keys = automationAssetLookupKeys(candidates[i]);
      for (var j = 0; j < keys.length; j++) {
        var hit = assetMap[keys[j]];
        if (hit) return hit;
      }
    }
    return "";
  }

  function automationExactAssetLookupKeys(value) {
    var raw = safeString(value);
    var keys = [];
    function add(v) {
      v = safeString(v);
      if (!v || keys.indexOf(v) >= 0) return;
      keys.push(v);
    }
    if (!raw) return keys;
    var normalized = normalizeAutomationAssetKey(raw);
    add(raw);
    add(normalized);
    if (normalized) add("/" + normalized);
    [raw, normalized].forEach(function (candidate) {
      candidate = safeString(candidate);
      if (!candidate || /\.[^\/.]+$/.test(candidate) === false) return;
      var noExt = striptAutomationExtension(candidate).replace(/\+/g, "/");
      add(noExt);
      if (noExt && noExt.charAt(0) !== "/") add("/" + noExt);
    });
    return keys;
  }

  function automationResolveExactAssetValue(assetMap, candidates) {
    if (!assetMap || typeof assetMap !== "object") return "";
    for (var i = 0; i < candidates.length; i++) {
      var keys = automationExactAssetLookupKeys(candidates[i]);
      for (var j = 0; j < keys.length; j++) {
        var hit = assetMap[keys[j]];
        if (hit) return hit;
      }
    }
    return "";
  }

  function automationPackExactLayerImageCandidates(layer, key) {
    var candidates = [];
    function add(value) {
      value = safeString(value);
      if (!value || candidates.indexOf(value) >= 0) return;
      candidates.push(value);
    }
    if (!layer || typeof layer !== "object") return candidates;
    // Pack sidecars are a strict contract.  Only fields that actually point at
    // image files are allowed to bind pixels; names/titles/ids are labels, not
    // fallback asset lookups.  This prevents unrelated Pack thumbnails or child
    // cards from being pulled in because their basename happens to match a layer.
    [
      "src", "url", "href", "path", "source", "image", "img", "imageUrl", "image_url",
      "imagePath", "image_path", "composite_image", "compositeImage", "smartObject",
      "smart_object", "placedLayer", "placed_layer", "asset", "assetPath", "asset_path",
      "assetUrl", "asset_url", "file", "filename", "source_image_uri", "template_image_uri"
    ].forEach(function (field) {
      var value = safeString(layer[field]);
      if (/\.(png|jpe?g|webp|gif|bmp)(\?|#|$)/i.test(value)) add(value);
    });
    return candidates;
  }

  function collectPackExactTemplateAssetKeys(bundle) {
    var wanted = {};
    function addKey(value) {
      automationExactAssetLookupKeys(value).forEach(function (key) {
        if (key) wanted[key] = true;
      });
    }
    function walk(node, key) {
      if (!node || typeof node !== "object") return;
      automationPackExactLayerImageCandidates(node, key).forEach(addKey);
      ["layers", "children", "items", "nodes"].forEach(function (field) {
        var child = node[field];
        if (Array.isArray(child)) {
          child.forEach(function (entry, idx) { walk(entry, idx); });
        } else if (child && typeof child === "object") {
          Object.keys(child).forEach(function (childKey) { walk(child[childKey], childKey); });
        }
      });
    }
    walk(bundle && (bundle.template || bundle), "template");
    return wanted;
  }

  function automationLayerImageCandidates(layer, key) {
    var candidates = [];
    function add(value) {
      value = safeString(value);
      if (!value || candidates.indexOf(value) >= 0) return;
      candidates.push(value);
    }
    if (key) add(key);
    if (!layer || typeof layer !== "object") return candidates;
    [
      "src", "url", "href", "path", "source", "image", "img", "imageUrl", "image_url",
      "imagePath", "image_path", "composite_image", "compositeImage", "smartObject",
      "smart_object", "placedLayer", "placed_layer", "asset", "assetPath", "asset_path",
      "assetUrl", "asset_url", "file", "filename", "name", "title", "id", "key",
      "source_image_uri", "template_image_uri"
    ].forEach(function (field) { add(layer[field]); });
    return candidates;
  }

  function automationLayerLooksImageBacked(layer, key) {
    if (!layer || typeof layer !== "object") return false;
    var haystack = [
      key, layer.kind, layer.type, layer.role, layer.mime, layer.name, layer.title,
      layer.id, layer.src, layer.url, layer.path, layer.source, layer.image, layer.img,
      layer.composite_image, layer.smartObject, layer.smart_object, layer.assetPath
    ].map(safeString).join(" ").toLowerCase();
    if (/\.(png|jpe?g|webp|gif|bmp)(\?|#|$)/i.test(haystack)) return true;
    if (haystack.indexOf("image") >= 0 || haystack.indexOf("layer") >= 0 || haystack.indexOf("smartobject") >= 0 || haystack.indexOf("smart object") >= 0) return true;
    return false;
  }

  function automationTemplateLayerBackendUrl(bundle, candidates) {
    var template = safeString(bundle && (bundle.templateName || bundle.name || bundle.pluginName || bundle.cacheKey));

    function backendUrlFor(value) {
      var raw = safeString(value);
      if (!raw) return "";
      if (/^(data:|blob:|https?:)/i.test(raw)) return raw;
      if (raw.indexOf("/automation/file?") >= 0) return raw;

      var decoded = raw;
      try { decoded = decodeURIComponent(decoded); } catch (_) { }
      var normalized = normalizeAutomationAssetKey(decoded);

      // Automation layer pixels come from setup/generate sidecar folders, not
      // from the derived Hugo/dev site.  MOD template sidecars live under
      // Builds/Intermediates/MODS/<Template>/..., while Pack sidecars live under
      // Builds/Intermediates/Packs/<PackTarget>/... or, for template-named
      // sources, Builds/Intermediates/Packs/<Template>/....
      if (decoded.indexOf("/Builds/Intermediates/MODS/") >= 0 || decoded.indexOf("/Builds/Intermediates/Packs/") >= 0) {
        return automationFileUrlForRef(decoded);
      }
      if (normalized.indexOf("Builds/Intermediates/MODS/") === 0 || normalized.indexOf("Builds/Intermediates/Packs/") === 0) {
        return automationFileUrlForRef("repo:" + normalized);
      }

      var rel = normalized;
      if (template && rel.indexOf(template + "/") === 0) {
        rel = rel.slice(template.length + 1);
      }
      if (template && rel.indexOf("layers/") === 0) {
        // Try MODs first because INSTALL-Mod-* templates all render their
        // source layers there; Packs receive exact target-folder aliases from
        // /automation/stage-template-assets and only use this fallback when the
        // template itself has a matching Pack sidecar folder.
        return automationFileUrlForRef("repo:Builds/Intermediates/MODS/" + template + "/" + rel);
      }
      return "";
    }

    for (var i = 0; i < candidates.length; i++) {
      var url = backendUrlFor(candidates[i]);
      if (url) return url;
    }
    return "";
  }

  function invalidateAutomationTemplateRenderCache(cinter, templateName, reason) {
    if (!cinter || !cinter.templateCache) return 0;
    var name = safeString(templateName);
    var keys = [name, name ? ("template-card://" + name) : ""];
    var removed = 0;
    keys.forEach(function (key) {
      if (key && cinter.templateCache[key]) {
        delete cinter.templateCache[key];
        removed += 1;
      }
    });
    if (removed) {
      try {
        console.log("[Collection.Automation] invalidated automation template render cache", {
          template: name,
          removed: removed,
          reason: safeString(reason)
        });
      } catch (_) { }
    }
    return removed;
  }

  function bindAutomationTemplateLayerImages(bundle, options) {
    options = options || {};
    var bindArtworkLayers = !!options.bindArtworkLayers;
    var packExactSidecar = !!options.packExactSidecar;
    if (!bundle || typeof bundle !== "object") return 0;
    var assetMap = options.assetMap || bundle.assets || bundle.assetMap || bundle.asset_map || {};
    if (!assetMap || typeof assetMap !== "object") assetMap = {};
    var rebound = 0;
    var backendBound = 0;
    var seen = [];

    function bindLayer(layer, key) {
      if (!layer || typeof layer !== "object" || seen.indexOf(layer) >= 0) return;
      seen.push(layer);
      var candidates = packExactSidecar ? automationPackExactLayerImageCandidates(layer, key) : automationLayerImageCandidates(layer, key);
      var resolved = packExactSidecar ? automationResolveExactAssetValue(assetMap, candidates) : automationResolveAssetValue(assetMap, candidates);
      var usedBackendUrl = false;
      if (!resolved && !packExactSidecar) {
        resolved = automationTemplateLayerBackendUrl(bundle, candidates);
        usedBackendUrl = !!resolved;
      }
      if (resolved && automationLayerLooksImageBacked(layer, key)) {
        // Keep this mutation automation-local.  Some compositor code paths read
        // layer.src/url/image directly instead of consulting assetMap.  Resolve
        // only by the layer's own authored identifiers.  Never treat the word
        // "artwork" as a replacement command; many template-owned PSD raster and
        // smart-object layers contain that word but must stay Kevin-authored.
        // Explicit MOD artwork replacement still works through backend-provided
        // artwork_slots, which add the exact layer aliases to assetMap.
        layer.src = resolved;
        layer.url = resolved;
        layer.href = resolved;
        layer.image = resolved;
        layer.img = resolved;
        layer.composite_image = resolved;
        layer.imageUrl = resolved;
        layer.image_url = resolved;
        layer.assetUrl = resolved;
        layer.asset_url = resolved;
        if (/^data:/i.test(resolved)) {
          layer.dataUrl = resolved;
          layer.dataURL = resolved;
        } else {
          delete layer.dataUrl;
          delete layer.dataURL;
        }
        layer._automationBoundTemplateAsset = true;
        if (usedBackendUrl) {
          layer._automationBoundBackendUrl = true;
          backendBound += 1;
          if (!packExactSidecar) candidates.forEach(function (candidate) { addAutomationAssetAlias(assetMap, candidate, resolved, true); });
        }
        rebound += 1;
      }
      ["layers", "children", "items", "nodes"].forEach(function (field) {
        var child = layer[field];
        if (Array.isArray(child)) {
          child.forEach(function (node, idx) { bindLayer(node, idx); });
        } else if (child && typeof child === "object") {
          Object.keys(child).forEach(function (childKey) { bindLayer(child[childKey], childKey); });
        }
      });
    }

    bindLayer(bundle.template || bundle, "template");
    bundle.automationBoundTemplateLayerCount = rebound;
    bundle.automationBoundTemplateBackendUrlCount = backendBound;
    if (rebound) {
      try {
        console.log("[Collection.Automation] bound staged template images onto layer nodes", {
          template: safeString(bundle.templateName || bundle.name || bundle.pluginName || bundle.cacheKey),
          layers: rebound,
          backendUrls: backendBound
        });
      } catch (_) { }
    }
    return rebound;
  }

  function buildAutomationRenderAssetMap(templateBundle, artworkSlotMap, externalArtworkMap, options) {
    // The compositor runs in the browser and cannot crack open a Cinter card on
    // its own. Automation therefore passes staged template layers and explicit
    // automation artwork sources through renderBindings.assetMap. MOD rows use
    // spreadsheet artwork. Pack rows use freshly fetched Pack child/content
    // cards for artwork/smart-object slots; generate_build_assets.py must never
    // invent the final visible Pack face during app-finalize.
    options = options || {};
    var packTextOnly = !!options.packTextOnly;
    var packContentArtworkMap = options.packContentArtworkMap || null;
    var merged = {};
    var packWantedKeys = packTextOnly ? collectPackExactTemplateAssetKeys(templateBundle) : null;

    function copyMap(source, exactOnly, wantedKeys) {
      if (!source || typeof source !== "object") return;
      Object.keys(source).forEach(function (key) {
        var value = source[key];
        if (!key || !value) return;
        if (wantedKeys && !wantedKeys[key]) return;
        merged[key] = value;
        if (!exactOnly) addAutomationAssetAlias(merged, key, value, true);
      });
    }

    if (packTextOnly) {
      // Pack render bindings are not an artwork search space. The sidecar JSON
      // is authoritative, so pass only assets whose exact paths are referenced
      // by that JSON.  Pack child/content cards may participate only when that
      // same sidecar explicitly names their file/ref; no basename or sibling
      // template aliases are generated.
      copyMap(templateBundle && (templateBundle.assets || templateBundle.assetMap || templateBundle.asset_map), true, packWantedKeys);
      copyMap(packContentArtworkMap, true, packWantedKeys);
    } else {
      copyMap(templateBundle && (templateBundle.assets || templateBundle.assetMap || templateBundle.asset_map), false);
      copyMap(artworkSlotMap, false);
      copyMap(externalArtworkMap, false);
    }

    // Bind the template layer tree from template-owned staged/intermediate
    // pixels only.  The merged render asset map also contains MOD/PACK artwork
    // sources, but those are replacement inputs for the compositor/render pass;
    // using the merged map while mutating layer.src/url lets a generic
    // "artwork" alias overwrite Kevin-authored raster/smart-object template
    // layers such as "Artwork-Framed (artwork)" before the compositor sees
    // them.  That made the backend look like it could not find Intermediate
    // files even though /automation/file was serving them correctly.
    if (templateBundle) bindAutomationTemplateLayerImages(templateBundle, {
      bindArtworkLayers: false,
      assetMap: templateBundle.assets || templateBundle.assetMap || templateBundle.asset_map || {},
      packExactSidecar: packTextOnly
    });

    return Object.keys(merged).length ? merged : undefined;
  }


  function automationCleanViewKey(value) {
    return safeString(value)
      .replace(/\s*\[[^\]]*\]\s*/g, " ")
      .replace(/\s*\([^)]*\)\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function automationIsHiddenTemplateNode(node, key) {
    if (!node && !key) return false;
    if (node && (node.hidden === true || node.render === false || node.renderable === false || node.visible === false || node.visibility === false)) return true;
    var name = safeString((node && (node.name || node.title || node.id || node.key)) || key).toLowerCase();
    return name.indexOf("(hidden)") >= 0 || name.indexOf("[hidden]") >= 0 ||
      name.indexOf("(no-render)") >= 0 || name.indexOf("[no-render]") >= 0;
  }

  function automationFindTemplateViewKey(items, wanted) {
    if (!items || !wanted) return null;
    if (items[wanted] && !automationIsHiddenTemplateNode(items[wanted], wanted)) return wanted;
    var lower = safeString(wanted).toLowerCase();
    var cleanWanted = automationCleanViewKey(wanted);
    var keys = Object.keys(items || {});
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (automationIsHiddenTemplateNode(items[key], key)) continue;
      if (safeString(key).toLowerCase() === lower || automationCleanViewKey(key) === cleanWanted) return key;
    }
    return null;
  }

  function automationFirstRenderableTemplateViewKey(items, order) {
    var keys = Array.isArray(order) ? order.slice() : Object.keys(items || {});
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (!key || !items || !items[key]) continue;
      if (automationIsHiddenTemplateNode(items[key], key)) continue;
      return key;
    }
    return null;
  }

  function normalizeAutomationTemplateBundleForCompositor(bundle, templateName) {
    if (!bundle || typeof bundle !== "object") return bundle;
    var template = bundle.template || null;
    if (!template || typeof template !== "object") return bundle;

    var views = template.views || {};
    var items = views.items || null;
    if (!items || typeof items !== "object") return bundle;

    var viewKey =
      automationFindTemplateViewKey(items, "front") ||
      automationFindTemplateViewKey(items, "Front") ||
      automationFindTemplateViewKey(items, templateName) ||
      automationFirstRenderableTemplateViewKey(items, views.order);

    var viewNode = viewKey && items[viewKey] ? items[viewKey] : null;
    var sharedNode = template.shared || null;
    var layers = [];

    // This is intentionally automation-specific.  The generic compositor expects
    // template.layers to be the renderable layer tree.  Generated template cards
    // can also carry views/shared, where the PSD-exported raster layers actually
    // live.  Update DLC Artwork normalizes that card bundle before registration
    // so the compositor receives the shape it already knows how to render.
    if (viewNode && Array.isArray(viewNode.layers)) layers = layers.concat(viewNode.layers);
    if (sharedNode && Array.isArray(sharedNode.layers)) layers = layers.concat(sharedNode.layers);

    if (layers.length) {
      template.layers = layers;
      template._automationSelectedView = viewKey || "";
      template._automationNormalizedLayers = layers.length;
      if (template.document) {
        template.width = template.document.right - template.document.left;
        template.height = template.document.bottom - template.document.top;
      } else {
        template.width = template.width || (viewNode && viewNode.right != null ? (viewNode.right - viewNode.left) : template.width);
        template.height = template.height || (viewNode && viewNode.bottom != null ? (viewNode.bottom - viewNode.top) : template.height);
      }
      try {
        console.log("[Collection.Automation] normalized automation template render layers", {
          template: safeString(templateName || bundle.templateName || bundle.name),
          view: viewKey || "",
          viewLayers: viewNode && Array.isArray(viewNode.layers) ? viewNode.layers.length : 0,
          sharedLayers: sharedNode && Array.isArray(sharedNode.layers) ? sharedNode.layers.length : 0,
          totalLayers: layers.length
        });
      } catch (_) { }
    }

    return bundle;
  }

  function registerAutomationTemplateBundleFromCard(cinter, templateName, cardData, item) {
    var name = safeString(templateName);
    if (!cinter || !name) return Promise.reject(new Error("Missing automation template name."));

    // Do not reuse a bundle registered from a previous thumbnail card.  Update DLC
    // Artwork can render several cards with the same template in one run, and older
    // target thumbnails often carry stale/minimal template payloads.  Replace the
    // registration every time with the authoritative Builds/Templates card data.
    var io = cinter.controlCardIO || cinter;
    var bundle = null;
    try {
      if (io && typeof io.GetCardPackageBundle === "function") bundle = io.GetCardPackageBundle(cardData);
    } catch (e) {
      throw new Error("Failed reading authoritative package bundle for template " + name + ": " + (e && e.message ? e.message : String(e)));
    }
    try {
      if (!bundle && io && typeof io.GetEmbeddedTemplateBundle === "function") bundle = io.GetEmbeddedTemplateBundle(cardData);
    } catch (e) {
      throw new Error("Failed reading authoritative embedded template bundle for template " + name + ": " + (e && e.message ? e.message : String(e)));
    }

    if (!bundle) {
      throw new Error(
        "Authoritative template card is missing embedded template bundle for " + name +
        ". Expected template card: " + automationTemplateCardRef(name, item) +
        ". Update DLC Artwork cannot safely render from the previous Pack/MOD thumbnail."
      );
    }

    bundle.templateName = name;
    bundle.name = name;
    bundle.pluginName = name;
    bundle.cacheKey = "template-card://" + name;
    bundle.remoteUrl = null;
    normalizeAutomationTemplateBundleForCompositor(bundle, name);
    enrichAutomationTemplateBundleAssetAliases(bundle);
    if (typeof cinter.RegisterTemplateSourceBundle !== "function") {
      throw new Error("Cinter.RegisterTemplateSourceBundle is unavailable; cannot bind automation template " + name + ".");
    }
    // Register the bare key first, then restore the template-card cache key.
    // Cinter.RegisterTemplateSourceBundle historically writes the explicit key back
    // onto bundle.cacheKey; if the final registration is the bare name,
    // CinterCompositor treats the source as a legacy URL template and can reuse a
    // stale templateCache entry instead of the freshly applied Intermediate JSON.
    cinter.RegisterTemplateSourceBundle(name, bundle);
    bundle.cacheKey = "template-card://" + name;
    cinter.RegisterTemplateSourceBundle("template-card://" + name, bundle);
    bundle.cacheKey = "template-card://" + name;
    console.log("[Collection.Automation] registered embedded automation template bundle", name, {
      source: safeString(item && (item.source_card_ref || item.source_card_path || item.id || item.title)),
      assetAliases: bundle.automationAssetAliasCount || 0
    });
    return Promise.resolve(bundle);
  }

  function registerGenericTemplateRenderer(templateName, options) {
    var name = safeString(templateName);
    options = options || {};
    var force = !!options.force;
    var cinter = getCinter();
    if (!name || !cinter || typeof cinter.RegisterCinterForgePlugin !== "function") return false;
    // During Update DLC Artwork the generic renderer must own PACK-* and
    // INSTALL-Mod-* templates so literal PSD fields such as Number (display)
    // and Publish Date (date) resolve from the automation bindings.  Existing
    // pack plugins were authored before those fields existed and can otherwise
    // swallow the new values without logging a hard failure.
    if (!force && typeof cinter.GetCinterForgePlugin === "function" && cinter.GetCinterForgePlugin(name)) return true;
    if (typeof CinterCompositor !== "function") return false;

    function AutomationGenericTemplatePlugin(cinterInstance) {
      this.gCinter = cinterInstance;
      this.compositor = new CinterCompositor(cinterInstance);
      try { this.compositor.initialize("AutomationGenericTemplatePlugin"); } catch (_) { }
    }

    AutomationGenericTemplatePlugin.prototype = {
      constructor: AutomationGenericTemplatePlugin,
      Load: function (scene, templateURL, artworkURL, callback) {
        this.scene = scene;
        this.templateURL = templateURL;
        this.artworkURL = artworkURL;
        var self = this;
        try {
          this.compositor.DownloadTemplate(this.gCinter, templateURL, artworkURL, function (artworkImage) {
            if (callback) callback(artworkImage || null);
          });
        } catch (e) {
          console.error("[Collection.Automation] generic template load failed", name, e);
          if (callback) callback(null);
        }
      },
      Render: function (viewerMode, artworkImage, renderBindings, callback) {
        if (typeof renderBindings === "function" && callback === undefined) {
          callback = renderBindings;
          renderBindings = null;
        }
        try {
          if (viewerMode === "artwork" && artworkImage) {
            this.compositor.DrawImageToTexture(this.scene, 0, artworkImage);
          } else {
            this.compositor.DrawCardToTexture(this.scene, 0, this.templateURL, artworkImage || null, renderBindings || null);
          }
          this.compositor.GetComposite("image/jpeg").then(function (jpegData) {
            if (callback) callback(jpegData || null);
          }, function (err) {
            console.error("[Collection.Automation] generic template composite failed", name, err);
            if (callback) callback(null);
          });
        } catch (e) {
          console.error("[Collection.Automation] generic template render failed", name, e);
          if (callback) callback(null);
        }
      },
      GetCardPropertyAliases: function () {
        return {
          "Title": ["title", "card_title", "name"],
          "Description": ["description", "enriched_description", "prompt", "summary"],
          "Description (textarea)": ["description", "enriched_description", "prompt", "summary"],
          "Description (text)": ["description", "enriched_description", "prompt", "summary"],
          "Enriched Description": ["enriched_description", "description"],
          "Enriched Description (textarea)": ["enriched_description", "description"],
          "Enriched Description (text)": ["enriched_description", "description"],
          "Type": ["type", "category"],
          "Type(text)": ["type", "category"],
          "Type (text)": ["type", "category"],
          "Category": ["category", "type"],
          "Category (display)": ["category", "type"],
          "Publish Date": ["Publish Date (display)", "Publish Date (date)", "publish_date", "publishDate", "Publish Date", "publish_date_display", "publish_date_layer", "publish_date_date", "display_date", "card_date", "current_day", "date"],
          "Publish Date (date)": ["Publish Date (display)", "Publish Date (date)", "publish_date", "publishDate", "Publish Date", "publish_date_display", "publish_date_layer", "publish_date_date", "display_date", "card_date", "current_day", "date"],
          "Publish Date(display)": ["Publish Date (display)", "Publish Date (date)", "publish_date", "publishDate", "Publish Date", "publish_date_display", "publish_date_layer", "publish_date_date", "display_date", "card_date", "current_day", "date"],
          "Publish Date (display)": ["Publish Date (display)", "Publish Date (date)", "publish_date", "publishDate", "Publish Date", "publish_date_display", "publish_date_layer", "publish_date_date", "display_date", "card_date", "current_day", "date"],
          "Date": ["Date", "Date (date)", "Date (display)", "Publish Date (date)", "Publish Date (display)", "publish_date", "publishDate", "publish_date_layer", "current_day", "date"],
          "Date (date)": ["Date", "Date (date)", "Date (display)", "Publish Date (date)", "Publish Date (display)", "publish_date", "publishDate", "publish_date_layer", "current_day", "date"],
          "Date (display)": ["Date", "Date (date)", "Date (display)", "Publish Date (date)", "Publish Date (display)", "publish_date", "publishDate", "publish_date_layer", "current_day", "date"],
          "Current Day": ["Current Day", "Current Day (date)", "current_day", "date", "publish_date", "Publish Date (date)", "Publish Date (display)"],
          "Current Day (date)": ["Current Day", "Current Day (date)", "current_day", "date", "publish_date", "Publish Date (date)", "Publish Date (display)"],
          "Version": ["version"],
          "Version (display)": ["version"],
          "Download Size": ["Download Size (text)", "Download Size (display)", "Size", "Size (text)", "Size (display)", "download_size", "download_size_text", "download_size_display", "size"],
          "Download Size (text)": ["Download Size", "Download Size (display)", "Size", "Size (text)", "Size (display)", "download_size", "download_size_text", "download_size_display", "size"],
          "Size": ["Download Size", "Download Size (text)", "Download Size (display)", "Size (text)", "Size (display)", "download_size", "download_size_text", "download_size_display", "size"],
          "Number": ["Number (display)", "number_display", "number_layer", "display_number", "card_number", "cardNumber", "current_number", "number"],
          "Number (display)": ["Number (display)", "number_display", "number_layer", "display_number", "card_number", "cardNumber", "current_number", "number"],
          "Number (text)": ["Number (display)", "number_display", "number_layer", "display_number", "card_number", "cardNumber", "current_number", "number"],
          "Card Count": ["Card Count (display)", "Card Count (text)", "card_count", "card_count_display", "content_count", "pack_content_count"],
          "Card Count (display)": ["Card Count", "Card Count (text)", "card_count", "card_count_display", "content_count", "pack_content_count"],
          "Card Count (text)": ["Card Count", "Card Count (display)", "card_count", "card_count_display", "content_count", "pack_content_count"],
          "Machine Name": ["machine_name", "machineName"],
          "Steam Name": ["steam_name", "steamName", "steam_display_name"],
          "Powered By": ["powered_by"]
        };
      },
      ResolveCardProperty: function (propName, metadata) {
        metadata = metadata || {};
        var raw = safeString(propName);
        var clean = stripTemplateUiHint(raw);
        var aliases = this.GetCardPropertyAliases();
        var names = [];
        if (raw) names.push(raw);
        if (clean && clean !== raw) names.push(clean);
        var aliasList = aliases[raw] || aliases[clean] || aliases[clean.toLowerCase()] || [];
        names = names.concat(aliasList);
        for (var i = 0; i < names.length; i++) {
          var key = names[i];
          if (!key) continue;
          if (metadata[key] !== undefined && metadata[key] !== null && safeString(metadata[key]) !== "") return String(metadata[key]);
          var lower = String(key).toLowerCase();
          for (var mk in metadata) {
            if (!Object.prototype.hasOwnProperty.call(metadata, mk)) continue;
            if (String(mk).toLowerCase() === lower && safeString(metadata[mk]) !== "") return String(metadata[mk]);
          }
        }
        return "";
      }
    };

    try {
      cinter.RegisterCinterForgePlugin(name, new AutomationGenericTemplatePlugin(cinter));
      console.log("[Collection.Automation] registered generic template renderer", name);
      return true;
    } catch (e) {
      console.warn("[Collection.Automation] failed to register generic template renderer", name, e);
      return false;
    }
  }

  function requestAutomationReplace(item, metadata, renderedCard, artworkBlob, preservedAssets, options) {
    var form = new FormData();
    var target = safeString(item && (item.target_card_ref || item.source_card_ref || item.target_card_path || item.source_card_path));
    if (!target) return Promise.reject(new Error("Missing target card ref for automation replace."));
    form.append("target_card_ref", target);
    form.append("source_card_ref", safeString(item && (item.source_card_ref || item.source_card_path || item.target_card_ref || item.target_card_path)));
    form.append("metadata_json", JSON.stringify(metadata || {}));
    form.append("automation_kind", safeString(item && item.kind));
    form.append("automation_group", safeString(item && (item.automation_group || item.group)));
    form.append("automation_id", safeString(item && item.id));

    var cardBlob = renderedCard;
    if (typeof renderedCard === "string" && renderedCard.indexOf("data:image/") === 0) cardBlob = dataUrlToBlob(renderedCard);
    if (!(cardBlob instanceof Blob) || !cardBlob.size) return Promise.reject(new Error("Rendered card produced no JPEG bytes."));
    form.append("card", cardBlob, "card.jpg");

    if (artworkBlob instanceof Blob && artworkBlob.size) form.append("art_original", artworkBlob, "art_original.jpg");

    var assetManifest = [];
    var assets = Array.isArray(preservedAssets) ? preservedAssets : [];
    for (var i = 0; i < assets.length; i++) {
      var asset = assets[i] || {};
      var blob = asset.blob || asset.file || asset.data || null;
      if (!(blob instanceof Blob) || !blob.size) continue;
      var field = "card_asset_" + i;
      var path = safeString(asset.path || asset.id || asset.name || ("assets/asset_" + i + ".bin")).replace(/^\/+/, "");
      var name = safeString(asset.name || path.split("/").pop() || ("asset_" + i + ".bin"));
      form.append(field, blob, name);
      assetManifest.push({
        field: field,
        id: safeString(asset.id || path),
        path: path,
        name: name,
        mime: safeString(asset.mime || blob.type || "application/octet-stream"),
        kind: safeString(asset.kind || (String(asset.mime || blob.type || "").indexOf("image/") === 0 ? "image" : "file")),
        role: safeString(asset.role || ""),
        metadata: asset.metadata && typeof asset.metadata === "object" ? asset.metadata : {}
      });
    }
    if (assetManifest.length) form.append("asset_manifest", JSON.stringify(assetManifest));
    return requestBody("/automation/replace-card", form, { timeoutMs: (options && options.timeoutMs) || DEFAULT_TIMEOUT_MS });
  }

  function isPackAutomationItem(item) {
    // Pack-vs-MOD is backend plan data, not a filename convention.  Do not
    // infer Pack handling from title, id, or template text: those guesses can
    // make a MOD row skip required artwork or make a Pack row demand artwork.
    var group = safeString(item && (item.automation_group || item.group)).toLowerCase();
    var kind = safeString(item && item.kind).toLowerCase();
    return group === "pack" || kind === "pack-card-reface";
  }

  function requireExplicitAutomationGroup(item) {
    var group = safeString(item && (item.automation_group || item.group)).toLowerCase();
    var kind = safeString(item && item.kind).toLowerCase();
    if (group === "pack" || group === "mod-dlc" || group === "assistant-card") return;
    if (kind === "pack-card-reface") return;
    if (kind === "mod-dlc-reface") return;
    if (kind === "assistant-card-reface") return;
    throw new Error("Automation item missing explicit group/kind for " + safeString((item && (item.id || item.title)) || "unknown") + ". Backend must send automation_group=pack, automation_group=mod-dlc, or automation_group=assistant-card; client does not guess from filenames.");
  }

  function sanitizePackAutomationItem(item) {
    if (!item || !isPackAutomationItem(item)) return item;
    // Pack master cards may carry large Pack payloads and registry-bearing
    // cards.  The update pass does not need to read the old Pack master at all:
    // render from Builds/Templates/Output and save back to target_card_ref.  Clear the
    // heavyweight URLs defensively so a stale backend, preview image, or future
    // refactor cannot accidentally fetch the Pack master and freeze at Packs.
    if (item.source_card_url || item.target_card_url) {
      console.warn("[Collection.Automation] ignoring Pack source/target card URLs; using refs only", {
        id: safeString(item.id),
        source: safeString(item.source_card_ref || item.source_card_path),
        target: safeString(item.target_card_ref || item.target_card_path)
      });
    }
    item.source_card_url = "";
    item.target_card_url = "";
    return item;
  }

  function updateDlcArtworkExecutionItems(plan) {
    var rawItems = Array.isArray(plan && plan.items) ? plan.items.slice() : [];
    if (!rawItems.length) return rawItems;

    // Backend plans should already be MOD-first, but this client-side stable
    // partition is a defensive guard against stale server files, cached plans,
    // or future planners that accidentally append Pack cards first.  Pack cards
    // must render after MOD cards because their embedded payload/content browser
    // should contain the freshly rendered MOD JPEGs, including artwork.
    var mods = [];
    var packs = [];
    rawItems.forEach(function (item) {
      requireExplicitAutomationGroup(item);
      if (isPackAutomationItem(item)) packs.push(sanitizePackAutomationItem(item));
      else mods.push(item);
    });
    if (packs.length && mods.length && rawItems[0] === packs[0]) {
      console.warn("[Collection.Automation] Update DLC Artwork plan arrived Pack-first; executing MOD cards before Pack cards", { mods: mods.length, packs: packs.length });
    }
    return mods.concat(packs);
  }

  function executeUpdateDlcArtworkPlan(plan, options) {
    options = options || {};
    var cinter = getCinter();
    if (!cinter || typeof cinter.RenderCardWithTemplateAsync !== "function" || typeof cinter.LoadCinterCardFromMemory !== "function") {
      return Promise.reject(new Error("Update DLC Artwork requires Cinter render/card decode APIs."));
    }
    var items = updateDlcArtworkExecutionItems(plan);
    var result = { ok: true, planned: items.length, rendered: 0, saved: 0, failed: 0, errors: [] };
    var chain = Promise.resolve();

    items.forEach(function (item, index) {
      chain = chain.then(function () {
        return yieldToBrowser(options.itemYieldMs == null ? 25 : options.itemYieldMs);
      }).then(function () {
        updateStatus("Update DLC Artwork " + (index + 1) + "/" + items.length + ": " + safeString(item.title || item.id), "loading");

        if (isPackAutomationItem(item)) {
          // Pack faces are authored in their templates and do not have external
          // artwork_path rows. Still render them through the same automation path
          // as MOD cards so text/number/date fields update from the backend plan.
          // The render source is Builds/Templates/Output/<template>.jpg; the saved Pack
          // thumbnail records that ref and does not embed a template bundle.
          console.log("[Collection.Automation] Pack thumbnail render using authoritative Builds/Templates/Output source", {
            id: safeString(item.id),
            title: safeString(item.title),
            template: safeString(item.template_name || item.template || item.template_id),
            target: safeString(item.target_card_ref || item.source_card_ref)
          });
        }

        var isPackItemForArtwork = isPackAutomationItem(item);
        var cardDataPromise = isPackItemForArtwork
          ? Promise.resolve(syntheticAutomationCardData(item))
          : fetchBlob(item.source_card_url || item.target_card_url, "source card")
            .then(function (cardBlob) { return decodeCardBlob(cinter, cardBlob, item); });

        if (isPackItemForArtwork) {
          console.log("[Collection.Automation] Pack source decode skipped; using backend plan metadata", {
            id: safeString(item.id),
            target: safeString(item.target_card_ref || item.source_card_ref),
            template: safeString(item.template_name || item.template || item.template_id),
            packContents: Array.isArray(item.pack_contents) ? item.pack_contents.length : 0
          });
        }

        return cardDataPromise
          .then(function (cardData) {
            var isPackItemForArtwork = isPackAutomationItem(item);
            var artworkRef = "";
            if (!isPackItemForArtwork) {
              artworkRef = safeString(item.artwork && (item.artwork.url || item.artwork.ref || item.artwork.path));
              if (!artworkRef) artworkRef = safeString(item.artwork_url || item.artwork_ref || item.artwork_path);

              // MODMasters are the explicit externally-authored artwork source for
              // MOD/DLC rows.  The planner already gives us that authoritative ref
              // as source_card_ref; do not require a second, redundant artwork_path
              // field just to fetch the same file.  This is intentionally limited to
              // MODMasters so a normal generated/target card can never become an
              // accidental artwork fallback.
              if (!artworkRef) {
                var sourceArtworkRef = safeString(item.source_card_ref || item.source_card_path);
                if (/(^|\/)Builds\/Intermediates\/DLC\/MODMasters\//i.test(sourceArtworkRef.replace(/^repo:/i, ""))) {
                  artworkRef = sourceArtworkRef;
                  console.log("[Collection.Automation] using explicit MODMaster source as artwork", {
                    id: safeString(item.id),
                    artwork: artworkRef
                  });
                }
              }
            }
            var artworkUrl = artworkRef;
            if (artworkUrl && !/^(data:|blob:|https?:|\/)/i.test(artworkUrl)) {
              artworkUrl = automationFileUrlForRef(artworkUrl);
            }
            var artworkPromise = isPackItemForArtwork
              ? Promise.resolve(null)
              : (artworkUrl ? fetchBlob(artworkUrl, "artwork") : Promise.resolve(cardData.art_original || null));
            return artworkPromise
              .then(function (artBlob) {
                var usingFallbackArtwork = false;
                if (isPackItemForArtwork) {
                  // Pack rows are card/template containers, not external-artwork rows.
                  // Kevin's PSD/template owns the Pack face, and setup/app-finalize own
                  // the embedded Pack payload.  Ignore any stale art_original slot that
                  // may be present in an older Pack JPEG instead of treating it as input.
                  artBlob = null;
                }
                var hasArtworkBlob = artBlob instanceof Blob && artBlob.size;
                if (!hasArtworkBlob && !isPackItemForArtwork) {
                  throw new Error("Missing required artwork for " + safeString(item.id || item.title) + ". MOD/DLC rows need explicit external artwork; Pack rows do not use artwork_path.");
                }

                var metadata = buildRenderMetadata(item, cardData);
                var templateNameForRender = safeString(metadata.template_name);
                var isAutomationPsdTemplateForRender = /^\s*(PACK-|INSTALL-Mod-)/i.test(templateNameForRender);

                // Register the generic renderer for automation-only text binding,
                // but load the actual template JSON/package from the source card
                // being refaced.  Automation must not fall back to runtime
                // /Templates, because that folder is derived from installed DLC.
                // Update DLC Artwork is not normal template editing.  Every item
                // must render through the generic PSD/template compositor using
                // the authoritative bundle decoded from Builds/Templates/Output.  Do
                // not let product plugins (CraftMaster, AICTRL, Experience, etc.)
                // short-circuit Pack refacing back to the static template JPEG.
                registerGenericTemplateRenderer(templateNameForRender, { force: true });
                var automationTemplateSource = null;
                return fetchAutomationTemplateCardData(cinter, templateNameForRender, item)
                  .then(function (templateCardData) {
                    return registerAutomationTemplateBundleFromCard(cinter, templateNameForRender, templateCardData, item);
                  })
                  .then(function (registeredBundle) {
                    automationTemplateSource = registeredBundle || null;
                    // Keep the compositor path unchanged, but source layer pixels
                    // from the automation-only Intermediate sidecars instead of
                    // Builds/websites/dev. The backend returns those Intermediate
                    // file URLs and the browser binds them before rendering.
                    return requestAutomationStageTemplateAssets(templateNameForRender, item, options);
                  })
                  .then(function (stageResult) {
                    applyStagedTemplateJsonToBundle(automationTemplateSource, stageResult, templateNameForRender);
                    invalidateAutomationTemplateRenderCache(cinter, templateNameForRender, "intermediate-json-applied");
                    return mergeStagedTemplateAssetsIntoBundle(automationTemplateSource, stageResult).then(function () {
                      if (automationTemplateSource) {
                        automationTemplateSource.cacheKey = "template-card://" + templateNameForRender;
                        automationTemplateSource.remoteUrl = null;
                        if (typeof cinter.RegisterTemplateSourceBundle === "function") {
                          cinter.RegisterTemplateSourceBundle(templateNameForRender, automationTemplateSource);
                          automationTemplateSource.cacheKey = "template-card://" + templateNameForRender;
                          cinter.RegisterTemplateSourceBundle("template-card://" + templateNameForRender, automationTemplateSource);
                          automationTemplateSource.cacheKey = "template-card://" + templateNameForRender;
                        }
                      }
                      invalidateAutomationTemplateRenderCache(cinter, templateNameForRender, "intermediate-assets-merged");
                      return fetchFreshPackContentAssets(item);
                    });
                  })
                  .then(function (freshPackAssets) {
                    var preservedAssets = preservedAssetsFromCard(cardData);
                    if (freshPackAssets.length) preservedAssets = freshPackAssets;
                    metadata.art_original = artBlob;
                    metadata.card_assets = preservedAssets;
                    if (freshPackAssets.length) {
                      metadata.pack_contents_refreshed = "true";
                      metadata.pack_content_count = String(freshPackAssets.length);
                      metadata.content_count = String(freshPackAssets.length);
                      putPackCardCountAliases(metadata, freshPackAssets.length);
                    }

                    var plugin = null;
                    try { plugin = cinter.GetCinterForgePlugin ? cinter.GetCinterForgePlugin(metadata.template_name) : null; } catch (_) { plugin = null; }
                    return Promise.all([
                      fetchArtworkSlotAssetMap(item),
                      externalArtworkAssetMapFromBlob(artBlob),
                      exactPackContentArtworkMapFromAssets(freshPackAssets, automationTemplateSource)
                    ]).then(function (maps) {
                      var artworkSlotMap = maps[0] || null;
                      var externalArtworkMap = maps[1] || null;
                      var packContentArtworkMap = maps[2] || null;
                      var renderAssetMap = buildAutomationRenderAssetMap(automationTemplateSource, artworkSlotMap, externalArtworkMap, {
                        packTextOnly: isPackItemForArtwork,
                        packContentArtworkMap: packContentArtworkMap
                      });
                      var renderBindings = {
                        templateName: metadata.template_name,
                        template_name: metadata.template_name,
                        template: metadata.template_name,
                        plugin: plugin,
                        metadata: metadata,
                        __allowLayerNameMetadata: /^\s*(PACK-|INSTALL-Mod-)/i.test(String(metadata.template_name || "")),
                        assetMap: renderAssetMap,
                        __packExactSidecar: !!isPackItemForArtwork,
                        __skipTemplateAssetPreloadMerge: !!isPackItemForArtwork,
                        // MOD rows carry a required external artworkBlob.  When an
                        // artwork layer has no exact assetMap override, let the
                        // compositor use that MOD artwork instead of silently
                        // drawing nothing.  Pack rows keep fallback disabled so
                        // their transparent renderer shim cannot erase template
                        // artwork.
                        allowArtworkFallback: !isPackItemForArtwork,
                        artworkFitMode: "contain",
                        noArtworkRequired: !!isPackItemForArtwork,
                        templateOnlyRender: false,
                        artworkVerticalAlign: "center",
                        artworkAlignY: "center",
                        artworkAlignmentY: "center",
                        artworkAlignX: "center",
                        artworkAlignmentX: "center"
                      };

                      Object.keys(metadata || {}).forEach(function (key) {
                        if (renderBindings[key] === undefined) renderBindings[key] = metadata[key];
                      });
                      var fieldDebug = {
                        index: index + 1,
                        total: items.length,
                        id: safeString(item.id),
                        title: safeString(item.title),
                        group: safeString(item.automation_group || item.group),
                        template: metadata.template_name,
                        number: metadata.number,
                        publish_date: metadata.publish_date,
                        number_display: metadata["Number (display)"],
                        number_layer: metadata.number_layer,
                        publish_date_layer: metadata.publish_date_layer || metadata["Publish Date (date)"],
                        current_day: metadata.current_day,
                        date: metadata.date,
                        version: metadata.version,
                        artwork: (item.artwork && (item.artwork.ref || item.artwork.url)) || (isPackItemForArtwork ? "none-required" : "embedded"),
                        psdArtworkSlots: Array.isArray(item.artwork_slots) ? item.artwork_slots.length : 0,
                        usedFallbackArtwork: usingFallbackArtwork
                      };
                      console.log("[Collection.Automation] render bindings resolved", fieldDebug);
                      console.log("[Collection.Automation] render binding fields " + JSON.stringify(fieldDebug));
                      if (isPackItemForArtwork) {
                        console.log("[Collection.Automation] Pack render using embedded/staged template assets", {
                          id: safeString(item.id),
                          template: metadata.template_name,
                          assetMapKeys: renderAssetMap ? Object.keys(renderAssetMap).length : 0,
                          packContentArtworkKeys: packContentArtworkMap ? Object.keys(packContentArtworkMap).length : 0,
                          preservedAssets: Array.isArray(preservedAssets) ? preservedAssets.length : 0,
                          packContents: Array.isArray(freshPackAssets) ? freshPackAssets.length : 0
                        });
                      }
                      if ((item.automation_group || item.group) === "pack" && (!safeString(metadata.number) || !safeString(metadata.publish_date))) {
                        throw new Error("Pack render metadata missing generated number/date fields for " + safeString(item.id || item.title));
                      }

                      return yieldToBrowser(0).then(function () {
                        return cinter.RenderCardWithTemplateAsync({
                          templateName: metadata.template_name,
                          templateSource: automationTemplateSource,
                          artworkBlob: artBlob,
                          metadata: metadata,
                          renderBindings: renderBindings,
                          allowNoArtworkBlob: !!isPackItemForArtwork,
                          templateOnlyRender: false,
                          noArtworkRequired: !!isPackItemForArtwork,
                          timeoutMs: options.renderTimeoutMs || 30000
                        });
                      }).then(function (rendered) {
                        result.rendered += 1;
                        return yieldToBrowser(0).then(function () {
                          return requestAutomationReplace(item, metadata, rendered, artBlob, preservedAssets, options);
                        }).then(function (saveResponse) {
                          result.saved += 1;
                          item.status = "saved";
                          item.save_response = saveResponse;
                        });
                      }).finally(function () {
                        revokeAssetMapObjectUrls(externalArtworkMap);
                        revokeAssetMapObjectUrls(artworkSlotMap);
                      });
                    });
                  });
              });
          })
          .catch(function (err) {
            result.failed += 1;
            result.ok = false;
            var message = safeString(item.id || item.title || ("item " + (index + 1))) + ": " + (err && err.message ? err.message : String(err));
            result.errors.push(message);
            console.error("[Collection.Automation] Update DLC Artwork item failed; aborting run", item, err);
            throw err;
          });
      });
    });

    return chain.then(function () {
      updateStatus("Update DLC Artwork rendered/saved " + result.saved + "/" + result.planned + ".", "loading");
      console.log("[Collection.Automation] Update DLC Artwork result", result);
      return finalizeGeneratedAssetsAfterUpdate(plan, result, options);
    });
  }

  function confirmLocalArtworkUpdate() {
    // Update Artwork is always local. Publishing is intentionally unavailable
    // from the app and must be run explicitly from the Cinter command line.
    try { if (document && document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (_) { }
    try { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); } catch (_) { }
    return window.confirm(
      "Update Pack and MOD artwork locally now?\n\nOK = Run locally\nCancel = Cancel"
    ) === true;
  }

  function finalizeGeneratedAssetsAfterUpdate(plan, result, options) {
    options = options || {};
    if (!plan || plan.kind !== "update-dlc-artwork") return Promise.resolve(result);
    updateStatus("Update DLC Artwork complete. Regenerating Pack/DLC assets locally...", "loading");
    return requestJson("/automation/finalize-assets", {
      kind: "update-dlc-artwork"
    }, { timeoutMs: options.finalizeTimeoutMs || (60 * 30 * 1000) }).then(function (finalizeResult) {
      result.finalize = finalizeResult;
      if (!finalizeResult || finalizeResult.ok === false) {
        result.ok = false;
        updateStatus("Update DLC Artwork saved cards, but asset regenerate/finalize failed.", "warning");
        console.warn("[Collection.Automation] finalize assets failed", finalizeResult);
      } else {
        updateStatus("Update DLC Artwork complete: saved " + result.saved + "/" + result.planned + ", regenerated local assets.", "success");
        console.log("[Collection.Automation] finalize assets complete local-only", finalizeResult);
      }
      return result;
    }).catch(function (err) {
      result.ok = false;
      result.finalize = { ok: false, error: err && err.message ? err.message : String(err) };
      updateStatus("Update DLC Artwork saved cards, but asset regenerate/finalize failed: " + result.finalize.error, "warning");
      console.warn("[Collection.Automation] finalize assets threw", err);
      return result;
    });
  }

  function summarizePlan(plan) {
    plan = plan || {};
    var items = Array.isArray(plan.items) ? plan.items : [];
    var warnings = Array.isArray(plan.warnings) ? plan.warnings : [];
    var title = safeString(plan.title || plan.kind || "Automation");
    var groupText = "";
    if (Array.isArray(plan.groups) && plan.groups.length) {
      var parts = [];
      for (var i = 0; i < plan.groups.length; i++) {
        var group = plan.groups[i] || {};
        var label = safeString(group.title || group.kind || "Group");
        parts.push(label + "=" + (Number(group.count || 0) || 0));
      }
      groupText = " (" + parts.join(", ") + ")";
    }
    var plannedCount = Number(plan.total || 0) || items.length;
    var summary = title + ": planned " + plannedCount + " item" + (plannedCount === 1 ? "" : "s") + groupText;
    if (plan.dry_run) summary += " (dry run)";
    if (warnings.length) summary += "; warnings=" + warnings.length;
    return summary + ".";
  }

  function logPlan(plan) {
    try {
      console.groupCollapsed("[Collection.Automation] " + summarizePlan(plan));
      console.log(plan);
      if (plan && Array.isArray(plan.warnings) && plan.warnings.length) {
        console.warn("Automation warnings", plan.warnings);
      }
      console.groupEnd();
    } catch (_) { }
  }


  var IDENTIFIRE_AUTOMATION_STAGE_LABELS = {
    import: "Importing canonical image",
    missing: "Canonical image missing; recording error",
    cleanup: "Cleaning image",
    ocr: "Running OCR",
    recognition: "Recognizing",
    compare: "Comparing result",
    complete: "Card complete",
    checkpoint: "Saving checkpoint"
  };

  function identifireWorkspace() {
    var cinter = getCinter();
    return cinter && cinter.gWorkspaces ? cinter.gWorkspaces.Identifire : null;
  }

  function identifireProgress(plan, item, current, stage, counters, startedAt) {
    var total = Number(plan && plan.total || 0) || 0;
    counters = counters || {};
    var type = safeString(item && item.card_type) || "Registry";
    var label = IDENTIFIRE_AUTOMATION_STAGE_LABELS[stage] || safeString(stage);
    var elapsed = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
    updateStatus("Identifire Automation — " + type + " — Top Correct " + Number(counters.topCorrect || 0).toLocaleString() + " — In Candidate List " + Number(counters.inCandidateList || 0).toLocaleString() + " — Processed " + Number(counters.processed || 0).toLocaleString() + " / " + total.toLocaleString() + " — " + label + " — " + elapsed + "s", "loading");
  }

  function identifireFileUrl(ref) {
    ref = safeString(ref).trim();
    // Packaged Identifire registry rows already contain the same remote artwork
    // URL used by the workspace. Fetch that URL directly; only local refs go
    // through the automation file endpoint.
    if (/^https?:\/\//i.test(ref)) return ref;
    return getServiceBase() + "/automation/file?ref=" + encodeURIComponent(ref);
  }

  function identifireExactUci(value) {
    if (value && typeof value.getCardUCIString === "function") {
      try { value = value.getCardUCIString(); } catch (_) { }
    }
    var text = safeString(value).trim();
    // Automation manifest values travel through URLs, so the UCI fragment
    // delimiter may arrive as %23. Decode transport escaping only; do not
    // normalize or reinterpret the registry identity itself.
    try { text = decodeURIComponent(text); } catch (_) { }
    return text.trim();
  }

  function identifireUiRecordUci(record) {
    if (!record || typeof record !== "object") return identifireExactUci(record);
    var data = record.data || {};
    return identifireExactUci(record.uci || data.uci || (data.raw && data.raw.uci) || "");
  }

  function identifireDisplayedSelectionUci(workspace, recognition) {
    var displayed = identifireExactUci(workspace && workspace._identifireSelectorSelectedUci);
    if (displayed) return displayed;
    var cinter = workspace && workspace.gCinter;
    var currentRegistry = cinter && cinter.gCurrentRegistryUCI;
    displayed = identifireExactUci(currentRegistry);
    if (displayed) return displayed;
    return identifireUiRecordUci(recognition);
  }

  function characterizeIdentifireUiResult(item, selectedUci, candidates) {
    var truthUci = identifireExactUci(item && item.ground_truth_uci);
    selectedUci = identifireExactUci(selectedUci);
    candidates = Array.isArray(candidates) ? candidates : [];
    var candidateUcis = candidates.map(function (candidate) {
      return identifireUiRecordUci(candidate);
    });
    var topCorrect = !!selectedUci && selectedUci === truthUci;
    var truthRank = candidateUcis.indexOf(truthUci);
    var inCandidateList = truthRank >= 0;
    var code = 0;
    if (!topCorrect) {
      if (inCandidateList) code = 57;
      else code = selectedUci ? 56 : 50;
    }
    return {
      code: code,
      truthRank: truthRank,
      topCorrect: topCorrect,
      inCandidateList: inCandidateList
    };
  }

  function identifireBlobImage(blob) {
    if (typeof createImageBitmap === "function") return createImageBitmap(blob);
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var image = new Image();
      image.onload = function () { URL.revokeObjectURL(url); resolve(image); };
      image.onerror = function () { URL.revokeObjectURL(url); reject(new Error("Unable to decode image for comparison.")); };
      image.src = url;
    });
  }

  function identifireImageDifference(originalBlob, correctedBlob, cropMeta) {
    return Promise.all([identifireBlobImage(originalBlob), identifireBlobImage(correctedBlob)]).then(function (images) {
      var original = images[0];
      var corrected = images[1];
      var width = 192;
      var height = 268;
      var originalCanvas = document.createElement("canvas");
      var correctedCanvas = document.createElement("canvas");
      originalCanvas.width = correctedCanvas.width = width;
      originalCanvas.height = correctedCanvas.height = height;
      var originalContext = originalCanvas.getContext("2d", { willReadFrequently: true });
      var correctedContext = correctedCanvas.getContext("2d", { willReadFrequently: true });
      originalContext.drawImage(original, 0, 0, width, height);
      correctedContext.drawImage(corrected, 0, 0, width, height);
      var a = originalContext.getImageData(0, 0, width, height).data;
      var b = correctedContext.getImageData(0, 0, width, height).data;
      var totalDifference = 0;
      var sumA = 0;
      var sumB = 0;
      var sumAA = 0;
      var sumBB = 0;
      var sumAB = 0;
      var count = width * height;
      for (var i = 0; i < a.length; i += 4) {
        var grayA = (a[i] * 0.299) + (a[i + 1] * 0.587) + (a[i + 2] * 0.114);
        var grayB = (b[i] * 0.299) + (b[i + 1] * 0.587) + (b[i + 2] * 0.114);
        totalDifference += Math.abs(grayA - grayB) / 255;
        sumA += grayA;
        sumB += grayB;
        sumAA += grayA * grayA;
        sumBB += grayB * grayB;
        sumAB += grayA * grayB;
      }
      var covariance = sumAB - ((sumA * sumB) / count);
      var varianceA = sumAA - ((sumA * sumA) / count);
      var varianceB = sumBB - ((sumB * sumB) / count);
      var correlation = (varianceA > 0 && varianceB > 0) ? covariance / Math.sqrt(varianceA * varianceB) : 1;
      var originalWidth = Number(original.width || original.naturalWidth || 0);
      var originalHeight = Number(original.height || original.naturalHeight || 0);
      var correctedWidth = Number(corrected.width || corrected.naturalWidth || 0);
      var correctedHeight = Number(corrected.height || corrected.naturalHeight || 0);
      var originalAspect = originalHeight ? originalWidth / originalHeight : 0;
      var correctedAspect = correctedHeight ? correctedWidth / correctedHeight : 0;
      var cropRetained = 1;
      if (cropMeta && cropMeta.inputWidth && cropMeta.inputHeight && cropMeta.width && cropMeta.height) {
        cropRetained = (Number(cropMeta.width) * Number(cropMeta.height)) / (Number(cropMeta.inputWidth) * Number(cropMeta.inputHeight));
      }
      try { if (original.close) original.close(); } catch (_) { }
      try { if (corrected.close) corrected.close(); } catch (_) { }
      return {
        original_dimensions: [originalWidth, originalHeight],
        corrected_dimensions: [correctedWidth, correctedHeight],
        original_aspect: originalAspect,
        corrected_aspect: correctedAspect,
        aspect_delta: Math.abs(originalAspect - correctedAspect),
        crop_retained_percent: cropRetained * 100,
        normalized_pixel_difference: totalDifference / count,
        grayscale_correlation: correlation,
        crop: cropMeta || null
      };
    });
  }

  function identifireImagingError(metrics) {
    metrics = metrics || {};
    if (Number(metrics.crop_retained_percent || 100) < 80) return 31;
    if (Number(metrics.aspect_delta || 0) > 0.08) return 33;
    if (Number(metrics.normalized_pixel_difference || 0) > 0.25 || Number(metrics.grayscale_correlation == null ? 1 : metrics.grayscale_correlation) < 0.72) return 34;
    return 0;
  }

  function uploadIdentifireFailure(plan, item, result, originalBlob, correctedBlob, pipelineLog) {
    // Only failed/non-top-correct cards need the browser-resident corrected
    // image. Keep the normal checkpoint compact; upload the corrected Blob in a
    // separate multipart request. The server copies the original Registry image
    // directly from its authoritative disk path.
    result = result || {};
    result.pipeline_log = (pipelineLog || []).join("\n");
    result.original_image_available = !!(originalBlob instanceof Blob && originalBlob.size);
    result.corrected_image_available = !!(correctedBlob instanceof Blob && correctedBlob.size);

    var form = new FormData();
    form.append("run_id", safeString(plan && plan.run_id));
    form.append("card_type", safeString(result.card_type || item && item.card_type));
    form.append("ground_truth_uci", safeString(result.ground_truth_uci || item && item.ground_truth_uci));
    form.append("ocr_text", safeString(result.ocr_text));
    form.append("candidates", JSON.stringify(Array.isArray(result.candidate_ucis) ? result.candidate_ucis : []));
    form.append("pipeline_log", result.pipeline_log);
    form.append("diagnostic", JSON.stringify(compactIdentifireCheckpoint(result)));

    if (correctedBlob instanceof Blob && correctedBlob.size) {
      var extension = correctedBlob.type === "image/png" ? ".png" :
        (correctedBlob.type === "image/webp" ? ".webp" : ".jpg");
      form.append("corrected", correctedBlob, "corrected" + extension);
    }

    return requestBody("/automation/identifire/failure", form, { timeoutMs: 300000 });
  }
  function runIdentifireItem(plan, item, ordinal, counters, startedAt) {
    var workspace = identifireWorkspace();
    if (!workspace) return Promise.reject(new Error("Identifire workspace is unavailable."));
    var publisher = safeString(item.publisher).toUpperCase();
    var stage = "import";
    var started = Date.now();
    var imageData = null;
    var originalBlob = null;
    var correctedBlob = null;
    var imagingMetrics = null;
    var pipelineLog = [];
    function mark(name, detail) {
      pipelineLog.push(new Date().toISOString() + " [" + name + "] " + (detail == null ? "" : (typeof detail === "string" ? detail : JSON.stringify(detail))));
    }
    identifireProgress(plan, item, ordinal, stage, counters, startedAt);
    mark("start", { publisher: publisher, uci: item.ground_truth_uci });
    var plugin = workspace.GetPluginForPublisher ? workspace.GetPluginForPublisher(publisher) : null;
    if (!plugin) {
      var missingPlugin = { card_type: item.card_type, publisher: publisher, ground_truth_uci: item.ground_truth_uci, predicted_uci: "", error_code: 51, stage: "import", message: "No installed Identifire plugin for " + publisher, elapsed_ms: Date.now() - started, ocr_text: "", candidates: [] };
      mark("failure", missingPlugin);
      return uploadIdentifireFailure(plan, item, missingPlugin, null, null, pipelineLog).catch(function () { return null; }).then(function () { return missingPlugin; });
    }


    if (item.raw_image_missing || !safeString(item.raw_image_ref)) {
      var missingResult = {
        card_type: item.card_type,
        publisher: publisher,
        ground_truth_uci: item.ground_truth_uci,
        predicted_uci: "",
        error_code: 10,
        stage: "import",
        elapsed_ms: Date.now() - started,
        message: "Canonical Registry image is missing",
        raw_image_path: safeString(item.raw_image_path),
        images_root: safeString(item.images_root),
        expected_image_name: safeString(item.expected_image_name),
        ocr_text: "",
        candidates: []
      };
      mark("missing-image", missingResult);
      identifireProgress(plan, item, ordinal, "missing", counters, startedAt);
      updateStatus(
        "Identifire Automation — " + safeString(item.card_type) + " — " + ordinal.toLocaleString() +
        " / " + Number(plan.total || 0).toLocaleString() +
        " — canonical image missing; recorded error 10; continuing",
        "warning"
      );
      // A missing source file is an inventory error, not a failed scan. Record
      // it in diagnostics/workbook, but do not manufacture a scan artifact.
      return Promise.resolve(missingResult);
    }

    return fetch(identifireFileUrl(item.raw_image_ref), { cache: "no-store" }).then(function (response) {
      if (!response.ok) throw Object.assign(new Error("Raw image HTTP " + response.status + " for " + safeString(item.raw_image_ref)), {
        identifireCode: response.status === 404 ? 10 : 11,
        identifireStage: "import",
        automationFatal: true
      });
      return response.blob();
    }).then(function (blob) {
      if (!(blob instanceof Blob) || !blob.size) throw Object.assign(new Error("Raw image is empty"), { identifireCode: 11, identifireStage: "import" });
      originalBlob = blob;
      mark("import-complete", { type: blob.type, size: blob.size });
      imageData = {
        file: blob, originalFile: blob,
        file_info: { name: safeString(item.ground_truth_uci) + ".jpg", type: blob.type, size: blob.size },
        text: "", words: [], lines: [], paragraphs: [],
        _needsCanonicalOcr: true
      };
      if (typeof workspace.SetIdentifireMode !== "function" || typeof workspace.RunIdentifireNativePipeline !== "function") {
        throw new Error("Identifire native production pipeline is unavailable.");
      }
      workspace.SetIdentifireMode(plugin.plugin_id, { loadRegistry: false, selectDefault: false });
      var ready = workspace.WaitForIdentifireRegistryReady
        ? workspace.WaitForIdentifireRegistryReady(publisher, { load_recognition: true, unload_others: true, reason: "Identifire automation native pipeline" })
        : Promise.resolve(true);
      return Promise.resolve(ready).then(function () {
        return workspace.RunIdentifireNativePipeline(blob, imageData, {
          render: true,
          onStage: function (pipelineStage, detail) {
            var progressStage = pipelineStage === "corrected" ? "cleanup" : pipelineStage;
            stage = progressStage;
            identifireProgress(plan, item, ordinal, progressStage, counters, startedAt);
            if (detail && detail.correctedBlob instanceof Blob) correctedBlob = detail.correctedBlob;
            mark("pipeline-" + pipelineStage, detail && detail.crop ? detail.crop : "");
          }
        });
      });
    }).then(function (pipelineResult) {
      correctedBlob = pipelineResult && pipelineResult.correctedBlob || correctedBlob;
      imageData = pipelineResult && pipelineResult.imageData || imageData;
      return identifireImageDifference(originalBlob, correctedBlob, imageData && imageData.crop_rect).catch(function (error) {
        mark("image-comparison-failed", safeString(error && error.message || error));
        return null;
      }).then(function (metrics) {
        imagingMetrics = metrics;
        mark("cleanup-complete", metrics || {});
        return pipelineResult;
      });
    }).then(function (pipelineResult) {
      identifireProgress(plan, item, ordinal, "compare", counters, startedAt);
      var finalSelectedCard = pipelineResult && pipelineResult.recognition || workspace.currentRecognitionResult || null;
      var candidateList = pipelineResult && Array.isArray(pipelineResult.candidates)
        ? pipelineResult.candidates
        : (Array.isArray(workspace.currentRecognitionCandidates) ? workspace.currentRecognitionCandidates.slice() : []);
      var displayedSelectedUci = identifireDisplayedSelectionUci(workspace, finalSelectedCard);
      var characterization = characterizeIdentifireUiResult(item, displayedSelectedUci, candidateList);
      var code = Number(characterization.code || 0) || 0;
      var result = {
        card_type: item.card_type,
        publisher: publisher,
        ground_truth_uci: item.ground_truth_uci,
        predicted_uci: displayedSelectedUci,
        error_code: code,
        top_candidate_correct: !!characterization.topCorrect,
        correct_card_in_candidate_list: !!characterization.inCandidateList,
        ground_truth_rank: characterization.truthRank,
        stage: "compare",
        elapsed_ms: Date.now() - started,
        ocr_text: safeString(imageData && imageData.text),
        image_metrics: imagingMetrics,
        crop: imageData && imageData.crop_rect || null,
        displayed_selected_uci: displayedSelectedUci,
        recognition_object_uci: identifireUiRecordUci(finalSelectedCard),
        candidate_ucis: candidateList.slice(0, 50).map(identifireUiRecordUci)
      };
      mark("compare-complete", { error_code: code, predicted_uci: result.predicted_uci, ground_truth_rank: result.ground_truth_rank, candidate_count: candidateList.length });
      if (!code) return result;
      return uploadIdentifireFailure(plan, item, result, originalBlob, correctedBlob, pipelineLog).then(function (saved) {
        result.failure_ref = safeString(saved && saved.failure_ref);
        return result;
      }).catch(function (uploadError) {
        result.failure_bundle_error = safeString(uploadError && uploadError.message || uploadError);
        return result;
      });
    }).catch(function (error) {
      if (error && error.automationFatal) throw error;
      var result = {
        card_type: item.card_type,
        publisher: publisher,
        ground_truth_uci: item.ground_truth_uci,
        predicted_uci: "",
        error_code: Number(error && error.identifireCode || 90) || 90,
        stage: safeString(error && error.identifireStage || stage),
        elapsed_ms: Date.now() - started,
        message: safeString(error && error.message || error),
        ocr_text: safeString(imageData && imageData.text),
        ocr_words: Array.isArray(imageData && imageData.words) ? imageData.words : [],
        image_metrics: imagingMetrics,
        crop: imageData && imageData.crop_rect || null,
        candidates: []
      };
      mark("exception", result);
      return uploadIdentifireFailure(plan, item, result, originalBlob, correctedBlob, pipelineLog).then(function (saved) {
        result.failure_ref = safeString(saved && saved.failure_ref);
        return result;
      }).catch(function (uploadError) {
        result.failure_bundle_error = safeString(uploadError && uploadError.message || uploadError);
        return result;
      });
    });
  }


  function identifireWithTimeout(promise, timeoutMs, item) {
    var timer = null;
    var timeout = new Promise(function (resolve) {
      timer = setTimeout(function () {
        resolve({
          card_type: item.card_type,
          publisher: item.publisher,
          ground_truth_uci: item.ground_truth_uci,
          predicted_uci: "",
          error_code: 70,
          stage: "timeout",
          elapsed_ms: timeoutMs,
          message: "Identifire card timed out after " + timeoutMs + " ms",
          ocr_text: "",
          candidates: []
        });
      }, timeoutMs);
    });
    return Promise.race([promise, timeout]).then(function (value) {
      if (timer) clearTimeout(timer);
      return value;
    }, function (error) {
      if (timer) clearTimeout(timer);
      throw error;
    });
  }
  function compactIdentifireCheckpoint(result) {
    result = result || {};
    return {
      card_type: safeString(result.card_type),
      publisher: safeString(result.publisher),
      ground_truth_uci: safeString(result.ground_truth_uci),
      predicted_uci: safeString(result.predicted_uci),
      displayed_selected_uci: safeString(result.displayed_selected_uci),
      recognition_object_uci: safeString(result.recognition_object_uci),
      error_code: Number(result.error_code || 0) || 0,
      top_candidate_correct: !!result.top_candidate_correct,
      correct_card_in_candidate_list: !!result.correct_card_in_candidate_list,
      ground_truth_rank: Number.isFinite(Number(result.ground_truth_rank)) ? Number(result.ground_truth_rank) : -1,
      stage: safeString(result.stage),
      elapsed_ms: Number(result.elapsed_ms || 0) || 0,
      message: safeString(result.message),
      ocr_text: safeString(result.ocr_text),
      image_metrics: result.image_metrics || null,
      crop: result.crop || null,
      candidate_ucis: Array.isArray(result.candidate_ucis) ? result.candidate_ucis.map(safeString).filter(Boolean).slice(0, 50) : [],
      pipeline_log: safeString(result.pipeline_log),
      raw_image_path: safeString(result.raw_image_path),
      images_root: safeString(result.images_root),
      expected_image_name: safeString(result.expected_image_name)
    };
  }

  function executeIdentifireAutomation(plan, opts) {
    var runId = safeString(plan && plan.run_id);
    if (!runId) return Promise.reject(new Error("Identifire automation plan did not return a run ID."));
    var batchSize = Number(plan.batch_size || 25) || 25;
    var total = Number(plan.total || 0) || 0;
    var offset = 0;
    var counters = { topCorrect: 0, inCandidateList: 0, processed: 0 };
    var startedAt = Date.now();

    function nextBatch() {
      if (offset >= total) return Promise.resolve(null);
      return requestJson("/automation/identifire/next", { run_id: runId, offset: offset, batch_size: batchSize }, { timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT_MS }).then(function (batch) {
        var items = Array.isArray(batch.items) ? batch.items : [];
        if (!items.length) throw new Error("Identifire automation returned an empty batch before completion.");
        var chain = Promise.resolve();
        items.forEach(function (item, index) {
          chain = chain.then(function () {
            var ordinal = offset + index + 1;
            return identifireWithTimeout(runIdentifireItem(plan, item, ordinal, counters, startedAt), Number(opts.cardTimeoutMs || 120000), item).then(function (result) {
              counters.processed += 1;
              if (result.top_candidate_correct) counters.topCorrect += 1;
              if (result.correct_card_in_candidate_list) counters.inCandidateList += 1;

              // Update the visible counters from the exact UI result immediately.
              // Yield before persistence so WebKit paints this card's totals instead
              // of leaving the display stale while the checkpoint request runs.
              identifireProgress(plan, item, ordinal, "complete", counters, startedAt);
              return yieldToBrowser(0).then(function () {
                identifireProgress(plan, item, ordinal, "checkpoint", counters, startedAt);
                return requestJson("/automation/identifire/results", { run_id: runId, results: [compactIdentifireCheckpoint(result)] }, { timeoutMs: Math.max(opts.timeoutMs || DEFAULT_TIMEOUT_MS, 300000) });
              }).then(function (checkpoint) {
                offset = Number(checkpoint.processed || ordinal);
                counters.topCorrect = Number(checkpoint.top_correct || 0);
                counters.inCandidateList = Number(checkpoint.in_candidate_list || 0);
                counters.processed = Number(checkpoint.processed || offset);

                // Repaint the server-confirmed totals before starting another card.
                identifireProgress(plan, item, ordinal, "checkpoint", counters, startedAt);
                if (checkpoint.state === "complete" || offset >= total) return checkpoint;
                return yieldToBrowser(0).then(function () { return null; });
              });
            });
          });
        });
        return chain.then(function (checkpoint) {
          checkpoint = checkpoint || {};
          if (!checkpoint.processed) {
            checkpoint.processed = counters.processed;
            checkpoint.top_correct = counters.topCorrect;
            checkpoint.in_candidate_list = counters.inCandidateList;
          }
          offset = Number(checkpoint.processed || (offset + items.length));
          counters.topCorrect = Number(checkpoint.top_correct || counters.topCorrect);
          counters.inCandidateList = Number(checkpoint.in_candidate_list || counters.inCandidateList);
          counters.processed = Number(checkpoint.processed || counters.processed);
          if (checkpoint.state === "complete" || offset >= total) {
            updateStatus("Identifire Automation complete — Top Correct " + Number(checkpoint.top_correct || 0).toLocaleString() + " — In Candidate List " + Number(checkpoint.in_candidate_list || 0).toLocaleString() + " — Processed " + offset.toLocaleString() + " — workbook saved", "success");
            return checkpoint;
          }
          return nextBatch();
        });
      });
    }
    var workspace = identifireWorkspace();
    if (!workspace) return Promise.reject(new Error("Identifire workspace is unavailable."));
    // Switch visibly before requesting the first card.  This is UI activation
    // only; image/recognition processing is owned by the production workspace
    // native-pipeline entry point, not by a second JavaScript pipeline module.
    updateStatus("Identifire Automation — opening Identifire…", "info");
    var cinterForActivation = workspace.gCinter || window.Cinter || window.gCinter;
    if (!cinterForActivation || typeof cinterForActivation.WorkspaceButtonClicked !== "function") {
      return Promise.reject(new Error("Cinter workspace switching is unavailable."));
    }
    cinterForActivation.WorkspaceButtonClicked("Identifire");
    return new Promise(function (resolve, reject) {
      var begun = Date.now();
      (function waitForIdentifire() {
        var body = document.getElementById("mainBody");
        var host = document.getElementById("workspace");
        var active = safeString(cinterForActivation.gCurrentWorkspaceName).toLowerCase() === "identifire" &&
          body && safeString(body.getAttribute("data-workspace")).toLowerCase() === "identifire" &&
          host && safeString(host.className).toLowerCase().split(/\s+/).indexOf("identifire") >= 0;
        if (active) return resolve();
        if (Date.now() - begun > 30000) return reject(new Error("Identifire workspace did not finish loading within 30000ms."));
        setTimeout(waitForIdentifire, 50);
      })();
    }).then(function () {
      var cinter = workspace.gCinter || window.Cinter || window.gCinter;
      var body = document.getElementById("mainBody");
      var host = document.getElementById("workspace");
      var active = cinter && safeString(cinter.gCurrentWorkspaceName).toLowerCase() === "identifire" &&
        body && safeString(body.getAttribute("data-workspace")).toLowerCase() === "identifire" &&
        host && safeString(host.className).toLowerCase().split(/\s+/).indexOf("identifire") >= 0;
      if (!active) throw new Error("Identifire UI preflight completed without activating the Identifire workspace.");
      updateStatus("Identifire Automation — Identifire active; loading first card…", "info");
      return nextBatch();
    });
  }


  function cinterDefaults(convType) {
    var map = {
      "CONV-HOPE": { game: "cinter", pack: "rag.cinter", publisher: "HOPE", data: "HOPE", rag: true },
      "CONV-CINTER": { game: "cinter", pack: "CFHELP.strategy.v1", publisher: "CFHELP", data: "CNTR", rag: false },
      "CONV-SCRY": { game: "magic", pack: "WIZCST.strategy.v1", publisher: "WIZCST", data: "SCRY", rag: true },
      "CONV-YGDB": { game: "yugioh", pack: "KONAMI.strategy.v1", publisher: "KONAMI", data: "YGDB", rag: true },
      "CONV-PTCG": { game: "pokemon", pack: "POKEMN.strategy.v1", publisher: "POKEMN", data: "PTCG", rag: true },
      "CONV-CRFT": { game: "minecraft", pack: "MOJANG.strategy.v1", publisher: "MOJANG", data: "CRFT", rag: true }
    };
    return map[String(convType || "CONV-CINTER").toUpperCase()] || map["CONV-CINTER"];
  }

  function parseCinterEventStream(text) {
    var events = [];
    var prefix = "@@HOPE@@";
    String(text || "").split(/\r?\n/).forEach(function (line) {
      if (!line || line.indexOf(prefix) !== 0) return;
      try { events.push(JSON.parse(line.slice(prefix.length))); } catch (_) { }
    });
    return events;
  }

  function runOneCinterAssistant(item, ordinal, total) {
    item = item || {};
    var convType = safeString(item.conv_type || "CONV-CINTER").toUpperCase();
    var defaults = cinterDefaults(convType);
    var started = Date.now();
    updateStatus("Cinter Automation — " + ordinal + "/" + total + " " + safeString(item.label || convType) + "…", "loading");
    if (window.CinterBridge && typeof CinterBridge.runtimeAudit === "function") {
      CinterBridge.runtimeAudit("cinter.automation.assistant.begin", { assistant: item.id || "", conv_type: convType, ordinal: ordinal, total: total });
    }
    return fetch("/cinter.chat", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: safeString(item.prompt),
        conv_type: convType,
        conversation_uci: "",
        messages: [],
        rag_enabled: defaults.rag ? "1" : "0",
        rag_pack_ids: defaults.pack,
        rag_publisher: defaults.publisher,
        data_code: defaults.data,
        game: defaults.game,
        title: "Automated " + safeString(item.label || convType) + " test",
        max_tokens: "512",
        temperature: "0.2"
      })
    }).then(function (response) {
      return response.text().then(function (text) {
        if (!response.ok) throw new Error("HTTP " + response.status + ": " + text.slice(0, 300));
        var events = parseCinterEventStream(text);
        var responseText = events.filter(function (evt) { return evt && (evt.type === "text" || evt.type === "html"); })
          .map(function (evt) { return safeString(evt.text || evt.html); }).join("\n").trim();
        var errors = events.filter(function (evt) { return evt && evt.type === "error"; }).map(function (evt) { return safeString(evt.text || evt.error); }).filter(Boolean);
        var statuses = events.filter(function (evt) { return evt && evt.type === "status"; });
        var retrieved = statuses.filter(function (evt) { return evt.text === "retrieved" || evt.rag_status; }).pop() || {};
        var ragStatus = retrieved.rag_status || {};
        var ragState = safeString(ragStatus.state || (retrieved.rag_skipped ? "skipped" : ""));
        var ragExpected = item.rag_expected === true;
        var ragOptional = item.rag_optional === true;
        var ragOk = !ragExpected || ragOptional || ragState === "loaded";
        var result = {
          assistant_id: safeString(item.id),
          label: safeString(item.label || convType),
          conv_type: convType,
          ok: errors.length === 0 && responseText.length > 0 && ragOk,
          elapsed_ms: Date.now() - started,
          response_chars: responseText.length,
          response_preview: responseText.slice(0, 600),
          event_count: events.length,
          rag_expected: ragExpected,
          rag_optional: ragOptional,
          rag_state: ragState,
          rag_hits: Number(retrieved.rag_hits || ragStatus.last_hits || 0),
          rag_records: Number(ragStatus.records || 0),
          rag_packs: Array.isArray(ragStatus.packs) ? ragStatus.packs : [],
          model: safeString(retrieved.model),
          errors: errors
        };
        if (window.CinterBridge && typeof CinterBridge.runtimeAudit === "function") CinterBridge.runtimeAudit("cinter.automation.assistant.complete", result);
        return result;
      });
    }).catch(function (error) {
      var result = {
        assistant_id: safeString(item.id), label: safeString(item.label || convType), conv_type: convType,
        ok: false, elapsed_ms: Date.now() - started, response_chars: 0, event_count: 0,
        rag_expected: item.rag_expected === true, rag_optional: item.rag_optional === true,
        rag_state: "", rag_hits: 0, rag_records: 0, rag_packs: [], model: "",
        errors: [error && error.message ? error.message : String(error || "Unknown error")]
      };
      if (window.CinterBridge && typeof CinterBridge.runtimeAudit === "function") CinterBridge.runtimeAudit("cinter.automation.assistant.complete", result);
      return result;
    });
  }

  function executeCinterAutomation(plan, opts) {
    var items = Array.isArray(plan && plan.items) ? plan.items : [];
    var results = [];
    var startedAt = new Date().toISOString();
    var chain = Promise.resolve();
    items.forEach(function (item, index) {
      chain = chain.then(function () {
        return runOneCinterAssistant(item, index + 1, items.length).then(function (result) {
          results.push(result);
          return yieldToBrowser(0);
        });
      });
    });
    return chain.then(function () {
      return requestJson("/automation/cinter/results", { started_at: startedAt, results: results }, { timeoutMs: Math.max(opts.timeoutMs || DEFAULT_TIMEOUT_MS, 300000) })
        .then(function (report) {
          report.results = results;
          updateStatus("Cinter Automation complete — Passed " + Number(report.passed || 0) + " — Failed " + Number(report.failed || 0) + " — report saved", report.failed ? "error" : "success");
          return report;
        });
    });
  }

  function getDefaultOptions(kind) {
    var clean = normalizeKind(kind);
    return {
      kind: clean,
      dryRun: clean !== "update-dlc-artwork" && clean !== "identifire-automation",
      maxRows: 0
    };
  }

  function run(kind, options) {
    var opts = Object.assign(getDefaultOptions(kind), options || {});
    opts.kind = normalizeKind(opts.kind);

    if (opts.kind === "update-dlc-artwork" && opts.dryRun === false) {
      if (opts.skipLocalRunPrompt !== true && !confirmLocalArtworkUpdate()) {
        updateStatus("Update DLC Artwork cancelled before planning.", "warning");
        return Promise.resolve({ ok: false, cancelled: true, kind: opts.kind });
      }
      // The app never publishes. The explicit Cinter command-line publish step is
      // the sole Cloudflare upload authority.
      opts.uploadToCloudflare = false;
      console.log("[Collection.Automation] Update Artwork confirmed local-only");
    }

    function sendPlanRequest(file) {
      updateStatus("Planning " + opts.kind + " automation...", "loading");
      var payload = {
        kind: opts.kind,
        dryRun: opts.dryRun !== false,
        maxRows: opts.maxRows || 0
      };
      var request = file
        ? requestForm("/automation/plan", payload, file, { timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT_MS })
        : requestJson("/automation/plan", payload, { timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT_MS });
      return request.then(function (plan) {
        logPlan(plan);
        updateStatus(summarizePlan(plan), (plan.warnings && plan.warnings.length) ? "warning" : "success");
        if (opts.kind === "update-dlc-artwork" && opts.dryRun === false) {
          return executeUpdateDlcArtworkPlan(plan, opts).then(function (result) {
            plan.execution = result;
            return plan;
          });
        }
        if (opts.kind === "identifire-automation") {
          return executeIdentifireAutomation(plan, opts).then(function (result) {
            plan.execution = result;
            return plan;
          });
        }
        if (opts.kind === "cinter-automation") {
          return executeCinterAutomation(plan, opts).then(function (result) {
            plan.execution = result;
            return plan;
          });
        }
        return plan;
      });
    }

    var start = Promise.resolve(opts.spreadsheetFile || null);
    if (!opts.spreadsheetFile && automationNeedsSpreadsheet(opts.kind)) {
      updateStatus("Choose the spreadsheet for " + opts.kind + "...", "loading");
      start = promptForSpreadsheet(opts.kind).then(function (file) {
        if (!file) {
          var err = new Error("Spreadsheet selection cancelled.");
          err.cancelled = true;
          throw err;
        }
        return file;
      });
    }

    return start.then(sendPlanRequest).catch(function (err) {
      var message = err && err.message ? err.message : String(err || "Automation failed");
      updateStatus((err && err.cancelled) ? "Automation cancelled." : "Automation failed: " + message, err && err.cancelled ? "warning" : "error");
      try { console.warn("[Collection.Automation] failed", { kind: opts.kind, error: err }); } catch (_) { }
      return { ok: false, kind: opts.kind, error: message, cancelled: !!(err && err.cancelled) };
    });
  }

  return {
    run: run,
    requestPlan: function (kind, options) {
      return run(kind, options);
    },
    summarizePlan: summarizePlan
  };
})();

if (typeof window !== "undefined") {
  window.CollectionAutomationRunner = CollectionAutomationRunner;
}
