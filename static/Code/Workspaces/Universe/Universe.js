/*

UniverseWorkspace - Class that governs the Mosaics Workspace.

*/


UniverseWorkspace = function () {
};

UniverseWorkspace.prototype = {
	constructor: UniverseWorkspace,
	init: function (cinter, properties, callback) {
		this.properties = properties
		console.log("Initialize Mosaic Workspace");
		this.gCinter = cinter
		this.publicRegistryData = {};
		this.publicRegistryEpoch = 0;
		// Enable AM debug safely if requested (pre-init friendly)
		try {
			if (window.Cinter && Cinter.Animation && typeof Cinter.Animation.debug === 'function') {
				Cinter.Animation.debug(true);
			} else {
				// Fallback: set global flag consumed by AnimationManager when it loads/initializes
				window.__AM_DEBUG = true;
				console.log('[AM] debug pre-enabled (bridge not ready yet)');
			}
		} catch (_) { }

		// Resolve Animation bridge safely
		const resolveAnimation = () => {
			// Initialize if bridge present
			if (window.Cinter && Cinter.Animation && typeof Cinter.Animation.init === 'function') {
				Cinter.Animation.init();
			}
			// Prefer Cinter.Animation if it exposes register
			if (window.Cinter && Cinter.Animation && typeof Cinter.Animation.register === 'function') {
				return Cinter.Animation;
			}
			// Fallback to global instance if present
			const am = window.__AnimationManager;
			if (am && typeof am.register === 'function') {
				return {
					register: (el) => am.register(el)
				};
			}
			return null;
		};
		let Anim = resolveAnimation();
		// console.log('[Mosaic] Animation bridge', Anim ? 'resolved' : 'unavailable');

		// Scope to the Finder workspace root if present
		const root = document.querySelector('[data-finder]') || document;

		// Helper to register all relevant nodes (including hover-only)
		const registerAll = (node) => {
			if (!node) return;
			if (!Anim) return; // animation system not available yet
			// If the node itself matches, register it first
			if (node.matches && (node.matches('[data-animation]') || node.matches('[data-anim-hover]'))) {
				Anim.register(node);
			}
			// Then any descendants
			node.querySelectorAll && node.querySelectorAll('[data-animation], [data-anim-hover]')
				.forEach((el) => Anim.register(el));
		};

		// Initial pass for existing elements
		registerAll(root);

		// Observe future additions under the Finder container
		if (this._animObserver) this._animObserver.disconnect();
		this._animObserver = new MutationObserver((mutations) => {
			for (const m of mutations) {
				m.addedNodes && m.addedNodes.forEach((n) => {
					if (n.nodeType === 1) {
						// Try to resolve animation if it became available later
						if (!Anim) { Anim = resolveAnimation(); }
						registerAll(n);
					}
				});
			}
		});
		this._animObserver.observe(root, { childList: true, subtree: true });

		// If Anim wasn’t ready yet, retry once shortly after init
		if (!Anim) {
			setTimeout(() => {
				Anim = resolveAnimation();
				// console.log('[Mosaic] Animation bridge (retry)', Anim ? 'resolved' : 'unavailable');
				registerAll(root);
			}, 0);
		}
		callback()
	},

	GetFirstLoadedRegistryUCI: function () {
		var data = this.publicRegistryData || {};
		var seen = {};
		var publishers = [];

		// Prefer the plugin registry order when it exists. Universe should not need
		// to know the fixed SCRY/PTCG/YGDB publisher order as new registry plugins
		// are added.
		var plugins = this.GetRegistryPlugins ? this.GetRegistryPlugins() : [];
		for (var p = 0; p < plugins.length; p++) {
			var code = String((plugins[p] && plugins[p].publisher_code) || '').toUpperCase();
			if (code && data[code] && !seen[code]) { publishers.push(code); seen[code] = true; }
		}

		Object.keys(data).sort().forEach(function (publisher) {
			if (!seen[publisher]) publishers.push(publisher);
		});

		for (var i = 0; i < publishers.length; i++) {
			var pub = data[publishers[i]];
			var cards = pub && pub.Cards;
			if (cards && Array.isArray(cards.index) && cards.index.length) {
				return cards.index[0];
			}
		}
		return "";
	},

	EnsureCurrentRegistryUCI: function () {
		var current = this.gCinter && typeof this.gCinter.GetCurrentUCI === "function" ? this.gCinter.GetCurrentUCI() : null;
		if (current && typeof current.getCardUCIString === "function") {
			var record = this.GetRegistryRecordForUCI(current);
			if (record) return current;
			console.warn("[Universe] current registry UCI is not loaded; selecting first valid registry card", current.getCardUCIString());
		}

		var firstUCI = this.GetFirstLoadedRegistryUCI();
		if (!firstUCI) {
			console.warn("[Universe] no registry cards are loaded yet; cannot initialize viewer.");
			return null;
		}

		try {
			this.gCinter.SetUCI(firstUCI);
			current = this.gCinter.GetCurrentUCI();
			console.log("[Universe] selected first registry card", firstUCI);
			return current;
		} catch (e) {
			console.warn("[Universe] failed to select first registry card", firstUCI, e);
			return null;
		}
	},

	FillOptions: function () {
		this.gCinter.ShowZoomify();
		CinterZoomify.UpdateZoomifyView();
		var uci = this.EnsureCurrentRegistryUCI();
		if (uci != undefined && uci != null) {
			console.log("[Universe] rendering registry card", uci.getCardUCIString());
			this.FillUCIPanel();
			this.LoadUCIIntoZoomify(uci.getCardUCIString());
			return;
		}

		this.FillUCIPanel();

	},
	HandleCommand: function (commandDict) {
		if (commandDict.title == "Play") {
			return this.Play()
		} else if (commandDict.title == "Next") {
			return this.Next()
		} else if (commandDict.title == "Prev") {
			return this.Prev()
		} else if (commandDict.title == "Upload") {
			this.UploadChecklist()
		} else if (commandDict.title == "Download") {
			this.DownloadChecklist()
		} else {
			console.log("UniverseWorkspace Handle Command " + commandDict.value)
			this.gCinter.SetUCI(commandDict.value)
			this.FillOptions()
		}
	},
	HandleEvent: function (cinter, e) {
		if (e == null)
			return;
		console.log("UniverseWorkspace.js HandleEvent = " + e.type + "," + e.keyCode);
		if (e.type == "enter") {
			this.gCinter.gUCIMode = "view";
			this.LoadPublicRegistry();
		} else if (e.type == "exit") {
			this.publicRegistryEpoch++;
			this.publicRegistryArchive = null;
			this.publicRegistryData = {};
			if (this.playTimer !== undefined) { clearInterval(this.playTimer); this.playTimer = undefined; }
		}
		return false;
	},
	Play: function () {
		console.log("UniverseWorkspace.js Play")
		if (this.playTimer == undefined) {
			this.playTimer = setInterval(() => {
				// console.log("Delayed for 10 seconds.");
				this.Next()
				console.log("Play")
			}, "10000");
		} else {

			console.log("Stop")
			clearInterval(this.playTimer)
			this.playTimer = undefined
		}
		this.FillOptions()
	},
	Next: function () {
		console.log("UniverseWorkspace.js Next")

		var currentViewerUCI = this.EnsureCurrentRegistryUCI();
		if (!currentViewerUCI) return;
		let curentCardRegistry = this.publicRegistryData[currentViewerUCI.publisher]
		if (curentCardRegistry == undefined || !curentCardRegistry["Cards"] || !Array.isArray(curentCardRegistry["Cards"]["index"])) {
			console.warn("[Universe] current publisher has no loaded card index", currentViewerUCI.publisher);
			return
		}
		let cardIndexList = curentCardRegistry["Cards"]["index"]
		if (!cardIndexList.length) return;
		let index = Math.floor(Math.random() * cardIndexList.length)
		let uci_string = cardIndexList[index]
		this.gCinter.SetUCI(uci_string)
		this.FillOptions()
	},
	Prev: function () {
		//It's all random right now anyway
		console.log("UniverseWorkspace.js Prev")
		this.Next()
	},
	getJSON: function (url, callback) {
		this.DownloadItem(url, url, 'json', (xobj, path_written, url_retrieved) => {
			var status = xobj.status;
			if (status === 200) {
				callback(null, xobj.response);
			} else {
				callback(status, xobj.response);
			}
		})
	},
	GetRegistryRecordForUCI: function (uci) {
		if (!uci || !this.gCinter || !this.publicRegistryData) return null;
		var pub = this.publicRegistryData[uci.publisher];
		if (!pub || !pub.Cards) return null;
		return pub.Cards[uci.getCardUCIString()] || null;
	},

	GetHostedImageURLForRegistryUCI: function (uci) {
		var record = this.GetRegistryRecordForUCI(uci);
		if (!record) throw new Error("[Universe][FATAL] registry record not loaded for " + uci.getCardUCIString());
		var candidates = [
			record.image_url, record.card_uri, record.imageUrl, record.image_uri,
			record.image_large, record.image_normal, record.ImageURL, record.ImageURI,
			record.image_url_cropped, record.image_uri_cropped, record.image_art_crop, record.CroppedImageURL
		];
		for (var i = 0; i < candidates.length; i++) {
			var url = String(candidates[i] || "").trim();
			try {
                const parsed = new URL(url);
                if (parsed.protocol === 'https:' && ['ucreg.io','cards.scryfall.io','c1.scryfall.com','images.pokemontcg.io','images.ygoprodeck.com'].includes(parsed.hostname)) return parsed.href;
            } catch (_) { /* Invalid or non-public image URL. */ }
		}
		return "https://ucreg.io/reg/cards/" + encodeURIComponent(uci.getCardUCIString()) + ".jpg";
	},

	LoadUCIIntoZoomify: function (uci_string) {
		var uci = new UCI(uci_string);
		this.serviceHost = (window.location && window.location.hostname) ? window.location.hostname : "127.0.0.1";
		this.viewerServiceBase = this.gCinter.GetViewerServiceBase();
		var texture_url = this.GetHostedImageURLForRegistryUCI(uci);
		console.log("Requesting hosted registry image " + texture_url);
		this.gCinter.UpdateStatus("Current Card: " + uci.getCardUCIString());
		var zoomifyParameters = CinterZoomify.GenerateZoomifyPOIs();
		let Z = parent.window.Z;
		Z.showImage("ZoomifyContainerMaster", texture_url, zoomifyParameters);
	},


	FillOptGroup: function (menuID, groupID, itemsArray, defaultValue, keysArray) {
		var groupEl = document.getElementById(groupID);
		var menuEl = document.getElementById(menuID);
		if (!groupEl || !menuEl) return false;
		groupEl.innerText = "";
		var i;
		for (i = 0; i < itemsArray.length; i++) {
			var oOption = document.createElement('OPTION');
			var itemString = itemsArray[i];
			//console.log(JSON.stringify(itemsArray[i]));
			if (Object.prototype.toString.call(itemString) == "[object Object]") {
				//console.log(itemsArray[i].name);
				itemString = itemsArray[i].name;
				if (itemString === undefined)
					itemString = itemsArray[i].block;
			}
			oOption.innerText = itemString;
			if (keysArray != undefined) {
				oOption.value = keysArray[i]
			} else {
				oOption.value = itemString;
			}
			groupEl.appendChild(oOption);
		}
		menuEl.value = defaultValue;
		if (this.SyncDatalistControl) {
			this.SyncDatalistControl(menuID, itemsArray, defaultValue, keysArray);
		}
		return true;
	},


	FillUCIPanel: function () {
		console.debug && console.debug("FillUCIPanel called");
		var currentViewerUCI = this.gCinter.GetCurrentUCI();
		if (!currentViewerUCI) return;
		var pub = this.publicRegistryData[currentViewerUCI.publisher];
		if (!pub || !pub.Cards || !Array.isArray(pub.Cards.index)) return;
		var currentKey = currentViewerUCI.getCardUCIString();
		var uci_data = pub.Cards[currentKey];
		if (!uci_data) return;

		var typeArray = [];
		var publisherFirstUCIArray = [];
		var currentPublisherFirstUCI = currentKey;
		for (var i = 0; i < this.properties.types.length; i++) {
			var code = this.properties.types[i].publisher_code;
			typeArray.push(this.properties.types[i].name);
			var reg = this.publicRegistryData[code];
			var first = reg && reg.Cards && reg.Cards.index && reg.Cards.index.length ? reg.Cards.index[0] : "";
			publisherFirstUCIArray.push(first);
			if (code === currentViewerUCI.publisher) {
				currentPublisherFirstUCI = first || currentKey;
			}
		}

		var setMap = {};
		var yearMap = {};
		for (var ci = 0; ci < pub.Cards.index.length; ci++) {
			var uciString = pub.Cards.index[ci];
			var u = null;
			try { u = new UCI(uciString); }
			catch (e) {
				console.warn("[Universe] skipped non-v1 registry UCI", uciString);
				continue;
			}
			var rec = pub.Cards[uciString];
			if (!setMap[u.set_code]) setMap[u.set_code] = { first: uciString, name: (rec && rec.set_name) || u.set_code, cards: [] };
			setMap[u.set_code].cards.push(uciString);

			var year = String(u.year || "").trim();
			if (year) {
				if (!yearMap[year]) yearMap[year] = { first: uciString, cards: [] };
				yearMap[year].cards.push(uciString);
			}
		}

		var yearArray = ["All"];
		var yearUCIArray = [currentPublisherFirstUCI || currentKey];
		var currentYearUCI = currentPublisherFirstUCI || currentKey;
		Object.keys(yearMap).sort().forEach(function (year) {
			yearArray.push(year);
			yearUCIArray.push(yearMap[year].first);
			if (year === String(currentViewerUCI.year || "")) currentYearUCI = yearMap[year].first;
		});

		var setArray = [];
		var setUCIArray = [];
		var currentSetUCI = currentKey;
		Object.keys(setMap).sort().forEach(function (setCode) {
			var entry = setMap[setCode];
			setArray.push(entry.name + " (" + setCode + ")");
			setUCIArray.push(entry.first);
			if (setCode === currentViewerUCI.set_code) currentSetUCI = entry.first;
		});

		var currentSet = setMap[currentViewerUCI.set_code] || { cards: [currentKey] };
		var cardNameArray = [];
		var cardUCIArray = [];
		for (var c = 0; c < currentSet.cards.length; c++) {
			var cu = currentSet.cards[c];
			var cardRecord = pub.Cards[cu];
			var parsed = null;
			try { parsed = new UCI(cu); }
			catch (e) {
				console.warn("[Universe] skipped non-v1 card in set", cu);
				continue;
			}
			cardNameArray.push(parsed.number + " " + ((cardRecord && cardRecord.card_name) || cu) + " (" + parsed.language + ")");
			cardUCIArray.push(cu);
		}

		this.FillOptGroup("Types", "TypeNames", typeArray, currentPublisherFirstUCI, publisherFirstUCIArray);
		this.FillOptGroup("Years", "YearNames", yearArray, currentYearUCI, yearUCIArray);
		this.FillOptGroup("Sets", "SetNames", setArray, currentSetUCI, setUCIArray);
		this.FillOptGroup("Cards", "CardNames", cardNameArray, currentKey, cardUCIArray);
	},

	DownloadChecklist: function () {
		// this.gWorkspaces[this.gCurrentWorkspace].DownloadChecklist()
		// Will bring this back when I write the functions for checklist formats
		// var uci_parts = this.currentCardUCI.split('.')
		// var set_uci = uci_parts[0] + '.' + uci_parts[1] + '.' + uci_parts[2] + '.' + uci_parts[3]
		// var checklist_path = uci_parts[0] + '/' + uci_parts[1] + '/' + uci_parts[2] + '/' + uci_parts[3] + '/' + set_uci + '.csv'

		// var url = 'https://ucreg.io/reg/' + checklist_path
		// var a = document.createElement('A');
		// a.href = url;
		// a.download = this.currentTypeName + " " + this.currentSet + ".csv";
		// document.body.appendChild(a);
		// a.click();
		// document.body.removeChild(a);
	},

	UploadChecklist: function () {
		// this.gWorkspaces[this.gCurrentWorkspace].Upload()
	}

}

