(function () {
  'use strict';
  if (window.CinterGamepadInputManager) return;
  var initialized = false, frame = 0, listeners = [], previous = {}, known = {};
  function pads() { if (!navigator.getGamepads) return []; try { return Array.prototype.slice.call(navigator.getGamepads() || []).filter(Boolean); } catch (_) { return []; } }
  function snapshot(pad) { return { index: pad.index, id: pad.id || 'Unknown controller', connected: pad.connected !== false, mapping: pad.mapping || 'unknown', buttons: Array.prototype.map.call(pad.buttons || [], function (b) { return { pressed: !!b.pressed, touched: !!b.touched, value: Number(b.value || 0) }; }), axes: Array.prototype.map.call(pad.axes || [], function (a) { return Number(a || 0); }) }; }
  function controllers() { var current = pads().map(snapshot); current.forEach(function (controller) { known[String(controller.index)] = controller; }); return Object.keys(known).map(function (index) { return known[index]; }); }
  function notify(type, controller) { var detail = { type: type, controller: controller, controllers: controllers() }; listeners.slice().forEach(function (fn) { try { fn(detail); } catch (_) { } }); }
  function poll() { controllers().forEach(function (c) { var key = String(c.index), value = JSON.stringify(c); if (previous[key] !== value) notify('state', c); previous[key] = value; }); if (window.requestAnimationFrame) frame = requestAnimationFrame(poll); }
  function init() { if (initialized) return; initialized = true; addEventListener('gamepadconnected', function (e) { var c = snapshot(e.gamepad); known[String(c.index)] = c; notify('connected', c); }); addEventListener('gamepaddisconnected', function (e) { var c = snapshot(e.gamepad); c.connected = false; known[String(c.index)] = c; delete previous[String(c.index)]; notify('disconnected', c); }); if (window.requestAnimationFrame) frame = requestAnimationFrame(poll); }
  window.CinterGamepadInputManager = { init: init, getControllers: controllers, isSupported: function () { return !!navigator.getGamepads; }, subscribe: function (fn) { if (typeof fn !== 'function') return function () { }; listeners.push(fn); return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
