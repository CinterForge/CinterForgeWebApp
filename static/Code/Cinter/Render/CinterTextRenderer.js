/*
===============================================================================
CinterTextRenderer
===============================================================================

Browser-assisted text renderer for CinterForge cards.

Scope:
    - Text only.
    - CinterForge-generated DOM only.
    - No arbitrary user HTML.
    - No external stylesheets, scripts, remote images, iframes, object/embed, etc.

Important implementation note:
    The renderer uses the browser/DOM to resolve layout boxes, flex rows, and
    CSS sizing, but it does NOT rasterize DOM through SVG foreignObject. That
    path taints the canvas in Chromium/WebGL upload paths and prevents Babylon
    DynamicTexture update. Final pixels are drawn with Canvas 2D text APIs.

===============================================================================
*/

(function () {
    var global = (function () { return this; }).call();

    function logInfo() { try { console.info.apply(console, arguments); } catch (_) { } }
    function logWarn() { try { console.warn.apply(console, arguments); } catch (_) { } }
    function logError() { try { console.error.apply(console, arguments); } catch (_) { } }

    function toNumber(value, fallback) {
        var n = Number(value);
        return isFinite(n) ? n : fallback;
    }

    function cleanLayerName(name) {
        return String(name || "").replace(/\s*\[[^\]]*\]\s*/g, " ").replace(/\s+/g, " ").trim();
    }

    function parseHints(node) {
        var out = { tokens: {}, attrs: {} };

        function addPart(part) {
            part = String(part || "").trim();
            if (!part) return;
            var eq = part.indexOf("=");
            if (eq > 0) {
                var key = part.substring(0, eq).trim();
                var value = part.substring(eq + 1).trim();
                if (key) out.attrs[key] = value;
                return;
            }
            out.tokens[part] = true;
        }

        function addHintBody(body) {
            var parts = String(body || "").split(/\s+/).filter(Boolean);
            for (var j = 0; j < parts.length; j++) addPart(parts[j]);
        }

        function addText(text) {
            text = String(text || "");
            if (!text) return;

            // Preferred syntax: Layer Name [cf-row gap=8]
            var bracketMatches = text.match(/\[([^\]]+)\]/g) || [];
            for (var i = 0; i < bracketMatches.length; i++) {
                addHintBody(bracketMatches[i].replace(/^\[/, "").replace(/\]$/, ""));
            }

            // Backward/practical Photoshop syntax: Layer Name (open cf-row gap=8)
            // Only consume cf-* tokens, open/closed row mode, and known key=value
            // layout attrs from parens/full name. This avoids treating existing
            // role text like (display) or (text) as layout hints.
            var tokenMatches = text.match(/(?:^|[\s\(\[])(cf-[A-Za-z0-9_-]+|open|closed|(?:gap|pad|bind)=[^\s\)\]]+)/g) || [];
            for (var k = 0; k < tokenMatches.length; k++) {
                addPart(tokenMatches[k].replace(/^[\s\(\[]+/, ""));
            }
        }

        addText(node && node.name);
        addText(node && node.layoutClass);
        addText(node && node.className);
        addText(node && node.class);

        var layout = node && node.layout;
        if (layout && typeof layout === "object") {
            if (layout.display === "row") out.tokens["cf-row"] = true;
            if (layout.display === "column") out.tokens["cf-column"] = true;
            if (layout.grow || layout.flex) out.tokens["cf-grow"] = true;
            if (layout.fixed) out.tokens["cf-fixed"] = true;
            if (layout.overflow === "ellipsis") out.tokens["cf-ellipsis"] = true;
            if (layout.wrap === true) out.tokens["cf-wrap"] = true;
            if (layout.clamp === true || layout.overflow === "clamp") out.tokens["cf-clamp"] = true;
            if (layout.align) out.tokens["cf-" + String(layout.align)] = true;
            if (layout.gap != null) out.attrs.gap = String(layout.gap);
            if (layout.pad != null || layout.padding != null) out.attrs.pad = String(layout.pad != null ? layout.pad : layout.padding);
            if (layout.binding) out.attrs.bind = String(layout.binding);
        }

        if (node && node.binding) out.attrs.bind = String(node.binding);
        if (node && node.bind) out.attrs.bind = String(node.bind);
        return out;
    }

    function hasHint(hints, name) {
        return !!(hints && hints.tokens && hints.tokens[name]);
    }

    function isRenderHiddenNode(node) {
        if (!node) return false;

        /*
        Keep this in lockstep with CinterCompositor.IsHiddenLayer.  Some PSD
        exports mark metadata-bound select/display text layers as
        render/renderable=false so they do not appear as editable UI chrome, but
        those same type layers are still the visible card-face fields during
        template rendering.  Explicit hidden/no-render naming and visible=false
        remain hard hides.
        */
        var isTypeLayer = String(node.kind || "").toLowerCase() === "type";
        if (node.hidden === true) return true;
        if (!isTypeLayer && (node.render === false || node.renderable === false)) return true;
        if (node.visible === false || node.visibility === false) return true;

        var name = String(node.name || node.title || node.id || node.key || "").toLowerCase();
        return name.indexOf("(hidden)") >= 0 || name.indexOf("[hidden]") >= 0 ||
            name.indexOf("(no-render)") >= 0 || name.indexOf("[no-render]") >= 0;
    }

    function getBounds(node, includeChildren) {
        node = node || {};
        var left = toNumber(node.left, 0);
        var top = toNumber(node.top, 0);
        var right = node.right != null ? toNumber(node.right, left) : left;
        var bottom = node.bottom != null ? toNumber(node.bottom, top) : top;
        var width = right - left;
        var height = bottom - top;

        if (width > 0 && height > 0) {
            return { x: left, y: top, width: width, height: height, left: left, top: top, right: right, bottom: bottom };
        }

        if (!includeChildren || !Array.isArray(node.layers)) {
            return { x: left, y: top, width: Math.max(0, width), height: Math.max(0, height), left: left, top: top, right: right, bottom: bottom };
        }

        var found = false;
        var minX = Infinity;
        var minY = Infinity;
        var maxX = -Infinity;
        var maxY = -Infinity;

        function visit(child) {
            if (!child || isRenderHiddenNode(child)) return;
            var b = getBounds(child, false);
            if (b.width > 0 && b.height > 0) {
                found = true;
                minX = Math.min(minX, b.x);
                minY = Math.min(minY, b.y);
                maxX = Math.max(maxX, b.x + b.width);
                maxY = Math.max(maxY, b.y + b.height);
            }
            if (Array.isArray(child.layers)) {
                for (var i = 0; i < child.layers.length; i++) visit(child.layers[i]);
            }
        }

        for (var i = 0; i < node.layers.length; i++) visit(node.layers[i]);
        if (!found) return { x: left, y: top, width: 0, height: 0, left: left, top: top, right: left, bottom: top };
        return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY), left: minX, top: minY, right: maxX, bottom: maxY };
    }

    function appendPx(style, prop, value) {
        style[prop] = Math.round(toNumber(value, 0)) + "px";
    }

    function cssColorFromLayer(layer) {
        var ts = layer && layer.textStyle;
        var c = layer && (layer.color || layer.fill || layer.fillStyle || layer.fillColor) ||
            (ts && (ts.color || ts.fill || ts.fillStyle || ts.fillColor));
        if (typeof c === "string" && c) return c;

        var r = null, g = null, b = null, a = null;

        function pickObjectColor(obj) {
            if (!obj || typeof obj !== "object") return false;
            if (Array.isArray(obj)) {
                // Photoshop/psd-tools style FillColor.Values is often [alpha, r, g, b].
                if (obj.length >= 4) {
                    a = obj[0]; r = obj[1]; g = obj[2]; b = obj[3];
                    return true;
                }
                if (obj.length >= 3) {
                    r = obj[0]; g = obj[1]; b = obj[2];
                    return true;
                }
                return false;
            }
            if (obj.Values && pickObjectColor(obj.Values)) return true;
            if (obj.values && pickObjectColor(obj.values)) return true;
            r = obj.r != null ? obj.r : (obj.R != null ? obj.R : (obj.Rd != null ? obj.Rd : obj["Rd  "]));
            g = obj.g != null ? obj.g : (obj.G != null ? obj.G : (obj.Gr != null ? obj.Gr : obj["Grn "]));
            b = obj.b != null ? obj.b : (obj.B != null ? obj.B : (obj.Bl != null ? obj.Bl : obj["Bl  "]));
            a = obj.a != null ? obj.a : (obj.A != null ? obj.A : a);
            return r != null && g != null && b != null;
        }

        pickObjectColor(c);

        if ((r == null || g == null || b == null) && ts && ts.FillColor) pickObjectColor(ts.FillColor);
        if ((r == null || g == null || b == null) && ts && ts.fillColor) pickObjectColor(ts.fillColor);

        if ((r == null || g == null || b == null) && layer && layer.R != null && layer.G != null && layer.B != null) {
            r = layer.R; g = layer.G; b = layer.B;
        }

        if (r != null && g != null && b != null) {
            r = toNumber(r, 0); g = toNumber(g, 0); b = toNumber(b, 0);
            // Some PSD paths expose normalized 0..1 components; exported legacy JSON uses 0..255.
            if (r <= 1 && g <= 1 && b <= 1) { r *= 255; g *= 255; b *= 255; }
            r = Math.max(0, Math.min(255, Math.round(r)));
            g = Math.max(0, Math.min(255, Math.round(g)));
            b = Math.max(0, Math.min(255, Math.round(b)));
            if (a != null) {
                a = toNumber(a, 1);
                if (a > 1) a = a / 255;
                a = Math.max(0, Math.min(1, a));
                return "rgba(" + r + "," + g + "," + b + "," + a + ")";
            }
            return "rgb(" + r + "," + g + "," + b + ")";
        }

        // Match the legacy compositor fallback: black text when no color is exported.
        return "black";
    }

    function getFontSize(layer) {
        if (layer && layer.font_size != null) return toNumber(layer.font_size, 18);
        if (layer && layer.textStyle && layer.textStyle.size != null) return toNumber(layer.textStyle.size, 18);
        return 18;
    }

    function getFontFamily(layer) {
        var ts = layer && layer.textStyle;
        return String((layer && (layer.fontFamily || layer.font_family || layer.font)) || (ts && (ts.fontFamily || ts.font_family || ts.font)) || "serif");
    }

    function isTextareaLayer(layer, hints) {
        if (hasHint(hints, "cf-wrap") || hasHint(hints, "cf-clamp") || hasHint(hints, "cf-textarea")) return true;
        layer = layer || {};

        var fields = [
            layer.name,
            layer.type,
            layer.controlType,
            layer.control_type,
            layer.uiType,
            layer.ui_type,
            layer.inputType,
            layer.input_type,
            layer.kindHint,
            layer.kind_hint,
            layer.role
        ];

        if (layer.layout && typeof layer.layout === "object") {
            fields.push(layer.layout.type, layer.layout.controlType, layer.layout.control_type, layer.layout.role);
        }
        if (layer.textStyle && typeof layer.textStyle === "object") {
            fields.push(layer.textStyle.type, layer.textStyle.kind, layer.textStyle.role);
        }

        for (var i = 0; i < fields.length; i++) {
            var value = String(fields[i] || "").toLowerCase();
            if (!value) continue;
            if (value.indexOf("textarea") >= 0) return true;
            if (value.indexOf("text area") >= 0) return true;
            if (value.indexOf("multi-line") >= 0) return true;
            if (value.indexOf("multiline") >= 0) return true;
            if (value.indexOf("paragraph") >= 0) return true;
        }
        return false;
    }

    function alignmentValueToString(value) {
        if (value == null) return "";
        if (typeof value === "string") return value;
        if (typeof value === "number") {
            // cinter_psd.py exports Photoshop StyleRunAlignment as:
            //   0 = left, 1 = right, 2 = center
            if (value === 1) return "right";
            if (value === 2) return "center";
            return "left";
        }
        if (typeof value === "object") {
            return String(
                value.value || value.name || value.id || value.enum || value.type ||
                value.justification || value.alignment || value.textAlign || ""
            );
        }
        return String(value || "");
    }

    function normalizeAlignment(value) {
        var v = alignmentValueToString(value).trim().toLowerCase().replace(/[\s_]+/g, "").replace(/-/g, "");
        if (!v || v === "start" || v === "left" || v === "leftjustify" || v === "leftjustified" || v === "leftalignment") return "left";
        if (v === "right" || v === "rightjustify" || v === "rightjustified" || v === "end" || v === "rightalignment") return "right";
        if (v === "center" || v === "centre" || v === "centerjustify" || v === "centerjustified" || v === "centrealignment" || v === "centeralignment") return "center";
        return "left";
    }

    function getAlignment(layer, hints, context) {
        var ts = layer && layer.textStyle;
        var ps = layer && (layer.paragraphStyle || layer.paragraph_style || layer.paragraph);

        // Explicit tags are intentional overrides.  Use them first.
        if (hasHint(hints, "cf-right")) {
            if (global.CinterTextRenderer && global.CinterTextRenderer.debugAlignment === true) {
                logInfo("[TextRenderer] alignment from tag", { layer: layer && layer.name, normalized: "right" });
            }
            return "right";
        }
        if (hasHint(hints, "cf-center")) {
            if (global.CinterTextRenderer && global.CinterTextRenderer.debugAlignment === true) {
                logInfo("[TextRenderer] alignment from tag", { layer: layer && layer.name, normalized: "center" });
            }
            return "center";
        }
        if (hasHint(hints, "cf-left")) {
            if (global.CinterTextRenderer && global.CinterTextRenderer.debugAlignment === true) {
                logInfo("[TextRenderer] alignment from tag", { layer: layer && layer.name, normalized: "left" });
            }
            return "left";
        }

        // PSD/exported paragraph alignment is the normal source of truth.
        // cinter_psd.py exports ParagraphRun/Justification to layer.alignment:
        //   0 = left, 1 = right, 2 = center
        var candidates = [
            layer && layer.alignment,
            layer && layer.align,
            layer && layer.textAlign,
            ts && ts.alignment,
            ts && ts.justification,
            ts && ts.textAlign,
            ps && ps.alignment,
            ps && ps.justification,
            ps && ps.textAlign
        ];
        for (var i = 0; i < candidates.length; i++) {
            var raw = alignmentValueToString(candidates[i]);
            if (!raw && raw !== "0") continue;
            var normalized = normalizeAlignment(raw);
            if (global.CinterTextRenderer && global.CinterTextRenderer.debugAlignment === true) {
                logInfo("[TextRenderer] alignment from PSD/exported layer data", {
                    layer: layer && layer.name,
                    raw: raw,
                    normalized: normalized
                });
            }
            return normalized;
        }

        // Default must be conservative.  Position on the card is not alignment.
        if (global.CinterTextRenderer && global.CinterTextRenderer.debugAlignment === true) {
            logInfo("[TextRenderer] alignment defaulted left", { layer: layer && layer.name });
        }
        return "left";
    }

    function resolveTextForLayer(cinter, templateURL, layer, renderBindings, hints) {
        var text = (layer && layer.text != null) ? String(layer.text) : "";
        var bindingKey = hints && hints.attrs && hints.attrs.bind ? String(hints.attrs.bind) : "";
        var metadata = renderBindings && renderBindings.metadata ? renderBindings.metadata : null;
        var hasFixedText = !!(layer && layer.__cfFixedText != null);

        // Runtime-generated rows intentionally carry fixed text.  PSD text
        // layers should not let a stale exported placeholder (for example
        // PACK date text like 99/99/9999) override automation metadata.  Delay
        // honoring __cfFixedText until after metadata/plugin resolution has had
        // a chance to replace known fields by layer name or binding key.

        function normalizeMetadataName(value) {
            return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
        }

        function stripUiHint(value) {
            return String(value || "").replace(/\s*\([^)]*\)\s*$/g, "").trim();
        }

        function shouldResolveByLayerName() {
            if (renderBindings && renderBindings.__allowLayerNameMetadata === true) return true;
            if (metadata && metadata.__allowLayerNameMetadata === true) return true;
            var templateName = String((renderBindings && (renderBindings.templateName || renderBindings.template_name || renderBindings.template)) || templateURL || "");
            return /(^|\/)(PACK-|INSTALL-Mod-)/i.test(templateName);
        }

        function clean(value) {
            return String(value === undefined || value === null ? "" : value).trim();
        }

        function firstMetadataValue(keys) {
            if (!metadata) return null;
            for (var i = 0; i < keys.length; i++) {
                var key = keys[i];
                if (!key) continue;
                if (metadata[key] != null && metadata[key] !== "") return metadata[key];
                var cleanKey = stripUiHint(key);
                if (cleanKey && metadata[cleanKey] != null && metadata[cleanKey] !== "") return metadata[cleanKey];
                var normalized = normalizeMetadataName(key);
                if (normalized && metadata[normalized] != null && metadata[normalized] !== "") return metadata[normalized];
                var cleanNormalized = normalizeMetadataName(cleanKey);
                if (cleanNormalized && metadata[cleanNormalized] != null && metadata[cleanNormalized] !== "") return metadata[cleanNormalized];
                var lower = String(key).toLowerCase();
                var cleanLower = String(cleanKey).toLowerCase();
                for (var mk in metadata) {
                    if (!Object.prototype.hasOwnProperty.call(metadata, mk)) continue;
                    if (String(mk).toLowerCase() === lower && clean(metadata[mk]) !== "") return metadata[mk];
                    if (cleanLower && String(mk).toLowerCase() === cleanLower && clean(metadata[mk]) !== "") return metadata[mk];
                    if (normalizeMetadataName(mk) === normalized && clean(metadata[mk]) !== "") return metadata[mk];
                }
            }
            return null;
        }

        var v = null;
        var allowLayerNameMetadata = shouldResolveByLayerName();
        if (allowLayerNameMetadata && metadata && layer) {
            // Only automation-owned Pack/MOD templates use the raw PSD layer name
            // as a binding contract. Registry/VLTI cards rely on plugin aliases
            // and template bindings; broad layer-name matching can overwrite
            // authored/fixed PSD text with unrelated metadata such as set number.
            v = firstMetadataValue([layer.name, layer.title, layer.id]);
            if ((v == null || v === "") && cinter && typeof cinter.GetCardProperty === "function") {
                try { v = cinter.GetCardProperty(null, layer.name || layer.title || layer.id || ""); } catch (e0) { logWarn("[TextRenderer] GetCardProperty failed", { key: layer && layer.name, error: e0 }); }
            }
        }
        if ((v == null || v === "") && bindingKey) {
            v = firstMetadataValue([bindingKey]);
            if ((v == null || v === "") && cinter && typeof cinter.GetCardProperty === "function") {
                try { v = cinter.GetCardProperty(null, bindingKey); } catch (e) { logWarn("[TextRenderer] GetCardProperty failed", { key: bindingKey, error: e }); }
            }
        }

        try {
            var template = cinter && cinter.templateCache ? cinter.templateCache[templateURL] : null;
            var binds = template && template.bindings;
            if ((v == null || v === "") && binds && layer && layer.index != null) {
                var bdef = binds[String(layer.index)] || binds[layer.index];
                if (bdef) {
                    var key = bdef.key || "";
                    var bindKey = (typeof bdef.bind === "string" && bdef.bind.startsWith("meta.")) ? bdef.bind.slice(5) : "";
                    v = firstMetadataValue([key, bindKey]);

                    if ((v == null || v === "") && (key === "card_title" || key === "title" || bindKey === "card_title" || bindKey === "title")) {
                        v = firstMetadataValue(["card_title", "title", "title_text", "cardTitle", "craftmaster_display_name"]);
                    }
                    if ((v == null || v === "") && (key === "prompt_text" || key === "prompt" || bindKey === "prompt_text" || bindKey === "prompt")) {
                        v = firstMetadataValue(["prompt_text", "prompt", "card_title", "title"]);
                    }
                    if ((v == null || v === "") && cinter && typeof cinter.GetCardProperty === "function") {
                        try { v = cinter.GetCardProperty(null, bdef.key); } catch (e2) { logWarn("[TextRenderer] GetCardProperty failed", { key: bdef.key, error: e2 }); }
                    }
                    if ((v == null || v === "") && bindKey && cinter && typeof cinter.GetCardProperty === "function") {
                        try { v = cinter.GetCardProperty(null, bindKey); } catch (e3) { logWarn("[TextRenderer] GetCardProperty failed", { key: bindKey, error: e3 }); }
                    }
                }
            }
        } catch (e) {
            logWarn("[TextRenderer] binding resolve failed", { error: e, layer: layer && layer.name, index: layer && layer.index });
        }

        if (v != null && v !== "") text = String(v);
        else if (hasFixedText) text = String(layer.__cfFixedText);
        return text;
    }

    function applyTextStyle(el, layer, hints, bounds, inLayoutGroup, context) {
        var fontSize = getFontSize(layer);
        var lineHeight = toNumber(layer && layer.lineHeight, fontSize + 6);
        var baselineNudgeY = toNumber(layer && (layer.baselineNudgeY != null ? layer.baselineNudgeY : layer.textNudgeY),
            (global.CinterTextRenderer && global.CinterTextRenderer.baselineNudgeY != null) ? global.CinterTextRenderer.baselineNudgeY : -4);
        var insetX = toNumber(layer && (layer.insetX != null ? layer.insetX : layer.inset), 4);
        var insetY = toNumber(layer && (layer.insetY != null ? layer.insetY : layer.verticalInset), 0);
        var wrap = isTextareaLayer(layer, hints);
        var ellipsis = hasHint(hints, "cf-ellipsis") || !wrap;
        var alignment = getAlignment(layer, hints, context);
        if (global.CinterTextRenderer && global.CinterTextRenderer.debugWrap === true) {
            logInfo("[TextRenderer] wrap mode", {
                layer: layer && layer.name,
                wrap: wrap,
                ellipsis: ellipsis,
                hints: hints
            });
        }

        el.style.boxSizing = "border-box";
        el.style.margin = "0";
        el.style.padding = insetY + "px " + insetX + "px";
        el.style.overflow = "hidden";
        el.style.color = cssColorFromLayer(layer);
        el.style.fontFamily = getFontFamily(layer);
        el.style.fontSize = fontSize + "px";
        el.style.lineHeight = lineHeight + "px";
        el.style.textAlign = alignment;
        el.style.background = "transparent";

        if (layer && layer.bold) el.style.fontWeight = "bold";
        if (layer && layer.italic) el.style.fontStyle = "italic";

        if (wrap) {
            el.style.whiteSpace = "normal";
            el.style.wordBreak = "break-word";
            el.style.overflowWrap = "anywhere";
            if (hasHint(hints, "cf-clamp")) {
                var usableHeight = Math.max(0, (bounds ? bounds.height : 0) - insetY * 2);
                var lines = Math.max(1, Math.floor(usableHeight / Math.max(1, lineHeight)));
                el.setAttribute("data-cf-clamp-lines", String(lines));
            }
        } else {
            el.style.whiteSpace = "nowrap";
            if (ellipsis) el.style.textOverflow = "ellipsis";
        }

        if (!inLayoutGroup) {
            el.style.position = "absolute";
            appendPx(el.style, "left", bounds.x);
            appendPx(el.style, "top", bounds.y);
            appendPx(el.style, "width", bounds.width);
            appendPx(el.style, "height", bounds.height);
        } else {
            el.style.position = "relative";
            el.style.height = "100%";
            el.style.minWidth = "0";
        }

        el.setAttribute("data-cf-font-size", String(fontSize));
        el.setAttribute("data-cf-line-height", String(lineHeight));
        el.setAttribute("data-cf-baseline-nudge-y", String(baselineNudgeY));
        el.setAttribute("data-cf-inset-x", String(insetX));
        el.setAttribute("data-cf-inset-y", String(insetY));
        el.setAttribute("data-cf-wrap", wrap ? "1" : "0");
        el.setAttribute("data-cf-ellipsis", ellipsis ? "1" : "0");
        el.setAttribute("data-cf-align", alignment);
    }

    function createTextElement(context, layer, inLayoutGroup, parentGroup) {
        var hints = parseHints(layer);
        var bounds = getBounds(layer, false);
        if (bounds.width <= 0 || bounds.height <= 0) {
            logWarn("[TextRenderer] skipping zero-size text layer", { name: layer && layer.name, index: layer && layer.index, bounds: bounds });
            return null;
        }

        var el = document.createElement("div");
        el.setAttribute("data-cf-text-node", "true");
        el.setAttribute("data-cf-layer", cleanLayerName(layer.name));
        el.__cfLayer = layer;
        el.__cfParentGroup = parentGroup || null;
        el.__cfHints = hints;
        el.__cfText = resolveTextForLayer(context.cinter, context.templateURL, layer, context.renderBindings, hints);
        el.textContent = el.__cfText;
        applyTextStyle(el, layer, hints, bounds, inLayoutGroup, context);

        if (inLayoutGroup) {
            if (hasHint(hints, "cf-grow")) {
                el.style.flex = "1 1 auto";
                el.style.minWidth = "0";
            } else {
                el.style.flex = "0 0 auto";
                el.style.width = bounds.width + "px";
            }
        }

        return el;
    }

    function createLayoutGroup(context, group, hints) {
        var bounds = getBounds(group, true);
        if (bounds.width <= 0 || bounds.height <= 0) {
            logWarn("[TextRenderer] skipping zero-size layout group", { name: group && group.name, bounds: bounds });
            return null;
        }

        var el = document.createElement("div");
        el.setAttribute("data-cf-layout-group", "true");
        el.setAttribute("data-cf-group", cleanLayerName(group.name));
        el.style.position = "absolute";
        appendPx(el.style, "left", bounds.x);
        appendPx(el.style, "top", bounds.y);
        appendPx(el.style, "width", bounds.width);
        appendPx(el.style, "height", bounds.height);
        el.style.boxSizing = "border-box";
        el.style.margin = "0";
        el.style.overflow = "hidden";
        var isColumn = hasHint(hints, "cf-column");
        var authoredGap = toNumber(hints.attrs.gap, 0);
        var authoredPad = toNumber(hints.attrs.pad, 0);
        el.style.display = "flex";
        el.style.flexDirection = isColumn ? "column" : "row";
        el.style.alignItems = "stretch";
        el.style.justifyContent = "flex-start";
        el.style.gap = authoredGap + "px";
        el.style.padding = authoredPad + "px";
        el.style.background = "transparent";

        var children = Array.isArray(group.layers) ? group.layers.filter(function (child) {
            return !!child && !isRenderHiddenNode(child);
        }) : [];

        // Photoshop layer-stack order is not guaranteed to be visual left-to-right.
        // For cf-row/cf-column, use geometry order so layout follows the card design.
        children.sort(function (a, b) {
            var ab = getBounds(a, false);
            var bb = getBounds(b, false);
            if (hasHint(hints, "cf-column")) {
                if (ab.y !== bb.y) return ab.y - bb.y;
                return ab.x - bb.x;
            }
            if (ab.x !== bb.x) return ab.x - bb.x;
            return ab.y - bb.y;
        });

        if (global.CinterTextRenderer && global.CinterTextRenderer.debugLayout === true) {
            logInfo("[TextRenderer] layout group child order", {
                group: group && group.name,
                direction: hasHint(hints, "cf-column") ? "column" : "row",
                children: children.filter(function (c) { return c && c.kind === "type"; }).map(function (c) {
                    var b = getBounds(c, false);
                    return { name: c.name, index: c.index, x: b.x, y: b.y, width: b.width, height: b.height };
                })
            });
        }

        if (global.CinterTextRenderer && global.CinterTextRenderer.debugLayoutBounds === true) {
            logInfo("[TextRenderer] layout group visible bounds", {
                group: group && group.name,
                bounds: bounds,
                visibleChildren: children.map(function (c) { var b = getBounds(c, false); return { name: c && c.name, kind: c && c.kind, x: b.x, y: b.y, width: b.width, height: b.height, alignment: c && c.alignment, alignmentSource: c && c.alignment_source }; })
            });
        }

        function collectTypeChildrenForLayout(nodes) {
            var out = [];

            function visit(node, insideNestedLayout) {
                if (!node || isRenderHiddenNode(node)) return;
                var nodeHints = parseHints(node);
                var isNestedLayout = node !== group && node.kind === "group" &&
                    (hasHint(nodeHints, "cf-row") || hasHint(nodeHints, "cf-column"));
                if (insideNestedLayout || isNestedLayout) return;
                if (node.kind === "type") {
                    out.push(node);
                    return;
                }
                var nested = Array.isArray(node.layers) ? node.layers : [];
                for (var n = 0; n < nested.length; n++) visit(nested[n], insideNestedLayout || isNestedLayout);
            }

            for (var c = 0; c < nodes.length; c++) visit(nodes[c], false);
            out.sort(function (a, b) {
                var ab = getBounds(a, false);
                var bb = getBounds(b, false);
                if (isColumn) {
                    if (ab.y !== bb.y) return ab.y - bb.y;
                    return ab.x - bb.x;
                }
                if (ab.x !== bb.x) return ab.x - bb.x;
                return ab.y - bb.y;
            });
            return out;
        }

        var layoutChildren = children.filter(function (child) {
            return !!child && !isRenderHiddenNode(child) && child.kind === "type";
        });
        if (!layoutChildren.length) layoutChildren = collectTypeChildrenForLayout(children);

        var count = 0;
        var cursor = 0;
        for (var i = 0; i < layoutChildren.length; i++) {
            var child = layoutChildren[i];
            if (!child || isRenderHiddenNode(child) || child.kind !== "type") continue;
            var childBounds = getBounds(child, false);
            var childEl = createTextElement(context, child, true, group);
            if (!childEl) continue;

            /*
            cf-row/cf-column uses browser flex so text can participate in the
            same layout/auto-grow pass as the properties UI.  Flex alone packs
            children at the start of the group, which destroys PSD-authored x/y
            positions for rows like Title + Number.  Preserve the exported PSD
            geometry by inserting deterministic margins between flex items.
            This is data-driven: no field names, no template names, no position
            guesses beyond the exported child bounds.
            */
            if (isColumn) {
                var desiredTop = Math.max(0, childBounds.y - bounds.y - authoredPad);
                var marginTop = Math.max(0, desiredTop - cursor - (count > 0 ? authoredGap : 0));
                childEl.style.marginTop = Math.round(marginTop) + "px";
                cursor = desiredTop + childBounds.height;
            } else {
                var desiredLeft = Math.max(0, childBounds.x - bounds.x - authoredPad);
                var marginLeft = Math.max(0, desiredLeft - cursor - (count > 0 ? authoredGap : 0));
                childEl.style.marginLeft = Math.round(marginLeft) + "px";
                cursor = desiredLeft + childBounds.width;
            }

            el.appendChild(childEl);
            count++;
        }

        if (!count) {
            logWarn("[TextRenderer] layout group contained no renderable type children", {
                name: group && group.name,
                directChildren: children.map(function (c) {
                    var b = getBounds(c, false);
                    return { name: c && c.name, kind: c && c.kind, x: b.x, y: b.y, width: b.width, height: b.height, childCount: Array.isArray(c && c.layers) ? c.layers.length : 0 };
                })
            });
        }
        return el;
    }

    function buildOverlayRoot(context) {
        var width = context.width;
        var height = context.height;
        var root = document.createElement("div");
        root.setAttribute("data-cf-text-overlay", "true");
        root.style.position = "relative";
        root.style.width = width + "px";
        root.style.height = height + "px";
        root.style.margin = "0";
        root.style.padding = "0";
        root.style.overflow = "hidden";
        root.style.boxSizing = "border-box";
        root.style.background = "transparent";
        root.style.fontKerning = "normal";

        var madeText = 0;
        var madeGroups = 0;

        function visit(node, parentIsLayoutGroup, parentGroup) {
            if (!node || isRenderHiddenNode(node)) return;
            var hints = parseHints(node);

            if (node.kind === "group" && (hasHint(hints, "cf-row") || hasHint(hints, "cf-column"))) {
                var groupEl = createLayoutGroup(context, node, hints);
                if (groupEl) { root.appendChild(groupEl); madeGroups++; madeText += groupEl.querySelectorAll('[data-cf-text-node="true"]').length; }
                return;
            }

            if (node.kind === "type" && !parentIsLayoutGroup) {
                var textEl = createTextElement(context, node, false, parentGroup);
                if (textEl) { root.appendChild(textEl); madeText++; }
                return;
            }

            if (Array.isArray(node.layers)) {
                for (var i = 0; i < node.layers.length; i++) visit(node.layers[i], false, node);
            }
        }

        var roots = Array.isArray(context.template && context.template.layers) ? context.template.layers : [];
        for (var i = 0; i < roots.length; i++) visit(roots[i], false, context.template);

        root.__cfTextNodeCount = madeText;
        root.__cfLayoutGroupCount = madeGroups;
        return root;
    }

    function makeCanvasFont(style) {
        var fontStyle = style.fontStyle && style.fontStyle !== "normal" ? style.fontStyle : "";
        var fontWeight = style.fontWeight && style.fontWeight !== "normal" ? style.fontWeight : "";
        var fontSize = style.fontSize || "18px";
        var fontFamily = style.fontFamily || "serif";
        return [fontStyle, fontWeight, fontSize, fontFamily].filter(Boolean).join(" ");
    }

    function makeCanvasFontAtSize(style, sizePx) {
        var fontStyle = style.fontStyle && style.fontStyle !== "normal" ? style.fontStyle : "";
        var fontWeight = style.fontWeight && style.fontWeight !== "normal" ? style.fontWeight : "";
        var fontSize = Math.max(1, Number(sizePx) || 18) + "px";
        var fontFamily = style.fontFamily || "serif";
        return [fontStyle, fontWeight, fontSize, fontFamily].filter(Boolean).join(" ");
    }

    function ellipsize(ctx, text, maxWidth) {
        text = String(text || "");
        if (maxWidth <= 0) return "";
        if (ctx.measureText(text).width <= maxWidth) return text;
        var ellipsis = "…";
        if (ctx.measureText(ellipsis).width > maxWidth) return "";
        var lo = 0, hi = text.length, best = "";
        while (lo <= hi) {
            var mid = Math.floor((lo + hi) / 2);
            var candidate = text.slice(0, mid) + ellipsis;
            if (ctx.measureText(candidate).width <= maxWidth) {
                best = candidate;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        return best;
    }

    function breakLongToken(ctx, token, maxWidth, out) {
        var current = "";
        for (var i = 0; i < token.length; i++) {
            var test = current + token[i];
            if (current && ctx.measureText(test).width > maxWidth) {
                out.push(current);
                current = token[i];
            } else {
                current = test;
            }
        }
        if (current) out.push(current);
    }

    function wrapLines(ctx, text, maxWidth) {
        text = String(text || "").replace(/\r\n/g, "\n");
        var lines = [];
        var paragraphs = text.split("\n");

        for (var p = 0; p < paragraphs.length; p++) {
            var words = paragraphs[p].split(/\s+/).filter(Boolean);
            if (!words.length) { lines.push(""); continue; }

            var line = "";
            for (var i = 0; i < words.length; i++) {
                var word = words[i];
                if (ctx.measureText(word).width > maxWidth) {
                    if (line) { lines.push(line); line = ""; }
                    breakLongToken(ctx, word, maxWidth, lines);
                    continue;
                }
                var test = line ? (line + " " + word) : word;
                if (line && ctx.measureText(test).width > maxWidth) {
                    lines.push(line);
                    line = word;
                } else {
                    line = test;
                }
            }
            if (line) lines.push(line);
        }
        return lines;
    }

    function getCanvasTextMetrics(ctx, fontSize) {
        var sample = ctx.measureText("Mgqy|ÁÉjp");
        var ascent = sample.actualBoundingBoxAscent;
        var descent = sample.actualBoundingBoxDescent;
        fontSize = Math.max(1, Number(fontSize) || 18);
        if (!isFinite(ascent) || ascent <= 0) ascent = fontSize * 0.82;
        if (!isFinite(descent) || descent < 0) descent = fontSize * 0.24;
        return {
            ascent: ascent,
            descent: descent,
            total: Math.max(1, ascent + descent)
        };
    }

    function baselineForLine(lineTop, lineHeight, metrics) {
        lineHeight = Math.max(1, Number(lineHeight) || metrics.total || 1);
        var extra = Math.max(0, lineHeight - metrics.total);
        return lineTop + extra * 0.5 + metrics.ascent;
    }

    function fitFontToTextBoxHeight(ctx, style, fontSize, lineHeight, contentHeight, layerName) {
        fontSize = Math.max(1, Number(fontSize) || 18);
        lineHeight = Math.max(1, Number(lineHeight) || fontSize + 6);
        contentHeight = Math.max(0, Number(contentHeight) || 0);

        var metrics = getCanvasTextMetrics(ctx, fontSize);
        if (contentHeight <= 0 || metrics.total <= contentHeight + 0.5) {
            return {
                fontSize: fontSize,
                lineHeight: lineHeight,
                metrics: metrics,
                fitted: false
            };
        }

        var minSize = Math.max(3, Number(global.CinterTextRenderer && global.CinterTextRenderer.tightBoxMinFontSizePx != null ? global.CinterTextRenderer.tightBoxMinFontSizePx : 4) || 4);
        var size = Math.max(minSize, Math.floor(fontSize * (contentHeight / Math.max(1, metrics.total)) * 0.96));
        var fittedMetrics = metrics;

        for (var guard = 0; guard < 64; guard++) {
            ctx.font = makeCanvasFontAtSize(style, size);
            fittedMetrics = getCanvasTextMetrics(ctx, size);
            if (fittedMetrics.total <= contentHeight + 0.5 || size <= minSize) break;
            size -= 1;
        }

        var scale = size / fontSize;
        var fittedLineHeight = Math.max(fittedMetrics.total, Math.min(lineHeight, Math.max(size + 1, lineHeight * scale)));
        if (global.CinterTextRenderer && global.CinterTextRenderer.debugTightBox !== false) {
            logInfo("[TextRenderer] fit tight text box", {
                layer: layerName,
                originalFontSize: fontSize,
                fittedFontSize: size,
                originalLineHeight: lineHeight,
                fittedLineHeight: fittedLineHeight,
                contentHeight: contentHeight,
                originalGlyphHeight: metrics.total,
                fittedGlyphHeight: fittedMetrics.total
            });
        }

        return {
            fontSize: size,
            lineHeight: fittedLineHeight,
            metrics: fittedMetrics,
            fitted: true
        };
    }

    function drawAlignedText(ctx, text, x, y, width, align) {
        align = normalizeAlignment(align);
        if (align === "right") {
            ctx.textAlign = "right";
            ctx.fillText(text, x + width, y);
        } else if (align === "center") {
            ctx.textAlign = "center";
            ctx.fillText(text, x + width * 0.5, y);
        } else {
            ctx.textAlign = "left";
            ctx.fillText(text, x, y);
        }
    }

    function rectsOverlapVertically(a, b) {
        return Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height);
    }

    function getResolvedElementRect(rootRect, el) {
        var rect = el.getBoundingClientRect();
        return {
            x: rect.left - rootRect.left,
            y: rect.top - rootRect.top,
            width: rect.width,
            height: rect.height,
            left: rect.left - rootRect.left,
            top: rect.top - rootRect.top,
            right: rect.left - rootRect.left + rect.width,
            bottom: rect.top - rootRect.top + rect.height
        };
    }

    function getElementContentMetrics(el, rect, style) {
        var padLeft = parseFloat(style.paddingLeft || "0") || 0;
        var padRight = parseFloat(style.paddingRight || "0") || 0;
        var padTop = parseFloat(style.paddingTop || "0") || 0;
        var padBottom = parseFloat(style.paddingBottom || "0") || 0;
        return {
            padLeft: padLeft,
            padRight: padRight,
            padTop: padTop,
            padBottom: padBottom,
            contentX: rect.x + padLeft,
            contentY: rect.y + padTop,
            contentW: Math.max(0, rect.width - padLeft - padRight),
            contentH: Math.max(0, rect.height - padTop - padBottom)
        };
    }

    function isSearchControlName(name) {
        name = String(name || "");
        if (!name) return false;
        try {
            name = decodeURIComponent(name);
        } catch (_) { }
        name = name
            .replace(/&colon;|&#58;|&#x3a;/gi, ":")
            .replace(/_x003a_/gi, ":")
            .replace(/\\x3a/gi, ":")
            .replace(/\\:/g, ":");
        return /(^|[^a-z0-9])search\s*:\s*[a-z0-9_\-]+/i.test(name);
    }

    function isBackgroundOrArtworkNode(node) {
        var name = String(node && (node.name || node.title || node.id || node.key) || "").toLowerCase();
        return name.indexOf("background") >= 0 || name.indexOf("artwork") >= 0;
    }

    function normalizeObstacleName(value) {
        value = String(value || "");
        try { value = decodeURIComponent(value); } catch (_) { }
        return value
            .replace(/&colon;|&#58;|&#x3a;/gi, ":")
            .replace(/_x003a_/gi, ":")
            .replace(/\x3a/gi, ":")
            .replace(/\:/g, ":")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "");
    }

    function isExplicitTextAvoidanceObstacle(node) {
        if (!node || isRenderHiddenNode(node)) return false;
        var rawName = String(node.name || node.title || node.id || node.key || "");
        var compact = normalizeObstacleName(rawName);
        if (!compact) return false;

        // Keep text-avoidance scoped to small runtime overlays such as QR codes.
        // The previous generic image-obstacle rule treated ordinary card artwork
        // or template image groups as collision blockers, which made Identifire
        // VLTI/SRCI header fields collapse to tiny/empty segments.  Large user
        // artwork slots are layout content, not text blockers.  A layer can also
        // opt in explicitly by name when a future template needs this behavior.
        if (compact === "qrcode" || compact === "qr" || compact.indexOf("qrcode") >= 0) return true;
        if (compact.indexOf("textavoid") >= 0 || compact.indexOf("avoidtext") >= 0) return true;
        return false;
    }

    function hasTextDescendant(node) {
        if (!node) return false;
        if (node.kind === "type") return true;
        var layers = Array.isArray(node.layers) ? node.layers : [];
        for (var i = 0; i < layers.length; i++) {
            if (hasTextDescendant(layers[i])) return true;
        }
        return false;
    }

    function hasImageDescendant(node) {
        if (!node || isRenderHiddenNode(node)) return false;
        if (isBackgroundOrArtworkNode(node)) return false;
        if (isSearchControlName(node.name)) return false;
        var kind = String(node.kind || "").toLowerCase();
        if (kind === "type") return false;
        if (node._imageEl || node.img || node.image || node.src || node.asset || node.url || node.composite_image) return true;
        if (/image|smartobject|placed|pixel|bitmap|raster/.test(kind)) return true;
        var layers = Array.isArray(node.layers) ? node.layers : [];
        for (var i = 0; i < layers.length; i++) {
            if (hasImageDescendant(layers[i])) return true;
        }
        return false;
    }

    function isImageObstacleNode(node) {
        if (!node || isRenderHiddenNode(node)) return false;
        if (!isExplicitTextAvoidanceObstacle(node)) return false;
        if (isBackgroundOrArtworkNode(node)) return false;
        if (isSearchControlName(node.name)) return false;
        if (node.kind === "type") return false;
        var kind = String(node.kind || "").toLowerCase();
        if (node.kind === "group") {
            return hasImageDescendant(node) && !hasTextDescendant(node);
        }
        if (node._imageEl || node.img || node.image || node.src || node.asset || node.url || node.composite_image) return true;
        return /image|smartobject|placed|pixel|bitmap|raster/.test(kind);
    }

    function collectSameGroupImageObstacles(textLayer, parentGroup) {
        var out = [];
        if (!textLayer || !parentGroup || !Array.isArray(parentGroup.layers)) return out;
        for (var i = 0; i < parentGroup.layers.length; i++) {
            var node = parentGroup.layers[i];
            if (!node || node === textLayer) continue;
            if (!isImageObstacleNode(node)) continue;
            var b = getBounds(node, true);
            if (b && b.width > 0 && b.height > 0) {
                out.push({ layer: node, bounds: b });
            }
        }
        return out;
    }

    function chooseVisibleContentSegment(contentRect, obstacles, align, gapPx) {
        var segments = [{ left: contentRect.left, right: contentRect.right }];
        gapPx = Math.max(0, Number(gapPx) || 0);
        for (var i = 0; i < obstacles.length; i++) {
            var ob = obstacles[i] && obstacles[i].bounds;
            if (!ob || ob.width <= 0 || ob.height <= 0) continue;
            if (Math.max(contentRect.top, ob.top) >= Math.min(contentRect.bottom, ob.bottom)) continue;
            var cutL = ob.left - gapPx;
            var cutR = ob.right + gapPx;
            var next = [];
            for (var s = 0; s < segments.length; s++) {
                var seg = segments[s];
                if (cutR <= seg.left || cutL >= seg.right) {
                    next.push(seg);
                    continue;
                }
                if (cutL > seg.left) next.push({ left: seg.left, right: Math.max(seg.left, cutL) });
                if (cutR < seg.right) next.push({ left: Math.min(seg.right, cutR), right: seg.right });
            }
            segments = next.filter(function (seg) { return seg.right - seg.left > 1; });
            if (!segments.length) break;
        }
        if (!segments.length) return null;
        align = normalizeAlignment(align);
        if (align === "right") return segments[segments.length - 1];
        if (align === "center") {
            var cx = (contentRect.left + contentRect.right) * 0.5;
            var containing = null;
            for (var c = 0; c < segments.length; c++) {
                if (segments[c].left <= cx && segments[c].right >= cx) containing = segments[c];
            }
            if (containing) return containing;
            segments.sort(function (a, b) { return (b.right - b.left) - (a.right - a.left); });
            return segments[0];
        }
        return segments[0];
    }

    function fitSingleLineTextVisible(ctx, rootRect, el, style, text, drawBox, content, fontSize, lineHeight, align) {
        var layer = el && el.__cfLayer;
        var parentGroup = el && el.__cfParentGroup;
        var obstacles = collectSameGroupImageObstacles(layer, parentGroup);
        if (!obstacles.length) return null;

        var gapPx = Math.max(0, Number(global.CinterTextRenderer && global.CinterTextRenderer.visibleFitGapPx != null ? global.CinterTextRenderer.visibleFitGapPx : 4) || 0);
        var contentRect = {
            left: content.contentX,
            right: content.contentX + content.contentW,
            top: drawBox.y,
            bottom: drawBox.y + drawBox.height
        };
        var segment = chooseVisibleContentSegment(contentRect, obstacles, align, gapPx);
        if (!segment) return null;

        var visibleW = Math.max(1, segment.right - segment.left);
        if (visibleW >= content.contentW - 0.5) return null;

        var originalSize = Math.max(1, Number(fontSize) || 18);
        var minSize = Math.max(3, Number(global.CinterTextRenderer && global.CinterTextRenderer.visibleFitMinFontSizePx != null ? global.CinterTextRenderer.visibleFitMinFontSizePx : 4) || 4);
        var size = originalSize;
        ctx.font = makeCanvasFontAtSize(style, size);
        var measured = 0;
        try { measured = ctx.measureText(text).width; } catch (_) { measured = 0; }

        var hitMinimum = false;
        if (measured > visibleW + 0.5) {
            size = Math.floor(originalSize * (visibleW / Math.max(1, measured)) * 0.985);
            size = Math.max(minSize, Math.min(originalSize, size));
            ctx.font = makeCanvasFontAtSize(style, size);
            for (var guard = 0; guard < 32; guard++) {
                var w = 0;
                try { w = ctx.measureText(text).width; } catch (_) { w = 0; }
                if (!w || w <= visibleW + 0.5) break;
                if (size <= minSize) { hitMinimum = true; break; }
                size -= 1;
                ctx.font = makeCanvasFontAtSize(style, size);
            }
        }

        var scale = size / originalSize;
        var adjustedLineHeight = Math.max(size + 2, lineHeight * scale);
        var result = {
            contentX: segment.left,
            contentW: visibleW,
            fontSize: size,
            lineHeight: adjustedLineHeight,
            hitMinimum: hitMinimum,
            obstacleCount: obstacles.length,
            visibleSegment: { left: segment.left, right: segment.right, width: visibleW },
            originalContentWidth: content.contentW,
            originalFontSize: originalSize,
            measuredTextWidth: measured,
            obstacles: obstacles.map(function (o) { return { name: o.layer && o.layer.name, x: o.bounds.x, y: o.bounds.y, width: o.bounds.width, height: o.bounds.height }; })
        };

        if (global.CinterTextRenderer && global.CinterTextRenderer.debugVisibleFit !== false) {
            logInfo(hitMinimum ? "[TextRenderer] fit-visible hit minimum font size" : "[TextRenderer] fit-visible adjusted text", {
                layer: el.getAttribute("data-cf-layer"),
                parentGroup: parentGroup && parentGroup.name,
                textLength: String(text || "").length,
                originalContentWidth: result.originalContentWidth,
                visibleWidth: result.contentW,
                originalFontSize: result.originalFontSize,
                fittedFontSize: result.fontSize,
                hitMinimum: hitMinimum,
                obstacles: result.obstacles
            });
        }
        return result;
    }

    function prepareTextNodeLayout(root, ctx) {
        var nodes = Array.prototype.slice.call(root.querySelectorAll('[data-cf-text-node="true"]'));
        if (!nodes.length) return { nodes: nodes, grown: 0, candidates: 0 };

        if (global.CinterTextRenderer && global.CinterTextRenderer.autoGrowEllipsizedText === false) {
            return { nodes: nodes, grown: 0, candidates: 0 };
        }

        var rootRect = root.getBoundingClientRect();
        var rootWidth = rootRect.width || parseFloat(root.style.width || "0") || 0;
        var gap = Math.max(0, Number(global.CinterTextRenderer && global.CinterTextRenderer.autoGrowGapPx != null ? global.CinterTextRenderer.autoGrowGapPx : 4) || 0);
        var maxGrow = Math.max(0, Number(global.CinterTextRenderer && global.CinterTextRenderer.autoGrowMaxPx != null ? global.CinterTextRenderer.autoGrowMaxPx : 0) || 0);
        var records = [];

        function intrinsicCollisionRect(rect, style, text, wrap, ellipsis, align) {
            if (!rect || wrap || !ellipsis || rect.width <= 0 || rect.height <= 0) return rect;
            text = String(text || "");
            if (!text) return rect;

            var padLeft = parseFloat(style.paddingLeft || "0") || 0;
            var padRight = parseFloat(style.paddingRight || "0") || 0;
            var measured = 0;
            try {
                ctx.save();
                ctx.font = makeCanvasFont(style);
                measured = ctx.measureText(text).width;
                ctx.restore();
            } catch (_) {
                try { ctx.restore(); } catch (_) { }
                measured = 0;
            }

            // Collision math should use the visible/intrinsic width of a short
            // single-line label, not the whole flex item.  Otherwise a tiny
            // right-aligned label such as "Base" reserves half the row and
            // prevents the left label from expanding inward.  This mirrors the
            // flexbox behavior we want: fixed anchors at the ends, flexible free
            // space between the real rendered labels.
            var needed = Math.ceil(measured + padLeft + padRight);
            if (!needed || needed >= rect.width) return rect;

            align = normalizeAlignment(align || style.textAlign || "left");
            var x = rect.x;
            if (align === "right") x = rect.right - needed;
            else if (align === "center") x = rect.x + (rect.width - needed) * 0.5;
            return {
                x: x,
                y: rect.y,
                width: needed,
                height: rect.height,
                left: x,
                top: rect.top,
                right: x + needed,
                bottom: rect.bottom
            };
        }

        for (var i = 0; i < nodes.length; i++) {
            var el = nodes[i];
            var style = global.getComputedStyle ? global.getComputedStyle(el) : el.style;
            var rect = getResolvedElementRect(rootRect, el);
            var wrap = el.getAttribute("data-cf-wrap") === "1";
            var ellipsis = el.getAttribute("data-cf-ellipsis") === "1";
            var align = normalizeAlignment(el.getAttribute("data-cf-align") || style.textAlign || "left");
            var text = String(el.__cfText != null ? el.__cfText : el.textContent || "");
            records.push({
                el: el,
                style: style,
                rect: rect,
                wrap: wrap,
                ellipsis: ellipsis,
                align: align,
                text: text,
                collisionRect: intrinsicCollisionRect(rect, style, text, wrap, ellipsis, align)
            });
        }

        var grown = 0;
        var candidates = 0;

        for (var r = 0; r < records.length; r++) {
            var rec = records[r];
            var el = rec.el;
            if (rec.wrap || !rec.ellipsis || rec.rect.width <= 0 || rec.rect.height <= 0) continue;

            var text = rec.text;
            if (!text) continue;

            ctx.save();
            ctx.font = makeCanvasFont(rec.style);
            var content = getElementContentMetrics(el, rec.rect, rec.style);
            var measured = ctx.measureText(text).width;
            ctx.restore();

            if (measured <= content.contentW + 0.5) continue;
            candidates++;

            var leftLimit = 0;
            var rightLimit = rootWidth;
            for (var b = 0; b < records.length; b++) {
                if (b === r) continue;
                var blocker = records[b].el && records[b].el.__cfComputedRect ? records[b].el.__cfComputedRect : (records[b].collisionRect || records[b].rect);
                if (!rectsOverlapVertically(rec.rect, blocker)) continue;
                if (blocker.right <= rec.rect.left) {
                    leftLimit = Math.max(leftLimit, blocker.right + gap);
                } else if (blocker.left >= rec.rect.right) {
                    rightLimit = Math.min(rightLimit, blocker.left - gap);
                }
            }

            var align = rec.align;
            var newX = rec.rect.x;
            var newW = rec.rect.width;
            if (align === "right") {
                newX = leftLimit;
                newW = Math.max(rec.rect.width, rec.rect.right - newX);
            } else if (align === "center") {
                var needExtra = Math.max(0, measured - content.contentW);
                var growLeft = Math.min(needExtra * 0.5, rec.rect.left - leftLimit);
                var growRight = Math.min(needExtra - growLeft, rightLimit - rec.rect.right);
                newX = rec.rect.x - growLeft;
                newW = rec.rect.width + growLeft + growRight;
            } else {
                newX = rec.rect.x;
                newW = Math.max(rec.rect.width, rightLimit - rec.rect.x);
            }

            if (maxGrow > 0) {
                var extra = Math.max(0, newW - rec.rect.width);
                if (extra > maxGrow) {
                    if (align === "right") newX = rec.rect.right - (rec.rect.width + maxGrow);
                    newW = rec.rect.width + maxGrow;
                }
            }

            newX = Math.max(0, Math.min(newX, rootWidth));
            newW = Math.max(0, Math.min(newW, rootWidth - newX));
            if (newW > rec.rect.width + 0.5 || Math.abs(newX - rec.rect.x) > 0.5) {
                el.__cfComputedRect = { x: newX, y: rec.rect.y, width: newW, height: rec.rect.height, left: newX, top: rec.rect.y, right: newX + newW, bottom: rec.rect.y + rec.rect.height };
                rec.collisionRect = el.__cfComputedRect;
                grown++;
                if (global.CinterTextRenderer && global.CinterTextRenderer.debugGrow === true) {
                    logInfo("[TextRenderer] auto-grew ellipsized text box", {
                        layer: el.getAttribute("data-cf-layer"),
                        align: align,
                        measuredTextWidth: measured,
                        originalContentWidth: content.contentW,
                        originalRect: rec.rect,
                        computedRect: el.__cfComputedRect,
                        leftLimit: leftLimit,
                        rightLimit: rightLimit
                    });
                }
            } else if (global.CinterTextRenderer && global.CinterTextRenderer.debugGrow === true) {
                logInfo("[TextRenderer] ellipsized text could not safely grow", {
                    layer: el.getAttribute("data-cf-layer"),
                    align: align,
                    measuredTextWidth: measured,
                    originalContentWidth: content.contentW,
                    rect: rec.rect,
                    leftLimit: leftLimit,
                    rightLimit: rightLimit
                });
            }
        }

        if ((global.CinterTextRenderer && global.CinterTextRenderer.debugGrow === true) || candidates > 0) {
            logInfo("[TextRenderer] auto-grow pass complete", { candidates: candidates, grown: grown, gapPx: gap, maxGrowPx: maxGrow });
        }
        return { nodes: nodes, grown: grown, candidates: candidates };
    }

    function drawTextElement(ctx, rootRect, el, index) {
        var domRect = el.getBoundingClientRect();
        var style = global.getComputedStyle ? global.getComputedStyle(el) : el.style;
        var text = String(el.__cfText != null ? el.__cfText : el.textContent || "");
        var computedRect = el.__cfComputedRect || null;
        var x = computedRect ? computedRect.x : (domRect.left - rootRect.left);
        var y = computedRect ? computedRect.y : (domRect.top - rootRect.top);
        var width = computedRect ? computedRect.width : domRect.width;
        var height = computedRect ? computedRect.height : domRect.height;

        if (width <= 0 || height <= 0) {
            logWarn("[TextRenderer] skipping draw for zero-size resolved text node", { index: index, layer: el.getAttribute("data-cf-layer"), width: width, height: height });
            return false;
        }

        var padLeft = parseFloat(style.paddingLeft || "0") || 0;
        var padRight = parseFloat(style.paddingRight || "0") || 0;
        var padTop = parseFloat(style.paddingTop || "0") || 0;
        var padBottom = parseFloat(style.paddingBottom || "0") || 0;
        var contentX = x + padLeft;
        var baselineNudgeY = parseFloat(el.getAttribute("data-cf-baseline-nudge-y") || "0") || 0;
        var contentY = y + padTop + baselineNudgeY;
        var contentW = Math.max(0, width - padLeft - padRight);
        var descenderPad = 0;
        try {
            descenderPad = Math.max(0, Number(global.CinterTextRenderer && global.CinterTextRenderer.bottomClipPadPx != null ? global.CinterTextRenderer.bottomClipPadPx : 5) || 0);
        } catch (_) { descenderPad = 5; }
        var contentH = Math.max(0, height - padTop - padBottom + descenderPad);
        var lineHeight = parseFloat(style.lineHeight || el.getAttribute("data-cf-line-height") || "24") || 24;
        var fontSize = parseFloat(style.fontSize || "18") || 18;
        var wrap = el.getAttribute("data-cf-wrap") === "1";
        var ellipsis = el.getAttribute("data-cf-ellipsis") === "1";
        var align = normalizeAlignment(el.getAttribute("data-cf-align") || style.textAlign || "left");
        var clampLines = parseInt(el.getAttribute("data-cf-clamp-lines") || "0", 10) || 0;

        ctx.save();
        ctx.beginPath();
        // Photoshop text bounds can be tight around descenders.  Keep x/top stable,
        // but allow a small bottom-only clip pad so g, q, y, p, j do not get cut.
        var topClipPad = Math.max(0, -baselineNudgeY) + 1;
        ctx.rect(x, y - topClipPad, width, height + descenderPad + topClipPad);
        ctx.clip();
        ctx.font = makeCanvasFont(style);
        ctx.fillStyle = style.color || "black";
        ctx.textBaseline = "alphabetic";

        var visibleFit = null;
        if (!wrap) {
            try {
                visibleFit = fitSingleLineTextVisible(ctx, rootRect, el, style, text,
                    { x: x, y: y, width: width, height: height },
                    { contentX: contentX, contentW: contentW, top: y, bottom: y + height },
                    fontSize, lineHeight, align);
                if (visibleFit) {
                    contentX = visibleFit.contentX;
                    contentW = visibleFit.contentW;
                    fontSize = visibleFit.fontSize;
                    lineHeight = visibleFit.lineHeight;
                    ctx.font = makeCanvasFontAtSize(style, fontSize);
                }
            } catch (fitError) {
                logWarn("[TextRenderer] fit-visible failed; drawing with authored text box", {
                    layer: el.getAttribute("data-cf-layer"),
                    error: fitError
                });
                ctx.font = makeCanvasFont(style);
            }
        }

        var metrics = getCanvasTextMetrics(ctx, fontSize);
        var tightFit = fitFontToTextBoxHeight(ctx, style, fontSize, lineHeight, contentH, el.getAttribute("data-cf-layer"));
        if (tightFit && tightFit.fitted) {
            fontSize = tightFit.fontSize;
            lineHeight = tightFit.lineHeight;
            metrics = tightFit.metrics;
            ctx.font = makeCanvasFontAtSize(style, fontSize);
        }

        var effectiveLineHeight = Math.max(lineHeight, metrics.total);
        var maxLines = Math.max(1, Math.floor((contentH + 0.01) / Math.max(1, effectiveLineHeight)));
        if (clampLines > 0) maxLines = Math.min(maxLines, clampLines);
        if (!tightFit || !tightFit.fitted) {
            if (contentH < metrics.total - 0.5) {
                logWarn("[TextRenderer] text box is shorter than glyph metrics; descenders may clip", {
                    index: index,
                    layer: el.getAttribute("data-cf-layer"),
                    contentHeight: contentH,
                    fontSize: fontSize,
                    ascent: metrics.ascent,
                    descent: metrics.descent,
                    bottomClipPadPx: descenderPad,
                    box: { x: x, y: y, width: width, height: height, clippedHeight: height + descenderPad }
                });
            }
        }
        if (global.CinterTextRenderer && global.CinterTextRenderer.debugColors === true) {
            logInfo("[TextRenderer] text style", {
                index: index,
                layer: el.getAttribute("data-cf-layer"),
                font: ctx.font,
                fillStyle: ctx.fillStyle,
                cssColor: style.color,
                x: x,
                y: y,
                width: width,
                height: height,
                align: align,
                baselineNudgeY: baselineNudgeY
            });
        }

        if (!wrap) {
            var oneLine = ellipsis ? ellipsize(ctx, text, contentW) : text;
            drawAlignedText(ctx, oneLine, contentX, baselineForLine(contentY, effectiveLineHeight, metrics), contentW, align);
            ctx.restore();
            return true;
        }

        var lines = wrapLines(ctx, text, contentW);
        var hidden = lines.length > maxLines;
        if (hidden) lines = lines.slice(0, maxLines);
        if (hidden && lines.length) lines[lines.length - 1] = ellipsize(ctx, lines[lines.length - 1], contentW);

        for (var i = 0; i < lines.length; i++) {
            drawAlignedText(ctx, lines[i], contentX, baselineForLine(contentY + i * effectiveLineHeight, effectiveLineHeight, metrics), contentW, align);
        }
        ctx.restore();
        return true;
    }

    function drawRootToCanvas(root, canvas, ctx) {
        if (!document || !document.body) throw new Error("document.body is unavailable for text layout");

        var host = document.createElement("div");
        host.setAttribute("data-cf-text-render-host", "true");
        host.style.position = "fixed";
        host.style.left = "-100000px";
        host.style.top = "0";
        host.style.width = root.style.width;
        host.style.height = root.style.height;
        host.style.overflow = "hidden";
        host.style.pointerEvents = "none";
        host.style.opacity = "0";
        host.style.zIndex = "-1";
        host.appendChild(root);
        document.body.appendChild(host);

        function cleanup() {
            try { if (host && host.parentNode) host.parentNode.removeChild(host); } catch (_) { }
        }

        function drawNow() {
            try {
                var layoutPass = prepareTextNodeLayout(root, ctx);
                var nodes = layoutPass.nodes;
                var rootRect = root.getBoundingClientRect();
                var drawn = 0;
                ctx.save();
                // IMPORTANT: Do not reset the compositor transform here.
                // CinterCompositor.BeginComposite owns the Babylon/canvas Y-axis correction.
                // Drawing text under the same active transform as the legacy compositor keeps
                // card-space coordinates consistent and avoids an upside-down text overlay.
                for (var i = 0; i < nodes.length; i++) {
                    if (drawTextElement(ctx, rootRect, nodes[i], i)) drawn++;
                }
                ctx.restore();
                logInfo("[TextRenderer] canvas text overlay drawn", {
                    requestedTextNodes: root.__cfTextNodeCount || nodes.length,
                    domTextNodes: nodes.length,
                    drawnTextNodes: drawn,
                    layoutGroups: root.__cfLayoutGroupCount || 0,
                    autoGrowCandidates: layoutPass.candidates || 0,
                    autoGrownTextNodes: layoutPass.grown || 0,
                    canvasWidth: canvas.width,
                    canvasHeight: canvas.height
                });
                cleanup();
                return canvas;
            } catch (e) {
                cleanup();
                throw e;
            }
        }

        if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
            return document.fonts.ready.then(drawNow);
        }
        return Promise.resolve().then(drawNow);
    }

    global.CinterTextRenderer = {
        enabled: true,
        debug: true,
        debugAlignment: false,
        debugLayout: false,
        debugGrow: false,
        debugLayoutBounds: false,
        debugVisibleFit: true,
        // Second pass: after browser/flex layout, single-line text that would
        // ellipsize can grow horizontally into collision-free row space.
        autoGrowEllipsizedText: true,
        autoGrowGapPx: 4,
        autoGrowMaxPx: 0,
        // Bottom-only expansion for tight Photoshop text bounds.
        // This is intentionally not top/left/right expansion, so row positioning and
        // horizontal layout stay anchored to the PSD.
        bottomClipPadPx: 10,
        baselineNudgeY: -4,
        visibleFitGapPx: 4,
        visibleFitMinFontSizePx: 4,
        // Auto-shrink only when Photoshop exports a text layer shorter than the
        // actual browser/canvas font metrics.  This keeps tight fields such as
        // Number (display) and Publish Date visible without changing their PSD
        // anchors or requiring template-specific code.
        tightBoxMinFontSizePx: 4,
        debugTightBox: true,

        RenderTextOverlayToCanvas: function (options) {
            options = options || {};
            return new Promise(function (resolve, reject) {
                try {
                    var canvas = options.canvas;
                    if (!canvas) throw new Error("RenderTextOverlayToCanvas requires options.canvas");

                    var ctx = options.context || canvas.getContext("2d");
                    if (!ctx) throw new Error("Could not get 2D canvas context");

                    var context = {
                        cinter: options.cinter || null,
                        template: options.template || null,
                        templateURL: options.templateURL || "",
                        renderBindings: options.renderBindings || null,
                        canvas: canvas,
                        context: ctx,
                        width: Math.max(1, Math.round(canvas.width || 1)),
                        height: Math.max(1, Math.round(canvas.height || 1))
                    };

                    if (!context.template || !Array.isArray(context.template.layers)) {
                        logWarn("[TextRenderer] skipped: template missing layers", { templateURL: context.templateURL });
                        resolve(canvas);
                        return;
                    }

                    logInfo("[TextRenderer] RenderTextOverlayToCanvas begin", {
                        templateURL: context.templateURL,
                        collectedTextLayerCount: Array.isArray(options.textLayers) ? options.textLayers.length : 0,
                        templateLayerCount: context.template.layers.length,
                        canvasWidth: context.width,
                        canvasHeight: context.height
                    });

                    var root = buildOverlayRoot(context);
                    if (!root.__cfTextNodeCount) {
                        logWarn("[TextRenderer] no text nodes built; nothing to draw", { templateURL: context.templateURL });
                        resolve(canvas);
                        return;
                    }

                    drawRootToCanvas(root, canvas, ctx).then(resolve).catch(function (e) {
                        logError("[TextRenderer] drawRootToCanvas failed", { error: e, message: e && e.message, stack: e && e.stack });
                        reject(e);
                    });
                } catch (e) {
                    logError("[TextRenderer] RenderTextOverlayToCanvas failed", { error: e, message: e && e.message, stack: e && e.stack });
                    reject(e);
                }
            });
        },

        _parseHintsForTest: parseHints,
        _isTextareaLayerForTest: isTextareaLayer
    };
})();
