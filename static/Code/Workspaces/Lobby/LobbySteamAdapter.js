(function (global) {
  'use strict';
  function LobbySteamAdapter(steam) { this.steam = steam || global.CinterSteamInstance || null; }
  LobbySteamAdapter.prototype.call = function (command, payload) { if (!this.steam || typeof this.steam.request !== 'function') return Promise.resolve({ ok: false, unavailable: true, error: 'Steam is unavailable', command: command }); return this.steam.request(command, payload || {}); };
  LobbySteamAdapter.prototype.capabilities = function () { var self = this; return this.call('cinterforge.feature.inventory').then(function (r) { var f = r && r.ok ? (r.result || r.features || {}) : {}; return { steam: !!(r && r.ok), identity: !!f.identity, overlay: !!f.overlay, workshop: !!f.workshop, dlc: !!f.dlc, mountedContent: !!f.mountedContent, friends: !!f.friends, chat: !!f.chat, achievements: !!f.achievements, lobbies: !!f.lobbies, matchmaking: !!f.matchmaking }; }).catch(function () { return { steam: false }; }); };
  LobbySteamAdapter.prototype.catalog = function () {
    var self = this;
    if (!this.steam || typeof this.steam.installedContent !== 'function') return Promise.resolve({ ok: false, unavailable: true });
    return this.steam.installedContent().getInventory({ workspace: 'Lobby' }, false).then(function (inventory) {
      inventory = inventory || {};
      var entries = inventory.entries || inventory.games || inventory.apps || inventory.payload_cards || [];
      entries = (Array.isArray(entries) ? entries : []).map(function (entry) {
        entry = entry || {};
        return Object.assign({}, entry, {
          id: entry.id || entry.gameId || entry.appId || entry.value || entry.key,
          title: entry.title || entry.name || entry.label
        });
      }).filter(function (entry) { return entry.id && entry.title; });
      return { ok: true, result: { entries: Array.isArray(entries) ? entries : [] }, inventory: inventory };
    }).catch(function (error) {
      return { ok: false, unavailable: true, error: error && error.message ? error.message : String(error || '') };
    });
  };
  LobbySteamAdapter.prototype.mount = function (ref) {
    if (!this.steam || typeof this.steam.content !== 'function') return Promise.resolve({ ok: false, unavailable: true });
    var content = this.steam.content();
    ref = ref || {};
    if (ref.appId && typeof content.mountDlc === 'function') return content.mountDlc(ref.appId);
    if (typeof content.mountWorkshopItem === 'function') return content.mountWorkshopItem(ref.itemId || ref.id || ref);
    return Promise.resolve({ ok: false, unavailable: true });
  };
  LobbySteamAdapter.prototype.unmount = function (ref) {
    if (!this.steam || typeof this.steam.content !== 'function') return Promise.resolve({ ok: false, unavailable: true });
    var content = this.steam.content();
    if (typeof content.unmount === 'function') return content.unmount(ref && (ref.sourceId || ref.id) || ref);
    return Promise.resolve({ ok: false, unavailable: true });
  };
  LobbySteamAdapter.prototype.action = function (capability, command, payload) { var self = this; return this.capabilities().then(function (caps) { if (!caps[capability]) return LobbyGameManifest.capabilityResult(capability, false, 'Steam capability is unavailable'); return self.call(command, payload); }); };
  global.LobbySteamAdapter = LobbySteamAdapter;
})(window);
