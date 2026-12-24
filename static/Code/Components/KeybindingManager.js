(function () {
	if (window.CinterKeybindingManager) return;

	var DEFAULT_SEQUENCE_WINDOW_MS = 900;
	var DEFAULT_REPEAT_WINDOW_MS = 450;
	var INPUT_BUFFER_LIMIT = 12;

	var MANAGED_BINDINGS = [
		{ id: "global.workspace.position.1", title: "Switch to workspace 1", info: "Open the first workspace in the current switcher order.", input: { type: "stroke", keys: ["Ctrl+1"] }, scope: "Global", when: { notTextEntry: false }, command: "switch-workspace", workspaceOrderIndex: 0, editable: false, managed: true },
		{ id: "global.workspace.position.2", title: "Switch to workspace 2", info: "Open the second workspace in the current switcher order.", input: { type: "stroke", keys: ["Ctrl+2"] }, scope: "Global", when: { notTextEntry: false }, command: "switch-workspace", workspaceOrderIndex: 1, editable: false, managed: true },
		{ id: "global.workspace.position.3", title: "Switch to workspace 3", info: "Open the third workspace in the current switcher order.", input: { type: "stroke", keys: ["Ctrl+3"] }, scope: "Global", when: { notTextEntry: false }, command: "switch-workspace", workspaceOrderIndex: 2, editable: false, managed: true },
		{ id: "global.workspace.position.4", title: "Switch to workspace 4", info: "Open the fourth workspace in the current switcher order.", input: { type: "stroke", keys: ["Ctrl+4"] }, scope: "Global", when: { notTextEntry: false }, command: "switch-workspace", workspaceOrderIndex: 3, editable: false, managed: true },
		{ id: "global.workspace.position.5", title: "Switch to workspace 5", info: "Open the fifth workspace in the current switcher order.", input: { type: "stroke", keys: ["Ctrl+5"] }, scope: "Global", when: { notTextEntry: false }, command: "switch-workspace", workspaceOrderIndex: 4, editable: false, managed: true },
		{ id: "global.workspace.position.6", title: "Switch to workspace 6", info: "Open the sixth workspace in the current switcher order.", input: { type: "stroke", keys: ["Ctrl+6"] }, scope: "Global", when: { notTextEntry: false }, command: "switch-workspace", workspaceOrderIndex: 5, editable: false, managed: true },
		{ id: "global.workspace.position.7", title: "Switch to workspace 7", info: "Open the seventh workspace in the current switcher order.", input: { type: "stroke", keys: ["Ctrl+7"] }, scope: "Global", when: { notTextEntry: false }, command: "switch-workspace", workspaceOrderIndex: 6, editable: false, managed: true },
		{ id: "global.workspace.position.8", title: "Switch to workspace 8", info: "Open the eighth workspace in the current switcher order.", input: { type: "stroke", keys: ["Ctrl+8"] }, scope: "Global", when: { notTextEntry: false }, command: "switch-workspace", workspaceOrderIndex: 7, editable: false, managed: true },
		{ id: "global.workspace.position.9", title: "Switch to workspace 9", info: "Open the ninth workspace in the current switcher order.", input: { type: "stroke", keys: ["Ctrl+9"] }, scope: "Global", when: { notTextEntry: false }, command: "switch-workspace", workspaceOrderIndex: 8, editable: false, managed: true },
		{
			id: "global.settings.open",
			title: "Open Settings",
			info: "Open the Settings panel.",
			input: {
				type: "stroke",
				keys: ["Ctrl+,"]
			},
			scope: "Global",
			when: {
				notTextEntry: false
			},
			command: "open-settings",
			editable: false,
			managed: true
		},
		{
			id: "workspace.drawer.toggleLeft",
			title: "Toggle Left Drawer",
			info: "Open or close the active workspace left drawer.",
			input: {
				type: "stroke",
				keys: ["["]
			},
			scope: "Workspace",
			group: "Global",
			when: {
				notTextEntry: true
			},
			command: "toggle-left-drawer",
			requiresCommand: true,
			editable: false,
			managed: true
		},
		{
			id: "workspace.drawer.toggleRight",
			title: "Toggle Right Drawer",
			info: "Open or close the active workspace right drawer.",
			input: {
				type: "stroke",
				keys: ["]"]
			},
			scope: "Workspace",
			group: "Global",
			when: {
				notTextEntry: true
			},
			command: "toggle-right-drawer",
			requiresCommand: true,
			editable: false,
			managed: true
		}
	];

	var LEGACY_BINDINGS = [
		{
			id: "ifplayer.navigation.modes",
			title: "Switch IFPlayer view",
			info: "Existing IFPlayer mappings: F1 Graph, F2 Map, F3 Session, F4 Objaverse, F5 RPG, F6 Input.",
			displayKey: "F1–F6",
			group: "IFPlayer",
			scope: "IFPlayer",
			managed: false
		},
		{
			id: "ifplayer.navigation.map",
			title: "Navigate IFPlayer map",
			info: "Pan the active map or view with WASD or the arrow keys.",
			displayKey: "WASD/Arrows",
			group: "IFPlayer",
			scope: "IFPlayer",
			managed: false
		},
		{
			id: "ifplayer.navigation.panels",
			title: "Switch IFPlayer panels",
			info: "Switch the active panel with number keys 0–7; Shift+number switches a panel subtype where available.",
			displayKey: "0–7/Shift+0–9",
			group: "IFPlayer",
			scope: "IFPlayer",
			managed: false
		},
		{
			id: "ifplayer.map.layers",
			title: "Select IFPlayer map floor",
			info: "In Map view, Ctrl+1–9 isolates a floor and Ctrl+0 returns to 3D Chess.",
			displayKey: "Ctrl+1–9/Ctrl+0",
			group: "IFPlayer",
			scope: "IFPlayer Map",
			managed: false
		},
		{
			id: "ifplayer.map.zoom",
			title: "Zoom IFPlayer map",
			info: "In Map view, use + or - to zoom.",
			displayKey: "+/–",
			group: "IFPlayer",
			scope: "IFPlayer Map",
			managed: false
		},
		{
			id: "ifplayer.map.connections",
			title: "Toggle map connections",
			info: "In Map view, toggle connection lines with C.",
			displayKey: "C",
			group: "IFPlayer",
			scope: "IFPlayer Map",
			managed: false
		},
		{
			id: "ifplayer.ui.mode",
			title: "Toggle IFPlayer game mode",
			info: "Toggle IFPlayer game mode with Tab, or switch the UI theme with L.",
			displayKey: "Tab/L",
			group: "IFPlayer",
			scope: "IFPlayer",
			managed: false
		},
		{
			id: "ifplayer.reset",
			title: "Reset IFPlayer view",
			info: "Escape resets the active IFPlayer view; double-click resets the graph view.",
			displayKey: "Escape/Double-click",
			group: "IFPlayer",
			scope: "IFPlayer",
			managed: false
		},
		{
			id: "brewery.drawer.toggleLeft.local",
			title: "Toggle Left Drawer",
			info: "Existing Brewery-local handler. Host wrappers may intercept this chord.",
			input: {
				type: "stroke",
				keys: ["Command+["]
			},
			group: "Brewery",
			scope: "Brewery",
			managed: false
		},
		{
			id: "brewery.drawer.toggleRight.local",
			title: "Toggle Right Drawer",
			info: "Existing Brewery-local handler. Host wrappers may intercept this chord.",
			input: {
				type: "stroke",
				keys: ["Command+]"]
			},
			group: "Brewery",
			scope: "Brewery",
			managed: false
		},
		{
			id: "forge.automationCsv.local",
			title: "Load Automation CSV",
			info: "Existing Forge-local automation shortcut.",
			input: {
				type: "stroke",
				keys: ["Ctrl+B"]
			},
			group: "Forge",
			scope: "Forge",
			managed: false
		},
		{
			id: "forge.generate.local",
			title: "Submit Generate Form",
			info: "Existing Forge workspace event shortcut.",
			displayKey: "Command/Ctrl+Enter",
			group: "Forge",
			scope: "Forge",
			managed: false
		},
		{
			id: "cinter.send.local",
			title: "Send Message",
			info: "Existing Cinter input shortcut. Shift+Enter inserts a newline.",
			input: {
				type: "stroke",
				keys: ["Enter"]
			},
			group: "Cinter",
			scope: "Cinter input",
			managed: false
		},
		{
			id: "research.send.local",
			title: "Send Message",
			info: "Existing Research input shortcut. Shift+Enter inserts a newline.",
			input: {
				type: "stroke",
				keys: ["Enter"]
			},
			group: "Research",
			scope: "Research input",
			managed: false
		},
		{
			id: "settings.close.local",
			title: "Close Settings",
			info: "Existing Settings panel shortcut.",
			input: {
				type: "stroke",
				keys: ["Escape"]
			},
			group: "Settings",
			scope: "Settings",
			managed: false
		},
		{
			id: "host.quit.native",
			title: "Quit Application",
			info: "Native host behavior; not handled by the web keybinding manager.",
			input: {
				type: "stroke",
				keys: ["Command+Q"]
			},
			group: "Global",
			scope: "Application",
			managed: false
		}
	];

	var initialized = false;
	var suspended = false;
	var inputBuffer = [];
	var heldKeys = {};
	var pendingRepeat = null;
	var registeredBindings = [];

	function getCinter() {
		return window.Cinter || window.gCinter || null;
	}

	function getActiveWorkspaceName() {
		var cinter = getCinter();
		return cinter ? (cinter.gCurrentWorkspace || cinter.gCurrentWorkspaceName || "") : "";
	}

	function getActiveWorkspace() {
		var cinter = getCinter();
		var name = getActiveWorkspaceName();
		if (!cinter || !name || !cinter.gWorkspaces) return null;
		return cinter.gWorkspaces[name] || null;
	}

	function isTextEntryTarget(event) {
		var el = event && event.target;
		if (!el) return false;

		var tag = String(el.tagName || "").toLowerCase();
		if (tag === "textarea" || tag === "select") return true;

		if (tag === "input") {
			var type = String(el.getAttribute("type") || "text").toLowerCase();
			return !/^(button|submit|reset|checkbox|radio|range|color|file|hidden)$/i.test(type);
		}

		if (el.isContentEditable) return true;
		if (el.closest && el.closest('[contenteditable="true"], [role="textbox"]')) return true;

		return false;
	}

	function normalizeLetter(value) {
		if (/^[a-z]$/i.test(value)) return value.toUpperCase();
		return value;
	}

	function normalizeKeyName(value) {
		var key = String(value || "").trim();
		var lower = key.toLowerCase();

		if (lower === "mod" || lower === "modifier") return "Mod";
		if (lower === "cmd" || lower === "command" || lower === "meta") return "Command";
		if (lower === "control" || lower === "ctrl") return "Ctrl";
		if (lower === "option" || lower === "alt") return "Alt";
		if (lower === "shift") return "Shift";
		if (lower === "escape" || lower === "esc") return "Escape";
		if (lower === "return") return "Enter";
		if (lower === "space" || key === " ") return "Space";
		if (lower === "arrowup") return "ArrowUp";
		if (lower === "arrowdown") return "ArrowDown";
		if (lower === "arrowleft") return "ArrowLeft";
		if (lower === "arrowright") return "ArrowRight";
		if (lower === "bracketleft") return "[";
		if (lower === "bracketright") return "]";

		return normalizeLetter(key);
	}

	function isMacPlatform() {
		try {
			if (navigator.userAgentData && String(navigator.userAgentData.platform || "").toLowerCase().indexOf("mac") >= 0) return true;
			if (String(navigator.platform || "").toLowerCase().indexOf("mac") >= 0) return true;
		} catch (_) { }
		return false;
	}

	function platformModKey() {
		return isMacPlatform() ? "Command" : "Ctrl";
	}

	function normalizeStrokeToken(value) {
		var parts = String(value || "").split("+");
		var modifiers = {
			Command: false,
			Ctrl: false,
			Alt: false,
			Shift: false
		};
		var key = "";

		for (var i = 0; i < parts.length; i++) {
			var part = normalizeKeyName(parts[i]);
			if (part === "Mod") part = platformModKey();
			if (Object.prototype.hasOwnProperty.call(modifiers, part)) {
				modifiers[part] = true;
				continue;
			}
			key = part;
		}

		return formatStroke(modifiers, key);
	}

	function strokeFromEvent(event) {
		if (!event) return null;

		var key = normalizeKeyName(event.key || event.code);
		if (!key || key === "Command" || key === "Ctrl" || key === "Alt" || key === "Shift") return null;

		return {
			key: key,
			token: formatStroke({
				Command: event.metaKey === true,
				Ctrl: event.ctrlKey === true,
				Alt: event.altKey === true,
				Shift: event.shiftKey === true
			}, key),
			time: Date.now(),
			event: event
		};
	}

	function formatStroke(modifiers, key) {
		var parts = [];
		if (modifiers.Command) parts.push("Command");
		if (modifiers.Ctrl) parts.push("Ctrl");
		if (modifiers.Alt) parts.push("Alt");
		if (modifiers.Shift) parts.push("Shift");
		if (key) parts.push(normalizeKeyName(key));
		return parts.join("+");
	}

	function formatInput(input, fallback) {
		if (!input) return fallback || "";

		if (input.type === "sequence") {
			return displayInputKeys(input).join(" ");
		}

		if (input.type === "repeat") {
			var key = displayStrokeToken(input.key || "");
			var count = input.count || 2;
			var keys = [];
			for (var i = 0; i < count; i++) {
				keys.push(key);
			}
			return keys.join(" ");
		}

		if (input.type === "hold") {
			return "Hold " + displayStrokeToken(input.key || "");
		}

		return displayInputKeys(input).join(" / ");
	}

	function normalizeInputKeys(input) {
		var source = input && Array.isArray(input.keys) ? input.keys : [];
		var keys = [];
		for (var i = 0; i < source.length; i++) {
			keys.push(normalizeStrokeToken(source[i]));
		}
		return keys;
	}

	function displayStrokeToken(value) {
		var raw = String(value || "");
		if (!/\bmod\b/i.test(raw)) return normalizeStrokeToken(raw);

		var commandToken = normalizeStrokeToken(raw.replace(/\bMod\b/gi, "Command"));
		var ctrlToken = normalizeStrokeToken(raw.replace(/\bMod\b/gi, "Ctrl"));
		var commandParts = commandToken.split("+");
		var ctrlParts = ctrlToken.split("+");
		if (commandParts.length && ctrlParts.length && commandParts[commandParts.length - 1] === ctrlParts[ctrlParts.length - 1]) {
			commandParts[0] = "Command/Ctrl";
			return commandParts.join("+");
		}
		return commandToken + " / " + ctrlToken;
	}

	function displayInputKeys(input) {
		var source = input && Array.isArray(input.keys) ? input.keys : [];
		var keys = [];
		for (var i = 0; i < source.length; i++) {
			keys.push(displayStrokeToken(source[i]));
		}
		return keys;
	}

	function strokeTokenOptions(value) {
		var raw = String(value || "");
		if (!/\bmod\b/i.test(raw)) return [normalizeStrokeToken(raw)];
		return [
			normalizeStrokeToken(raw.replace(/\bMod\b/gi, "Command")),
			normalizeStrokeToken(raw.replace(/\bMod\b/gi, "Ctrl"))
		];
	}

	function inputKeyOptions(input) {
		var source = input && Array.isArray(input.keys) ? input.keys : [];
		var options = [];
		for (var i = 0; i < source.length; i++) {
			options.push(strokeTokenOptions(source[i]));
		}
		return options;
	}

	function tokenMatchesOptions(token, options) {
		for (var i = 0; i < options.length; i++) {
			if (options[i] === token) return true;
		}
		return false;
	}

	function tokenOptionsIntersect(a, b) {
		for (var i = 0; i < a.length; i++) {
			for (var j = 0; j < b.length; j++) {
				if (a[i] === b[j]) return true;
			}
		}
		return false;
	}

	function getActiveCardType(target) {
		var el = target && target.closest ? target.closest("[data-card-type]") : null;
		if (!el) el = document.querySelector("[data-card-type]");
		return el ? String(el.getAttribute("data-card-type") || "") : "";
	}

	function whenMatches(binding, event) {
		var when = binding && binding.when ? binding.when : {};
		var target = event ? event.target : null;

		if (when.notTextEntry !== false && isTextEntryTarget(event)) return false;
		if (when.workspace && String(when.workspace) !== getActiveWorkspaceName()) return false;
		if (when.cardType && String(when.cardType) !== getActiveCardType(target)) return false;
		if (when.focusWithin && (!target || !target.closest || !target.closest(when.focusWithin))) return false;

		return true;
	}

	function bindingInput(binding) {
		return binding && binding.input ? binding.input : null;
	}

	function managedBindings() {
		return MANAGED_BINDINGS.concat(registeredBindings);
	}

	function strokeMatches(binding, stroke) {
		var input = bindingInput(binding);
		if (!input || input.type !== "stroke" || !stroke) return false;

		var keys = inputKeyOptions(input);
		for (var i = 0; i < keys.length; i++) {
			if (tokenMatchesOptions(stroke.token, keys[i])) return true;
		}

		return false;
	}

	function sequenceMatches(binding) {
		var input = bindingInput(binding);
		if (!input || input.type !== "sequence") return false;

		var keys = inputKeyOptions(input);
		var windowMs = input.withinMs || DEFAULT_SEQUENCE_WINDOW_MS;
		return bufferEndsWith(keys, windowMs);
	}

	function repeatMatches(binding) {
		var input = bindingInput(binding);
		if (!input || input.type !== "repeat") return false;

		var count = input.count || 2;
		var keys = [];
		var key = strokeTokenOptions(input.key || "");
		for (var i = 0; i < count; i++) {
			keys.push(key);
		}

		return bufferEndsWith(keys, input.withinMs || DEFAULT_REPEAT_WINDOW_MS);
	}

	function holdMatches(binding, stroke) {
		var input = bindingInput(binding);
		if (!input || input.type !== "hold" || !stroke) return false;
		return tokenMatchesOptions(stroke.token, strokeTokenOptions(input.key || ""));
	}

	function bufferEndsWith(keys, windowMs) {
		if (!keys.length || inputBuffer.length < keys.length) return false;

		var offset = inputBuffer.length - keys.length;
		var first = inputBuffer[offset];
		var last = inputBuffer[inputBuffer.length - 1];
		if (!first || !last || (last.time - first.time) > windowMs) return false;

		for (var i = 0; i < keys.length; i++) {
			if (!tokenMatchesOptions(inputBuffer[offset + i].token, keys[i])) return false;
		}

		return true;
	}

	function bufferIsPrefix(keys, windowMs) {
		var prefixLength = Math.min(inputBuffer.length, keys.length - 1);
		if (!keys.length || prefixLength <= 0) return false;

		var start = inputBuffer.length - prefixLength;
		var first = inputBuffer[start];
		var last = inputBuffer[inputBuffer.length - 1];
		if (!first || !last || (last.time - first.time) > windowMs) return false;

		for (var i = 0; i < prefixLength; i++) {
			if (!tokenMatchesOptions(inputBuffer[start + i].token, keys[i])) return false;
		}

		return true;
	}

	function sequencePrefixMatches(binding) {
		var input = bindingInput(binding);
		if (!input || input.type !== "sequence") return false;
		return bufferIsPrefix(inputKeyOptions(input), input.withinMs || DEFAULT_SEQUENCE_WINDOW_MS);
	}

	function repeatPrefixMatches(binding) {
		var input = bindingInput(binding);
		if (!input || input.type !== "repeat") return false;

		var count = input.count || 2;
		if (!count || !inputBuffer.length) return false;

		var key = strokeTokenOptions(input.key || "");
		var windowMs = input.withinMs || DEFAULT_REPEAT_WINDOW_MS;
		var start = inputBuffer.length - 1;
		while (start > 0 && tokenMatchesOptions(inputBuffer[start - 1].token, key)) {
			start--;
		}

		var currentCount = inputBuffer.length - start;
		if (currentCount <= 0 || currentCount >= count) return false;

		var first = inputBuffer[start];
		var last = inputBuffer[inputBuffer.length - 1];
		if (!first || !last || (last.time - first.time) > windowMs) return false;

		for (var i = start; i < inputBuffer.length; i++) {
			if (!tokenMatchesOptions(inputBuffer[i].token, key)) return false;
		}

		return true;
	}

	function hasLongerRepeatCandidate(binding, event) {
		var input = bindingInput(binding);
		if (!input || input.type !== "repeat") return false;

		var key = strokeTokenOptions(input.key || "");
		var count = input.count || 2;

		var bindings = managedBindings();
		for (var i = 0; i < bindings.length; i++) {
			var other = bindings[i];
			var otherInput = bindingInput(other);
			if (!otherInput || otherInput.type !== "repeat") continue;
			if ((otherInput.count || 2) <= count) continue;
			if (!tokenOptionsIntersect(strokeTokenOptions(otherInput.key || ""), key)) continue;
			if (!whenMatches(other, event)) continue;
			if (!activeWorkspaceCanHandle(other)) continue;
			if (repeatPrefixMatches(other)) return true;
		}

		return false;
	}

	function activeWorkspaceCanHandle(binding) {
		if (!binding || !binding.requiresCommand) return true;

		var workspace = getActiveWorkspace();
		if (!workspace) return false;

		if (typeof workspace.CanHandleCommand === "function") {
			try {
				if (workspace.CanHandleCommand(binding.command) === true) return true;
			} catch (_) { }
		}

		if (typeof workspace.GetKeybindingContext === "function") {
			try {
				var context = workspace.GetKeybindingContext() || {};
				var commands = Array.isArray(context.commands) ? context.commands : [];
				for (var i = 0; i < commands.length; i++) {
					if (String(commands[i] || "") === binding.command) return true;
				}
			} catch (_) { }
		}

		return false;
	}

	function commandDictFor(binding, stroke, phase) {
		var targetWorkspace = binding.targetWorkspace || "";
		if (typeof binding.workspaceOrderIndex === "number") {
			targetWorkspace = workspaceShortcutTarget(binding.workspaceOrderIndex);
		}
		return {
			name: binding.command,
			action: binding.command,
			value: binding.command,
			source: "keybinding",
			keybindingId: binding.id,
			key: stroke ? stroke.token : formatInput(binding.input),
			input: binding.input || null,
			targetWorkspace: targetWorkspace,
			phase: phase || "trigger"
		};
	}

	function workspaceShortcutTarget(index) {
		var switcher = window.CinterContextualWorkspaceSwitcher;
		if (!switcher || typeof switcher.names !== "function") return "";
		var names = switcher.view === "order" && Array.isArray(switcher.orderDraft)
			? switcher.orderDraft
			: switcher.names();
		return Array.isArray(names) ? (names[index] || "") : "";
	}

	function workspaceDisplayName(name) {
		var switcher = window.CinterContextualWorkspaceSwitcher;
		return switcher && typeof switcher.displayName === "function" ? switcher.displayName(name) : name;
	}

	function dispatchBinding(binding, event, stroke, phase) {
		var cinter = getCinter();
		if (!cinter || typeof cinter.HandleCommand !== "function") return false;
		return cinter.HandleCommand(commandDictFor(binding, stroke, phase), event);
	}

	function candidateScore(binding) {
		var input = bindingInput(binding);
		if (!input) return 0;
		if (input.type === "hold") return 4000;
		if (input.type === "sequence") return 3000 + normalizeInputKeys(input).length;
		if (input.type === "repeat") return 2000 + (input.count || 2);
		return 1000;
	}

	function findBestMatch(stroke, event) {
		var best = null;
		var bestScore = -1;

		var bindings = managedBindings();
		for (var i = 0; i < bindings.length; i++) {
			var binding = bindings[i];
			if (typeof binding.workspaceOrderIndex === "number" && !workspaceShortcutTarget(binding.workspaceOrderIndex)) continue;
			if (!whenMatches(binding, event)) continue;
			if (!activeWorkspaceCanHandle(binding)) continue;

			var input = bindingInput(binding);
			var matches = strokeMatches(binding, stroke) || sequenceMatches(binding) || repeatMatches(binding) || holdMatches(binding, stroke);
			if (!input || !matches) continue;

			var score = candidateScore(binding);
			if (score > bestScore) {
				best = binding;
				bestScore = score;
			}
		}

		return best;
	}

	function hasPendingInput(event) {
		var bindings = managedBindings();
		for (var i = 0; i < bindings.length; i++) {
			var binding = bindings[i];
			if (!whenMatches(binding, event)) continue;
			if (!activeWorkspaceCanHandle(binding)) continue;
			if (sequencePrefixMatches(binding)) return true;
			if (repeatPrefixMatches(binding)) return true;
		}
		return false;
	}

	function hasReservedInput(stroke, event) {
		var bindings = managedBindings();
		for (var i = 0; i < bindings.length; i++) {
			var binding = bindings[i];
			if (!whenMatches(binding, event)) continue;
			if (strokeMatches(binding, stroke)) return true;
			if (sequenceMatches(binding)) return true;
			if (repeatMatches(binding)) return true;
			if (holdMatches(binding, stroke)) return true;
			if (sequencePrefixMatches(binding)) return true;
			if (repeatPrefixMatches(binding)) return true;
		}
		return false;
	}

	function pushStroke(stroke) {
		inputBuffer.push(stroke);
		if (inputBuffer.length > INPUT_BUFFER_LIMIT) {
			inputBuffer.splice(0, inputBuffer.length - INPUT_BUFFER_LIMIT);
		}
	}

	function clearPendingRepeat() {
		if (!pendingRepeat) return;
		window.clearTimeout(pendingRepeat.timer);
		pendingRepeat = null;
	}

	function queueRepeatBinding(binding, event, stroke) {
		var input = bindingInput(binding);
		var windowMs = input && input.withinMs ? input.withinMs : DEFAULT_REPEAT_WINDOW_MS;

		clearPendingRepeat();
		pendingRepeat = {
			timer: window.setTimeout(function () {
				var queued = pendingRepeat;
				pendingRepeat = null;
				if (!queued) return;
				dispatchBinding(queued.binding, queued.event, queued.stroke, "trigger");
			}, windowMs + 25),
			binding: binding,
			event: event,
			stroke: stroke
		};
	}

	function resetBufferLater() {
		window.setTimeout(function () {
			var now = Date.now();
			for (var i = inputBuffer.length - 1; i >= 0; i--) {
				if ((now - inputBuffer[i].time) <= DEFAULT_SEQUENCE_WINDOW_MS) continue;
				inputBuffer.splice(0, i + 1);
				return;
			}
		}, DEFAULT_SEQUENCE_WINDOW_MS + 25);
	}

	function handleKeydown(event) {
		if (!event || event.defaultPrevented) return;

		var stroke = strokeFromEvent(event);
		if (!stroke) return;

		clearPendingRepeat();
		pushStroke(stroke);
		resetBufferLater();

		var binding = findBestMatch(stroke, event);
		if (!binding) {
			if (hasPendingInput(event) || hasReservedInput(stroke, event)) {
				try { event.preventDefault(); } catch (_) { }
			}
			return;
		}

		var input = bindingInput(binding);
		if (input && input.type === "repeat" && hasLongerRepeatCandidate(binding, event)) {
			try { event.preventDefault(); } catch (_) { }
			queueRepeatBinding(binding, event, stroke);
			return;
		}

		var phase = input && input.type === "hold" ? "start" : "trigger";
		if (input && input.type === "hold" && heldKeys[stroke.token]) {
			try { event.preventDefault(); } catch (_) { }
			return;
		}
		if (input && input.type === "hold") heldKeys[stroke.token] = binding.id;

		try { event.preventDefault(); } catch (_) { }
		dispatchBinding(binding, event, stroke, phase);
	}

	function handleKeyup(event) {
		if (!event || event.defaultPrevented) return;

		var stroke = strokeFromEvent(event);
		if (!stroke || !heldKeys[stroke.token]) return;

		var bindings = managedBindings();
		for (var i = 0; i < bindings.length; i++) {
			var binding = bindings[i];
			if (binding.id !== heldKeys[stroke.token]) continue;
			delete heldKeys[stroke.token];
			dispatchBinding(binding, event, stroke, "end");
			return;
		}

		delete heldKeys[stroke.token];
	}

	function cloneBinding(binding, category) {
		var copy = {};
		for (var key in binding) {
			if (Object.prototype.hasOwnProperty.call(binding, key)) {
				copy[key] = binding[key];
			}
		}
		copy.category = category;
		copy.editable = copy.editable === true;
		copy.readOnly = true;
		copy.displayKey = copy.displayKey || formatInput(copy.input, copy.key);
		return copy;
	}

	function registerBindings(bindings, owner) {
		var source = Array.isArray(bindings) ? bindings : [bindings];
		var ids = [];

		for (var i = 0; i < source.length; i++) {
			var binding = source[i];
			if (!binding || !binding.id || !binding.input || !binding.command) continue;

			var copy = cloneBinding(binding, "Registered");
			copy.owner = owner || copy.owner || "";
			copy.managed = true;
			copy.editable = copy.editable === true;

			unregisterBindings(copy.id);
			registeredBindings.push(copy);
			ids.push(copy.id);
		}

		return ids;
	}

	function unregisterBindings(ownerOrId) {
		if (!ownerOrId) return 0;

		var removed = 0;
		for (var i = registeredBindings.length - 1; i >= 0; i--) {
			var binding = registeredBindings[i];
			if (binding.id !== ownerOrId && binding.owner !== ownerOrId) continue;
			registeredBindings.splice(i, 1);
			removed++;
		}

		return removed;
	}

	function getShortcutRows() {
		var rows = [];
		var i;

		for (i = 0; i < MANAGED_BINDINGS.length; i++) {
			var managed = MANAGED_BINDINGS[i];
			var row = cloneBinding(managed, "Managed");
			if (typeof managed.workspaceOrderIndex === "number") {
				var workspaceName = workspaceShortcutTarget(managed.workspaceOrderIndex);
				if (!workspaceName) continue;
				var displayName = workspaceDisplayName(workspaceName);
				row.title = "Switch to " + displayName;
				row.info = "Open the " + displayName + " workspace at position " + (managed.workspaceOrderIndex + 1) + " in the switcher order.";
				row.targetWorkspace = workspaceName;
			}
			rows.push(row);
		}
		for (i = 0; i < registeredBindings.length; i++) {
			rows.push(cloneBinding(registeredBindings[i], "Registered"));
		}
		for (i = 0; i < LEGACY_BINDINGS.length; i++) {
			rows.push(cloneBinding(LEGACY_BINDINGS[i], "Existing"));
		}

		return rows;
	}

	function attachListeners() {
		document.addEventListener("keydown", handleKeydown, true);
		document.addEventListener("keyup", handleKeyup, true);
	}

	function detachListeners() {
		document.removeEventListener("keydown", handleKeydown, true);
		document.removeEventListener("keyup", handleKeyup, true);
	}

	function clearInputState() {
		clearPendingRepeat();
		inputBuffer.length = 0;
		heldKeys = {};
	}

	function suspend() {
		if (!initialized || suspended) return;
		detachListeners();
		clearInputState();
		suspended = true;
	}

	function resume() {
		if (!initialized || !suspended) return;
		clearInputState();
		attachListeners();
		suspended = false;
	}

	function init() {
		if (initialized) return;
		initialized = true;
		attachListeners();
	}

	window.CinterKeybindingManager = {
		init: init,
		suspend: suspend,
		resume: resume,
		register: registerBindings,
		unregister: unregisterBindings,
		getShortcutRows: getShortcutRows,
		formatInput: formatInput,
		platformModKey: platformModKey,
		isTextEntryTarget: isTextEntryTarget
	};

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", function () {
			window.CinterKeybindingManager.init();
		});
	} else {
		window.CinterKeybindingManager.init();
	}
})();
