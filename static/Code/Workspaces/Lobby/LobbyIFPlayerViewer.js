//========= Copyright 2025+, CinterForge, Inc. All rights reserved. ============
//
// Purpose: CinterForge Lobby owner for the transient IFPlayer view.
//
// CinterForge remains alive. IFPlayer is mounted directly into the existing
// Lobby view (no iframe and no top-level navigation), owns the application
// surface while active, and is completely unloaded when the user leaves.
// A fresh IFPlayer DOM/runtime is created on every entry.
//=============================================================================
(function (global) {
  'use strict';

  class CLobbyIFPlayerViewer {
    static ViewerRoot(context) {
      var surface = context && (context.surfaceRoot || context.mountRoot);
      return surface ? surface.querySelector('[data-ifplayer-viewer]') : null;
    }

    static MountRoot(context) {
      var root = this.ViewerRoot(context);
      return root ? root.querySelector('[data-ifplayer-viewer-mount]') : null;
    }

    static URLFromValue(value) {
      if (typeof value === 'string') return value.trim();
      if (!value || typeof value !== 'object') return '';
      return String(value.viewerUrl || value.url || value.ifplayerUrl || '').trim();
    }

    static async StopRuntime() {
      var bridge = global.CinterForgeSteam;
      if (!bridge || typeof bridge.request !== 'function') return null;
      try {
        if (typeof bridge.ready === 'function') {
          var ready = await bridge.ready(5000);
          if (!ready) return null;
        }
        var result = await bridge.request(
          'cinter.command',
          { command: '/ifplayer/stop' },
          { timeoutMs: 15000, acceptedTimeoutMs: 30000 }
        );
        for (var unwrap = 0; unwrap < 6; unwrap += 1) {
          if (typeof result === 'string') {
            try { result = JSON.parse(result); } catch (_) { break; }
            continue;
          }
          if (result && result.result !== undefined && result.result !== null) {
            result = result.result;
            continue;
          }
          break;
        }
        return result;
      } catch (error) {
        console.error('[IFPlayer] backend stop failed', error);
        return null;
      }
    }

    static async LaunchRuntime(target) {
      // IFPlayer startup can legitimately take long enough that the native
      // accepted->done bridge completion is a poor lifecycle boundary. The
      // local CinterHTTP endpoint owns the same CinterDispatcher and returns the
      // completed IFPlayer launch result, including viewerUrl.
      var response = await fetch('/cinter.command', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: '/ifplayer/start?mode=' + encodeURIComponent(String(target || 'frobozz')) })
      });
      var result = await response.json();
      if (!response.ok) {
        throw new Error(String(result && result.error || ('IFPlayer launch failed: HTTP ' + response.status)));
      }
      for (var unwrap = 0; unwrap < 6; unwrap += 1) {
        if (typeof result === 'string') {
          try { result = JSON.parse(result); } catch (_) { break; }
          continue;
        }
        if (result && result.result !== undefined && result.result !== null) {
          result = result.result;
          continue;
        }
        break;
      }
      if (!result || result.ok === false || result.success === false) {
        throw new Error(String(result && result.error || 'Cinter could not launch IFPlayer'));
      }
      return result;
    }

    static async ResolveViewerURL(context) {
      var hooks = context && context.runtimeHooks || {};
      var direct = this.URLFromValue(hooks.ifplayerUrl || hooks.viewerUrl);
      if (direct) return direct;

      var launcher = typeof hooks.launchIFPlayer === 'function'
        ? hooks.launchIFPlayer
        : (typeof global.CinterForgeIFPlayerLaunch === 'function' ? global.CinterForgeIFPlayerLaunch : null);
      if (!launcher) {
        throw new Error('CinterForge did not provide an IFPlayer runtime launcher or viewer URL');
      }

      var launched = await Promise.resolve(launcher({
        target: context.ifplayerTarget || 'frobozz',
        gameId: context.gameId,
        manifest: context.manifest,
        playMode: context.playMode,
        sessionId: context.sessionId
      }));
      var url = this.URLFromValue(launched);
      if (!url) throw new Error('IFPlayer runtime launcher did not return a viewer URL');
      context.ifplayerRuntime = launched;
      return url;
    }

    static async FetchText(url, label) {
      var response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error((label || 'IFPlayer resource') + ' failed: HTTP ' + response.status + ' ' + url);
      return response.text();
    }

    static RedirectTarget(documentNode, sourceURL) {
      var meta = documentNode.querySelector('meta[http-equiv="refresh" i]');
      if (!meta) return '';
      var content = String(meta.getAttribute('content') || '');
      var match = /(?:^|;)\s*url\s*=\s*(.+)\s*$/i.exec(content);
      if (!match) return '';
      var raw = String(match[1] || '').trim().replace(/^[\'\"]|[\'\"]$/g, '');
      return raw ? new URL(raw, sourceURL).href : '';
    }

    static async ResolvePresentation(viewerURL) {
      var sourceURL = new URL(viewerURL, global.location.href).href;
      var html = await this.FetchText(sourceURL, 'IFPlayer viewer');
      var parsed = new DOMParser().parseFromString(html, 'text/html');
      var redirect = this.RedirectTarget(parsed, sourceURL);
      if (redirect) {
        sourceURL = redirect;
        html = await this.FetchText(sourceURL, 'IFPlayer presentation');
        parsed = new DOMParser().parseFromString(html, 'text/html');
      }
      if (!parsed.getElementById('stage-tabs') || !parsed.getElementById('viewport')) {
        throw new Error('IFPlayer runtime URL did not resolve to the presentation document');
      }
      return { url: sourceURL, html: html, document: parsed };
    }

    static RewriteDocumentURLs(parsed, presentationURL) {
      var nodes = parsed.body.querySelectorAll('[src], [href]');
      nodes.forEach(function (node) {
        ['src', 'href'].forEach(function (attribute) {
          if (!node.hasAttribute(attribute)) return;
          var raw = String(node.getAttribute(attribute) || '').trim();
          if (!raw || raw[0] === '#' || /^(?:data|blob|javascript|mailto|tel):/i.test(raw)) return;
          try { node.setAttribute(attribute, new URL(raw, presentationURL).href); } catch (_) { }
        });
      });
    }

    static async InstallStyles(parsed, presentationURL, context) {
      var links = Array.prototype.slice.call(parsed.head.querySelectorAll('link[rel~="stylesheet"][href]'));
      var installed = [];
      for (var i = 0; i < links.length; i += 1) {
        var href = new URL(links[i].getAttribute('href'), presentationURL).href;
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.setAttribute('data-ifplayer-runtime-style', '');
        installed.push(link);
        document.head.appendChild(link);
        await new Promise(function (resolve, reject) {
          link.onload = resolve;
          link.onerror = function () { reject(new Error('IFPlayer stylesheet failed: ' + href)); };
        });
      }
      context.ifplayerStyles = installed;
    }

    static ScriptBundle(parsed, presentationURL) {
      var self = this;
      return (async function () {
        var scriptNodes = Array.prototype.slice.call(parsed.body.querySelectorAll('script'));
        var pieces = [];
        for (var i = 0; i < scriptNodes.length; i += 1) {
          var node = scriptNodes[i];
          var src = String(node.getAttribute('src') || '').trim();
          if (!src) continue;
          var absolute = new URL(src, presentationURL).href;
          // The Babylon inspector bundle cannot be concatenated into the embedded
          // IFPlayer function after Babylon 9: it assigns BABYLON.Inspector, while
          // the Babylon namespace exposes Inspector as a getter-only export.
          // Standalone IFPlayer keeps its normal inspector script tag. Embedded
          // gameplay does not require the inspector; debugLayer remains optional.
          if (/\/babylon(?:\.inspector|-inspector)[^/]*\.js(?:[?#]|$)/i.test(absolute)) continue;
          var code = await self.FetchText(absolute, 'IFPlayer script');
          // Concatenation changes the lexical base used by native dynamic import().
          // Preserve each source file's original module-relative imports by making
          // literal ./ and ../ specifiers absolute before executing the bundle in
          // CinterForge's 20380 document.
          code = code.replace(/\bimport\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g, function (_match, quote, specifier) {
            try {
              var resolved = new URL(specifier, absolute);
              // Presentation JS is served through the /rpg alias, while the browser
              // Z-machine runtime is a sibling source tree served at /browser.
              // URL resolution alone turns ../browser into /rpg/browser, which does
              // not exist. Preserve the source-tree relationship explicitly.
              if (/\/rpg\/browser\//.test(resolved.pathname)) resolved.pathname = resolved.pathname.replace('/rpg/browser/', '/browser/');
              return 'import(' + quote + resolved.href + quote + ')';
            } catch (_) { return _match; }
          });
          // UMD globals such as Vue are normally executed as top-level script tags.
          // Embedded IFPlayer executes the fetched sources inside one Function, so a
          // library that declares `var Vue` would otherwise remain function-local and
          // disappear from the shared runtime surface. Export the exact fetched Vue
          // object after its source executes; do not load a second copy.
          if (/\/vue(?:\.global(?:\.prod)?)?\.min\.js(?:[?#]|$)/i.test(absolute)) {
            code += '\n;if (typeof Vue !== "undefined") window.Vue = Vue;\n';
          }
          pieces.push('\n/* IFPlayer source: ' + absolute.replace(/\*\//g, '* /') + ' */\n' + code + '\n');
        }
        pieces.push(`
window.CinterForgeEmbeddedIFPlayerShutdown = function () { return CIFPlayerRuntime.shutdownBackend(); };
window.CinterForgeEmbeddedIFPlayerTeardown = async function (shutdownBackend) {
  try { if (typeof window.CinterForgeIFPlayerStopHostTransport === 'function') window.CinterForgeIFPlayerStopHostTransport(); } catch (_) {}
  try {
    for (const timer of CIFPlayerObjaverse.pollers.values()) { try { clearInterval(timer); } catch (_) {} }
    CIFPlayerObjaverse.pollers.clear();
    for (const preview of CIFPlayerObjaverse.animationPreviews.values()) { try { preview.playing && preview.playing.stop(); } catch (_) {} }
    CIFPlayerObjaverse.animationPreviews.clear();
    for (const scene of CIFPlayerObjaverse.scenes.values()) { try { scene && scene.dispose(); } catch (_) {} }
    for (const engine of CIFPlayerObjaverse.engines.values()) { try { engine && engine.stopRenderLoop(); } catch (_) {} try { engine && engine.dispose(); } catch (_) {} }
    CIFPlayerObjaverse.scenes.clear(); CIFPlayerObjaverse.engines.clear();
  } catch (_) {}
  try {
    agathaAnimationToken += 1; mapCameraAnimationToken += 1; mapLayerSpacingAnimationToken += 1; mapFloorAnimationToken += 1;
    if (babylonEngine) { try { babylonEngine.stopRenderLoop(); } catch (_) {} }
    if (babylonScene) { try { babylonScene.dispose(); } catch (_) {} }
    if (babylonEngine) { try { babylonEngine.dispose(); } catch (_) {} }
    babylonEngine = null; babylonScene = null; babylonCamera = null; babylonRenderLoop = null; babylonLoading = null; babylonReady = false;
  } catch (_) {}
  try { const frame=document.getElementById('rpg-frame'); if(frame) { frame.removeAttribute('src'); frame.src='about:blank'; } } catch (_) {}
  // Stop Code-OSS while the 8083 host is still alive. Its extension owns polling
  // transports (filesystem/session/theme); removing the iframe only after killing
  // 8083 lets those requests race shutdown and produces the failed-fetch flood seen
  // on Pete's Mac. Navigation to about:blank gives Code a bounded disposal window.
  try {
    const codeFrame=document.getElementById('code-workbench');
    if(codeFrame && codeFrame.dataset.loaded==='true' && codeFrame.src!=='about:blank') {
      await new Promise(resolve=>{
        let done=false; const finish=()=>{ if(done)return; done=true; clearTimeout(timer); resolve(); };
        const timer=setTimeout(finish,500);
        codeFrame.addEventListener('load',finish,{once:true});
        codeFrame.src='about:blank';
      });
      codeFrame.dataset.loaded='';
    }
  } catch (_) {}
  if (shutdownBackend !== false) { try { await CIFPlayerRuntime.shutdownBackend(); } catch (_) {} }
};
`);
        return pieces.join('\n');
      })();
    }

    static ApplyBodyState(parsed, context) {
      context.ifplayerBodyClassName = document.body.className;
      context.ifplayerBodyPipelineRevision = document.body.getAttribute('data-if-pipeline-revision');
      Array.prototype.slice.call(parsed.body.classList).forEach(function (name) { document.body.classList.add(name); });
      Array.prototype.slice.call(parsed.body.attributes).forEach(function (attribute) {
        if (attribute.name === 'class') return;
        if (attribute.name.indexOf('data-') !== 0) return;
        document.body.setAttribute(attribute.name, attribute.value);
      });
    }

    static RestoreBodyState(context) {
      if (!context) return;
      if (typeof context.ifplayerBodyClassName === 'string') document.body.className = context.ifplayerBodyClassName;
      if (context.ifplayerBodyPipelineRevision === null || context.ifplayerBodyPipelineRevision === undefined) {
        document.body.removeAttribute('data-if-pipeline-revision');
      } else {
        document.body.setAttribute('data-if-pipeline-revision', context.ifplayerBodyPipelineRevision);
      }
    }

    static RemoveIFPlayerBabylonScripts() {
      Array.prototype.slice.call(document.scripts).forEach(function (script) {
        var src = String(script.src || '');
        if (/^https:\/\/cdn\.babylonjs\.com\//i.test(src)) {
          try { script.remove(); } catch (_) { }
        }
      });
    }

    static TakeBabylonOwnership(context) {
      // CinterForge and IFPlayer intentionally use different Babylon releases.
      // During the transient full-surface view the host renderer is suspended,
      // so park the EXACT host namespace/property descriptor and give IFPlayer a
      // genuinely empty BABYLON slot. Merely assigning undefined is insufficient
      // when a prior Babylon bundle exposed getter-only exports.
      context.ifplayerHostBabylonDescriptor = Object.getOwnPropertyDescriptor(global, 'BABYLON') || null;
      context.ifplayerHostBabylon = global.BABYLON;
      this.RemoveIFPlayerBabylonScripts();
      try { delete global.BABYLON; } catch (_) { }
      try {
        Object.defineProperty(global, 'BABYLON', { value: undefined, writable: true, configurable: true, enumerable: true });
      } catch (error) {
        throw new Error('Unable to isolate IFPlayer Babylon runtime from CinterForge: ' + String(error && error.message || error));
      }
      if (global.BABYLON !== undefined) throw new Error('Unable to clear CinterForge Babylon namespace for IFPlayer view');
      global.CINTERFORGE_IFPLAYER_EMBEDDED = true;
    }

    static RestoreBabylonOwnership(context) {
      if (!context || !Object.prototype.hasOwnProperty.call(context, 'ifplayerHostBabylon')) return;
      this.RemoveIFPlayerBabylonScripts();
      try { delete global.BABYLON; } catch (_) { }
      var descriptor = context.ifplayerHostBabylonDescriptor;
      try {
        if (descriptor) Object.defineProperty(global, 'BABYLON', descriptor);
        else global.BABYLON = context.ifplayerHostBabylon;
      } catch (_) { global.BABYLON = context.ifplayerHostBabylon; }
      try { delete global.CINTERFORGE_IFPLAYER_EMBEDDED; } catch (_) { }
      delete context.ifplayerHostBabylonDescriptor;
      delete context.ifplayerHostBabylon;
    }

    static TrackGlobalListeners(context) {
      if (!context || context.ifplayerListenerTracking) return;
      var records = [];
      var targets = [global, document];
      targets.forEach(function (target) {
        var original = target.addEventListener;
        var wrapped = function (type, listener, options) {
          records.push({ target: target, type: type, listener: listener, options: options });
          return original.call(target, type, listener, options);
        };
        context.ifplayerListenerTracking = context.ifplayerListenerTracking || [];
        context.ifplayerListenerTracking.push({ target: target, original: original });
        target.addEventListener = wrapped;
      });
      context.ifplayerGlobalListeners = records;
    }

    static StopTrackingAndRemoveGlobalListeners(context) {
      if (!context) return;
      (context.ifplayerListenerTracking || []).forEach(function (item) {
        try { item.target.addEventListener = item.original; } catch (_) { }
      });
      context.ifplayerListenerTracking = null;
      (context.ifplayerGlobalListeners || []).forEach(function (item) {
        try { item.target.removeEventListener(item.type, item.listener, item.options); } catch (_) { }
      });
      context.ifplayerGlobalListeners = null;
    }

    static ClearRuntimeGlobals() {
      [
        'CIFPlayerRuntime', 'CIFPlayerWorld', 'CIFPlayerPanels', 'CIFPlayerAgents', 'CIFPlayerGraph', 'CIFPlayerMap',
        'CIFPlayerObjaverse', 'CIFPlayerRPG', 'CIFPlayerLobby', 'CinterForgeEmbeddedIFPlayerShutdown',
        'CinterForgeEmbeddedIFPlayerTeardown', 'CinterForgeIFPlayerStopHostTransport', 'CINTERFORGE_IFPLAYER_PRESENTATION_BASE', 'CINTERFORGE_IF_SET_CINTER_GAME'
      ].forEach(function (name) { try { delete global[name]; } catch (_) { try { global[name] = undefined; } catch (_) { } } });
    }

    static async Mount(context) {
      var root = this.ViewerRoot(context);
      var mountRoot = this.MountRoot(context);
      if (!root || !mountRoot) throw new Error('Lobby IFPlayerViewer partial is missing');

      // Every entry starts clean. There is no retained IFPlayer application.
      // Do this BEFORE binding the parent toolbar; Unmount intentionally removes
      // old listeners and was previously deleting the newly-bound Back handler.
      await this.Unmount(context, { shutdownBackend: false, preserveHostSurface: true });

      var messages = global.CinterForgeI18n && global.CinterForgeI18n.messages || {};
      var titleNode = root.querySelector('[data-ifplayer-viewer-title]');
      var hintNode = root.querySelector('[data-ifplayer-viewer-hint]');
      var exitButton = root.querySelector('[data-ifplayer-viewer-exit]');
      if (titleNode) titleNode.textContent = messages['lobby.ifplayer.toolbar.title'] || '';
      if (hintNode) hintNode.textContent = messages['lobby.ifplayer.toolbar.releaseMouse'] || '';
      if (exitButton) exitButton.textContent = messages['lobby.ifplayer.toolbar.back'] || '';
      if (exitButton) {
        context.ifplayerExitButton = exitButton;
        context.ifplayerExitHandler = function (event) {
          if (event) { event.preventDefault(); event.stopPropagation(); }
          global.dispatchEvent(new CustomEvent('cinterforge.ifplayer.close'));
        };
        exitButton.addEventListener('click', context.ifplayerExitHandler, true);
      }
      var viewerURL = await this.ResolveViewerURL(context);
      var presentation = await this.ResolvePresentation(viewerURL);
      var parsed = presentation.document;
      var presentationBase = new URL('./', presentation.url).href;
      context.ifplayerPresentationURL = presentation.url;
      global.CINTERFORGE_IFPLAYER_PRESENTATION_BASE = presentationBase;

      // IFPlayer executes inside CinterForge's existing document, but all of its
      // browser resources belong to the same 8083 origin used by standalone.
      // A temporary document base makes fetch/XHR, Babylon loaders, images,
      // workers, /Assets, /rpg and /codeoss share that one path contract instead
      // of accidentally resolving against CinterForge's unrelated 20380 tree.
      context.ifplayerPriorBase = document.head.querySelector('base');
      context.ifplayerPriorBaseHref = context.ifplayerPriorBase ? context.ifplayerPriorBase.getAttribute('href') : null;
      if (!context.ifplayerPriorBase) {
        context.ifplayerRuntimeBase = document.createElement('base');
        document.head.prepend(context.ifplayerRuntimeBase);
      } else {
        context.ifplayerRuntimeBase = context.ifplayerPriorBase;
      }
      context.ifplayerRuntimeBase.setAttribute('href', presentationBase);
      // Explicit lifecycle ownership marker. The standalone IFPlayer HTML also
      // defines CinterForgeIFPlayerCloseWindow, so presence of that function is not
      // sufficient to decide whether Quit should terminate the 8083 host.
      global.CINTERFORGE_IF_EMBEDDED_HOST = true;
      global.CinterForgeIFPlayerCloseWindow = function () {
        global.dispatchEvent(new CustomEvent('cinterforge.ifplayer.close'));
      };

      this.RewriteDocumentURLs(parsed, presentation.url);
      parsed.body.querySelectorAll('script').forEach(function (node) { node.remove(); });

      if (context.mountRoot) context.mountRoot.hidden = true;
      if (context.surfaceRoot) context.surfaceRoot.setAttribute('data-lobby-embedded-viewer', 'ifplayer');
      mountRoot.replaceChildren();
      while (parsed.body.firstChild) mountRoot.appendChild(parsed.body.firstChild);
      // Embedded IFPlayer must size to this mount, not to the outer WebView.
      // Standalone presentation keeps its normal fixed-to-window root.
      var ifplayerRoot = mountRoot.querySelector('#if_root');
      if (ifplayerRoot) ifplayerRoot.classList.add('if_embedded');
      root.hidden = false;
      this.ApplyBodyState(presentation.document, context);
      this.TakeBabylonOwnership(context);
      this.TrackGlobalListeners(context);

      try {
        await this.InstallStyles(presentation.document, presentation.url, context);
        var bundle = await this.ScriptBundle(new DOMParser().parseFromString(presentation.html, 'text/html'), presentation.url);
        var runIFPlayer = new Function(bundle + '\n//# sourceURL=CinterForgeEmbeddedIFPlayer.bundle.js');
        context.ifplayerBundle = runIFPlayer;
        runIFPlayer.call(global);
        context.ifplayerMounted = true;
      } catch (error) {
        await this.Unmount(context, { shutdownBackend: false });
        throw error;
      }
      return context;
    }

    static async Unmount(context, options) {
      if (!context) return;
      options = options || {};
      var root = this.ViewerRoot(context);
      var mountRoot = this.MountRoot(context);

      if (typeof global.CinterForgeEmbeddedIFPlayerTeardown === 'function') {
        try { await Promise.resolve(global.CinterForgeEmbeddedIFPlayerTeardown(options.shutdownBackend !== false)); } catch (_) { }
      } else if (options.shutdownBackend !== false && typeof global.CinterForgeEmbeddedIFPlayerShutdown === 'function') {
        try { await Promise.resolve(global.CinterForgeEmbeddedIFPlayerShutdown()); } catch (_) { }
      }

      // The native Cinter bridge owns the outer supervisor process. Always ask
      // it to stop when leaving IFPlayer, even if the embedded JS failed before
      // it could contact one or more child control ports. CinterForge itself is
      // long-lived and is never reloaded or restarted by this transition.
      if (options.shutdownBackend !== false) await this.StopRuntime();

      this.StopTrackingAndRemoveGlobalListeners(context);
      if (context.ifplayerExitButton && context.ifplayerExitHandler) {
        try { context.ifplayerExitButton.removeEventListener('click', context.ifplayerExitHandler, true); } catch (_) { }
      }
      context.ifplayerExitButton = null;
      context.ifplayerExitHandler = null;
      if (mountRoot) mountRoot.replaceChildren();
      if (root) root.hidden = true;
      (context.ifplayerStyles || []).forEach(function (style) { try { style.remove(); } catch (_) { } });
      context.ifplayerStyles = [];
      this.RestoreBodyState(context);
      if (context.ifplayerRuntimeBase) {
        if (context.ifplayerPriorBase) {
          if (context.ifplayerPriorBaseHref === null) context.ifplayerRuntimeBase.removeAttribute('href');
          else context.ifplayerRuntimeBase.setAttribute('href', context.ifplayerPriorBaseHref);
        } else {
          try { context.ifplayerRuntimeBase.remove(); } catch (_) { }
        }
      }
      context.ifplayerRuntimeBase = null;
      context.ifplayerPriorBase = null;
      context.ifplayerPriorBaseHref = null;
      this.ClearRuntimeGlobals();
      this.RestoreBabylonOwnership(context);
      try { delete global.CinterForgeIFPlayerCloseWindow; } catch (_) { }
      try { delete global.CINTERFORGE_IF_EMBEDDED_HOST; } catch (_) { global.CINTERFORGE_IF_EMBEDDED_HOST = false; }
      context.ifplayerBundle = null;
      context.ifplayerMounted = false;
      context.ifplayerPresentationURL = '';
      if (!options.preserveHostSurface) {
        if (context.mountRoot) context.mountRoot.hidden = false;
        if (context.surfaceRoot) context.surfaceRoot.removeAttribute('data-lobby-embedded-viewer');
      }
    }
  }

  global.CLobbyIFPlayerViewer = CLobbyIFPlayerViewer;

  if (typeof global.CinterForgeIFPlayerLaunch !== 'function') {
    global.CinterForgeIFPlayerLaunch = function (options) {
      return CLobbyIFPlayerViewer.LaunchRuntime(options && options.target);
    };
  }
  global.LobbyIFPlayerViewerPackage = {
    mount: function (context) { return CLobbyIFPlayerViewer.Mount(context); },
    unmount: function (context) { return CLobbyIFPlayerViewer.Unmount(context); }
  };

  global.LobbyGamePackages = global.LobbyGamePackages || {};
  global.LobbyGamePackages['colossal-cave-adventure'] = global.LobbyIFPlayerViewerPackage;
  global.LobbyGamePackages['zork-1'] = global.LobbyIFPlayerViewerPackage;
})(window);
