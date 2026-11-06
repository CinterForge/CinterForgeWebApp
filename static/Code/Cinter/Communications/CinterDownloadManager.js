/*
CinterDownloadManager - Manages system download queue and cache
*/

(function () {
	/*
	Expose the download manager namespace on the page-global object.
	*/
	var global = (function () { return this; }).call();
	global.CinterDownloadManager = {};
})();

/*
Converts a Uint8Array view into a standalone ArrayBuffer covering only the
active byte range of that view.
*/
function u8ToArrayBuffer(u8) {
	return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}

/*
Maps the logical download type used by CinterDownloadManager to the appropriate
XMLHttpRequest.responseType value.
*/
function xhrResponseTypeFor(t) {
	if (t === "arraybuffer") return "arraybuffer";
	if (t === "blob") return "blob";
	if (t === "json") return "json";
	return "";
}

/*
Decodes a base64 string into a Uint8Array.
*/
function b64ToU8(b64) {
	const bin = atob(b64);
	const len = bin.length;
	const u8 = new Uint8Array(len);
	for (let i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
	return u8;
}

CinterDownloadManager = CinterDownloadManager || function () { };

/*
Constructs the download manager and immediately initializes runtime state.
*/
CinterDownloadManager = function (cinter) {
	this.init(cinter);
};

CinterDownloadManager.prototype = {
	constructor: CinterDownloadManager,

	/*
	----------------------------------------------------------------------------
	init
	----------------------------------------------------------------------------
	Initializes queue state, cache state, timeout handles, transport tunables,
	and bridge startup behavior.

	Runtime state initialized here:
		- cinter: application/service bridge
		- enabled: manager-level on/off flag
		- downloadStarted: single-flight guard for active transfer
		- queueActive: indicates queue drain loop has been entered
		- downloadQueue: FIFO list of CinterDownload items
		- fileSystem: in-memory cache keyed by path/url
		- timeout: deferred queue-drain timer handle

	Transport timeout tunables:
		- bridgeCmdTimeoutMs: async cinter.command accepted->done window
		- bridgeHttpTimeoutMs: bridge http.get timeout
		- xhrTimeoutMs: XHR fallback timeout
	*/
	init: function (cinter) {
		this.cinter = cinter;
		this.enabled = true;
		this.downloadStarted = false;
		this.queueActive = false;
		this.downloadQueue = [];
		this.fileSystem = {};
		this.cacheOrder = [];
		this.cacheBytes = 0;
		this.timeout = null;
		this.maxCacheEntries = 96;
		this.maxCacheBytes = 64 * 1024 * 1024;
		this.maxSingleCacheBytes = 8 * 1024 * 1024;

		// Tunables
		// IMPORTANT: cinter.command is async and may take a while.
		// If you use a short timeout, you'll "accepted" then timeout before "done".
		this.bridgeCmdTimeoutMs = 120000;   // 120s for cinter.command (adjust)
		this.bridgeHttpTimeoutMs = 15000;   // http.get timeout
		this.xhrTimeoutMs = 12000;          // xhr fallback timeout

		/*
		Initialize the bridge transport early when available so request routing can
		choose bridge vs XHR based on readiness.
		*/
		if (window.CinterBridge) {
			CinterBridge.init();
		}
	},

	/*
	----------------------------------------------------------------------------
	downloadItem
	----------------------------------------------------------------------------
	Creates a CinterDownload entry, pushes it into the FIFO queue, and triggers
	queue processing.
	*/
	downloadItem(url, path, type, completion, progress) {
		var download = new CinterDownload(this.cinter, url, path, type, completion, progress);
		this.downloadQueue.push(download);
		this.drainQueue();
	},

	/*
	----------------------------------------------------------------------------
	uncacheItem
	----------------------------------------------------------------------------
	Removes a cached entry by URL/path key if present.
	*/
	uncacheItem(url) {
		this.removeFile(url);
	},

	/*
	----------------------------------------------------------------------------
	drainQueue
	----------------------------------------------------------------------------
	Public queue-drain entry point. Currently forwards to the internal immediate
	drain method.
	*/
	drainQueue: function () {
		this._drainQueueNow();
	},

	/*
	----------------------------------------------------------------------------
	_drainQueueNow
	----------------------------------------------------------------------------
	Runs one pass of queue processing. If processing cannot advance immediately,
	schedules a short retry timer so the queue continues draining once the active
	transport becomes available.
	*/
	_drainQueueNow: function () {
		this.queueActive = true;
		if (!this.processQueue()) {
			if (this.timeout == null) {
				const self = this;
				this.timeout = setTimeout(function () {
					self.timeout = null;
					self._drainQueueNow();
				}, 500);
			}
		}
	},

	/*
	----------------------------------------------------------------------------
	fileExists
	----------------------------------------------------------------------------
	Returns true when a cached response exists for the supplied path key.
	*/
	fileExists: function (path) {
		return (path in this.fileSystem);
	},

	getApproxSize: function (responseObject) {
		if (responseObject == null) return 0;
		try {
			if (typeof Blob !== "undefined" && responseObject instanceof Blob) return responseObject.size || 0;
			if (responseObject instanceof ArrayBuffer) return responseObject.byteLength || 0;
			if (typeof Uint8Array !== "undefined" && responseObject instanceof Uint8Array) return responseObject.byteLength || 0;
			if (typeof responseObject === "string") return responseObject.length * 2;
			return JSON.stringify(responseObject).length * 2;
		} catch (_) {
			return 0;
		}
	},

	shouldCache: function (path, responseObject) {
		var key = String(path || "");
		if (!key) return false;
		if (/[?&]_=\d+/.test(key)) return false;
		if (/\.(jpg|jpeg|png|webp|gif|zip|map)(\?|$)/i.test(key)) return false;
		var size = this.getApproxSize(responseObject);
		if (size > this.maxSingleCacheBytes) return false;
		return true;
	},

	touchCacheEntry: function (path) {
		var key = String(path || "");
		if (!key) return;
		var idx = this.cacheOrder.indexOf(key);
		if (idx >= 0) this.cacheOrder.splice(idx, 1);
		this.cacheOrder.push(key);
		if (this.fileSystem[key]) {
			this.fileSystem[key].touchedAt = Date.now();
		}
	},

	evictCacheIfNeeded: function () {
		while (this.cacheOrder.length > this.maxCacheEntries || this.cacheBytes > this.maxCacheBytes) {
			var oldestKey = this.cacheOrder.shift();
			if (!oldestKey) break;
			if (!(oldestKey in this.fileSystem)) continue;
			this.removeFile(oldestKey);
		}
	},

	/*
	----------------------------------------------------------------------------
	removeFile
	----------------------------------------------------------------------------
	Removes a cached response entry if present.
	*/
	removeFile: function (path) {
		if (!(path in this.fileSystem)) return;
		var entry = this.fileSystem[path];
		if (entry && entry.__cacheEntry === true) {
			this.cacheBytes = Math.max(0, this.cacheBytes - (entry.size || 0));
		}
		delete this.fileSystem[path];
		var idx = this.cacheOrder.indexOf(path);
		if (idx >= 0) this.cacheOrder.splice(idx, 1);
	},

	/*
	----------------------------------------------------------------------------
	writeResponse
	----------------------------------------------------------------------------
	Writes a response object into the in-memory cache. Returns false when an
	entry already exists at that key.
	*/
	writeResponse: function (responseObject, path) {
		if (path in this.fileSystem) return false;
		var entry = {
			__cacheEntry: true,
			value: responseObject,
			size: this.getApproxSize(responseObject),
			createdAt: Date.now(),
			touchedAt: Date.now()
		};
		this.fileSystem[path] = entry;
		this.cacheOrder.push(path);
		this.cacheBytes += entry.size || 0;
		this.evictCacheIfNeeded();
	},

	/*
	----------------------------------------------------------------------------
	readResponse
	----------------------------------------------------------------------------
	Reads a cached response object. Returns false when the key is missing.
	*/
	readResponse: function (path) {
		if (!(path in this.fileSystem)) return false;
		var entry = this.fileSystem[path];
		if (entry && entry.__cacheEntry === true) {
			this.touchCacheEntry(path);
			return entry.value;
		}
		return entry;
	},

	/*
	----------------------------------------------------------------------------
	handleResponse
	----------------------------------------------------------------------------
	Finalizes a completed download.

	Responsibilities:
		- optionally cache the response under downloadFilePath
		- remove the completed item from the queue
		- clear the active single-flight flag
		- invoke the per-download completion callback asynchronously
		- continue draining the queue after user code returns

	User completion code is intentionally run after queue state is updated so
	callback-side reentrancy does not leave the manager stuck in an active state.
	*/
	handleResponse: function (response, downloadFilePath, download) {
		var self = this;

		if (downloadFilePath) {
			try {
				if (self.fileExists(downloadFilePath)) self.removeFile(downloadFilePath);
				if (self.shouldCache(downloadFilePath, response)) {
					self.writeResponse(response, downloadFilePath);
				}
			} catch {
				console.log("Failed to copy downloaded file");
			}
		}

		const completion = download.completion;

		// remove from queue BEFORE running user code
		this.downloadQueue.shift();
		this.downloadStarted = false;

		Promise.resolve().then(() => {
			try { completion(response, download.path, download.url); }
			catch (e) { console.error("download completion error", e); }
		});

		Promise.resolve().then(() => this.drainQueue());
	},

	/*
	----------------------------------------------------------------------------
	isCinterApi
	----------------------------------------------------------------------------
	Returns true when the URL targets a Cinter API endpoint on port 20380 or 20380.
	This is used to select cinter.command bridge routing instead of generic
	http.get or XHR transport.
	*/
	isCinterApi: function (url) {
		try {
			const u = new URL(url, window.location.href);
			return (u.port === "20380" || u.port === "20380");
		} catch {
			return false;
		}
	},

	/*
	----------------------------------------------------------------------------
	decodeCinterResultToType
	----------------------------------------------------------------------------
	Decodes a cinter.command payload into the JS type requested by the caller.

	Supported payload styles:
		- text payloads in payload.text
		- base64 binary payloads in payload.b64

	Supported target types:
		- arraybuffer
		- blob
		- text
		- json
		- Uint8Array fallback

	If the payload advertises failure or contains no usable text/b64 content, an
	Error is thrown.
	*/
	decodeCinterResultToType: function (payload, desiredType) {
		// payload is what your C++ puts in "result": { ok, mime, text|b64, status }
		if (!payload || payload.ok === false) {
			throw new Error(payload?.error || "cinter.command failed");
		}

		// Prefer text/json
		const mime = (payload.mime || "").toLowerCase();
		if (typeof payload.text === "string") {
			if (desiredType === "json" || mime.includes("json")) {
				return JSON.parse(payload.text);
			}
			if (desiredType === "text" || desiredType === "" || desiredType == null) {
				return payload.text;
			}
			// If caller wanted binary but we got text, return text.
			return payload.text;
		}

		// Base64 binary
		if (typeof payload.b64 === "string" && payload.b64.length) {
			const u8 = b64ToU8(payload.b64);
			if (desiredType === "arraybuffer") return u8ToArrayBuffer(u8);
			if (desiredType === "blob") return new Blob([u8], { type: payload.mime || "application/octet-stream" });
			// If caller asked for json/text but got binary, best effort:
			if (desiredType === "text" || desiredType === "json") {
				let text = new TextDecoder("utf-8").decode(u8);
				if (desiredType === "json") return JSON.parse(text);
				return text;
			}
			return u8;
		}

		// If we reach here, there’s no usable content
		throw new Error("cinter.command: missing text/b64");
	},

	/*
	----------------------------------------------------------------------------
	decodeHttpGetToType
	----------------------------------------------------------------------------
	Decodes a bridge http.get payload into the requested JS type.

	Supported source fields:
		- response_data
		- bodyB64
		- b64

	Supported target types:
		- arraybuffer
		- blob
		- text
		- json
		- Uint8Array fallback

	Text and JSON decoding trim UTF-8 BOM and trailing null bytes to tolerate
	native/transport formatting artifacts.
	*/
	// Decode http.get payload into requested JS type
	decodeHttpGetToType: function (payload, desiredType) {
		if (!payload || payload.ok === false) {
			throw new Error(payload?.error || "http.get failed");
		}

		const b64 = payload.response_data || payload.bodyB64 || payload.b64;
		const mime = payload.mime || payload.content_type || "application/octet-stream";

		if (typeof b64 !== "string" || !b64.length) {
			throw new Error("http.get: missing base64 payload");
		}

		const u8 = b64ToU8(b64);

		if (desiredType === "arraybuffer") {
			return u8ToArrayBuffer(u8);
		} else if (desiredType === "blob") {
			return new Blob([u8], { type: mime });
		} else if (desiredType === "text") {
			let text = new TextDecoder("utf-8").decode(u8);
			if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
			return text.replace(/\u0000+$/, "");
		} else if (desiredType === "json") {
			let text = new TextDecoder("utf-8").decode(u8);
			if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
			text = text.replace(/\u0000+$/, "");
			return JSON.parse(text);
		}

		// fallback
		return u8;
	},

	/*
	----------------------------------------------------------------------------
	unpackBridgeResult
	----------------------------------------------------------------------------
	Normalizes CinterBridge-style responses into a terminal or pending payload.

	Response shapes handled:
		- JSON string input
		- two-phase responses: phase:"accepted" / phase:"done"
		- one-shot responses with msg.ok
		- msg.result payload wrapping
		- JSON-string result payloads

	Return rules:
		- phase:"accepted" returns a pending marker object
		- phase:"done" returns the result payload (or msg itself)
		- one-shot msg.ok returns msg directly
		- malformed or failed shapes throw an Error
	*/
	unpackBridgeResult(resp) {
		// resp may be an object or a JSON string
		let msg = resp;
		if (typeof resp === "string") {
			try { msg = JSON.parse(resp); }
			catch { throw new Error("Bridge: invalid JSON"); }
		}

		if (!msg || typeof msg !== "object") {
			throw new Error("Bridge: malformed response");
		}

		// Two-phase: accepted => keep waiting (caller should ignore)
		if (msg.phase === "accepted") {
			return { pending: true, phase: "accepted", ok: true, id: msg.id, t: msg.t };
		}

		// Two-phase: done => terminal
		if (msg.phase === "done") {
			if (msg.ok === false) {
				throw new Error(msg.error || "Bridge: command failed");
			}

			// The *real* payload is usually in msg.result
			let out = (msg.result !== undefined) ? msg.result : msg;

			// If result is a JSON string, try to parse it (but don't require it)
			if (typeof out === "string") {
				const s = out.trim();
				if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
					try { out = JSON.parse(s); } catch { /* leave as string */ }
				}
			}

			return out;
		}

		// One-shot messages (http.get, aistep, etc.)
		if (msg.ok !== undefined) {
			if (msg.ok === false) {
				throw new Error(msg.error || "Bridge: request failed");
			}
			return msg;
		}

		// If we got here, it’s an unexpected shape
		throw new Error("Bridge: unknown response shape");
	}
	,

	/*
	----------------------------------------------------------------------------
	processQueue
	----------------------------------------------------------------------------
	Processes the current head of the download queue and returns:

		true
			when the queue is empty

		false
			when processing is still active, blocked, deferred, or has scheduled
			further work

	High-level behavior:
		1. Validate queue head and short-circuit cache hits.
		2. Enforce single-flight download behavior.
		3. If bridge exists but is not ready, defer instead of falling back to XHR
		   to avoid duplicate downloads.
		4. Decide between bridge transport and XHR fallback.
		5. Route cinter API URLs to cinter.command.
		6. Route regular URLs to bridge http.get when allowed.
		7. Fall back to XHR when bridge is unavailable or disabled for this item.

	Per-item bridge disabling:
		Some URL patterns are explicitly forced away from bridge transport because
		they are large, awkward, or have known behavior that is safer through XHR.
	*/
	processQueue: function () {
		const self = this;

		if (self.downloadQueue.length === 0) return true;

		const download = self.downloadQueue[0];
		download._bridgeAttempts = download._bridgeAttempts || 0;

		var url = download.url;
		const path = download.path;

		if (!url || typeof url !== "string") {
			console.warn("DownloadManager: invalid url", url, "path=", path);
			self.handleResponse(null, path, download);
			return false;
		}

		// Cache hit
		if (self.fileExists(path)) {
			const completion = download.completion;
			const file = self.readResponse(path);

			self.downloadQueue.shift();
			self.downloadStarted = false;

			Promise.resolve().then(() => {
				try { completion(file, path, url); }
				catch (e) { console.error("download completion error", e); }
			});

			return false;
		}

		// Single-flight guard
		if (self.downloadStarted) return false;
		self.downloadStarted = true;

		// ------------------------------------------------------------
		// If bridge exists but isn't ready yet, DO NOT XHR fallback.
		// Otherwise you'll download once via XHR and again via bridge later.
		// ------------------------------------------------------------
		if (window.CinterBridge && typeof CinterBridge.request === "function" && !CinterBridge.enabled && CinterBridge.hasBridge) {
			self.downloadStarted = false;

			if (self.timeout == null) {
				self.timeout = setTimeout(function () {
					self.timeout = null;
					self._drainQueueNow();
				}, 100);
			}
			return false;
		}

		// ------------------------------------------------------------
		// Decide bridge vs XHR
		// ------------------------------------------------------------
		const allowBridge =
			window.CinterBridge &&
			CinterBridge.enabled &&
			typeof CinterBridge.request === "function" &&
			/^https?:\/\//i.test(url) &&
			!/\/user/i.test(url);

		let cmd = null;
		let isCinterApiUrl = false;
		let isGalleryCmd = false;
		let isaistep = false;
		let isdlprogress = false;
		let isappmode = false;
		let isai = false;

		/*
		When the URL targets a Cinter API endpoint, convert it to a command string
		of pathname + search for cinter.command transport.
		*/
		if (allowBridge && self.isCinterApi(url)) {
			try {
				const u = new URL(url);
				cmd = u.pathname + u.search;
				isCinterApiUrl = true;
			} catch { /* ignore */ }
		}

		try {

			/*
			Identify request categories that should not use bridge transport for
			this download item.
			*/
			isGalleryCmd = url.includes("/gallery?");
			isaistep = url.includes("aistep?");
			isai = url.includes("ai?");
			// isdlprogress = url.includes("dlprogress?");
			isappmode = false //url.includes("app_mode.json?");
			if (url.includes(".jpg") ||
				url.includes(".jpeg") ||
				url.includes(".png") ||
				url.includes(".zip") ||
				// url.endsWith(".json") ||
				url.includes(".map")) {
				download._bridgeDisabled = true;
			}
		} catch { /* ignore */ }

		// Never bridge /gallery (huge JSON can wedge native->JS)
		if (isGalleryCmd || isaistep || isdlprogress || isappmode || isai) {
			download._bridgeDisabled = true;
		}

		// ------------------------------------------------------------
		// BRIDGE PATH
		// ------------------------------------------------------------
		if (allowBridge && !download._bridgeDisabled) {

			// A) cinter.command for API endpoints on 20380/20380 (except gallery)
			if (isCinterApiUrl && cmd) {
				CinterBridge.request(
					"cinter.command",
					{ command: cmd },
					// IMPORTANT: async accepted->done; give it time
					{ timeoutMs: 15000, acceptedTimeoutMs: self.bridgeCmdTimeoutMs }
				)
					.then((resp) => {
						try {
							const data = self.unpackBridgeResult(resp);

							// Ignore "accepted" phase
							if (data && data.pending) {
								// IMPORTANT:
								// /image is fire-and-forget.
								// accepted == launch success.
								self.downloadQueue.shift();
								self.downloadStarted = false;

								// Optional: notify caller that launch succeeded
								Promise.resolve().then(() => {
									try {
										download.completion(null, download.path, download.url);
									} catch (_) { }
								});

								Promise.resolve().then(() => self.drainQueue());
								return;
							}

							// cinter.command returns { ok, mime, text|b64 }
							const out = self.decodeCinterResultToType(data, download.type);
							self.handleResponse(out, path, download);

						} catch (e) {
							console.warn("Bridge cinter.command unpack failed:", e, "url=", url, "resp=", resp);

							download._bridgeAttempts++;
							download._bridgeDisabled = true;
							self.downloadStarted = false;
							self.drainQueue();
						}
					})

					.catch((e) => {
						console.warn("Bridge cinter.command failed", e, "url=", url);

						download._bridgeAttempts++;
						download._bridgeDisabled = true; // force fallback for this item
						self.downloadStarted = false;
						self.drainQueue();
					});

				return false;
			}

			// B) http.get for normal file URLs
			CinterBridge.request(
				"http.get",
				{ url: url, type: download.type },
				{ timeoutMs: self.bridgeHttpTimeoutMs }
			)
				.then((resp) => {
					try {
						// Some implementations wrap in resp.result; support both.
						const payload = (resp && resp.result) ? resp.result : resp;
						const out = self.decodeHttpGetToType(payload, download.type);
						self.handleResponse(out, path, download);
					} catch (e) {
						console.warn("Bridge http.get decode failed:", e, "url=", url, "resp=", resp);

						download._bridgeAttempts++;
						download._bridgeDisabled = true;
						self.downloadStarted = false;
						self.drainQueue();
					}
				})
				.catch((e) => {
					console.warn("Bridge http.get failed:", e, "url=", url);

					download._bridgeAttempts++;
					download._bridgeDisabled = true;
					self.downloadStarted = false;
					self.drainQueue();
				});

			return false;
		}

		// ------------------------------------------------------------
		// XHR FALLBACK
		// ------------------------------------------------------------
		if (this.cinter.viewerServiceBase.includes("cinterforge") && !/^[a-z][a-z0-9+.-]*:/i.test(url)) {
			url = "cinterforge://" + url
		}
		self.missingUrlCache = self.missingUrlCache || {};
		if (self.missingUrlCache[url]) {
			self.handleResponse(null, path, download);
			return false;
		}

		const xhr = new XMLHttpRequest();
		xhr.responseType = xhrResponseTypeFor(download.type);
		xhr.open("GET", url, true);
		xhr.timeout = self.xhrTimeoutMs;

		xhr.onload = function () {
			if (xhr.status >= 200 && xhr.status < 300) {
				let r = xhr.response;
				if (download.type === "json" && typeof r === "string") {
					try { r = JSON.parse(r); } catch { /* ignore */ }
				}
				self.handleResponse(r, path, download);
			} else {
				if (xhr.status === 404) {
					self.missingUrlCache = self.missingUrlCache || {};
					self.missingUrlCache[url] = true;
				}
				console.warn("XHR failed status=", xhr.status, "url=", url);
				self.handleResponse(null, path, download);
			}
		};

		xhr.onerror = function () {
			console.warn("XHR error url=", url);
			self.handleResponse(null, path, download);
		};

		xhr.ontimeout = function () {
			console.warn("XHR timeout url=", url);
			self.handleResponse(null, path, download);
		};

		xhr.send();
		return false;
	}
};

