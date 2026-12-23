(function () {
	if (window.CinterSettingsPanel) return;
	var HELPER_PROGRESS_KEY = 'Cinter.HelperOverlay.Progress';
	var HELPER_TOOLTIP_COOKIE_KEY = 'Cinter.HelperOverlay.TooltipsEnabled';
	var HELPER_DELAYED_TOOLTIP_COOKIE_KEY = 'Cinter.HelperOverlay.DelayedTooltipsEnabled';
	var STATUS_BAR_HOVER_COOKIE_KEY = 'Cinter.StatusBar.HoverStatusEnabled';
	var DEPRECATED_WORKSPACE_SWITCHER_KEY = 'cinter.deprecatedWorkspaceSwitcherVisible';

	function getPanel() {
		return document.querySelector('[data-settings-panel]');
	}

	function getSurface(panel) {
		return panel ? panel.querySelector('[data-settings-panel-surface]') : null;
	}

	function getNavItems(panel) {
		return panel ? panel.querySelectorAll('[data-settings-nav-item][data-section]') : [];
	}

	function getPanes(panel) {
		return panel ? panel.querySelectorAll('[data-settings-pane][data-section]') : [];
	}

	function getInitialSection(panel) {
		var navItems = getNavItems(panel);
		for (var i = 0; i < navItems.length; i++) {
			if (navItems[i].getAttribute('aria-current') === 'page') {
				return navItems[i].getAttribute('data-section') || 'general';
			}
		}
		return 'general';
	}

	function setActiveSection(panel, section) {
		if (!panel || !section) return;

		var navItems = getNavItems(panel);
		for (var i = 0; i < navItems.length; i++) {
			var item = navItems[i];
			var isActive = item.getAttribute('data-section') === section;
			if (isActive) item.setAttribute('aria-current', 'page');
			else item.removeAttribute('aria-current');
		}

		var panes = getPanes(panel);
		for (var j = 0; j < panes.length; j++) {
			var pane = panes[j];
			var show = pane.getAttribute('data-section') === section;
			if (show) pane.removeAttribute('hidden');
			else pane.setAttribute('hidden', '');
		}
	}

	function isOpen(panel) {
		return !!(panel && !panel.hasAttribute('hidden'));
	}

	function logMessage(message) {
		if (window.Cinter && typeof window.Cinter.log === 'function') {
			window.Cinter.log(message);
			return;
		}
		console.log(message);
	}

	function getHelperOverlayComponent() {
		if (!window.Cinter || !window.Cinter.gComponents) return null;
		return window.Cinter.gComponents.HelperOverlay || null;
	}

	function readHelperProgress() {
		try {
			var raw = window.localStorage.getItem(HELPER_PROGRESS_KEY);
			if (!raw) return {};
			var parsed = JSON.parse(raw);
			return parsed && typeof parsed === 'object' ? parsed : {};
		} catch (_) {
			return {};
		}
	}

	function writeHelperProgress(progress) {
		try {
			if (!progress || Object.keys(progress).length === 0) {
				window.localStorage.removeItem(HELPER_PROGRESS_KEY);
				return;
			}
			window.localStorage.setItem(HELPER_PROGRESS_KEY, JSON.stringify(progress));
		} catch (_) { }
	}

	function readTooltipEnabledCookie() {
		try {
			var cookies = (document.cookie || '').split(';');
			for (var i = 0; i < cookies.length; i++) {
				var entry = cookies[i].trim();
				if (entry.indexOf(HELPER_TOOLTIP_COOKIE_KEY + '=') !== 0) continue;
				var raw = decodeURIComponent(entry.substring((HELPER_TOOLTIP_COOKIE_KEY + '=').length)).toLowerCase();
				return !(raw === '0' || raw === 'false' || raw === 'off');
			}
		} catch (_) { }
		return true;
	}

	function writeTooltipEnabledCookie(enabled) {
		try {
			var value = enabled ? 'true' : 'false';
			document.cookie = HELPER_TOOLTIP_COOKIE_KEY + '=' + encodeURIComponent(value) + '; path=/; max-age=31536000; samesite=lax';
		} catch (_) { }
	}

	function setTooltipEnabled(enabled) {
		var next = enabled !== false;
		writeTooltipEnabledCookie(next);
		var helper = getHelperOverlayComponent();
		if (helper && typeof helper.SetTooltipsEnabled === 'function') {
			helper.SetTooltipsEnabled(next);
		}
		logMessage('Tooltips ' + (next ? 'enabled' : 'disabled'));
	}

	function readDelayedTooltipEnabledCookie() {
		try {
			var cookies = (document.cookie || '').split(';');
			for (var i = 0; i < cookies.length; i++) {
				var entry = cookies[i].trim();
				if (entry.indexOf(HELPER_DELAYED_TOOLTIP_COOKIE_KEY + '=') !== 0) continue;
				var raw = decodeURIComponent(entry.substring((HELPER_DELAYED_TOOLTIP_COOKIE_KEY + '=').length)).toLowerCase();
				return !(raw === '0' || raw === 'false' || raw === 'off');
			}
		} catch (_) { }
		return true;
	}

	function writeDelayedTooltipEnabledCookie(enabled) {
		try {
			var value = enabled ? 'true' : 'false';
			document.cookie = HELPER_DELAYED_TOOLTIP_COOKIE_KEY + '=' + encodeURIComponent(value) + '; path=/; max-age=31536000; samesite=lax';
		} catch (_) { }
	}

	function setDelayedTooltipEnabled(enabled) {
		var next = enabled !== false;
		writeDelayedTooltipEnabledCookie(next);
		var helper = getHelperOverlayComponent();
		if (helper && typeof helper.SetDelayedTooltipsEnabled === 'function') {
			helper.SetDelayedTooltipsEnabled(next);
		}
		logMessage('Delayed tooltips ' + (next ? 'enabled' : 'disabled'));
	}

	function readHoverStatusEnabledCookie() {
		try {
			if (window.Cinter && typeof window.Cinter.IsHoverStatusEnabled === 'function') {
				return window.Cinter.IsHoverStatusEnabled();
			}
			var cookies = (document.cookie || '').split(';');
			for (var i = 0; i < cookies.length; i++) {
				var entry = cookies[i].trim();
				if (entry.indexOf(STATUS_BAR_HOVER_COOKIE_KEY + '=') !== 0) continue;
				var raw = decodeURIComponent(entry.substring((STATUS_BAR_HOVER_COOKIE_KEY + '=').length)).toLowerCase();
				return !(raw === '0' || raw === 'false' || raw === 'off');
			}
		} catch (_) { }
		return true;
	}

	function writeHoverStatusEnabledCookie(enabled) {
		try {
			var value = enabled ? 'true' : 'false';
			document.cookie = STATUS_BAR_HOVER_COOKIE_KEY + '=' + encodeURIComponent(value) + '; path=/; max-age=31536000; samesite=lax';
		} catch (_) { }
	}

	function setHoverStatusEnabled(enabled) {
		var next = enabled !== false;
		if (window.Cinter && typeof window.Cinter.SetHoverStatusEnabled === 'function') {
			window.Cinter.SetHoverStatusEnabled(next);
		} else {
			writeHoverStatusEnabledCookie(next);
		}
		logMessage('Hover status updates ' + (next ? 'enabled' : 'disabled'));
	}

    function syncWorkspaceMotion(panel) {
        var row = panel && panel.querySelector('[data-browser-motion-setting]');
        if (!row) return;
        row.hidden = false;
        var switcher = window.Cinter?.gComponents?.WorkspaceSwitcher;
        var button = row.querySelector('[data-action="toggle-workspace-motion"]');
        if (!button) return;
        button.disabled = !switcher || typeof switcher.SetMotion !== 'function';
        var animated = switcher ? !switcher.fixed : true;
        button.setAttribute('aria-pressed', String(animated));
        button.setAttribute('data-state', animated ? 'on' : 'off');
        button.textContent = animated ? 'On' : 'Off';
    }

    function readDeprecatedWorkspaceSwitcherVisible() {
        try { return window.localStorage.getItem(DEPRECATED_WORKSPACE_SWITCHER_KEY) === 'true'; }
        catch (_) { return false; }
    }

    function syncDeprecatedWorkspaceSwitcherUI(panel) {
        if (!panel) return;
        var visible = readDeprecatedWorkspaceSwitcherVisible();
        panel.querySelectorAll('[data-settings-deprecated-workspace-switcher-toggle]').forEach(function (toggle) {
            toggle.setAttribute('aria-pressed', visible ? 'true' : 'false');
            toggle.setAttribute('data-state', visible ? 'on' : 'off');
            toggle.textContent = visible ? 'On' : 'Off';
        });
    }

    function setDeprecatedWorkspaceSwitcherVisible(visible) {
        try { window.localStorage.setItem(DEPRECATED_WORKSPACE_SWITCHER_KEY, visible ? 'true' : 'false'); } catch (_) {}
        var switcher = window.Cinter?.gComponents?.WorkspaceSwitcher;
        if (switcher && typeof switcher.SetVisible === 'function') switcher.SetVisible(visible);
        syncDeprecatedWorkspaceSwitcherUI(getPanel());
    }

	function syncTooltipToggleUI(panel) {
		if (!panel) return;
		var enabled = readTooltipEnabledCookie();
		var toggles = panel.querySelectorAll('[data-settings-tooltip-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	function syncDelayedTooltipToggleUI(panel) {
		if (!panel) return;
		var enabled = readDelayedTooltipEnabledCookie();
		var toggles = panel.querySelectorAll('[data-settings-delayed-tooltip-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	function syncHoverStatusToggleUI(panel) {
		if (!panel) return;
		var enabled = readHoverStatusEnabledCookie();
		var toggles = panel.querySelectorAll('[data-settings-hover-status-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	/*
	FeatureManager master toggle (General settings).
	*/
	function readFeatureManagerEnabled() {
		try {
			if (window.CinterFeatureManager && typeof window.CinterFeatureManager.isActive === 'function') {
				return !!window.CinterFeatureManager.isActive();
			}
		} catch (_) { }
		return true;
	}

	function setFeatureManagerEnabled(enabled) {
		var next = enabled === true;
		try {
			if (window.CinterFeatureManager && typeof window.CinterFeatureManager.setActive === 'function') {
				window.CinterFeatureManager.setActive(next);
			}
		} catch (_) { }
		logMessage('Feature manager ' + (next ? 'enabled' : 'disabled'));
	}

	function syncFeatureManagerToggleUI(panel) {
		if (!panel) return;
		var enabled = readFeatureManagerEnabled();
		var toggles = panel.querySelectorAll('[data-settings-feature-manager-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	/*
	Forge feature toggle (Workspace > Forge settings).
	*/
	function readForgeImportClearEnabled() {
		try {
			if (window.CinterFeatureManager && typeof window.CinterFeatureManager.isEnabled === 'function') {
				return !!window.CinterFeatureManager.isEnabled('forge.importClear', { workspace: 'Forge' });
			}
		} catch (_) { }
		return false;
	}

	function setForgeImportClearEnabled(enabled) {
		var next = enabled === true;
		try {
			if (window.CinterFeatureManager && typeof window.CinterFeatureManager.setOverride === 'function') {
				window.CinterFeatureManager.setOverride('forge.importClear', next, {
					scope: 'user',
					workspace: 'Forge'
				});
			}
		} catch (_) { }
		logMessage('Forge import clear flag ' + (next ? 'enabled' : 'disabled'));
	}

	function syncForgeImportClearToggleUI(panel) {
		if (!panel) return;
		var enabled = readForgeImportClearEnabled();
		var toggles = panel.querySelectorAll('[data-settings-forge-import-clear-toggle]');
		for (var i = 0; i < toggles.length; i++) {
			var toggle = toggles[i];
			toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			toggle.textContent = enabled ? 'On' : 'Off';
			if (enabled) toggle.setAttribute('data-state', 'on');
			else toggle.setAttribute('data-state', 'off');
		}
	}

	function shortcutRows() {
		if (!window.CinterKeybindingManager || typeof window.CinterKeybindingManager.getShortcutRows !== 'function') {
			return [];
		}
		try {
			return window.CinterKeybindingManager.getShortcutRows() || [];
		} catch (_) {
			return [];
		}
	}

	function shortcutGroupName(row) {
		var group = String(row.group || '').trim();
		if (group) return group;

		var scope = String(row.scope || '').trim();
		if (!scope) return 'Global';
		if (scope === 'Application' || scope === 'Workspace') return 'Global';
		return scope.split(/\s+/)[0];
	}

	function shortcutGroupOrder(name) {
		var order = [
			'Global',
			'Collection',
			'Cinter',
			'Forge',
			'Identifire',
			'Brewery',
			'IFPlayer',
			'Settings',
			'Help'
		];
		for (var i = 0; i < order.length; i++) {
			if (order[i] === name) return i;
		}
		return order.length + 1;
	}

	function makeShortcutRow(row) {
		var item = document.createElement('div');
		item.setAttribute('data-settings-action-row', '');
		item.setAttribute('data-settings-action-static', '');
		item.setAttribute('data-keybinding-id', row.id || '');
		item.setAttribute('data-keybinding-category', row.category || '');
		if (row.editable === true) item.setAttribute('data-keybinding-editable', 'true');

		var center = document.createElement('span');
		center.setAttribute('data-slot', 'center');

		var title = document.createElement('span');
		title.setAttribute('data-slot', 'title');

		var titleText = document.createElement('span');
		titleText.setAttribute('data-slot', 'title-text');
		titleText.textContent = row.title || row.id || 'Shortcut';

		var status = document.createElement('span');
		status.setAttribute('data-keybinding-status', row.managed === false ? 'existing' : 'managed');
		status.textContent = row.managed === false ? 'Existing' : 'Managed';

		title.appendChild(titleText);
		title.appendChild(status);

		var info = document.createElement('span');
		info.setAttribute('data-slot', 'info');

		var scope = document.createElement('span');
		scope.setAttribute('data-keybinding-scope', '');
		scope.textContent = shortcutGroupName(row);

		var detail = document.createElement('span');
		detail.setAttribute('data-keybinding-detail', '');
		detail.textContent = row.info || '';

		info.appendChild(scope);
		if (detail.textContent) info.appendChild(detail);

		center.appendChild(title);
		center.appendChild(info);

		var trailing = document.createElement('span');
		trailing.setAttribute('data-slot', 'trailing');
		appendShortcutKeys(trailing, row.displayKey || row.key || '');

		item.appendChild(center);
		item.appendChild(trailing);
		return item;
	}

	function appendShortcutKeys(container, shortcut) {
		var text = String(shortcut || '').trim();
		if (!text) return;

		var sequences = text.split(/\s+/);
		for (var sequenceIndex = 0; sequenceIndex < sequences.length; sequenceIndex++) {
			if (sequenceIndex > 0) {
				var spacer = document.createElement('span');
				spacer.setAttribute('data-keybinding-sequence-gap', '');
				spacer.textContent = 'then';
				container.appendChild(spacer);
			}

			var alternatives = sequences[sequenceIndex].split(/\s*\/\s*/);
			for (var altIndex = 0; altIndex < alternatives.length; altIndex++) {
				if (altIndex > 0) {
					var alt = document.createElement('span');
					alt.setAttribute('data-keybinding-alternative', '');
					alt.textContent = 'or';
					container.appendChild(alt);
				}
				appendShortcutChord(container, alternatives[altIndex]);
			}
		}
	}

	function appendShortcutChord(container, chord) {
		var parts = String(chord || '').split('+');
		for (var i = 0; i < parts.length; i++) {
			if (i > 0) {
				var plus = document.createElement('span');
				plus.setAttribute('data-keybinding-plus', '');
				plus.textContent = '+';
				container.appendChild(plus);
			}

			var key = document.createElement('kbd');
			key.textContent = parts[i];
			container.appendChild(key);
		}
	}

	function makeShortcutGroup(name, rows, separated) {
		var group = document.createElement('div');
		group.setAttribute('data-settings-group', '');
		if (separated === true) group.setAttribute('data-settings-keybinding-section', '');
		group.setAttribute('data-keybinding-group-name', name);

		var heading = document.createElement('div');
		heading.setAttribute('data-settings-group-heading', '');
		heading.textContent = name;
		group.appendChild(heading);

		var actions = document.createElement('div');
		actions.setAttribute('data-settings-actions', '');
		actions.setAttribute('data-settings-keybinding-actions', '');
		for (var i = 0; i < rows.length; i++) {
			actions.appendChild(makeShortcutRow(rows[i]));
		}
		group.appendChild(actions);

		return group;
	}

	function renderShortcutRows(panel) {
		if (!panel) return;
		var list = panel.querySelector('[data-settings-keybindings-list]');
		if (!list) return;

		while (list.firstChild) {
			list.removeChild(list.firstChild);
		}

		var rows = shortcutRows();
		if (!rows.length) {
			list.appendChild(makeShortcutGroup('Global', [{
				id: 'keybindings-empty',
				title: 'No shortcuts loaded',
				info: 'Shortcut definitions will appear when the keybinding manager is available.',
				key: 'Read-only',
				scope: 'Settings',
				managed: false
			}], false));
			return;
		}

		var groups = {};
		var groupNames = [];
		for (var i = 0; i < rows.length; i++) {
			var groupName = shortcutGroupName(rows[i]);
			if (!groups[groupName]) {
				groups[groupName] = [];
				groupNames.push(groupName);
			}
			groups[groupName].push(rows[i]);
		}

		groupNames.sort(function (a, b) {
			var orderA = shortcutGroupOrder(a);
			var orderB = shortcutGroupOrder(b);
			if (orderA !== orderB) return orderA - orderB;
			return a.localeCompare(b);
		});

		for (var groupIndex = 0; groupIndex < groupNames.length; groupIndex++) {
			var name = groupNames[groupIndex];
			list.appendChild(makeShortcutGroup(name, groups[name], groupIndex > 0));
		}
	}

	function resetAllOnboardingProgress() {
		try { window.localStorage.removeItem(HELPER_PROGRESS_KEY); } catch (_) { }

		var helper = getHelperOverlayComponent();
		if (helper && helper.gHelperState) {
			helper.gHelperState.progress = {};
		}
		logMessage('Reset all onboarding progress');
	}

	function resetWorkspaceOnboardingProgress(workspaceName) {
		if (!workspaceName) return;

		var progress = readHelperProgress();
		if (progress && Object.prototype.hasOwnProperty.call(progress, workspaceName)) {
			delete progress[workspaceName];
		}
		writeHelperProgress(progress);

		var helper = getHelperOverlayComponent();
		if (helper && helper.gHelperState && helper.gHelperState.progress) {
			delete helper.gHelperState.progress[workspaceName];
		}
		logMessage('Reset onboarding progress for ' + workspaceName);
	}

	function getAnimationBridge() {
		if (window.Cinter && window.Cinter.Animation && typeof window.Cinter.Animation.play === 'function') {
			return window.Cinter.Animation;
		}
		if (window.__AnimationManager && typeof window.__AnimationManager.play === 'function') {
			return window.__AnimationManager;
		}
		return null;
	}

	function showActionFeedback(actionEl) {
		if (!actionEl) return;
		var target = actionEl.querySelector('[data-slot="trailing"]') || actionEl;
		target.classList.remove('is-feedback');
		void target.offsetWidth;
		target.classList.add('is-feedback');

		var originalText = target.textContent;
		target.textContent = 'Done';

		var am = getAnimationBridge();
		if (am) {
			try { am.play(target, 'bounceIn', { durationMs: 280, delayMs: 0, iter: 1 }); } catch (_) { }
		}

		window.setTimeout(function () {
			target.classList.remove('is-feedback');
			target.textContent = originalText || 'Reset';
		}, 700);
	}

	function setOpen(open) {
		var panel = getPanel();
		if (!panel) return;

		if (open) {
			panel.removeAttribute('hidden');
			panel.setAttribute('aria-hidden', 'false');
			document.body.setAttribute('data-settings-panel-open', 'true');
			setActiveSection(panel, getInitialSection(panel));
			syncTooltipToggleUI(panel);
            syncDeprecatedWorkspaceSwitcherUI(panel);
            syncWorkspaceMotion(panel);
			syncDelayedTooltipToggleUI(panel);
			syncHoverStatusToggleUI(panel);
			syncFeatureManagerToggleUI(panel);
			syncForgeImportClearToggleUI(panel);
			renderShortcutRows(panel);
			renderControllerSettings(panel);
			if (window.CinterPopoverDropdown && typeof window.CinterPopoverDropdown.closeAll === 'function') {
				window.CinterPopoverDropdown.closeAll();
			}
			var surface = getSurface(panel);
			if (surface && typeof surface.focus === 'function') {
				surface.setAttribute('tabindex', '-1');
				surface.focus();
			}
			return;
		}

		panel.setAttribute('hidden', '');
		panel.setAttribute('aria-hidden', 'true');
		document.body.removeAttribute('data-settings-panel-open');
	}

	function renderControllerSettings(panel) {
		if (window.CinterControllerSettingsView && typeof window.CinterControllerSettingsView.render === 'function') {
			window.CinterControllerSettingsView.render(panel);
		}
		/*
		var support = panel && panel.querySelector('[data-settings-controller-support]');
		var list = panel && panel.querySelector('[data-settings-controller-list]');
		if (!support || !list) return;
		var manager = window.CinterGamepadInputManager;
		if (!manager || !manager.isSupported()) { support.textContent = 'Gamepad API is not available in this browser or host.'; return; }
		support.textContent = 'Web Gamepad API available. Standard mappings are detected automatically.';
		var controllers = manager.getControllers(); list.innerHTML = '';
		if (!controllers.length) { list.innerHTML = '<div data-settings-action-row data-settings-action-static><span data-slot="center"><span data-slot="title">No controllers detected</span><span data-slot="info">Connect a controller and press a button if it is not listed.</span></span><span data-controller-status data-controller-status-state="disconnected">Disconnected</span></div>'; return; }
		var buttonNames = ['Cross', 'Circle', 'Square', 'Triangle', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3', 'D-pad Up', 'D-pad Down', 'D-pad Left', 'D-pad Right', 'PS', 'Touchpad'];
		var axisNames = ['X', 'Y', 'X', 'Y'];
		controllers.forEach(function (controller) {
			var row = document.createElement('div'); row.setAttribute('data-settings-action-row', ''); row.setAttribute('data-settings-action-static', '');
			row.setAttribute('data-controller-index', String(controller.index));
			row.innerHTML = '<span data-slot="center"><span data-controller-heading><span data-slot="title"></span><span data-slot="info"></span></span><details data-controller-test><summary>Test Controller Inputs</summary><div data-controller-test-body><p data-controller-test-prompt>Press a button or move a stick to test input.</p><div data-controller-layout><div data-controller-slot="dpad"></div><div data-controller-slot="left-shoulder"></div><div data-controller-slot="center"></div><div data-controller-slot="right-shoulder"></div><div data-controller-slot="face"></div><div data-controller-stick data-stick="left"><span>Left stick</span><div data-stick-axis="left"><i></i><b></b><em></em><strong></strong></div></div><div data-controller-stick data-stick="right"><span>Right stick</span><div data-stick-axis="right"><i></i><b></b><em></em><strong></strong></div></div></div></div></details></span><span data-slot="trailing" data-controller-status data-controller-status-state="connected">Connected</span>';
			row.querySelector('[data-slot="title"]').textContent = controllerDisplayName(controller);
			row.querySelector('[data-slot="info"]').textContent = (controller.mapping === 'standard' ? 'Standard mapping' : 'Raw mapping') + ' • ' + controller.buttons.length + ' buttons • ' + controller.axes.length + ' axes' + (controllerHardwareInfo(controller) ? ' • ' + controllerHardwareInfo(controller) : '');
			var inputs = row.querySelector('[data-controller-test-body]');
			var slots = { 0: 'face', 1: 'face', 2: 'face', 3: 'face', 4: 'left-shoulder', 6: 'left-shoulder', 10: 'left-shoulder', 5: 'right-shoulder', 7: 'right-shoulder', 11: 'right-shoulder', 8: 'center', 9: 'center', 16: 'center', 17: 'center', 12: 'dpad', 13: 'dpad', 14: 'dpad', 15: 'dpad' };
			buttonNames.forEach(function (name, index) { var button = document.createElement('span'); button.setAttribute('data-controller-button', ''); button.setAttribute('data-button-index', String(index)); button.textContent = name; row.querySelector('[data-controller-slot="' + (slots[index] || 'center') + '"]').appendChild(button); });
			axisNames.forEach(function (name, index) { var axis = document.createElement('span'); axis.setAttribute('data-controller-axis', ''); axis.setAttribute('data-axis-index', String(index)); axis.setAttribute('data-axis-name', name); axis.innerHTML = '<span>' + name + '</span><strong></strong>'; row.querySelector('[data-stick="' + (index < 2 ? 'left' : 'right') + '"]').appendChild(axis); });
			updateControllerTestRow(row, controller);
			list.appendChild(row);
		});
		*/
	}

	function handleDocumentClick(event) {
        var motion = event.target.closest('[data-action="toggle-workspace-motion"]');
        if (motion) {
            event.preventDefault();
            var switcher = window.Cinter?.gComponents?.WorkspaceSwitcher;
            if (switcher && typeof switcher.SetMotion === 'function') switcher.SetMotion(switcher.fixed);
            syncWorkspaceMotion(getPanel());
            return;
        }
        var deprecatedSwitcherToggle = event.target.closest('[data-action="toggle-deprecated-workspace-switcher"]');
        if (deprecatedSwitcherToggle) {
            event.preventDefault();
            setDeprecatedWorkspaceSwitcherVisible(!readDeprecatedWorkspaceSwitcherVisible());
            return;
        }
		var trigger = event.target.closest('[data-action="open-settings"]');
		if (trigger) {
			event.preventDefault();
			setOpen(true);
			return;
		}

		var resetAll = event.target.closest('[data-action="reset-onboarding-all"]');
		if (resetAll) {
			event.preventDefault();
			resetAllOnboardingProgress();
			showActionFeedback(resetAll);
			return;
		}

		var resetWorkspace = event.target.closest('[data-action="reset-onboarding-workspace"]');
		if (resetWorkspace) {
			event.preventDefault();
			resetWorkspaceOnboardingProgress(resetWorkspace.getAttribute('data-workspace-name'));
			showActionFeedback(resetWorkspace);
			return;
		}

		var toggleTooltips = event.target.closest('[data-action="toggle-tooltips"]');
		if (toggleTooltips) {
			event.preventDefault();
			var currentlyEnabled = readTooltipEnabledCookie();
			setTooltipEnabled(!currentlyEnabled);
			syncTooltipToggleUI(getPanel());
			return;
		}

		var toggleDelayedTooltips = event.target.closest('[data-action="toggle-delayed-tooltips"]');
		if (toggleDelayedTooltips) {
			event.preventDefault();
			var currentlyDelayedEnabled = readDelayedTooltipEnabledCookie();
			setDelayedTooltipEnabled(!currentlyDelayedEnabled);
			syncDelayedTooltipToggleUI(getPanel());
			return;
		}

		var toggleHoverStatus = event.target.closest('[data-action="toggle-hover-status"]');
		if (toggleHoverStatus) {
			event.preventDefault();
			var currentlyHoverStatusEnabled = readHoverStatusEnabledCookie();
			setHoverStatusEnabled(!currentlyHoverStatusEnabled);
			syncHoverStatusToggleUI(getPanel());
			return;
		}

		var toggleForgeImportClear = event.target.closest('[data-action="toggle-forge-import-clear"]');
		if (toggleForgeImportClear) {
			event.preventDefault();
			var currentlyForgeImportClearEnabled = readForgeImportClearEnabled();
			setForgeImportClearEnabled(!currentlyForgeImportClearEnabled);
			syncFeatureManagerToggleUI(getPanel());
			syncForgeImportClearToggleUI(getPanel());
			return;
		}

		var toggleFeatureManager = event.target.closest('[data-action="toggle-feature-manager"]');
		if (toggleFeatureManager) {
			event.preventDefault();
			var currentlyFeatureManagerEnabled = readFeatureManagerEnabled();
			setFeatureManagerEnabled(!currentlyFeatureManagerEnabled);
			syncForgeImportClearToggleUI(getPanel());
			syncFeatureManagerToggleUI(getPanel());
			return;
		}

		var closer = event.target.closest('[data-action="close-settings-panel"]');
		if (closer) {
			event.preventDefault();
			setOpen(false);
			return;
		}

		var navItem = event.target.closest('[data-settings-nav-item][data-section]');
		if (navItem) {
			event.preventDefault();
			var panel = getPanel();
			if (!panel) return;
			setActiveSection(panel, navItem.getAttribute('data-section'));
		}
	}

	function handleKeydown(event) {
		if (event.key !== 'Escape') return;
		var panel = getPanel();
		if (!isOpen(panel)) return;
		event.preventDefault();
		setOpen(false);
	}

	function init() {
		document.addEventListener('click', handleDocumentClick);
		document.addEventListener('keydown', handleKeydown);
		if (window.CinterGamepadInputManager && typeof window.CinterGamepadInputManager.subscribe === 'function') {
			window.CinterGamepadInputManager.subscribe(function (change) {
				var panel = getPanel();
				if (!change || !change.controller) return;
				var row = panel && panel.querySelector('[data-controller-index="' + change.controller.index + '"]');
				if (!row && panel) {
					var rows = panel.querySelectorAll('[data-controller-index]');
					for (var i = 0; i < rows.length; i++) {
						if (rows[i].getAttribute('data-controller-id') === change.controller.id) { row = rows[i]; break; }
					}
				}
				if (row && window.CinterControllerSettingsView && typeof window.CinterControllerSettingsView.update === 'function') {
					window.CinterControllerSettingsView.update(row, change.controller);
				} else {
					renderControllerSettings(panel);
				}
			});
		}
	}

	window.CinterSettingsPanel = {
		init: init,
		open: function () { setOpen(true); },
		close: function () { setOpen(false); },
		toggle: function () {
			var panel = getPanel();
			setOpen(!isOpen(panel));
		},
		getFeatureFlags: function () {
			return {
				forgeImportClearEnabled: readForgeImportClearEnabled()
			};
		}
	};

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', function () {
			window.CinterSettingsPanel.init();
		});
	} else {
		window.CinterSettingsPanel.init();
	}
})();
