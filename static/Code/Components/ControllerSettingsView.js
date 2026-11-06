(function () {
  'use strict';

  var BUTTON_NAMES = ['Cross', 'Circle', 'Square', 'Triangle', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3', 'D-pad Up', 'D-pad Down', 'D-pad Left', 'D-pad Right', 'PS', 'Touchpad'];
  var SLOT_BY_BUTTON = { 0: 'face', 1: 'face', 2: 'face', 3: 'face', 4: 'left-shoulder', 6: 'left-shoulder', 10: 'left-shoulder', 5: 'right-shoulder', 7: 'right-shoulder', 11: 'right-shoulder', 8: 'center', 9: 'center', 16: 'center', 17: 'center', 12: 'dpad', 13: 'dpad', 14: 'dpad', 15: 'dpad' };

  function displayName(controller) { var raw = String(controller && controller.id || 'Unknown controller'); var name = raw.replace(/\s*\(STANDARD GAMEPAD Vendor:.*$/i, '').trim() || raw; return /dualsense/i.test(name) ? 'PS5 DualSense Wireless Controller' : name; }
  function hardwareInfo(controller) { var match = String(controller && controller.id || '').match(/Vendor:\s*([^\s)]+)\s+Product:\s*([^\s)]+)/i); return match ? 'Vendor ' + match[1] + ' • Product ' + match[2] : ''; }
  function update(row, controller) {
    var status = row.querySelector('[data-controller-status]');
    if (status) { status.textContent = controller.connected === false ? 'Disconnected' : 'Connected'; status.setAttribute('data-controller-status-state', controller.connected === false ? 'disconnected' : 'connected'); }
    Array.prototype.forEach.call(row.querySelectorAll('[data-controller-button]'), function (el) { var b = controller.buttons[Number(el.getAttribute('data-button-index'))]; el.setAttribute('data-pressed', b && b.pressed ? 'true' : 'false'); });
    ['left', 'right'].forEach(function (stick, i) { var widget = row.querySelector('[data-stick-axis="' + stick + '"]'); if (!widget) return; var x = Number(controller.axes[i * 2] || 0), y = Number(controller.axes[i * 2 + 1] || 0); widget.style.setProperty('--axis-x', String(x)); widget.style.setProperty('--axis-y', String(y)); var xValue = row.querySelector('[data-stick="' + stick + '"] [data-axis-x-value]'), yValue = row.querySelector('[data-stick="' + stick + '"] [data-axis-y-value]'); if (xValue) xValue.textContent = x.toFixed(2); if (yValue) yValue.textContent = y.toFixed(2); });
  }
  function render(panel) {
    var support = panel && panel.querySelector('[data-settings-controller-support]'), list = panel && panel.querySelector('[data-settings-controller-list]');
    if (!support || !list) return;
    var manager = window.CinterGamepadInputManager;
    if (!manager || !manager.isSupported()) { support.textContent = 'Gamepad API is not available in this browser or host.'; return; }
    support.textContent = 'Web Gamepad API available. Standard mappings are detected automatically.';
    var controllers = manager.getControllers();
    if (!controllers.length) {
      if (!list.querySelector('[data-controller-index]')) list.innerHTML = '<div data-settings-action-row data-settings-action-static data-controller-empty><span data-slot="center"><span data-slot="title">No controllers detected</span><span data-slot="info">Connect a controller and press a button if it is not listed.</span></span><span data-controller-status data-controller-status-state="disconnected">Disconnected</span></div>';
      return;
    }
    var empty = list.querySelector('[data-controller-empty]'); if (empty) empty.remove();
    controllers.forEach(function (controller) {
      var current = list.querySelector('[data-controller-index="' + controller.index + '"]');
      if (!current) {
        var rows = list.querySelectorAll('[data-controller-index]');
        for (var rowIndex = 0; rowIndex < rows.length; rowIndex++) {
          if (rows[rowIndex].getAttribute('data-controller-id') === controller.id) { current = rows[rowIndex]; break; }
        }
      }
      if (current) { update(current, controller); return; }
      var row = document.createElement('div'); row.setAttribute('data-settings-action-row', ''); row.setAttribute('data-settings-action-static', ''); row.setAttribute('data-controller-index', String(controller.index));
      row.setAttribute('data-controller-id', controller.id || '');
      row.innerHTML = '<span data-slot="center"><span data-controller-heading><span data-slot="title"></span><span data-slot="info"></span></span><details data-controller-test><summary>Test Controller Inputs</summary><div data-controller-test-body><p data-controller-test-prompt>Press a button or move a stick to test input.</p><div data-controller-layout><div data-controller-slot="dpad"></div><div data-controller-slot="left-shoulder"></div><div data-controller-slot="center"></div><div data-controller-slot="right-shoulder"></div><div data-controller-slot="face"></div><div data-controller-stick data-stick="left"><span>Left stick</span><div data-stick-axis="left"><i></i><b></b><em></em><strong></strong></div><div data-stick-readout><span>X <b data-axis-x-value>0.00</b></span><span>Y <b data-axis-y-value>0.00</b></span></div></div><div data-controller-stick data-stick="right"><span>Right stick</span><div data-stick-axis="right"><i></i><b></b><em></em><strong></strong></div><div data-stick-readout><span>X <b data-axis-x-value>0.00</b></span><span>Y <b data-axis-y-value>0.00</b></span></div></div></div></div></details></span><span data-slot="trailing" data-controller-status data-controller-status-state="connected">Connected</span>';
      row.querySelector('[data-slot="title"]').textContent = displayName(controller); row.querySelector('[data-slot="info"]').textContent = (controller.mapping === 'standard' ? 'Standard mapping' : 'Raw mapping') + ' • ' + controller.buttons.length + ' buttons • ' + controller.axes.length + ' axes' + (hardwareInfo(controller) ? ' • ' + hardwareInfo(controller) : '');
      BUTTON_NAMES.forEach(function (name, index) { var button = document.createElement('span'); button.setAttribute('data-controller-button', ''); button.setAttribute('data-button-index', String(index)); button.textContent = name; row.querySelector('[data-controller-slot="' + (SLOT_BY_BUTTON[index] || 'center') + '"]').appendChild(button); });
      update(row, controller); list.appendChild(row);
    });
  }
  window.CinterControllerSettingsView = { render: render, update: update };
})();
