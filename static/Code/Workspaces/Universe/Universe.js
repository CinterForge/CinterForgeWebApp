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
        const uci = this.EnsureCurrentRegistryUCI();
        if (uci && this.registryCardView) {
            const key = uci.getCardUCIString();
            this.registryCardView.show(this.GetHostedImageURLForRegistryUCI(uci), key);
            this.gCinter.UpdateStatus("Current Card: " + key);
        }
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
			this.BindUCRegPages();
		} else if (e.type == "exit") {
            if (this.ucRegAccountListener) window.removeEventListener('cinterforge-account-changed', this.ucRegAccountListener);
            this.ucRegAccountListener = null;
            this.ucRegSession = null;
			this.publicRegistryEpoch++;
            this.registryCardView?.dispose();
            this.registryCardView = null;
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

/* Shared public Registry source. Do not populate the installed recognition
   cache, load Plugins, or access the user's private Collection. */
UniverseWorkspace.PUBLIC_REGISTRY_URL = 'https://regzips.ucreg.io/reg/Cards.zip';
const PublicRegistrySearch = (() => {
    let archiveUrl = '', archivePromise = null;
    const publishers = new Map();
    const source = cinter => window.CINTERFORGE_ACCOUNT_GATEWAY === true || window.CINTERFORGE_DESKTOP_HOST === true || cinter.gWorkspaceLocalPreview === true
        ? '/api/universe/public-registry' : UniverseWorkspace.PUBLIC_REGISTRY_URL;
    const codes = archive => [...new Set(Object.keys(archive.files)
        .map(name => /^Cards\/([A-Z0-9]{6})\/Cards\.csv$/.exec(name)).filter(Boolean).map(m => m[1]))].sort();
    function load(cinter) {
        const url = source(cinter);
        if (archivePromise && archiveUrl === url) return archivePromise;
        archiveUrl = url; publishers.clear();
        const pending = (async () => {
            const response = await fetch(url, {cache:'no-store', credentials:url.startsWith('/')?'same-origin':'omit'});
            if (!response.ok) {
                let detail = '';
                if (url.startsWith('/')) { try { detail = (await response.json()).error || ''; } catch (_) {} }
                throw new Error('Registry HTTP ' + response.status + (detail ? ': ' + detail : ''));
            }
            const archive = await new JSZip().loadAsync(await response.arrayBuffer());
            if (!codes(archive).length) throw new Error('Archive contains no publisher Cards.csv entries');
            return archive;
        })();
        archivePromise = pending;
        pending.catch(() => { if (archivePromise === pending) archivePromise = null; });
        return pending;
    }
    async function publisher(cinter, archive, code) {
        if (!codes(archive).includes(code)) throw new Error('Unknown public publisher ' + code);
        if (publishers.has(code)) return publishers.get(code);
        const pending = (async () => {
            const name = 'Cards/' + code + '/Cards.csv';
            const parser = Object.create(cinter);
            parser.gUCRegData = {}; parser._registryLoadLogState = {};
            parser.AddData(await archive.file(name).async('string'), name, source(cinter));
            const data = parser.gUCRegData[code];
            if (!data?.Cards?.index?.length) throw new Error('No valid public Cards for ' + code);
            return data;
        })();
        // Keep a bounded number of parsed publishers; each CSV can be large.
        while (publishers.size >= 2) publishers.delete(publishers.keys().next().value);
        publishers.set(code, pending);
        pending.catch(() => { if (publishers.get(code) === pending) publishers.delete(code); });
        return pending;
    }
    function search(data, query, year, set) {
        const q = String(query || '').trim();
        const results = [];
        for (const key of data.Cards.index) {
            const record = data.Cards[key];
            if (year && String(record.year) !== year || set && String(record.set_code) !== set) continue;
            const label = String(record.card_name || record.name || key);
            let score = 0;
            if (q) {
                const uci = key.toLowerCase(), text = q.toLowerCase();
                score = uci === text ? 200000 : uci.includes(text) ? 110000 : CardSearchText.scoreLabel(q,label);
                if (!Number.isFinite(score)) continue;
            }
            results.push({key,record,label,score});
        }
        if (q) results.sort((a,b) => b.score-a.score);
        return results;
    }
    // Reuse Identifire's established name-primary selector model with an isolated
    // public data context. Never invoke native recognition or mutate its caches.
    function selectorModel(data, code, label) {
        const model = Object.create(IdentifireWorkspace.prototype);
        const descriptor = {publisher_code:code, card_game_name:label};
        model.gCinter = {gUCRegData:{[code]:data}, cinteruiSources:{}, GetIdentifirePlugins:()=>[descriptor]};
        model.GetCurrentIdentifirePlugin = ()=>descriptor;
        model.GetIdentifireTemplateName = ()=>'';
        model._identifireSelectorSearchQueries = {card_names:'Dragon'};
        return model;
    }
    function mount(root, cinter, options={}) {
        const node = (tag, text, className) => { const el = document.createElement(tag); if (text) el.textContent=text; if(className) el.className=className; return el; };
        root.replaceChildren();
        const title=node('div','Properties','panel-group-label'), status=node('p','Loading public Registry…','registry-properties-status'), form=node('form');
        status.setAttribute('role','status');
        const pub=node('select',null,'pi-select identifire-plugin-picker'), name=node('input',null,'pi-input'), cards=node('select',null,'pi-select'), year=node('select',null,'pi-select'), set=node('select',null,'pi-select');
        name.type='search'; name.placeholder='Card name or UCI'; name.value='Dragon';
        const submit=node('button','Search','btn'), retry=node('button','Retry','btn');
        submit.type='submit'; retry.type='button'; retry.hidden=true;
        function field(label, control, action) {
            const wrap=node('label',null,'panel-item-select');
            wrap.append(node('span',label,'pi-label'));
            const row=node('span',null,'pi-select-row'); row.append(control); if(action) row.append(action);
            wrap.append(row); form.append(wrap);
        }
        field('Card game',pub);
        field('Search',name,submit);
        field('Name',cards); field('Year',year); field('Set',set);
        form.append(retry);
        const identity=node('div',null,'registry-properties-identity');
        const currentName=node('strong'), currentUci=node('p'), currentType=node('p');
        identity.append(currentName,currentType,currentUci);
        root.append(title,form,identity,status);
        let archive, data, model, selected='', epoch=0, state;
        const current = () => root.isConnected && (!options.current || options.current());
        const fill = (select, choices, value) => {
            select.replaceChildren();
            for (const [key,label] of choices) { const option=node('option',label); option.value=key; select.append(option); }
            if(value) select.value=value;
        };
        const labelFor = code => ({WIZCST:'Magic: The Gathering',POKEMN:'Pokémon',KONAMI:'Yu-Gi-Oh!'})[code]||code;
        function busy(value) { for (const el of [pub,name,cards,year,set,submit]) el.disabled=value; }
        function failure(error) { status.textContent=error.message; retry.hidden=false; busy(true); }
        async function refresh(key, preferFirst=false) {
            if(!current() || !model) return;
            const token=++epoch;
            let next=model.BuildIdentifireUniverseSources({uci:key,manual:true});
            if(preferFirst) {
                const first=next.maps.card_names[next.labels.card_names[0]];
                if(first && first!==next.selectedUci) next=model.BuildIdentifireUniverseSources({uci:first,manual:true});
            }
            state=next; selected=next.selectedUci;
            for(const [control,source] of [[cards,'card_names'],[year,'year'],[set,'set_names']]) {
                fill(control,next.labels[source].map(label=>[label,label]),next.currentLabels[source]);
            }
            const record=data.Cards[selected];
            if(!record) { status.textContent='No Registry Card selected.'; return; }
            currentName.textContent=record.card_name||selected;
            currentUci.textContent=selected; currentType.textContent=record.card_type||'';
            status.textContent='Selected Registry Card';
            try { await options.select?.(pub.value,selected,data,archive); }
            catch(error) { if(current() && token===epoch) status.textContent='Viewer unavailable: '+error.message; }
        }
        async function change(code) {
            const token=++epoch; data=null; model=null; state=null; selected=''; busy(true);
            for(const control of [cards,year,set]) control.replaceChildren();
            currentName.textContent=currentUci.textContent=currentType.textContent='';
            status.textContent='Loading '+labelFor(code)+'…'; retry.hidden=true;
            try {
                const loaded=await publisher(cinter,archive,code);
                if (!current() || token!==epoch) return;
                data=loaded; model=selectorModel(data,code,labelFor(code));
                name.value='Dragon'; busy(false);
                await refresh('',true).catch(error=>{if(current()) {failure(error); pub.disabled=false;}});
            } catch(error) { if(current() && token===epoch) { failure(error); pub.disabled=false; } }
        }
        async function start() {
            const token=++epoch; busy(true); retry.hidden=true; status.textContent='Loading public Registry…';
            try {
                const loaded=await load(cinter);
                if (!current() || token!==epoch) return;
                archive=loaded;
                fill(pub,codes(archive).map(code=>[code,labelFor(code)]));
                if (codes(archive).includes(options.publisher)) pub.value=options.publisher;
                else if (codes(archive).includes('WIZCST')) pub.value='WIZCST';
                await change(pub.value);
            } catch(error) { if(current() && token===epoch) failure(error); }
        }
        for(const [control,source] of [[cards,'card_names'],[year,'year'],[set,'set_names']]) control.onchange=()=>{
            const key=state?.maps[source]?.[control.value];
            if(key) refresh(key).catch(error=>{if(current()) status.textContent=error.message;});
        };
        function searchName(query) {
            if(!current() || !model) return Promise.resolve(false);
            query=String(query || '').trim();
            if(!query) return Promise.resolve(false);
            const exact=data.Cards.index.find(key=>key.toLowerCase()===query.toLowerCase());
            if(!exact && !model.CountIdentifireNameSearchMatches(query)) { status.textContent='No names found for "'+query+'".'; return Promise.resolve(false); }
            name.value=query;
            model._identifireSelectorSearchQueries.card_names=exact?(data.Cards[exact].card_name||query):query;
            return refresh(exact||selected,!exact).then(()=>true);
        }
        form.onsubmit=event=>{
            event.preventDefault();
            searchName(name.value.trim() || 'Dragon').catch(error=>{if(current()) status.textContent=error.message;});
        };
        let ready=start();
        pub.onchange=()=>{ready=change(pub.value);};
        retry.onclick=()=>{ready=archive && pub.value ? change(pub.value) : start();};
        return {
            async suggestName(candidates, stillCurrent=()=>true) {
                await ready;
                if(!current() || !stillCurrent() || !model || !data) return '';
                // Exact normalized OCR names only; never select a fuzzy guess as a confirmed print.
                const normal=value=>model.NormalizeRecognitionText(value);
                const names=new Map();
                for(const key of data.Cards.index) {
                    const label=data.Cards[key]?.card_name || data.Cards[key]?.name || '';
                    if(label && !names.has(normal(label))) names.set(normal(label),label);
                }
                for(const candidate of candidates || []) {
                    const label=names.get(normal(candidate.text || candidate));
                    if(label && stillCurrent() && current() && await searchName(label)) {
                        if(current() && stillCurrent()) status.textContent='OCR name suggestion — verify the year and set against the scan.';
                        return label;
                    }
                }
                return '';
            }
        };
    }
    return {load,codes,publisher,search,selectorModel,mount};
})();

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
    this.FillUCIPanel();
    this.gCinter.UpdateStatus('Loading public UCReg Registry…');
    try {
        const archive = await PublicRegistrySearch.load(this.gCinter);
        if (epoch !== this.publicRegistryEpoch) return false;
        this.publicRegistryArchive = archive;
        const plugins = this.GetRegistryPlugins();
        if (!plugins.length) throw new Error('Public archive contains no publisher Cards.csv entries');
        const current = this.gCinter.GetCurrentUCI();
        const selected = plugins.find(item => current && item.publisher_code === current.publisher) || plugins.find(item => item.publisher_code === 'WIZCST') || plugins[0];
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
        this.gCinter.UpdateStatus('Loading public Registry: ' + publisher);
        const data = await PublicRegistrySearch.publisher(this.gCinter, this.publicRegistryArchive, publisher);
        if (epoch !== this.publicRegistryEpoch) return false;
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


// Registry and Identifire share the existing Cinter3D Card.gltf renderer.
class RegistryCardView {
    constructor(host, cinter, options={}) {
        this.host=host; this.epoch=0; this.disposed=false; this.options=options;
        const canvas=options.canvas || document.createElement('canvas'); canvas.setAttribute('aria-label','Interactive 3D Card'); canvas.tabIndex=0;
        const status=document.createElement('p'); status.className='registry-card-status'; status.setAttribute('role','status'); status.textContent='Loading Card viewer…';
        const reset=document.createElement('button'); reset.className='registry-card-fit filter-chip'; reset.type='button'; reset.textContent='Fit Card'; reset.onclick=()=>this.fit();
        const retry=document.createElement('button'); retry.className='registry-card-retry filter-chip'; retry.type='button'; retry.textContent='Retry image'; retry.hidden=true;
        retry.onclick=()=>this.show(this.url,this.key);
        host.replaceChildren(canvas,status,reset,retry); this.status=status; this.retry=retry;
        this.viewer=new Cinter3D(cinter);
        this.ready=this.viewer.InitializePublicCardPreview(canvas).then(()=>{
            if (!this.disposed) {this.status.textContent=options.emptyText || 'Select a Registry Card.'; this.fit();}
        }).catch(error=>{if (!this.disposed) {this.status.textContent='3D viewer unavailable: '+error.message; this.viewer.destroy();} throw error;});
        this.ready.catch(()=>{}); // selection also reports initialization failure
        this.resizeObserver=new ResizeObserver(()=>{if(!this.disposed && this.viewer.engine && this.viewer.scene) {this.viewer.engine.resize(); if(this.viewer.GetPrimaryCardPreviewMeshes().some(mesh=>/card[._ -]front/i.test(mesh.name))) this.fit();}});
        this.resizeObserver.observe(host);
        this.removeObserver=new MutationObserver(()=>{if(!host.isConnected) this.dispose();});
        this.removeObserver.observe(document.body,{childList:true,subtree:true});
    }
    fit() { if(!this.disposed && this.viewer.scene && this.viewer.GetPrimaryCardPreviewMeshes().some(mesh=>/card[._ -]front/i.test(mesh.name))) this.viewer.FitPublicCardPreview(); }
    async show(url,key) {
        if(this.disposed) return;
        this.url=url; this.key=key; const epoch=++this.epoch;
        this.retry.hidden=true; this.status.textContent='Loading Card…';
        try {
            await this.ready;
            if(this.disposed || epoch!==this.epoch) return;
            this.status.textContent='Loading Card image…';
            const source=(window.CINTERFORGE_LIVE_HUGO===true || window.CINTERFORGE_ACCOUNT_GATEWAY===true) && !this.options.localImage ? '/api/universe/public-image?url='+encodeURIComponent(url) : url;
            const fail=error=>{if(!this.disposed && epoch===this.epoch) {this.status.textContent='Card image unavailable: '+key+' — '+error.message; this.retry.hidden=false;}};
            const accepted=this.viewer.SetPrimaryCardImageURL(source,{publicCard:true,onLoad:()=>{
                if(!this.disposed && epoch===this.epoch) {this.status.textContent=''; this.retry.hidden=true; this.fit();}
            },onError:fail});
            if(!accepted) fail(new Error('No Card front mesh or image URL'));
        } catch(error) {if(!this.disposed && epoch===this.epoch) this.status.textContent='3D viewer unavailable: '+error.message;}
    }
    dispose() {
        if(this.disposed) return;
        this.disposed=true; this.epoch++;
        this.resizeObserver?.disconnect(); this.removeObserver?.disconnect(); this.viewer?.destroy();
    }
}

UniverseWorkspace.prototype.BindUCRegPages = function () {
    const root = document.querySelector('.universe-workspace');
    if (!root) return;
    const nav = root.querySelectorAll('[data-ucreg-tab]');
    const pages = root.querySelector('[data-ucreg-pages]');
    const registry = root.querySelector('[data-ucreg-registry]');
    const searchPanel = root.querySelector('[data-public-registry-search]');
    let pageEpoch = 0;
    const show = tab => {
        if (!root.isConnected) return;
        nav.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.ucregTab === tab)));
        root.querySelectorAll('[data-ucreg-page]').forEach(page => { page.hidden = page.dataset.ucregPage !== tab; });
        pages.hidden = tab === 'registry'; registry.hidden = tab !== 'registry';
        const page = ++pageEpoch;
        this.registryCardView?.dispose(); this.registryCardView=null;
        this.publicRegistryEpoch++;
        this.gCinter.InitializeStage();
        const zoomify = document.getElementById('ZoomifyContainerMaster'); if (zoomify) zoomify.style.display = 'none';
        const splash = document.getElementById('SplashFrame'); if (splash) splash.style.display = 'none';
        if (tab === 'registry') {
            this.registryCardView = new RegistryCardView(registry.querySelector('[data-registry-card-stage]'), this.gCinter);
            PublicRegistrySearch.mount(searchPanel, this.gCinter, {
                publisher:this.gCinter.GetCurrentUCI()?.publisher || this.publicRegistryPublisher || 'WIZCST',
                current:()=>page === pageEpoch && root.isConnected && !registry.hidden,
                select:(publisher,key,data,archive)=>{
                    if (page !== pageEpoch || !root.isConnected || registry.hidden) return;
                    this.publicRegistryArchive = archive;
                    this.publicRegistryData = {[publisher]:data};
                    this.publicRegistryPublisher = publisher;
                    this.publicRegistryError = '';
                    this.gCinter.SetCurrentRegistryCard(key);
                    this.FillOptions();
                }
            });
        } else {
            if (this.playTimer !== undefined) { clearInterval(this.playTimer); this.playTimer = undefined; }
            if (tab === 'login') this.RefreshUCRegAccount(root);
        }
    };
    nav.forEach(button => button.addEventListener('click', () => show(button.dataset.ucregTab)));
    const form = root.querySelector('[data-ucreg-login]');
    const signout = root.querySelector('[data-ucreg-logout]');
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const button = form.querySelector('button');
        button.disabled = true;
        try {
            await this.gCinter.Accounts.login(form.elements.email.value, form.elements.password.value);
            form.elements.password.value = '';
            await this.RefreshUCRegAccount(root);
        } catch (error) {
            root.querySelector('[data-ucreg-account-status]').textContent = error.message;
        } finally { button.disabled = false; }
    });
    root.querySelector('[data-ucreg-retry-account]').addEventListener('click', () => this.RefreshUCRegAccount(root, true));
    signout.addEventListener('click', async () => {
        try {
            await this.gCinter.Accounts.logout();
            this.ucRegSession = null;
            await this.RefreshUCRegAccount(root);
        } catch (error) { root.querySelector('[data-ucreg-account-status]').textContent = error.message; }
    });
    const passwordForm = root.querySelector('[data-ucreg-password]');
    if (passwordForm) passwordForm.addEventListener('submit', async event => {
        event.preventDefault();
        const account = this.ucRegSession;
        if (!account) return;
        const button = passwordForm.querySelector('button');
        button.disabled = true;
        try {
            await this.UCRegRequest('/api/v1/auth/password', {
                current_password: passwordForm.elements.current_password.value,
                new_password: passwordForm.elements.new_password.value
            }, account.csrf_token);
            passwordForm.reset();
            await this.RefreshUCRegAccount(root, true);
            root.querySelector('[data-ucreg-account-status]').textContent = 'Password changed. Sign in again.';
        } catch (error) { root.querySelector('[data-ucreg-account-status]').textContent = error.message; }
        finally { button.disabled = false; }
    });
    const userForm = root.querySelector('[data-ucreg-create-user]');
    userForm.addEventListener('submit', async event => {
        event.preventDefault();
        const status = root.querySelector('[data-ucreg-user-status]');
        const button = userForm.querySelector('button');
        button.disabled = true;
        try {
            await this.UCRegRequest('/api/manage_users.php', {action: 'create', email: userForm.elements.email.value,
                password: userForm.elements.password.value, role: userForm.elements.role.value, is_active: 1}, this.ucRegSession.csrf_token);
            userForm.reset();
            status.textContent = 'User created.';
            await this.RefreshUCRegUsers(root);
        } catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
    });
    root.querySelector('[data-ucreg-refresh-account]').addEventListener('click', () => this.RefreshUCRegAccount(root, true));
    const licenseForm = root.querySelector('[data-ucreg-license-form]');
    licenseForm.addEventListener('submit', async event => {
        event.preventDefault();
        const status = root.querySelector('[data-ucreg-license-status]');
        const action = event.submitter?.value;
        if (!['grant', 'revoke'].includes(action) || !this.ucRegSession || !this.ucRegLicenseUser) return;
        const selected = this.ucRegLicenseUser;
        const session = this.ucRegSession;
        const buttons = Array.from(licenseForm.querySelectorAll('button'));
        buttons.forEach(button => { button.disabled = true; });
        try {
            const result = await this.UCRegRequest('/api/v1/admin/licenses', {
                action, id: selected.id, sku: licenseForm.elements.sku.value,
                reason: licenseForm.elements.reason.value
            }, session.csrf_token);
            if (root.isConnected && this.ucRegSession?.csrf_token === session.csrf_token && this.ucRegLicenseUser === selected) {
                this.RenderUCRegLicenses(root, result);
                status.textContent = result.changed ? 'License updated.' : 'No change to manual grants.';
                licenseForm.elements.reason.value = '';
            }
            // Even if navigation closed the admin panel, refresh the same
            // authenticated session after its own grant/revoke commits.
            if (selected.id === session.id && this.gCinter.Accounts.state.account?.csrf_token === session.csrf_token) {
                await this.gCinter.Accounts.refresh({fresh: true});
            }
        } catch (error) { if (this.ucRegLicenseUser === selected) status.textContent = error.message; }
        finally { buttons.forEach(button => { button.disabled = false; }); }
    });
    const recoveryForm = root.querySelector('[data-ucreg-recovery]');
    if (recoveryForm) recoveryForm.addEventListener('submit', async event => {
        event.preventDefault();
        const selected = this.ucRegLicenseUser, account = this.ucRegSession;
        if (!selected || account?.role !== 'admin') return;
        const button = recoveryForm.querySelector('button'), status = recoveryForm.querySelector('[data-ucreg-recovery-status]');
        button.disabled = true;
        try {
            const result = await this.UCRegRequest('/api/v1/admin/recovery', {
                id:selected.id,current_password:recoveryForm.elements.current_password.value,
                new_password:recoveryForm.elements.new_password.value,reason:recoveryForm.elements.reason.value
            },account.csrf_token);
            recoveryForm.reset();
            status.textContent = 'Account recovered. Removed ' + result.identities_revoked + ' linked identities.';
            if (selected.id === account.id) await this.RefreshUCRegAccount(root, true);
        } catch(error) { status.textContent = error.message; }
        finally { button.disabled = false; }
    });
    // Keep the open account page free of stale ownership after expiry, account
    // changes or grants from another browser. Detach on workspace removal.
    const onAccount = () => {
        if (!root.isConnected) { window.removeEventListener('cinterforge-account-changed', onAccount); return; }
        const current = this.gCinter.Accounts.state;
        const previous = this.ucRegSession;
        if (current.status !== 'authenticated' || !previous ||
            previous.csrf_token !== current.account.csrf_token ||
            JSON.stringify(previous.owned_skus) !== JSON.stringify(current.account.owned_skus) ||
            JSON.stringify(previous.entitlements) !== JSON.stringify(current.account.entitlements) ||
            JSON.stringify(previous.connected_providers) !== JSON.stringify(current.account.connected_providers)) {
            if (!root.querySelector('[data-ucreg-page=login]').hidden)
                void this.RenderUCRegAccountState(root, current);
            else this.ucRegSession = null;
        } else if (!root.querySelector('[data-ucreg-page=login]').hidden) {
            // A changed snapshot may invalidate an in-flight provider query even
            // when ownership and the session itself have not changed.
            void this.RenderUCRegProviders(root, current);
        }
    };
    if (this.ucRegAccountListener) window.removeEventListener('cinterforge-account-changed', this.ucRegAccountListener);
    this.ucRegAccountListener = onAccount;
    window.addEventListener('cinterforge-account-changed', onAccount);
    show(new URLSearchParams(window.location.search).get('account') === '1' ? 'login' : 'home');
};