UniverseWorkspace.prototype.GetDatalistSelectorState = function (menuID) {
	var menuEl = document.getElementById(menuID);
	var inputEl = document.getElementById(menuID + 'Input');
	var listEl = document.getElementById(menuID + 'List');
	var toggleEl = document.querySelector('[data-universe-selector-toggle="' + menuID + '"]');
	if (!menuEl || !inputEl || !listEl) return null;
	return { menuEl: menuEl, inputEl: inputEl, listEl: listEl, toggleEl: toggleEl };
};

UniverseWorkspace.prototype.BindDatalistSelector = function (menuID) {
	var state = this.GetDatalistSelectorState(menuID);
	if (!state || state.inputEl.__universeDatalistBound) return;
	state.inputEl.__universeDatalistBound = true;
	var self = this;
	var commitSelection = function () {
		self.CommitDatalistSelection(menuID);
	};
	state.inputEl.addEventListener('change', commitSelection);
	state.inputEl.addEventListener('blur', commitSelection);
	state.inputEl.addEventListener('keydown', function (event) {
		if (event && event.key === 'Enter') {
			try { event.preventDefault(); } catch (_) { }
			commitSelection();
		}
	});
	state.inputEl.addEventListener('focus', function () {
		try { state.inputEl.select(); } catch (_) { }
	});
	if (state.toggleEl && !state.toggleEl.__universeDatalistBound) {
		state.toggleEl.__universeDatalistBound = true;
		state.toggleEl.addEventListener('click', function (event) {
			try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
			self.OpenDatalistSelector(menuID);
			return false;
		});
	}
};

