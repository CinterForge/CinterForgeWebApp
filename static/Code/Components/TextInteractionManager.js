(function () {
	if (window.CinterTextInteractionManager) return;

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

	function enhance() {
		return false;
	}

	function init() {
		if (initialized) return;
		initialized = true;
	}

	window.CinterTextInteractionManager = {
		init: init,
		register: register,
		unregister: unregister,
		getProviders: getProviders,
		enhance: enhance
	};

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", function () {
			window.CinterTextInteractionManager.init();
		});
	} else {
		window.CinterTextInteractionManager.init();
	}
})();
