(function (global) {
  'use strict';
  function LobbyGameCatalog(registry, steam) { this.registry = registry; this.steam = steam; }
  LobbyGameCatalog.prototype.normalize = function (entries) { var self = this; return (entries || []).map(function (entry) { var m = self.registry.resolve(entry.id) || self.registry.register(entry); var state = entry.status || entry.installState || (entry.installed ? 'installed' : m.availability); m = LobbyGameManifest.clone(m); m.availability = ['available','installed','downloadable','planned','unavailable'].indexOf(state) >= 0 ? state : 'unavailable'; return Object.assign(m, { installed: !!entry.installed, mounted: !!entry.mounted, steamEntry: entry }); }); };
  LobbyGameCatalog.prototype.load = function () { var self = this; return this.steam.catalog().then(function (response) { if (!response || !response.ok) return self.normalize(self.registry.list()); var entries = response.result && (response.result.entries || response.result) || []; if (!Array.isArray(entries) || !entries.length) return self.normalize(self.registry.list()); return self.normalize(entries); }).catch(function () { return self.normalize(self.registry.list()); }); };
  global.LobbyGameCatalog = LobbyGameCatalog;
})(window);