UniverseWorkspace.prototype.OpenDatalistSelector = function (menuID) {
	var state = this.GetDatalistSelectorState(menuID);
	if (!state) return false;
	try { state.inputEl.focus(); } catch (_) { }
	try { state.inputEl.select(); } catch (_) { }
	if (typeof state.inputEl.showPicker === 'function') {
		try {
			state.inputEl.showPicker();
			return true;
		} catch (_) { }
	}
	return true;
};

UniverseWorkspace.prototype.GetDatalistOptionLabel = function (item) {
	if (Object.prototype.toString.call(item) == '[object Object]') {
		if (item.name !== undefined) return String(item.name);
		if (item.block !== undefined) return String(item.block);
	}
	return String(item === undefined || item === null ? '' : item);
};

UniverseWorkspace.prototype.SyncDatalistControl = function (menuID, itemsArray, defaultValue, keysArray) {
	var state = this.GetDatalistSelectorState(menuID);
	if (!state) return;
	this.BindDatalistSelector(menuID);
	state.listEl.innerText = '';
	var selectedLabel = '';
	var selectedValue = String(defaultValue === undefined || defaultValue === null ? '' : defaultValue);
	var labels = [];
	for (var i = 0; i < itemsArray.length; i++) {
		var label = this.GetDatalistOptionLabel(itemsArray[i]);
		var value = keysArray != undefined ? String(keysArray[i] === undefined || keysArray[i] === null ? '' : keysArray[i]) : label;
		labels.push({ label: label, value: value });
		if (value === selectedValue) selectedLabel = label;
	}
	for (var j = 0; j < labels.length; j++) {
		var optionEl = document.createElement('OPTION');
		optionEl.value = labels[j].label;
		optionEl.setAttribute('data-value', labels[j].value);
		state.listEl.appendChild(optionEl);
	}
	state.inputEl.value = selectedLabel;
	state.inputEl.setAttribute('data-value', selectedValue);
};

