(function () {
	if (window.CinterContextualMenuManager) return;

	var initialized = false;
	var providers = [];

	function register(provider, owner) {
		if (!provider) return false;

		providers.push({
			owner: owner || "",
			provider: provider
		});
		return true;
	}

	function unregister(ownerOrProvider) {
		if (!ownerOrProvider) return 0;

		var removed = 0;
		for (var i = providers.length - 1; i >= 0; i--) {
			var entry = providers[i];
			if (entry.owner !== ownerOrProvider && entry.provider !== ownerOrProvider) continue;
			providers.splice(i, 1);
			removed++;
		}

		return removed;
	}

	function getProviders() {
		return providers.slice();
	}

	function open() {
		return false;
	}

	function close() {
		return false;
	}

	function init() {
		if (initialized) return;
		initialized = true;
	}

	window.CinterContextualMenuManager = {
		init: init,
		register: register,
		unregister: unregister,
		getProviders: getProviders,
		open: open,
		close: close
	};

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", function () {
			window.CinterContextualMenuManager.init();
		});
	} else {
		window.CinterContextualMenuManager.init();
	}
})();
