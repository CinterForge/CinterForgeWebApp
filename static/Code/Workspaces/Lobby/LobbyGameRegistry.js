(function (global) {
  'use strict';
  function LobbyGameRegistry() { this.manifests = {}; }
  LobbyGameRegistry.prototype.register = function (manifest) { var m = LobbyGameManifest.normalize(manifest); this.manifests[m.id] = m; return m; };
  LobbyGameRegistry.prototype.resolve = function (id) { return this.manifests[String(id || '')] || null; };
  LobbyGameRegistry.prototype.list = function () { return Object.keys(this.manifests).map(this.manifestsValue.bind(this)); };
  LobbyGameRegistry.prototype.manifestsValue = function (id) { return LobbyGameManifest.clone(this.manifests[id]); };
  global.LobbyGameRegistry = LobbyGameRegistry;
})(window);