UniverseWorkspace.prototype.CommitDatalistSelection = function (menuID) {
	var state = this.GetDatalistSelectorState(menuID);
	if (!state) return false;
	var typed = String(state.inputEl.value || '').trim();
	var optionEls = state.listEl.querySelectorAll('option');
	var matchedValue = '';
	var matchedLabel = '';
	for (var i = 0; i < optionEls.length; i++) {
		var label = String(optionEls[i].value || '');
		var value = String(optionEls[i].getAttribute('data-value') || '');
		if (label === typed || label.toLowerCase() === typed.toLowerCase() || value === typed) {
			matchedValue = value;
			matchedLabel = label;
			break;
		}
	}
	if (!matchedValue) {
		var currentOption = state.menuEl.options[state.menuEl.selectedIndex];
		state.inputEl.value = currentOption ? String(currentOption.text || '') : '';
		state.inputEl.setAttribute('data-value', String(state.menuEl.value || ''));
		return false;
	}
	if (String(state.menuEl.value || '') === matchedValue) {
		state.inputEl.value = matchedLabel;
		state.inputEl.setAttribute('data-value', matchedValue);
		return true;
	}
	state.menuEl.value = matchedValue;
	state.inputEl.value = matchedLabel;
	state.inputEl.setAttribute('data-value', matchedValue);
	if (window.Cinter && typeof window.Cinter.HandleCommand === 'function') {
		window.Cinter.HandleCommand(state.menuEl);
	}
	return true;
};

