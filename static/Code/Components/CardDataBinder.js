/*
CardDataBinder
--------------
Schema-aware binder between card payload data and panel control ids.

Goals:
    - Keep workspace/component code thin.
    - Support direct id binding (legacy behavior).
    - Support explicit schema binding metadata (path + aliases).
    - Avoid unbounded deep searches through entire card payloads.
*/
(function (global) {
    "use strict";

    function isObject(value) {
        return !!value && typeof value === "object" && !Array.isArray(value);
    }

    function asPathArray(pathLike) {
        if (Array.isArray(pathLike)) return pathLike.slice();
        if (pathLike == null) return [];
        var text = String(pathLike).trim();
        if (!text) return [];
        return text.split(".").filter(function (part) { return !!part; });
    }

    function getByPath(root, pathLike) {
        var parts = asPathArray(pathLike);
        if (!parts.length) return undefined;
        var cursor = root;
        for (var i = 0; i < parts.length; i++) {
            if (cursor == null) return undefined;
            cursor = cursor[parts[i]];
        }
        return cursor;
    }

    function setByPath(root, pathLike, value) {
        var parts = asPathArray(pathLike);
        if (!parts.length || !isObject(root)) return false;
        var cursor = root;
        for (var i = 0; i < parts.length - 1; i++) {
            var key = parts[i];
            if (!isObject(cursor[key])) cursor[key] = {};
            cursor = cursor[key];
        }
        cursor[parts[parts.length - 1]] = value;
        return true;
    }

    function ensureArray(value) {
        if (Array.isArray(value)) return value.slice();
        if (value == null || value === "") return [];
        return [value];
    }

    function uniquePush(list, value) {
        if (value == null) return;
        var text = String(value).trim();
        if (!text) return;
        if (list.indexOf(text) >= 0) return;
        list.push(text);
    }

    function splitControlIdTokens(id) {
        return String(id || "").split(/[_\-]+/g).map(function (token) {
            return token.trim();
        }).filter(function (token) { return !!token; });
    }

    function semanticAliasesForControlId(id) {
        var text = String(id || "").toLowerCase();
        var tokens = splitControlIdTokens(text);
        var aliases = [];
        function addMany(values) { for (var i = 0; i < values.length; i++) uniquePush(aliases, values[i]); }

        if (text.indexOf("title") >= 0) addMany(["title", "card_title", "card-title", "meta_title", "meta-title", "name", "label"]);
        if (text.indexOf("model") >= 0 || text.indexOf("type") >= 0) {
            /* Display controls should prefer human-readable model fields.  Raw ids
               remain addressable only through explicit id fields. */
            addMany(["model", "model_name", "model-name", "model_preset", "model-preset", "sd_model_name", "sd-model-name", "model_desc", "model-desc", "type"]);
        }
        if (text.indexOf("prompt") >= 0) addMany(["prompt", "prompt_text", "prompt-text", "text_prompt", "text-prompt", "positive_prompt", "positive-prompt"]);
        if (text.indexOf("avoid") >= 0 || text.indexOf("negative") >= 0 || text.indexOf("neg") >= 0) addMany(["avoid", "avoid_text", "avoid-text", "avoid_prompt", "avoid-prompt", "negative", "negative_prompt", "negative-prompt"]);
        if (text.indexOf("width") >= 0) addMany(["width", "image_width", "image-width", "gen_width", "gen-width"]);
        if (text.indexOf("height") >= 0) addMany(["height", "image_height", "image-height", "gen_height", "gen-height"]);
        if (text.indexOf("step") >= 0) addMany(["steps", "steps_amount", "steps-amount", "step_count", "step-count", "sampler_steps", "sampler-steps"]);
        if (text.indexOf("match") >= 0 || text.indexOf("cfg") >= 0 || text.indexOf("guidance") >= 0) addMany(["cfg", "cfg_scale", "cfg-scale", "guidance_scale", "guidance-scale", "match", "match_amount", "match-amount"]);
        if (text.indexOf("seed") >= 0) addMany(["seed", "seed_value", "seed-value", "seed_randomize", "seed-randomize", "random_seed", "random-seed"]);
        if (text.indexOf("style") >= 0) addMany(["style", "style_name", "style-name", "style_preset", "style-preset", "style_description", "style-description"]);
        if (text.indexOf("strength") >= 0) addMany(["strength", "image_strength", "image-strength", "source_image_strength", "source-image-strength", "controlnet_image_strength", "controlnet-image-strength"]);
        if (text.indexOf("template") >= 0) addMany(["template", "template_name", "template-name", "template_id", "template-id", "templateId"]);
        if (text.indexOf("uci") >= 0 || text === "id" || text.endsWith("_id") || text.endsWith("-id")) addMany(["uci", "UCI", "card_uci", "card-uci", "id"]);
        if (text.indexOf("controlnet") >= 0 || text.indexOf("control") >= 0) {
            addMany(["controlnet_name", "controlnet-name", "controlnet_desc", "controlnet-desc", "controlnet_image_uri", "controlnet-image-uri", "controlnet_image_strength", "controlnet-image-strength"]);
        }
        if (text.indexOf("source_image") >= 0 || text.indexOf("source-image") >= 0 || (text.indexOf("source") >= 0 && text.indexOf("image") >= 0)) {
            addMany(["source_image_uri", "source-image-uri", "source_image_id", "source-image-id", "source_image_strength", "source-image-strength"]);
        }
        if (text.indexOf("depth") >= 0) addMany(["depth", "depth_amount", "depth-amount", "depth_value", "depth-value"]);
        if (text.indexOf("canny") >= 0) addMany(["canny", "canny_amount", "canny-amount", "canny_value", "canny-value"]);
        if (text.indexOf("properties") >= 0 || text.indexOf("property") >= 0) addMany(["properties_text", "properties-text", "properties_number", "properties-number", "properties_range", "properties-range"]);
        if (text.indexOf("options") >= 0 || text.indexOf("option") >= 0) addMany(["options_a_text", "options-a-text", "options_b_amount", "options-b-amount", "options_c_value", "options-c-value"]);

        if (tokens.length > 1) {
            uniquePush(aliases, tokens.slice(1).join("_"));
            uniquePush(aliases, tokens.slice(1).join("-"));
            uniquePush(aliases, tokens[tokens.length - 1]);
        }
        return aliases;
    }

    function deepFindByKey(root, key, options) {
        if (!key || root == null) return undefined;
        options = options || {};
        var maxNodes = Number(options.maxDeepSearchNodes || 1500);
        if (!isFinite(maxNodes) || maxNodes <= 0) maxNodes = 1500;
        var stack = [root];
        var seen = typeof WeakSet === "function" ? new WeakSet() : null;
        var visited = 0;
        while (stack.length) {
            if (++visited > maxNodes) return undefined;
            var node = stack.pop();
            if (node == null) continue;
            if (typeof node === "object" && seen) {
                if (seen.has(node)) continue;
                seen.add(node);
            }
            if (Array.isArray(node)) {
                for (var ai = Math.min(node.length - 1, 50); ai >= 0; ai--) stack.push(node[ai]);
                continue;
            }
            if (!isObject(node)) continue;
            if (Object.prototype.hasOwnProperty.call(node, key)) return node[key];
            var keys = Object.keys(node);
            for (var i = Math.min(keys.length - 1, 100); i >= 0; i--) stack.push(node[keys[i]]);
        }
        return undefined;
    }

    function deepFindByKeyInsensitive(root, key, options) {
        if (!key || root == null) return undefined;
        var wanted = String(key).toLowerCase();
        options = options || {};
        var maxNodes = Number(options.maxDeepSearchNodes || 1500);
        if (!isFinite(maxNodes) || maxNodes <= 0) maxNodes = 1500;
        var stack = [root];
        var seen = typeof WeakSet === "function" ? new WeakSet() : null;
        var visited = 0;
        while (stack.length) {
            if (++visited > maxNodes) return undefined;
            var node = stack.pop();
            if (node == null) continue;
            if (typeof node === "object" && seen) {
                if (seen.has(node)) continue;
                seen.add(node);
            }
            if (Array.isArray(node)) {
                for (var ai = Math.min(node.length - 1, 50); ai >= 0; ai--) stack.push(node[ai]);
                continue;
            }
            if (!isObject(node)) continue;
            var keys = Object.keys(node);
            for (var i = 0; i < keys.length && i < 100; i++) {
                if (String(keys[i]).toLowerCase() === wanted) return node[keys[i]];
            }
            for (var ki = Math.min(keys.length - 1, 100); ki >= 0; ki--) stack.push(node[keys[ki]]);
        }
        return undefined;
    }

    function normalizeDescriptor(ctrl) {
        var id = ctrl && ctrl.id ? String(ctrl.id) : "";
        var bind = (ctrl && isObject(ctrl.bind)) ? ctrl.bind : {};
        var bindString = (ctrl && typeof ctrl.bind === "string") ? String(ctrl.bind).trim() : "";
        var path = "";
        if (bindString) path = bindString;
        if (bind.path != null) path = String(bind.path).trim();
        if (!path && ctrl && ctrl.path != null) path = String(ctrl.path).trim();
        var aliases = ensureArray(bind.aliases).concat(ensureArray(ctrl && ctrl.aliases));
        var cleanAliases = [];
        for (var i = 0; i < aliases.length; i++) {
            var alias = aliases[i] == null ? "" : String(aliases[i]).trim();
            if (!alias || cleanAliases.indexOf(alias) >= 0) continue;
            cleanAliases.push(alias);
        }
        return { id: id, path: path, aliases: cleanAliases, ctrl: ctrl || {} };
    }

    function CardDataBinder(options) {
        this.options = Object.assign({
            enableDeepKeyFallback: false,
            maxDeepSearchNodes: 1500
        }, options || {});
        this.payload = {};
        this.schema = { cinterui: { panel: { sections: [] }, sources: {} } };
        this._indexById = {};
    }

    CardDataBinder.prototype.setPayload = function (payload) { this.payload = isObject(payload) ? payload : {}; };
    CardDataBinder.prototype.setSchema = function (schema) { this.schema = schema || { cinterui: { panel: { sections: [] }, sources: {} } }; this._rebuildControlIndex(); };
    CardDataBinder.prototype._rebuildControlIndex = function () {
        this._indexById = {};
        var sections = ((((this.schema || {}).cinterui || {}).panel || {}).sections || []);
        for (var s = 0; s < sections.length; s++) {
            var controls = sections[s] && Array.isArray(sections[s].controls) ? sections[s].controls : [];
            for (var i = 0; i < controls.length; i++) {
                var descriptor = normalizeDescriptor(controls[i]);
                if (!descriptor.id) continue;
                this._indexById[descriptor.id] = descriptor;
            }
        }
    };
    CardDataBinder.prototype._resolveValue = function (descriptor) {
        if (!descriptor || !descriptor.id) return undefined;
        var candidates = [];
        var idText = String(descriptor.id || "");
        var idUnderscore = idText.replace(/-/g, "_");
        var idHyphen = idText.replace(/_/g, "-");
        if (descriptor.path) uniquePush(candidates, descriptor.path);
        for (var i = 0; i < descriptor.aliases.length; i++) uniquePush(candidates, descriptor.aliases[i]);
        uniquePush(candidates, descriptor.id);
        uniquePush(candidates, idUnderscore);
        uniquePush(candidates, idHyphen);
        var semanticAliases = semanticAliasesForControlId(descriptor.id);
        for (var ai = 0; ai < semanticAliases.length; ai++) uniquePush(candidates, semanticAliases[ai]);
        for (var ci = 0; ci < candidates.length; ci++) {
            var direct = getByPath(this.payload, candidates[ci]);
            if (direct !== undefined) return direct;
        }
        if (this.options.enableDeepKeyFallback) {
            for (var di = 0; di < candidates.length; di++) {
                var keyParts = asPathArray(candidates[di]);
                if (!keyParts.length) continue;
                var nested = deepFindByKey(this.payload, keyParts[keyParts.length - 1], this.options);
                if (nested !== undefined) return nested;
                var nestedInsensitive = deepFindByKeyInsensitive(this.payload, keyParts[keyParts.length - 1], this.options);
                if (nestedInsensitive !== undefined) return nestedInsensitive;
            }
        }
        return undefined;
    };
    CardDataBinder.prototype.getUIValues = function () {
        var values = {};
        var ids = Object.keys(this._indexById);
        for (var i = 0; i < ids.length; i++) {
            var descriptor = this._indexById[ids[i]];
            var value = this._resolveValue(descriptor);
            if (value !== undefined) values[ids[i]] = value;
        }
        return values;
    };
    CardDataBinder.prototype.resolveValueForControlId = function (controlId, descriptorOverrides) {
        if (!controlId) return undefined;
        var descriptor = this._indexById[controlId];
        if (!descriptor) descriptor = normalizeDescriptor(Object.assign({ id: controlId }, descriptorOverrides || {}));
        return this._resolveValue(descriptor);
    };
    CardDataBinder.prototype.applyControlValue = function (controlId, value) {
        if (!controlId) return false;
        var descriptor = this._indexById[controlId] || normalizeDescriptor({ id: controlId });
        var writePath = descriptor.path || descriptor.id;
        var wrote = setByPath(this.payload, writePath, value);
        if (!wrote && isObject(this.payload)) { this.payload[controlId] = value; return true; }
        return wrote;
    };
    global.CardDataBinder = CardDataBinder;
})(typeof window !== "undefined" ? window : this);