UniverseWorkspace.prototype.UCRegRequest = function (path, body, csrf) {
    return this.gCinter.Accounts.request(path, body, csrf);
};

UniverseWorkspace.prototype.RefreshUCRegAccount = async function (root, fresh = false) {
    await this.gCinter.Accounts.refresh({fresh});
    if (root.isConnected) await this.RenderUCRegAccountState(root, this.gCinter.Accounts.state);
};

UniverseWorkspace.prototype.RenderUCRegAccountState = async function (root, state) {
    if (!root.isConnected) return;
    const status = root.querySelector('[data-ucreg-account-status]');
    const form = root.querySelector('[data-ucreg-login]');
    const logout = root.querySelector('[data-ucreg-logout]');
    const users = root.querySelector('[data-ucreg-users]');
    form.hidden = logout.hidden = users.hidden = true;
    root.querySelector('[data-ucreg-retry-account]').hidden = state.status !== 'offline';
    root.querySelector('[data-ucreg-account-heading]').textContent = state.status === 'authenticated' ? 'Your CinterForge account' : 'Welcome to CinterForge';
    root.querySelector('[data-ucreg-owned]').hidden = true;
    root.querySelector('[data-ucreg-license-panel]').hidden = true;
    root.querySelector('[data-ucreg-user-rows]').replaceChildren();
    this.ucRegLicenseUser = null;
    this.ucRegSession = state.account || null;
    const passwordForm = root.querySelector('[data-ucreg-password]');
    if (passwordForm) passwordForm.hidden = state.status !== 'authenticated';
    void this.RenderUCRegProviders(root, state);
    if (state.status === 'authenticated') {
        const account = this.ucRegSession;
        status.textContent = account.email + ' · ' + account.cinterforge_id + ' · ' + account.role;
        logout.hidden = false;
        this.RenderUCRegOwned(root, account);
        if (account.role === 'admin') {
            users.hidden = false;
            try { await this.RefreshUCRegUsers(root); }
            catch (error) { if (this.ucRegSession === account && root.isConnected) root.querySelector('[data-ucreg-user-status]').textContent = error.message; }
        }
    } else if (state.status === 'anonymous' || state.status === 'expired') {
        status.textContent = state.status === 'expired' ? 'Session expired. Sign in again.' : 'Sign in with your email or a previously connected service.';
        form.hidden = false;
    } else status.textContent = state.error || 'Checking account…';
};