/* Universe owns public navigation data. Identifire's installed recognition
   registry remains independent; do not mutate or consult its cache. */
UniverseWorkspace.PUBLIC_REGISTRY_URL = 'https://regzips.ucreg.io/reg/Cards.zip';

UniverseWorkspace.prototype.GetRegistryPlugins = function () {
    const declared = (this.properties && this.properties.types) || [];
    const codes = this.publicRegistryArchive ? Object.keys(this.publicRegistryArchive.files)
        .map(name => /^Cards\/([A-Z0-9]{6})\/Cards\.csv$/.exec(name))
        .filter(Boolean).map(match => match[1]) : declared.map(item => item.publisher_code);
    return [...new Set(codes)].map(code => {
        const item = declared.find(type => type.publisher_code === code);
        return {publisher_code: code, display_name: item ? item.name : code};
    });
};

UniverseWorkspace.prototype.LoadPublicRegistry = async function () {
    const epoch = ++this.publicRegistryEpoch;
    this.publicRegistryArchive = null;
    this.publicRegistryData = {};
    this.publicRegistryError = "";
    this.gCinter.ShowZoomify();
    this.FillUCIPanel();
    this.gCinter.UpdateStatus('Loading public UCReg Registry…');
    try {
        const native = window.CINTERFORGE_DESKTOP_HOST === true;
        const response = await fetch(native ? '/api/universe/public-registry' : UniverseWorkspace.PUBLIC_REGISTRY_URL,
            {cache: 'no-store', credentials: native ? 'same-origin' : 'omit'});
        if (!response.ok) {
            let detail = '';
            if (native) { try { detail = (await response.json()).error || ''; } catch (_) {} }
            throw new Error('HTTP ' + response.status + (detail ? ': ' + detail : ''));
        }
        const archive = await new JSZip().loadAsync(await response.arrayBuffer());
        if (epoch !== this.publicRegistryEpoch) return false;
        this.publicRegistryArchive = archive;
        const plugins = this.GetRegistryPlugins();
        if (!plugins.length) throw new Error('Public archive contains no publisher Cards.csv entries');
        const current = this.gCinter.GetCurrentUCI();
        const selected = plugins.find(item => current && item.publisher_code === current.publisher) || plugins[0];
        return this.LoadPublisherAndSelectFirst(selected.publisher_code);
    } catch (error) {
        if (epoch === this.publicRegistryEpoch) {
            this.publicRegistryError = 'Public Registry unavailable: ' + error.message;
            this.gCinter.UpdateStatus(this.publicRegistryError);
            this.FillUCIPanel();
            console.error('[Universe] public Registry unavailable', error);
        }
        return false;
    }
};

UniverseWorkspace.prototype.LoadPublisherAndSelectFirst = async function (publisher) {
    publisher = String(publisher || '').toUpperCase();
    if (!this.publicRegistryArchive || !/^[A-Z0-9]{6}$/.test(publisher)) return false;
    const epoch = ++this.publicRegistryEpoch;
    try {
        const name = 'Cards/' + publisher + '/Cards.csv';
        const entry = this.publicRegistryArchive.file(name);
        if (!entry) throw new Error('Missing public publisher ' + publisher);
        this.gCinter.UpdateStatus('Loading public Registry: ' + publisher);
        const csv = await entry.async('string');
        if (epoch !== this.publicRegistryEpoch) return false;
        // Reuse the original canonical UCI/CSV parser, but with a dedicated data
        // object so background Identifire loading cannot replace public Cards.
        const parser = Object.create(this.gCinter);
        parser.gUCRegData = {};
        parser._registryLoadLogState = {};
        parser.AddData(csv, name, UniverseWorkspace.PUBLIC_REGISTRY_URL);
        const data = parser.gUCRegData[publisher];
        if (!data || !data.Cards || !data.Cards.index.length) throw new Error('No valid public Cards for ' + publisher);
        this.publicRegistryData = {[publisher]: data};
        this.publicRegistryPublisher = publisher;
        const current = this.gCinter.GetCurrentUCI();
        const key = current && data.Cards[current.getCardUCIString()] ? current.getCardUCIString() : data.Cards.index[0];
        this.gCinter.SetUCI(key);
        this.FillOptions();
        return true;
    } catch (error) {
        if (epoch === this.publicRegistryEpoch) {
            this.publicRegistryError = 'Public Registry unavailable: ' + error.message;
            this.gCinter.UpdateStatus(this.publicRegistryError);
            this.FillUCIPanel();
            console.error('[Universe] public publisher unavailable', error);
        }
        return false;
    }
};

