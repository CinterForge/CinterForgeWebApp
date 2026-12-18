/*
===============================================================================
CinterCompositor
===============================================================================

Overview
-------------------------------------------------------------------------------
For explicit SVG template sources, ComposeSVG binds the authored XML directly.
GetSVGComposite returns the resulting SVG; the Babylon texture is derived from
that SVG only when needed. The JSON layer pipeline below is retained for existing
legacy callers until their template package and authoring paths are migrated.

CinterCompositor is responsible for rendering a card/template definition into a
Babylon.js DynamicTexture by compositing multiple template layers onto an
off-screen HTML canvas.

The compositor combines:
    - Static template images
    - Artwork image
    - Text layers bound to card metadata
    - Solid color fill layers
    - Nested group layers

The final composite is pushed into a Babylon material albedo texture.

-------------------------------------------------------------------------------
High-Level Rendering Pipeline
-------------------------------------------------------------------------------

1. initialize(renderCanvas)
   Creates an off-screen compositing canvas.

2. DownloadTemplate(...)
   Downloads template JSON, normalizes schema, preloads all layer images,
   optionally loads artwork image, and stores template in cinter.templateCache.

3. DrawCardToTexture(...)
   Uses cached template and artwork image to render all layers into the
   compositing canvas.

4. BeginComposite(...)
   Prepares Babylon DynamicTexture and canvas context.

5. ProcessLayer(...)
   Recursively renders all layers.

6. EndComposite(...)
   Restores canvas transform state.

7. UpdateTexture(...)
   Uploads canvas pixels to GPU texture.

-------------------------------------------------------------------------------
Layer Types Supported
-------------------------------------------------------------------------------

group
    Optional flattened group image + recursive child layers.

type
    Text layer. Supports bindings, alignment, and wrapped textarea fields.

solidcolorfill
    Rectangle fill and/or stroke.

image layers
    Any layer with _imageEl, img, or image is drawn directly.

-------------------------------------------------------------------------------
Coordinate System
-------------------------------------------------------------------------------

Layers use rectangle bounds:
    left, top, right, bottom

Width  = right  - left
Height = bottom - top

Canvas is vertically flipped during compositing so layer coordinates map
directly into texture space.


===============================================================================
*/

(function () {
    var global = (function () { return this; }).call();
    global.CinterCompositor = global.CinterCompositor || {};
})();

CinterCompositor = CinterCompositor || function () { };

CinterCompositor = function (cinter) {
    this.gCinter = cinter;
    this.textureIndex = 0;
    this.templateURL = "";
    this.scene = null;
    this.compositingCanvas = null;
};

