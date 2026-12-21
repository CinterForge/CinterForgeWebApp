(function () {
    var global = (function () { return this; }).call();
    global.CinterCardIO = global.CinterCardIO || {};
})();

CinterCardIO = CinterCardIO || function () { };

CinterCardIO = function (cinter) {
    this.gCinter = cinter;
    this.textureIndex = 0;
    this.templateURL = "";
    this.scene = null;
    this.compositingCanvas = null;

    /*
    Pending JSON blobs to append on the next AppendJSONToCard(...) call.

    Supported entry shape:
        {
            name: "my_blob_name",
            data: <object|string|number|array|boolean|null>
        }
    */
    this.pendingJSONBlobs = [];
};

CinterCardIO.prototype = {

    constructor: CinterCardIO,

    ChoosePreferredScalar: function () {
        var values = Array.prototype.slice.call(arguments);
        for (var i = 0; i < values.length; i++) {
            var value = values[i];
            if (value === undefined || value === null) continue;
            var text = String(value).trim();
            if (!text) continue;
            return text;
        }
        return "";
    },

    ChoosePreferredText: function (primary, secondary, machineName) {
        var machine = String(machineName || "").trim().toLowerCase();
        var candidates = [primary, secondary];
        for (var i = 0; i < candidates.length; i++) {
            var value = candidates[i];
            if (value === undefined || value === null) continue;
            var text = String(value).trim();
            if (!text) continue;
            if (machine && text.toLowerCase() === machine) continue;
            return text;
        }
        return this.ChoosePreferredScalar(primary, secondary);
    },

    NormalizeTemplateName: function (templateName) {
        return String(templateName || "").trim();
    },

    NormalizeLegacyCardMetadata: function (metadata, options) {
        if (!metadata || typeof metadata !== "object") return {};
        var opts = options || {};
        var normalized = metadata;

        // Template UI placeholder text must never become card identity. Drop
        // exactly the literal placeholder before alias normalization/parsing.
        // Any other malformed concrete value still fails.
        ["uci", "UCI", "card_uci", "CardUCI", "cardUCI"].forEach(function (key) {
            if (Object.prototype.hasOwnProperty.call(normalized, key) && String(normalized[key] || "").trim().toUpperCase() === "UCI") {
                delete normalized[key];
            }
        });

        var authoritativeUCI = String(opts.authoritativeUci || normalized.uci || "").trim();
        if (authoritativeUCI === "UCI" || authoritativeUCI === "Number" || authoritativeUCI === "Card Number") {
            authoritativeUCI = "";
        }
        if (authoritativeUCI) {
            normalized.uci = authoritativeUCI;
            var parsed = new UCI(authoritativeUCI);
            normalized.number = String(parsed.number);
            normalized.date = parsed.date_string;
            normalized.uci_publisher = parsed.publisher;
            normalized.uci_type_code = parsed.type_code;
            normalized.uci_identifier = parsed.identifier;
            normalized.language = parsed.language;
        }

        normalized.template_name = this.NormalizeTemplateName(
            normalized.template_name || normalized.template || normalized.template_id || normalized.templateId || ""
        ) || normalized.template_name || "";
        if (normalized.template_name) {
            normalized.template = normalized.template_name;
            normalized.template_id = normalized.template_name;
            normalized.templateId = normalized.template_name;
        }

        normalized.card_title = this.ChoosePreferredScalar(normalized.title, normalized.card_title, normalized.name);
        normalized.title = normalized.card_title || normalized.title || "";

        normalized.prompt_text = this.ChoosePreferredText(normalized.prompt_text, normalized.prompt, normalized.machine_name || (this.gCinter && this.gCinter.gMachineName) || "");
        normalized.prompt = normalized.prompt_text;

        normalized.avoid_text = this.ChoosePreferredText(normalized.avoid_text, normalized.avoid_prompt, normalized.machine_name || (this.gCinter && this.gCinter.gMachineName) || "") || this.ChoosePreferredScalar(normalized.negative_prompt, normalized.negative);
        normalized.avoid_prompt = normalized.avoid_text;

        normalized.style_name = this.ChoosePreferredScalar(normalized.style_name, normalized.style_preset, normalized.style);
        normalized.style_preset = normalized.style_name;

        normalized.model_id = this.ChoosePreferredScalar(normalized.model_id, normalized.model_preset, normalized.model, normalized.model_name);
        normalized.model_preset = normalized.model_id;

        normalized.source_image_strength = this.ChoosePreferredScalar(normalized.source_image_strength, normalized.image_strength_value);
        normalized.image_strength_value = normalized.source_image_strength;

        if (!normalized.source_image_uri) {
            delete normalized.input_image_name;
            delete normalized.input_image_date;
        }

        delete normalized.artwork_framed;
        delete normalized.input_image;
        delete normalized.controlnet_image;

        return normalized;
    },

    GetValueByPath: function (obj, pathLike) {
        var raw = String(pathLike || "").trim();
        if (!raw) return undefined;
        var parts = raw.split(".").filter(function (part) { return !!part; });
        if (!parts.length) return undefined;

        var cursor = obj;
        for (var i = 0; i < parts.length; i++) {
            if (cursor == null) return undefined;
            cursor = cursor[parts[i]];
        }
        return cursor;
    },

    NormalizeFieldKey: function (text) {
        return String(text || "")
            .trim()
            .toLowerCase()
            .replace(/\s+/g, "_")
            .replace(/-/g, "_");
    },

    TryPayloadAliases: function (payload, aliases) {
        if (!payload || !aliases || !aliases.length) return undefined;

        var payloadKeys = Object.keys(payload);
        for (var i = 0; i < aliases.length; i++) {
            var alias = String(aliases[i] || "").trim();
            if (!alias) continue;

            var underscore = alias.replace(/-/g, "_");
            var hyphen = alias.replace(/_/g, "-");

            if (Object.prototype.hasOwnProperty.call(payload, alias)) return payload[alias];
            if (Object.prototype.hasOwnProperty.call(payload, underscore)) return payload[underscore];
            if (Object.prototype.hasOwnProperty.call(payload, hyphen)) return payload[hyphen];

            var aliasLower = alias.toLowerCase();
            for (var k = 0; k < payloadKeys.length; k++) {
                if (String(payloadKeys[k]).toLowerCase() === aliasLower) return payload[payloadKeys[k]];
            }
        }

        return undefined;
    },

    GetControlAliasMap: function () {
        return {
            machine_name: ["machine_name", "machine", "host_name"],
            powered_by: ["powered_by", "powered-by"],
            number: ["number", "card_number", "set_number"],
            title: ["title", "card_title", "meta_title", "prompt_title", "name"],
            prompt: ["prompt", "prompt_text", "text_prompt", "positive_prompt"],
            avoid_prompt: ["avoid_prompt", "avoid_text", "negative_prompt", "negative"],
            negative_prompt: ["negative_prompt", "negative", "avoid_text", "avoid_prompt"],
            model: ["model", "model_id", "model_name", "model_preset"],
            model_id: ["model_id", "model", "model_name"],
            model_preset: ["model_preset", "model_id", "model_name", "model"],
            steps: ["steps", "steps_amount", "step_count", "sampler_steps"],
            steps_amount: ["steps_amount", "steps", "step_count", "sampler_steps"],
            match: ["match", "match_amount", "cfg", "cfg_scale", "guidance_scale"],
            match_amount: ["match_amount", "match", "cfg", "cfg_scale", "guidance_scale"],
            cfg: ["cfg", "cfg_scale", "guidance_scale", "match_amount"],
            seed: ["seed", "seed_value", "random_seed"],
            seed_value: ["seed_value", "seed", "random_seed"],
            width: ["width", "image_width", "gen_width"],
            height: ["height", "image_height", "gen_height"],
            style: ["style", "style_name", "style_preset", "style_description"],
            style_name: ["style_name", "style", "style_preset"],
            style_preset: ["style_preset", "style_name", "style", "style_description"],
            template: ["template", "template_name", "template_id", "templateId"],
            template_name: ["template_name", "template", "template_id", "templateId"],
            source_image_strength: ["source_image_strength", "image_strength", "controlnet_image_strength"],
            image_strength_value: ["image_strength_value", "source_image_strength", "image_strength", "controlnet_image_strength"],
            control_weight_value: ["control_weight_value", "control_weight", "controlnet_weight"],
            start: ["start", "controlnet_start"],
            end: ["end", "controlnet_end"],
            uci: ["uci", "UCI", "card_uci", "CardUCI", "cardUCI"]
        };
    },

    ResolvePayloadValueForControl: function (payload, controlId, labelText, dataBinder, ctrl) {
        if (!payload) return undefined;

        var normalizedControlId = this.NormalizeFieldKey(controlId);
        var normalizedLabel = this.NormalizeFieldKey(labelText);
        var aliasMap = this.GetControlAliasMap();

        var aliases = [];
        aliases.push(controlId);
        aliases.push(normalizedControlId);
        if (labelText) aliases.push(labelText);
        if (normalizedLabel) aliases.push(normalizedLabel);

        if (aliasMap[normalizedControlId]) {
            for (var i = 0; i < aliasMap[normalizedControlId].length; i++) aliases.push(aliasMap[normalizedControlId][i]);
        }
        if (normalizedLabel && aliasMap[normalizedLabel]) {
            for (var j = 0; j < aliasMap[normalizedLabel].length; j++) aliases.push(aliasMap[normalizedLabel][j]);
        }

        var resolved = this.TryPayloadAliases(payload, aliases);
        if (resolved !== undefined) return resolved;

        var hint = (normalizedControlId + " " + normalizedLabel).trim();
        var has = function (key) { return Object.prototype.hasOwnProperty.call(payload, key); };

        if (hint.indexOf("title") >= 0) {
            if (has("card_title")) return payload.card_title;
            if (has("title")) return payload.title;
        }
        if (hint.indexOf("prompt") >= 0) {
            if (has("prompt_text")) return payload.prompt_text;
            if (has("prompt")) return payload.prompt;
        }
        if (hint.indexOf("avoid") >= 0 || hint.indexOf("negative") >= 0) {
            if (has("avoid_text")) return payload.avoid_text;
            if (has("avoid_prompt")) return payload.avoid_prompt;
            if (has("negative_prompt")) return payload.negative_prompt;
            if (has("negative")) return payload.negative;
        }
        if (hint.indexOf("step") >= 0) {
            if (has("steps_amount")) return payload.steps_amount;
            if (has("steps")) return payload.steps;
        }
        if (hint.indexOf("match") >= 0 || hint.indexOf("cfg") >= 0 || hint.indexOf("guidance") >= 0) {
            if (has("match_amount")) return payload.match_amount;
            if (has("cfg")) return payload.cfg;
            if (has("guidance_scale")) return payload.guidance_scale;
        }
        if (hint.indexOf("seed") >= 0) {
            if (has("seed_value")) return payload.seed_value;
            if (has("seed")) return payload.seed;
        }

        if (dataBinder && typeof dataBinder.resolveValueForControlId === "function") {
            resolved = dataBinder.resolveValueForControlId(controlId, ctrl);
            if (resolved === undefined && labelText) {
                resolved = dataBinder.resolveValueForControlId(labelText, ctrl);
            }
            if (resolved !== undefined) return resolved;
        }

        return undefined;
    },

    BuildPanelValuesForTemplate: function (templateJson, payload, dataBinder) {
        var values = {};
        var sections = ((((templateJson || {}).cinterui || {}).panel || {}).sections) || [];
        for (var s = 0; s < sections.length; s++) {
            var controls = sections[s] && Array.isArray(sections[s].controls) ? sections[s].controls : [];
            for (var c = 0; c < controls.length; c++) {
                var ctrl = controls[c] || {};
                var controlId = String(ctrl.id || "").trim();
                if (!controlId) continue;

                var labelText = String(ctrl.label || "").trim();
                var resolved = undefined;

                if (ctrl.bind && typeof ctrl.bind === "string") {
                    resolved = this.GetValueByPath(payload, ctrl.bind);
                } else if (ctrl.bind && typeof ctrl.bind === "object" && ctrl.bind.path) {
                    resolved = this.GetValueByPath(payload, ctrl.bind.path);
                }

                if (resolved === undefined) {
                    resolved = this.ResolvePayloadValueForControl(payload, controlId, labelText, dataBinder, ctrl);
                }

                if (resolved !== undefined) values[controlId] = resolved;
            }
        }
        return values;
    },

    HydrateRenderedControlsFromPayload: function (controlsHost, payload, panelRenderer, dataBinder) {
        if (!controlsHost || !payload) return;

        var fields = controlsHost.querySelectorAll("input, textarea, select");
        for (var i = 0; i < fields.length; i++) {
            var field = fields[i];
            if (!field) continue;

            var controlId = String(field.id || field.name || "").trim();
            if (!controlId) continue;

            var group = field.closest ? field.closest(".form-group") : null;
            var labelNode = group ? group.querySelector("label") : null;
            var labelText = labelNode && labelNode.textContent ? labelNode.textContent.trim() : "";

            var resolved = this.ResolvePayloadValueForControl(payload, controlId, labelText, dataBinder);
            if (resolved === undefined || resolved === null) continue;

            if (field.type === "checkbox") {
                field.checked = (resolved === true || resolved === "1" || resolved === 1 || resolved === "true");
            } else if (field.type !== "file") {
                field.value = String(resolved);
            }

            if (panelRenderer && panelRenderer.values) {
                panelRenderer.values[controlId] = (field.type === "checkbox")
                    ? (field.checked ? "1" : "0")
                    : field.value;
            }

            if (field.type === "range") {
                var output = field.parentElement ? field.parentElement.querySelector(".output-value") : null;
                if (output) output.textContent = field.value;
            }
        }
    },

    ApplyPanelChangeToMetadata: function (metadata, changeInfo) {
        if (!metadata || !changeInfo) return metadata || {};

        var fieldId = String(changeInfo.id || "").trim();
        if (!fieldId) return metadata;
        var canonicalFieldId = fieldId.toLowerCase().replace(/[\s-]+/g, "_");
        var value = changeInfo.value;

        /*
        Some template panels include a visible placeholder field whose literal
        value is "UCI" before a generated card UCI has been allocated.  That is
        UI placeholder text, not card metadata.  Ignore exactly that placeholder
        for every known UCI field spelling/case.  This is not legacy recovery:
        malformed concrete UCIs still fail in NormalizeLegacyCardMetadata.
        */
        if ((canonicalFieldId === "uci" || canonicalFieldId === "card_uci") && String(value || "").trim().toUpperCase() === "UCI") {
            return metadata;
        }

        var metadataKey = (canonicalFieldId === "uci" || canonicalFieldId === "card_uci") ? canonicalFieldId : fieldId;
        metadata[metadataKey] = value;

        if (fieldId === "title") metadata.card_title = value;
        if (fieldId === "prompt") metadata.prompt_text = value;
        if (fieldId === "avoid_prompt" || fieldId === "negative_prompt") metadata.avoid_text = value;
        if (fieldId === "style_preset") metadata.style_name = value;
        if (fieldId === "model_preset") metadata.model_id = value;
        if (fieldId === "image_strength_value") metadata.source_image_strength = value;
        if (fieldId === "seed") metadata.seed_value = value;
        if (fieldId === "steps") metadata.steps_amount = value;
        if (fieldId === "match") metadata.match_amount = value;

        if (fieldId === "title-descriptor") metadata.card_title = value;
        if (fieldId === "prompt-textarea-input") metadata.prompt_text = value;
        if (fieldId === "avoid-text-input") metadata.avoid_text = value;
        if (fieldId === "style-select") metadata.style_name = value;
        if (fieldId === "style-descriptor") metadata.style_description = value;
        if (fieldId === "model-select") metadata.model_id = value;
        if (fieldId === "template-select") metadata.template_name = value;
        if (fieldId === "source-strength-input") metadata.source_image_strength = value;
        if (fieldId === "seed-input") metadata.seed_value = value;
        if (fieldId === "steps-range") metadata.steps_amount = value;
        if (fieldId === "match-range") metadata.match_amount = value;
        if (fieldId === "source-image-uri") metadata.source_image_uri = value;
        if (fieldId === "controlnet-image-uri") metadata.controlnet_image_uri = value;

        if (fieldId === "title-descriptor") metadata.title = metadata.card_title;
        if (fieldId === "prompt-textarea-input") metadata.prompt = metadata.prompt_text;
        if (fieldId === "avoid-text-input") metadata.avoid_prompt = metadata.avoid_text;
        if (fieldId === "style-select") metadata.style_preset = metadata.style_name;
        if (fieldId === "model-select") metadata.model_preset = metadata.model_id;
        if (fieldId === "template-select") {
            metadata.template = metadata.template_name;
            metadata.template_id = metadata.template_name;
            metadata.templateId = metadata.template_name;
        }
        if (fieldId === "source-strength-input") metadata.image_strength_value = metadata.source_image_strength;

        return this.NormalizeLegacyCardMetadata(metadata, {});
    },

    PrepareEditableMetadataForSave: function (metadata, options) {
        if (!metadata || typeof metadata !== "object") return {};
        var opts = options || {};
        var prepared = this.NormalizeLegacyCardMetadata(metadata, {
            authoritativeUci: opts.authoritativeUci || metadata.uci || ""
        });

        var templateName = this.NormalizeTemplateName(
            opts.templateName ||
            prepared.template_name ||
            prepared.template ||
            prepared.template_id ||
            prepared.templateId ||
            ""
        );

        if (templateName) {
            prepared.template_name = templateName;
            prepared.template = templateName;
            prepared.template_id = templateName;
            prepared.templateId = templateName;
        }

        prepared.date = this.ChoosePreferredScalar(prepared.date, opts.defaultDate);
        prepared.steam_name = this.ChoosePreferredScalar(prepared.steam_name, opts.defaultSteamName);
        prepared.machine_name = this.ChoosePreferredScalar(prepared.machine_name, opts.defaultMachineName);
        prepared.powered_by = this.ChoosePreferredScalar(prepared.powered_by, opts.defaultPoweredBy || "Powered by CinterForge");

        prepared.card_title = this.ChoosePreferredText(prepared.card_title, prepared.title, prepared.machine_name || "");
        prepared.title = prepared.card_title || prepared.title || "";

        prepared.prompt_text = this.ChoosePreferredText(prepared.prompt_text, prepared.prompt, prepared.machine_name || "");
        prepared.prompt = prepared.prompt_text;

        prepared.avoid_text = this.ChoosePreferredText(prepared.avoid_text, prepared.avoid_prompt, prepared.machine_name || "");
        if (!prepared.avoid_text) {
            prepared.avoid_text = this.ChoosePreferredScalar(prepared.negative_prompt, prepared.negative);
        }
        prepared.avoid_prompt = prepared.avoid_text;

        prepared.style_name = this.ChoosePreferredScalar(prepared.style_name, prepared.style_preset, prepared.style);
        prepared.style_preset = prepared.style_name;

        prepared.model_id = this.ChoosePreferredScalar(prepared.model_id, prepared.model_preset, prepared.model, prepared.model_name);
        prepared.model_preset = prepared.model_id;

        prepared.source_image_strength = this.ChoosePreferredScalar(prepared.source_image_strength, prepared.image_strength_value);
        prepared.image_strength_value = prepared.source_image_strength;

        function isNumericLike(value) {
            if (value === undefined || value === null || value === "") return false;
            return /^-?\d+(\.\d+)?$/.test(String(value).trim());
        }

        if (!isNumericLike(prepared.start)) delete prepared.start;
        if (!isNumericLike(prepared.end)) delete prepared.end;
        if (!isNumericLike(prepared.control_weight_value)) delete prepared.control_weight_value;

        if (String(prepared.input_image_name || "").trim() === String(prepared.uci || "").trim()) {
            delete prepared.input_image_name;
        }
        if (String(prepared.input_image_date || "").trim() === String(prepared.uci || "").trim()) {
            delete prepared.input_image_date;
        }

        if (prepared.source_image_uri && !prepared.input_image_name) {
            var sourceBits = String(prepared.source_image_uri).split("/");
            prepared.input_image_name = sourceBits[sourceBits.length - 1] || prepared.source_image_uri;
        }

        if (!prepared.source_image_uri) {
            delete prepared.input_image_name;
            delete prepared.input_image_date;
        }
        delete prepared.controlnet_image_name;
        delete prepared.controlnet_image_date;
        delete prepared.artwork_framed;
        delete prepared.input_image;
        delete prepared.controlnet_image;

        return prepared;
    },

    GetLocalISODateString: function (d) {
        var date = d || new Date();
        var y = date.getFullYear();
        var m = String(date.getMonth() + 1).padStart(2, "0");
        var day = String(date.getDate()).padStart(2, "0");
        return y + "-" + m + "-" + day;
    },

    BuildEditableCardSaveData: function (card, options) {
        if (!card) return null;

        var opts = options || {};
        var metadataSource = (opts.metadata && typeof opts.metadata === "object")
            ? opts.metadata
            : ((card.metadata && typeof card.metadata === "object") ? card.metadata : null);
        if (!metadataSource) return null;

        var metadata = Object.assign({}, metadataSource);
        var saveIntent = String(
            opts.saveIntent ||
            card.save_intent ||
            metadata.save_intent ||
            "overwrite"
        ).trim().toLowerCase();
        var defaultDate = String(opts.defaultDate || this.GetLocalISODateString()).trim();
        var templateName = this.NormalizeTemplateName(
            opts.templateName ||
            metadata.template_name ||
            metadata.template ||
            metadata.template_id ||
            metadata.templateId ||
            ""
        );
        var authoritativeUci = String(opts.authoritativeUci || "").trim();
        if (!authoritativeUci && saveIntent !== "new-card") {
            authoritativeUci = String(
                opts.currentUci ||
                metadata.uci ||
                ""
            ).trim();
        }

        if (typeof opts.mutateMetadata === "function") {
            var maybeMutated = opts.mutateMetadata(metadata, {
                saveIntent: saveIntent,
                templateName: templateName,
                authoritativeUci: authoritativeUci,
                defaultDate: defaultDate
            });
            if (maybeMutated && typeof maybeMutated === "object") {
                metadata = maybeMutated;
            }
        }

        if (saveIntent === "new-card") {
            delete metadata.uci;
            if (!metadata.source_date && metadata.date) {
                metadata.source_date = metadata.date;
            }
            metadata.date = defaultDate;
            delete metadata.number;
            authoritativeUci = "";
        } else if (authoritativeUci) {
            metadata.uci = authoritativeUci;
        }

        if (templateName) {
            metadata.template_name = templateName;
            metadata.template = templateName;
            metadata.template_id = templateName;
            metadata.templateId = templateName;
        }

        metadata = this.PrepareEditableMetadataForSave(metadata, {
            authoritativeUci: authoritativeUci,
            templateName: templateName,
            defaultDate: defaultDate,
            defaultSteamName: opts.defaultSteamName || "",
            defaultMachineName: opts.defaultMachineName || "",
            defaultPoweredBy: opts.defaultPoweredBy || "Powered by CinterForge"
        });

        card.metadata = metadata;
        card.json_string = JSON.stringify(metadata);

        return Object.assign({}, metadata, {
            save_intent: saveIntent,
            source_uci: String(
                opts.sourceUci ||
                metadata.source_uci ||
                metadata.base_uci ||
                metadata.original_uci ||
                authoritativeUci ||
                ""
            ).trim(),
            card_title: metadata.card_title || metadata.title || metadata.name || "",
            template_name: metadata.template_name || templateName,
            prompt_text: metadata.prompt_text || metadata.prompt || "",
            avoid_text: metadata.avoid_text || metadata.avoid_prompt || metadata.negative_prompt || metadata.negative || "",
            style_name: metadata.style_name || metadata.style_preset || metadata.style || "",
            model_id: metadata.model_id || metadata.model_preset || metadata.model || metadata.model_name || "",
            source_image_strength: metadata.source_image_strength || metadata.image_strength_value || "",
            machine_name: metadata.machine_name || opts.defaultMachineName || "",
            powered_by: metadata.powered_by || opts.defaultPoweredBy || "Powered by CinterForge",
            number: metadata.number || opts.number || "",
            art_original: opts.artOriginal !== undefined ? opts.artOriginal : (card.art_original || null),
            source_image: opts.sourceImage !== undefined ? opts.sourceImage : (card.source_image || null),
            source_image_name: metadata.source_image_uri || opts.sourceImageUri || card.source_image_uri || "",
            source_image_uri: metadata.source_image_uri || opts.sourceImageUri || card.source_image_uri || ""
        }, (opts.extraFields && typeof opts.extraFields === "object") ? opts.extraFields : {});
    },

    initialize: function (renderCanvas) {
        this.textureIndex = 0;
        this.templateURL = "";

        this.compositingCanvas = document.createElement('canvas');
        this.compositingCanvas.id = 'CompositingCanvas' + renderCanvas.id;
        this.compositingCanvas.style.border = '0px solid black';
    },

    //img is an image element
    //file is a Blob/File containing the complete card JPEG + payload
    LoadCinterCardFromMemory: function (img, file, callback) {
        var self = this

        function fail(reason, error) {
            console.warn('[CinterCardIO] card decode skipped: ' + reason, error || '');
            if (typeof callback === 'function') {
                try { callback(null); } catch (_) { }
            }
            return false;
        }

        // EXIF.js dereferences image.exifdata internally.  A draft/synthetic
        // collection row may carry a truthy placeholder instead of an actual
        // loaded image element, and catalog-only cards may not have a Blob.
        // Reject those inputs before entering the library so one bad row cannot
        // abort Collection or Forge initialization.
        if (!img || typeof img !== 'object' || typeof file !== 'object' || typeof file.slice !== 'function') {
            return fail('invalid image/blob input');
        }

        try {
            EXIF.getData(img, function () {
                try {
                    const userComment = EXIF.getTag(this, 'UserComment');
                    if (!userComment || typeof userComment.map !== 'function') {
                        fail('missing CinterCard UserComment');
                        return;
                    }
                    const resultString = userComment.map(charCode => String.fromCharCode(charCode)).join('');
                    var offset = Number(resultString.split(': ')[1]);
                    if (!Number.isFinite(offset) || offset < 0 || offset > file.size) {
                        fail('invalid payload offset');
                        return;
                    }
                    const slicedBlob = file.slice(offset);
                    const reader2 = new FileReader();

                    reader2.onerror = function () {
                        fail('payload read failed', reader2.error);
                    };
                    reader2.onload = (event) => {
                        try {
                            const arrayBuffer = event.target.result;
                            const byteArray = new Uint8Array(arrayBuffer);
                            self.ExtractCinterCardParts(byteArray, img, callback);
                        } catch (error) {
                            fail('payload extraction failed', error);
                        }
                    };

                    reader2.onerror = (error) => {
                        console.error("Error reading file:", error);
                    };

                    reader2.readAsArrayBuffer(slicedBlob);
                } catch (error) {
                    fail('EXIF callback failed', error);
                }
            });
        } catch (error) {
            return fail('EXIF decode failed', error);
        }
    },

    ExtractCinterCardParts: function (byteArray, img, callback) {

        //byteArray = Uint8Array(arrayBuffer);

        /*
        # Header
        #
        # Magic number = 8 bytes = "04200420"
        # Header has 3 items - 8 bytes each
        #   
        #   Version
        #   Artowork Width
        #	Artwork Height
        */

        const decoder = new TextDecoder('utf-8');
        const magic = "04200420" //Validate
        var magic_size = 8 //Validate
        var header_size = 24 //Validate
        var version = 2 //Validate
        var artwork_width = 0;
        var artwork_height = 0;
        const card_width = img.width
        const card_height = img.height
        var offset = 0
        var fudgeFactor = 12 ///Yeah.....demo for Ben :-( 

        var magic_read = decoder.decode(byteArray.subarray(0, 8));
        while (magic_read != magic) {
            offset++
            fudgeFactor++
            magic_read = decoder.decode(byteArray.subarray(offset, offset + 8));
        }
        offset += 8
        //console.log("magic_read " + magic_read)

        var header_size_read = this.ReadInt4(byteArray, offset); offset += 4;
        //console.log("header_size_read " + header_size_read);

        var version_read = this.ReadInt4(byteArray, offset); offset += 4;
        //console.log("version_read " + version_read)

        artwork_width = this.ReadInt4(byteArray, offset); offset += 4;
        //console.log("artowork_width " + artwork_width)

        artwork_height = this.ReadInt4(byteArray, offset); offset += 4;
        //console.log("artowork_height " + artwork_height)


        /*
        # Offset Table
        #
        # First four bytes = size of offset table
        #   
        #   Offsets are 8 bit absolute offsets into the file to teh stat of that entry's data
        */

        const offset_table_size = this.ReadInt4(byteArray, offset); offset += 4;
        //console.log("offset_table_size " + offset_table_size)

        var num_offsets = offset_table_size / 8
        if (version_read == 1) {
            //Compensating for bug
            num_offsets = offset_table_size - 8
        }

        var offset_table = []
        if (version_read == 1) {
            var current_offset = offset
            var offset_bug = offset
            for (var i = 0; i < num_offsets; i++) {
                var current_entry = this.ReadInt8(byteArray, offset);
                current_entry -= offset_bug
                current_offset += current_entry
                offset += 8;
                offset_table.push(current_offset)
            }
        } else if (version_read >= 3) {
            // Version 3 offsets are normal payload-relative byte offsets. Do not
            // apply the legacy version-2 +12 compatibility fudge.
            for (var i = 0; i < num_offsets; i++) {
                var current_offset = this.ReadInt8(byteArray, offset); offset += 8;
                offset_table.push(current_offset)
            }
        } else {
            for (var i = 0; i < num_offsets; i++) {
                var current_offset = this.ReadInt8(byteArray, offset) + fudgeFactor; offset += 8;
                offset_table.push(current_offset)
            }
        }

        /*
        # Data
        #
        # First four bytes = size of offset table
        #   
        #   Offsets are 8 bit absolute offsets into the file to the stat of that entry's data
        */
        var returnObject = {}
        // returnObject.json_string = decoder.decode(byteArray.subarray(offset_table[0], offset_table[1])); //Legacy


        returnObject.original_json_string = decoder.decode(byteArray.subarray(offset_table[0], offset_table[1]));
        returnObject.card_properties = JSON.parse(returnObject.original_json_string)

        if (returnObject.card_properties && "state" in returnObject.card_properties) {
            returnObject.json_string = JSON.stringify(returnObject.card_properties.state)
        } else {
            var json_string = returnObject.original_json_string
            returnObject = {}
            returnObject.card_properties = new Object()
            returnObject.card_properties.state = new Object()
            returnObject.card_properties.state = JSON.parse(json_string)
            returnObject.json_string = json_string
        }

        try {
            var normalizedState = this.NormalizeLegacyCardMetadata(returnObject.card_properties.state || {}, {});
            returnObject.card_properties.state = normalizedState;
            returnObject.json_string = JSON.stringify(normalizedState);
        } catch (_) { }

        //console.log("json_string " + returnObject.json_string)

        function payloadBlock(index) {
            if (index < 0 || index + 1 >= offset_table.length) return new Uint8Array(0);
            var start = Math.max(0, offset_table[index]);
            var end = Math.min(byteArray.length, offset_table[index + 1]);
            if (start > end) return new Uint8Array(0);
            return byteArray.subarray(start, end);
        }

        function blobFromBlock(index, mime) {
            var bytes = payloadBlock(index);
            return bytes && bytes.length ? new Blob([bytes], { type: mime || "application/octet-stream" }) : null;
        }

        function looksLikeJPEG(bytes) {
            return bytes && bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
        }

        function looksLikePNG(bytes) {
            return bytes && bytes.length >= 8 &&
                bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
                bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A;
        }

        function looksLikeRasterImage(bytes) {
            return looksLikeJPEG(bytes) || looksLikePNG(bytes);
        }

        function looksLikeJSON(bytes) {
            if (!bytes || !bytes.length) return false;
            try {
                var text = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 32))).trim();
                return text.indexOf("{") === 0 || text.indexOf("[") === 0;
            } catch (_) {
                return false;
            }
        }

        function dataUrlFromBlock(bytes, mime) {
            if (!bytes || !bytes.length) return "";
            var binary = "";
            var chunk = 0x8000;
            for (var bi = 0; bi < bytes.length; bi += chunk) {
                binary += String.fromCharCode.apply(null, bytes.subarray(bi, bi + chunk));
            }
            return "data:" + (mime || "application/octet-stream") + ";base64," + btoa(binary);
        }

        function maybeShowImage(blob) {
            if (!blob || !blob.size) return;
            try { this.ShowImage(URL.createObjectURL(blob)); } catch (_) { }
        }

        if (version_read >= 3) {
            var manifest = {};
            try { manifest = JSON.parse(decoder.decode(payloadBlock(1))); } catch (_) { manifest = {}; }
            var assets = Array.isArray(manifest.assets) ? manifest.assets : [];

            returnObject.thumb_sm = new Blob([], { type: "image/jpeg" });
            returnObject.thumb_m = new Blob([], { type: "image/jpeg" });
            returnObject.thumb_lg = new Blob([], { type: "image/jpeg" });
            returnObject.art_thumb_sm = null;
            returnObject.art_thumb_m = null;
            returnObject.art_thumb_lg = null;
            returnObject.art_original = null;
            returnObject.source_image = null;
            returnObject.source_image_uri = "";
            returnObject.source_image_url = null;
            returnObject.extra_json_blob_entries = [];
            returnObject.extra_json_blobs = {};

            var normalizedAssets = [];
            for (var ai = 0; ai < assets.length; ai++) {
                var asset = assets[ai] || {};
                var blockIndex = Number(asset.block);
                if (!isFinite(blockIndex) || blockIndex < 0 || blockIndex + 1 >= offset_table.length) continue;
                var bytes = payloadBlock(blockIndex);
                var mime = String(asset.mime || "application/octet-stream");
                var role = String(asset.role || "").toLowerCase();
                var type = String(asset.type || asset.kind || "").toLowerCase();
                var isJsonAsset = mime === "application/json" || type === "json" || type === "json_blob";
                // Automation template-card decoding only needs the embedded JSON
                // package description. The authoritative layer pixels are staged
                // separately from Intermediates immediately before rendering.
                // Converting every embedded PSD/card asset to base64 here can
                // transiently require several copies of 40-130 MB payloads and
                // exhaust the WebView while processing a batch of Pack cards.
                var skipBinaryDataUrls = !!this._skipPayloadAssetDataUrls;
                var dataUrl = (!skipBinaryDataUrls || isJsonAsset) ? dataUrlFromBlock(bytes, mime) : "";
                var entry = Object.assign({}, asset, {
                    encoding: dataUrl ? "data-url" : "payload-block"
                });
                if (dataUrl) {
                    entry.dataUrl = dataUrl;
                    entry.dataURL = dataUrl;
                }
                // Retain native binary bytes for a portable Experience model.
                // Its next Save must not fetch a local library path or a data:
                // URL (which may be blocked by the native WebView CSP).
                if (role === "experience-model" && bytes.length) {
                    entry.blob = new Blob([bytes], { type: mime });
                }
                normalizedAssets.push(entry);

                if (type === "card_thumbnail" || role.indexOf("cardthumb") >= 0) {
                    if (role.indexOf("small") >= 0 || /thumb_sm/i.test(asset.path || "")) returnObject.thumb_sm = new Blob([bytes], { type: mime });
                    else if (role.indexOf("medium") >= 0 || /thumb_m/i.test(asset.path || "")) returnObject.thumb_m = new Blob([bytes], { type: mime });
                    else if (role.indexOf("large") >= 0 || /thumb_lg/i.test(asset.path || "")) returnObject.thumb_lg = new Blob([bytes], { type: mime });
                } else if (type === "artwork_thumbnail" || role.indexOf("artthumb") >= 0) {
                    if (role.indexOf("small") >= 0) returnObject.art_thumb_sm = new Blob([bytes], { type: mime });
                    else if (role.indexOf("medium") >= 0) returnObject.art_thumb_m = new Blob([bytes], { type: mime });
                    else if (role.indexOf("large") >= 0) returnObject.art_thumb_lg = new Blob([bytes], { type: mime });
                } else if (type === "artwork_original" || role === "artworkoriginal") {
                    returnObject.art_original = new Blob([bytes], { type: mime });
                } else if (type === "source_image" || role === "sourceimage" || role === "experiencesourceimageartwork") {
                    // Source-image artwork is a document-level semantic, not a
                    // plugin-private transient. EXPERIENCE-TCG persists its
                    // selected artwork with the explicit role below; decode it
                    // into the normal card source-image fields so every Forge
                    // consumer sees the same loaded image after reopening.
                    returnObject.source_image = new Blob([bytes], { type: mime });
                    returnObject.source_image_uri = asset.path || asset.name || "";
                    returnObject.source_image_url = dataUrl;
                } else if (mime === "application/json" || type === "json" || type === "json_blob") {
                    try {
                        var text = decoder.decode(bytes);
                        var parsed = JSON.parse(text);
                        returnObject.extra_json_blob_entries.push({ block_index: blockIndex, text: text, json: parsed });
                        if (role) returnObject.extra_json_blobs[role] = parsed;
                        if (/asset_list|assets/i.test(role)) returnObject.extra_json_blobs.asset_list = parsed;
                        if (/package_manifest|manifest/i.test(role)) returnObject.extra_json_blobs.package_manifest = parsed;
                    } catch (_) { }
                }
            }

            // Preserve the new one-list representation in the same shape that
            // existing package helpers already consume. Keep the template-card
            // package manifest separate from the v3 payload asset manifest;
            // otherwise package readers can pick card_json instead of the
            // renderable PSD/template JSON and the compositor has no layers.
            returnObject.extra_json_blobs.asset_list = normalizedAssets;
            returnObject.extra_json_blobs.assets = normalizedAssets;
            returnObject.extra_json_blobs.asset_manifest = manifest;
            if (!returnObject.extra_json_blobs.package_manifest) {
                returnObject.extra_json_blobs.package_manifest = manifest;
            }
            returnObject.card_properties.asset_manifest = manifest;
            returnObject.file = byteArray;
            returnObject.img = img;
            returnObject._magic = magic_read;
            returnObject._header_size_read = header_size_read;
            returnObject._version_read = version_read;
            returnObject._artwork_width = artwork_width;
            returnObject._artwork_height = artwork_height;
            returnObject._offset_table = offset_table.slice();
            returnObject._num_offsets = num_offsets;
            callback(returnObject);
            return;
        }

        /*
        Legacy payload layout:
            0 metadata
            1 card thumb small
            2 artwork thumb small
            3 card thumb medium
            4 artwork thumb medium
            5 card thumb large
            6 artwork thumb large
            7 artwork original
            8 optional source image or first package JSON

        Character cards may now omit artwork entirely:
            0 metadata
            1 card thumb small
            2 card thumb medium
            3 card thumb large
            4+ package/asset JSON blocks

        Detect that compact no-artwork layout at load time so missing artwork
        blocks do not shift thumbnails or asset blobs into the wrong fields.
        */
        var compactNoArtworkLayout =
            offset_table.length < 8 ||
            (
                looksLikeRasterImage(payloadBlock(1)) &&
                looksLikeRasterImage(payloadBlock(2)) &&
                looksLikeRasterImage(payloadBlock(3)) &&
                (offset_table.length <= 5 || looksLikeJSON(payloadBlock(4)) || !looksLikeRasterImage(payloadBlock(4)))
            );

        var firstExtraJSONBlockIndex = 9;

        if (compactNoArtworkLayout) {
            returnObject.thumb_sm = blobFromBlock(1, "image/jpeg") || new Blob([], { type: "image/jpeg" });
            returnObject.thumb_m = blobFromBlock(2, "image/jpeg") || new Blob([], { type: "image/jpeg" });
            returnObject.thumb_lg = blobFromBlock(3, "image/jpeg") || new Blob([], { type: "image/jpeg" });

            returnObject.art_thumb_sm = null;
            returnObject.art_thumb_m = null;
            returnObject.art_thumb_lg = null;
            returnObject.art_original = null;
            firstExtraJSONBlockIndex = 4;
        } else {
            returnObject.thumb_sm = blobFromBlock(1, "image/jpeg") || new Blob([], { type: "image/jpeg" });
            returnObject.art_thumb_sm = blobFromBlock(2, "image/jpeg");
            returnObject.thumb_m = blobFromBlock(3, "image/jpeg") || new Blob([], { type: "image/jpeg" });
            returnObject.art_thumb_m = blobFromBlock(4, "image/jpeg");
            returnObject.thumb_lg = blobFromBlock(5, "image/jpeg") || new Blob([], { type: "image/jpeg" });
            returnObject.art_thumb_lg = blobFromBlock(6, "image/jpeg");
            returnObject.art_original = blobFromBlock(7, "image/jpeg");
            firstExtraJSONBlockIndex = 8;

            var block8 = payloadBlock(8);
            if (looksLikeRasterImage(block8)) {
                returnObject.source_image = new Blob([block8], { type: "image/jpeg" });
                firstExtraJSONBlockIndex = 9;
            }
        }

        maybeShowImage.call(this, returnObject.thumb_sm);
        maybeShowImage.call(this, returnObject.art_thumb_sm);
        maybeShowImage.call(this, returnObject.thumb_m);
        maybeShowImage.call(this, returnObject.art_thumb_m);
        maybeShowImage.call(this, returnObject.thumb_lg);
        maybeShowImage.call(this, returnObject.art_thumb_lg);
        maybeShowImage.call(this, returnObject.art_original);

        returnObject.file = byteArray;
        returnObject.img = img;

        /*
        Preserve raw format metadata for round-trip rebuild operations.
        */
        returnObject._magic = magic_read;
        returnObject._header_size_read = header_size_read;
        returnObject._version_read = version_read;
        returnObject._artwork_width = artwork_width;
        returnObject._artwork_height = artwork_height;
        returnObject._offset_table = offset_table.slice();
        returnObject._num_offsets = num_offsets;
        returnObject._compact_no_artwork_layout = compactNoArtworkLayout;

        /*
        Collect any extra payload blocks beyond the known legacy ranges.

        Extra blocks are decoded as UTF-8 text when possible and then parsed as
        JSON when possible. Blocks that follow the envelope shape
        { "__cinter_json_blob__": true, "name": "...", "data": ... }
        are surfaced in extra_json_blobs by name.
        */
        returnObject.extra_json_blob_entries = [];
        returnObject.extra_json_blobs = {};

        for (var extraIndex = firstExtraJSONBlockIndex; extraIndex < offset_table.length - 1; extraIndex++) {
            try {
                var extraBytes = payloadBlock(extraIndex);
                if (!extraBytes || !extraBytes.length) continue;
                var extraText = decoder.decode(extraBytes);
                var extraParsed = null;

                try {
                    extraParsed = JSON.parse(extraText);
                } catch (_) { }

                var extraEntry = {
                    block_index: extraIndex,
                    text: extraText,
                    json: extraParsed
                };

                returnObject.extra_json_blob_entries.push(extraEntry);

                if (extraParsed &&
                    typeof extraParsed === "object" &&
                    extraParsed.__cinter_json_blob__ === true &&
                    typeof extraParsed.name === "string") {
                    returnObject.extra_json_blobs[extraParsed.name] = extraParsed.data;
                }
            } catch (_) { }
        }

        if (returnObject.source_image && returnObject.source_image.size) {
            var objectJSON = JSON.parse(returnObject.json_string);
            var file_name = objectJSON.source_image_uri || "";
            var self = this;
            const reader = new FileReader();
            reader.onloadend = () => {
                returnObject.source_image_url = reader.result;
                //TODO: This may not be an image - check the file_name extension
                var extension = file_name.split('.').pop();
                if (file_name && extension != "zip") {
                    self.gCinter.importedImages = {};
                    self.gCinter.importedImages[file_name] = self.gCinter.importedImages[file_name] || {};
                    self.gCinter.importedImages[file_name].file_info = { name: file_name };
                    self.gCinter.importedImages[file_name].file = returnObject.source_image_url;
                }
                if (callback) callback(returnObject);
            };
            reader.readAsDataURL(returnObject.source_image);
        } else {
            returnObject.source_image = null;
            returnObject.source_image_uri = "";
            returnObject.source_image_url = null;
            this.importedImages = {};
            callback(returnObject);
        }
        // 	newTab.focus();
        // } else {
        // 	// Handle cases where the browser might block pop-ups
        // 	alert('Please allow pop-ups for this website to view the image in a new tab.');
        // }
        URL.revokeObjectURL(imageUrl)
    },

    ParseTemplateCandidate: function (value) {
        if (!value) return null;
        if (typeof value === "string") {
            var trimmed = value.trim();
            if (!trimmed) return null;
            try {
                value = JSON.parse(trimmed);
            } catch (_) {
                return null;
            }
        }
        return this.IsTemplateLikeObject(value) ? value : null;
    },

    IsTemplateLikeObject: function (value) {
        if (!value || typeof value !== "object") return false;
        if (Array.isArray(value.layers) && value.layers.length >= 0) return true;
        if (value.views && typeof value.views === "object") return true;
        if (value.document && typeof value.document === "object") return true;
        if (value.cinterui && typeof value.cinterui === "object") return true;
        return false;
    },

    ExtractDataUrlFromAssetValue: function (value) {
        if (!value) return "";
        if (typeof value === "string") {
            return value.startsWith("data:") ? value : "";
        }
        if (typeof value !== "object") return "";

        var direct = [
            value.dataUrl,
            value.dataURL,
            value.url,
            value.src,
            value.href,
            value.value
        ];
        for (var i = 0; i < direct.length; i++) {
            if (typeof direct[i] === "string" && direct[i].startsWith("data:")) {
                return direct[i];
            }
        }
        return "";
    },

    CollectEmbeddedTemplateAssets: function (source, assetMap, prefix, depth) {
        if (!source || typeof source !== "object") return;
        if ((depth || 0) > 8) return;

        var self = this;
        var basePrefix = prefix ? String(prefix) : "";

        function registerAsset(name, value, aliases) {
            if (!name || !value) return;
            assetMap[name] = value;

            var normalized = String(name).replace(/^\.?\//, "");
            assetMap[normalized] = value;

            var baseName = normalized.split("/").pop();
            if (baseName) assetMap[baseName] = value;

            if (Array.isArray(aliases)) {
                for (var ai = 0; ai < aliases.length; ai++) {
                    var alias = aliases[ai];
                    if (!alias) continue;
                    assetMap[String(alias)] = value;
                }
            }
        }

        if (Array.isArray(source)) {
            for (var i = 0; i < source.length; i++) {
                self.CollectEmbeddedTemplateAssets(source[i], assetMap, basePrefix, (depth || 0) + 1);
            }
            return;
        }

        var directDataUrl = this.ExtractDataUrlFromAssetValue(source);
        if (directDataUrl) {
            var assetName = source.name || source.id || source.key || source.path || source.file || source.filename || basePrefix;
            var aliases = [source.path, source.file, source.filename, source.id, source.key, source.name];
            registerAsset(assetName, directDataUrl, aliases);
        }

        for (var key in source) {
            if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
            var value = source[key];
            if (!value) continue;

            var nextPrefix = basePrefix ? (basePrefix + "/" + key) : key;
            var nestedDataUrl = this.ExtractDataUrlFromAssetValue(value);
            if (nestedDataUrl) {
                var nestedAliases = [];
                if (value && typeof value === "object") {
                    nestedAliases = [value.path, value.file, value.filename, value.id, value.key, value.name];
                }
                registerAsset(key, nestedDataUrl, nestedAliases.concat([nextPrefix]));
                continue;
            }

            if (typeof value === "object") {
                this.CollectEmbeddedTemplateAssets(value, assetMap, nextPrefix, (depth || 0) + 1);
            }
        }
    },

    NormalizeEmbeddedAssetList: function (value) {
        var source = value;
        if (!source) return [];
        if (typeof source === "string") {
            try {
                source = JSON.parse(source);
            } catch (_) {
                return [];
            }
        }
        if (!Array.isArray(source)) return [];

        var assets = [];
        for (var i = 0; i < source.length; i++) {
            var item = source[i];
            if (!item || typeof item !== "object") continue;
            var pathValue = String(item.path || item.id || item.name || ("asset_" + i));
            var mime = String(item.mime || "");
            assets.push({
                id: String(item.id || pathValue),
                path: pathValue,
                name: String(item.name || pathValue.split("/").pop() || pathValue),
                mime: mime,
                kind: String(item.kind || (mime.indexOf("image/") === 0 ? "image" : "file")),
                role: String(item.role || ""),
                encoding: String(item.encoding || ""),
                size: Number(item.size || 0),
                dataUrl: this.ExtractDataUrlFromAssetValue(item),
                metadata: item.metadata && typeof item.metadata === "object" ? item.metadata : {}
            });
        }
        return assets;
    },

    BuildAssetMapFromList: function (assetList) {
        var assetMap = {};
        var register = function (key, asset) {
            if (!key || !asset || !asset.dataUrl) return;
            assetMap[String(key)] = asset.dataUrl;
        };

        for (var i = 0; i < assetList.length; i++) {
            var asset = assetList[i];
            if (!asset || !asset.dataUrl) continue;
            register(asset.id, asset);
            register(asset.path, asset);
            register(String(asset.path || "").replace(/^\.?\//, ""), asset);
            register(asset.name, asset);
        }
        return assetMap;
    },

    BuildAssetEntryMapFromList: function (assetList) {
        var assetEntryMap = {};
        var register = function (key, asset) {
            if (!key || !asset) return;
            assetEntryMap[String(key)] = asset;
        };

        for (var i = 0; i < assetList.length; i++) {
            var asset = assetList[i];
            if (!asset) continue;
            register(asset.id, asset);
            register(asset.path, asset);
            register(String(asset.path || "").replace(/^\.?\//, ""), asset);
            register(asset.name, asset);
        }
        return assetEntryMap;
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

    ParseJSONAssetEntry: function (asset) {
        if (!asset || !asset.dataUrl) return null;
        var text = this.DecodeDataUrlText(asset.dataUrl);
        if (!text) return null;
        try {
            return JSON.parse(text);
        } catch (_) {
            return null;
        }
    },

    ReportPackageFatalOnce: function (key, message, data) {
        this._packageFatalLogKeys = this._packageFatalLogKeys || {};
        var k = String(key || message || "package-fatal");
        if (this._packageFatalLogKeys[k]) return;
        this._packageFatalLogKeys[k] = true;
        console.error(message, data || {});
    },

    FindCardPackageDefinitionAsset: function (cardPackage) {
        if (!cardPackage) return null;

        var manifest = cardPackage.manifest || {};
        var assetEntries = cardPackage.asset_entries || cardPackage.assetEntries || {};
        var entrypoints = manifest.entrypoints || {};
        var roles = manifest.roles || {};
        var candidates = [];

        if (entrypoints.definition) candidates.push(entrypoints.definition);
        if (cardPackage.card && cardPackage.card.entry_asset_id) candidates.push(cardPackage.card.entry_asset_id);

        var roleCandidates = [
            roles["template-definition"],
            roles["template_definition"],
            roles["definition"],
            roles["properties-json"],
            roles["properties_json"],
            roles["template-json"],
            roles["template_json"],
            roles["json"]
        ];
        for (var ri = 0; ri < roleCandidates.length; ri++) {
            var roleList = roleCandidates[ri];
            if (!Array.isArray(roleList)) continue;
            for (var rj = 0; rj < roleList.length; rj++) {
                candidates.push(roleList[rj]);
            }
        }

        for (var i = 0; i < candidates.length; i++) {
            var candidate = candidates[i];
            if (!candidate) continue;
            var direct = assetEntries[candidate] || assetEntries[String(candidate).replace(/^\.?\//, "")];
            if (direct) return direct;
        }

        var assets = Array.isArray(cardPackage.assets) ? cardPackage.assets : [];
        for (var ai = 0; ai < assets.length; ai++) {
            var asset = assets[ai];
            if (!asset) continue;
            if (asset.role === "template-definition") return asset;
        }

        for (var aj = 0; aj < assets.length; aj++) {
            var jsonAsset = assets[aj];
            if (!jsonAsset) continue;
            if (jsonAsset.mime === "application/json") return jsonAsset;
        }

        return null;
    },

    // The Plugins producer embeds <template-name>.svg in the JPEG payload.
    // Card data and auxiliary assets are not alternative template definitions.
    GetSVGTemplateBundle: function (cardData, templateName) {
        const name = String(templateName || "").trim();
        if (!name || /[\\/]/.test(name)) {
            throw new Error("Invalid SVG template name: " + name);
        }
        const cardPackage = this.GetCardPackage(cardData);
        if (!cardPackage) throw new Error("Missing Card package: " + name);
        const expectedPath = name + ".svg";
        // Installed template Cards use the root filename; saved portable Cards
        // embed the very same asset beneath template/. Reject ambiguous pairs.
        const matches = cardPackage.assets.filter(asset =>
            asset.path === expectedPath || asset.path === "template/" + expectedPath);
        if (matches.length !== 1 || matches[0].mime !== "image/svg+xml") {
            throw new Error("Expected exactly one SVG template asset: " + expectedPath);
        }
        const definitionAsset = matches[0];
        const svgSource = this.DecodeDataUrlText(definitionAsset.dataUrl);
        const document = new DOMParser().parseFromString(svgSource, "image/svg+xml");
        const root = document.documentElement;
        if (document.querySelector("parsererror") || root.localName !== "svg" ||
            root.namespaceURI !== "http://www.w3.org/2000/svg") {
            throw new Error("Invalid embedded SVG template: " + expectedPath);
        }
        const controls = root.getElementsByTagNameNS(
            "http://www.cfvector.org/namespaces/cfvector", "cinterui");
        if (controls.length > 1) throw new Error("Duplicate SVG panel definitions: " + name);
        let template = null;
        if (controls.length === 1) {
            const cinterui = JSON.parse(controls[0].textContent);
            if (!cinterui || !cinterui.panel || !Array.isArray(cinterui.panel.sections)) {
                throw new Error("Invalid SVG panel definition: " + name);
            }
            // The panel consumes structured control data, not a JSON artwork layout.
            template = { template_name: name, cinterui: cinterui };
        }
        return {
            cacheKey: "template-card://" + name,
            templateName: name,
            svgSource: svgSource,
            template: template,
            assets: cardPackage.asset_map,
            assetEntries: cardPackage.asset_entries,
            package: cardPackage,
            definitionAsset: definitionAsset,
            card: cardData
        };
    },

    GetCardPackageBundle: function (cardData) {
        if (!cardData || typeof cardData !== "object") return null;
        if (cardData.__cardPackageBundle) return cardData.__cardPackageBundle;

        var cardPackage = this.GetCardPackage(cardData);
        if (!cardPackage) return null;

        var extra = cardData.extra_json_blobs || {};
        var definitionAsset = this.FindCardPackageDefinitionAsset(cardPackage);
        var template = this.ParseJSONAssetEntry(definitionAsset);

        if (!template) {
            template = this.ParseTemplateCandidate(extra.template_json) ||
                this.ParseTemplateCandidate(extra.templateJson) ||
                this.ParseTemplateCandidate(extra.template) ||
                this.ParseTemplateCandidate(extra.card_json);
        }

        if (!template) return null;

        var manifest = cardPackage.manifest || {};
        var meta = cardPackage.card || cardData.card_properties || {};
        var cacheId =
            manifest.package_id ||
            meta.card_id ||
            meta.uci ||
            meta.template_name ||
            meta.template ||
            meta.template_id ||
            meta.templateId ||
            ("card-package-" + Math.random().toString(36).slice(2));

        cardData.__cardPackageBundle = {
            cacheKey: "embedded-package://" + cacheId,
            remoteUrl: null,
            template: template,
            assets: cardPackage.asset_map || {},
            assetEntries: cardPackage.asset_entries || {},
            package: cardPackage,
            definitionAsset: definitionAsset || null,
            card: cardData
        };

        return cardData.__cardPackageBundle;
    },

    /*
    Builds the normalized Cinter card package object from parsed card data.

    This is the shared storage/runtime shape for web consumers. It is not a UI
    view-model and should stay generic enough to mirror the native/AR readers.
    */
    GetCardPackage: function (cardData) {
        if (!cardData || typeof cardData !== "object") return null;
        if (cardData.__cardPackage) return cardData.__cardPackage;

        var cardProps = cardData.card_properties || {};
        var state = cardProps.state || {};
        var extra = cardData.extra_json_blobs || {};
        var packageManifest = extra.package_manifest || extra.packageManifest || null;
        var cardJSON = extra.card_json || extra.cardJson || state || cardProps || null;
        var assetList = this.NormalizeEmbeddedAssetList(extra.asset_list || extra.assetList || extra.assets || extra.template_assets);
        var assetMap = this.BuildAssetMapFromList(assetList);
        var assetEntryMap = this.BuildAssetEntryMapFromList(assetList);

        cardData.__cardPackage = {
            card: cardJSON,
            manifest: packageManifest,
            assets: assetList,
            asset_entries: assetEntryMap,
            assetEntries: assetEntryMap,
            asset_map: assetMap,
            assetMap: assetMap
        };

        return cardData.__cardPackage;
    },

    /*
    Transitional helper for the existing web template runtime.

    This adapts the generic card package into the older embedded-template
    bundle shape so current compositor/plugin code can keep working while we
    migrate interpretation into plugin-owned package logic.
    */
    GetEmbeddedTemplateBundle: function (cardData) {
        if (!cardData || typeof cardData !== "object") return null;
        if (cardData.__embeddedTemplateBundle) return cardData.__embeddedTemplateBundle;

        var cardPackage = this.GetCardPackage(cardData);
        var candidates = [];
        var cardProps = cardData.card_properties || {};
        var state = cardProps.state || {};
        var extra = cardData.extra_json_blobs || {};

        candidates.push(this.ParseTemplateCandidate(extra.template_json));
        candidates.push(this.ParseTemplateCandidate(extra.templateJson));
        candidates.push(this.ParseTemplateCandidate(extra.template));
        candidates.push(this.ParseTemplateCandidate(extra.json));
        candidates.push(this.ParseTemplateCandidate(extra.card_json));
        candidates.push(this.ParseTemplateCandidate(cardData.original_json_string));
        candidates.push(this.ParseTemplateCandidate(cardData.json_string));
        candidates.push(this.ParseTemplateCandidate(cardProps.template));
        candidates.push(this.ParseTemplateCandidate(cardProps.header && cardProps.header.template));
        candidates.push(this.ParseTemplateCandidate(state.template));
        candidates.push(this.ParseTemplateCandidate(state.header && state.header.template));

        var template = null;
        for (var i = 0; i < candidates.length; i++) {
            if (candidates[i]) {
                template = candidates[i];
                break;
            }
        }
        if (!template) return null;

        var assetMap = (cardPackage && cardPackage.asset_map) ? Object.assign({}, cardPackage.asset_map) : {};
        this.CollectEmbeddedTemplateAssets(extra.asset_list, assetMap, "asset_list", 0);
        this.CollectEmbeddedTemplateAssets(extra.assets, assetMap, "assets", 0);
        this.CollectEmbeddedTemplateAssets(extra.template_assets, assetMap, "template_assets", 0);
        this.CollectEmbeddedTemplateAssets(extra.header, assetMap, "header", 0);
        this.CollectEmbeddedTemplateAssets(cardProps.header, assetMap, "header", 0);
        this.CollectEmbeddedTemplateAssets(state.header, assetMap, "state_header", 0);
        this.CollectEmbeddedTemplateAssets(template.header, assetMap, "template_header", 0);
        this.CollectEmbeddedTemplateAssets(template.assets, assetMap, "template_assets", 0);

        var meta = state && typeof state === "object" ? state : {};
        var cacheId =
            meta.uci ||
            cardProps.uci ||
            meta.template_name ||
            meta.template ||
            meta.template_id ||
            meta.templateId ||
            ("card-" + Math.random().toString(36).slice(2));

        cardData.__embeddedTemplateBundle = {
            cacheKey: "embedded-template://" + cacheId,
            template: template,
            assets: assetMap,
            card: cardData
        };

        return cardData.__embeddedTemplateBundle;
    },

    /*
    Queue management for JSON blobs that should be appended on the next
    AppendJSONToCard(...) call.
    */

    ClearPendingJSONBlobs: function () {
        this.pendingJSONBlobs = [];
    },

    /*
    Adds one named JSON blob to the pending append queue.

    Example:
        cardIO.AddJSONBlobForAppend("universe_rules", { ... });
    */
    AddJSONBlobForAppend: function (name, data) {
        this.pendingJSONBlobs = this.pendingJSONBlobs || [];
        this.pendingJSONBlobs.push({
            name: String(name || ""),
            data: data
        });
    },

    /*
    Replaces the pending append queue.

    Supported inputs:
        - array of { name, data }
        - plain object where each key becomes a blob name
    */
    SetPendingJSONBlobs: function (entries) {
        this.pendingJSONBlobs = [];

        if (Array.isArray(entries)) {
            for (var i = 0; i < entries.length; i++) {
                var e = entries[i];
                if (!e) continue;
                this.pendingJSONBlobs.push({
                    name: String(e.name || ""),
                    data: e.data
                });
            }
            return;
        }

        if (entries && typeof entries === "object") {
            for (var k in entries) {
                if (!Object.prototype.hasOwnProperty.call(entries, k)) continue;
                this.pendingJSONBlobs.push({
                    name: String(k),
                    data: entries[k]
                });
            }
        }
    },

    /*
    Reads the payload start offset from the EXIF UserComment field of the
    supplied image element.
    */
    GetCinterCardPayloadOffsetFromImage: function (img) {
        return new Promise((resolve, reject) => {
            try {
                EXIF.getData(img, function () {
                    try {
                        const userComment = EXIF.getTag(this, 'UserComment');
                        if (!userComment) {
                            reject(new Error("UserComment EXIF tag not found"));
                            return;
                        }

                        const resultString = userComment.map(charCode => String.fromCharCode(charCode)).join('');
                        const offset = Number(resultString.split(': ')[1]);

                        if (!isFinite(offset) || offset < 0) {
                            reject(new Error("Invalid payload offset in EXIF UserComment"));
                            return;
                        }

                        resolve(offset);
                    } catch (e) {
                        reject(e);
                    }
                });
            } catch (e) {
                reject(e);
            }
        });
    },

    /*
    Reads a Blob/File into Uint8Array.
    */
    BlobToUint8Array: function (blob) {
        return new Promise((resolve, reject) => {
            try {
                const reader = new FileReader();
                reader.onload = function (event) {
                    resolve(new Uint8Array(event.target.result));
                };
                reader.onerror = function (error) {
                    reject(error);
                };
                reader.readAsArrayBuffer(blob);
            } catch (e) {
                reject(e);
            }
        });
    },

    /*
    Converts a string to UTF-8 bytes.
    */
    StringToUtf8Bytes: function (text) {
        return new TextEncoder().encode(String(text));
    },

    /*
    Concatenates multiple Uint8Array instances into one.
    */
    ConcatUint8Arrays: function (arrays) {
        var total = 0;
        for (var i = 0; i < arrays.length; i++) {
            total += arrays[i].length;
        }

        var out = new Uint8Array(total);
        var offset = 0;

        for (var j = 0; j < arrays.length; j++) {
            out.set(arrays[j], offset);
            offset += arrays[j].length;
        }

        return out;
    },

    /*
    Writes a 4-byte little-endian integer.
    */
    WriteInt4LE: function (value) {
        var out = new Uint8Array(4);
        var v = Number(value) | 0;
        out[0] = (v & 0xFF);
        out[1] = ((v >>> 8) & 0xFF);
        out[2] = ((v >>> 16) & 0xFF);
        out[3] = ((v >>> 24) & 0xFF);
        return out;
    },

    /*
    Writes an 8-byte little-endian unsigned integer.
    Stored as BigInt so the layout matches ReadInt8(...).
    */
    WriteInt8LE: function (value) {
        var out = new Uint8Array(8);
        var view = new DataView(out.buffer);
        view.setBigUint64(0, BigInt(Math.max(0, Number(value))), true);
        return out;
    },

    /*
    Builds a version-2 payload from the supplied parsed card parts plus any
    additional appended JSON blob envelopes.

    Offset-writing rule:
        The current reader adds a +12 fudge factor for version >= 2 payloads.
        To preserve compatibility with the existing parser, offsets are written
        as (actualBlockStart - 12).
    */
    BuildCinterCardPayload: async function (parts, extraEnvelopeTexts) {
        const magicBytes = this.StringToUtf8Bytes("04200420");
        const version = 2;
        const headerSize = parts && parts._header_size_read ? parts._header_size_read : 24;
        const artworkWidth = parts && parts._artwork_width != null ? parts._artwork_width : ((parts && parts.img) ? parts.img.width : 0);
        const artworkHeight = parts && parts._artwork_height != null ? parts._artwork_height : ((parts && parts.img) ? parts.img.height : 0);

        /*
        Preserve the existing known blocks in order.
        */
        const blockBytes = [];

        blockBytes.push(this.StringToUtf8Bytes(parts.json_string || ""));

        if (parts.thumb_sm) blockBytes.push(await this.BlobToUint8Array(parts.thumb_sm));
        if (parts.art_thumb_sm) blockBytes.push(await this.BlobToUint8Array(parts.art_thumb_sm));
        if (parts.thumb_m) blockBytes.push(await this.BlobToUint8Array(parts.thumb_m));
        if (parts.art_thumb_m) blockBytes.push(await this.BlobToUint8Array(parts.art_thumb_m));
        if (parts.thumb_lg) blockBytes.push(await this.BlobToUint8Array(parts.thumb_lg));
        if (parts.art_thumb_lg) blockBytes.push(await this.BlobToUint8Array(parts.art_thumb_lg));
        if (parts.art_original) blockBytes.push(await this.BlobToUint8Array(parts.art_original));

        if (parts.source_image) {
            blockBytes.push(await this.BlobToUint8Array(parts.source_image));
        }

        /*
        Preserve any already-appended extra JSON blocks that were found in the
        original card, then append any newly requested blocks after them.
        */
        if (parts.extra_json_blob_entries && parts.extra_json_blob_entries.length) {
            for (var i = 0; i < parts.extra_json_blob_entries.length; i++) {
                blockBytes.push(this.StringToUtf8Bytes(parts.extra_json_blob_entries[i].text || ""));
            }
        }

        if (Array.isArray(extraEnvelopeTexts)) {
            for (var j = 0; j < extraEnvelopeTexts.length; j++) {
                blockBytes.push(this.StringToUtf8Bytes(extraEnvelopeTexts[j]));
            }
        }

        const offsetCount = blockBytes.length + 1;
        const offsetTableSize = offsetCount * 8;

        /*
        Fixed layout before block data begins:
            magic(8)
            header_size(4)
            version(4)
            artwork_width(4)
            artwork_height(4)
            offset_table_size(4)
            offsets(offsetCount * 8)
        */
        const headerBytes = this.ConcatUint8Arrays([
            magicBytes,
            this.WriteInt4LE(headerSize),
            this.WriteInt4LE(version),
            this.WriteInt4LE(artworkWidth),
            this.WriteInt4LE(artworkHeight),
            this.WriteInt4LE(offsetTableSize)
        ]);

        const dataStart = headerBytes.length + offsetTableSize;

        /*
        Build the absolute block starts, then write stored offsets using
        (actualStart - 12) so the current parser reconstructs them correctly.
        */
        const actualOffsets = [];
        var running = dataStart;

        for (var k = 0; k < blockBytes.length; k++) {
            actualOffsets.push(running);
            running += blockBytes[k].length;
        }
        actualOffsets.push(running);

        const storedOffsetBytes = [];
        for (var m = 0; m < actualOffsets.length; m++) {
            storedOffsetBytes.push(this.WriteInt8LE(actualOffsets[m] - 12));
        }

        const payload = this.ConcatUint8Arrays([
            headerBytes,
            this.ConcatUint8Arrays(storedOffsetBytes),
            this.ConcatUint8Arrays(blockBytes)
        ]);

        return payload;
    },

    /*
    Appends pending JSON blobs to the card payload and returns a new combined
    card Blob through callback.

    Usage:
        cardIO.AddJSONBlobForAppend("universe_rules", {...});
        cardIO.AddJSONBlobForAppend("scene_state", {...});
        cardIO.AppendJSONToCard(img, file, function (newCardBlob, parts) {
            Cinter.SaveCardWithMetadata(saveData, newCardBlob, callback);
        });

    JSON blob storage format:
        Each appended blob is wrapped in an envelope so it remains self-describing
        when read back later:
            {
                "__cinter_json_blob__": true,
                "name": "<blob name>",
                "data": <original value>
            }

    The EXIF payload-start offset does not need to change because the payload
    still begins at the same byte offset. Only the payload region after that
    offset is rebuilt.
    */
    AppendJSONToCard: function (img, file, callback) {
        var self = this;

        (async function () {
            try {
                const pending = Array.isArray(self.pendingJSONBlobs) ? self.pendingJSONBlobs.slice() : [];
                if (!pending.length) {
                    console.warn("AppendJSONToCard called with no pending JSON blobs");
                }

                /*
                Resolve the original payload start from EXIF, then split the card
                into:
                    - jpegPrefix: visible JPEG bytes before appended payload
                    - payloadBytes: current appended payload
                */
                const payloadOffset = await self.GetCinterCardPayloadOffsetFromImage(img);
                const fullBytes = await self.BlobToUint8Array(file);

                const jpegPrefix = fullBytes.subarray(0, payloadOffset);
                const payloadBytes = fullBytes.subarray(payloadOffset);

                /*
                Parse the existing payload using the existing extractor so all
                legacy blocks are preserved exactly.
                */
                const parts = await new Promise((resolve, reject) => {
                    try {
                        self.ExtractCinterCardParts(payloadBytes, img, function (parsed) {
                            resolve(parsed);
                        });
                    } catch (e) {
                        reject(e);
                    }
                });

                /*
                Wrap each pending blob in a self-describing JSON envelope.
                */
                const extraEnvelopeTexts = [];
                for (var i = 0; i < pending.length; i++) {
                    const item = pending[i];
                    const envelope = {
                        __cinter_json_blob__: true,
                        name: String(item && item.name != null ? item.name : ""),
                        data: item ? item.data : null
                    };
                    extraEnvelopeTexts.push(JSON.stringify(envelope));
                }

                /*
                Rebuild the payload, preserving existing content and appending the
                new JSON envelopes at the end.
                */
                const rebuiltPayload = await self.BuildCinterCardPayload(parts, extraEnvelopeTexts);

                /*
                Reassemble the final card:
                    original JPEG prefix + rebuilt appended payload
                */
                const newCardBytes = self.ConcatUint8Arrays([jpegPrefix, rebuiltPayload]);
                const newCardBlob = new Blob([newCardBytes], { type: 'image/jpeg' });

                /*
                Clear pending appends after a successful rebuild so repeated saves
                do not append the same blobs again unless explicitly re-queued.
                */
                self.ClearPendingJSONBlobs();

                if (callback) callback(newCardBlob, parts);
            } catch (e) {
                console.error("AppendJSONToCard error:", e);
                if (callback) callback(null, null, e);
            }
        })();
    },

    ReadInt4: function (uint8Array, offset) {
        let littleEndianInteger =
            (uint8Array[offset + 0]) |
            (uint8Array[offset + 1] << 8) |
            (uint8Array[offset + 2] << 16) |
            (uint8Array[offset + 3] << 24);

        return littleEndianInteger
    },

    ReadInt8: function (byteArray, offset) {
        // Create a DataView from the Uint8Array's underlying ArrayBuffer
        const dataView = new DataView(byteArray.buffer);
        const longInt = dataView.getBigUint64(offset, true);
        return Number(longInt)
    }
}