UniverseWorkspace.prototype.GetCardGamesCollectionTargetForPublisher = function (publisherCode) {
	var code = String(publisherCode || "").toUpperCase().trim();
	var map = {
		WIZCST: { id: "Card Games/Magic/collection", game: "Magic", label: "Magic" },
		POKEMN: { id: "Card Games/Pokemon/collection", game: "Pokemon", label: "Pokemon" },
		KONAMI: { id: "Card Games/Yu-Gi-Oh!/collection", game: "Yu-Gi-Oh!", label: "Yu-Gi-Oh!" }
	};
	return map[code] || null;
};

UniverseWorkspace.prototype.GetVirtualFolderManifestStore = function () {
	var manifestStore = window.CinterForgeVirtualFolders;
	if (!manifestStore && window.VirtualFolderManifest) {
		manifestStore = window.CinterForgeVirtualFolders = new window.VirtualFolderManifest().init();
	}
	return manifestStore || null;
};

UniverseWorkspace.prototype.BuildRegistryCollectionCardRef = function (uciString, target, options) {
	options = options || {};
	var uci = null;
	try { uci = new UCI(uciString); } catch (_) { return null; }
	var publisher = String(uci.publisher || "").toUpperCase();
	var record = this.GetRegistryRecordForUCI ? (this.GetRegistryRecordForUCI(uci) || {}) : {};
	var compact = null;
	if (compact) record = Object.assign({}, record, compact);
	var imageUrl = "";
	try { imageUrl = this.GetHostedImageURLForRegistryUCI(uci); } catch (_) { imageUrl = String(record.image_url || record.card_uri || record.imageUrl || record.image_uri || ""); }
	var snapshot = {
		title: String(record.card_name || record.name || uciString),
		card_name: String(record.card_name || record.name || ""),
		set_name: String(record.set_name || ""),
		image_url: imageUrl,
		card_url: imageUrl,
		collector_number: String(record.collector_number || record.number || uci.number || ""),
		language: String(record.lang || record.language || uci.language || "")
	};
	if (compact) {
		snapshot.metadata = compact;
		snapshot.provenance = { source: "registry-scryfall-compact", uci: uciString };
	}
	var cardRef = {
		uci: uciString,
		source: "registry",
		publisher_code: publisher,
		game: target && target.game ? target.game : "",
		count: 1,
		snapshot: snapshot
	};
	if (options.duplicate_policy) cardRef.duplicate_policy = options.duplicate_policy;
	if (options.batch_id) cardRef.batch_id = options.batch_id;
	if (options.batch_label) cardRef.batch_label = options.batch_label;
	return cardRef;
};

UniverseWorkspace.prototype.AddCurrentRegistryCardToCollection = function () {
	var current = this.EnsureCurrentRegistryUCI ? this.EnsureCurrentRegistryUCI() : (this.gCinter && this.gCinter.GetCurrentUCI ? this.gCinter.GetCurrentUCI() : null);
	if (!current || !current.getCardUCIString) {
		try { this.gCinter.UpdateStatus("No registry card selected."); } catch (_) { }
		return Promise.resolve(false);
	}
	var uciString = current.getCardUCIString();
	var publisher = String(current.publisher || "").toUpperCase();
	var target = this.GetCardGamesCollectionTargetForPublisher(publisher);
	if (!target) {
		try { this.gCinter.UpdateStatus("No Card Games collection mapping for " + publisher + "."); } catch (_) { }
		console.warn("[Universe] Missing Card Games collection mapping", publisher, uciString);
		return Promise.resolve(false);
	}
	var ensureMetadata = Promise.resolve({ ok: true });
	return Promise.resolve(ensureMetadata).then(function () {
		var cardRef = this.BuildRegistryCollectionCardRef(uciString, target, {
			duplicate_policy: "preserve"
		});
		var manifestStore = this.GetVirtualFolderManifestStore();
		if (!manifestStore || typeof manifestStore.addCardRemote !== "function") {
			try { this.gCinter.UpdateStatus("Virtual folder provider is not loaded."); } catch (_) { }
			console.warn("[Universe] VirtualFolderManifest is not available");
			return Promise.resolve(false);
		}
		try { this.gCinter.UpdateStatus("Adding card to " + target.label + " collection..."); } catch (_) { }
		return manifestStore.addCardRemote(target.id, cardRef).then(function (payload) {
			try {
				if (window.Cinter && typeof window.Cinter.UpdateStatus === "function") {
					window.Cinter.UpdateStatus("Added to " + target.label + " collection.");
				}
			} catch (_) { }
			document.dispatchEvent(new CustomEvent("collection:virtual-folder-updated", {
				bubbles: true,
				detail: { manifestId: target.id, publisher: publisher, uci: uciString, payload: payload || null }
			}));
			return true;
		}).catch(function (error) {
			console.warn("[Universe] Add to Collection failed", error);
			try {
				if (window.Cinter && typeof window.Cinter.UpdateStatus === "function") {
					window.Cinter.UpdateStatus("Add to Collection failed: " + (error && error.message ? error.message : error));
				}
			} catch (_) { }
			return false;
		});
	});
};