CinterCompositor.prototype = {

    constructor: CinterCompositor,

    /*
    ----------------------------------------------------------------------------
    initialize
    ----------------------------------------------------------------------------
    Creates the off-screen compositing canvas used for rendering template layers
    before uploading to the Babylon DynamicTexture.
    */
    initialize: function (renderCanvasID) {
        this.textureIndex = 0;
        this.templateURL = "";

        this.compositingCanvas = document.createElement('canvas');
        this.compositingCanvas.id = 'CompositingCanvas' + renderCanvasID;
        this.compositingCanvas.style.border = '0px solid black';
    },

    /*
    ----------------------------------------------------------------------------
    GetComposite
    ----------------------------------------------------------------------------
    Returns the composited canvas as a Blob. Uses canvas.toBlob to avoid base64
    conversions and unnecessary memory copies.
    */
    GetComposite: function (mime = "image/jpeg", quality = 0.85) {
        var self = this;
        var pending = this.lastTextOverlayPromise || this._pendingCompositePromise || Promise.resolve(true);

        if (this.svgComposite) {
            const frame = this.svgComposite;
            return Promise.resolve(pending).then(() => {
                if (self.svgComposite !== frame || !self.svgRasterCanvas) {
                    throw new Error("SVG Card frame superseded or not rendered");
                }
                if (mime === "image/svg+xml") return self.GetSVGComposite();
                // Export upright SVG pixels, not the vertically flipped GPU canvas.
                return new Promise((resolve, reject) => {
                    self.svgRasterCanvas.toBlob(blob => {
                        if (blob) resolve(blob);
                        else reject(new Error("SVG raster export returned no image"));
                    }, mime, quality);
                });
            });
        }

        return Promise.resolve(pending).catch(function (e) {
            console.error("[Compositor] pending composite step failed before GetComposite; continuing with current canvas", e);
            return false;
        }).then(function () {
            return new Promise((resolve, reject) => {
                try {
                    if (!self.compositingCanvas || typeof self.compositingCanvas.toBlob !== "function") {
                        reject(new Error("GetComposite missing compositing canvas/toBlob"));
                        return;
                    }
                    // BeginComposite draws legacy layers into texture space
                    // (Y inverted). The portable Card face is always upright.
                    // Copy into an export-only canvas; never mutate the live GPU canvas.
                    const raster = document.createElement("canvas");
                    raster.width = self.compositingCanvas.width;
                    raster.height = self.compositingCanvas.height;
                    const ctx = raster.getContext("2d");
                    ctx.setTransform(1, 0, 0, -1, 0, raster.height);
                    ctx.drawImage(self.compositingCanvas, 0, 0);
                    raster.toBlob((blob) => {
                        if (!blob) return reject(new Error("toBlob returned null"));
                        resolve(blob);
                    }, mime, quality);
                } catch (e) {
                    reject(e);
                }
            });
        });
    },

    /*
    ----------------------------------------------------------------------------
    LoadImageElement
    ----------------------------------------------------------------------------
    Loads an image URL into an HTMLImageElement and returns via callback.
    Supports blob:, data:, http:, https:, and relative paths.
    */
    LoadImageElement: function (url, done) {
        if (!url) return done(null);

        var key = String(url || "");
        this.failedImageURLCache = this.failedImageURLCache || {};
        if (key && this.failedImageURLCache[key]) {
            return done(null);
        }

        const img = new Image();
        /*
        Do not force CORS mode for same-origin, blob:, or data: images.
        Those are the common template-card/runtime asset paths.  Setting
        crossOrigin unnecessarily can make otherwise local assets fail decode
        or taint the export path in embedded Chromium hosts.  Only request CORS
        for true cross-origin http(s) URLs.
        */
        try {
            var raw = String(url || "");
            if (/^https?:/i.test(raw)) {
                var u = new URL(raw, window.location.href);
                if (u.origin !== window.location.origin) img.crossOrigin = "anonymous";
            }
        } catch (_) { }
        img.onload = () => done(img);
        img.onerror = () => {
            if (key) this.failedImageURLCache[key] = true;
            done(null);
        };
        img.src = url;
    },

    /* Compose the authored SVG itself. Each frame starts with the untouched
       template so switching cards or views cannot leak previous values. */
    ComposeSVG: function (source, values = {}, view = "Front") {
        const svgNS = "http://www.w3.org/2000/svg";
        const cfNS = "http://www.cfvector.org/namespaces/cfvector";
        const inkNS = "http://www.inkscape.org/namespaces/inkscape";
        const xlinkNS = "http://www.w3.org/1999/xlink";
        const document = new DOMParser().parseFromString(source, "image/svg+xml");
        const root = document.documentElement;
        if (document.querySelector("parsererror") || root.namespaceURI !== svgNS || root.localName !== "svg") {
            throw new Error("Invalid SVG Card template");
        }
        const label = node => node.getAttributeNS(cfNS, "label") || node.getAttributeNS(inkNS, "label") || "";
        const key = name => name.trim().toLowerCase().replace(/&/g, "and")
            .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
        const groups = node => Array.from(node.children).filter(child => child.localName === "g");
        const views = groups(root).find(group => label(group).toLowerCase() === "views");
        if (views) {
            const selected = groups(views).find(group => {
                const name = group.getAttributeNS(cfNS, "view") || label(group).replace(/\s*\([^)]*\)\s*$/, "");
                return name.toLowerCase() === view.toLowerCase();
            });
            if (!selected) throw new Error("SVG Card view not found: " + view);
            for (const group of groups(views)) {
                if (group !== selected) group.remove();
            }
        }
        const metadata = values.metadata || {};
        const artwork = values.artwork || {};
        const primaryArtwork = values.primaryArtwork || "";
        const lookup = (map, field) => {
            if (Object.prototype.hasOwnProperty.call(map, field)) return map[field];
            const normalized = key(String(field || ""));
            const match = Object.keys(map).find(name => key(name.replace(/\s*\([^)]*\)\s*$/, "")) === normalized);
            return match === undefined ? undefined : map[match];
        };
        for (const group of Array.from(root.getElementsByTagNameNS(svgNS, "g"))) {
            const name = label(group);
            const encoded = group.getAttributeNS(cfNS, "binding");
            let binding = encoded ? JSON.parse(encoded) : null;
            if (!binding) {
                // Current authored SVGs still carry the original PSD label tags.
                const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(name);
                if (!match) continue;
                const tag = match[2].trim().toLowerCase();
                if (tag === "no-render" || tag === "hidden" || /^select(?::|$)/.test(tag) || tag === "popup") {
                    group.setAttribute("display", "none");
                    continue;
                }
                if (!["text", "textarea", "display", "artwork", "image"].includes(tag) &&
                    !/^[-\d.]+\s*,\s*[-\d.]+\s*,\s*[-\d.]+$/.test(tag)) continue;
                binding = { key: key(match[1]), kind: tag };
            }
            if (binding.render === false || binding.kind === "hidden" || binding.kind === "select") {
                group.setAttribute("display", "none");
                continue;
            }
            const field = binding.key;
            if (binding.kind === "artwork" || binding.kind === "image" || binding.kind === "image-button") {
                const slot = binding.artworkSlot || field;
                const uri = lookup(artwork, slot) ?? (binding.kind === "artwork" || key(String(slot)) === "artwork" ? primaryArtwork : undefined);
                if (!uri) continue;
                const image = group.getElementsByTagNameNS(svgNS, "image")[0];
                if (!image) throw new Error("SVG artwork slot has no image: " + slot);
                if (typeof uri !== "string" || !/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(uri)) {
                    throw new Error("SVG artwork must be an embedded raster image: " + slot);
                }
                image.setAttributeNS(xlinkNS, "xlink:href", uri);
                if (image.hasAttribute("href")) image.setAttribute("href", uri);
                continue;
            }
            const metadataKey = typeof binding.bind === "string" && binding.bind.startsWith("meta.")
                ? binding.bind.slice(5) : field;
            const value = lookup(metadata, metadataKey);
            if (value === undefined) continue;
            const text = group.getElementsByTagNameNS(svgNS, "text")[0];
            if (!text) throw new Error("SVG text binding has no text element: " + metadataKey);
            const lines = String(value ?? "").split(/\r?\n/);
            const spans = Array.from(text.children).filter(child => child.localName === "tspan");
            if (!spans.length) {
                if (lines.length !== 1) throw new Error("SVG multiline binding has no line geometry: " + metadataKey);
                text.textContent = lines[0];
            } else {
                if (lines.length > spans.length) throw new Error("SVG binding exceeds authored line count: " + metadataKey);
                spans.forEach((span, index) => { span.textContent = lines[index] || ""; });
            }
        }
        return root;
    },

    GetSVGComposite: function () {
        if (!this.svgComposite) throw new Error("No SVG Card has been composed");
        return new Blob([new XMLSerializer().serializeToString(this.svgComposite)], { type: "image/svg+xml" });
    },

    ResolveTemplateSource: function (templateSource) {
        if (!templateSource) return null;

        function buildAssetMap(bundleLike) {
            var out = {};
            if (!bundleLike) return out;

            var rawAssets = bundleLike.assets || bundleLike.assetMap || bundleLike.asset_map || {};
            for (var k in rawAssets) {
                if (!Object.prototype.hasOwnProperty.call(rawAssets, k)) continue;
                out[k] = rawAssets[k];
            }

            var pkg = bundleLike.package || {};
            var entries = bundleLike.assetEntries || bundleLike.asset_entries || pkg.assetEntries || pkg.asset_entries || {};
            for (var key in entries) {
                if (!Object.prototype.hasOwnProperty.call(entries, key)) continue;
                var entry = entries[key];
                var dataUrl = "";
                if (typeof entry === "string") {
                    dataUrl = entry;
                } else if (entry && typeof entry.dataUrl === "string") {
                    dataUrl = entry.dataUrl;
                } else if (entry && typeof entry.dataURL === "string") {
                    dataUrl = entry.dataURL;
                }
                if (!dataUrl) continue;

                out[key] = dataUrl;
                out[String(key).replace(/^\.?\//, "")] = dataUrl;
                out[String(key).split("/").pop()] = dataUrl;
            }

            return out;
        }

        function normalizeBundle(bundle, fallbackKey, fallbackRemoteUrl) {
            if (!bundle) return null;
            var assetEntries = bundle.assetEntries || bundle.asset_entries ||
                (bundle.package && (bundle.package.assetEntries || bundle.package.asset_entries)) ||
                {};
            var assets = buildAssetMap(bundle);
            var remoteUrl = fallbackRemoteUrl || bundle.remoteUrl || null;
            var templateName = String(bundle.templateName || bundle.name || "").trim();
            var cacheKey = bundle.cacheKey || fallbackKey || templateName || bundle.cardUrl || "template-object";

            /*
            Automation passes decoded template-card bundles directly as objects.
            Those bundles have no remote URL; if an earlier registration changed
            cacheKey to the bare template name, the compositor would treat the
            object as a legacy URL template and could reuse a stale templateCache
            entry instead of the newly applied Builds/Intermediates JSON/assets.
            Keep URL-less template objects on the template-card cache path so the
            live bundle is re-normalized and preloaded every render.
            */
            if (!remoteUrl && templateName && String(cacheKey).indexOf("template-card://") !== 0) {
                cacheKey = "template-card://" + templateName;
            }

            return {
                cacheKey: cacheKey,
                remoteUrl: remoteUrl,
                svgSource: bundle.svgSource || null,
                template: bundle.template || null,
                assets: assets,
                assetEntries: assetEntries,
                package: bundle.package || null,
                definitionAsset: bundle.definitionAsset || null
            };
        }

        if (typeof templateSource === "object") {
            return normalizeBundle(templateSource, null, null);
        }

        if (typeof templateSource === "string") {
            var source = String(templateSource || "").trim();
            var bareName = source.indexOf("template-card://") === 0 ? source.substring("template-card://".length) : source;
            var bundle = null;

            if (this.gCinter && typeof this.gCinter.GetRegisteredTemplateSourceBundle === "function") {
                bundle = this.gCinter.GetRegisteredTemplateSourceBundle(source) ||
                    this.gCinter.GetRegisteredTemplateSourceBundle("template-card://" + bareName) ||
                    this.gCinter.GetRegisteredTemplateSourceBundle(bareName) ||
                    null;
            }

            if (!bundle && this.gCinter && this.gCinter.templateSourceBundles) {
                bundle = this.gCinter.templateSourceBundles[source] ||
                    this.gCinter.templateSourceBundles["template-card://" + bareName] ||
                    this.gCinter.templateSourceBundles[bareName] ||
                    null;
            }

            if (bundle) {
                return normalizeBundle(bundle, bundle.cacheKey || source, null);
            }

            if (source.indexOf("template-card://") === 0) {
                console.warn("[Compositor] missing template-card bundle", source);
                return {
                    cacheKey: source,
                    remoteUrl: null,
                    template: null,
                    assets: {},
                    assetEntries: {},
                    package: null,
                    definitionAsset: null
                };
            }

            return {
                cacheKey: source,
                remoteUrl: source,
                template: null,
                assets: {},
                assetEntries: {},
                package: null,
                definitionAsset: null
            };
        }

        return null;
    },

    DecodeDataUrlText: function (dataUrl) {
        if (!dataUrl || typeof dataUrl !== "string") return "";
        var match = /^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,(.*)$/i.exec(dataUrl);
        if (!match) return "";
        try {
            return decodeURIComponent(escape(atob(match[2])));
        } catch (_) {
            try {
                return atob(match[2]);
            } catch (_) {
                return "";
            }
        }
    },

    ResolveTemplateFromPackageSource: function (templateSource) {
        if (!templateSource || !templateSource.package) return null;
        if (templateSource.template) return templateSource.template;

        var manifest = templateSource.package.manifest || {};
        var assetEntries = templateSource.assetEntries || templateSource.package.asset_entries || {};
        var entrypoints = manifest.entrypoints || {};
        var roles = manifest.roles || {};
        var candidates = [];

        if (templateSource.definitionAsset && templateSource.definitionAsset.path) {
            candidates.push(templateSource.definitionAsset.path);
        }
        if (entrypoints.definition) candidates.push(entrypoints.definition);

        var roleCandidates = [roles["template-definition"], roles["definition"], roles["json"]];
        for (var ri = 0; ri < roleCandidates.length; ri++) {
            var roleList = roleCandidates[ri];
            if (!Array.isArray(roleList)) continue;
            for (var rj = 0; rj < roleList.length; rj++) candidates.push(roleList[rj]);
        }

        for (var i = 0; i < candidates.length; i++) {
            var candidate = candidates[i];
            if (!candidate) continue;
            var asset = assetEntries[candidate] || assetEntries[String(candidate).replace(/^\.?\//, "")];
            if (!asset || !asset.dataUrl) continue;
            try {
                return JSON.parse(this.DecodeDataUrlText(asset.dataUrl));
            } catch (_) { }
        }

        return null;
    },

    ResolveEmbeddedAssetUrl: function (rawUrl, assetMap) {
        if (!rawUrl || !assetMap) return "";

        var candidates = [
            String(rawUrl),
            String(rawUrl).replace(/^\.?\//, ""),
            String(rawUrl).split("/").pop()
        ];

        for (var i = 0; i < candidates.length; i++) {
            var key = candidates[i];
            if (!key) continue;

            var value = assetMap[key];
            if (!value) continue;

            if (typeof value === "string") return value;
            if (value && typeof value.dataUrl === "string") return value.dataUrl;
            if (value && typeof value.dataURL === "string") return value.dataURL;
        }

        return "";
    },

    /*
    ----------------------------------------------------------------------------
    WrapText
    ----------------------------------------------------------------------------
    Splits text into multiple lines so that each line fits within maxWidth.
    */
    WrapText(context, text, maxWidth) {
        const words = text.split(' ');
        let line = '';
        const lines = [];

        for (let n = 0; n < words.length; n++) {
            const testLine = line + words[n] + ' ';
            const testWidth = context.measureText(testLine).width;

            if (testWidth > maxWidth && n > 0) {
                lines.push(line);
                line = words[n] + ' ';
            } else {
                line = testLine;
            }
        }

        lines.push(line);
        return lines;
    },

    /*
    ----------------------------------------------------------------------------
    GetLayerBounds
    ----------------------------------------------------------------------------
    Normalizes template layer bounds into a rectangle that can be passed to the
    canvas drawing helpers. Layer coordinates are assumed to already be in the
    template coordinate system.
    */
    GetLayerBounds: function (layer) {
        layer = layer || {};
        var left = Number(layer.left || 0);
        var top = Number(layer.top || 0);
        var right = Number(layer.right != null ? layer.right : left);
        var bottom = Number(layer.bottom != null ? layer.bottom : top);
        var width = right - left;
        var height = bottom - top;

        if (!isFinite(left)) left = 0;
        if (!isFinite(top)) top = 0;
        if (!isFinite(width) || width < 0) width = 0;
        if (!isFinite(height) || height < 0) height = 0;

        return {
            x: left,
            y: top,
            width: width,
            height: height
        };
    },

    GetLayerBoundsIncludingChildren: function (layer) {
        var own = this.GetLayerBounds(layer);
        if (own.width > 0 && own.height > 0) return own;

        var found = false;
        var minX = Infinity;
        var minY = Infinity;
        var maxX = -Infinity;
        var maxY = -Infinity;

        function visit(node, self) {
            if (!node) return;
            var b = self.GetLayerBounds(node);
            if (b.width > 0 && b.height > 0) {
                found = true;
                minX = Math.min(minX, b.x);
                minY = Math.min(minY, b.y);
                maxX = Math.max(maxX, b.x + b.width);
                maxY = Math.max(maxY, b.y + b.height);
            }
            if (Array.isArray(node.layers)) {
                for (var i = 0; i < node.layers.length; i++) visit(node.layers[i], self);
            }
        }

        if (Array.isArray(layer && layer.layers)) {
            for (var i = 0; i < layer.layers.length; i++) visit(layer.layers[i], this);
        }

        if (!found) return own;
        return {
            x: minX,
            y: minY,
            width: Math.max(0, maxX - minX),
            height: Math.max(0, maxY - minY)
        };
    },


    RectsOverlap: function (a, b) {
        if (!a || !b) return false;
        var ax2 = Number(a.x || 0) + Number(a.width || 0);
        var ay2 = Number(a.y || 0) + Number(a.height || 0);
        var bx2 = Number(b.x || 0) + Number(b.width || 0);
        var by2 = Number(b.y || 0) + Number(b.height || 0);
        return !(ax2 <= b.x || bx2 <= a.x || ay2 <= b.y || by2 <= a.y);
    },

    GetQRCodeReplacementBounds: function (layer) {
        var parent = this.GetLayerBoundsIncludingChildren(layer);
        var best = null;
        var bestScore = -Infinity;
        var self = this;

        function visit(node) {
            if (!node) return;
            var b = self.GetLayerBounds(node);
            var name = String(node.name || '').toLowerCase();
            var kind = String(node.kind || '').toLowerCase();
            var hasImage = !!(node._imageEl || node.img || node.image || node.src || node.asset || node.url);
            if (b.width > 0 && b.height > 0 && node !== layer && kind !== 'type') {
                var aspect = b.width / b.height;
                var squarePenalty = Math.abs(Math.log(Math.max(0.01, aspect)));
                var area = b.width * b.height;
                var parentArea = Math.max(1, (parent.width || 1) * (parent.height || 1));
                var areaRatio = area / parentArea;
                var score = 0;
                if (/qr|code|barcode/.test(name)) score += 1000;
                if (hasImage || kind === 'image' || kind === 'smartobject' || kind === 'placed' || kind === 'pixel') score += 300;
                score += (1 - Math.min(squarePenalty, 1)) * 250;
                score += (b.x - parent.x) * 0.5; // QR is normally right side of the header.
                score -= Math.abs(areaRatio - 0.12) * 120;
                if (areaRatio > 0.65) score -= 700; // avoid using the whole header/group.
                if (score > bestScore) { bestScore = score; best = b; }
            }
            if (Array.isArray(node.layers)) for (var i = 0; i < node.layers.length; i++) visit(node.layers[i]);
        }
        visit(layer);

        if (best && best.width > 0 && best.height > 0) {
            var side = Math.min(best.width, best.height);
            return { x: best.x + (best.width - side) * 0.5, y: best.y + (best.height - side) * 0.5, width: side, height: side };
        }

        // Last-ditch fallback for templates whose QRCode layer is a whole header group:
        // draw a square at the right edge of that group instead of covering text fields.
        var fallbackSide = Math.min(parent.width, parent.height);
        if (parent.width > parent.height * 1.5) fallbackSide = parent.height;
        return { x: parent.x + parent.width - fallbackSide, y: parent.y, width: fallbackSide, height: fallbackSide };
    },

    FindRuntimeAssetLayerBoundsBeforeText: function (template, layerName, renderBindings) {
        if (!template || !Array.isArray(template.layers) || !layerName) return null;
        var wanted = String(layerName || "");
        var best = null;
        var self = this;

        function visit(layer) {
            if (!layer || best) return;
            if (self.IsHiddenLayer && self.IsHiddenLayer(layer)) return;
            var name = String(layer.name || "");
            if (name === wanted) {
                try {
                    best = self.GetQRCodeReplacementBounds ? self.GetQRCodeReplacementBounds(layer) : self.GetLayerBoundsIncludingChildren(layer);
                } catch (_) {
                    best = self.GetLayerBoundsIncludingChildren ? self.GetLayerBoundsIncludingChildren(layer) : self.GetLayerBounds(layer);
                }
                return;
            }
            if (Array.isArray(layer.layers)) {
                for (var i = 0; i < layer.layers.length; i++) visit(layer.layers[i]);
            }
        }

        for (var i = 0; i < template.layers.length; i++) visit(template.layers[i]);
        if (best && best.width > 0 && best.height > 0) {
            if (renderBindings) renderBindings.__pendingQRCodeBounds = best;
            return best;
        }
        return null;
    },


    ShouldSkipTextLayerForRuntimeAsset: function (layer, renderBindings) {
        if (!renderBindings || !renderBindings.assetMap || !renderBindings.assetMap.QRCode || !renderBindings.__qrCodeBounds) return false;

        /*
        Runtime QR codes are drawn after the text overlay.  That means ordinary
        header text can safely be collected and rendered first; the QR image will
        cover only the pixels it owns.  The previous generic overlap test skipped
        any text layer whose PSD bounds overlapped the QR square.  On registry /
        VLTI templates those text bounds are intentionally wide header boxes, so
        the compositor collected only the final UCI row and silently dropped the
        name/date/source rows.

        Only skip explicit QR/barcode placeholder text layers.  All other text
        stays drawable and the existing width-cutoff logic keeps it from running
        underneath runtime QR overlays when needed.
        */
        var layerName = String(layer && layer.name || '').toLowerCase();
        if (!/qr|barcode/.test(layerName)) return false;

        var b = this.GetLayerBounds(layer);
        if (!this.RectsOverlap(b, renderBindings.__qrCodeBounds)) return false;
        return true;
    },

    ResolveTextForLayer: function (layer, renderBindings) {
        var layer_text = (layer && layer.text != null) ? String(layer.text) : "";
        try {
            const template = this.gCinter?.templateCache?.[this.templateURL];
            const binds = template?.bindings;
            const metadata = renderBindings && renderBindings.metadata ? renderBindings.metadata : null;
            const normalizeMetadataName = function (value) { return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""); };
            const stripUiHint = function (value) { return String(value || "").replace(/\s*\([^)]*\)\s*$/g, "").trim(); };
            const metadataValue = function (name) {
                if (!metadata || !name) return "";
                const cleanName = stripUiHint(name);
                const normalized = normalizeMetadataName(name);
                const cleanNormalized = normalizeMetadataName(cleanName);
                const directNames = [name, cleanName, normalized, cleanNormalized];
                for (let di = 0; di < directNames.length; di++) {
                    const dk = directNames[di];
                    if (dk && metadata[dk] != null && metadata[dk] !== "") return metadata[dk];
                }
                const lower = String(name).toLowerCase();
                const cleanLower = String(cleanName).toLowerCase();
                for (let mk in metadata) {
                    if (!Object.prototype.hasOwnProperty.call(metadata, mk)) continue;
                    if (metadata[mk] == null || metadata[mk] === "") continue;
                    if (String(mk).toLowerCase() === lower) return metadata[mk];
                    if (cleanLower && String(mk).toLowerCase() === cleanLower) return metadata[mk];
                    if (normalizeMetadataName(mk) === normalized) return metadata[mk];
                    if (cleanNormalized && normalizeMetadataName(mk) === cleanNormalized) return metadata[mk];
                }
                return "";
            };
            const shouldResolveByLayerName = () => {
                if (renderBindings && renderBindings.__allowLayerNameMetadata === true) return true;
                if (metadata && metadata.__allowLayerNameMetadata === true) return true;
                const templateName = String((renderBindings && (renderBindings.templateName || renderBindings.template_name || renderBindings.template)) || this.templateURL || "");
                return /(^|\/)(PACK-|INSTALL-Mod-)/i.test(templateName);
            };
            const isAutomationDebugLayer = function (name) {
                return !!(renderBindings && renderBindings.__automationTextDebug && /number|publish|date|current\s*day|version/i.test(String(name || "")));
            };
            const logAutomationText = function (phase, name, value, extra) {
                if (!isAutomationDebugLayer(name)) return;
                try {
                    console.log("[CinterCompositor] automation text " + phase, Object.assign({
                        layer: String(name || ""),
                        value: value == null ? "" : String(value),
                        template: renderBindings && (renderBindings.templateName || renderBindings.template_name || renderBindings.template),
                        item: renderBindings && renderBindings.__automationItemId
                    }, extra || {}));
                } catch (_) { }
            };

            var v = null;
            var layerName = layer && (layer.name || layer.title || layer.id) ? (layer.name || layer.title || layer.id) : "";

            // Some PSDs, especially the Pack card variants, use the text layer
            // name itself as the contract (for example "Number (display)" or
            // "Publish Date (date)") but do not emit an index binding in the
            // template JSON.  Resolve by layer name before consulting bindings;
            // otherwise those layers keep their PSD placeholder/default text
            // while other bound layers render correctly.
            if (shouldResolveByLayerName() && metadata && layerName) {
                // Raw layer-name matching is for automation-owned Pack/MOD templates.
                // Registry/VLTI templates use plugin aliases and explicit bindings;
                // matching every layer name against every metadata key can corrupt
                // values such as collector/set number and fixed labels.
                v = metadataValue(layerName);
                if (v != null && v !== "") logAutomationText("layer-name", layerName, v, { index: layer && layer.index });
            }

            if ((v == null || v === "") && binds && layer && layer.index != null) {
                const b = binds[String(layer.index)] || binds[layer.index];
                if (b) {
                    const key = b.key || "";
                    const bindKey = (typeof b.bind === "string" && b.bind.startsWith("meta.")) ? b.bind.slice(5) : "";
                    if (metadata) {
                        if ((v == null || v === "") && key) v = metadataValue(key);
                        if ((v == null || v === "") && bindKey) v = metadataValue(bindKey);

                        if ((v == null || v === "") && (key === "card_title" || key === "title" || bindKey === "card_title" || bindKey === "title")) {
                            v = metadata.card_title || metadata.title || metadata.title_text || metadata.cardTitle || metadata.craftmaster_display_name || "";
                        }
                        if ((v == null || v === "") && (key === "prompt_text" || key === "prompt" || bindKey === "prompt_text" || bindKey === "prompt")) {
                            v = metadata.prompt_text || metadata.prompt || metadata.card_title || metadata.title || "";
                        }
                    }

                    if ((v == null || v === "") && this.gCinter && typeof this.gCinter.GetCardProperty === "function") {
                        v = this.gCinter.GetCardProperty(this, b.key);
                    }

                    if ((v == null || v === "") &&
                        typeof b.bind === "string" &&
                        b.bind.startsWith("meta.") && this.gCinter && typeof this.gCinter.GetCardProperty === "function") {
                        const metaKey = b.bind.slice(5);
                        v = this.gCinter.GetCardProperty(this, metaKey);
                    }
                    if (v != null && v !== "") logAutomationText("binding", layerName || key || bindKey, v, { index: layer && layer.index, key: key, bind: b.bind || "" });
                }
            }

            if (v != null && v !== "") {
                layer_text = String(v);
            } else if (isAutomationDebugLayer(layerName)) {
                logAutomationText("unresolved", layerName, "", { index: layer && layer.index, defaultText: layer_text });
            }
        } catch (e) {
            console.warn("binding resolve failed", e);
        }
        return layer_text;
    },

    GetTextAvailableWidthBeforeRuntimeAsset: function (layer, fontSize, renderBindings, inset) {
        if (!layer) return 0;
        inset = Number(inset || 0);
        var left = Number(layer.left || 0);
        var right = Number(layer.right != null ? layer.right : left);
        var top = Number(layer.top || 0);
        var bottom = Number(layer.bottom != null ? layer.bottom : top);
        var width = Math.max(1, right - left - inset * 2);

        /*
        Runtime overlays such as QRCode are drawn after text.  If a one-line
        text layer shares vertical space with a QR overlay at the right edge,
        the layer's full PSD bounds are misleading: the text may measure as
        fitting, then the QR covers the tail.  Keep this generic by using the
        runtime overlay bounds, not card-game-specific field names.
        */
        var q = renderBindings && (renderBindings.__qrCodeBounds || renderBindings.__pendingQRCodeBounds) ? (renderBindings.__qrCodeBounds || renderBindings.__pendingQRCodeBounds) : null;
        if (q && q.width > 0 && q.height > 0) {
            var ix = Math.max(0, Math.min(right, q.x + q.width) - Math.max(left, q.x));
            var iy = Math.max(0, Math.min(bottom, q.y + q.height) - Math.max(top, q.y));
            if (ix > 0 && iy > 0) {
                var isRightAligned = (left > this.gCinter.templateCache[this.templateURL].width / 2 - 1) ||
                    (layer.textStyle != undefined && layer.textStyle.alignment == "right");
                if (!isRightAligned && q.x > left) {
                    width = Math.max(1, q.x - left - inset * 2);
                } else if (isRightAligned && (q.x + q.width) < right) {
                    width = Math.max(1, right - (q.x + q.width) - inset * 2);
                }
            }
        }
        return Math.max(1, width);
    },

    FitFontSizeForSingleLine: function (ctx, layer, text, fontSize, renderBindings, inset) {
        if (!ctx || !layer) return fontSize;
        var rawText = String(text == null ? "" : text);
        if (!rawText) return fontSize;

        var size = Number(fontSize || 18);
        if (!isFinite(size) || size <= 0) size = 18;
        var minSize = Math.max(5, Math.min(9, size));
        var maxWidth = this.GetTextAvailableWidthBeforeRuntimeAsset(layer, size, renderBindings, inset);
        var hasRuntimeCutoff = false;
        try {
            var q = renderBindings && (renderBindings.__qrCodeBounds || renderBindings.__pendingQRCodeBounds) ? (renderBindings.__qrCodeBounds || renderBindings.__pendingQRCodeBounds) : null;
            if (q && q.width > 0 && q.height > 0) {
                var left = Number(layer.left || 0);
                var right = Number(layer.right != null ? layer.right : left);
                var top = Number(layer.top || 0);
                var bottom = Number(layer.bottom != null ? layer.bottom : top);
                var ix = Math.max(0, Math.min(right, q.x + q.width) - Math.max(left, q.x));
                var iy = Math.max(0, Math.min(bottom, q.y + q.height) - Math.max(top, q.y));
                hasRuntimeCutoff = (ix > 0 && iy > 0);
            }
        } catch (_) { hasRuntimeCutoff = false; }
        var fitWidth = hasRuntimeCutoff ? Math.max(1, maxWidth * 0.70) : maxWidth;
        var family = "serif";
        try {
            if (layer.textStyle && layer.textStyle.font) family = String(layer.textStyle.font || family);
            else if (layer.font_family) family = String(layer.font_family || family);
        } catch (_) { }

        function setFont(s) {
            ctx.font = String(s) + "px " + family;
        }

        setFont(size);
        var measured = 0;
        try { measured = ctx.measureText(rawText).width; } catch (_) { measured = 0; }
        if (!measured || measured <= fitWidth) return size;

        var scaled = Math.floor(size * (fitWidth / measured) * 0.98);
        scaled = Math.max(minSize, Math.min(size, scaled));
        setFont(scaled);

        // One or two final nudges handle font metric differences and long labels.
        for (var guard = 0; guard < 12; guard++) {
            var w = 0;
            try { w = ctx.measureText(rawText).width; } catch (_) { w = 0; }
            if (!w || w <= fitWidth || scaled <= minSize) break;
            scaled -= 1;
            setFont(scaled);
        }

        return scaled;
    },


    TextLayerHasRuntimeCutoff: function (layer, renderBindings) {
        if (!layer || !renderBindings) return false;
        var q = renderBindings.__qrCodeBounds || renderBindings.__pendingQRCodeBounds || null;
        if (!q || !(q.width > 0) || !(q.height > 0)) return false;
        var left = Number(layer.left || 0);
        var right = Number(layer.right != null ? layer.right : left);
        var top = Number(layer.top || 0);
        var bottom = Number(layer.bottom != null ? layer.bottom : top);
        var ix = Math.max(0, Math.min(right, q.x + q.width) - Math.max(left, q.x));
        var iy = Math.max(0, Math.min(bottom, q.y + q.height) - Math.max(top, q.y));
        if (!(ix > 0 && iy > 0)) return false;
        var isRightAligned = (this.gCinter && this.gCinter.templateCache && this.templateURL && this.gCinter.templateCache[this.templateURL] && left > this.gCinter.templateCache[this.templateURL].width / 2 - 1) ||
            (layer.textStyle != undefined && layer.textStyle.alignment == "right");
        return !isRightAligned && q.x > left;
    },

    DrawSingleLineTextLayerToContextForRuntimeCutoff: function (ctx, layer, renderBindings) {
        if (!ctx || !layer || !renderBindings) return false;
        if (!this.TextLayerHasRuntimeCutoff || !this.TextLayerHasRuntimeCutoff(layer, renderBindings)) return false;
        var layerName = String(layer && layer.name || "");
        if (layerName.indexOf("Prompt (textarea)") >= 0) return false;

        var text = this.ResolveTextForLayer ? this.ResolveTextForLayer(layer, renderBindings) : ((layer.text != null) ? String(layer.text) : "");
        text = String(text == null ? "" : text);
        if (!text) return true;

        var inset = 4;
        var fontSize = 18;
        if (layer.font_size != undefined) fontSize = Number(layer.font_size);
        else if (layer.fontSize != undefined) fontSize = Number(layer.fontSize);
        else if (layer.textStyle != undefined && layer.textStyle.size != undefined) fontSize = Number(layer.textStyle.size);
        if (!isFinite(fontSize) || fontSize <= 0) fontSize = 18;

        var q = renderBindings.__qrCodeBounds || renderBindings.__pendingQRCodeBounds || null;
        var left = Number(layer.left || 0);
        var right = Number(layer.right != null ? layer.right : left);
        var top = Number(layer.top || 0);
        var bottom = Number(layer.bottom != null ? layer.bottom : top);
        var safeRight = q && q.x > left ? Math.min(right, Number(q.x || 0) - 18) : right;
        safeRight = Math.max(left + 1, safeRight);
        var safeWidth = Math.max(1, safeRight - left - inset * 2);

        var family = "serif";
        try {
            if (layer.textStyle && layer.textStyle.font) family = String(layer.textStyle.font || family);
            else if (layer.font_family) family = String(layer.font_family || family);
        } catch (_) { }
        function setFont(size) { ctx.font = String(size) + "px " + family; }

        ctx.save();
        try {
            ctx.beginPath();
            ctx.rect(left, top, Math.max(1, safeRight - left), Math.max(1, bottom - top));
            ctx.clip();
            ctx.fillStyle = (layer.textStyle && layer.textStyle.color) ? String(layer.textStyle.color) : "black";
            ctx.textAlign = "left";
            ctx.textBaseline = "alphabetic";

            var size = fontSize;
            var minSize = Math.max(5, Math.min(8, size));
            setFont(size);
            var measured = 0;
            try { measured = ctx.measureText(text).width; } catch (_) { measured = 0; }
            if (measured && measured > safeWidth) {
                size = Math.max(minSize, Math.floor(size * (safeWidth / measured) * 0.96));
                setFont(size);
                for (var guard = 0; guard < 18; guard++) {
                    var w = 0;
                    try { w = ctx.measureText(text).width; } catch (_) { w = 0; }
                    if (!w || w <= safeWidth || size <= minSize) break;
                    size -= 1;
                    setFont(size);
                }
            }
            ctx.fillText(text, inset + left, bottom);
        } finally {
            ctx.restore();
        }
        return true;
    },

    /*
    ----------------------------------------------------------------------------
    IsArtworkLayer
    ----------------------------------------------------------------------------
    Identifies image slots that should be bound to artwork or plugin-provided
    runtime assets instead of the static template image baked into the template.
    */
    IsArtworkLayer: function (layer) {
        var rawName = String(layer && layer.name || "");
        var name = rawName.toLowerCase();

        // Runtime QR / barcode layers are explicit asset bindings, not artwork slots.
        // Do not let a broad "image"/"art" match steal the generated QR layer.
        if (/qr|barcode/.test(name)) return false;

        if (rawName.indexOf("Artwork-Framed") >= 0 || rawName.indexOf("(artwork)") >= 0) return true;

        // Template-card exports are not always perfectly consistent about the
        // artwork placeholder name.  Treat the common placeholder/art-image layer
        // names as user artwork slots so Identifire/SRCI images use the central
        // DrawImageInRect contain/cover path instead of the generic template-image
        // stretch path.  This is deliberately name-based and does not mutate scene
        // geometry or Workshop/QR rendering.
        var compact = name.replace(/[^a-z0-9]+/g, "");
        if (compact === "artwork" || compact === "art" || compact === "image") return true;
        if (compact.indexOf("artworkplaceholder") >= 0) return true;
        if (compact.indexOf("artplaceholder") >= 0) return true;
        if (compact.indexOf("imageplaceholder") >= 0) return true;
        if (compact.indexOf("sourceimage") >= 0) return true;
        if (compact.indexOf("cardimage") >= 0) return true;
        if (compact.indexOf("artoriginal") >= 0) return true;
        return false;
    },

    /*
    ----------------------------------------------------------------------------
    IsSearchControlLayer
    ----------------------------------------------------------------------------
    Template controls whose layer name contains search:<source> are property-panel
    controls, not drawable card text.  This intentionally checks only the layer
    name because the template/export contract puts the control token there.  If
    the token is missing from layer.name, that is a template data-flow problem
    and should fail visibly instead of being guessed from unrelated fields.
    */
    IsSearchControlLayer: function (layer) {
        if (!layer) return false;
        var rawName = String(layer.name || "");
        if (!rawName) return false;

        function decodeSearchName(value) {
            var out = String(value || "");
            for (var i = 0; i < 2; i++) {
                try {
                    var decoded = decodeURIComponent(out);
                    if (decoded === out) break;
                    out = decoded;
                } catch (_) { break; }
            }
            return out
                .replace(/&colon;|&#58;|&#x3a;/gi, ":")
                .replace(/_x003a_/gi, ":")
                .replace(/\\x3a/gi, ":")
                .replace(/\\:/g, ":");
        }

        var name = decodeSearchName(rawName);
        return /(^|[^a-z0-9])search\s*:\s*[a-z0-9_\-]+/i.test(name);
    },

    CloneTemplateWithoutSearchControlLayers: function (template) {
        if (!template || typeof template !== "object") return template;
        var self = this;

        function cloneNode(node) {
            if (!node || typeof node !== "object") return node;
            if (self.IsSearchControlLayer && self.IsSearchControlLayer(node)) return null;
            var out = Array.isArray(node) ? [] : Object.assign({}, node);
            if (Array.isArray(node.layers)) {
                out.layers = [];
                for (var i = 0; i < node.layers.length; i++) {
                    var child = cloneNode(node.layers[i]);
                    if (child) out.layers.push(child);
                }
            }
            return out;
        }

        var cloned = Object.assign({}, template);
        if (Array.isArray(template.layers)) {
            cloned.layers = [];
            for (var i = 0; i < template.layers.length; i++) {
                var layer = cloneNode(template.layers[i]);
                if (layer) cloned.layers.push(layer);
            }
        }
        return cloned;
    },


    ApplyRuntimeTextRows: function (template, renderBindings) {
        if (!template || !Array.isArray(template.layers) || !renderBindings || !Array.isArray(renderBindings.runtimeTextRows)) return template;

        var metadata = renderBindings.metadata && typeof renderBindings.metadata === "object" ? renderBindings.metadata : {};
        var self = this;

        function clean(value) {
            return String(value === undefined || value === null ? "" : value).trim();
        }

        function firstMetadataValue(keys) {
            keys = Array.isArray(keys) ? keys : [];
            for (var i = 0; i < keys.length; i++) {
                var key = clean(keys[i]);
                if (key && metadata[key] !== undefined && metadata[key] !== null && clean(metadata[key]) !== "") return clean(metadata[key]);
            }
            return "";
        }

        function layerHasTypeDescendant(layer) {
            if (!layer || !Array.isArray(layer.layers)) return false;
            for (var i = 0; i < layer.layers.length; i++) {
                var child = layer.layers[i];
                if (!child || (self.IsHiddenLayer && self.IsHiddenLayer(child))) continue;
                if (child.kind === "type") return true;
                if (layerHasTypeDescendant(child)) return true;
            }
            return false;
        }

        function matchesRow(layer, row) {
            if (!layer || layer.kind !== "group") return false;
            var name = clean(layer.name);
            var lowerName = name.toLowerCase();
            var exact = clean(row.groupName || row.name);
            var prefix = clean(row.groupNamePrefix || row.namePrefix);
            var contains = clean(row.groupNameContains || row.nameContains);
            var hint = clean(row.hint || row.requiredHint);
            if (exact && name !== exact) return false;
            if (prefix && lowerName.indexOf(prefix.toLowerCase()) !== 0) return false;
            if (contains && lowerName.indexOf(contains.toLowerCase()) < 0) return false;
            if (hint && lowerName.indexOf(hint.toLowerCase()) < 0) return false;
            return !!(exact || prefix || contains || hint);
        }

        function makeRuntimeLayer(row, cell, bounds, x, width, index) {
            var text = clean(cell.text);
            if (!text) text = firstMetadataValue([cell.textKey].concat(cell.fallbackKeys || []));
            var fontSize = Number(cell.fontSize || row.fontSize || 30);
            if (!isFinite(fontSize) || fontSize <= 0) fontSize = 30;
            var lineHeight = Number(cell.lineHeight || row.lineHeight || Math.max(fontSize + 2, 32));
            if (!isFinite(lineHeight) || lineHeight <= 0) lineHeight = Math.max(fontSize + 2, 32);
            var align = clean(cell.align || cell.alignment || (index === 0 ? "left" : "right")).toLowerCase();
            return {
                name: clean(cell.name || ("Runtime Text " + index)),
                kind: "type",
                text: text,
                __cfFixedText: text,
                __cfRuntimeTextLayer: true,
                left: x,
                top: bounds.y,
                right: x + width,
                bottom: bounds.y + bounds.height,
                font_size: fontSize,
                lineHeight: lineHeight,
                textStyle: { size: fontSize, alignment: align === "right" ? 1 : 0 },
                alignment: align,
                index: "runtime:" + clean(row.groupName || row.groupNamePrefix || row.name || "row") + ":" + index
            };
        }

        function applyRowToLayer(layer, row) {
            if (!matchesRow(layer, row)) return false;
            if (layerHasTypeDescendant(layer)) return false;

            var cells = Array.isArray(row.cells) ? row.cells : [];
            if (!cells.length) return false;

            var bounds = self.GetLayerBoundsIncludingChildren ? self.GetLayerBoundsIncludingChildren(layer) : self.GetLayerBounds(layer);
            if (!bounds || bounds.width <= 0 || bounds.height <= 0) return false;

            var gap = Number(row.gap);
            if (!isFinite(gap) || gap < 0) gap = 0;
            var available = Math.max(1, bounds.width - gap * Math.max(0, cells.length - 1));
            var defaultWidth = Math.max(1, Math.floor(available / cells.length));
            var x = bounds.x;
            var runtimeLayers = [];

            for (var i = 0; i < cells.length; i++) {
                var remainingCells = cells.length - i;
                var requested = Number(cells[i].width || 0);
                var width = requested > 0 ? requested : (i === cells.length - 1 ? Math.max(1, bounds.x + bounds.width - x) : defaultWidth);
                if (remainingCells === 1) width = Math.max(1, bounds.x + bounds.width - x);
                var runtimeLayer = makeRuntimeLayer(row, cells[i], bounds, x, width, i);
                if (clean(runtimeLayer.text)) runtimeLayers.push(runtimeLayer);
                x += width + gap;
            }

            if (!runtimeLayers.length) return false;
            layer.layers = runtimeLayers;
            try {
                console.info("[Compositor] runtime text row injected", {
                    group: layer && layer.name,
                    texts: runtimeLayers.map(function (item) { return item && item.text || ""; })
                });
            } catch (_) { }
            return true;
        }

        function visit(layer) {
            if (!layer || (self.IsHiddenLayer && self.IsHiddenLayer(layer))) return;
            for (var r = 0; r < renderBindings.runtimeTextRows.length; r++) {
                if (applyRowToLayer(layer, renderBindings.runtimeTextRows[r] || {})) return;
            }
            if (Array.isArray(layer.layers)) {
                for (var i = 0; i < layer.layers.length; i++) visit(layer.layers[i]);
            }
        }

        for (var i = 0; i < template.layers.length; i++) visit(template.layers[i]);
        return template;
    },

    /*
    ----------------------------------------------------------------------------
    IsHiddenLayer
    ----------------------------------------------------------------------------
    Photoshop/template groups tagged "(hidden)" are authoring/support layers.
    They may still be used by the properties panel, but they must not draw into
    the card composite or preload their child images.
    */
    IsHiddenLayer: function (layer) {
        if (!layer) return false;
        if (this.IsSearchControlLayer && this.IsSearchControlLayer(layer)) return true;

        /*
        Template JSON uses render/renderable=false for two different concepts:
        an authoring node that must never draw, and a CinterUI control text layer
        such as Name(select:card_names) that should be hidden from the panel
        chrome but still rendered on the card face from metadata/bindings.

        Do not treat render=false alone as a hard hide for type layers.  Explicit
        hidden/no-render names, visible=false, and search controls still suppress
        rendering.  This keeps Identifire/VLTI registry fields data-driven while
        preserving real hidden/support layers.
        */
        var isTypeLayer = String(layer.kind || "").toLowerCase() === "type";
        if (layer.hidden === true) return true;
        if (!isTypeLayer && (layer.render === false || layer.renderable === false)) return true;
        if (layer.visible === false || layer.visibility === false) return true;
        var name = String(layer.name || layer.title || layer.id || layer.key || "").toLowerCase();

        return name.indexOf("(hidden)") >= 0 || name.indexOf("[hidden]") >= 0 ||
            name.indexOf("(no-render)") >= 0 || name.indexOf("[no-render]") >= 0;
    },

    /*
    ----------------------------------------------------------------------------
    UseBrowserTextRenderer
    ----------------------------------------------------------------------------
    Returns true when the optional browser-backed text overlay renderer should
    handle type layers. Keeping this decision isolated lets the compositor keep
    the legacy canvas text path intact while alternate text renderers are tested.
    */
    GetBrowserTextRendererStatus: function (renderBindings) {
        var globalObj = (function () { return this; }).call();
        var renderer = globalObj && globalObj.CinterTextRenderer ? globalObj.CinterTextRenderer : null;
        var ready = !!(renderer && typeof renderer.RenderTextOverlayToCanvas === "function");
        var rendererEnabled = ready && renderer.enabled !== false;
        var requestedByBinding = !!(renderBindings && renderBindings.useBrowserTextRenderer === true);
        var disabledByBinding = !!(renderBindings && renderBindings.useBrowserTextRenderer === false);
        var requestedByCinter = !!(this.gCinter && this.gCinter.useBrowserTextRenderer === true);
        var disabledByCinter = !!(this.gCinter && this.gCinter.useBrowserTextRenderer === false);
        var requestedByRendererDefault = rendererEnabled;

        var requested = !disabledByBinding && !disabledByCinter && (requestedByBinding || requestedByCinter || requestedByRendererDefault);
        var use = requested && ready && rendererEnabled;
        var reason = use ? "ready" : (!requested ? "not-requested" : (!ready ? "renderer-missing" : "renderer-disabled"));

        return {
            use: use,
            requested: requested,
            ready: ready,
            rendererEnabled: rendererEnabled,
            requestedByBinding: requestedByBinding,
            requestedByCinter: requestedByCinter,
            disabledByBinding: disabledByBinding,
            disabledByCinter: disabledByCinter,
            reason: reason
        };
    },

    UseBrowserTextRenderer: function (renderBindings) {
        return this.GetBrowserTextRendererStatus(renderBindings).use === true;
    },

    LogTextRendererStatus: function (status, extra) {
        try {
            var payload = Object.assign({}, status || {}, extra || {});
            if (payload.use) console.info("[TextRenderer] compositor using browser text overlay", payload);
            else console.info("[TextRenderer] compositor using legacy canvas text", payload);
        } catch (_) { }
    },

    CollectBrowserTextLayer: function (layer, renderBindings) {
        try {
            if (!renderBindings) return;
            if (this.IsSearchControlLayer && this.IsSearchControlLayer(layer)) {
                try { console.log('[Compositor] skipping search control text layer', { layer: layer && layer.name, index: layer && layer.index }); } catch (_) { }
                return;
            }
            renderBindings.__browserTextLayers = renderBindings.__browserTextLayers || [];
            renderBindings.__browserTextLayers.push(layer);
        } catch (e) {
            console.warn("[TextRenderer] failed to collect type layer; falling back to no overlay for this layer", {
                error: e,
                name: layer && layer.name,
                index: layer && layer.index
            });
        }
    },

    /*
    ----------------------------------------------------------------------------
    GetImageSize
    ----------------------------------------------------------------------------
    Returns a safe image size for HTMLImageElement, canvas, ImageBitmap, and any
    image-like object that exposes naturalWidth/naturalHeight or width/height.
    */
    GetImageSize: function (image) {
        if (!image) return { width: 0, height: 0 };
        var width = Number(image.naturalWidth || image.videoWidth || image.width || 0);
        var height = Number(image.naturalHeight || image.videoHeight || image.height || 0);
        if (!isFinite(width) || width < 0) width = 0;
        if (!isFinite(height) || height < 0) height = 0;
        return { width: width, height: height };
    },


    /*
    ----------------------------------------------------------------------------
    DrawImageInRect
    ----------------------------------------------------------------------------
    Central image drawing helper for all compositor paths.

    mode:
        stretch     legacy behavior; force image to the target rectangle
        contain     aspect-fit into the target rectangle, no cropping
        cover       aspect-fill the target rectangle, cropping if needed

    The current canvas transform is intentionally preserved. BeginComposite owns
    the Babylon/canvas Y-axis correction, so individual draw paths should not add
    ad-hoc flips or rotations.
    */
    DrawImageInRect: function (ctx, image, x, y, width, height, mode, options) {
        if (!ctx || !image) return false;

        x = Number(x || 0);
        y = Number(y || 0);
        width = Number(width || 0);
        height = Number(height || 0);

        if (!isFinite(x)) x = 0;
        if (!isFinite(y)) y = 0;
        if (!isFinite(width) || width <= 0) return false;
        if (!isFinite(height) || height <= 0) return false;

        var size = this.GetImageSize(image);
        var imageWidth = size.width;
        var imageHeight = size.height;

        if (!imageWidth || !imageHeight) return false;

        var drawMode = String(mode || "stretch").toLowerCase();
        if (drawMode !== "contain" && drawMode !== "cover" && drawMode !== "stretch") {
            drawMode = "stretch";
        }

        var opts = options || {};
        var originalX = x, originalY = y, originalWidth = width, originalHeight = height;

        /*
        Some templates have slab/header artwork slots whose exported layer bounds
        are not exactly the physical card aspect.  For Identifire card images we
        must never non-uniformly scale the scanned/registry card just because the
        PSD layer is a little wide/tall.  The caller can request a canonical
        target aspect; we center that rectangle inside the authored layer bounds,
        fill the remaining slot with the card-family border color, then uniform-fit
        the image inside that canonical rectangle.
        */
        var requestedTargetAspect = Number(opts.targetAspect || opts.canonicalAspect || 0);
        if (drawMode !== "stretch" && isFinite(requestedTargetAspect) && requestedTargetAspect > 0 && width > 0 && height > 0) {
            var slotAspect = width / height;
            var adjustedWidth = width;
            var adjustedHeight = height;
            if (slotAspect > requestedTargetAspect) {
                adjustedWidth = height * requestedTargetAspect;
            } else if (slotAspect < requestedTargetAspect) {
                adjustedHeight = width / requestedTargetAspect;
            }
            x = originalX + (originalWidth - adjustedWidth) * 0.5;
            y = originalY + (originalHeight - adjustedHeight) * 0.5;
            width = adjustedWidth;
            height = adjustedHeight;
        }

        var drawWidth = width;
        var drawHeight = height;

        if (drawMode !== "stretch") {
            var imageAspect = imageWidth / imageHeight;
            var targetAspect = width / height;

            if (drawMode === "contain") {
                if (imageAspect > targetAspect) {
                    drawWidth = width;
                    drawHeight = width / imageAspect;
                } else {
                    drawHeight = height;
                    drawWidth = height * imageAspect;
                }
            } else if (drawMode === "cover") {
                if (imageAspect > targetAspect) {
                    drawHeight = height;
                    drawWidth = height * imageAspect;
                } else {
                    drawWidth = width;
                    drawHeight = width / imageAspect;
                }
            }
        }

        var alignX = String(opts.alignX || opts.horizontalAlign || "center").toLowerCase();
        var alignY = String(opts.alignY || opts.verticalAlign || "center").toLowerCase();
        var drawX = x + (width - drawWidth) * 0.5;
        var drawY = y + (height - drawHeight) * 0.5;

        /*
        Cover-fit crops one axis by design.  Keep the scale uniform, but let the
        caller choose where that crop happens.  AI artwork usually has important
        subject matter near the top, so AICTRL can request top alignment and lose
        excess bottom pixels instead of chopping heads off.
        */
        if (drawMode !== "stretch") {
            if (alignX === "left") {
                drawX = x;
            } else if (alignX === "right") {
                drawX = x + width - drawWidth;
            }

            if (alignY === "top") {
                drawY = y;
            } else if (alignY === "bottom") {
                drawY = y + height - drawHeight;
            }
        }

        var flipX = opts.flipX === true;
        var flipY = opts.flipY === true;
        var rotate180 = opts.rotate180 === true;

        ctx.save();

        if (opts.fillStyle) {
            try {
                ctx.fillStyle = String(opts.fillStyle || "#050505");
                ctx.fillRect(originalX, originalY, originalWidth, originalHeight);
            } catch (_) { }
        }

        try {
            if (opts.logDraw === true) {
                var sx = drawWidth / imageWidth;
                var sy = drawHeight / imageHeight;
                console.log('[Compositor] artwork draw', {
                    mode: drawMode, imageWidth: imageWidth, imageHeight: imageHeight,
                    slotX: originalX, slotY: originalY, slotWidth: originalWidth, slotHeight: originalHeight,
                    targetAspect: requestedTargetAspect || null, drawX: drawX, drawY: drawY, drawWidth: drawWidth, drawHeight: drawHeight,
                    scaleX: sx, scaleY: sy, uniform: Math.abs(sx - sy) < 0.0001
                });
            }
        } catch (_) { }

        // Cover/contain draws may extend past one axis.  Always crop to the
        // destination layer bounds; never let image overflow escape its slot.
        ctx.beginPath();
        ctx.rect(x, y, width, height);
        ctx.clip();

        if (rotate180) {
            ctx.translate(drawX + drawWidth * 0.5, drawY + drawHeight * 0.5);
            ctx.rotate(Math.PI);
            ctx.drawImage(image, -drawWidth * 0.5, -drawHeight * 0.5, drawWidth, drawHeight);
        } else if (flipX || flipY) {
            ctx.translate(flipX ? (drawX + drawWidth) : drawX, flipY ? (drawY + drawHeight) : drawY);
            ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
            ctx.drawImage(image, 0, 0, drawWidth, drawHeight);
        } else {
            ctx.drawImage(image, drawX, drawY, drawWidth, drawHeight);
        }

        ctx.restore();
        return true;
    },

    /*
    ----------------------------------------------------------------------------
    ResolveArtworkBindingForLayer
    ----------------------------------------------------------------------------
    Resolves a template artwork slot to the exact image it should draw.

    Rules:
    - Multi-asset plugins bind by exact layer name through renderBindings.assetMap.
    - Progress images can override a specific layer by progressLayerName or layerName.
    - Single-artwork templates keep the legacy artwork_image fallback.
    - Multi-asset mode never silently falls back to the wrong artwork image.
    */
    ResolveArtworkBindingForLayer: function (layer, artwork_image, renderBindings) {
        var layerName = String(layer && layer.name || "");
        var bindings = renderBindings || null;
        var hasAssetMap = !!(bindings && bindings.assetMap);

        if (bindings) {
            var progressLayerName = String(bindings.progressLayerName || bindings.layerName || "");
            var progressImage = bindings.progressImage || bindings.progressArtworkImage || null;
            if (progressImage && progressLayerName && progressLayerName === layerName) {
                return progressImage;
            }
        }

        if (hasAssetMap) {
            var mappedImage = bindings.assetMap[layerName] || null;
            if (mappedImage) {
                /*
                Automation binds every authored template raster layer through
                assetMap so Pack rows can redraw Kevin-owned pixels without
                touching Builds/websites/dev.  MOD rows are different: they also
                pass a required spreadsheet artwork image as artwork_image, and
                template-sidecar aliases such as "Artwork-Framed (artwork)"
                must not win over that external artwork.  In MOD automation
                renders, allowArtworkFallback is true; if the exact assetMap hit
                is only a staged template URL/string, prefer the external
                artwork image.  Exact replacement maps that already decoded to
                HTMLImageElements, including backend artwork_slots, still win.
                */
                if (bindings.allowArtworkFallback === true && artwork_image && typeof mappedImage === "string") return artwork_image;
                if (typeof mappedImage === "string" && layer && layer._imageEl) return layer._imageEl;
                return mappedImage;
            }

            if (layer && layer._automationBoundTemplateAsset && layer._imageEl) {
                return layer._imageEl;
            }

            /*
            QR-only render bindings should not disable the normal artwork slot.
            Workshop card creation passes assetMap.QRCode so the exact QRCode
            layer can be replaced, but the selected card image is still the
            ordinary artwork_image for Artwork-Framed / (artwork) layers.
            Keep the legacy multi-asset behavior unless the caller explicitly
            allows artwork fallback.
            */
            if (bindings.allowArtworkFallback === true) {
                return artwork_image || null;
            }

            return null;
        }

        return artwork_image || null;
    },

    DrawRuntimeAssetOverlays: function (ctx, renderBindings) {
        if (!ctx || !renderBindings || !renderBindings.assetMap || !renderBindings.assetMap.QRCode) return false;
        var qr = renderBindings.assetMap.QRCode;
        var b = renderBindings.__qrCodeBounds || renderBindings.__pendingQRCodeBounds || null;
        if (!b || !(b.width > 0) || !(b.height > 0)) return false;
        try {
            var pad = Math.max(0, Number(renderBindings.qrCodePadding || 0));
            var x = Number(b.x || 0) + pad;
            var y = Number(b.y || 0) + pad;
            var w = Math.max(1, Number(b.width || 0) - pad * 2);
            var h = Math.max(1, Number(b.height || 0) - pad * 2);
            ctx.save();
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x, y, w, h);
            this.DrawImageInRect(ctx, qr, x, y, w, h, 'contain', { fillStyle: '#ffffff' });
            ctx.restore();
            renderBindings.__qrCodeOverlayDrawn = true;
            console.log('[Workshop QR] compositor post-overlay QRCode', { x: x, y: y, width: w, height: h });
            return true;
        } catch (e) {
            console.warn('[Workshop QR] compositor post-overlay QRCode failed', e);
            return false;
        }
    },

    /*
    ----------------------------------------------------------------------------
    ProcessLayer
    ----------------------------------------------------------------------------
    Draws a layer and recursively processes child layers.
    Layer rendering order:
        1. Current layer
        2. Child layers
    */
    ProcessLayer: function (layer, artwork_image, ctx, renderBindings) {

        if (this.IsHiddenLayer && this.IsHiddenLayer(layer)) return;

        var layerName = String(layer && layer.name || "");
        var boundLayerImage = renderBindings && renderBindings.assetMap
            ? renderBindings.assetMap[layerName]
            : null;

        /*
        Automation/template staging binds many authored PSD layer aliases to
        data URLs.  The preload pass decodes those data URLs into layer._imageEl,
        but the exact assetMap hit remains a string.  Do not let that string
        shadow the decoded pixels for ordinary image/group layers; canvas
        drawImage needs an image-like object with dimensions, not a URL string.
        */
        var decodedBoundLayerImage = (typeof boundLayerImage === "string" && layer && layer._imageEl)
            ? layer._imageEl
            : boundLayerImage;
        var src_image = decodedBoundLayerImage || layer._imageEl || layer.img || layer.image;

        /*
        Exact runtime image replacement.
        If the template contains a layer named exactly QRCode and the caller
        supplies renderBindings.assetMap.QRCode, draw that generated image as
        the complete layer and do not recurse into the layer's baked children.
        This prevents the placeholder QR image inside the template group from
        drawing back over the generated QR code.
        */
        if (boundLayerImage && layerName === "QRCode") {
            var boundLayerBounds = this.GetQRCodeReplacementBounds ? this.GetQRCodeReplacementBounds(layer) : this.GetLayerBoundsIncludingChildren(layer);
            if (renderBindings) {
                renderBindings.__qrCodeLayerHits = (renderBindings.__qrCodeLayerHits || 0) + 1;
                renderBindings.__qrCodeBounds = boundLayerBounds;
            }
            console.log("[Workshop QR] compositor replacing exact QRCode layer", {
                x: boundLayerBounds.x,
                y: boundLayerBounds.y,
                width: boundLayerBounds.width,
                height: boundLayerBounds.height,
                imageWidth: boundLayerImage.width || boundLayerImage.naturalWidth || 0,
                imageHeight: boundLayerImage.height || boundLayerImage.naturalHeight || 0
            });
            // Draw runtime QR after all regular/text layers so template text cannot scribble over it.
            if (renderBindings) renderBindings.__pendingQRCodeBounds = boundLayerBounds;
            return;
        }

        if (!this.IsArtworkLayer(layer) && layer.kind == "group") {

            if (src_image) {
                var groupBounds = this.GetLayerBounds(layer);
                // Template-owned group images are part of the card design. Do not apply
                // artwork fit/fill rules to them; those rules are only for the user/card
                // artwork slot. Applying contain here can distort the rendered template.
                this.DrawImageInRect(ctx, src_image, groupBounds.x, groupBounds.y, groupBounds.width, groupBounds.height, "stretch");
            }

        } else if (this.IsArtworkLayer(layer)) {

            var boundArtworkImage = this.ResolveArtworkBindingForLayer(layer, artwork_image, renderBindings);

            // DO NOT FALLBACK IN MULTI-ASSET MODE
            if (!boundArtworkImage) {
                return;
            }

            var artworkBounds = this.GetLayerBounds(layer);

            // Generic artwork rule: preserve aspect ratio by default. Identifire
            // and card-import renders can request contain so scanned cards are
            // never non-uniformly scaled or cropped into the artwork slot.
            var artworkFitMode = renderBindings && renderBindings.artworkFitMode ? String(renderBindings.artworkFitMode) : "cover";
            var artworkFillStyle = renderBindings && renderBindings.artworkFillStyle ? String(renderBindings.artworkFillStyle) : "";
            var artworkTargetAspect = renderBindings && (renderBindings.artworkTargetAspect || renderBindings.artworkCanonicalAspect) ? Number(renderBindings.artworkTargetAspect || renderBindings.artworkCanonicalAspect) : 0;
            var artworkAlignX = renderBindings && renderBindings.artworkHorizontalAlign ? String(renderBindings.artworkHorizontalAlign) : "center";
            var artworkAlignY = renderBindings && renderBindings.artworkVerticalAlign ? String(renderBindings.artworkVerticalAlign) : "center";
            this.DrawImageInRect(ctx, boundArtworkImage, artworkBounds.x, artworkBounds.y, artworkBounds.width, artworkBounds.height, artworkFitMode, { fillStyle: artworkFillStyle, targetAspect: artworkTargetAspect, alignX: artworkAlignX, alignY: artworkAlignY, logDraw: !!(renderBindings && renderBindings.identifire === true) });

        } else if (layer.kind == "type") {

            if (this.IsSearchControlLayer && this.IsSearchControlLayer(layer)) {
                try { console.log('[Compositor] skipping search control draw layer', { layer: layerName, index: layer && layer.index }); } catch (_) { }
                return;
            }

            if (this.ShouldSkipTextLayerForRuntimeAsset && this.ShouldSkipTextLayerForRuntimeAsset(layer, renderBindings)) {
                console.log("[Compositor] skipping text layer covered by runtime QRCode", { layer: layerName });
                return;
            }

            if (this.UseBrowserTextRenderer(renderBindings)) {
                this.CollectBrowserTextLayer(layer, renderBindings);
                return;
            }

            var inset = 4;
            var font_size = 18;

            if (layer.font_size != undefined)
                font_size = layer.font_size;
            else if (layer.textStyle != undefined)
                font_size = layer.textStyle.size;

            var lineHeight = font_size + 6;
            var maxWidth = this.GetTextAvailableWidthBeforeRuntimeAsset ? this.GetTextAvailableWidthBeforeRuntimeAsset(layer, font_size, renderBindings, inset) : (layer.right - layer.left);

            ctx.font = String(font_size) + 'px serif';

            var layer_text = this.ResolveTextForLayer ? this.ResolveTextForLayer(layer, renderBindings) : ((layer.text != null) ? String(layer.text) : "");

            if (layer.name.includes("Prompt (textarea)")) {

                const wrappedLines = this.WrapText(ctx, layer_text, maxWidth);
                let currentY = layer.top + lineHeight;

                for (let i = 0; i < wrappedLines.length; i++) {
                    ctx.fillText(wrappedLines[i], inset + layer.left, currentY);
                    currentY += lineHeight;
                }

            } else {

                var fittedFontSize = this.FitFontSizeForSingleLine ? this.FitFontSizeForSingleLine(ctx, layer, layer_text, font_size, renderBindings, inset) : font_size;
                if (fittedFontSize && fittedFontSize !== font_size) {
                    font_size = fittedFontSize;
                    lineHeight = font_size + 6;
                    ctx.font = String(font_size) + 'px serif';
                }

                if (layer.left > this.gCinter.templateCache[this.templateURL].width / 2 - 1 ||
                    (layer.textStyle != undefined && layer.textStyle.alignment == "right")) {
                    ctx.textAlign = 'right';
                    ctx.fillText(layer_text, layer.right - inset, layer.bottom);
                } else {
                    ctx.textAlign = 'left';
                    ctx.fillText(layer_text, inset + layer.left, layer.bottom);
                }
            }

        } else if (layer.kind == "solidcolorfill") {

            if (layer.R != undefined) {
                ctx.fillStyle = "rgb(" +
                    Math.round(layer.R) + "," +
                    Math.round(layer.G) + "," +
                    Math.round(layer.B) + ")";
                var fillBounds = this.GetLayerBounds(layer);
                ctx.fillRect(fillBounds.x, fillBounds.y, fillBounds.width, fillBounds.height);
            }

        } else if (src_image != undefined) {

            var imageBounds = this.GetLayerBounds(layer);
            // Template-owned image layers should render as authored. User/card artwork
            // aspect preservation happens only inside explicit artwork layers.
            this.DrawImageInRect(ctx, src_image, imageBounds.x, imageBounds.y, imageBounds.width, imageBounds.height, "stretch");
        }

        if (layer.layers != undefined && layer.layers.length > 0) {
            for (var i = 0; i < layer.layers.length; i++) {
                this.ProcessLayer(layer.layers[i], artwork_image, ctx, renderBindings);
            }
        }
    },

    /*
    ----------------------------------------------------------------------------
    BeginComposite
    ----------------------------------------------------------------------------
    Prepares the canvas and Babylon DynamicTexture for rendering.
    Handles resizing and texture recreation if dimensions change.
    */
    BeginComposite: function (scene, textureIndex, width, height) {

        this.textureIndex = textureIndex;
        this.scene = scene;

        // Each composite frame owns a fresh completion promise.  GetComposite()
        // waits on this so async text overlay rendering cannot race final JPEG export.
        this.lastTextOverlayPromise = null;
        this._pendingCompositePromise = Promise.resolve(true);

        if (!this.compositingCanvas || !this.scene || !this.scene.materials) return null;

        var material = this.scene.materials[this.textureIndex];
        if (!material) return null;
        try {
            material.backFaceCulling = false;
            material.twoSidedLighting = true;
        } catch (_) { }

        width = Math.max(1, Math.round(Number(width) || 1));
        height = Math.max(1, Math.round(Number(height) || 1));

        var canvasSizeChanged = (this.compositingCanvas.width !== width ||
            this.compositingCanvas.height !== height);

        if (canvasSizeChanged) {
            this.compositingCanvas.width = width;
            this.compositingCanvas.height = height;
        }

        /*
        The compositor owns the Babylon DynamicTexture for the target material.

        IMPORTANT:
        A DynamicTexture does not automatically become a new GPU texture just
        because the source canvas width/height changed. If card mode renders a
        template-sized texture and artwork mode then renders a raw artwork/map
        of a different size, reusing the old DynamicTexture leaves stale pixels
        and causes the previous card/artwork to appear composited with the new
        render. Recreate the DynamicTexture whenever the requested dimensions
        change.
        */
        var needsTexture = !material.albedoTexture || typeof material.albedoTexture.getContext !== "function";
        if (!needsTexture && material.albedoTexture && typeof material.albedoTexture.getSize === "function") {
            try {
                var currentSize = material.albedoTexture.getSize();
                needsTexture = !currentSize || currentSize.width !== width || currentSize.height !== height;
            } catch (_) {
                needsTexture = canvasSizeChanged;
            }
        }

        if (needsTexture) {
            if (material.albedoTexture && typeof material.albedoTexture.dispose === "function") {
                material.albedoTexture.dispose();
            }

            material.albedoTexture = new BABYLON.DynamicTexture(
                "dynamicTexture",
                this.compositingCanvas,
                this.scene,
                false,
                BABYLON.Texture.TRILINEAR_SAMPLINGMODE,
                BABYLON.Engine.TEXTUREFORMAT_RGBA,
                true
            );
        }

        try {
            material.albedoTexture.uScale = 1;
            material.albedoTexture.vScale = 1;
            material.albedoTexture.uOffset = 0;
            material.albedoTexture.vOffset = 0;
            material.albedoTexture.wrapU = BABYLON.Texture.CLAMP_ADDRESSMODE;
            material.albedoTexture.wrapV = BABYLON.Texture.CLAMP_ADDRESSMODE;
        } catch (_) { }

        const ctx = material.albedoTexture.getContext();

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.setTransform(1, 0, 0, -1, 0, this.compositingCanvas.height);
        ctx.fillStyle = 'black';
        ctx.fillRect(0, 0, width, height);

        return ctx;
    },

    /*
    ----------------------------------------------------------------------------
    EndComposite
    ----------------------------------------------------------------------------
    Restores the canvas transform after compositing.
    */
    EndComposite: function (ctx) {
        if (!ctx) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    },

    /*
    ----------------------------------------------------------------------------
    UpdateTexture
    ----------------------------------------------------------------------------
    Uploads the composited canvas to the Babylon GPU texture.
    */
    UpdateTexture: function (textureIndex) {
        if (!this.scene || !this.scene.materials) return;
        this.textureIndex = textureIndex;
        this.scene.materials[this.textureIndex].albedoTexture.update();
    },

    /*
    ----------------------------------------------------------------------------
    DrawImageToTexture
    ----------------------------------------------------------------------------
    Draws a single image into a Babylon DynamicTexture.

    options:
        width / height     explicit output texture size
        fit                stretch | contain | cover
        background         fill color before drawing, defaults to black
    */
    DrawImageToTexture: function (scene, textureIndex, image, options) {
        if (!image) return;

        var opts = options || {};
        var imageSize = this.GetImageSize(image);
        var width = Math.max(1, Math.round(Number(opts.width || imageSize.width || 1)));
        var height = Math.max(1, Math.round(Number(opts.height || imageSize.height || 1)));
        var fitMode = String(opts.fit || opts.mode || "cover").toLowerCase();
        if (fitMode !== "cover" && fitMode !== "contain" && fitMode !== "stretch") fitMode = "cover";

        this.scene = scene;
        const ctx = this.BeginComposite(this.scene, textureIndex, width, height);
        if (!ctx) return;

        if (opts.background) {
            ctx.fillStyle = String(opts.background);
            ctx.fillRect(0, 0, width, height);
        }

        this.DrawImageInRect(ctx, image, 0, 0, width, height, fitMode, {
            flipX: opts.flipX === true,
            flipY: opts.flipY === true,
            rotate180: opts.rotate180 === true
        });

        this.EndComposite(ctx);
        this.UpdateTexture(textureIndex);
    },




    /*
    ----------------------------------------------------------------------------
    DownloadTemplate
    ----------------------------------------------------------------------------
    Loads a template definition, normalizes it into the viewer-facing schema,
    preloads all referenced layer images, optionally loads the artwork image,
    and returns control through the supplied callback.

    Execution flow:
        1. Ensure the template cache exists.
        2. If the template is already cached, normalize the cached version and
           continue directly to finalization.
        3. Otherwise download the template JSON as text.
        4. Safely parse and normalize the template.
        5. Preload all layer images into layer._imageEl.
        6. Load the artwork image.
        7. Invoke callback(artImg).

    The callback is invoked even if the artwork image fails to load. This keeps
    template loading and artwork availability as separate concerns.

    Cache contract:
        cinter.templateCache[card_url] -> normalized template object
    */

    DownloadTemplate: function (cinter, card_url, artworkURL, callback) {
        const self = this;
        const templateSource = this.ResolveTemplateSource(card_url);
        const cacheKey = templateSource ? templateSource.cacheKey : card_url;
        const remoteUrl = templateSource ? templateSource.remoteUrl : card_url;
        const isTemplateCardSource = String(cacheKey || card_url || "").indexOf("template-card://") === 0;

        /*
        Ensure the template cache exists before any cache lookup or write.
        */
        cinter.templateCache = cinter.templateCache || {};

        if (templateSource && templateSource.svgSource) {
            // The authored SVG is the render definition. Panel JSON is not a layer layout.
            self.ComposeSVG(templateSource.svgSource);
            cinter.templateCache[cacheKey] = { svgSource: templateSource.svgSource };
            return self.LoadImageElement(artworkURL, callback);
        }

        if (remoteUrl && /\.svg(?:[?#]|$)/i.test(remoteUrl)) {
            return cinter.DownloadItem(remoteUrl, remoteUrl, "text", (source) => {
                // Validate before caching; SVG templates never enter JSON normalization.
                self.ComposeSVG(source);
                cinter.templateCache[cacheKey] = { svgSource: source };
                self.LoadImageElement(artworkURL, callback);
            });
        }


        /*
        Template-card bundles are live authoring artifacts.  Do not trust an old
        normalized template cached under template-card://NAME, because PSD edits
        can change text bounds/alignment while the URL stays identical.
        Legacy URL templates may still use the cache below.
        */
        if (isTemplateCardSource && cacheKey && cinter.templateCache[cacheKey]) {
            delete cinter.templateCache[cacheKey];
        }

        /*
        Safely parses a template JSON payload.

        Returns null when:
            - the payload is missing
            - the payload is not a string
            - the payload is empty after trimming
            - the payload is the literal string "null" or "undefined"
            - JSON.parse throws

        Parse failure is treated as recoverable. The caller falls back to an
        empty template structure rather than throwing.
        */
        function safeJSONParse(txt, url) {
            if (!txt || typeof txt !== "string") return null;
            const t = txt.trim();
            if (!t || t === "null" || t === "undefined") return null;
            try { return JSON.parse(t); }
            catch (e) {
                console.warn("[Template] JSON parse failed:", url, e);
                return null;
            }
        }

        /*
        Converts a template object into the structure expected by the viewer.

        Normalization responsibilities:
            - adapt newer template schema into viewer schema when supported
            - ensure template.layers exists and contains only object entries
            - infer width/height from document bounds when explicit dimensions
              are missing

        The return value is either a normalized template object or null.
        */
        function cleanViewKey(value) {
            return String(value || "")
                .replace(/\s*\[[^\]]*\]\s*/g, " ")
                .replace(/\s*\([^)]*\)\s*/g, " ")
                .replace(/\s+/g, " ")
                .trim()
                .toLowerCase();
        }
        function isHiddenTemplateNode(node, key) {
            if (!node && !key) return false;
            if (node && (node.hidden === true || node.render === false || node.renderable === false || node.visible === false || node.visibility === false)) return true;
            var name = String((node && (node.name || node.title || node.id || node.key)) || key || "").toLowerCase();
            return name.indexOf("(hidden)") >= 0 || name.indexOf("[hidden]") >= 0 ||
                name.indexOf("(no-render)") >= 0 || name.indexOf("[no-render]") >= 0;
        }
        function findViewKey(items, wanted) {
            if (!items || !wanted) return null;
            if (items[wanted] && !isHiddenTemplateNode(items[wanted], wanted)) return wanted;

            var lower = String(wanted).toLowerCase();
            var cleanWanted = cleanViewKey(wanted);
            var keys = Object.keys(items);
            for (var i = 0; i < keys.length; i++) {
                if (isHiddenTemplateNode(items[keys[i]], keys[i])) continue;
                if (String(keys[i]).toLowerCase() === lower || cleanViewKey(keys[i]) === cleanWanted) {
                    return keys[i];
                }
            }
            return null;
        }
        function firstRenderableViewKey(items, order) {
            var keys = Array.isArray(order) ? order.slice() : Object.keys(items || {});
            for (var i = 0; i < keys.length; i++) {
                var key = keys[i];
                if (!key || !items || !items[key]) continue;
                if (isHiddenTemplateNode(items[key], key)) continue;
                return key;
            }
            return null;
        }
        function normalizeCinterTemplateForViewer(tpl, preferredViewKey) {
            if (!tpl || typeof tpl !== "object") return tpl;

            const out = tpl;
            const order = out.views && out.views.order;
            const items = out.views && out.views.items;

            /*
            Generic compositor contract: when a caller supplies template.layers,
            those layers are already the renderable tree.  Automation-specific
            template-card hydration normalizes views/shared into template.layers
            before registration instead of making every compositor caller reinterpret
            template-card view data.
            */
            if (Array.isArray(out.layers) && out.layers.length > 0) return out;

            let viewKey = null;

            viewKey =
                findViewKey(items, preferredViewKey) ||
                findViewKey(items, "Front") ||
                firstRenderableViewKey(items, order);

            const viewNode = (items && viewKey && items[viewKey]) ? items[viewKey] : null;
            const sharedNode = out.shared || null;

            let layers = [];

            /*
            Render order is bottom-to-top.

            View-specific layers are the card face/content for the selected view.
            Shared layers are template chrome/text overlays that must sit above the
            view background/artwork in generated template cards. This keeps shared
            title/number/footer text from being buried by view artwork/background
            groups while leaving the compositor generic and template-driven.
            */
            if (viewNode && Array.isArray(viewNode.layers)) layers = layers.concat(viewNode.layers);
            if (sharedNode && Array.isArray(sharedNode.layers)) layers = layers.concat(sharedNode.layers);

            if (layers.length > 0) {
                out.layers = layers;
            } else if (!Array.isArray(out.layers)) {
                out.layers = [];
            }

            if (out.document) {
                out.width = out.document.right - out.document.left;
                out.height = out.document.bottom - out.document.top;
            } else {
                out.width = out.width || (viewNode && viewNode.right != null ? (viewNode.right - viewNode.left) : out.width);
                out.height = out.height || (viewNode && viewNode.bottom != null ? (viewNode.bottom - viewNode.top) : out.height);
            }
            out._selectedView = viewKey;

            return out;
        }

        function normalizeTemplate(template) {
            if (!template || typeof template !== "object") return null;

            /*
            Convert newer schema into the older viewer-compatible schema that
            uses layers/width/height. Failure is ignored so partially compatible
            templates can still proceed.
            */
            try { template = normalizeCinterTemplateForViewer(template, "front"); } catch (_) { }

            /*
            Ensure a valid layer array exists even when the source template does
            not provide one.
            */
            if (!Array.isArray(template.layers)) template.layers = [];
            template.layers = template.layers.filter(l => l && typeof l === "object");

            /*
            Derive width and height from document bounds when dimensions are not
            explicitly stored on the template.
            */
            if ((template.width == null || template.height == null) && template.document) {
                template.width = template.width ?? (template.document.right - template.document.left);
                template.height = template.height ?? (template.document.bottom - template.document.top);
            }

            return template;
        }

        /*
        Recursively preloads all image-bearing layers and stores the resolved
        HTMLImageElement on layer._imageEl.

        The compositor relies on this preload step so ProcessLayer can render
        synchronously without needing to fetch assets mid-draw.
        */
        function preloadLayerImages(template, assetMap, done) {
            const roots = Array.isArray(template.layers) ? template.layers : [];
            let pending = 0;
            let finished = false;

            /*
            Ensures the completion callback is fired exactly once.
            */
            function finish() {
                if (finished) return;
                finished = true;
                done();
            }


            function getTemplateDir(url) {
                // returns ".../<template>/" from ".../<template>.json"
                return String(url || "").replace(/[^\/]*$/, "");
            }

            function joinUrl(dir, rel) {
                // rel should NOT start with "/"
                return dir.replace(/\/+$/, "") + "/" + String(rel || "").replace(/^\/+/, "");
            }

            /*
            Recursively visits each layer node.
 
            Image detection checks all supported image-bearing fields, including
            group-level flattened images.
            */
            function visit(layer) {
                if (!layer) return;
                if (isHiddenTemplateNode(layer)) return;

                /*
                Detect an image URL on any supported layer field.
                */
                const rawUrl =
                    (typeof layer.image === "string" && layer.image) ||
                    (typeof layer.img === "string" && layer.img) ||
                    (typeof layer.composite_image === "string" && layer.composite_image);

                if (rawUrl) {
                    let rel = rawUrl;

                    /*
                    Flattened export images are resolved under the layers/
                    directory when the value is only a bare filename.
                    */
                    if (layer.composite_image && rel && !rel.includes("/") && !rel.startsWith("http") && !rel.startsWith("data:") && !rel.startsWith("blob:")) {
                        rel = "layers/" + rel;
                    }

                    /*
                    Resolve the final image URL. Absolute/data/blob/http URLs are
                    used directly. Other paths are resolved relative to the
                    template directory.
                    */
                    const embeddedUrl = self.ResolveEmbeddedAssetUrl(rel, assetMap);
                    const imgUrl =
                        embeddedUrl ||
                        (rel.startsWith("blob:") ||
                            rel.startsWith("data:") ||
                            rel.startsWith("http") ||
                            rel.startsWith("/")
                            ? rel
                            : joinUrl(getTemplateDir(remoteUrl), rel));

                    pending++;
                    self.LoadImageElement(imgUrl, (imgEl) => {
                        /*
                        Store the decoded image element directly on the layer so
                        later rendering can access it without further lookup.
                        */
                        if (imgEl) layer._imageEl = imgEl;

                        pending--;
                        if (pending === 0) finish();
                    });
                }

                /*
                Recurse into child layers so nested images are also preloaded.
                */
                if (Array.isArray(layer.layers)) {
                    for (let i = 0; i < layer.layers.length; i++) visit(layer.layers[i]);
                }
            }

            for (let i = 0; i < roots.length; i++) visit(roots[i]);

            /*
            Complete immediately when the template contains no preloadable images.
            */
            if (pending === 0) finish();
        }

        /*
        Finalization step:
            - load the artwork image
            - preload template layer images
            - invoke the caller callback
 
        The callback executes even when the artwork image is null so the caller
        can decide how to handle missing artwork independently of template load.
        */
        function finalize(template, assetMap) {
            self.LoadImageElement(artworkURL, (artImg) => {
                // even if artImg is null, we still callback so caller can handle it
                preloadLayerImages(template, assetMap || {}, () => {
                    callback(artImg);
                });
            });
        }

        /*
        Cached path:
        Normalize the cached template again to guarantee the viewer-facing
        structure is still valid, then proceed directly to finalization.
        */
        if (!isTemplateCardSource && cacheKey && cinter.templateCache[cacheKey]) {
            if (cinter.templateCache[cacheKey].svgSource) return self.LoadImageElement(artworkURL, callback);
            const cached = normalizeTemplate(cinter.templateCache[cacheKey]) || { layers: [] };
            cinter.templateCache[cacheKey] = cached;
            return finalize(cached, cached.__embeddedAssetMap || {});
        }

        if (templateSource && templateSource.package) {
            const packageTemplate = normalizeTemplate(this.ResolveTemplateFromPackageSource(templateSource)) || null;
            if (packageTemplate) {
                packageTemplate.__embeddedAssetMap = templateSource.assets || {};
                packageTemplate.__cardPackage = templateSource.package;
                cinter.templateCache[cacheKey] = packageTemplate;
                return finalize(packageTemplate, packageTemplate.__embeddedAssetMap);
            }
        }

        if (templateSource && templateSource.template) {
            const embeddedTemplate = normalizeTemplate(templateSource.template) || { layers: [] };
            embeddedTemplate.__embeddedAssetMap = templateSource.assets || {};
            embeddedTemplate.__cardPackage = templateSource.package || null;
            cinter.templateCache[cacheKey] = embeddedTemplate;
            return finalize(embeddedTemplate, embeddedTemplate.__embeddedAssetMap);
        }

        /*
        Runtime template-card sources are required to be self-contained.
        If there is no remote URL, fail cleanly with an empty template instead of
        attempting to fetch template assets from old generated folders.
        */
        if (!remoteUrl) {
            console.error("[Compositor] template-card bundle missing or not ready", cacheKey);

            // Do NOT cache { layers: [] } for template-card sources.
            // That causes later card renders to fall back to artwork-only.
            if (cacheKey && cinter.templateCache && cinter.templateCache[cacheKey]) {
                delete cinter.templateCache[cacheKey];
            }

            if (callback) callback(null);
            return;
        }
        /*
        Legacy URL path. This should only be used for explicit non-template-card
        callers; template-card:// sources must resolve from registered bundles.
        */
        cinter.DownloadItem(remoteUrl, remoteUrl, "text", (jsonText) => {
            const parsed = safeJSONParse(jsonText, remoteUrl);
            const template = normalizeTemplate(parsed) || { layers: [] };
            template.__embeddedAssetMap = {};
            cinter.templateCache[cacheKey] = template;
            finalize(template, template.__embeddedAssetMap);
        });
    },

    /*
    ----------------------------------------------------------------------------
    DownloadImageFailed
    ----------------------------------------------------------------------------
    Retries an image download after a short delay.
 
    The retry delay is intentionally small. This method acts as a lightweight
    recovery path for transient failures in DownloadImage.
    */
    DownloadImageFailed: function (url, callback) {
        var self = this
        setTimeout(function () {
            self.DownloadImage(url, callback)
        }, 20)
    },

    /*
    ----------------------------------------------------------------------------
    DownloadImage
    ----------------------------------------------------------------------------
    Downloads an image as raw bytes and converts it into a data URL.
 
    This path exists for compatibility with callers that expect a base64-backed
    data URL rather than an HTMLImageElement.
 
    Execution flow:
        1. Download image bytes as arraybuffer.
        2. Convert to Uint8Array.
        3. Infer MIME type from the URL extension.
        4. Convert bytes to base64 in chunks.
        5. Build data URL and invoke callback.
 
    Failure handling:
        - conversion/build failures retry via DownloadImageFailed(...)
        - outer download failures retry via DownloadImageFailed(...)
    */
    DownloadImage: function (url, callback) {
        try {
            const self = this;
            this.gCinter.DownloadItem(url, null, "arraybuffer", (imgBytes) => {
                try {
                    /*
                    Normalize the response into a Uint8Array regardless of
                    whether the caller returned ArrayBuffer or Uint8Array.
                    */
                    const u8 = (imgBytes instanceof Uint8Array) ? imgBytes : new Uint8Array(imgBytes);

                    /*
                    Infer MIME type from file extension. JPEG is the default
                    fallback when the extension is not recognized.
                    */
                    const lower = String(url).split("?")[0].toLowerCase();
                    let mime = "image/jpeg";
                    if (lower.endsWith(".png")) mime = "image/png";
                    else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) mime = "image/jpeg";
                    else if (lower.endsWith(".webp")) mime = "image/webp";
                    else if (lower.endsWith(".gif")) mime = "image/gif";

                    /*
                    Convert bytes to a base64-safe binary string in chunks to
                    avoid large apply(...) argument lists.
                    */
                    let binary = "";
                    const chunk = 0x8000;
                    for (let i = 0; i < u8.length; i += chunk) {
                        binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
                    }

                    /*
                    Build the final data URL and return it to the caller.
                    */
                    const b64 = btoa(binary);
                    const dataUrl = `data:${mime};base64,${b64}`;

                    callback(dataUrl);
                } catch (e) {
                    console.error("Error building data URL:", e);
                    self.DownloadImageFailed(url, callback);
                }
            });
        } catch (e) {
            console.error("DownloadImage error:", e);
            this.DownloadImageFailed(url, callback);
        }
    },

    /*
    ----------------------------------------------------------------------------
    DrawImageToTexture
    ----------------------------------------------------------------------------
    Draws a single image directly into the target Babylon texture.
 
    This path is used when no layer-based composition is needed or when the
    template contains no composite layers and artwork should be shown directly.
    */
    DrawImageToTexture: function (scene, textureIndex, image) {
        if (image) {
            this.scene = scene

            /*
            Prepare the compositing surface using the image dimensions so the
            final texture exactly matches the source image size.
            */
            const ctx = this.BeginComposite(this.scene, textureIndex, image.width, image.height)

            if (!ctx) {
                return
            }

            /*
            Draw the full image onto the compositing surface, restore the canvas
            state, and upload the result to the GPU texture.
            */
            ctx.drawImage(image, 0, 0, image.width, image.height);
            this.EndComposite(ctx)
            this.UpdateTexture(textureIndex)
        }
    },

    /*
    ----------------------------------------------------------------------------
    DrawCardToTexture
    ----------------------------------------------------------------------------
    Renders a full template-driven composite into the target Babylon texture.
 
    Requirements:
        - gCinter.templateCache must already exist
        - composite_json_url must identify a cached template
        - template images should already be preloaded into layer._imageEl
 
    Execution flow:
        1. Validate compositor and template inputs.
        2. Look up the template in the cache.
        3. If the template has no layers, fall back to artwork-only rendering.
        4. Normalize width/height from document bounds if necessary.
        5. Begin the composite frame.
        6. Process each root layer in order.
        7. End the composite frame.
        8. Upload the final result to the GPU texture.
    */
    DrawCardToTexture: function (scene, textureIndex, composite_json_url, artwork_image, renderBindings) {
        if (!this.gCinter || !this.gCinter.templateCache) return;
        if (!composite_json_url) return;

        const templateSource = this.ResolveTemplateSource(composite_json_url);
        const cacheKey = templateSource ? templateSource.cacheKey : composite_json_url;

        /*
        Store the active render target state so helper methods can access the
        current scene, texture index, and template identity.
        */
        this.scene = scene
        this.textureIndex = textureIndex
        this.templateURL = cacheKey

        /*
        Look up the normalized template from the cache. Rendering cannot proceed
        until the template has been downloaded and prepared.
        */
        var template = this.gCinter.templateCache[this.templateURL];
        if (!template) return;
        if (template.svgSource) {
            const values = Object.assign({}, renderBindings || {});
            // SVG images decoded in an <img> cannot dereference a separate blob/http
            // URL from the SVG document. Embed the actual pixels before decoding.
            if (artwork_image) {
                const canvas = document.createElement("canvas");
                canvas.width = artwork_image.naturalWidth || artwork_image.width;
                canvas.height = artwork_image.naturalHeight || artwork_image.height;
                if (!canvas.width || !canvas.height) throw new Error("Invalid Card artwork dimensions");
                canvas.getContext("2d").drawImage(artwork_image, 0, 0);
                values.primaryArtwork = canvas.toDataURL("image/png");
            }
            const root = this.ComposeSVG(template.svgSource, values, values.view || "Front");
            this.svgComposite = root;
            this.svgRasterCanvas = null;
            const url = URL.createObjectURL(this.GetSVGComposite());
            const image = new Image();
            const pending = new Promise((resolve, reject) => {
                image.onload = () => {
                    try {
                        if (this.svgComposite === root) {
                            const raster = document.createElement("canvas");
                            raster.width = image.naturalWidth || image.width;
                            raster.height = image.naturalHeight || image.height;
                            raster.getContext("2d").drawImage(image, 0, 0);
                            this.DrawImageToTexture(scene, textureIndex, image, { fit: "stretch" });
                            this.svgRasterCanvas = raster;
                        }
                        resolve(true);
                    } catch (error) {
                        reject(error);
                    } finally {
                        URL.revokeObjectURL(url);
                    }
                };
                image.onerror = () => {
                    URL.revokeObjectURL(url);
                    reject(new Error("Cannot decode SVG Card: " + cacheKey));
                };
                image.src = url;
            });
            this._pendingCompositePromise = pending;
            this.lastTextOverlayPromise = null;
            return pending;
        }
        this.svgComposite = null;
        template = this.CloneTemplateWithoutSearchControlLayers ? this.CloneTemplateWithoutSearchControlLayers(template) : template;
        template = this.ApplyRuntimeTextRows ? this.ApplyRuntimeTextRows(template, renderBindings) : template;

        /*
        Fallback path:
        When no valid composite layers exist, draw the artwork directly so the
        material still receives a visible texture.
        */
        if (!Array.isArray(template.layers) || template.layers.length === 0) {
            console.error("[Compositor] no render layers for card template", {
                composite_json_url,
                cacheKey: this.templateURL,
                template
            });
            return;
        }

        /*
        Support both legacy templates with explicit width/height and newer
        templates that only expose document bounds.
        */
        if (template.document && template.width == null && template.height == null) {
            template.width = template.document.right - template.document.left;
            template.height = template.document.bottom - template.document.top;
        }

        /*
        Prepare the compositing surface for the template dimensions.
        */
        const ctx = this.BeginComposite(scene, textureIndex, template.width, template.height);
        if (!ctx) {
            return
        }

        /*
        Render root layers in order. Each layer may recursively render its own
        child layers through ProcessLayer(...).
        */
        var activeRenderBindings = renderBindings || null;
        if (activeRenderBindings) activeRenderBindings.__compositorContext = ctx;
        var textRendererStatus = this.GetBrowserTextRendererStatus(activeRenderBindings);
        this.LogTextRendererStatus(textRendererStatus, {
            templateURL: this.templateURL,
            templateWidth: template.width,
            templateHeight: template.height
        });

        if (textRendererStatus.use) {
            activeRenderBindings = activeRenderBindings || {};
            activeRenderBindings.__browserTextLayers = [];
        } else if (textRendererStatus.requested && !textRendererStatus.use) {
            console.warn("[TextRenderer] requested but not available; legacy canvas text will be used", textRendererStatus);
        }

        if (activeRenderBindings && activeRenderBindings.assetMap && activeRenderBindings.assetMap.QRCode) {
            activeRenderBindings.__qrCodeLayerHits = 0;
            console.log("[Workshop QR] compositor received QRCode binding");
        }

        for (var layer_index = 0; layer_index < template.layers.length; layer_index++) {
            this.ProcessLayer(template.layers[layer_index], artwork_image, ctx, activeRenderBindings);
        }

        if (activeRenderBindings && activeRenderBindings.assetMap && activeRenderBindings.assetMap.QRCode && !activeRenderBindings.__qrCodeLayerHits) {
            console.warn("[Workshop QR] no exact template layer named QRCode was rendered");
        }

        /*
        Let the optional browser-backed text renderer draw type layers as one
        transparent overlay. The old per-layer canvas text renderer remains above
        and is used whenever the flag is disabled or the overlay renderer is not
        loaded.
        */
        var finalTextRendererStatus = this.GetBrowserTextRendererStatus(activeRenderBindings);
        if (finalTextRendererStatus.use) {
            var globalObj = (function () { return this; }).call();
            var renderer = globalObj.CinterTextRenderer;
            var collectedTextLayers = activeRenderBindings && Array.isArray(activeRenderBindings.__browserTextLayers)
                ? activeRenderBindings.__browserTextLayers
                : [];

            console.info("[TextRenderer] compositor handoff", {
                textLayerCount: collectedTextLayers.length,
                templateURL: this.templateURL,
                canvasWidth: this.compositingCanvas && this.compositingCanvas.width,
                canvasHeight: this.compositingCanvas && this.compositingCanvas.height
            });
            try {
                var handoffMetadata = activeRenderBindings && activeRenderBindings.metadata ? activeRenderBindings.metadata : {};
                console.info("[Compositor] model/style layer input", {
                    model: handoffMetadata.model_name || handoffMetadata.sd_model_name || handoffMetadata.model_id || "",
                    style: handoffMetadata.style_name || handoffMetadata.style_lora_name || handoffMetadata.style_preset || ""
                });
            } catch (_) { }

            var self = this;
            var textRendererTemplate = template;
            var textOverlayPromise = renderer.RenderTextOverlayToCanvas({
                cinter: this.gCinter,
                template: textRendererTemplate,
                templateURL: this.templateURL,
                canvas: this.compositingCanvas,
                context: ctx,
                renderBindings: activeRenderBindings,
                textLayers: collectedTextLayers
            }).then(function () {
                console.info("[TextRenderer] compositor overlay complete; updating texture", {
                    textLayerCount: collectedTextLayers.length,
                    templateURL: self.templateURL
                });
                self.DrawRuntimeAssetOverlays(ctx, activeRenderBindings);
                self.EndComposite(ctx);
                self.UpdateTexture(textureIndex);
            }).catch(function (e) {
                console.error("[TextRenderer] browser text overlay failed; updating texture without text overlay", {
                    error: e,
                    message: e && e.message,
                    stack: e && e.stack,
                    textLayerCount: collectedTextLayers.length,
                    templateURL: self.templateURL
                });
                self.DrawRuntimeAssetOverlays(ctx, activeRenderBindings);
                self.EndComposite(ctx);
                self.UpdateTexture(textureIndex);
            });

            this.lastTextOverlayPromise = textOverlayPromise;
            this._pendingCompositePromise = textOverlayPromise;
            if (activeRenderBindings) activeRenderBindings.textOverlayPromise = textOverlayPromise;
            return;
        }

        /*
        Restore the canvas state and push the completed composite into the
        Babylon texture.
        */
        this.DrawRuntimeAssetOverlays(ctx, activeRenderBindings);
        this.EndComposite(ctx);
        this.UpdateTexture(textureIndex);
        this._pendingCompositePromise = Promise.resolve(true);
        this.lastTextOverlayPromise = this._pendingCompositePromise;
    }

}
