/*
CardTransport
-------------
Shared byte-range transport for Cinter containers.

Pass 1 policy:
  - direct HTTP Range requests are the production default
  - native http.get remains available as a runtime compatibility transport
  - first-block responses are kept in one bounded LRU
  - concurrency is controlled by one platform-aware constant
*/
(function (global) {
  "use strict";

  // Single-source tunables for Collection/card range I/O.
  //SRC cards needed 768k
  //VLTI cards needed 1MB
  //All others needed 512k
  //Need to FIX to be more dynamic - or get those cards to be smaller.  For now, we will use 1MB as the default.

  const CINTER_CARD_INITIAL_READ_BYTES = 1024 * 1024;
  const CINTER_CARD_RANGE_CACHE_MAX_BYTES = 256 * 1024 * 1024;
  const CINTER_CARD_RANGE_MAX_CONCURRENCY = /Win/i.test((global.navigator && global.navigator.platform) || "") ? 4 : 8;
  const CINTER_CARD_TRANSPORT = "direct_http"; // "direct_http" | "native_http_get"

  function abortError() {
    try { return new DOMException("The operation was aborted.", "AbortError"); }
    catch (_) {
      var err = new Error("The operation was aborted.");
      err.name = "AbortError";
      return err;
    }
  }

  function decodeBase64(value) {
    const bin = atob(value || "");
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) & 0xff;
    return bytes;
  }

  function getRuntimeTransport() {
    const configured = String(global.CINTER_CARD_TRANSPORT || CINTER_CARD_TRANSPORT).trim().toLowerCase();
    return configured === "native_http_get" ? "native_http_get" : "direct_http";
  }

  const CardTransport = {
    INITIAL_READ_BYTES: CINTER_CARD_INITIAL_READ_BYTES,
    MAX_CACHE_BYTES: CINTER_CARD_RANGE_CACHE_MAX_BYTES,
    MAX_CONCURRENCY: CINTER_CARD_RANGE_MAX_CONCURRENCY,

    _active: 0,
    _queue: [],
    _inflight: new Map(),
    _requestSequence: 0,
    _cache: new Map(),
    _cacheBytes: 0,

    _cacheKey(url, offset, length) {
      return String(url) + "|" + Number(offset) + "|" + Number(length);
    },

    _touchCache(key, entry) {
      this._cache.delete(key);
      this._cache.set(key, entry);
    },

    _getCached(key) {
      const entry = this._cache.get(key);
      if (!entry) return null;
      this._touchCache(key, entry);
      return entry;
    },

    _putCached(key, result) {
      const bytes = result && result.bytes;
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength) return;
      if (bytes.byteLength > this.MAX_CACHE_BYTES) return;

      const old = this._cache.get(key);
      if (old) this._cacheBytes -= old.bytes.byteLength;

      const entry = {
        bytes: bytes,
        mime: result.mime || "application/octet-stream",
        totalLength: Number(result.totalLength || bytes.byteLength),
        status: Number(result.status || 0),
        transport: result.transport || getRuntimeTransport()
      };
      this._cache.set(key, entry);
      this._cacheBytes += bytes.byteLength;
      this._touchCache(key, entry);

      while (this._cacheBytes > this.MAX_CACHE_BYTES && this._cache.size) {
        const first = this._cache.keys().next();
        if (first.done) break;
        const victim = this._cache.get(first.value);
        this._cache.delete(first.value);
        if (victim && victim.bytes) this._cacheBytes -= victim.bytes.byteLength;
      }
    },

    clearCache() {
      this._cache.clear();
      this._cacheBytes = 0;
    },

    stats() {
      return {
        transport: getRuntimeTransport(),
        active: this._active,
        queued: this._queue.length,
        inflight: this._inflight.size,
        cacheEntries: this._cache.size,
        cacheBytes: this._cacheBytes,
        maxCacheBytes: this.MAX_CACHE_BYTES,
        maxConcurrency: this.MAX_CONCURRENCY
      };
    },

    readInitial(url, options) {
      return this.readRange(url, 0, this.INITIAL_READ_BYTES, options);
    },

    async readImageBlob(url, options) {
      options = options || {};
      if (options.isCard === true) {
        const result = await this.readInitial(url, options);
        return new Blob([result.bytes], { type: result.mime || "image/jpeg" });
      }

      const response = await fetch(url, {
        method: "GET",
        cache: "no-store",
        signal: options.signal
      });
      if (!response.ok) throw new Error("Image fetch failed " + response.status + " for " + url);
      return response.blob();
    },

    readRange(url, offset, length, options) {
      options = options || {};
      offset = Math.max(0, Number(offset) || 0);
      length = Math.max(1, Number(length) || 0);
      const sourceVersion = options.cacheKey == null ? "" : String(options.cacheKey);
      const key = this._cacheKey(url + "|v=" + sourceVersion, offset, length);

      if (options.signal && options.signal.aborted) return Promise.reject(abortError());

      if (options.cache !== false) {
        const cached = this._getCached(key);
        if (cached) return Promise.resolve(cached);
      }

      const existing = this._inflight.get(key);
      if (existing && !options.signal) return existing;

      /*
       * Code-review map for the cold-start request-ownership change:
       *   line 55: request sequence for independent cancellable requests
       *   line 156: retain deduplication only for uncancelled callers
       *   line 174: assign signal-bound requests a distinct in-flight key
       *   line 176: retain both cache key and in-flight key on each task
       *   line 183: remove the aborted request's own in-flight entry
       *   line 192: register the request under its own in-flight key
       *   lines 202 and 216: clean up using the task's in-flight key
       *
       * Gallery renders own their abort signals. Sharing an older promise
       * would let a newer render inherit the older render's cancellation.
       * Uncancelled callers still use the normal in-flight deduplication path.
       * Remove this review map after engineering has reviewed the change.
       */

      const inflightKey = options.signal ? key + "|request=" + (++this._requestSequence) : key;
      const promise = new Promise((resolve, reject) => {
        const task = { url, offset, length, options, key, inflightKey, resolve, reject, started: false };
        if (options.signal) {
          task.abortHandler = () => {
            if (!task.started) {
              const idx = this._queue.indexOf(task);
              if (idx >= 0) this._queue.splice(idx, 1);
              reject(abortError());
              this._inflight.delete(inflightKey);
            }
          };
          options.signal.addEventListener("abort", task.abortHandler, { once: true });
        }
        this._queue.push(task);
        this._drain();
      });

      this._inflight.set(inflightKey, promise);
      return promise;
    },

    _drain() {
      while (this._active < this.MAX_CONCURRENCY && this._queue.length) {
        const task = this._queue.shift();
        if (!task) break;
        if (task.options.signal && task.options.signal.aborted) {
          task.reject(abortError());
          this._inflight.delete(task.inflightKey);
          continue;
        }
        task.started = true;
        this._active++;

        this._read(task)
          .then((result) => {
            if (task.options.cache !== false) this._putCached(task.key, result);
            task.resolve(result);
          })
          .catch(task.reject)
          .finally(() => {
            this._active--;
            this._inflight.delete(task.inflightKey);
            if (task.options.signal && task.abortHandler) {
              try { task.options.signal.removeEventListener("abort", task.abortHandler); } catch (_) { }
            }
            this._drain();
          });
      }
    },

    _read(task) {
      return getRuntimeTransport() === "native_http_get"
        ? this._readNative(task)
        : this._readDirect(task);
    },

    async _readDirect(task) {
      const end = task.offset + task.length - 1;
      const response = await fetch(task.url, {
        method: "GET",
        cache: "no-store",
        headers: { Range: "bytes=" + task.offset + "-" + end },
        signal: task.options.signal
      });

      if (!(response.status === 206 || response.status === 200)) {
        throw new Error("Card range fetch failed " + response.status + " for " + task.url);
      }

      const buffer = await response.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (response.status === 200 && bytes.byteLength > task.length) {
        throw new Error("Server ignored Range and returned " + bytes.byteLength + " bytes for " + task.url);
      }

      let totalLength = bytes.byteLength;
      const contentRange = response.headers.get("Content-Range") || "";
      const match = /\/([0-9]+)$/.exec(contentRange);
      if (match) totalLength = Number(match[1]);
      else {
        const contentLength = Number(response.headers.get("Content-Length") || 0);
        if (contentLength > 0) totalLength = response.status === 206 ? Math.max(task.offset + contentLength, contentLength) : contentLength;
      }

      return {
        bytes,
        mime: response.headers.get("Content-Type") || "application/octet-stream",
        totalLength,
        status: response.status,
        transport: "direct_http"
      };
    },

    async _readNative(task) {
      if (!(global.CinterBridge && CinterBridge.enabled && typeof CinterBridge.request === "function")) {
        throw new Error("native_http_get selected but CinterBridge is unavailable");
      }
      const response = await CinterBridge.request("http.get", {
        url: task.url,
        type: "arraybuffer",
        offset: task.offset,
        length: task.length
      });
      const payload = response && response.result ? response.result : response;
      if (!payload || payload.ok === false) throw new Error(payload && payload.error ? payload.error : "http.get failed");
      const encoded = payload.response_data || payload.bodyB64 || payload.b64;
      if (typeof encoded !== "string") throw new Error("http.get: missing base64 payload");
      const bytes = decodeBase64(encoded);
      if (bytes.byteLength > task.length) throw new Error("native http.get returned more bytes than requested");
      return {
        bytes,
        mime: payload.mime || "application/octet-stream",
        totalLength: Number(payload.total_size || payload.totalLength || bytes.byteLength),
        status: 206,
        transport: "native_http_get"
      };
    }
  };

  global.CardTransport = CardTransport;
  global.CINTER_CARD_INITIAL_READ_BYTES = CINTER_CARD_INITIAL_READ_BYTES;
  global.CINTER_CARD_RANGE_CACHE_MAX_BYTES = CINTER_CARD_RANGE_CACHE_MAX_BYTES;
  global.CINTER_CARD_RANGE_MAX_CONCURRENCY = CINTER_CARD_RANGE_MAX_CONCURRENCY;
})(window);