UniverseWorkspace.prototype.RenderUCRegProviders = async function (root, state) {
    const panel = root.querySelector('[data-ucreg-federation]');
    if (!panel) return;
    // The authored provider catalog is always visible. Only the server can
    // advertise usable providers; a missing/failed discovery never enables one.
    const render = this.ucRegProviderRender = {};
    const current = () => root.isConnected && this.ucRegProviderRender === render && this.gCinter.Accounts.state === state;
    const account = state.status === 'authenticated' ? state.account : null;
    const ready = !!account || ['anonymous','expired'].includes(state.status);
    const connected = new Set(account?.connected_providers || []);
    const controls = Array.from(panel.querySelectorAll('[data-ucreg-provider]'));
    controls.sort((a,b) => Number(a.dataset.order) - Number(b.dataset.order));
    const password = panel.querySelector('[data-ucreg-link-password]');
    const input = password.querySelector('input');
    const status = panel.querySelector('[data-ucreg-provider-status]');
    const heading = panel.querySelector('[data-ucreg-provider-heading]');
    const linked = panel.querySelector('[data-ucreg-linked]');
    const active = panel.querySelector('[data-ucreg-provider-buttons]');
    const other = panel.querySelector('[data-ucreg-unavailable-buttons]');
    const details = panel.querySelector('[data-ucreg-unavailable]');
    const actionLabel = button => (account ? 'Connect ' : 'Sign in with ') + button.dataset.label;
    const present = (button, available, isLinked, badge) => {
        button.querySelector('[data-ucreg-provider-label]').textContent = available && !isLinked ? actionLabel(button) : button.dataset.label;
        button.querySelector('[data-ucreg-provider-badge]').textContent = badge;
        (available || isLinked ? active : other).appendChild(button);
    };
    panel.hidden = false;
    heading.textContent = account ? 'Connected services' : 'Sign in with a connected service';
    linked.textContent = account ? 'Connect a service to use it with this account.' : 'Use a service you have already connected to your CinterForge account.';
    password.hidden = true;
    input.value = '';
    for (const button of controls) {
        button.disabled = true;
        button.onclick = null;
        const isLinked = connected.has(button.dataset.ucregProvider);
        present(button, false, isLinked, isLinked ? 'Connected' : 'Unavailable');
    }
    details.hidden = controls.every(button => connected.has(button.dataset.ucregProvider));
    status.textContent = ready ? 'Checking provider availability…' : state.status === 'offline' ? 'Provider availability could not be checked. Reconnect to try again.' : 'Checking account…';
    if (!ready) return;
    let result;
    try {
        result = await this.UCRegRequest('/api/v1/auth/providers');
        if (!Array.isArray(result.providers)) throw new Error('Invalid provider response');
    } catch (_) {
        if (current()) status.textContent = 'Provider availability could not be checked. Reopen Login to try again.';
        return;
    }
    if (!current()) return;
    const configured = new Set(result.providers);
    const enabled = [];
    for (const button of controls) {
        const provider = button.dataset.ucregProvider;
        const available = configured.has(provider);
        const isLinked = connected.has(provider);
        const reason = provider === 'interserver' ? 'Not supported yet' : 'Not configured';
        present(button, available, isLinked, isLinked ? 'Connected' : available ? '' : reason);
        if (!available || isLinked) continue;
        button.disabled = false;
        enabled.push(button);
        button.onclick = async () => {
            if (!current() || button.disabled) return;
            enabled.forEach(control => { control.disabled = true; });
            try {
                const response = await this.UCRegRequest('/api/v1/auth/start', {
                    provider, mode:account ? 'link' : 'login',
                    ...(account ? {current_password:input.value} : {})
                }, account?.csrf_token);
                if (!current()) return;
                input.value = '';
                if (window.CINTERFORGE_DESKTOP_HOST === true) {
                    if (!/^[A-Za-z0-9_-]{64}$/.test(response.claim || '')) throw new Error('Invalid browser sign-in response');
                    status.textContent = 'Complete authorization in your browser, then return to Terminal. Reopen Login to retry if you cancel.';
                    const expires = Date.now() + 600000;
                    while (current() && Date.now() < expires) {
                        await new Promise(resolve => setTimeout(resolve, 1000));
                        if (!current()) return;
                        const result = await this.UCRegRequest('/api/v1/auth/native/claim', {claim:response.claim});
                        if (result.status === 'complete') {
                            await this.RefreshUCRegAccount(root, true);
                            return;
                        }
                        if (result.status !== 'pending') throw new Error('Invalid authorization result');
                    }
                    if (current()) throw new Error('Browser authorization expired. Try again.');
                } else {
                    window.location.assign(response.url);
                }
            } catch (error) {
                if (!current()) return;
                root.querySelector('[data-ucreg-account-status]').textContent = error.message;
                enabled.forEach(control => { control.disabled = false; });
            }
        };
    }
    details.hidden = controls.every(button => configured.has(button.dataset.ucregProvider) || connected.has(button.dataset.ucregProvider));
    password.hidden = !account || enabled.length === 0;
    status.textContent = enabled.length ? '' : account ? 'No additional sign-in services are available on this host.' : 'No external sign-in is available on this host. Use your email and password.';
};

