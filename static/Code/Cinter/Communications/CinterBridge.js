; (() => {
	let nextId = 1;
	const pending = new Map(); // id -> resolve
	let enabled = false;

	let readyResolve = null;
	let readyPromise = null;

	let pingTimer = null;
	let hasBridge = false

	function ensureReadyPromise() {
		if (!readyPromise) readyPromise = new Promise(r => (readyResolve = r));
		return readyPromise;
	}

	function sendToNative(name, obj) {
		if (hasBridge) {
			alert(name + "|" + JSON.stringify(obj));
		}
	}

	function stopPing(ready) {
		if (pingTimer) {
			clearInterval(pingTimer);
			pingTimer = null;
		}
		if (window.CinterBridge.init_callback) {
			window.CinterBridge.init_callback();
		}
	}

	function markReady() {
		enabled = true;
		stopPing();
		if (readyResolve) {
			readyResolve(true);
			readyResolve = null;
		}
	}

	function onDragDrop(drop_info) {
		console.log("onDragDrop: " + JSON.stringify(drop_info))
	}

	function cleanBridgeString(value) {
		return String(value == null ? "" : value).trim();
	}

	function firstBridgeValue() {
		for (let i = 0; i < arguments.length; i++) {
			const value = cleanBridgeString(arguments[i]);
			if (value) return value;
		}
		return "";
	}

	function scansRelativePath(value) {
		let text = cleanBridgeString(value);
		if (!text || text === "undefined" || text === "null") return "";
		if (/^(data:|blob:)/i.test(text)) return "";
		try { text = decodeURIComponent(text); } catch (_) { }
		text = text.replace(/\\/g, "/");

		const scansMatch = /(?:^|\/)Scans\/(.+)$/i.exec(text);
		if (scansMatch && scansMatch[1]) return scansMatch[1].replace(/^\/+/, "");

		if (/^(https?:|file:)/i.test(text)) {
			try {
				const u = new URL(text, window.location.href);
				const path = decodeURIComponent(u.pathname || "").replace(/\\/g, "/");
				const m = /(?:^|\/)Scans\/(.+)$/i.exec(path);
				if (m && m[1]) return m[1].replace(/^\/+/, "");
			} catch (_) { }
			return "";
		}

		return text.replace(/^Scans\//i, "").replace(/^\/+/, "");
	}

	function buildUploaderDetail(raw, addedResult) {
		raw = raw || {};
		addedResult = addedResult || {};

		const scansPath = scansRelativePath(firstBridgeValue(
			raw.scan_uci, raw.scanUci, raw.scanUCI, raw.scansPath, raw.scanPath, raw.scan_path,
			raw.source_image_uri, raw.sourceImageUri, raw.source_image_id, raw.sourceImageId,
			raw.itemId, raw.item_id, raw.path, raw.filePath, raw.absolutePath, raw.url, raw.uci,
			addedResult.scan_uci, addedResult.scanUci, addedResult.scanUCI, addedResult.scansPath, addedResult.scanPath, addedResult.scan_path,
			addedResult.source_image_uri, addedResult.sourceImageUri, addedResult.source_image_id, addedResult.sourceImageId,
			addedResult.itemId, addedResult.item_id, addedResult.path, addedResult.filePath, addedResult.absolutePath, addedResult.url, addedResult.uci
		));

		const name = firstBridgeValue(raw.name, raw.fileName, raw.file_name, addedResult.name, addedResult.fileName, addedResult.file_name, scansPath);
		const url = firstBridgeValue(raw.url, raw.src, raw.imageUrl, raw.image_url, addedResult.url, addedResult.src, addedResult.imageUrl, addedResult.image_url, addedResult.dataUrl);
		const componentName = firstBridgeValue(raw.component, raw.componentName, raw.dropUploaderName, raw.uploader, addedResult.component, addedResult.componentName, addedResult.dropUploaderName, addedResult.uploader);

		return Object.assign({}, raw, addedResult, {
			component: componentName,
			componentName: componentName,
			dropUploaderName: componentName,
			name: name,
			fileName: name,
			file_name: name,
			scansPath: scansPath || name,
			itemId: scansPath || name,
			source_image_uri: scansPath || name,
			source_image_id: scansPath || name,
			url: url
		});
	}


	function nativeImportOriginalName(raw, addedResult, fallbackName) {
		raw = raw || {};
		addedResult = addedResult || {};
		return firstBridgeValue(
			raw.originalFilename, raw.original_filename, raw.originalName, raw.original_name,
			raw.sourceFilename, raw.source_filename, raw.sourceFileName, raw.source_file_name,
			raw.localFilename, raw.local_filename, raw.localFileName, raw.local_file_name,
			addedResult.originalFilename, addedResult.original_filename, addedResult.originalName, addedResult.original_name,
			addedResult.sourceFilename, addedResult.source_filename, addedResult.sourceFileName, addedResult.source_file_name,
			addedResult.localFilename, addedResult.local_filename, addedResult.localFileName, addedResult.local_file_name,
			raw.fileName, raw.file_name, raw.name,
			addedResult.fileName, addedResult.file_name, addedResult.name,
			fallbackName
		);
	}

	function fetchNativeImportBlob(importInfo, addedResult) {
		if (addedResult && addedResult.blob instanceof Blob && addedResult.blob.size) {
			return Promise.resolve(addedResult.blob);
		}
		const url = firstBridgeValue(
			addedResult && (addedResult.url || addedResult.src || addedResult.imageUrl || addedResult.image_url),
			importInfo && (importInfo.url || importInfo.src || importInfo.imageUrl || importInfo.image_url)
		);
		if (!url) return Promise.resolve(null);
		return fetch(url, { cache: "no-store" })
			.then((response) => {
				if (!response || !response.ok) throw new Error("native import fetch failed: " + (response ? response.status : "no response"));
				return response.blob();
			})
			.catch((err) => {
				console.warn("CinterBridge native import blob fetch failed", err);
				return null;
			});
	}

	function publishNativeImportToCinter(importInfo, addedResult) {
		if (!window.Cinter || typeof window.Cinter.FileImported !== "function") return Promise.resolve(false);
		const detail = buildUploaderDetail(importInfo || {}, addedResult || {});
		return fetchNativeImportBlob(importInfo || {}, addedResult || {}).then((blob) => {
			if (!(blob instanceof Blob) || !blob.size) return false;

			const filename = nativeImportOriginalName(importInfo || {}, addedResult || {}, detail.name || "native-import");
			const fileInfo = {
				name: filename,
				fileName: filename,
				file_name: filename,
				path: detail.path || detail.scansPath || "",
				scansPath: detail.scansPath || "",
				scanPath: detail.scansPath || "",
				url: detail.url || "",
				src: detail.url || "",
				mimeType: blob.type || "application/octet-stream",
				mime_type: blob.type || "application/octet-stream",
				size: blob.size || 0,
				native: true,
				fromNativeImport: true,
				originalFilename: filename,
				original_filename: filename,
				source_image_uri: detail.source_image_uri || detail.scansPath || "",
				source_image_id: detail.source_image_id || detail.scansPath || ""
			};

			console.log("[CinterBridge] publishing native import bytes to Cinter.FileImported", {
				name: filename,
				bytes: blob.size || 0,
				mime: blob.type || "image/png",
				scansPath: fileInfo.scansPath
			});

			window.Cinter.FileImported(fileInfo, blob, "", [], [], []);
			return true;
		});
	}



	function shouldUseHttpCommandFallback() {
		// Preserve Desktop/native behavior whenever the C++ bridge is alive.
		// OpenSource/raw-browser mode is the case where no native bridge ever becomes ready.
		return !enabled || !hasBridge;
	}

	function httpCommandFallback(command, opts) {
		const resolvedCommand = cleanBridgeString(command);
		const options = opts || {};
		if (!resolvedCommand) {
			return Promise.resolve({ ok: false, error: "Missing cinter command", t: "cinter.command" });
		}

		let base = "";
		try {
			if (window.Cinter && typeof window.Cinter.GetViewerServiceBase === "function") {
				base = cleanBridgeString(window.Cinter.GetViewerServiceBase());
			}
		} catch (_) { }
		if (!base && window.location && window.location.origin) {
			base = window.location.origin;
		}
		if (!base) {
			return Promise.resolve({ ok: false, error: "Missing viewer service base for HTTP command fallback", t: "cinter.command" });
		}

		const timeoutMs = (options && typeof options.timeoutMs === "number") ? options.timeoutMs : 120000;
		const controller = (typeof AbortController !== "undefined") ? new AbortController() : null;
		let timer = null;
		if (controller && timeoutMs > 0) {
			timer = setTimeout(() => {
				try { controller.abort(); } catch (_) { }
			}, timeoutMs);
		}

		return fetch(base.replace(/\/$/, "") + "/cinter.command", {
			method: "POST",
			cache: "no-store",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ command: resolvedCommand }),
			signal: controller ? controller.signal : undefined
		}).then((r) => {
			return r.text().then((text) => {
				let payload = text;
				try { payload = JSON.parse(text); } catch (_) { }
				if (!r.ok) {
					return {
						ok: false,
						error: payload && payload.error ? payload.error : ("cinter.command failed: " + r.status),
						status: r.status,
						t: "cinter.command"
					};
				}
				return payload || { ok: true, t: "cinter.command" };
			});
		}).catch((err) => {
			return {
				ok: false,
				timeout: err && err.name === "AbortError",
				error: err && err.name === "AbortError" ? "bridge timeout" : String(err && err.message || err || "cinter.command failed"),
				t: "cinter.command"
			};
		}).finally(() => {
			if (timer) clearTimeout(timer);
		});
	}

	function dispatchUploaderEvent(eventName, detail) {
		try {
			document.dispatchEvent(new CustomEvent(eventName, { detail: detail || {} }));
		} catch (e) {
			console.warn("CinterBridge dispatch failed:", eventName, e);
		}
	}

	function publishUploaderImport(raw, addedResult) {
		const detail = buildUploaderDetail(raw, addedResult);

		// This is the authoritative ingestion point for native/crop uploads.
		// Store the scan asset identifier globally so Generate can still submit it
		// even if Forge's UI listener was not mounted yet. This is a scan id/path,
		// not the generated card UCI.
		try {
			if (window.Cinter) {
				window.Cinter.gLastImportedSourceImage = {
					source_image_uri: detail.source_image_uri || detail.scansPath || detail.itemId || "",
					source_image_id: detail.source_image_id || detail.scansPath || detail.itemId || "",
					scansPath: detail.scansPath || "",
					itemId: detail.itemId || "",
					url: detail.url || "",
					name: detail.name || "",
					raw: raw || {},
					result: addedResult || {},
					createdAt: Date.now()
				};
			}
		} catch (_) { }

		console.log("[CinterBridge] uploader import detail:", detail);
		dispatchUploaderEvent("dropuploader:result", detail);
		dispatchUploaderEvent("dropuploader:load-card", detail);
		dispatchUploaderEvent("cinter:file-imported", detail);
	}

	function onImport(import_info) {
		console.log("onImport:", import_info);

		if (!window.DropUploader || !DropUploader.addNativeImport) {
			console.warn("DropUploader.addNativeImport not available yet; retrying...");
			setTimeout(() => onImport(import_info), 250);
			return;
		}

		DropUploader.addNativeImport(import_info).then((r) => {
			if (!r) return;

			// Keep Cinter.importedImages consistent for DigitizeWorkspace
			if (window.Cinter) {
				Cinter.importedImages = Cinter.importedImages || {};
				Cinter.importedImages[r.name] = Cinter.importedImages[r.name] || {};
				Cinter.importedImages[r.name].file_info = {
					name: r.name,
					scansPath: r.scansPath || import_info.scansPath || import_info.scanPath || "",
					url: r.url || import_info.url || ""
				};
				Cinter.importedImages[r.name].file = r.dataUrl; // DigitizeWorkspace uses imageData.file
			}

			// Native crop/import results still publish uploader events for the live Forge UI,
			// but Source Card creation must flow through Cinter.FileImported so Cinter can hash
			// the actual fetched file bytes instead of a stale scan-name-only event.
			publishUploaderImport(import_info, r);
			publishNativeImportToCinter(import_info, r);
		}).catch(err => console.error("addNativeImport failed:", err));
	}


	function onCraftmaster(cm_info) {
		console.log("onCraftmaster:", cm_info);
		Cinter.gCraftMastetClient.messageHandler(cm_info)
	}



	function addScanToResultsList(import_info) {
		const comp = document.querySelector('[data-dropUploader]');
		if (!comp) {
			console.warn("dropUploader component not found yet");
			return;
		}

		const list = comp.querySelector('[data-dropUploader-resultList]');
		const template = comp.querySelector('[data-dropUploader-resultTemplate]');
		const countEl = comp.querySelector('[data-dropUploader-count]');

		if (!list || !template) {
			console.warn("drop uploader UI not found (list/template missing)");
			return;
		}

		// clone row
		const row = template.cloneNode(true);
		row.removeAttribute('data-dropUploader-resultTemplate');
		row.style.display = ''; // template might be hidden

		// fill name
		const nameEl = row.querySelector('[data-dropUploader-resultName]');
		if (nameEl) nameEl.textContent = import_info.name || '(scan)';

		// thumbnail
		const imgWrap = row.querySelector('[data-dropUploader-resultImages]');
		if (imgWrap) {
			imgWrap.innerHTML = '';
			const img = document.createElement('img');
			img.loading = 'lazy';
			img.alt = import_info.name || 'scan';
			img.src = import_info.url; // must be a fetchable URL
			if (import_info.scansPath) img.dataset.scansPath = import_info.scansPath;
			if (import_info.name) img.dataset.fileName = import_info.name;
			imgWrap.appendChild(img);
		}

		// Native crop results may arrive as a ready scan without a later click.
		// Tell Forge now; the click handler below still fires for explicit load-card workflows.
		publishUploaderImport(import_info, {
			component: comp && comp.dataset ? (comp.dataset.dropUploaderName || comp.dataset.dropuploaderName || '') : '',
			scansPath: import_info.scansPath,
			name: import_info.name,
			url: import_info.url
		});

		// click → load-card (DigitizeWorkspace listens for this)
		const btn = row.querySelector('[data-dropUploader-loadImageBtn]') || row;
		btn.addEventListener('click', async (e) => {
			e.preventDefault();
			e.stopPropagation();

			const dataUrl = await fetch(import_info.url)
				.then(r => r.blob())
				.then(b => new Promise(res => {
					const fr = new FileReader();
					fr.onload = () => res(fr.result);
					fr.readAsDataURL(b);
				}));

			const fakeFile = { name: import_info.name };
			document.dispatchEvent(new CustomEvent('dropuploader:load-card', {
				detail: buildUploaderDetail(import_info, {
					dataUrl,
					file: fakeFile,
					itemId: import_info.scansPath,
					scansPath: import_info.scansPath,
					source_image_uri: import_info.scansPath,
					source_image_id: import_info.scansPath,
					url: import_info.url
				})
			}));
		});

		// append
		list.appendChild(row);

		// update count
		if (countEl) {
			const n = parseInt(countEl.textContent || "0", 10) || 0;
			countEl.textContent = String(n + 1);
		}
	}


	// helper
	function armTimeout(id, timeoutMs) {
		if (!(timeoutMs > 0)) return null;
		return setTimeout(() => {
			const p = pending.get(id);
			if (!p) return;
			pending.delete(id);
			p.resolve({ ok: false, timeout: true, error: "bridge timeout", id, t: p.t });
		}, timeoutMs);
	}

	window.CinterBridge = {
		get enabled() { return enabled; },
		isSteamHost() {
			return window.CINTERFORGE_HOST_MODE === "Steam" && hasBridge;
		},

		init(callback_i) {
			if (window.CINTERFORGE_HOST_MODE === "Terminal") return;
			if (this._inited) {
				return;
			}
			this._inited = true;
			this.init_callback = callback_i;

			const ping = () => this.send("ack", { t: "ping", id: "0" });
			ping();
			let tries = 0;
			pingTimer = setInterval(() => {
				if (enabled) return stopPing();
				tries++;
				if (tries >= 100) return stopPing();
				ping();
			}, 1000);

		},

		reset() {
			// Only the Steam host announces its C++ transport through reset().
			// The Terminal WebView has its own explicit native host contract.
			if (window.CINTERFORGE_HOST_MODE === "Terminal") return;
			window.CINTERFORGE_HOST_MODE = "Steam";
			if (document.documentElement) document.documentElement.dataset.cinterHost = "Steam";
			hasBridge = true
			console.log("CinterBridge Enabled!")

			// Native transport may become available after init() already sent its
			// first ping. That first ping is intentionally dropped while hasBridge
			// is false. Send a fresh ping immediately when native calls reset() so
			// ready() cannot sit until timeout waiting for the next lifecycle event.
			if (this._inited && !enabled) {
				this.send("ack", { t: "ping", id: "0" });
			}
		},

		ready(timeoutMs = 5000) {
			if (window.CINTERFORGE_HOST_MODE === "Terminal") return Promise.resolve(false);
			this.init();
			if (enabled) return Promise.resolve(true);
			return Promise.race([
				ensureReadyPromise(),
				new Promise(r => setTimeout(() => r(false), timeoutMs)),
			]);
		},

		send(name, obj) {
			try { sendToNative(name, obj); }
			catch (e) { console.warn("sendToNative failed", e); }
		},
		unpackBridgeResult(resp) {
			// resp is the raw message from C++ bridge → JS
			// usually already parsed JSON, but be defensive
			let msg = resp;
			if (typeof resp === "string") {
				try {
					msg = JSON.parse(resp);
				} catch (e) {
					throw new Error("Invalid bridge JSON");
				}
			}

			// Sanity
			if (!msg || !msg.t) {
				throw new Error("Malformed bridge response");
			}

			// ACCEPTED = keep waiting
			if (msg.phase === "accepted") {
				return {
					phase: "accepted",
					ok: true,
					pending: true
				};
			}

			// DONE = terminal
			if (msg.phase === "done") {
				if (!msg.ok) {
					throw new Error(msg.error || "Bridge command failed");
				}

				// Normalize legacy Cinter-style payloads
				if (msg.result && msg.result.ok !== undefined) {
					return msg.result;
				}

				return msg.result ?? msg;
			}

			// Non-phase messages (legacy / http.get / aistep)
			if (msg.ok !== undefined) {
				if (!msg.ok) {
					throw new Error(msg.error || "Bridge request failed");
				}
				return msg;
			}

			throw new Error("Unknown bridge response shape");
		},



		request: function (t, payload, opts) {
			// OpenSource/raw-browser mode has no native bridge, but existing code may
			// still call CinterBridge.request("cinter.command", { command }). Only
			// use HTTP when the native bridge is not alive.
			const steamCommand = t === "cinter.command" &&
                /^\/?steam(?:\/|$)/i.test(cleanBridgeString(payload && payload.command));
            if (t === "cinter.command" && !steamCommand && shouldUseHttpCommandFallback()) {
                return httpCommandFallback(payload && payload.command, opts);
            }
            if (!this.isSteamHost()) {
                return Promise.resolve({ ok: false, error: "Steam host bridge is unavailable", t });
            }

			const id = String(nextId++);
			const msg = Object.assign({ t, id }, payload || {});

			const timeoutMs =
				(opts && typeof opts.timeoutMs === "number") ? opts.timeoutMs : 120000;

			// NEW: when we get "phase":"accepted", give it longer.
			const acceptedTimeoutMs =
				(opts && typeof opts.acceptedTimeoutMs === "number") ? opts.acceptedTimeoutMs : 120000;

			return new Promise((resolve) => {
				// Keep per-request state so _onNative can extend timers.
				const entry = {
					resolve,
					t,
					id,
					timeoutMs,
					acceptedTimeoutMs,
					timer: null,
					accepted: false,
					resolveOnAccepted: !!(opts && opts.resolveOnAccepted),
				};

				function armTimer(ms, reason) {
					// Always clear old timer before re-arming.
					if (entry.timer) {
						clearTimeout(entry.timer);
						entry.timer = null;
					}
					if (ms > 0) {
						entry.timer = setTimeout(() => {
							// Only fire if still pending
							if (pending.has(id)) {
								pending.delete(id);
								resolve({
									ok: false,
									timeout: true,
									error: reason || "bridge timeout",
									id,
									t
								});
							}
						}, ms);
					}
				}

				// initial timeout for getting at least accepted/done
				armTimer(timeoutMs, "bridge timeout");

				pending.set(id, entry);
				this.send(t, msg);
			});
		},
		_onNative(jsonStr) {
			let obj; try { obj = JSON.parse(jsonStr); } catch { return; }

			if (!this.isSteamHost()) return;
			if (obj && obj.t === "pong") { markReady(); return; }

			if (obj && obj.t === "drop") { onDragDrop(obj); return; }
			if (obj && obj.t === "drag") { onDragDrop(obj); return; }
			if (obj && obj.t === "import") { onImport(obj); return; }
			if (obj && obj.t === "craftmaster") { onCraftmaster(obj); return; }


			if (!obj || obj.id == null) return;
			const id = String(obj.id);

			const entry = pending.get(id);
			if (!entry) return;

			// If native sends a 2-phase response:
			//  - DO NOT resolve on "accepted"
			//  - BUT DO extend/reset timeout so it won't timeout or hang forever.
			if (obj.phase === "accepted") {
				entry.accepted = true;

				if (entry.resolveOnAccepted) {
					pending.delete(id);
					if (entry.timer) {
						clearTimeout(entry.timer);
						entry.timer = null;
					}
					entry.resolve(obj);
					return;
				}

				// Extend timeout window for async work.
				if (entry.timer) {
					clearTimeout(entry.timer);
					entry.timer = null;
				}
				if (entry.acceptedTimeoutMs > 0) {
					entry.timer = setTimeout(() => {
						if (pending.has(id)) {
							pending.delete(id);
							entry.resolve({
								ok: false,
								timeout: true,
								error: "bridge timeout (accepted but not completed)",
								id,
								t: entry.t,
								phase: "accepted"
							});
						}
					}, entry.acceptedTimeoutMs);
				}
				return;
			}

			// Any non-accepted response is terminal (phase:"done" or single-shot).
			pending.delete(id);
			if (entry.timer) {
				clearTimeout(entry.timer);
				entry.timer = null;
			}
			entry.resolve(obj);
		},

		SimpleTextInputDialog({ title, message, defaultValue }, opts) {
			return this.request("SimpleTextInputDialog", {
				title: title || "Input",
				message: message || "Enter text:",
				default: defaultValue || ""
			}, opts).then((resp) => {
				// resp is the raw native response object
				return {
					ok: !!resp.ok,
					value: resp.value || "",
					id: resp.id
				};
			});
		},




	};
})();