/*
Progress download requests are shared Cinter communication infrastructure.
They must be available when Cinter.Initialize runs, independently of Forge.
*/
function CinterProgressDownloadManager(cinter) {
	this.cinter = cinter;
	this.xhrTimeoutMs = 8000;
	this.bridgeTimeoutMs = 8000;
}

CinterProgressDownloadManager.prototype = {
	constructor: CinterProgressDownloadManager,

	downloadItem(url, path, type, completion) {
		const self = this;

		const useBridge =
			window.CinterBridge &&
			CinterBridge.enabled &&
			typeof CinterBridge.request === "function";

		if (useBridge) {
			// If it's an internal endpoint, route through cinter.command
			let cmd = null;
			try {
				const u = new URL(url, window.location.href);
				if (u.port === "20380" || u.port === "20380") cmd = u.pathname + u.search;
			} catch {
				if (!/^https?:\/\//i.test(url)) cmd = "/" + url.replace(/^\//, "");
			}

			const req = cmd
				? CinterBridge.request("cinter.command", { command: cmd }, { timeoutMs: self.bridgeTimeoutMs, acceptedTimeoutMs: self.bridgeTimeoutMs })
				: CinterBridge.request("http.get", { url, type }, { timeoutMs: self.bridgeTimeoutMs });

			req.then((resp) => {
				try {
					// reuse your existing unpack/decode helpers from main manager if you want:
					const msg = (self.cinter.gDownladManager || self.cinter.gCinter?.gDownladManager)?.unpackBridgeResult(resp) || resp;
					if (msg && msg.pending) return; // ignore accepted

					const payload = (msg && msg.result) ? msg.result : msg;

					let out;
					if (cmd) out = (self.cinter.gDownladManager || self.cinter.gCinter?.gDownladManager).decodeCinterResultToType(payload, type);
					else out = (self.cinter.gDownladManager || self.cinter.gCinter?.gDownladManager).decodeHttpGetToType(payload, type);

					completion(out, path, url);
				} catch (e) {
					console.warn("progress download failed", e, url);
					completion(null, path, url);
				}
			});

			return;
		}

		// XHR fallback
		const xhr = new XMLHttpRequest();
		xhr.responseType = (type === "arraybuffer") ? "arraybuffer" : (type === "blob") ? "blob" : "";
		xhr.open("GET", url, true);
		xhr.timeout = self.xhrTimeoutMs;
		xhr.onload = () => completion((xhr.status >= 200 && xhr.status < 300) ? xhr.response : null, path, url);
		xhr.onerror = xhr.ontimeout = () => completion(null, path, url);
		xhr.send();
	}
};
