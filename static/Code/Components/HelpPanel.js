(function () {
	if (window.CinterHelpPanel) return;

	var HELP_INDEX_URL = './help/index.json';
	var helpIndex = null;

	function getPanel() {
		return document.querySelector('[data-help-panel]');
	}

	function getSurface(panel) {
		return panel ? panel.querySelector('[data-help-panel-surface]') : null;
	}

	function getState(panel) {
		return panel ? panel.querySelector('[data-help-panel-state]') : null;
	}

	function getNav(panel) {
		return panel ? panel.querySelector('[data-help-panel-nav]') : null;
	}

	function getArticle(panel) {
		return panel ? panel.querySelector('[data-help-panel-article]') : null;
	}

	function isOpen(panel) {
		return !!(panel && !panel.hasAttribute('hidden'));
	}

	function getCurrentWorkspaceName() {
		if (!window.Cinter || !window.Cinter.gCurrentWorkspace) return 'all';
		return String(window.Cinter.gCurrentWorkspace || 'all').toLowerCase();
	}

	function setStateMessage(panel, message, hide) {
		var state = getState(panel);
		if (!state) return;
		if (hide) {
			state.setAttribute('hidden', '');
			return;
		}
		state.textContent = message;
		state.removeAttribute('hidden');
	}

	function clearNav(panel) {
		var nav = getNav(panel);
		if (!nav) return;
		nav.textContent = '';
	}

	function setActiveNav(panel, url) {
		var nav = getNav(panel);
		if (!nav) return;
		var items = nav.querySelectorAll('[data-help-nav-item][data-help-doc-url]');
		for (var i = 0; i < items.length; i++) {
			var item = items[i];
			if (item.getAttribute('data-help-doc-url') === url) {
				item.setAttribute('aria-current', 'page');
			} else {
				item.removeAttribute('aria-current');
			}
		}
	}

	function renderArticle(panel, html) {
		var article = getArticle(panel);
		if (!article) return;
		article.innerHTML = html;
		article.removeAttribute('hidden');
		setStateMessage(panel, '', true);
	}

	function filterItemsForWorkspace(items, workspace) {
		var filtered = [];
		for (var i = 0; i < items.length; i++) {
			var itemWorkspace = String(items[i].workspace || 'all').toLowerCase();
			if (itemWorkspace === 'all' || itemWorkspace === workspace) {
				filtered.push(items[i]);
			}
		}
		return filtered;
	}

	function loadIndex() {
		if (helpIndex) return Promise.resolve(helpIndex);
		return fetch(HELP_INDEX_URL, { method: 'GET', cache: 'no-store' }).then(function (response) {
			if (!response.ok) throw new Error('Help index unavailable.');
			return response.json();
		}).then(function (data) {
			helpIndex = data;
			return data;
		});
	}

	function loadDocument(panel, url) {
		if (!panel || !url) return;
		setStateMessage(panel, 'Loading help content…', false);
		var article = getArticle(panel);
		if (article) article.setAttribute('hidden', '');

		fetch(url, { method: 'GET', cache: 'no-store' }).then(function (response) {
			if (!response.ok) throw new Error('Help document unavailable.');
			return response.text();
		}).then(function (html) {
			renderArticle(panel, html);
			setActiveNav(panel, url);
		}).catch(function () {
			setStateMessage(panel, 'Help content is not available for this topic.', false);
		});
	}

	function renderNav(panel, items) {
		var nav = getNav(panel);
		if (!nav) return;
		clearNav(panel);

		if (!items || items.length === 0) {
			var empty = document.createElement('button');
			empty.type = 'button';
			empty.setAttribute('data-help-nav-item', '');
			empty.disabled = true;
			empty.textContent = 'No help topics for this workspace.';
			nav.appendChild(empty);
			return;
		}

		for (var i = 0; i < items.length; i++) {
			var item = items[i];
			var button = document.createElement('button');
			button.type = 'button';
			button.setAttribute('data-help-nav-item', '');
			button.setAttribute('data-help-doc-url', item.url);
			button.textContent = item.title || 'Untitled';
			nav.appendChild(button);
		}
	}

	function hydrateHelp(panel) {
		if (!panel) return;
		var workspace = getCurrentWorkspaceName();
		setStateMessage(panel, 'Loading topics…', false);

		loadIndex().then(function (index) {
			var allItems = (index && Array.isArray(index.items)) ? index.items : [];
			var filtered = filterItemsForWorkspace(allItems, workspace);
			renderNav(panel, filtered);

			if (!filtered.length) {
				setStateMessage(panel, 'No help topics for this workspace yet.', false);
				return;
			}
			loadDocument(panel, filtered[0].url);
		}).catch(function () {
			setStateMessage(panel, 'Help index is not available yet. Build the Hugo help content and try again.', false);
		});
	}

	function setOpen(open) {
		var panel = getPanel();
		if (!panel) return;

		if (open) {
			panel.removeAttribute('hidden');
			panel.setAttribute('aria-hidden', 'false');
			document.body.setAttribute('data-help-panel-open', 'true');

			if (window.CinterPopoverDropdown && typeof window.CinterPopoverDropdown.closeAll === 'function') {
				window.CinterPopoverDropdown.closeAll();
			}

			hydrateHelp(panel);

			var surface = getSurface(panel);
			if (surface && typeof surface.focus === 'function') {
				surface.setAttribute('tabindex', '-1');
				surface.focus();
			}
			return;
		}

		panel.setAttribute('hidden', '');
		panel.setAttribute('aria-hidden', 'true');
		document.body.removeAttribute('data-help-panel-open');
	}

	function handleDocumentClick(event) {
		var opener = event.target.closest('[data-action="open-help-panel"]');
		if (opener) {
			event.preventDefault();
			if (typeof window.playSound === 'function') window.playSound('Woom02b');
			setOpen(true);
			return;
		}

		var closer = event.target.closest('[data-action="close-help-panel"]');
		if (closer) {
			event.preventDefault();
			setOpen(false);
			return;
		}

		var navItem = event.target.closest('[data-help-nav-item][data-help-doc-url]');
		if (navItem) {
			event.preventDefault();
			var panel = getPanel();
			if (!panel) return;
			loadDocument(panel, navItem.getAttribute('data-help-doc-url'));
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
	}

	window.CinterHelpPanel = {
		init: init,
		open: function () { setOpen(true); },
		close: function () { setOpen(false); },
		toggle: function () {
			var panel = getPanel();
			setOpen(!isOpen(panel));
		},
		refresh: function () {
			var panel = getPanel();
			if (!panel) return;
			hydrateHelp(panel);
		}
	};

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', function () {
			window.CinterHelpPanel.init();
		});
	} else {
		window.CinterHelpPanel.init();
	}
})();
