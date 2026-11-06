(function (global) {
  'use strict';
  var availability = ['available', 'installed', 'downloadable', 'planned', 'unavailable'];
  function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
  function normalizeManifest(input) {
    var m = input || {};
    var result = {
      id: String(m.id || '').trim(), version: String(m.version || '1.0.0'),
      title: String(m.title || m.name || '').trim(), description: String(m.description || ''),
      artwork: clone(m.artwork || {}), category: String(m.category || 'game'),
      kind: String(m.kind || 'game'), availability: availability.indexOf(m.availability) >= 0 ? m.availability : 'unavailable',
      contentSource: String(m.contentSource || 'steam'), entry: clone(m.entry || {}),
      requiredCapabilities: Array.isArray(m.requiredCapabilities) ? m.requiredCapabilities.slice() : [],
      steam: clone(m.steam || {})
    };
    if (!result.id || !result.title) throw new Error('Game manifest requires id and title');
    return result;
  }
  function capabilityResult(capability, supported, reason) { return { capability: capability, supported: !!supported, reason: reason || (supported ? '' : 'Unavailable') }; }
  global.LobbyGameManifest = { normalize: normalizeManifest, clone: clone, availability: availability, capabilityResult: capabilityResult };
})(window);