UniverseWorkspace.prototype.GetCurrentRegistrySetCards = function () {
	var current = this.EnsureCurrentRegistryUCI ? this.EnsureCurrentRegistryUCI() : (this.gCinter && this.gCinter.GetCurrentUCI ? this.gCinter.GetCurrentUCI() : null);
	if (!current || !current.publisher || !current.set_code) return null;
	var publisher = String(current.publisher || "").toUpperCase();
	var pub = this.gCinter && this.publicRegistryData ? this.publicRegistryData[publisher] : null;
	var cardsObj = pub && pub.Cards ? pub.Cards : null;
	var index = cardsObj && Array.isArray(cardsObj.index) ? cardsObj.index : [];
	var cards = [];
	for (var i = 0; i < index.length; i++) {
		var uciString = index[i];
		var parsed = null;
		try { parsed = new UCI(uciString); } catch (_) { continue; }
		if (String(parsed.set_code || "") === String(current.set_code || "")) cards.push(uciString);
	}
	var record = this.GetRegistryRecordForUCI ? (this.GetRegistryRecordForUCI(current) || {}) : {};
	return {
		publisher: publisher,
		set_code: String(current.set_code || ""),
		set_name: String(record.set_name || current.set_code || ""),
		current_uci: current.getCardUCIString(),
		cards: cards
	};
};

UniverseWorkspace.prototype.AddCurrentRegistrySetToCollection = function () {
	var setInfo = this.GetCurrentRegistrySetCards();
	if (!setInfo || !setInfo.cards || !setInfo.cards.length) {
		try { this.gCinter.UpdateStatus("No loaded registry set selected."); } catch (_) { }
		return Promise.resolve(false);
	}
	var target = this.GetCardGamesCollectionTargetForPublisher(setInfo.publisher);
	if (!target) {
		try { this.gCinter.UpdateStatus("No Card Games collection mapping for " + setInfo.publisher + "."); } catch (_) { }
		console.warn("[Universe] Missing Card Games collection mapping for set", setInfo);
		return Promise.resolve(false);
	}
	var manifestStore = this.GetVirtualFolderManifestStore();
	if (!manifestStore || typeof manifestStore.addCardRemote !== "function") {
		try { this.gCinter.UpdateStatus("Virtual folder provider is not loaded."); } catch (_) { }
		console.warn("[Universe] VirtualFolderManifest is not available");
		return Promise.resolve(false);
	}
	var cards = setInfo.cards.slice();
	var total = cards.length;
	var added = 0;
	var failed = 0;
	var batchLabel = setInfo.set_name ? (setInfo.set_name + " (" + setInfo.set_code + ")") : setInfo.set_code;
	try { this.gCinter.UpdateStatus("Adding " + total + " cards from " + batchLabel + " to " + target.label + "..."); } catch (_) { }
	var self = this;
	var ensureMetadata = Promise.resolve({ ok: true });
	return Promise.resolve(ensureMetadata).then(function () {
		return cards.reduce(function (promise, uciString, index) {
			return promise.then(function () {
				var cardRef = self.BuildRegistryCollectionCardRef(uciString, target, {
					duplicate_policy: "preserve",
					batch_id: setInfo.set_code,
					batch_label: batchLabel
				});
				if (!cardRef) {
					failed++;
					return false;
				}
				return manifestStore.addCardRemote(target.id, cardRef).then(function () {
					added++;
					if ((index + 1) % 25 === 0 || index + 1 === total) {
						try {
							if (window.Cinter && typeof window.Cinter.UpdateStatus === "function") {
								window.Cinter.UpdateStatus("Adding set to " + target.label + ": " + (index + 1) + "/" + total);
							}
						} catch (_) { }
					}
					return true;
				}).catch(function (error) {
					failed++;
					console.warn("[Universe] Add Set card failed", uciString, error);
					return false;
				});
			});
		}, Promise.resolve());
	}).then(function () {
		try {
			if (window.Cinter && typeof window.Cinter.UpdateStatus === "function") {
				window.Cinter.UpdateStatus("Added set to " + target.label + ": " + added + " card" + (added === 1 ? "" : "s") + (failed ? ", " + failed + " failed" : "") + ".");
			}
		} catch (_) { }
		document.dispatchEvent(new CustomEvent("collection:virtual-folder-updated", {
			bubbles: true,
			detail: { manifestId: target.id, publisher: setInfo.publisher, set_code: setInfo.set_code, total: total, added: added, failed: failed }
		}));
		return failed === 0;
	});
};

UniverseWorkspace.prototype.HandleCommand = function (commandDict) {
	if (!commandDict) return false;
	if (commandDict.title == 'Play') return this.Play();
	if (commandDict.title == 'Next') return this.Next();
	if (commandDict.title == 'Prev') return this.Prev();
	if (commandDict.title == 'Upload') return this.UploadChecklist();
	if (commandDict.title == 'Download') return this.DownloadChecklist();
	if (commandDict.title == 'Add Card to Collection' || commandDict.title == 'Add to Collection' || commandDict.id == 'addToCollection') {
		this.AddCurrentRegistryCardToCollection();
		return false;
	}
	if (commandDict.title == 'Add Set to Collection' || commandDict.title == 'Add Set' || commandDict.id == 'addSetToCollection') {
		this.AddCurrentRegistrySetToCollection();
		return false;
	}
	var value = String(commandDict.value || '').trim();
	console.log('UniverseWorkspace Handle Command ' + value);
	if (value.indexOf('publisher:') === 0) {
		this.LoadPublisherAndSelectFirst(value.substring('publisher:'.length));
		return false;
	}
	try {
		this.gCinter.SetUCI(value);
		this.FillOptions();
	} catch (e) {
		console.warn('[Universe] ignored invalid command value', value, e);
	}
	return false;
};

