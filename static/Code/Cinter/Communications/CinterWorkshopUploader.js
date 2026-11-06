; (() => {
	/*
		CinterForgeWorkshopUploader.js

		Listens for Collection UI event:
			collection:create-steam-workshop-requested

		Sends the request through CinterBridge.request("workshop.publish", ...).

		Expected native response shape:
			{ t:"workshop.publish", id:"...", phase:"accepted", ok:true }
			{ t:"workshop.publish", id:"...", phase:"done", ok:true, publishedFileId:"...", ... }

		Note:
		CinterBridge.request intentionally keeps "accepted" internal and resolves only
		when the native side sends "done" or another terminal response. This uploader
		dispatches a local "started" event when the request is sent, then "completed"
		or "failed" when CinterBridge resolves.
	*/

	function safeString(value) {
		return String(value == null ? "" : value).trim();
	}

	function makeJobId() {
		return "workshop-" + Date.now() + "-" + Math.floor(Math.random() * 1000000);
	}

	function clonePlain(value) {
		try {
			return JSON.parse(JSON.stringify(value == null ? null : value));
		} catch (_) {
			return value;
		}
	}

	function unwrapBridgeResult(value) {
		if (!value || typeof value !== "object") return value || {};
		if (value.result && typeof value.result === "object") return value.result;
		return value;
	}

	function firstNonEmptyString() {
		for (var i = 0; i < arguments.length; i++) {
			var s = safeString(arguments[i]);
			if (s) return s;
		}
		return "";
	}

	function getObjectPath(root, path) {
		var cur = root;
		for (var i = 0; i < path.length; i++) {
			if (!cur || typeof cur !== "object") return "";
			cur = cur[path[i]];
		}
		return safeString(cur);
	}

	function findSteamIdentityFallback(result) {
		result = result || {};

		var direct = firstNonEmptyString(
			result.steamId,
			result.steamID,
			result.steam_id,
			result.steam_id_64,
			result.steamID64,
			result.userId,
			result.user_id,
			result.steamUserId,
			result.steam_user_id
		);
		if (direct) return direct;

		var roots = [
			window.Cinter,
			window.cinter,
			window.gCinter,
			window.CinterForge,
			window.CinterForgeApp,
			window.ServerSettings,
			window.app_mode
		];

		var keys = [
			"steam_id_64",
			"steamID64",
			"steamId64",
			"steam_id",
			"steamID",
			"steamId",
			"gSteamID64",
			"gSteamId64",
			"gSteamID",
			"gSteamId",
			"user_id",
			"userId"
		];

		for (var r = 0; r < roots.length; r++) {
			var root = roots[r];
			if (!root || typeof root !== "object") continue;
			for (var k = 0; k < keys.length; k++) {
				var v = safeString(root[keys[k]]);
				if (v) return v;
			}
		}

		// Last-resort compatibility fallback for the current app state. The UCReg
		// steam_assets table calls this field steam_id, but it is VARCHAR and the
		// backend test API only requires a non-empty value. Prefer real Steam ID
		// above; fall back to Steam user name only so registration can complete.
		var nameFallback = firstNonEmptyString(
			getObjectPath(window, ["Cinter", "gSteamUser"]),
			getObjectPath(window, ["cinter", "gSteamUser"]),
			getObjectPath(window, ["gCinter", "gSteamUser"]),
			result.steamUser,
			result.steam_user,
			result.userName,
			result.user_name
		);
		if (nameFallback) {
			try {
				console.warn("[CinterForgeWorkshopUploader] using Steam user name fallback for UCReg steam_id:", nameFallback);
			} catch (_) { }
			return nameFallback;
		}

		return "";
	}

	function dispatchDocumentEvent(name, detail) {
		try {
			document.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
		} catch (e) {
			console.warn("[CinterForgeWorkshopUploader] event dispatch failed:", name, e);
		}
	}

	function updateStatus(message, state, mode) {
		try {
			if (window.Cinter && typeof window.Cinter.UpdateStatusBar === "function") {
				window.Cinter.UpdateStatusBar(message, {
					origin: "CinterForge.Workshop",
					state: state || "info",
					mode: mode
				});
			} else if (window.Cinter && typeof window.Cinter.UpdateStatus === "function") {
				window.Cinter.UpdateStatus(message);
			}
		} catch (_) { }
	}

	function copyTextToClipboard(text) {
		text = safeString(text);
		if (!text) return Promise.resolve(false);

		if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
			return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function (err) {
				console.warn("[CinterForgeWorkshopUploader] clipboard write failed:", err);
				return false;
			});
		}

		try {
			var el = document.createElement("textarea");
			el.value = text;
			el.setAttribute("readonly", "readonly");
			el.style.position = "fixed";
			el.style.left = "-9999px";
			document.body.appendChild(el);
			el.select();
			var ok = document.execCommand("copy");
			document.body.removeChild(el);
			return Promise.resolve(!!ok);
		} catch (err) {
			console.warn("[CinterForgeWorkshopUploader] fallback clipboard write failed:", err);
			return Promise.resolve(false);
		}
	}

	function normalizeSelectedEntries(entries) {
		if (!Array.isArray(entries)) return [];

		return entries.map(function (entry) {
			entry = entry || {};
			var imageUrl = safeString(entry.imageUrl || entry.image_url || entry.url || entry.src);
			var out = {
				key: safeString(entry.key),
				folder: safeString(entry.folder),
				file: safeString(entry.file),
				base: safeString(entry.base),
				uci: safeString(entry.uci),
				parent: safeString(entry.parent)
			};
			if (isPublicUrl(imageUrl)) {
				out.imageUrl = imageUrl;
				out.image_url = imageUrl;
			}
			return out;
		}).filter(function (entry) {
			return !!(entry.uci || (entry.folder && entry.file) || entry.imageUrl);
		});
	}


	function firstSelectedSourceUci(result, createdCard) {
		result = result || {};
		createdCard = createdCard || null;

		var direct = firstNonEmptyString(
			result.source_uci,
			result.sourceUci,
			result.payload && result.payload.source_uci,
			result.payload && result.payload.sourceUci,
			createdCard && createdCard.source_uci,
			createdCard && createdCard.sourceUci,
			createdCard && createdCard.metadata && createdCard.metadata.source_uci,
			createdCard && createdCard.metadata && createdCard.metadata.sourceUci
		);
		if (direct) return direct;

		var entries = [];
		if (result.payload && Array.isArray(result.payload.selectedEntries)) entries = entries.concat(result.payload.selectedEntries);
		if (Array.isArray(result.selectedEntries)) entries = entries.concat(result.selectedEntries);
		if (createdCard && Array.isArray(createdCard.selectedEntries)) entries = entries.concat(createdCard.selectedEntries);
		if (createdCard && createdCard.metadata && Array.isArray(createdCard.metadata.selectedEntries)) entries = entries.concat(createdCard.metadata.selectedEntries);

		for (var i = 0; i < entries.length; i++) {
			var entry = entries[i] || {};
			var uci = firstNonEmptyString(entry.uci, entry.source_uci, entry.sourceUci);
			if (uci) return uci;
		}

		return "";
	}

	function defaultTitleForEntries(entries) {
		if (entries.length === 1) {
			return safeString(entries[0].base || entries[0].uci || entries[0].file) || "CinterForge Workshop Item";
		}
		return entries.length + " Card Workshop Item";
	}

	function normalizeNativeResult(resp) {
		var raw = resp || {};
		var result = raw.result && typeof raw.result === "object" ? raw.result : raw;

		return {
			ok: result.ok !== false,
			id: safeString(result.id || raw.id),
			t: safeString(result.t || raw.t || "workshop.publish"),
			phase: safeString(result.phase || raw.phase || "done"),
			publishedFileId: safeString(result.publishedFileId || result.published_file_id || result.fileId || ""),
			steamId: safeString(result.steamId || result.steamID || result.steam_id || result.steam_id_64 || result.steamID64 || result.userId || result.user_id || ""),
			needsLegalAgreement: !!(result.needsLegalAgreement || result.needs_legal_agreement),
			url: safeString(result.url || result.workshopUrl || result.workshop_url || ""),
			workshopPageUrl: safeString(result.workshopPageUrl || result.workshop_page_url || ""),
			fileUrl: safeString(result.fileUrl || result.file_url || ""),
			fileUrlAvailable: !!(result.fileUrlAvailable || result.file_url_available),
			fileUrlError: safeString(result.fileUrlError || result.file_url_error || ""),
			publishedFileDetailsAvailable: !!(result.publishedFileDetailsAvailable || result.published_file_details_available),
			publishedFileDetailsError: safeString(result.publishedFileDetailsError || result.published_file_details_error || ""),
			publishedFileDetailsResult: Number(result.publishedFileDetailsResult || result.published_file_details_result || 0) || 0,
			hcontentFile: safeString(result.hcontentFile || result.hcontent_file || ""),
			previewUrl: safeString(result.previewUrl || result.preview_url || ""),
			hcontentPreview: safeString(result.hcontentPreview || result.hcontent_preview || ""),
			steamFilename: safeString(result.steamFilename || result.steam_filename || ""),
			steamFileSize: safeString(result.steamFileSize || result.steam_file_size || ""),
			publishedFileDetailsJson: safeString(result.publishedFileDetailsJson || result.published_file_details_json || ""),
			error: safeString(result.error || raw.error || "")
		};
	}


	function buildWorkshopPageUrl(publishedFileId) {
		publishedFileId = safeString(publishedFileId);
		if (!publishedFileId) return "";
		return "https://steamcommunity.com/sharedfiles/filedetails/?id=" + encodeURIComponent(publishedFileId);
	}

	function buildJsonRecordUrl(uci) {
		uci = safeString(uci);
		return uci ? ("https://json.ucreg.io/uci/" + encodeURIComponent(uci) + ".json") : "";
	}


	function isPublicUrl(value) {
		return /^https?:\/\//i.test(safeString(value));
	}

	function sanitizeSelectedEntryForPortableJson(entry) {
		entry = entry || {};
		var imageUrl = safeString(entry.imageUrl || entry.image_url);
		var out = {
			key: safeString(entry.key),
			folder: safeString(entry.folder),
			file: safeString(entry.file),
			base: safeString(entry.base),
			uci: safeString(entry.uci),
			parent: safeString(entry.parent)
		};
		if (isPublicUrl(imageUrl)) {
			out.imageUrl = imageUrl;
			out.image_url = imageUrl;
		}
		return out;
	}

	function sanitizeSelectedEntriesForPortableJson(entries) {
		if (!Array.isArray(entries)) return [];
		return entries.map(sanitizeSelectedEntryForPortableJson).filter(function (entry) {
			return !!(entry.uci || entry.file || entry.imageUrl);
		});
	}


	function parseMaybeJsonString(value) {
		if (typeof value !== "string") return value;
		var trimmed = value.trim();
		if (!trimmed) return value;
		if (trimmed.charAt(0) !== "{" && trimmed.charAt(0) !== "[") return value;
		try { return JSON.parse(trimmed); } catch (_) { return value; }
	}


	function sameNormalizedPath(a, b) {
		a = safeString(a).replace(/\\/g, "/");
		b = safeString(b).replace(/\\/g, "/");
		return !!a && !!b && a === b;
	}

	function bridgeRequest(command, payload, options) {
		if (!window.CinterBridge || typeof window.CinterBridge.request !== "function") {
			return Promise.resolve({ ok: false, error: "CinterBridge.request is not available", command: command });
		}
		return window.CinterBridge.request(command, payload || {}, options || {}).catch(function (err) {
			return { ok: false, error: err && err.message ? err.message : String(err || "Bridge request failed"), command: command };
		});
	}


	function CinterWorkshopUploaderValidateRegistryMirror(value) {
		var forbiddenKeys = {
			localPath: true, local_path: true, absolutePath: true, absolute_path: true,
			filePath: true, file_path: true, savedPath: true, saved_path: true,
			savedFilePath: true, saved_file_path: true, cardPath: true, card_path: true,
			originalCardPath: true, original_card_path: true, sourceCardPath: true, source_card_path: true,
			payloadBackupLocalPath: true, payload_backup_local_path: true,
			workshopCardLocalPath: true, workshop_card_local_path: true
		};
		function looksLikeLocalPath(text) {
			text = safeString(text);
			if (!text) return false;
			if (/^file:\/\//i.test(text)) return true;
			if (/^\/Users\//.test(text) || /^\/Volumes\//.test(text)) return true;
			if (/^[A-Za-z]:[\\/]/.test(text)) return true;
			if (/^\\\\/.test(text)) return true;
			return false;
		}
		function walk(node, path) {
			if (node == null) return "";
			if (typeof node === "string") {
				return looksLikeLocalPath(node) ? ("Registry mirror contains local filesystem path at " + path) : "";
			}
			if (Array.isArray(node)) {
				for (var i = 0; i < node.length; i++) {
					var arrayError = walk(node[i], path + "[" + i + "]");
					if (arrayError) return arrayError;
				}
				return "";
			}
			if (typeof node === "object") {
				for (var key in node) {
					if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
					if (forbiddenKeys[key]) return "Registry mirror contains forbidden local-path field: " + path + "." + key;
					var objectError = walk(node[key], path ? (path + "." + key) : key);
					if (objectError) return objectError;
				}
			}
			return "";
		}
		return walk(value, "registryRecord");
	}

	function CinterForgeWorkshopUploader(options) {
		this.options = Object.assign({
			eventName: "collection:create-steam-workshop-requested",
			requestType: "workshop.publish",
			defaultVisibility: "public",
			defaultTags: ["Card Games", "Strategy Games", "Cards"],
			timeoutMs: 180000,
			acceptedTimeoutMs: 15 * 60 * 1000,
			autoInit: true
		}, options || {});

		this._bound = false;
		this._activeJobs = Object.create(null);
		this._onCollectionWorkshopRequested = this._onCollectionWorkshopRequested.bind(this);

		if (this.options.autoInit) {
			this.init();
		}
	}

	CinterForgeWorkshopUploader.prototype = {
		constructor: CinterForgeWorkshopUploader,

		init: function () {
			if (this._bound) return this;
			this._bound = true;
			document.addEventListener(this.options.eventName, this._onCollectionWorkshopRequested, false);
			return this;
		},

		destroy: function () {
			if (!this._bound) return;
			this._bound = false;
			document.removeEventListener(this.options.eventName, this._onCollectionWorkshopRequested, false);
		},

		_onCollectionWorkshopRequested: function (event) {
			var detail = event && event.detail ? event.detail : {};

			// If this script is accidentally loaded more than once, multiple uploader
			// instances may hear the same Collection event. Consume the event detail
			// so one button press can only create one native Workshop publish request.
			if (detail.__cinterForgeWorkshopUploaderConsumed) {
				return;
			}
			detail.__cinterForgeWorkshopUploaderConsumed = true;

			this.publishFromSelection(detail);
		},

		publishFromSelection: function (detail) {
			detail = detail || {};

			if (this._publishingNow) {
				return Promise.resolve({ ok: false, error: "A Steam Workshop publish is already in progress." });
			}

			var entries = normalizeSelectedEntries(detail.selectedEntries);
			if (!entries.length) {
				this._dispatchFailed({
					id: "",
					error: "No selected cards were provided for Steam Workshop publishing.",
					selectedEntries: []
				});
				return Promise.resolve({ ok: false, error: "No selected cards selected." });
			}

			var payload = this.buildPublishPayload(detail, entries);
			return this.publish(payload);
		},

		buildPublishPayload: function (detail, entries) {
			detail = detail || {};
			entries = entries || [];

			var title = safeString(
				detail.title ||
				detail.workshopTitle ||
				detail.name ||
				defaultTitleForEntries(entries)
			);

			var description = safeString(
				detail.description ||
				detail.workshopDescription ||
				"Created from CinterForge selected cards."
			);

			var tags = Array.isArray(detail.tags) && detail.tags.length
				? detail.tags.map(safeString).filter(Boolean)
				: this.options.defaultTags.slice();

			var clientJobId = safeString(detail.clientJobId || detail.jobId || detail.id || makeJobId());

			return {
				clientJobId: clientJobId,

				// Native message route.
				t: this.options.requestType,

				// Backend mode: native stages selected file(s) into the Progress folder
				// and passes that staging folder to SteamUGC.
				publishMode: safeString(detail.publishMode || "selected-files"),

				title: title,
				description: description,
				visibility: safeString(detail.visibility || this.options.defaultVisibility || "public"),
				tags: tags,

				// Keep the alert-bridge payload small and exact. Product v1.0 native
				// resolves selected cards from strict UCI / Cards-relative identity; do
				// not send absolute local paths across the JS/native/cloud boundary.
				selectedEntries: sanitizeSelectedEntriesForPortableJson(entries),
				selectedCount: entries.length,

				// Keep this as a simple string only. Do not include uiDetail or full
				// card metadata here; the alert bridge has practical size limits.
				uiSource: safeString(detail.source || "collection.select.create-steam-workshop")
			};
		},

		publish: function (payload) {
			var self = this;
			payload = payload || {};

			if (!window.CinterBridge || typeof window.CinterBridge.request !== "function") {
				var missing = {
					ok: false,
					id: safeString(payload.clientJobId || payload.id),
					error: "CinterBridge.request is not available."
				};
				this._dispatchFailed(missing);
				return Promise.resolve(missing);
			}

			var clientJobId = safeString(payload.clientJobId || makeJobId());
			payload.clientJobId = clientJobId;
			delete payload.id;

			this._activeJobs[clientJobId] = {
				id: clientJobId,
				payload: clonePlain(payload),
				startedAt: Date.now()
			};

			this._publishingNow = true;
			this._dispatchStarted(payload);
			// IMPORTANT: CinterBridge.request creates its own bridge correlation id and
			// stores that id in its pending map. If our payload also contains an `id`,
			// Object.assign({ t, id }, payload) inside CinterBridge overwrites the
			// bridge id, native replies with the client id, and _onNative cannot match
			// the pending request. That is the source of the misleading "bridge timeout"
			// errors even when Steam creates an item. Keep our UI id as clientJobId and
			// let CinterBridge own the transport id.
			var bridgePayload = clonePlain(payload);
			delete bridgePayload.id;
			delete bridgePayload.t;
			try { console.log("[CinterForgeWorkshopUploader] sending workshop.publish", bridgePayload); } catch (_) { }

			return window.CinterBridge.request(this.options.requestType, bridgePayload, {
				timeoutMs: this.options.timeoutMs,
				acceptedTimeoutMs: this.options.acceptedTimeoutMs
			}).then(function (resp) {
				var result = normalizeNativeResult(resp);
				result.id = result.id || clientJobId;
				result.clientJobId = clientJobId;
				result.payload = clonePlain(payload);

				delete self._activeJobs[clientJobId];
				self._publishingNow = false;

				if (result.ok === false) {
					self._dispatchFailed(result);
					return result;
				}

				return self.allocateWorkshopCardUci().then(function (preallocatedUci) {
					result.preallocatedWorkshopUci = preallocatedUci;
					result.jsonRecordUrl = buildJsonRecordUrl(preallocatedUci);

					return self.uploadAndRegisterWorkshopCard(result, null).then(function (providerResult) {
						if (providerResult) result.providerResult = clonePlain(providerResult);

						if (!providerResult || providerResult.ok === false) {
							self._dispatchCompleted(result);
							return result;
						}

						result.uploadedJsonUrl = safeString(providerResult.uploadedJsonUrl || providerResult.jsonRecordUrl || result.jsonRecordUrl);
						result.jsonRecordUrl = result.uploadedJsonUrl;

						return self.createWorkshopCardForPublishResult(result).then(function (createdCard) {
							if (createdCard) result.workshopCard = clonePlain(createdCard);
							self._dispatchCompleted(result);
							return result;
						});
					});
				}).catch(function (cardError) {
					result.workshopCardError = cardError && cardError.message ? cardError.message : String(cardError || "Workshop card save failed.");
					console.warn("[CinterForgeWorkshopUploader] Workshop card save failed:", cardError);
					self._dispatchCompleted(result);
					return result;
				});
			}).catch(function (err) {
				var failed = {
					ok: false,
					id: clientJobId,
					error: err && err.message ? err.message : String(err || "Steam Workshop publish failed."),
					payload: clonePlain(payload)
				};

				delete self._activeJobs[clientJobId];
				self._publishingNow = false;
				self._dispatchFailed(failed);
				return failed;
			});
		},

		allocateWorkshopCardUci: function () {
			if (window.Cinter && typeof window.Cinter.GenerateUCI === "function") {
				return Promise.resolve(window.Cinter.GenerateUCI("steam_workshop")).then(function (freshUci) {
					return freshUci && freshUci.getCardUCIString ? freshUci.getCardUCIString() : safeString(freshUci);
				}).catch(function (e) {
					try { console.warn("[CinterForgeWorkshopUploader] preallocate Workshop card UCI failed.", e); } catch (_) { }
					return "";
				});
			}

			return Promise.resolve("");
		},

		createWorkshopCardForPublishResult: function (result) {
			result = result || {};
			var payload = result.payload || {};
			var entries = normalizeSelectedEntries(payload.selectedEntries);
			var sourceEntry = entries.length ? entries[0] : null;

			if (!sourceEntry) {
				return Promise.resolve(null);
			}

			if (!window.Cinter || typeof window.Cinter.CreateCardFromImageAndMetadataAsync !== "function") {
				return Promise.resolve(null);
			}

			var publishedFileId = safeString(result.publishedFileId || result.published_file_id || result.fileId);
			var workshopPageUrl = safeString(result.workshopPageUrl || result.workshop_page_url || buildWorkshopPageUrl(publishedFileId));
			var title = safeString(payload.title || defaultTitleForEntries(entries));
			var description = safeString(payload.description || "Created from CinterForge selected cards.");
			var portableEntries = sanitizeSelectedEntriesForPortableJson(entries);
			var selectedEntriesJson = "";
			try { selectedEntriesJson = JSON.stringify(portableEntries); } catch (_) { selectedEntriesJson = ""; }

			var preallocatedUci = safeString(result.preallocatedWorkshopUci || result.uci);
			var jsonRecordUrl = safeString(result.uploadedJsonUrl || result.jsonRecordUrl || buildJsonRecordUrl(preallocatedUci));


			var workshopPayload = {
				kind: "steam_workshop_card",
				version: 1,
				title: title,
				description: description,
				publishedFileId: publishedFileId,
				workshopPageUrl: workshopPageUrl,
				jsonRecordUrl: jsonRecordUrl,
				previewUrl: safeString(result.previewUrl || result.preview_url),
				hcontentFile: safeString(result.hcontentFile || result.hcontent_file),
				hcontentPreview: safeString(result.hcontentPreview || result.hcontent_preview),
				selectedCount: entries.length,
				selectedEntries: portableEntries
			};

			var workshopPayloadBlob = null;
			try {
				workshopPayloadBlob = new Blob([JSON.stringify(workshopPayload, null, 2)], { type: "application/json" });
			} catch (_) {
				workshopPayloadBlob = null;
			}

			var cardAssets = [];
			if (workshopPayloadBlob) {
				cardAssets.push({
					id: "workshop_payload",
					name: "workshop_payload.json",
					path: "workshop/workshop_payload.json",
					role: "workshop-payload",
					kind: "json",
					mime: "application/json",
					blob: workshopPayloadBlob,
					metadata: {
						publishedFileId: publishedFileId,
						workshopPageUrl: workshopPageUrl
					}
				});
			}

			var metadata = {
				save_intent: "new-card",
				uci: preallocatedUci,
				qr_text: jsonRecordUrl,
				qrText: jsonRecordUrl,
				json_record_url: jsonRecordUrl,
				jsonRecordUrl: jsonRecordUrl,

				// Use the special steam_workshop category. Strict v1.0 storage maps this to:
				//   Cards/<Publisher>/WRKS/<YYYYMMDD>/<UCI>.jpg
				card_category: "steam_workshop",
				cardCategory: "steam_workshop",
				card_section: "WRKS",
				cardSection: "WRKS",
				card_folder: "WRKS",
				cardFolder: "WRKS",
				template_name: "MAKER-Workshop",
				template: "MAKER-Workshop",
				template_id: "MAKER-Workshop",
				templateId: "MAKER-Workshop",
				card_title: title,
				title: title,
				prompt_text: description,
				prompt: description,
				steam_workshop_id: publishedFileId,
				published_file_id: publishedFileId,
				workshop_page_url: workshopPageUrl,
				workshop_url: workshopPageUrl,
				preview_url: safeString(result.previewUrl || result.preview_url),
				hcontent_file: safeString(result.hcontentFile || result.hcontent_file),
				hcontent_preview: safeString(result.hcontentPreview || result.hcontent_preview),
				workshop_selected_count: String(entries.length),
				workshop_selected_entries_json: selectedEntriesJson,
				source_uci: safeString(sourceEntry.uci),
				source_image_uri: safeString(sourceEntry.folder && sourceEntry.file ? (sourceEntry.folder + "/" + sourceEntry.file) : sourceEntry.imageUrl),
				powered_by: "Powered by CinterForge"
			};

			updateStatus("Creating Steam Workshop card…", "loading", "task");

			return window.Cinter.CreateCardFromImageAndMetadataAsync({
				sourceEntry: sourceEntry,
				metadata: metadata,
				cardAssets: cardAssets,
				payloadEntries: entries,
				embedSourceCardsAsAssets: true,
				embeddedFor: "steam_workshop",
				cardCategory: "steam_workshop",
				templateName: "MAKER-Workshop",
				qrText: jsonRecordUrl,
				renderTemplate: true,
				saveIntent: "new-card",
				title: title
			}).then(function (created) {
				if (created && created.ok !== false) {
					updateStatus("Steam Workshop card saved.", "success", "push");
					dispatchDocumentEvent("cinterforge:workshop-card-created", {
						ok: true,
						workshopResult: clonePlain(result),
						card: clonePlain(created)
					});
				}
				return created || null;
			});
		},

		uploadAndRegisterWorkshopCard: function (result, createdCard) {
			result = result || {};
			createdCard = createdCard || null;

			var publishedFileId = safeString(result.publishedFileId || result.published_file_id || result.fileId);
			var uci = safeString(
				result.preallocatedWorkshopUci ||
				(createdCard && createdCard.uci) ||
				(createdCard && createdCard.metadata && createdCard.metadata.uci) ||
				(result.workshopCard && result.workshopCard.uci) ||
				""
			);
			var sourceUci = firstSelectedSourceUci(result, createdCard);
			var steamId = findSteamIdentityFallback(result);

			try {
				console.log("[CinterForgeWorkshopUploader] provider mirror begin", {
					publishedFileId: publishedFileId,
					uci: uci,
					sourceUci: sourceUci,
					steamIdPresent: !!steamId,
					createdCard: clonePlain(createdCard)
				});
			} catch (_) { }

			if (!publishedFileId) {
				return Promise.resolve({ ok: false, error: "Missing publishedFileId; cannot register Workshop card." });
			}
			if (!uci) {
				return Promise.resolve({ ok: false, error: "Missing Workshop card UCI; cannot mirror/register." });
			}
			if (!sourceUci) {
				return Promise.resolve({ ok: false, error: "Missing selected source UCI; cannot upload CDN payload_backup.", uci: uci, publishedFileId: publishedFileId });
			}

			updateStatus("Uploading source card fallback to Cloudflare…", "loading", "task");

			var cloudflarePayload = {
				uci: uci,
				sourceUci: sourceUci,
				source_uci: sourceUci,
				backupKind: "original-card",
				backup_kind: "original-card",
				contentType: "image/jpeg",
				content_type: "image/jpeg"
			};

			try { console.log("[CinterForgeWorkshopUploader] calling cloudflare.uploadFile", cloudflarePayload); } catch (_) { }

			return bridgeRequest("cloudflare.uploadFile", cloudflarePayload, {
				timeoutMs: 180000,
				acceptedTimeoutMs: 180000
			}).then(function (cloudflareResult) {
				try { console.log("[CinterForgeWorkshopUploader] cloudflare.uploadFile result", clonePlain(cloudflareResult)); } catch (_) { }

				if (!cloudflareResult || cloudflareResult.ok === false) {
					updateStatus("Cloudflare upload failed: " + safeString(cloudflareResult && cloudflareResult.error), "error", "push");
					return { ok: false, stage: "cloudflare.uploadFile", cloudflare: clonePlain(cloudflareResult) };
				}

				var cloudflareData = unwrapBridgeResult(cloudflareResult);
				var publicUrl = firstNonEmptyString(
					cloudflareData.publicUrl,
					cloudflareData.public_url,
					cloudflareData.url,
					cloudflareData.cdn_ref,
					cloudflareData.cdnRef,
					cloudflareResult.publicUrl,
					cloudflareResult.public_url,
					cloudflareResult.url,
					cloudflareResult.cdn_ref,
					cloudflareResult.cdnRef
				);

				if (!publicUrl) {
					try {
						console.warn("[CinterForgeWorkshopUploader] Cloudflare upload succeeded but public URL was not found", clonePlain(cloudflareResult));
					} catch (_) { }
				}

				updateStatus("Fetching Steam Workshop details…", "loading", "task");

				var steamDetailsPayload = {
					publishedFileId: publishedFileId,
					published_file_id: publishedFileId,
					workshop_id: publishedFileId
				};

				try { console.log("[CinterForgeWorkshopUploader] calling steam.getPublishedFileDetails", steamDetailsPayload); } catch (_) { }

				return bridgeRequest("steam.getPublishedFileDetails", steamDetailsPayload, {
					timeoutMs: 60000,
					acceptedTimeoutMs: 60000
				}).then(function (steamDetailsResult) {
					try { console.log("[CinterForgeWorkshopUploader] steam.getPublishedFileDetails result", clonePlain(steamDetailsResult)); } catch (_) { }

					var steamDetails = unwrapBridgeResult(steamDetailsResult);
					var steamFileUrl = firstNonEmptyString(steamDetails.fileUrl, steamDetails.file_url);
					var steamPreviewUrl = firstNonEmptyString(steamDetails.previewUrl, steamDetails.preview_url);
					var steamHcontentFile = firstNonEmptyString(steamDetails.hcontentFile, steamDetails.hcontent_file);
					var steamHcontentPreview = firstNonEmptyString(steamDetails.hcontentPreview, steamDetails.hcontent_preview);

					if (!steamDetailsResult || steamDetailsResult.ok === false) {
						try {
							console.warn("[CinterForgeWorkshopUploader] Steam details lookup failed; continuing with fallbacks", clonePlain(steamDetailsResult));
						} catch (_) { }
					}

					updateStatus("Registering Workshop card with UCReg…", "loading", "task");

					if (!steamId) {
						try {
							console.warn("[CinterForgeWorkshopUploader] UCReg steam_id is still missing before register payload", {
								result: clonePlain(result),
								cinterSteamUser: getObjectPath(window, ["Cinter", "gSteamUser"])
							});
						} catch (_) { }
					}

					var title = firstNonEmptyString(
						result.name,
						result.title,
						result.card_title,
						result.payload && result.payload.title,
						createdCard && createdCard.name,
						createdCard && createdCard.title,
						createdCard && createdCard.metadata && createdCard.metadata.card_title,
						createdCard && createdCard.metadata && createdCard.metadata.title,
						uci
					);

					var description = firstNonEmptyString(
						result.description,
						result.desc,
						result.payload && result.payload.description,
						createdCard && createdCard.description,
						createdCard && createdCard.metadata && createdCard.metadata.prompt_text,
						createdCard && createdCard.metadata && createdCard.metadata.description,
						"Steam Workshop card " + publishedFileId + " mirrored by CinterForge."
					);

					var publisherId = firstNonEmptyString(
						result.pub_id,
						result.publisher_id,
						result.steam_id_hashed,
						result.payload && result.payload.pub_id,
						createdCard && createdCard.metadata && createdCard.metadata.pub_id,
						createdCard && createdCard.metadata && createdCard.metadata.steam_id_hashed,
						window.Cinter && window.Cinter.gMachineNameHashed,
						window.cinter && window.cinter.gMachineNameHashed,
						window.gCinter && window.gCinter.gMachineNameHashed,
						steamId
					);

					var registryUrl = "https://ucreg.io/registry/" + encodeURIComponent(uci);
					var jsonRecordUrl = buildJsonRecordUrl(uci);
					var workshopPageUrl = buildWorkshopPageUrl(publishedFileId);
					var previewUrl = firstNonEmptyString(result.previewUrl, result.preview_url);

					var registryRecord = {
						action: "create",
						uci: uci,
						name: title,
						description: description,
						type: "card",
						image_url: firstNonEmptyString(steamPreviewUrl, previewUrl, publicUrl),
						card_url: firstNonEmptyString(steamFileUrl, workshopPageUrl, registryUrl),
						json_blob: {
							payload_backup: publicUrl
						},
						is_active: 1,
						language: "en",
						user_id: steamId,
						pub_id: publisherId
					};

					var localPathLeak = CinterWorkshopUploaderValidateRegistryMirror(registryRecord);
					if (localPathLeak) {
						console.error("[CinterForgeWorkshopUploader] refusing to upload/register registry mirror", localPathLeak, registryRecord);
						return {
							ok: false,
							stage: "registry.local_path_guard",
							error: localPathLeak,
							uci: uci,
							publishedFileId: publishedFileId
						};
					}

					var registerPayload = {
						action: "create",
						uci: registryRecord.uci,
						name: registryRecord.name,
						description: registryRecord.description,
						type: registryRecord.type,
						image_url: registryRecord.image_url,
						card_url: registryRecord.card_url,
						json_blob: registryRecord.json_blob || {},
						is_active: registryRecord.is_active,
						language: registryRecord.language,
						user_id: registryRecord.user_id,
						pub_id: registryRecord.pub_id
					};

					var assetRecordJson = "";
					try {
						assetRecordJson = JSON.stringify(registryRecord, null, 2);
					} catch (_) {
						assetRecordJson = "";
					}

					updateStatus("Uploading UCReg JSON record to Cloudflare…", "loading", "task");

					try { console.log("[CinterForgeWorkshopUploader] calling cloudflare.uploadJson", { uci: uci, jsonUrl: jsonRecordUrl, bytes: assetRecordJson.length }); } catch (_) { }

					return bridgeRequest("cloudflare.uploadJson", {
						uci: uci,
						json: assetRecordJson,
						jsonBody: assetRecordJson,
						contentType: "application/json",
						content_type: "application/json"
					}, {
						timeoutMs: 120000,
						acceptedTimeoutMs: 120000
					}).then(function (jsonUploadResult) {
						try { console.log("[CinterForgeWorkshopUploader] cloudflare.uploadJson result", clonePlain(jsonUploadResult)); } catch (_) { }

						if (!jsonUploadResult || jsonUploadResult.ok === false) {
							updateStatus("Cloudflare JSON upload failed: " + safeString(jsonUploadResult && jsonUploadResult.error), "error", "push");
							return {
								ok: false,
								stage: "cloudflare.uploadJson",
								cloudflare: clonePlain(cloudflareResult),
								jsonUpload: clonePlain(jsonUploadResult),
								uci: uci,
								publishedFileId: publishedFileId,
								publicUrl: publicUrl,
								jsonRecordUrl: jsonRecordUrl
							};
						}

						var jsonUploadData = unwrapBridgeResult(jsonUploadResult);
						var uploadedJsonUrl = firstNonEmptyString(jsonUploadData.publicUrl, jsonUploadData.public_url, jsonRecordUrl);
						if (uploadedJsonUrl && uploadedJsonUrl !== jsonRecordUrl) {
							console.error("[CinterForgeWorkshopUploader] uploaded JSON URL mismatch", { expected: jsonRecordUrl, actual: uploadedJsonUrl });
							return {
								ok: false,
								stage: "cloudflare.uploadJson.url_mismatch",
								expectedJsonUrl: jsonRecordUrl,
								uploadedJsonUrl: uploadedJsonUrl,
								uci: uci,
								publishedFileId: publishedFileId
							};
						}

						try { console.log("[CinterForgeWorkshopUploader] calling ucreg.registerCard", registerPayload); } catch (_) { }

						return bridgeRequest("ucreg.registerCard", registerPayload, {
							timeoutMs: 120000,
							acceptedTimeoutMs: 120000
						}).then(function (ucregResult) {
							try { console.log("[CinterForgeWorkshopUploader] ucreg.registerCard result", clonePlain(ucregResult)); } catch (_) { }

							if (!ucregResult || ucregResult.ok === false) {
								updateStatus("UCReg registration failed: " + safeString(ucregResult && ucregResult.error), "error", "push");
								return {
									ok: false,
									stage: "ucreg.registerCard",
									cloudflare: clonePlain(cloudflareResult),
									jsonUpload: clonePlain(jsonUploadResult),
									ucreg: clonePlain(ucregResult),
									uci: uci,
									publishedFileId: publishedFileId,
									publicUrl: publicUrl
								};
							}

							updateStatus("Workshop card mirrored and registered.", "success", "push");
							return {
								ok: true,
								cloudflare: clonePlain(cloudflareResult),
								steamDetails: clonePlain(steamDetailsResult),
								jsonUpload: clonePlain(jsonUploadResult),
								ucreg: clonePlain(ucregResult),
								uci: uci,
								publishedFileId: publishedFileId,
								publicUrl: publicUrl,
								steamFileUrl: steamFileUrl,
								steamPreviewUrl: steamPreviewUrl,
								jsonRecordUrl: jsonRecordUrl
							};
						});
					});
				});
			});

		},

		_dispatchStarted: function (payload) {
			payload = payload || {};
			var count = Number(payload.selectedCount || (payload.selectedEntries ? payload.selectedEntries.length : 0)) || 0;
			updateStatus("Steam Workshop publish started for " + count + " selected card" + (count === 1 ? "" : "s") + ".", "loading", "task");

			dispatchDocumentEvent("cinterforge:workshop-publish-started", {
				id: payload.clientJobId,
				requestType: this.options.requestType,
				payload: clonePlain(payload)
			});
		},

		_dispatchCompleted: function (result) {
			var publishedFileId = safeString(result.publishedFileId || result.published_file_id || result.fileId);
			var fileId = publishedFileId ? (" #" + publishedFileId) : "";
			var workshopPageUrl = safeString(result.workshopPageUrl || result.workshop_page_url || buildWorkshopPageUrl(publishedFileId));

			result.publishedFileId = publishedFileId;
			result.workshopPageUrl = workshopPageUrl;

			if (workshopPageUrl) {
				try { console.log("[CinterForgeWorkshopUploader] Steam Workshop page URL:", workshopPageUrl); } catch (_) { }
			}
			if (result.publishedFileDetailsJson) {
				try { console.log("[CinterForgeWorkshopUploader] GetPublishedFileDetails:", result.publishedFileDetailsJson); } catch (_) { }
			}

			var status = "Steam Workshop publish complete" + fileId;
			if (workshopPageUrl) status += ". Page: " + workshopPageUrl;
			if (result.publishedFileDetailsAvailable === false && result.publishedFileDetailsError) {
				status += " - GetPublishedFileDetails: " + result.publishedFileDetailsError;
			}
			updateStatus(status, result.publishedFileDetailsAvailable === false ? "warning" : "success", "push");

			if (workshopPageUrl) {
				copyTextToClipboard(workshopPageUrl).then(function (copied) {
					if (!copied) {
						try { console.warn("[CinterForgeWorkshopUploader] clipboard copy failed; Workshop page URL:", workshopPageUrl); } catch (_) { }
					}
				});
			}

			dispatchDocumentEvent("cinterforge:workshop-publish-completed", result);
			dispatchDocumentEvent("cinterforge:workshop-publish-response", result);
		},

		_dispatchFailed: function (result) {
			var message = result && result.error ? result.error : "Steam Workshop publish failed.";
			updateStatus(message, "error", "push");

			dispatchDocumentEvent("cinterforge:workshop-publish-failed", result || { ok: false, error: message });
			dispatchDocumentEvent("cinterforge:workshop-publish-response", result || { ok: false, error: message });
		},

		getActiveJobs: function () {
			return clonePlain(this._activeJobs);
		}
	};

	window.CinterForgeWorkshopUploader = CinterForgeWorkshopUploader;

	function bootCinterForgeWorkshopUploader() {
		try {
			if (window.cinterForgeWorkshopUploader && typeof window.cinterForgeWorkshopUploader.destroy === "function") {
				window.cinterForgeWorkshopUploader.destroy();
			}
			window.cinterForgeWorkshopUploader = new CinterForgeWorkshopUploader({ autoInit: true });

			if (window.Cinter && typeof window.Cinter.RegisterCinterForgePlugin === "function") {
				window.Cinter.gPlugins = window.Cinter.gPlugins || {};
				window.Cinter.RegisterCinterForgePlugin("CinterForgeWorkshopUploader", window.cinterForgeWorkshopUploader);
			}
		} catch (e) {
			console.warn("[CinterForgeWorkshopUploader] boot failed", e);
		}
	}


	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", bootCinterForgeWorkshopUploader, { once: true });
	} else {
		bootCinterForgeWorkshopUploader();
	}
})();