(function () {
	if (window.CinterFeatureManager) return;

	/*
	Feature Manager storage keys and default context values.
	*/
	var STORAGE_KEY = 'Cinter.FeatureManager.v1';
	var ACTIVE_STORAGE_KEY = 'Cinter.FeatureManager.Enabled';
	var DEFAULT_SESSION_ID = 'default';
	var DEFAULT_USER_ID = 'default';
	var DEFAULT_WORKSPACE = 'global';

	/**
	 * @typedef {Object} FeatureFlagMetadata
	 * @property {string} owner
	 * @property {string} description
	 * @property {string} createdDate
	 * @property {string} removeByDate
	 */

	/**
	 * @typedef {Object} FeatureFlagDefinition
	 * @property {string} key
	 * @property {boolean} defaultValue
	 * @property {{[workspaceName: string]: boolean}=} workspaceDefaults
	 * @property {string[]=} scopes
	 * @property {FeatureFlagMetadata} metadata
	 */

	/*
	Registry of known feature flags.
	*/
	/** @type {{[flagKey: string]: FeatureFlagDefinition}} */
	var FLAG_REGISTRY = Object.freeze({
		'forge.importClear': {
			key: 'forge.importClear',
			defaultValue: false,
			workspaceDefaults: {
				Forge: false
			},
			scopes: ['global', 'workspace', 'user', 'session'],
			metadata: {
				owner: 'Forge Workspace',
				description: 'Enable clear/remove control for imported Forge JPEG control cards.',
				createdDate: '2026-04-20',
				removeByDate: '2026-12-31'
			}
		}
	});

	function getDefaultOverrides() {
		return {
			version: 1,
			global: {},
			workspace: {},
			user: {}
		};
	}

	function cloneJSON(value) {
		try {
			return JSON.parse(JSON.stringify(value));
		} catch (_) {
			return null;
		}
	}

	function normalizeBoolean(value, fallback) {
		if (value === true || value === false) return value;
		if (typeof value === 'string') {
			var raw = value.toLowerCase();
			if (raw === 'true' || raw === '1' || raw === 'on') return true;
			if (raw === 'false' || raw === '0' || raw === 'off') return false;
		}
		return fallback === true;
	}

	function readPersistedOverrides() {
		try {
			var raw = window.localStorage.getItem(STORAGE_KEY);
			if (!raw) return getDefaultOverrides();
			var parsed = JSON.parse(raw);
			if (!parsed || typeof parsed !== 'object') return getDefaultOverrides();
			return {
				version: 1,
				global: parsed.global && typeof parsed.global === 'object' ? parsed.global : {},
				workspace: parsed.workspace && typeof parsed.workspace === 'object' ? parsed.workspace : {},
				user: parsed.user && typeof parsed.user === 'object' ? parsed.user : {}
			};
		} catch (_) {
			return getDefaultOverrides();
		}
	}

	function writePersistedOverrides(overrides) {
		try {
			window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
		} catch (_) { }
	}

	function getCurrentWorkspace(context) {
		if (context && context.workspace) return String(context.workspace);
		try {
			if (window.Cinter && window.Cinter.gCurrentWorkspace) return String(window.Cinter.gCurrentWorkspace);
		} catch (_) { }
		return DEFAULT_WORKSPACE;
	}

	function getCurrentUserId(context) {
		if (context && context.userId) return String(context.userId);
		try {
			if (window.Cinter && window.Cinter.gSteamUser) return String(window.Cinter.gSteamUser);
		} catch (_) { }
		return DEFAULT_USER_ID;
	}

	function getCurrentSessionId(context) {
		if (context && context.sessionId) return String(context.sessionId);
		return DEFAULT_SESSION_ID;
	}

	function getFlagDefinition(flagKey) {
		return FLAG_REGISTRY[flagKey] || null;
	}

	function readActiveState() {
		try {
			var raw = window.localStorage.getItem(ACTIVE_STORAGE_KEY);
			if (raw === null || raw === undefined || raw === '') return true;
			raw = String(raw).toLowerCase();
			return !(raw === '0' || raw === 'false' || raw === 'off');
		} catch (_) {
			return true;
		}
	}

	function writeActiveState(next) {
		try {
			window.localStorage.setItem(ACTIVE_STORAGE_KEY, next ? 'true' : 'false');
		} catch (_) { }
	}

	var persistedOverrides = readPersistedOverrides();
	var sessionOverrides = {};
	var subscribers = [];
	var managerActive = readActiveState();

	/*
	Base evaluation path used for default fallback and manager-disabled mode.
	*/
	function evaluateBaseFlag(definition, flagKey, context) {
		var workspace = getCurrentWorkspace(context);
		if (definition.workspaceDefaults && Object.prototype.hasOwnProperty.call(definition.workspaceDefaults, workspace)) {
			return { flagKey: flagKey, enabled: !!definition.workspaceDefaults[workspace], source: 'workspace-default', scope: 'workspace' };
		}
		return { flagKey: flagKey, enabled: !!definition.defaultValue, source: 'default', scope: 'global' };
	}

	function evaluateFlag(flagKey, context) {
		var definition = getFlagDefinition(flagKey);
		if (!definition) {
			return {
				flagKey: flagKey,
				enabled: false,
				source: 'unknown'
			};
		}

		if (!managerActive) {
			var baseResult = evaluateBaseFlag(definition, flagKey, context);
			baseResult.source = 'manager-disabled';
			return baseResult;
		}

		var workspace = getCurrentWorkspace(context);
		var userId = getCurrentUserId(context);
		var sessionId = getCurrentSessionId(context);

		var sessionMap = sessionOverrides[sessionId] || {};
		if (Object.prototype.hasOwnProperty.call(sessionMap, flagKey)) {
			return { flagKey: flagKey, enabled: !!sessionMap[flagKey], source: 'session', scope: 'session' };
		}

		var userMap = persistedOverrides.user[userId] || {};
		if (Object.prototype.hasOwnProperty.call(userMap, flagKey)) {
			return { flagKey: flagKey, enabled: !!userMap[flagKey], source: 'user', scope: 'user' };
		}

		var workspaceMap = persistedOverrides.workspace[workspace] || {};
		if (Object.prototype.hasOwnProperty.call(workspaceMap, flagKey)) {
			return { flagKey: flagKey, enabled: !!workspaceMap[flagKey], source: 'workspace', scope: 'workspace' };
		}

		if (Object.prototype.hasOwnProperty.call(persistedOverrides.global, flagKey)) {
			return { flagKey: flagKey, enabled: !!persistedOverrides.global[flagKey], source: 'global', scope: 'global' };
		}

		return evaluateBaseFlag(definition, flagKey, context);
	}

	/*
	Emit to local subscribers and DOM listeners.
	*/
	function emitFlagChange(detail) {
		for (var i = 0; i < subscribers.length; i++) {
			try { subscribers[i](detail); } catch (_) { }
		}
		try {
			document.dispatchEvent(new CustomEvent('feature:flag-changed', { detail: detail }));
		} catch (_) { }
	}

	function setOverride(flagKey, enabled, options) {
		var definition = getFlagDefinition(flagKey);
		if (!definition) return false;
		if (!managerActive) return false;

		var opts = options || {};
		var scope = opts.scope || 'user';
		var normalizedEnabled = normalizeBoolean(enabled, false);
		var persist = opts.persist !== false && scope !== 'session';

		if (scope === 'session') {
			var sessionId = getCurrentSessionId(opts);
			if (!sessionOverrides[sessionId]) sessionOverrides[sessionId] = {};
			sessionOverrides[sessionId][flagKey] = normalizedEnabled;
		} else if (scope === 'user') {
			var userId = getCurrentUserId(opts);
			if (!persistedOverrides.user[userId]) persistedOverrides.user[userId] = {};
			persistedOverrides.user[userId][flagKey] = normalizedEnabled;
		} else if (scope === 'workspace') {
			var workspace = getCurrentWorkspace(opts);
			if (!persistedOverrides.workspace[workspace]) persistedOverrides.workspace[workspace] = {};
			persistedOverrides.workspace[workspace][flagKey] = normalizedEnabled;
		} else {
			persistedOverrides.global[flagKey] = normalizedEnabled;
		}

		if (persist) {
			writePersistedOverrides(persistedOverrides);
		}

		var evaluation = evaluateFlag(flagKey, opts);
		emitFlagChange({
			flagKey: flagKey,
			enabled: evaluation.enabled,
			source: evaluation.source,
			scope: scope,
			context: {
				workspace: getCurrentWorkspace(opts),
				userId: getCurrentUserId(opts),
				sessionId: getCurrentSessionId(opts)
			}
		});
		return true;
	}

	function clearOverride(flagKey, options) {
		var definition = getFlagDefinition(flagKey);
		if (!definition) return false;
		if (!managerActive) return false;
		var opts = options || {};
		var scope = opts.scope || 'user';

		if (scope === 'session') {
			var sessionId = getCurrentSessionId(opts);
			if (sessionOverrides[sessionId]) delete sessionOverrides[sessionId][flagKey];
		} else if (scope === 'user') {
			var userId = getCurrentUserId(opts);
			if (persistedOverrides.user[userId]) delete persistedOverrides.user[userId][flagKey];
			writePersistedOverrides(persistedOverrides);
		} else if (scope === 'workspace') {
			var workspace = getCurrentWorkspace(opts);
			if (persistedOverrides.workspace[workspace]) delete persistedOverrides.workspace[workspace][flagKey];
			writePersistedOverrides(persistedOverrides);
		} else {
			delete persistedOverrides.global[flagKey];
			writePersistedOverrides(persistedOverrides);
		}

		var evaluation = evaluateFlag(flagKey, opts);
		emitFlagChange({
			flagKey: flagKey,
			enabled: evaluation.enabled,
			source: evaluation.source,
			scope: scope,
			cleared: true,
			context: {
				workspace: getCurrentWorkspace(opts),
				userId: getCurrentUserId(opts),
				sessionId: getCurrentSessionId(opts)
			}
		});
		return true;
	}

	function onFlagChanged(callback) {
		if (typeof callback !== 'function') return function () { };
		subscribers.push(callback);
		return function unsubscribe() {
			var idx = subscribers.indexOf(callback);
			if (idx >= 0) subscribers.splice(idx, 1);
		};
	}

	window.CinterFeatureManager = {
		getRegistry: function () { return cloneJSON(FLAG_REGISTRY) || {}; },
		getFlagDefinition: function (flagKey) { return cloneJSON(getFlagDefinition(flagKey)); },
		isActive: function () { return managerActive; },
		setActive: function (next) {
			managerActive = next !== false;
			writeActiveState(managerActive);
			try {
				document.dispatchEvent(new CustomEvent('feature:manager-state-changed', {
					detail: { active: managerActive }
				}));
			} catch (_) { }
			return managerActive;
		},
		isEnabled: function (flagKey, context) { return evaluateFlag(flagKey, context).enabled; },
		getEvaluation: function (flagKey, context) { return evaluateFlag(flagKey, context); },
		setOverride: setOverride,
		clearOverride: clearOverride,
		onFlagChanged: onFlagChanged
	};

	/*
	Optional compatibility helper during migration.
	*/
	window.CinterFeatureFlags = window.CinterFeatureFlags || {};
	window.CinterFeatureFlags.isForgeImportClearEnabled = function () {
		return window.CinterFeatureManager.isEnabled('forge.importClear', { workspace: 'Forge' });
	};
})();