UniverseWorkspace.prototype.FillUCIPanel = function () {
	console.debug && console.debug('FillUCIPanel called');
	var currentViewerUCI = this.gCinter.GetCurrentUCI();
	var currentPublisher = currentViewerUCI && currentViewerUCI.publisher ? String(currentViewerUCI.publisher).toUpperCase() : String((this.publicRegistryPublisher || 'WIZCST')).toUpperCase();
	var pub = this.publicRegistryData && this.publicRegistryData[currentPublisher];
	var cardsObj = pub && pub.Cards ? pub.Cards : null;
	var index = cardsObj && Array.isArray(cardsObj.index) ? cardsObj.index : [];

	var typeArray = [];
	var publisherValueArray = [];
	var plugins = this.GetRegistryPlugins();
	for (var pi = 0; pi < plugins.length; pi++) {
		var plugin = plugins[pi] || {};
		var pubCode = String(plugin.publisher_code || '').toUpperCase();
		if (!pubCode) continue;
		var loaded = !!this.publicRegistryData[pubCode];
		var label = String(plugin.display_name || plugin.card_game_name || pubCode) + (loaded ? '' : ' (load)');
		typeArray.push(label);
		publisherValueArray.push('publisher:' + pubCode);
	}
	if (this.FillOptGroup('Types', 'TypeNames', typeArray, 'publisher:' + currentPublisher, publisherValueArray) === false) return;

	if (!index.length) {
		this.FillOptGroup('Years', 'YearNames', [this.publicRegistryError || 'Loading…'], '', ['']);
		this.FillOptGroup('Sets', 'SetNames', [this.publicRegistryError ? 'Unavailable' : 'Loading…'], '', ['']);
		this.FillOptGroup('Cards', 'CardNames', [this.publicRegistryError ? 'Unavailable' : 'Loading…'], '', ['']);
		return;
	}
	if (!currentViewerUCI || !cardsObj[currentViewerUCI.getCardUCIString()]) {
		try { this.gCinter.SetUCI(index[0]); currentViewerUCI = this.gCinter.GetCurrentUCI(); } catch (_) { }
	}
	var currentKey = currentViewerUCI && currentViewerUCI.getCardUCIString ? currentViewerUCI.getCardUCIString() : index[0];

	var setMap = {}, yearMap = {};
	for (var ci = 0; ci < index.length; ci++) {
		var uciString = index[ci];
		var u = null;
		try { u = new UCI(uciString); } catch (_) { continue; }
		var rec = cardsObj[uciString] || {};
		if (!setMap[u.set_code]) setMap[u.set_code] = { first: uciString, name: (rec && rec.set_name) || u.set_code, cards: [] };
		setMap[u.set_code].cards.push(uciString);
		var year = String(u.year || '').trim();
		if (year) {
			if (!yearMap[year]) yearMap[year] = { first: uciString, cards: [] };
			yearMap[year].cards.push(uciString);
		}
	}
	var yearArray = ['All'];
	var yearUCIArray = [index[0]];
	var currentYearUCI = index[0];
	Object.keys(yearMap).sort().forEach(function (year) {
		yearArray.push(year); yearUCIArray.push(yearMap[year].first);
		if (currentViewerUCI && year === String(currentViewerUCI.year || '')) currentYearUCI = yearMap[year].first;
	});
	var setArray = [], setUCIArray = [], currentSetUCI = currentKey;
	Object.keys(setMap).sort().forEach(function (setCode) {
		var entry = setMap[setCode];
		setArray.push(entry.name + ' (' + setCode + ')'); setUCIArray.push(entry.first);
		if (currentViewerUCI && setCode === currentViewerUCI.set_code) currentSetUCI = entry.first;
	});
	var currentSet = currentViewerUCI ? (setMap[currentViewerUCI.set_code] || { cards: [currentKey] }) : { cards: [currentKey] };
	var cardNameArray = [], cardUCIArray = [];
	for (var c = 0; c < currentSet.cards.length; c++) {
		var cu = currentSet.cards[c];
		var cardRecord = cardsObj[cu];
		var parsed = null;
		try { parsed = new UCI(cu); } catch (_) { continue; }
		cardNameArray.push(parsed.number + ' ' + ((cardRecord && cardRecord.card_name) || cu) + ' (' + parsed.language + ')');
		cardUCIArray.push(cu);
	}
	this.FillOptGroup('Years', 'YearNames', yearArray, currentYearUCI, yearUCIArray);
	this.FillOptGroup('Sets', 'SetNames', setArray, currentSetUCI, setUCIArray);
	this.FillOptGroup('Cards', 'CardNames', cardNameArray, currentKey, cardUCIArray);
};