UniverseWorkspace.prototype.RefreshUCRegUsers = async function (root) {
    const session = this.ucRegSession;
    if (!session || session.role !== 'admin') return;
    const result = await this.UCRegRequest('/api/manage_users.php', {action: 'read'}, session.csrf_token);
    if (!root.isConnected || this.ucRegSession !== session) return;
    const rows = root.querySelector('[data-ucreg-user-rows]');
    rows.replaceChildren();
    for (const user of result.data) {
        const row = rows.insertRow();
        for (const value of [user.cinterforge_id, user.email, user.role, user.is_active ? 'Yes' : 'No']) {
            row.insertCell().textContent = value || '—';
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Manage';
        button.addEventListener('click', () => this.OpenUCRegLicenses(root, user));
        row.insertCell().appendChild(button);
    }
};


// The server, not the browser, expands product bundles and computes ownership.
UniverseWorkspace.prototype.RenderUCRegOwned = function (root, account) {
    root.querySelector('[data-ucreg-owned]').hidden = false;
    root.querySelector('[data-ucreg-owned-skus]').textContent = 'Owned products: ' + ((account.owned_skus || []).join(', ') || 'None');
    root.querySelector('[data-ucreg-effective]').textContent = 'Paid capabilities: ' + ((account.entitlements || []).join(', ') || 'None');
};

UniverseWorkspace.prototype.OpenUCRegLicenses = async function (root, user) {
    const session = this.ucRegSession;
    if (!session || session.role !== 'admin') return;
    this.ucRegLicenseUser = user;
    const recovery = root.querySelector('[data-ucreg-recovery]');
    if (recovery) { recovery.reset(); recovery.querySelector('[data-ucreg-recovery-status]').textContent = ''; }
    const panel = root.querySelector('[data-ucreg-license-panel]');
    const form = panel.querySelector('form');
    const status = root.querySelector('[data-ucreg-license-status]');
    panel.hidden = false;
    form.hidden = true;
    root.querySelector('[data-ucreg-license-title]').textContent = 'Licenses — ' + user.email + ' · ' + user.cinterforge_id;
    root.querySelector('[data-ucreg-license-summary]').textContent = '';
    root.querySelector('[data-ucreg-license-history]').replaceChildren();
    status.textContent = 'Loading licenses…';
    try {
        const result = await this.UCRegRequest('/api/v1/admin/licenses', {action: 'read', id: user.id}, session.csrf_token);
        if (!root.isConnected || this.ucRegSession !== session || this.ucRegLicenseUser !== user) return;
        this.RenderUCRegLicenses(root, result);
        form.hidden = false;
        status.textContent = '';
    } catch (error) { if (this.ucRegLicenseUser === user) status.textContent = error.message; }
};

UniverseWorkspace.prototype.RenderUCRegLicenses = function (root, result) {
    const labels = {code:'Code', publisher:'Publisher', voxel:'Voxel', media:'Media', identifire:'Identifire', vault:'Vault', developer:'Developer Pack', designer:'Designer Pack', collectors:'Collectors Pack', studio:'Studio Collection'};
    const label = sku => labels[sku] || sku;
    const list = values => (values || []).map(label).join(', ') || 'None';
    root.querySelector('[data-ucreg-license-summary]').textContent = 'Manual grants: ' + list(result.manual_skus) + ' · Paid purchases: ' + list(result.paid_skus) + ' · Effective capabilities: ' + list(result.entitlements);
    const select = root.querySelector('[data-ucreg-license-form] select');
    const previous = select.value;
    select.replaceChildren();
    for (const sku of Object.keys(labels).filter(key => Object.hasOwn(result.products, key))) {
        const option = document.createElement('option');
        option.value = sku;
        option.textContent = label(sku) + (result.manual_skus.includes(sku) ? ' — manual grant' : '');
        select.appendChild(option);
    }
    if (Object.hasOwn(result.products, previous)) select.value = previous;
    const body = root.querySelector('[data-ucreg-license-history]');
    body.replaceChildren();
    const date = value => new Date(value * 1000).toLocaleString();
    for (const grant of result.history) {
        const row = body.insertRow();
        row.insertCell().textContent = label(grant.sku);
        row.insertCell().textContent = date(grant.granted_at) + ' · ' + grant.granted_by + ' · ' + grant.grant_reason;
        row.insertCell().textContent = grant.revoked_at === null ? 'Active' : date(grant.revoked_at) + ' · ' + grant.revoked_by + ' · ' + grant.revoke_reason;
    }
};
