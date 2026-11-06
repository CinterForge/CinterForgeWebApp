/*
CinterAIContracts.js

Shared AI model contract resolver for CinterForge.

Install path:
  CinterWebApp/static/Code/Cinter/Communications/CinterAIContracts.js

Purpose:
  Keep model-selection contract logic out of individual workspaces whenever possible.

Backends are strict. They should not guess selected models.
Frontends/workspaces/plugins must submit explicit model contract fields.

Text contract:
  llm_model_id
  llm_model_name
  llm_model_runtime        // gguf | chatgpt
  llm_model_path           // required for gguf, empty for chatgpt

Image contract:
  sd_model_id
  sd_model_name
  sd_model_runtime
  sd_model_family
  sd_model_path
  sd_model_file_path
  sd_model_original_config_path
  sd_model_onnx_dir
  sd_model_baked_diffusers_dir

Style LoRA contract:
  style_lora_id
  style_lora_name
  style_lora_path
  style_lora_prompt_key
  style_lora_descriptor_token

Backend compatibility aliases are also written for existing endpoints:
  model_id, model_name, model_runtime, model_family, model_path, model_file_path, ...

No semantic fallback is allowed. Model kind comes only from each row's selection_kind. Defaults come only from manifest.defaults.*_id.
*/

(function () {
  var globalObj = (function () { return this; }).call();

  function asString(value) {
    if (value === undefined || value === null) return "";
    return String(value).trim();
  }

  function lower(value) {
    return asString(value).toLowerCase();
  }

  function fieldValueFromElement(idOrName, root) {
    root = root || document;
    var el = null;

    if (root && typeof root.getElementById === "function") {
      el = root.getElementById(idOrName);
    }
    if (!el && root && typeof root.querySelector === "function") {
      try {
        el = root.querySelector("[name='" + idOrName + "']");
      } catch (_) { }
    }
    if (!el && typeof document !== "undefined") {
      el = document.getElementById(idOrName);
      if (!el) {
        try {
          el = document.querySelector("[name='" + idOrName + "']");
        } catch (_) { }
      }
    }

    return el ? asString(el.value) : "";
  }

  function setFieldIfPresent(idOrName, value, root) {
    root = root || document;
    var el = null;

    if (root && typeof root.getElementById === "function") {
      el = root.getElementById(idOrName);
    }
    if (!el && root && typeof root.querySelector === "function") {
      try {
        el = root.querySelector("[name='" + idOrName + "']");
      } catch (_) { }
    }

    if (el) {
      el.value = value == null ? "" : String(value);
      return true;
    }
    return false;
  }

  function appendIfValue(params, key, value) {
    value = asString(value);
    if (value) params.append(key, value);
  }

  function assignIfValue(obj, key, value) {
    value = asString(value);
    if (value) obj[key] = value;
  }

  function assertKnownKind(kind, context) {
    kind = lower(kind);
    if (kind !== "sd_model" && kind !== "style_lora" && kind !== "llm") {
      throw new Error("CinterAIContracts: " + (context || "selection_kind") + " must be 'sd_model', 'style_lora', or 'llm'. Got: " + asString(kind));
    }
    return kind;
  }

  function rowKind(model, location) {
    var kind = lower(model && model.selection_kind);
    if (!kind) {
      throw new Error("CinterAIContracts: generative_models.json row " + (location || "<unknown>") + " is missing required field 'selection_kind'. Fix the manifest generator; do not infer kind downstream.");
    }
    return assertKnownKind(kind, "row " + (location || "<unknown>") + " selection_kind");
  }

  function allModelRows(manifest) {
    if (!manifest || !Array.isArray(manifest.buckets)) {
      throw new Error("CinterAIContracts: generative_models.json must contain a top-level 'buckets' array. Fix the manifest generator.");
    }

    var out = [];
    var errors = [];
    var buckets = manifest.buckets;

    for (var i = 0; i < buckets.length; i++) {
      var bucket = buckets[i] || {};
      var bucketName = asString(bucket.name || bucket.key || ("bucket#" + i));
      if (!Array.isArray(bucket.models)) {
        errors.push("bucket '" + bucketName + "' missing required array 'models'.");
        continue;
      }

      for (var j = 0; j < bucket.models.length; j++) {
        var model = bucket.models[j] || {};
        var rowName = asString(model.id || ("row#" + j));
        var location = "bucket '" + bucketName + "' row '" + rowName + "'";
        try {
          out.push({ model: model, kind: rowKind(model, location), location: location });
        } catch (e) {
          errors.push(e && e.message ? e.message : String(e));
        }
      }
    }

    if (errors.length) {
      throw new Error("CinterAIContracts: generative_models.json validation failed: " + errors.length + " error(s).\n" + errors.map(function (e, idx) { return "  " + (idx + 1) + ". " + e; }).join("\n"));
    }

    return out;
  }

  function modelsForKind(manifest, kind) {
    var wanted = assertKnownKind(kind, "requested model kind");
    var rows = allModelRows(manifest);
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].kind === wanted) out.push(rows[i].model);
    }
    return out;
  }

  function findModel(manifest, kind, id) {
    var wantedId = asString(id);
    if (!wantedId) return null;

    var models = modelsForKind(manifest, kind);
    for (var i = 0; i < models.length; i++) {
      var model = models[i] || {};
      if (asString(model.id) === wantedId) return model;
    }

    return null;
  }

  function defaultIdForKind(manifest, kind) {
    kind = assertKnownKind(kind, "default kind");
    var defaults = manifest && manifest.defaults ? manifest.defaults : {};
    if (kind === "llm") return asString(defaults.llm_model_id);
    if (kind === "sd_model") return asString(defaults.sd_model_id);
    if (kind === "style_lora") return asString(defaults.style_lora_id);
    return "";
  }

  function defaultModel(manifest, kind) {
    kind = assertKnownKind(kind, "default model kind");
    var id = defaultIdForKind(manifest, kind);
    if (!id) {
      throw new Error("CinterAIContracts: generative_models.json defaults is missing the required default id for '" + kind + "'. Fix the manifest generator.");
    }

    var found = findModel(manifest, kind, id);
    if (!found) {
      throw new Error("CinterAIContracts: default " + kind + " id '" + id + "' was not found as a row with selection_kind='" + kind + "'. Fix the manifest generator.");
    }

    return found;
  }

  function loadManifest(urls) {
    // The manifest lives at Builds/Templates/generative_models.json and is
    // exposed through the backend.  Do not read plugin payloads or Hugo data.
    return fetch('/cinter.models.list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({})
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (result) {
        if (!response.ok || !result || result.ok === false || !result.manifest) {
          throw new Error((result && result.error) || ('cinter.models.list ' + response.status));
        }
        return result.manifest;
      });
    });
  }

  function normalizeLLMModel(model) {
    model = model || {};
    var runtime = lower(model.model_runtime);
    return {
      llm_model_id: asString(model.id),
      llm_model_name: asString(model.name),
      llm_model_runtime: runtime,
      llm_model_path: runtime === "gguf" ? asString(model.model_file_path || model.model_path) : ""
    };
  }

  function normalizeSDModel(model) {
    model = model || {};
    return {
      sd_model_id: asString(model.id),
      sd_model_name: asString(model.name),
      sd_model_runtime: lower(model.model_runtime),
      sd_model_family: lower(model.model_family),
      sd_model_path: asString(model.model_path),
      sd_model_file_path: asString(model.model_file_path),
      sd_model_original_config_path: asString(model.model_original_config_path),
      sd_model_onnx_dir: asString(model.onnx_dir),
      sd_model_baked_diffusers_dir: asString(model.baked_diffusers_dir)
    };
  }

  function normalizeStyleLoRA(model) {
    model = model || {};
    return {
      style_lora_id: asString(model.id),
      style_lora_name: asString(model.name),
      style_lora_path: asString(model.lora_path),
      style_lora_prompt_key: asString(model.prompt_key),
      style_lora_descriptor_token: asString(model.descriptor_token)
    };
  }

  function validateLLMContract(contract) {
    var runtime = lower(contract && contract.llm_model_runtime);
    if (runtime !== "gguf" && runtime !== "chatgpt") {
      throw new Error("AI text contract error: llm_model_runtime must be 'gguf' or 'chatgpt'. Got: " + asString(contract && contract.llm_model_runtime));
    }
    if (runtime === "gguf" && !asString(contract.llm_model_path)) {
      throw new Error("AI text contract error: llm_model_path is required for gguf runtime.");
    }
    return true;
  }

  function isValidLLMModel(model) {
    if (!model) return false;
    if (rowKind(model, asString(model.id) || "<unknown>") !== "llm") return false;
    if (!asString(model.id)) return false;
    if (!asString(model.name)) return false;
    var runtime = lower(model.model_runtime);
    if (runtime !== "gguf" && runtime !== "chatgpt") return false;
    if (runtime === "gguf" && !asString(model.model_file_path || model.model_path)) return false;
    return true;
  }

  function isValidSDModel(model) {
    if (!model) return false;
    if (rowKind(model, asString(model.id) || "<unknown>") !== "sd_model") return false;
    if (!asString(model.id)) return false;
    if (!asString(model.name)) return false;
    if (!asString(model.model_family)) return false;
    if (!asString(model.model_path)) return false;

    var runtime = lower(model.model_runtime);
    if (runtime !== "onnx" && runtime !== "diffusers-single-file" && runtime !== "diffusers-baked" && runtime !== "ryzenai") return false;
    if (runtime === "diffusers-single-file" && !asString(model.model_file_path)) return false;
    if (runtime === "diffusers-single-file" && lower(model.model_family) === "sd15" && !asString(model.model_original_config_path)) return false;
    if (runtime === "onnx" && !asString(model.onnx_dir)) return false;
    return true;
  }

  function isValidStyleLoRAModel(model) {
    if (!model) return false;
    if (rowKind(model, asString(model.id) || "<unknown>") !== "style_lora") return false;
    if (!asString(model.id)) return false;
    if (!asString(model.name)) return false;

    var runtime = lower(model.model_runtime);
    if (model.id === "none" || runtime === "none") return true;

    if (runtime !== "lora" && runtime !== "workflow") return false;
    if (!asString(model.lora_path)) return false;
    if (runtime === "workflow" && !asString(model.workflow)) return false;
    return true;
  }

  function allModels(manifest) {
    var rows = allModelRows(manifest);
    var out = [];
    for (var i = 0; i < rows.length; i++) out.push(rows[i].model);
    return out;
  }

  function contractFromHiddenFields(root) {
    return {
      llm_model_id: fieldValueFromElement("llm-model-id", root) || fieldValueFromElement("llm_model_id", root),
      llm_model_name: fieldValueFromElement("llm-model-name", root) || fieldValueFromElement("llm_model_name", root),
      llm_model_runtime: fieldValueFromElement("llm-model-runtime", root) || fieldValueFromElement("llm_model_runtime", root),
      llm_model_path: fieldValueFromElement("llm-model-path", root) || fieldValueFromElement("llm_model_path", root),

      sd_model_id: fieldValueFromElement("sd-model-id", root) || fieldValueFromElement("sd_model_id", root),
      sd_model_name: fieldValueFromElement("sd-model-name", root) || fieldValueFromElement("sd_model_name", root),
      sd_model_runtime: fieldValueFromElement("sd-model-runtime", root) || fieldValueFromElement("sd_model_runtime", root),
      sd_model_family: fieldValueFromElement("sd-model-family", root) || fieldValueFromElement("sd_model_family", root),
      sd_model_path: fieldValueFromElement("sd-model-path", root) || fieldValueFromElement("sd_model_path", root),
      sd_model_file_path: fieldValueFromElement("sd-model-file-path", root) || fieldValueFromElement("sd_model_file_path", root),
      sd_model_original_config_path: fieldValueFromElement("sd-model-original-config-path", root) || fieldValueFromElement("sd_model_original_config_path", root),
      sd_model_onnx_dir: fieldValueFromElement("sd-model-onnx-dir", root) || fieldValueFromElement("sd_model_onnx_dir", root),
      sd_model_baked_diffusers_dir: fieldValueFromElement("sd-model-baked-diffusers-dir", root) || fieldValueFromElement("sd_model_baked_diffusers_dir", root),

      style_lora_id: fieldValueFromElement("style-lora-id", root) || fieldValueFromElement("style_lora_id", root),
      style_lora_name: fieldValueFromElement("style-lora-name", root) || fieldValueFromElement("style_lora_name", root),
      style_lora_path: fieldValueFromElement("style-lora-path", root) || fieldValueFromElement("style_lora_path", root),
      style_lora_prompt_key: fieldValueFromElement("style-lora-prompt-key", root) || fieldValueFromElement("style_lora_prompt_key", root),
      style_lora_descriptor_token: fieldValueFromElement("style-lora-descriptor-token", root) || fieldValueFromElement("style_lora_descriptor_token", root)
    };
  }


  function findAnyLLMModel(manifest, selection) {
    selection = selection || {};

    var wanted = asString(selection.llm_model_id);
    if (wanted) {
      var explicit = findModel(manifest, "llm", wanted);
      if (!explicit) {
        throw new Error("AI text contract error: requested llm_model_id '" + wanted + "' was not found as a row with selection_kind='llm'. Fix the manifest data or selected field.");
      }
      if (!isValidLLMModel(explicit)) {
        throw new Error("AI text contract error: requested llm_model_id '" + wanted + "' is missing required row fields. Fix the manifest generator.");
      }
      return explicit;
    }

    var byDefault = defaultModel(manifest, "llm");
    if (!isValidLLMModel(byDefault)) {
      throw new Error("AI text contract error: default LLM '" + asString(byDefault && byDefault.id) + "' is missing required row fields. Fix the manifest generator.");
    }

    return byDefault;
  }


  function contractFromManifestSelection(manifest, selection) {
    selection = selection || {};

    var sdWanted = asString(selection.sd_model_id);
    var sd = sdWanted ? findModel(manifest, "sd_model", sdWanted) : defaultModel(manifest, "sd_model");
    if (sdWanted && !sd) {
      throw new Error("AI image contract error: requested sd_model_id '" + sdWanted + "' was not found as a row with selection_kind='sd_model'. Fix the manifest data or selected field.");
    }
    if (!isValidSDModel(sd)) {
      throw new Error("AI image contract error: SD model '" + asString(sd && sd.id) + "' is missing required row fields. Fix the manifest generator.");
    }

    var llm = findAnyLLMModel(manifest, selection);

    var loraWanted = asString(selection.style_lora_id);
    var lora = loraWanted ? findModel(manifest, "style_lora", loraWanted) : defaultModel(manifest, "style_lora");
    if (loraWanted && !lora) {
      throw new Error("AI image contract error: requested style_lora_id '" + loraWanted + "' was not found as a row with selection_kind='style_lora'. Fix the manifest data or selected field.");
    }
    if (!isValidStyleLoRAModel(lora)) {
      throw new Error("AI image contract error: style LoRA '" + asString(lora && lora.id) + "' is missing required row fields. Fix the manifest generator.");
    }

    var out = {};
    Object.assign(out, normalizeSDModel(sd));
    Object.assign(out, normalizeLLMModel(llm));
    Object.assign(out, normalizeStyleLoRA(lora));

    validateLLMContract(out);
    return out;
  }

  function writeHiddenFields(contract, root) {
    contract = contract || {};
    root = root || document;

    var map = {
      "llm-model-id": "llm_model_id",
      "llm-model-name": "llm_model_name",
      "llm-model-runtime": "llm_model_runtime",
      "llm-model-path": "llm_model_path",

      "sd-model-id": "sd_model_id",
      "sd-model-name": "sd_model_name",
      "sd-model-runtime": "sd_model_runtime",
      "sd-model-family": "sd_model_family",
      "sd-model-path": "sd_model_path",
      "sd-model-file-path": "sd_model_file_path",
      "sd-model-original-config-path": "sd_model_original_config_path",
      "sd-model-onnx-dir": "sd_model_onnx_dir",
      "sd-model-baked-diffusers-dir": "sd_model_baked_diffusers_dir",

      "style-lora-id": "style_lora_id",
      "style-lora-name": "style_lora_name",
      "style-lora-path": "style_lora_path",
      "style-lora-prompt-key": "style_lora_prompt_key",
      "style-lora-descriptor-token": "style_lora_descriptor_token"
    };

    Object.keys(map).forEach(function (id) {
      var key = map[id];
      setFieldIfPresent(id, contract[key], root);
      setFieldIfPresent(key, contract[key], root);
    });

    return contract;
  }

  function addTextContractToParams(params, contract) {
    validateLLMContract(contract);

    appendIfValue(params, "llm_model_id", contract.llm_model_id);
    appendIfValue(params, "llm_model_name", contract.llm_model_name);
    appendIfValue(params, "llm_model_runtime", contract.llm_model_runtime);
    appendIfValue(params, "llm_model_path", contract.llm_model_path);

    appendIfValue(params, "model_id", contract.llm_model_id);
    appendIfValue(params, "model_name", contract.llm_model_name);
    appendIfValue(params, "model_runtime", contract.llm_model_runtime);
    appendIfValue(params, "model_path", contract.llm_model_path);

    return params;
  }

  function addTextContractToFields(fields, contract) {
    validateLLMContract(contract);

    assignIfValue(fields, "llm_model_id", contract.llm_model_id);
    assignIfValue(fields, "llm_model_name", contract.llm_model_name);
    assignIfValue(fields, "llm_model_runtime", contract.llm_model_runtime);
    assignIfValue(fields, "llm_model_path", contract.llm_model_path);

    assignIfValue(fields, "model_id", contract.llm_model_id);
    assignIfValue(fields, "model_name", contract.llm_model_name);
    assignIfValue(fields, "model_runtime", contract.llm_model_runtime);
    assignIfValue(fields, "model_path", contract.llm_model_path);

    return fields;
  }

  function addFullContractToFields(fields, contract) {
    fields = fields || {};
    contract = contract || {};

    Object.keys(contract).forEach(function (key) {
      if (asString(contract[key])) fields[key] = contract[key];
    });

    // legacy image aliases
    assignIfValue(fields, "model_id", contract.sd_model_id);
    assignIfValue(fields, "model_name", contract.sd_model_name);
    assignIfValue(fields, "model_runtime", contract.sd_model_runtime);
    assignIfValue(fields, "model_family", contract.sd_model_family);
    assignIfValue(fields, "model_path", contract.sd_model_path);
    assignIfValue(fields, "model_file_path", contract.sd_model_file_path);
    assignIfValue(fields, "model_original_config_path", contract.sd_model_original_config_path);
    assignIfValue(fields, "model_onnx_dir", contract.sd_model_onnx_dir);
    assignIfValue(fields, "model_baked_diffusers_dir", contract.sd_model_baked_diffusers_dir);
    assignIfValue(fields, "model_lora_path", contract.style_lora_path);

    return fields;
  }

  globalObj.CinterAIContracts = {
    loadManifest: loadManifest,
    modelsForKind: modelsForKind,
    findModel: findModel,
    defaultModel: defaultModel,
    findAnyLLMModel: findAnyLLMModel,
    isValidLLMModel: isValidLLMModel,
    isValidSDModel: isValidSDModel,
    isValidStyleLoRAModel: isValidStyleLoRAModel,

    normalizeLLMModel: normalizeLLMModel,
    normalizeSDModel: normalizeSDModel,
    normalizeStyleLoRA: normalizeStyleLoRA,

    contractFromHiddenFields: contractFromHiddenFields,
    contractFromManifestSelection: contractFromManifestSelection,
    writeHiddenFields: writeHiddenFields,

    validateLLMContract: validateLLMContract,
    addTextContractToParams: addTextContractToParams,
    addTextContractToFields: addTextContractToFields,
    addFullContractToFields: addFullContractToFields
  };
})();
