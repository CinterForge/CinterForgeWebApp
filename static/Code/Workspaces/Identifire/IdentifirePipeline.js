// IdentifirePipeline.js
// ---------------------
// Shared Identifire image pipeline used by both the interactive Identifire
// workspace and Collection's canonical-registry automation.  This module owns
// the ordered image -> cleanup -> final OCR/recognition flow; the workspace
// continues to own rendering and publisher-specific recognition primitives.

(function (global) {
  "use strict";

  function asText(value) {
    return String(value == null ? "" : value).trim();
  }

  function emit(options, stage, detail) {
    if (options && typeof options.onStage === "function") {
      try { options.onStage(stage, detail || {}); } catch (_) { }
    }
  }

  function timeout(promise, timeoutMs, label) {
    timeoutMs = Number(timeoutMs || 45000) || 45000;
    return new Promise(function (resolve, reject) {
      var complete = false;
      var timer = setTimeout(function () {
        if (complete) return;
        complete = true;
        reject(new Error((label || "Identifire pipeline stage") + " timed out after " + timeoutMs + "ms"));
      }, timeoutMs);
      Promise.resolve(promise).then(function (value) {
        if (complete) return;
        complete = true;
        clearTimeout(timer);
        resolve(value);
      }, function (error) {
        if (complete) return;
        complete = true;
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  function Pipeline(workspace) {
    if (!workspace) throw new Error("IdentifirePipeline requires an Identifire workspace.");
    this.workspace = workspace;
  }

  Pipeline.prototype.activateWorkspace = function (options) {
    options = options || {};
    if (options.showWorkspace === false) return Promise.resolve();

    var workspace = this.workspace;
    var cinter = workspace.gCinter || global.Cinter || global.gCinter;
    if (!cinter) return Promise.reject(new Error("Cinter is unavailable; cannot activate Identifire."));
    if (typeof cinter.WorkspaceButtonClicked !== "function") {
      return Promise.reject(new Error("Cinter workspace switching is unavailable."));
    }

    function isIdentifireLoaded() {
      var currentName = asText(cinter.gCurrentWorkspaceName).toLowerCase();
      var currentWorkspace = asText(cinter.gCurrentWorkspace).toLowerCase();
      var bodyName = "";
      var hostClass = "";
      try {
        var body = global.document && global.document.getElementById("mainBody");
        var host = global.document && global.document.getElementById("workspace");
        bodyName = asText(body && body.getAttribute("data-workspace")).toLowerCase();
        hostClass = asText(host && host.className).toLowerCase();
      } catch (_) { }
      return currentName === "identifire" &&
        currentWorkspace === "identifire" &&
        bodyName === "identifire" &&
        hostClass.indexOf("identifire") >= 0;
    }

    if (!isIdentifireLoaded()) cinter.WorkspaceButtonClicked("Identifire");

    var timeoutMs = Number(options.workspaceTimeoutMs || 30000) || 30000;
    var started = Date.now();
    return new Promise(function (resolve, reject) {
      function check() {
        if (isIdentifireLoaded()) {
          // WorkspaceButtonClicked loads the HTML asynchronously and then calls
          // InitializeWorkspace. Give that completed enter path one paint before
          // automation touches Identifire controls or registry state.
          global.requestAnimationFrame(function () {
            global.requestAnimationFrame(resolve);
          });
          return;
        }
        if ((Date.now() - started) >= timeoutMs) {
          reject(new Error("Identifire workspace did not finish loading within " + timeoutMs + "ms."));
          return;
        }
        global.setTimeout(check, 50);
      }
      check();
    });
  };

  Pipeline.prototype.prepareAndRecognize = function (sourceBlob, imageData, options) {
    options = options || {};
    var workspace = this.workspace;
    if (!(sourceBlob instanceof Blob) || !sourceBlob.size) {
      return Promise.reject(new Error("Identifire pipeline requires a non-empty source image blob."));
    }
    imageData = imageData || {};
    var pipelineStartedAt = Date.now();
    var lastStageAt = pipelineStartedAt;
    function timing(stage, detail) {
      var now = Date.now();
      try { console.log("[IdentifireTiming] " + stage, Object.assign({ stage_ms: now - lastStageAt, total_ms: now - pipelineStartedAt }, detail || {})); } catch (_) { }
      lastStageAt = now;
    }
    timing("pipeline-begin", { source_bytes: sourceBlob.size, source_type: sourceBlob.type || "" });
    imageData.file = imageData.file || sourceBlob;
    imageData.originalFile = imageData.originalFile || sourceBlob;
    workspace.lastImageData = imageData;

    return this.activateWorkspace(options).then(function () {
      emit(options, "import", { imageData: imageData, sourceBlob: sourceBlob });
      if (options.render !== false && workspace.RenderSourcePreview) workspace.RenderSourcePreview(imageData);
      emit(options, "cleanup", { imageData: imageData });
      if (!workspace.PrepareIdentifireScanForOCRGuidedCrop) {
        throw new Error("Identifire cleanup pipeline is unavailable.");
      }
      return timeout(
        workspace.PrepareIdentifireScanForOCRGuidedCrop(sourceBlob, imageData, { maxSide: Number(options.maxSide || 1280) || 1280 }),
        options.cleanupTimeoutMs || 45000,
        "Identifire Stage 1 crop"
      );
    }).then(function (croppedBlob) {
      if (!(croppedBlob instanceof Blob) || !croppedBlob.size) {
        throw new Error("Identifire cleanup did not produce a corrected image.");
      }
      imageData.croppedFile = croppedBlob;
      imageData.canonicalCropFile = croppedBlob;
      // Stable handoff for the VLTI save path. Recognition may derive additional
      // temporary image variants, but the card artwork must remain the exact
      // Stage 1 cleaned scan produced by this shared manual/automation pipeline.
      imageData.identifireCleanedScanFile = croppedBlob;
      imageData.image_signature = null;
      imageData._identifireImageSignaturePromise = null;
      imageData.crop_rect = croppedBlob.__cinterforgeCrop || imageData.crop_rect || null;
      imageData._identifireOrientationChecked = true;
      imageData._identifireStage1CanonicalReady = true;
      imageData._needsCanonicalOcr = true;
      workspace.lastImageData = imageData;
      if (options.render !== false && workspace.RenderRegistryPreview) {
        workspace.RenderRegistryPreview(workspace.currentRecognitionResult || null, croppedBlob);
      }
      timing("cleanup-complete", { corrected_bytes: croppedBlob.size, crop: imageData.crop_rect || null });
      emit(options, "corrected", { imageData: imageData, correctedBlob: croppedBlob, crop: imageData.crop_rect });
      emit(options, "ocr", { imageData: imageData, correctedBlob: croppedBlob });
      emit(options, "recognition", { imageData: imageData, correctedBlob: croppedBlob });
      if (!workspace.RecognizeCurrentImage) throw new Error("Identifire recognition pipeline is unavailable.");
      return timeout(
        workspace.RecognizeCurrentImage(imageData, {
          sourceResult: options.sourceResult || null,
          render: options.render !== false,
          skipOrientationCheck: true
        }),
        options.recognitionTimeoutMs || 120000,
        "Identifire recognition"
      ).then(function () {
        // Observe the exact finalized state used by the Identifire UI.
        var recognition = workspace.currentRecognitionResult || null;
        var candidates = Array.isArray(workspace.currentRecognitionCandidates)
          ? workspace.currentRecognitionCandidates.slice()
          : [];
        timing("recognition-complete", {
          selected_uci: recognition && recognition.uci || "",
          selected_name: recognition && recognition.name || "",
          candidate_count: candidates.length,
          candidates: candidates.slice(0, 10).map(function (c) { return { uci: c && c.uci || "", name: c && c.data && (c.data.name || c.data.card_name || c.data.title) || "", score: Number(c && c.score || 0), mode: c && c.quickMode || "" }; })
        });
        emit(options, "complete", {
          imageData: imageData,
          correctedBlob: croppedBlob,
          recognition: recognition,
          candidates: candidates
        });
        return {
          imageData: imageData,
          correctedBlob: croppedBlob,
          recognition: recognition,
          candidates: candidates
        };
      });
    });
  };

  Pipeline.prototype.processCanonicalCard = function (job, options) {
    job = job || {};
    options = options || {};
    var workspace = this.workspace;
    var publisher = asText(job.publisher).toUpperCase();
    var self = this;
    return self.activateWorkspace(options).then(function () {
      var plugin = workspace.GetPluginForPublisher ? workspace.GetPluginForPublisher(publisher) : null;
      if (!plugin) throw new Error("No installed Identifire plugin for " + publisher);
      if (typeof workspace.SetIdentifireMode !== "function") {
        throw new Error("Identifire mode selection is unavailable.");
      }
      workspace.SetIdentifireMode(plugin.plugin_id, { loadRegistry: false, selectDefault: false });
      return workspace.WaitForIdentifireRegistryReady
        ? workspace.WaitForIdentifireRegistryReady(publisher, { load_recognition: true, unload_others: true, reason: "Identifire automation" })
        : true;
    }).then(function () {
      var pipelineOptions = Object.assign({}, options, { showWorkspace: false });
      return self.prepareAndRecognize(job.sourceBlob, job.imageData, pipelineOptions);
    });
  };

  var cache = typeof WeakMap === "function" ? new WeakMap() : null;
  var api = {
    forWorkspace: function (workspace) {
      if (!workspace) throw new Error("Identifire workspace is unavailable.");
      if (cache && cache.has(workspace)) return cache.get(workspace);
      var pipeline = new Pipeline(workspace);
      if (cache) cache.set(workspace, pipeline);
      return pipeline;
    },
    Pipeline: Pipeline
  };

  global.IdentifirePipeline = api;
})(typeof window !== "undefined" ? window : this);
