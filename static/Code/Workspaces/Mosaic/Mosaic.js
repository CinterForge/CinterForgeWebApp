/*

MosaicWorkspace - Class that governs the Mosaics Workspace.

*/


MosaicWorkspace = function () {
};

MosaicWorkspace.prototype = {
	constructor: MosaicWorkspace,
	init: function (cinter, properties, callback) {
		this.properties = properties
		console.log("Initialize Mosaic Workspace");
		this.gCinter = cinter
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

	FillOptions: function () {
		this.gCinter.ShowZoomify();
		CinterZoomify.UpdateZoomifyView();
		var uci = this.gCinter.GetCurrentUCI()
		if (uci != undefined) {
			this.FillUCIPanel()
			this.LoadUCIIntoZoomify(uci.getCardUCIString())
		}
	},
	HandleCommand: function (commandDict) {
		if (commandDict.title == "Play") {
			return this.Play()
		} else if (commandDict.title == "Next") {
			return this.Next()
		} else if (commandDict.title == "Prev") {
			return this.Prev()
		} else {
			console.log("MosaicWorkspace Handle Command " + commandDict.value)
			this.gCinter.SetUCI(commandDict.value)
			this.FillOptions()
		}
	},
	HandleEvent: function (cinter, e) {
		if (e == null)
			return;
		console.log("MosaicWorkspace.js HandleEvent = " + e.type + "," + e.keyCode);
		if (e.type == "enter") {
			this.gCinter.gUCIMode = "view"
			this.FillOptions()
		}
		return false;
	},
	Play: function () {
		console.log("MosaicWorkspace.js Play")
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
		console.log("MosaicWorkspace.js Next")

		var currentViewerUCI = this.gCinter.GetCurrentUCI()
		let curentCardRegistry = this.gCinter.gUCRegData[currentViewerUCI.publisher]
		if (curentCardRegistry == undefined) {
			return
		}
		let cardIndexList = curentCardRegistry["Cards"]["index"]
		let index = Math.floor(Math.random() * (cardIndexList.length - 1))
		let uci_string = cardIndexList[index]
		let new_uci = new UCI(uci_string)
		this.gCinter.SetUCI(new_uci)
		this.FillOptions()
	},
	Prev: function () {
		//It's all random right now anyway
		console.log("MosaicWorkspace.js Prev")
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
	LoadUCIIntoZoomify: function (uci_string) {
		var uci = new UCI(uci_string)
		var demo = true

		this.serviceHost = (window.location && window.location.hostname) ? window.location.hostname : "127.0.0.1";
		this.viewerServiceBase = this.gCinter.GetViewerServiceBase()
		if (demo) {
			var texture_url_demo = this.viewerServiceBase + "/data?/Registry/" + uci.publisher + "/Images/" + uci.year + "/" + uci.set_code + "/" + encodeURIComponent(uci_string) + ".jpg"
			console.log("Requesting " + texture_url_demo)
			//Single card
			this.gCinter.UpdateStatus("Current Card: " + uci)
			var zoomifyParameters = CinterZoomify.GenerateZoomifyPOIs();
			let Z = parent.window.Z
			// zoom = Z.Viewport.getZoom(true)*50;
			// x = Z.Viewport.getX();
			// y = Z.Viewport.getY();
			zoom = 50;//Z.Viewport.getZoom(true)*50;
			x = 0;//Z.Viewport.getX();
			y = 0;//Z.Viewport.getY();

			Z.showImage("ZoomifyContainerMaster", texture_url_demo, zoomifyParameters);
		} else {
			var image_index = 0
			var offset = 0
			var length = 0
			var texture_url = "https://ucreg.io/uci/?"
			var gltf_json;
			var card_index = 2
			var Universe_url = "https://ucreg.io/reg/"
			var card_parts = uci.split(".")
			var gltf_path = Universe_url + card_parts[0] + "/" + card_parts[1] + "/" + card_parts[2] + "/" + card_parts[3] + "/"
			var gltf_file = card_parts[0] + "." + card_parts[1] + "." + card_parts[2] + "." + card_parts[3] + ".gltf"
			var uci_short = card_parts[0] + "." + card_parts[1] + "." + card_parts[2] + "." + card_parts[3] + "." + card_parts[4]
			this.gCinter.UpdateStatus("Loading: " + uci + "...")
			var language = card_parts[5]
			var self = this
			this.getJSON(gltf_path + gltf_file, function (err, gltf) {
				if (err !== null) {
					console.log(err)
				} else {
					// console.log(gltf)
					gltf_json = gltf
					if (card_parts.length == 4) {
						//set
						texture_url_2 = texture_url + gltf.images[card_index].uri
						var zoomifyParameters = CinterZoomify.GenerateZoomifyPOIs();
						Z.showImage("ZoomifyContainerMaster", texture_url_2, zoomifyParameters);
						self.gCinter.UpdateStatus("Animating Set: " + uci_short)
					} else {
						//Single card
						self.gCinter.UpdateStatus("Current Card: " + uci)
						for (image_index = 0; image_index < gltf.images.length; image_index++) {
							// console.log(gltf.images[image_index])
							if (gltf.images[image_index].uri.includes(uci_short) && gltf.images[image_index].uri.includes('.' + language + '.')) {
								texture_url_2 = texture_url + gltf.images[image_index].uri

								var zoomifyParameters = CinterZoomify.GenerateZoomifyPOIs();
								let Z = parent.window.Z
								// zoom = Z.Viewport.getZoom(true)*50;
								// x = Z.Viewport.getX();
								// y = Z.Viewport.getY();
								zoom = 50;//Z.Viewport.getZoom(true)*50;
								x = 0;//Z.Viewport.getX();
								y = 0;//Z.Viewport.getY();

								Z.showImage("ZoomifyContainerMaster", texture_url_2, zoomifyParameters);

							}
						}
					}
				}
			});
		}
	},

	FillOptGroup: function (menuID, groupID, itemsArray, defaultValue, keysArray) {
		document.getElementById(groupID).innerText = "";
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
			document.getElementById(groupID).appendChild(oOption);
		}
		document.getElementById(menuID).value = defaultValue;
	},


	FillUCIPanel: function () {
		// typeArray.push("Recognize Card...");

		console.log("FillUCIPanel called")

		var currentViewerUCI = this.gCinter.GetCurrentUCI()
		console.log(currentViewerUCI.getCardUCIString())

		var uci_data = this.gCinter.gUCRegData[currentViewerUCI.publisher]["Cards"][currentViewerUCI.getCardUCIString()]

		var currentYear = String(currentViewerUCI.year)
		var currentSet = uci_data.set_name + ' (' + currentViewerUCI.set_code + ')'
		var currentPubUCI = ""
		var currentYearUCI = ""
		var currentSetUCI = ""
		var publisherFirstUCIArray = []
		for (var currentPublisherIndex = 0; currentPublisherIndex < this.properties.types.length; currentPublisherIndex++) {
			var code = this.properties.types[currentPublisherIndex].publisher_code;

			let reg = this.gCinter.gUCRegData[code]
			let card_list = reg["Cards"]["index"]
			var year = "2025"
			let setList1 = reg["Sets"][year]



			for (var set_uci in setList1) {
				if (code == currentViewerUCI.publisher) {
					publisher_code = code
					currentPubUCI = card_list[setList1[set_uci].set_offset]
				}

				publisherFirstUCIArray.push(card_list[setList1[set_uci].set_offset])
				break
			}
		}

		var typeArray = new Array();
		for (var i = 0; i < this.properties.types.length; i++) {
			typeArray.push(this.properties.types[i].name);
		}

		//menuID, groupID, itemsArray, defaultValue
		let curentCardRegistry = this.gCinter.gUCRegData[currentViewerUCI.publisher]
		if (curentCardRegistry == undefined) {
			return
		}
		let cardIndexList = curentCardRegistry["Cards"]["index"]
		let setList = curentCardRegistry["Sets"][currentYear]

		let startYear = Number(curentCardRegistry.startYear)
		var yearArray = new Array()
		var firstCardInYearArray = new Array()
		for (var y = startYear; y <= 2025; y++) {
			let setList1 = curentCardRegistry["Sets"][String(y)]
			for (var set_uci in setList1) {
				let uci_string = cardIndexList[setList1[set_uci].set_offset]
				firstCardInYearArray.push(uci_string)
				if (String(y) == currentYear) {
					currentYearUCI = uci_string
				}
				break
			}
			yearArray.push(String(y))
		}

		var setArray = new Array()
		var set_offset = 0
		var set_count = 0

		// console.log(setList)
		var setUCIArray = []
		for (var set in setList) {
			let set_uci = set
			if (!set_uci.includes(currentViewerUCI.publisher)) {
				continue
			}
			let set_name = setList[set].set_name + ' (' + setList[set].set_code + ')'
			setArray.push(set_name)
			let offset = setList[set_uci].set_offset
			if (currentViewerUCI.set_code == setList[set].set_code) {
				set_offset = offset
				set_count = setList[set_uci].set_count
				currentSetUCI = cardIndexList[offset];
			}
			setUCIArray.push(cardIndexList[offset])
		}
		// setArray.sort()
		console.log(currentSet)

		cardNameArray = []
		cardUCIArray = []
		yearUCIArray = []
		typeUCIArray = []
		var cardNameAndNumber = uci_data.uci.number + ' ' + uci_data.card_name + ' (' + uci_data.uci.language + ')'
		console.log(cardNameAndNumber)

		for (var card_index = set_offset; card_index < set_offset + set_count; card_index++) {
			let uci_string = cardIndexList[card_index]
			if (uci_string == undefined) {
				continue
			}

			// console.log(uci_string)
			let pubObj = this.gCinter.gUCRegData[currentViewerUCI.publisher]
			let cardName = pubObj["Cards"][uci_string].card_name
			let uci = new UCI(uci_string)
			let cardNumber = uci.number
			let lang = uci.language

			cardNameArray.push(cardNumber + ' ' + cardName + ' (' + lang + ')')
			cardUCIArray.push(uci_string)
		}

		this.FillOptGroup("Types", "TypeNames", typeArray, currentPubUCI, publisherFirstUCIArray);
		this.FillOptGroup("Years", "YearNames", yearArray, currentYearUCI, firstCardInYearArray);
		this.FillOptGroup("Sets", "SetNames", setArray, currentSetUCI, setUCIArray);
		this.FillOptGroup("Cards", "CardNames", cardNameArray, uci_data.uci.getCardUCIString(), cardUCIArray);
	}

}

