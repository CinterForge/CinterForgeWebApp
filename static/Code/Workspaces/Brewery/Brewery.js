/*
BreweryWorkspace - Empty scaffold workspace for environment authoring.
*/

BreweryWorkspace = function () {
	this.properties = {};
	this.gCinter = null;
	this.breweryState = {
		profile: "magic",
		selection: [],
		session: null,
		deck: null,
		dirty: false,
		dirtyReasons: [],
		workingTitle: ""
		, selectedCardId: ""
		, intent: { format: "standard", mode: "arena", color: "any", searchScope: "working-deck" }
		, query: window.CardQueryContract ? window.CardQueryContract.fromBreweryIntent({ format: "standard", mode: "arena", color: "any", searchScope: "working-deck" }, "magic") : null
		, zones: { "main-deck": [], sideboard: [] }
	};
	this._pendingBrewerySession = null;
	this._breweryCollisionDialog = null;
	this._boundHotkeyHandler = null;
};

BreweryWorkspace.prototype = {

	constructor: BreweryWorkspace,

	/*
	 * Normalize local and provider-enriched cards into the Brewery contract.
	 * The source card remains available so game-specific adapters can expand
	 * without changing the common Brewery surface.
	 */
	NormalizeCardMetadata: function (card) {
		card = card && typeof card === "object" ? card : {};
		var metadata = card.metadata && typeof card.metadata === "object" ? card.metadata : card;
		var snapshot = card.snapshot && typeof card.snapshot === "object" ? card.snapshot : {};
		var reference = card.reference && typeof card.reference === "object" ? card.reference : {};
		var referenceSnapshot = reference.snapshot && typeof reference.snapshot === "object" ? reference.snapshot : {};
		var sourceMetadata = metadata.source_metadata && typeof metadata.source_metadata === "object"
			? metadata.source_metadata
			: (metadata.sourceMetadata && typeof metadata.sourceMetadata === "object" ? metadata.sourceMetadata : {});
		var identity = metadata.identity && typeof metadata.identity === "object" ? metadata.identity : {};
		var gameplay = metadata.gameplay && typeof metadata.gameplay === "object" ? metadata.gameplay : (card.gameplay && typeof card.gameplay === "object" ? card.gameplay : {});
		var visual = metadata.visual && typeof metadata.visual === "object" ? metadata.visual : {};
		var imageCandidates = [visual.image_url, visual.imageUrl, visual.url, metadata.image_url, metadata.imageUrl, metadata.card_url, metadata.cardUrl, metadata.card_image_url, metadata.image_uri, metadata.card_uri, metadata.image_uris && metadata.image_uris.normal, card.image_url, card.imageUrl, card.card_url, card.cardUrl, card.card_image_url, card.image_uri, card.card_uri, snapshot.image_url, snapshot.imageUrl, snapshot.card_url, snapshot.cardUrl, snapshot.card_image_url, snapshot.image_uri, snapshot.card_uri, snapshot.image_uris && snapshot.image_uris.normal, reference.image_url, reference.imageUrl, reference.card_url, reference.cardUrl, reference.card_image_url, reference.image_uri, reference.card_uri, reference.image_uris && reference.image_uris.normal, referenceSnapshot.image_url, referenceSnapshot.imageUrl, referenceSnapshot.card_url, referenceSnapshot.cardUrl, referenceSnapshot.card_image_url, referenceSnapshot.image_uri, referenceSnapshot.card_uri, referenceSnapshot.image_uris && referenceSnapshot.image_uris.normal];
		var imageUrl = "";
		for (var imageIndex = 0; imageIndex < imageCandidates.length; imageIndex++) {
			var candidate = String(imageCandidates[imageIndex] || "").trim();
			if (candidate && !/^blob:/i.test(candidate)) { imageUrl = candidate; break; }
		}
		if (imageUrl && !visual.image_url) visual = Object.assign({}, visual, { image_url: imageUrl });
		var game = String(metadata.game || card.game || card.deck_game || reference.game || "magic").toLowerCase();
		var setCode = identity.set_code || metadata.set_code || metadata.set || card.set_code || card.set || "";
		var collectorNumber = identity.collector_number || metadata.collector_number || metadata.number || card.collector_number || "";
		var uci = card.uci || metadata.uci || "";
		var name = identity.name || metadata.name || metadata.displayName || card.name || card.title || card.displayName || snapshot.title || snapshot.card_name || snapshot.name || reference.name || reference.title || reference.displayName || referenceSnapshot.title || referenceSnapshot.card_name || referenceSnapshot.name || referenceSnapshot.displayName || "";
		if (String(name).trim().toLowerCase() === String(uci).trim().toLowerCase() || String(name).trim().toLowerCase() === (String(uci).trim().toLowerCase() + ".jpg")) name = "";

		return {
			schema_version: metadata.schema_version || "brewery.card.v1",
			game: game,
			identity: {
				uci: uci,
				name: name,
				set_code: setCode,
				collector_number: collectorNumber,
				language: identity.language || metadata.lang || card.language || ""
			},
			common: {
				type_line: gameplay.type_line || metadata.type_line || card.type_line || (card.common && card.common.type_line) || "",
				rarity: gameplay.rarity || metadata.rarity || "",
				keywords: gameplay.keywords || metadata.keywords || [],
				legalities: gameplay.legalities || metadata.legalities || {}
			},
			gameplay: gameplay,
			visual: visual,
			provenance: metadata.provenance || {
				provider: metadata.provider || sourceMetadata.provider || "local",
				retrieved_at: metadata.provider_retrieved_at || sourceMetadata.provider_retrieved_at || ""
			},
			source_metadata: sourceMetadata,
			game_data: {
				magic: game === "magic" ? gameplay : {}
			},
			quantity: Math.max(1, parseInt(card.count || card.quantity || metadata.count || metadata.quantity || snapshot.count || 1, 10) || 1),
			source_card: card
		};
	},

	NormalizeCards: function (cards) {
		if (!Array.isArray(cards)) return [];
		var self = this;
		var normalized = [];
		var byIdentity = {};
		cards.forEach(function (card) {
			var next = card && card.identity && card.quantity !== undefined ? card : self.NormalizeCardMetadata(card);
			var identity = next.game + "|" + (next.identity.uci || next.identity.name) + "|" + next.identity.set_code + "|" + next.identity.collector_number;
			if (!byIdentity[identity]) {
				byIdentity[identity] = next;
				normalized.push(next);
				return;
			}
			byIdentity[identity].quantity += next.quantity;
		});
		return normalized;
	},

	MergeBreweryCards: function (currentCards, incomingCards) {
		return this.NormalizeCards((Array.isArray(currentCards) ? currentCards : []).concat(Array.isArray(incomingCards) ? incomingCards : []));
	},

	/*
	DRAWER LOOKUP CANONICALIZATION (Brewery):
	- Canonical runtime names are drawer-based (`left-drawer/right-drawer`).
	- Use drawer-first runtime method names throughout.
	*/
	drawerIdForSide: function (side) {
		return side === 'right' ? 'right-drawer' : 'left-drawer';
	},

	drawerSelectorForSide: function (side) {
		if (side === 'right') return '#right-drawer, .right-drawer, [data-drawer="right"], [data-drawer-id="right-drawer"]';
		return '#left-drawer, .left-drawer, [data-drawer="left"], [data-drawer-id="left-drawer"]';
	},

	getDrawerElement: function (ws, side, explicitDrawerId) {
		var drawer = null;
		if (explicitDrawerId) {
			var drawerSelector = '[data-drawer-id="' + explicitDrawerId + '"]';
			if (ws && ws.querySelector) {
				drawer = ws.querySelector(drawerSelector);
				if (drawer) return drawer;
			}
			drawer = document.querySelector(drawerSelector);
			if (drawer) return drawer;
			drawer = document.getElementById(explicitDrawerId);
			if (drawer) return drawer;
		}
		drawer = document.getElementById(this.drawerIdForSide(side));
		if (drawer) return drawer;
		var selector = this.drawerSelectorForSide(side);
		if (!selector) return null;
		if (ws && ws.querySelector) {
			drawer = ws.querySelector(selector);
			if (drawer) return drawer;
		}
		return document.querySelector(selector);
	},

	toggleDrawer: function (side) {
		var ws = document.getElementById('brewery-wrapper');
		if (!ws) return false;

		var normalizedSide = side === "right" ? "right" : "left";
		var cls = normalizedSide === "left" ? "ws--no-left" : "ws--no-right";
		var btn = ws.querySelector('[data-brewery-toolbar] [data-toggle="' + normalizedSide + '"]');
		var drawerRef = btn
			? (btn.getAttribute('data-controls-drawer') || btn.getAttribute('aria-controls') || this.drawerIdForSide(normalizedSide))
			: this.drawerIdForSide(normalizedSide);
		var drawer = this.getDrawerElement(ws, normalizedSide, drawerRef);
		var willOpen = ws.classList.contains(cls);

		ws.classList.toggle(cls);
		try { if (btn) btn.setAttribute("aria-expanded", willOpen ? "true" : "false"); } catch (_) { }
		try { if (drawer) drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true'); } catch (_) { }

		return true;
	},

	init: function (cinter, properties, callback) {
		this.properties = properties || {};
		this.gCinter = cinter;
		this.BindBreweryToolbar();
		this.BindBreweryDeckActions();
		this.ConsumePendingBrewerySession();
		this.RenderBrewerySelectionSummary();

		if (typeof callback === "function") callback();
	},

	ConsumePendingBrewerySession: function () {
		if (!this.gCinter || typeof this.gCinter.ConsumeBrewerySession !== "function") return false;
		var pendingSession = this.gCinter.ConsumeBrewerySession();
		if (!pendingSession || !pendingSession.selection) return false;
		this.RequestBrewerySession(pendingSession, { source: "workspace-init" });
		return true;
	},

	BindBreweryToolbar: function () {
		var button = document.querySelector("#brewery-wrapper [data-brewery-add-cards]");
		if (!button || button.__breweryAddCardsBound) return;
		button.__breweryAddCardsBound = true;
		button.addEventListener("click", function (event) {
			try { event.preventDefault(); event.stopPropagation(); } catch (_) { }
			this.OpenBreweryCardPicker();
		}.bind(this));
	},

	BindBreweryDeckActions: function () {
		var root = document.querySelector("#brewery-wrapper [data-surface=\"deck-drawer\"]");
		if (!root) return;
		var trigger = root.querySelector("[data-brewery-deck-actions]");
		var menu = root.querySelector("[data-brewery-deck-actions-menu]");
		if (!trigger || !menu || trigger.__breweryDeckActionsBound) return;
		trigger.__breweryDeckActionsBound = true;
		var self = this;
		trigger.addEventListener("click", function (event) {
			event.preventDefault();
			var open = !menu.hidden;
			menu.hidden = open;
			trigger.setAttribute("aria-expanded", open ? "false" : "true");
			if (!open) {
				self.RenderBreweryDeckActions(menu);
			}
		});
		document.addEventListener("click", function (event) {
			if (!event.target.closest || event.target.closest("[data-brewery-deck-actions], [data-brewery-deck-actions-menu]")) return;
			menu.hidden = true;
			trigger.setAttribute("aria-expanded", "false");
		});
	},

	RenderBreweryDeckActions: function (menu) {
		menu.innerHTML = "";
		var state = this.GetBreweryState();
		var title = document.createElement("div");
		title.className = "brewery-deck-actions__title";
		title.setAttribute("role", "presentation");
		title.textContent = this.HasActiveBreweryWork() ? "Deck actions" : "Brewery actions";
		menu.appendChild(title);
		if (!this.HasActiveBreweryWork()) {
			this.AppendBreweryRecentDeckOptions(menu);
			return;
		}
		var label = document.createElement("div");
		label.className = "brewery-deck-actions__label";
		label.setAttribute("role", "presentation");
		label.textContent = "Current deck";
		menu.appendChild(label);
		var actions = [
			{ label: "Clear Deck", action: "clear", disabled: !this.HasActiveBreweryWork() },
			{ label: "Save Deck", action: "save", disabled: !this.CanSaveBreweryDeck() },
			{ label: "Duplicate Deck", action: "duplicate", disabled: !this.HasActiveBreweryWork() },
			{ label: "Save As…", action: "save-as", disabled: !this.HasActiveBreweryWork() },
			{ label: "Load Recent Deck", action: "recent", disabled: false },
			{ label: "Export Deck", action: "export", disabled: true }
		];
		var self = this;
		actions.forEach(function (item) {
			var button = document.createElement("button");
			button.type = "button";
			button.className = "brewery-deck-actions__item";
			button.setAttribute("role", "menuitem");
			button.textContent = item.label;
			button.disabled = item.disabled;
			button.addEventListener("click", function () {
				menu.hidden = true;
				var trigger = document.querySelector("#brewery-wrapper [data-brewery-deck-actions]");
				if (trigger) trigger.setAttribute("aria-expanded", "false");
				if (item.action === "clear") self.ClearBreweryDeck();
				if (item.action === "save") self.SaveBreweryDeck();
				if (item.action === "duplicate") self.DuplicateBreweryDeck();
				if (item.action === "save-as") self.SaveBreweryDeckAs();
				if (item.action === "recent") self.RenderBreweryRecentDeckMenu(menu);
			});
			menu.appendChild(button);
		});
	},

	AppendBreweryRecentDeckOptions: function (menu) {
		var collection = this.gCinter && this.gCinter.gWorkspaces ? this.gCinter.gWorkspaces.Collection : null;
		if (!collection || typeof collection.listDeckManifests !== "function") return;
		var self = this;
		var groups = [
			{ label: "Magic", game: "magic" },
			{ label: "Pokémon", game: "pokemon" },
			{ label: "Yu-Gi-Oh!", game: "yugioh" }
		];
		var allDecks = [];
		var loadLatest = function () {
			allDecks.sort(function (a, b) { return b.date.localeCompare(a.date); });
			if (!allDecks.length) return;
			var button = document.createElement("button");
			button.type = "button";
			button.className = "brewery-deck-actions__item";
			button.setAttribute("role", "menuitem");
			button.textContent = "Load " + allDecks[0].deck.name;
			button.title = button.textContent;
			button.addEventListener("click", function () { self.LoadBreweryDeckManifest(allDecks[0].deck.manifest || allDecks[0].deck.id, allDecks[0].game); });
			menu.insertBefore(button, menu.children[1] || null);
		};
		var completed = 0;
		groups.forEach(function (game) {
			var target = typeof collection.getCardGamesTargetForFolder === "function" ? collection.getCardGamesTargetForFolder(game.game) : { title: game.label, game: game.game };
			collection.listDeckManifests(target).then(function (decks) {
				var recent = decks.map(function (deck) {
					var manifest = deck.manifest || {};
					return { deck: deck, game: game.game, date: String(manifest.metadata && (manifest.metadata.modified || manifest.metadata.created) || "") };
				}).sort(function (a, b) { return b.date.localeCompare(a.date); }).slice(0, 5);
				if (recent.length) {
					recent.forEach(function (entry) {
						allDecks.push(entry);
						var button = document.createElement("button");
						button.type = "button";
						button.className = "brewery-deck-actions__item brewery-deck-actions__recent-item";
						button.setAttribute("role", "menuitem");
						button.textContent = entry.deck.name || entry.deck.id;
						button.title = button.textContent;
						button.addEventListener("click", function () { self.LoadBreweryDeckManifest(entry.deck.manifest || entry.deck.id, entry.game); });
						groupContainer.appendChild(button);
					});
				}
				completed++;
				if (completed === groups.length) loadLatest();
			}).catch(function () { completed++; if (completed === groups.length) loadLatest(); });
			var label = document.createElement("div");
			label.className = "brewery-deck-actions__label";
			label.textContent = "Load " + game.label + " Deck";
			var groupContainer = document.createElement("div");
			groupContainer.className = "brewery-deck-actions__recent-group-container";
			groupContainer.appendChild(label);
			menu.appendChild(groupContainer);
		});
	},

	RenderBreweryRecentDeckMenu: function (menu) {
		var collection = this.gCinter && this.gCinter.gWorkspaces ? this.gCinter.gWorkspaces.Collection : null;
		if (!collection || typeof collection.listDeckManifests !== "function") return;
		menu.innerHTML = "";
		var title = document.createElement("div");
		title.className = "brewery-deck-actions__title";
		title.textContent = "Load Recent Deck";
		menu.appendChild(title);
		var self = this;
		[
			{ label: "Magic", game: "magic" },
			{ label: "Pokémon", game: "pokemon" },
			{ label: "Yu-Gi-Oh!", game: "yugioh" }
		].forEach(function (game) {
			var group = document.createElement("details");
			group.className = "brewery-deck-actions__recent-group";
			var summary = document.createElement("summary");
			summary.textContent = game.label;
			group.appendChild(summary);
			var list = document.createElement("div");
			list.className = "brewery-deck-actions__recent-list";
			var loading = document.createElement("span");
			loading.className = "brewery-deck-actions__recent-empty";
			loading.textContent = "Loading…";
			list.appendChild(loading);
			group.appendChild(list);
			menu.appendChild(group);
			var target = typeof collection.getCardGamesTargetForFolder === "function" ? collection.getCardGamesTargetForFolder(game.game) : { title: game.label, game: game.game };
			collection.listDeckManifests(target).then(function (decks) {
				list.textContent = "";
				decks.sort(function (a, b) {
					var aDate = String(a.manifest && a.manifest.metadata && (a.manifest.metadata.modified || a.manifest.metadata.created) || "");
					var bDate = String(b.manifest && b.manifest.metadata && (b.manifest.metadata.modified || b.manifest.metadata.created) || "");
					return bDate.localeCompare(aDate);
				}).slice(0, 5).forEach(function (deck) {
					var button = document.createElement("button");
					button.type = "button";
					button.className = "brewery-deck-actions__item brewery-deck-actions__recent-item";
					button.textContent = deck.name || deck.id;
					button.title = deck.name || deck.id;
					button.addEventListener("click", function () { self.LoadBreweryDeckManifest(deck.manifest || deck.id, game.game); });
					list.appendChild(button);
				});
				if (!list.children.length) {
					var empty = document.createElement("span");
					empty.className = "brewery-deck-actions__recent-empty";
					empty.textContent = "No recent decks";
					list.appendChild(empty);
				}
			}).catch(function () {
				list.textContent = "";
				var empty = document.createElement("span");
				empty.className = "brewery-deck-actions__recent-empty";
				empty.textContent = "Unable to load decks";
				list.appendChild(empty);
			});
		});
	},

	LoadBreweryDeckManifest: function (manifestOrId, game) {
		var manifest = manifestOrId && typeof manifestOrId === "object" ? manifestOrId : null;
		var collection = this.gCinter && this.gCinter.gWorkspaces ? this.gCinter.gWorkspaces.Collection : null;
		var store = collection && typeof collection.getVirtualFolderStore === "function" ? collection.getVirtualFolderStore() : null;
		var load = manifest ? Promise.resolve(manifest) : (store && typeof store.fetchManifest === "function" ? store.fetchManifest(String(manifestOrId)) : Promise.resolve(null));
		var self = this;
		return load.then(function (deck) {
			if (!deck || !self.gCinter || typeof self.gCinter.BeginBrewerySession !== "function") return false;
			self.gCinter.BeginBrewerySession({
				source: "brewery-recent-deck",
				profile: String(game || deck.metadata && deck.metadata.game || "magic").toLowerCase(),
				deck: { id: String(deck.id || manifestOrId), uci: String(deck.uci || "deck:" + String(deck.id || manifestOrId)), name: String(deck.name || "Deck"), kind: deck.kind || "deck", game: game, manifest: deck },
				selection: { cards: deck.cards || [], ids: (deck.cards || []).map(function (card) { return card.uci || card.id || ""; }), deck: deck }
			});
			if (typeof self.gCinter.WorkspaceButtonClicked === "function") self.gCinter.WorkspaceButtonClicked("Brewery");
			return true;
		}).catch(function (error) {
			console.error("[Brewery.Decks] recent deck load failed", error);
			return false;
		});
	},

	CanSaveBreweryDeck: function () {
		var state = this.GetBreweryState();
		return !!(state.deck && state.deck.id && state.selection && state.selection.length);
	},

	GetBreweryDeckUci: function (deck) {
		deck = deck || {};
		return String(deck.uci || (deck.id ? "deck:" + deck.id : "")).trim();
	},

	GetAvailableBreweryDeckName: function (name, decks) {
		var base = String(name || "Deck").trim() || "Deck";
		var used = {};
		(decks || []).forEach(function (deck) { used[String(deck && deck.name || "").trim().toLowerCase()] = true; });
		if (!used[base.toLowerCase()]) return base;
		var index = 2;
		while (used[(base + " " + index).toLowerCase()]) index++;
		return base + " " + index;
	},

	GenerateBreweryDeckUci: function (game, deckType, decks) {
		if (this.gCinter && typeof this.gCinter.GenerateDeckUCILocally === "function") {
			return this.gCinter.GenerateDeckUCILocally(game, deckType, decks, "EN");
		}
		return "deck:" + Date.now();
	},

	SyncBrewerySessionState: function () {
		var state = this.GetBreweryState();
		if (!state.session || !this.gCinter || typeof this.gCinter.SetCurrentBrewerySession !== "function") return;
		this.gCinter.SetCurrentBrewerySession(Object.assign({}, state.session, {
			deck: state.deck,
			zones: state.zones,
			selection: {
				cards: state.selection,
				ids: state.selection.map(function (card) { return card.identity.uci || card.identity.name || ""; })
			}
		}), { status: "working" });
	},

	SerializeBreweryZoneCards: function (cards) {
		return (Array.isArray(cards) ? cards : []).map(function (card, index) {
			var source = card && card.source_card && typeof card.source_card === "object" ? card.source_card : {};
			var identity = card && card.identity && typeof card.identity === "object" ? card.identity : {};
			var ref = Object.assign({}, source);
			ref.uci = identity.uci || ref.uci || card.uci || "";
			ref.count = card.quantity || ref.count || 1;
			ref.position = index;
			return ref;
		}).filter(function (ref) { return !!String(ref.uci || "").trim(); });
	},

	BuildBreweryManifestZones: function (state) {
		state = state || this.GetBreweryState();
		var zones = state.zones && typeof state.zones === "object" ? state.zones : {};
		return {
			"main-deck": this.SerializeBreweryZoneCards(state.selection || zones["main-deck"] || []),
			sideboard: this.SerializeBreweryZoneCards(zones.sideboard || [])
		};
	},

	RestoreBreweryZonesFromManifest: function (manifest) {
		manifest = manifest && typeof manifest === "object" ? manifest : {};
		var zones = manifest.zones && typeof manifest.zones === "object" ? manifest.zones : (manifest.deck_zones || {});
		var main = Array.isArray(manifest.cards) && manifest.cards.length ? manifest.cards : (zones["main-deck"] || zones.main || []);
		return {
			"main-deck": this.NormalizeCards(main),
			sideboard: this.NormalizeCards(zones.sideboard || manifest.sideboard || [])
		};
	},

	SaveBreweryDeck: function () {
		if (!this.CanSaveBreweryDeck()) return Promise.resolve(false);
		var state = this.GetBreweryState();
		var collection = this.gCinter && this.gCinter.gWorkspaces ? this.gCinter.gWorkspaces.Collection : null;
		var store = collection && typeof collection.getVirtualFolderStore === "function" ? collection.getVirtualFolderStore() : null;
		if (!store || typeof store.saveManifestRemote !== "function") return Promise.resolve(false);
		var manifest = state.deck.manifest && typeof state.deck.manifest === "object" ? Object.assign({}, state.deck.manifest) : {};
		var now = new Date().toISOString();
		manifest.id = state.deck.id;
		manifest.uci = this.GetBreweryDeckUci(state.deck);
		manifest.name = state.workingTitle || state.deck.name || "Brewery Deck";
		manifest.kind = manifest.kind || state.deck.kind || "deck";
		var zoneManifest = this.BuildBreweryManifestZones(state);
		manifest.cards = zoneManifest["main-deck"];
		manifest.zones = zoneManifest;
		manifest.metadata = Object.assign({}, manifest.metadata || {}, {
			modified: now,
			game: manifest.metadata && manifest.metadata.game || state.profile
		});
		var self = this;
		return store.saveManifestRemote(manifest.id, manifest).then(function () {
			self.RefreshBreweryCollectionDecks();
			state.deck = Object.assign({}, state.deck, { name: manifest.name, manifest: manifest });
			state.workingTitle = manifest.name;
			state.dirty = false;
			state.dirtyReasons = [];
			self.SyncBrewerySessionState();
			self.RenderBrewerySelectionSummary();
			if (self.gCinter && typeof self.gCinter.UpdateStatusBar === "function") self.gCinter.UpdateStatusBar("Saved " + manifest.name + " to Collection.", { origin: "Brewery.Decks", state: "success" });
			return true;
		}).catch(function (error) {
			console.error("[Brewery.Decks] save failed", error);
			return false;
		});
	},

	ResolveBreweryDuplicateDirtyState: function () {
		var state = this.GetBreweryState();
		if (!state.dirty) return Promise.resolve("continue");
		var self = this;
		return new Promise(function (resolve) {
			var dialog = self._breweryDuplicateDirtyDialog;
			if (!dialog) {
				dialog = document.createElement("dialog");
				dialog.className = "brewery-collision-dialog";
				dialog.setAttribute("aria-label", "Unsaved Brewery changes");
				dialog.innerHTML = '<form method="dialog"><h2>Unsaved changes</h2><p>This deck has unsaved changes. Choose how to continue duplicating it.</p><div class="brewery-collision-dialog__actions"><button type="button" data-brewery-dirty-save>Save changes and duplicate</button><button type="button" data-brewery-dirty-discard>Discard changes and duplicate</button><button type="button" data-brewery-dirty-cancel>Cancel</button></div></form>';
				document.body.appendChild(dialog);
				self._breweryDuplicateDirtyDialog = dialog;
			}
			var finish = function (choice) {
				if (dialog.open) dialog.close();
				if (choice === "save") self.SaveBreweryDeck().then(function (saved) { resolve(saved ? "continue" : "cancel"); });
				else if (choice === "discard") {
					if (state.deck && state.deck.manifest) {
						var restoredZones = self.RestoreBreweryZonesFromManifest(state.deck.manifest);
						state.zones = restoredZones;
						state.selection = restoredZones["main-deck"];
						state.workingTitle = state.deck.manifest.name || state.workingTitle;
						state.dirty = false;
						state.dirtyReasons = [];
						self.RenderBrewerySelectionSummary();
					}
					resolve("continue");
				} else resolve("cancel");
			};
			dialog.querySelector("[data-brewery-dirty-save]").onclick = function () { finish("save"); };
			dialog.querySelector("[data-brewery-dirty-discard]").onclick = function () { finish("discard"); };
			dialog.querySelector("[data-brewery-dirty-cancel]").onclick = function () { finish("cancel"); };
			if (typeof dialog.showModal === "function") dialog.showModal(); else dialog.setAttribute("open", "open");
		});
	},

	DuplicateBreweryDeck: function () {
		if (!this.HasActiveBreweryWork()) return Promise.resolve(false);
		var self = this;
		return this.ResolveBreweryDuplicateDirtyState().then(function (decision) {
			if (decision !== "continue") return false;
			var state = self.GetBreweryState();
			var collection = self.gCinter && self.gCinter.gWorkspaces ? self.gCinter.gWorkspaces.Collection : null;
			var store = collection && typeof collection.getVirtualFolderStore === "function" ? collection.getVirtualFolderStore() : null;
			if (!store || typeof store.saveManifestRemote !== "function" || typeof collection.listDeckManifests !== "function") return false;
			var game = (state.deck && state.deck.game) || state.profile || "magic";
			var target = typeof collection.getCardGamesTargetForFolder === "function" ? collection.getCardGamesTargetForFolder(game) : null;
			if (!target) target = { title: game === "pokemon" ? "Pokemon" : (game === "yugioh" ? "Yu-Gi-Oh!" : "Magic"), game: game };
			return collection.listDeckManifests(target).then(function (decks) {
				var key = typeof collection.getNextDeckKey === "function" ? collection.getNextDeckKey(target, decks) : (Date.now() + "-1");
				var id = (typeof collection.getDeckFolderManifestPrefix === "function" ? collection.getDeckFolderManifestPrefix(target) : "Card Games/" + target.title + "/Decks") + "/" + key;
				var source = state.deck && state.deck.manifest ? state.deck.manifest : {};
				var name = self.GetAvailableBreweryDeckName((state.workingTitle || (state.deck && state.deck.name) || "Deck") + " Copy", decks);
				var deckUci = self.GenerateBreweryDeckUci(game, "VDEK", decks);
				var manifest = Object.assign({}, source, {
					id: id,
					uci: deckUci,
					name: name,
					kind: "deck",
					cards: self.BuildBreweryManifestZones(state)["main-deck"],
					zones: self.BuildBreweryManifestZones(state),
					metadata: Object.assign({}, source.metadata || {}, { created: new Date().toISOString(), modified: new Date().toISOString(), game: target.game })
				});
				return store.saveManifestRemote(id, manifest).then(function () {
					self.RefreshBreweryCollectionDecks();
					state.deck = { id: id, uci: deckUci, name: name, kind: "deck", game: target.game, manifest: manifest };
					state.session = Object.assign({}, state.session || {}, { deck: state.deck, source: "brewery-duplicate" });
					self.SyncBrewerySessionState();
					state.workingTitle = name;
					state.dirty = false;
					state.dirtyReasons = [];
					self.RenderBrewerySelectionSummary();
					if (self.gCinter && typeof self.gCinter.UpdateStatusBar === "function") self.gCinter.UpdateStatusBar("Duplicated " + name + " in Collection.", { origin: "Brewery.Decks", state: "success" });
					return true;
				});
			});
		}).catch(function (error) {
			console.error("[Brewery.Decks] duplicate failed", error);
			return false;
		});
	},

	SaveBreweryDeckAs: function () {
		if (!this.HasActiveBreweryWork()) return Promise.resolve(false);
		var state = this.GetBreweryState();
		var requestedName = window.prompt("Save this Brewery deck as:", (state.workingTitle || "Deck") + " Copy");
		requestedName = String(requestedName || "").trim();
		if (!requestedName) return Promise.resolve(false);
		var collection = this.gCinter && this.gCinter.gWorkspaces ? this.gCinter.gWorkspaces.Collection : null;
		var store = collection && typeof collection.getVirtualFolderStore === "function" ? collection.getVirtualFolderStore() : null;
		if (!store || typeof store.saveManifestRemote !== "function" || typeof collection.listDeckManifests !== "function") return Promise.resolve(false);
		var game = (state.deck && state.deck.game) || state.profile || "magic";
		var target = typeof collection.getCardGamesTargetForFolder === "function" ? collection.getCardGamesTargetForFolder(game) : null;
		if (!target) target = { title: "Magic", game: game };
		var self = this;
		return collection.listDeckManifests(target).then(function (decks) {
			var matchingDeck = decks.filter(function (deck) { return String(deck && deck.name || "").trim().toLowerCase() === requestedName.toLowerCase(); })[0];
			if (matchingDeck && !window.confirm("A deck named " + requestedName + " already exists. Replace it?")) return false;
			var key = typeof collection.getNextDeckKey === "function" ? collection.getNextDeckKey(target, decks) : (Date.now() + "-1");
			var prefix = typeof collection.getDeckFolderManifestPrefix === "function" ? collection.getDeckFolderManifestPrefix(target) : "Card Games/" + target.title + "/Decks";
			var id = matchingDeck ? matchingDeck.id : prefix + "/" + key;
			var now = new Date().toISOString();
			var deckUci = matchingDeck && matchingDeck.manifest && matchingDeck.manifest.uci ? matchingDeck.manifest.uci : self.GenerateBreweryDeckUci(game, "VDEK", decks);
			var source = state.deck && state.deck.manifest ? state.deck.manifest : {};
			var manifest = Object.assign({}, source, {
				id: id,
				uci: deckUci,
				name: requestedName,
				kind: "deck",
				cards: self.BuildBreweryManifestZones(state)["main-deck"],
				zones: self.BuildBreweryManifestZones(state),
				metadata: Object.assign({}, source.metadata || {}, { created: now, modified: now, game: target.game })
			});
			return store.saveManifestRemote(id, manifest).then(function () {
				self.RefreshBreweryCollectionDecks();
				state.deck = { id: id, uci: manifest.uci, name: requestedName, kind: "deck", game: target.game, manifest: manifest };
				state.workingTitle = requestedName;
				state.dirty = false;
				state.dirtyReasons = [];
				self.SyncBrewerySessionState();
				self.RenderBrewerySelectionSummary();
				if (self.gCinter && typeof self.gCinter.UpdateStatusBar === "function") self.gCinter.UpdateStatusBar("Saved a new deck, " + requestedName + ", to Collection.", { origin: "Brewery.Decks", state: "success" });
				return true;
			});
		}).catch(function (error) {
			console.error("[Brewery.Decks] save as failed", error);
			return false;
		});
	},

	RefreshBreweryCollectionDecks: function () {
		var collection = this.gCinter && this.gCinter.gWorkspaces ? this.gCinter.gWorkspaces.Collection : null;
		var controller = collection && collection._sidebarController;
		if (controller && typeof controller.renderCardGamesVirtualDeckRows === "function") {
			try { controller.renderCardGamesVirtualDeckRows(); } catch (error) { console.warn("[Brewery.Decks] Collection deck refresh failed", error); }
		}
	},

	ClearBreweryDeck: function () {
		if (!this.HasActiveBreweryWork()) return false;
		if (!window.confirm("Clear the current Brewery deck?")) return false;
		this.breweryState.selection = [];
		this.breweryState.zones = { "main-deck": [], sideboard: [] };
		this.breweryState.session = null;
		this.breweryState.deck = null;
		this.breweryState.selectedCardId = "";
		this.breweryState.workingTitle = "";
		this.breweryState.dirty = false;
		this.breweryState.dirtyReasons = [];
		if (this.gCinter && typeof this.gCinter.SetCurrentBrewerySession === "function") this.gCinter.SetCurrentBrewerySession(null);
		this.RenderBrewerySelectionSummary();
		return true;
	},

	EnsureBreweryCardPicker: function () {
		if (this._breweryCardPickerDialog) return this._breweryCardPickerDialog;
		var existingDialog = document.querySelector("[data-brewery-card-picker]");
		if (existingDialog) {
			this._breweryCardPickerDialog = existingDialog;
			this.InitializeBrewerySourceCardPicker(existingDialog);
			return existingDialog;
		}
		var dialog = document.createElement("dialog");
		dialog.className = "source-card-picker-dialog brewery-card-picker-dialog";
		dialog.setAttribute("aria-label", "Add cards to Brewery");
		dialog.setAttribute("data-brewery-card-picker", "");
		dialog.innerHTML = '<form method="dialog" class="source-card-picker-shell">' +
			'<header class="source-card-picker-shell__top"><div class="source-card-picker-shell__title">Add Cards to Brewery</div>' +
			'<div class="source-card-picker-shell__actions"><span data-brewery-card-picker-count>0 selected</span><button type="button" data-brewery-card-picker-clear disabled>Clear All</button><button type="button" data-brewery-card-picker-apply disabled>Add Selected</button></div>' +
			'<button type="button" data-brewery-card-picker-close>Close</button></header>' +
			'<div class="source-card-picker-shell__body"><section class="source-card-picker-shell__pane source-card-picker-shell__pane--browser">' +
			'<div class="source-card-picker-static-panel"><header class="source-card-picker-static-panel__header"><div class="source-card-picker-static-panel__title">Card Game</div></header>' +
			'<div class="brewery-card-picker-games" data-brewery-card-picker-games role="group" aria-label="Card game"></div>' +
			'<div class="source-card-picker-global-tools"><input type="search" data-brewery-card-picker-search placeholder="Search cards" aria-label="Search cards"><select data-brewery-card-picker-sort aria-label="Sort cards"><option value="created">Date</option><option value="name">Name</option><option value="type">Type</option></select></div>' +
			'<div id="brewery-card-picker-cardfile" class="source-card-picker-cardfile-shell template-cardfile-shell"><div id="brewery-card-picker-browser" data-cardfile data-cardfile-scope="magic"><section class="promptcard-gallery" aria-label="Cards"><header class="promptcard-gallery__header"><span data-cardfile-gallery-title>Cards</span><span data-cardfile-gallery-meta>No items</span></header><div class="promptcard-gallery__grid" role="list" data-cardfile-gallery-grid></div><div data-cardfile-empty></div></section></div></div></div></section>' +
			'<section class="source-card-picker-shell__pane source-card-picker-shell__pane--selected"><div class="source-card-picker-static-panel"><header class="source-card-picker-static-panel__header"><div class="source-card-picker-static-panel__title">Selected</div></header><div data-brewery-card-picker-selected-list></div></div></section></div></form>';
		document.body.appendChild(dialog);
		this._breweryCardPickerDialog = dialog;
		this._breweryCardPickerGame = "magic";
		this._breweryCardPickerZone = "main-deck";
		this._breweryCardPickerSelected = [];
		if (typeof SourceCardPicker === "function") {
			this._brewerySourceCardPicker = new SourceCardPicker({
				workspace: "brewery",
				workspaceRoot: dialog,
				cinter: this.gCinter,
				initialScope: "magic",
				onApplySelected: function (entries) {
					this._breweryCardPickerSelected = entries || [];
					this.ApplyBreweryCardPickerSelection();
				}.bind(this),
				selectors: {
					dialog: "[data-brewery-card-picker]",
					openButton: "[data-brewery-card-picker-open]",
					closeButton: "[data-brewery-card-picker-close]",
					applyButton: "[data-brewery-card-picker-apply]",
					clearButton: "[data-brewery-card-picker-clear]",
					count: "[data-brewery-card-picker-count]",
					cardfileRoot: "#brewery-card-picker-browser",
					scopeButton: "[data-source-card-picker-scope]",
					filterBar: "[data-brewery-card-picker-filter-bar]",
					filterGroup: "[data-brewery-card-picker-filter-group]",
					folderFilterSelect: "[data-brewery-card-picker-folder-filter]",
					sortSelect: "[data-brewery-card-picker-sort]",
					searchInput: "[data-brewery-card-picker-search]",
					selectedList: "[data-brewery-card-picker-selected-list]"
				}
			});
			this._brewerySourceCardPicker.bind();
		}
		var games = dialog.querySelector("[data-brewery-card-picker-games]");
		var self = this;
		[{ id: "magic", label: "Magic" }, { id: "pokemon", label: "Pokémon" }, { id: "yugioh", label: "Yu-Gi-Oh!" }].forEach(function (game) {
			var button = document.createElement("button");
			button.type = "button";
			button.textContent = game.label;
			button.setAttribute("data-game", game.id);
			button.setAttribute("data-source-card-picker-scope", game.id);
			games.appendChild(button);
		});
		dialog.querySelector("[data-brewery-card-picker-close]").addEventListener("click", function () { dialog.close(); });
		dialog.querySelector("[data-brewery-card-picker-apply]").addEventListener("click", function () { self.ApplyBreweryCardPickerSelection(); });
		return dialog;
	},

	InitializeBrewerySourceCardPicker: function (dialog) {
		if (this._brewerySourceCardPicker || typeof SourceCardPicker !== "function") return;
		this._brewerySourceCardPicker = new SourceCardPicker({
			workspace: "brewery",
			workspaceRoot: dialog,
			cinter: this.gCinter,
			initialScope: this.GetBreweryActiveGame() || "magic",
			closeAnimationMs: 240,
			allowMetadataItems: true,
			onBeforeScopeChange: function (nextScope, currentScope, picker) {
				if (nextScope === currentScope || !picker.getSelectedEntries().length) return true;
				var confirmed = window.confirm("Only one Card Game can be added at a time. Clear all selected cards and change Card Game?");
				if (!confirmed) return false;
				picker.clearSelection();
				return true;
			}.bind(this),
			onSelectionChange: function () { this.UpdateBreweryCardPickerGameButtons(); }.bind(this),
			onScopeChange: function (scope) {
				this._breweryCardPickerGame = String(scope || "magic").toLowerCase();
				this.LoadBreweryVirtualCards(this._breweryCardPickerGame);
				this.UpdateBreweryCardPickerGameButtons();
			}.bind(this),
			onApplySelected: function (entries) {
				this._breweryCardPickerSelected = entries || [];
				this.ApplyBreweryCardPickerSelection();
			}.bind(this),
			selectors: {
				dialog: "[data-brewery-card-picker]",
				openButton: "[data-brewery-card-picker-open]",
				closeButton: "[data-brewery-card-picker-close]",
				applyButton: "[data-brewery-card-picker-apply]",
				clearButton: "[data-brewery-card-picker-clear]",
				count: "[data-brewery-card-picker-count]",
				cardfileRoot: "#brewery-card-picker-cardfile",
				scopeButton: "[data-source-card-picker-scope]",
				filterBar: "[data-brewery-card-picker-filter-bar]",
				filterGroup: "[data-brewery-card-picker-filter-group]",
				folderFilterSelect: "[data-brewery-card-picker-folder-filter]",
				sortSelect: "[data-brewery-card-picker-sort]",
				searchInput: "[data-brewery-card-picker-search]",
				searchClearButton: "[data-source-card-picker-search-clear]",
				sortDirectionButton: "[data-source-card-picker-sort-direction]",
				selectedList: "[data-brewery-card-picker-selected-list]"
			}
		});
		this._brewerySourceCardPicker.bind();
	},

	SetBreweryCardPickerGame: function (game) {
		var activeGame = this.GetBreweryActiveGame();
		this._breweryCardPickerGame = activeGame || String(game || "magic").toLowerCase();
		var picker = this._brewerySourceCardPicker;
		if (picker && typeof picker.setScope === "function") picker.setScope(this._breweryCardPickerGame);
		var browser = picker && picker.cardFileBrowser ? picker.cardFileBrowser : this._breweryCardPickerBrowser;
		if (browser && typeof browser.setOptions === "function") browser.setOptions({ scope: this._breweryCardPickerGame, selectionMode: true, selectionMultiple: true });
		this.LoadBreweryVirtualCards(this._breweryCardPickerGame);
		this.UpdateBreweryCardPickerGameButtons();
	},

	UpdateBreweryCardPickerGameButtons: function () {
		if (!this._breweryCardPickerDialog) return;
		var activeGame = this.GetBreweryActiveGame();
		var picker = this._brewerySourceCardPicker;
		var selected = picker && typeof picker.getSelectedEntries === "function" ? picker.getSelectedEntries() : [];
		var lockGame = activeGame || (selected.length ? this._breweryCardPickerGame : "");
		var buttons = this._breweryCardPickerDialog.querySelectorAll("[data-game], [data-source-card-picker-scope]");
		for (var i = 0; i < buttons.length; i++) {
			var buttonGame = buttons[i].getAttribute("data-game") || buttons[i].getAttribute("data-source-card-picker-scope");
			var isActive = buttonGame === this._breweryCardPickerGame;
			buttons[i].setAttribute("aria-pressed", isActive ? "true" : "false");
			buttons[i].disabled = !!lockGame && !isActive;
			buttons[i].setAttribute("aria-disabled", buttons[i].disabled ? "true" : "false");
			buttons[i].setAttribute("title", buttons[i].disabled ? "Only one Card Game can be selected at a time." : (buttonGame === "magic" ? "Select Magic cards" : buttonGame === "pokemon" ? "Select Pokémon cards" : "Select Yu-Gi-Oh! cards"));
		}
	},

	OpenBreweryCardPicker: function (zone) {
		var dialog = this.EnsureBreweryCardPicker();
		this._breweryCardPickerZone = String(zone || "main-deck").toLowerCase() === "sideboard" ? "sideboard" : "main-deck";
		var pickerTitle = dialog.querySelector(".source-card-picker-shell__title");
		if (pickerTitle) pickerTitle.textContent = "Add Cards to " + (this._breweryCardPickerZone === "sideboard" ? "Sideboard" : "Main deck");
		this.SetBreweryCardPickerGame(this.GetBreweryActiveGame() || this._breweryCardPickerGame || "magic");
		if (this._brewerySourceCardPicker) {
			this._brewerySourceCardPicker.open();
			this.LoadBreweryVirtualCards(this._breweryCardPickerGame || "magic");
		}
		else if (typeof dialog.showModal === "function") dialog.showModal();
		else dialog.setAttribute("open", "open");
	},

	LoadBreweryVirtualCards: function (game) {
		var picker = this._brewerySourceCardPicker;
		var browser = picker && picker.cardFileBrowser;
		if (!browser || typeof browser.renderItems !== "function") return;
		var gameKey = String(game || "magic").toLowerCase();
		var loadId = (this._breweryVirtualCardLoadId || 0) + 1;
		this._breweryVirtualCardLoadId = loadId;
		var gameTitles = { magic: "Magic", pokemon: "Pokemon", yugioh: "Yu-Gi-Oh!" };
		var title = gameTitles[gameKey] || "Magic";
		var manifestId = "Card Games/" + title + "/collection";
		var store = window.CinterForgeVirtualFolders;
		if (!store && window.VirtualFolderManifest) store = window.CinterForgeVirtualFolders = new window.VirtualFolderManifest().init();
		if (!store || typeof store.fetchManifest !== "function") return;
		store.fetchManifest(manifestId).then(function (manifest) {
			if (loadId !== this._breweryVirtualCardLoadId) return;
			var refs = Array.isArray(manifest && manifest.cards) ? manifest.cards : [];
			var items = [];
			for (var i = 0; i < refs.length; i++) {
				var ref = refs[i] || {};
				var snapshot = ref.snapshot || {};
				var uci = String(ref.uci || snapshot.uci || "").trim();
				if (!uci) continue;
				var imageUrl = String(snapshot.card_url || snapshot.image_url || ref.card_url || ref.image_url || "").trim();
				var displayName = String(snapshot.title || snapshot.card_name || snapshot.name || ref.title || ref.displayName || ref.name || "").trim();
				var pickerItem = {
					name: displayName || (uci + ".jpg"),
					ext: ".jpg",
					folder: title,
					parent: "Card Games",
					kind: "virtual-reference",
					role: ref.source || "reference",
					scope: "collections",
					uci: uci,
					title: displayName,
					displayName: displayName,
					image_url: imageUrl,
					card_url: imageUrl,
					virtual_folder_id: manifestId,
					virtual_ref_position: i,
					deck_game: title,
					publisher_code: ref.publisher_code || "",
					count: ref.count || 1,
					reference: ref
				};
				["identity", "common", "gameplay", "visual", "metadata", "source_metadata", "provenance"].forEach(function (key) {
					if (snapshot[key] !== undefined) pickerItem[key] = snapshot[key];
					else if (ref[key] !== undefined) pickerItem[key] = ref[key];
				});
				items.push(pickerItem);
			}
			browser.options.scope = "collections";
			browser.options.parent = "Card Games";
			browser.options.virtualFolderId = manifestId;
			browser.options.collectionDataKind = "card-game-virtual-collection";
			browser.renderItems(items, title);
		}.bind(this)).catch(function (error) {
			if (loadId !== this._breweryVirtualCardLoadId) return;
			console.warn("[Brewery] virtual card manifest load failed", manifestId, error);
			browser.renderItems([], title);
		});
	},

	UpdateBreweryCardPickerSelection: function () {
		var browser = this._breweryCardPickerBrowser;
		this._breweryCardPickerSelected = browser && typeof browser.getSelectedEntries === "function" ? browser.getSelectedEntries() : [];
		var count = this._breweryCardPickerSelected.length;
		var total = this._breweryCardPickerSelected.reduce(function (sum, entry) { return sum + (parseInt(entry && (entry.count || entry.quantity), 10) || 1); }, 0);
		var dialog = this._breweryCardPickerDialog;
		if (!dialog) return;
		dialog.querySelector("[data-brewery-card-picker-count]").textContent = count + " selected type" + (count === 1 ? "" : "s") + " · " + total + " card" + (total === 1 ? "" : "s");
		dialog.querySelector("[data-brewery-card-picker-apply]").disabled = count < 1;
		dialog.querySelector("[data-brewery-card-picker-selected]").textContent = count ? this._breweryCardPickerSelected.map(function (entry) { return entry.name || entry.uci || "Card"; }).join(", ") : "No cards selected.";
	},

	ApplyBreweryCardPickerSelection: function () {
		var cards = this._breweryCardPickerSelected || [];
		if (!cards.length) return;
		var targetZone = this._breweryCardPickerZone || "main-deck";
		if (targetZone === "sideboard" && this.HasActiveBreweryWork()) {
			var state = this.GetBreweryState();
			state.zones = state.zones && typeof state.zones === "object" ? state.zones : {};
			state.zones.sideboard = this.MergeBreweryCards(Array.isArray(state.zones.sideboard) ? state.zones.sideboard : [], this.NormalizeCards(cards));
			this.MarkBreweryDirty("cards");
			this.SyncBrewerySessionState();
			this.RenderBrewerySurfaceState();
			this._breweryCardPickerSelected = [];
			if (this._brewerySourceCardPicker && typeof this._brewerySourceCardPicker.clearSelection === "function") this._brewerySourceCardPicker.clearSelection();
			if (this._breweryCardPickerDialog) this._breweryCardPickerDialog.close();
			return;
		}
		this.RequestBrewerySession({ source: "brewery-card-picker", profile: this._breweryCardPickerGame, selection: { cards: cards, ids: cards.map(function (card) { return card.uci || card.id || card.name || ""; }) } }, { source: "brewery-card-picker" });
		this._breweryCardPickerSelected = [];
		if (this._brewerySourceCardPicker && typeof this._brewerySourceCardPicker.clearSelection === "function") this._brewerySourceCardPicker.clearSelection();
		if (this._breweryCardPickerDialog) this._breweryCardPickerDialog.close();
	},

	IntakeBrewerySession: function (session, commandDict) {
		session = session && typeof session === "object" ? session : {};
		var selection = session.selection && typeof session.selection === "object" ? session.selection : {};
		var cards = Array.isArray(selection.cards) ? selection.cards : [];
		var deck = session.deck && typeof session.deck === "object"
			? Object.assign({}, session.deck)
			: (selection.deck && typeof selection.deck === "object" ? { id: selection.deck.id, uci: selection.deck.uci, name: selection.deck.name, kind: selection.deck.kind, game: selection.deck.metadata && selection.deck.metadata.game, manifest: selection.deck } : null);
		if (deck) deck.uci = this.GetBreweryDeckUci(deck);
		var restoredZones = this.RestoreBreweryZonesFromManifest((deck && deck.manifest) || { zones: session.zones });
		if (!restoredZones["main-deck"].length) restoredZones["main-deck"] = this.NormalizeCards(cards);
		this.breweryState = {
			profile: String(session.profile || "magic").toLowerCase(),
			selection: restoredZones["main-deck"],
			session: session,
			deck: deck,
			command: commandDict || null,
			dirty: false,
			dirtyReasons: [],
			workingTitle: String((deck && (deck.name || deck.title)) || (selection.deck && (selection.deck.name || selection.deck.title)) || "").trim(),
			selectedCardId: "",
			intent: { format: "standard", mode: "arena", color: "any", searchScope: "working-deck" },
			query: window.CardQueryContract ? window.CardQueryContract.fromBreweryIntent({ format: "standard", mode: "arena", color: "any", searchScope: "working-deck" }, String(session.profile || "magic")) : null,
			zones: restoredZones
		};
		if (this.gCinter && typeof this.gCinter.SetCurrentBrewerySession === "function") {
			this.gCinter.SetCurrentBrewerySession(Object.assign({}, session, {
				selection: {
					cards: this.breweryState.selection,
					ids: this.breweryState.selection.map(function (card) { return card.identity.uci || card.identity.name || ""; })
				},
				deck: this.breweryState.deck || null
			}), { status: "working" });
		}
		this.RenderBrewerySelectionSummary();
		return this.breweryState;
	},

	HasActiveBreweryWork: function () {
		var state = this.GetBreweryState();
		return !!(state.session && Array.isArray(state.selection) && state.selection.length);
	},

	RequestBrewerySession: function (session, commandDict) {
		if (!session || !session.selection) return false;
		var currentState = this.GetBreweryState();
		if (currentState.session && session.id && currentState.session.id === session.id) {
			this.RenderBrewerySelectionSummary();
			return true;
		}
		if (!this.HasActiveBreweryWork()) {
			this.IntakeBrewerySession(session, commandDict);
			return true;
		}
		this._pendingBrewerySession = { session: session, command: commandDict || null };
		return this.OpenBreweryCollisionDialog();
	},

	GetBreweryActiveGame: function () {
		var state = this.GetBreweryState();
		return this.HasActiveBreweryWork() ? String(state.profile || "magic").toLowerCase() : "";
	},

	OpenBreweryCollisionDialog: function () {
		if (this._breweryCollisionDialog) {
			if (typeof this._breweryCollisionDialog.showModal === "function") this._breweryCollisionDialog.showModal();
			return true;
		}
		var dialog = document.createElement("dialog");
		dialog.className = "brewery-collision-dialog";
		dialog.setAttribute("aria-label", "Brewery work is already open");
		dialog.innerHTML = '<form method="dialog"><h2>Brewery already has work open</h2><p data-brewery-collision-message></p><div class="brewery-collision-dialog__actions"><button type="button" data-brewery-collision-replace>Replace current work</button><button type="button" data-brewery-collision-add>Add to current work</button><button type="button" data-brewery-collision-cancel>Cancel</button></div></form>';
		document.body.appendChild(dialog);
		this._breweryCollisionDialog = dialog;
		var state = this.GetBreweryState();
		var currentTotal = Array.isArray(state.selection) ? state.selection.reduce(function (sum, card) { return sum + (parseInt(card.quantity, 10) || 1); }, 0) : 0;
		var currentLabel = state.workingTitle || (currentTotal === 1 ? "1 card" : (currentTotal + " cards"));
		var incomingProfile = String(this._pendingBrewerySession.session.profile || "magic").toLowerCase();
		var sameGame = incomingProfile === String(state.profile || "magic").toLowerCase();
		dialog.querySelector("[data-brewery-collision-message]").textContent = "" + currentLabel + " " + (currentTotal === 1 ? "is" : "are") + " loaded in Brewery. " + (sameGame ? "You can replace it or add to the current work." : "The incoming " + incomingProfile + " work cannot be added to the current " + state.profile + " work.");
		var addButton = dialog.querySelector("[data-brewery-collision-add]");
		addButton.disabled = !sameGame;
		addButton.setAttribute("aria-disabled", sameGame ? "false" : "true");
		var self = this;
		dialog.querySelector("[data-brewery-collision-replace]").addEventListener("click", function () { self.ResolveBreweryCollision("replace"); });
		dialog.querySelector("[data-brewery-collision-add]").addEventListener("click", function () { self.ResolveBreweryCollision("add"); });
		dialog.querySelector("[data-brewery-collision-cancel]").addEventListener("click", function () { self.ResolveBreweryCollision("cancel"); });
		if (typeof dialog.showModal === "function") dialog.showModal();
		else dialog.setAttribute("open", "open");
		return true;
	},

	ResolveBreweryCollision: function (decision) {
		var pending = this._pendingBrewerySession;
		if (this._breweryCollisionDialog && this._breweryCollisionDialog.open) this._breweryCollisionDialog.close();
		this._pendingBrewerySession = null;
		if (!pending || decision === "cancel") return false;
		if (decision === "add") {
			var current = this.GetBreweryState();
			var incoming = pending.session.selection && Array.isArray(pending.session.selection.cards) ? pending.session.selection.cards : [];
			var combined = this.MergeBreweryCards(current.selection, incoming);
			this.breweryState.selection = combined;
			this.MarkBreweryDirty("cards");
			if (this.gCinter && typeof this.gCinter.SetCurrentBrewerySession === "function") {
				this.gCinter.SetCurrentBrewerySession(Object.assign({}, current.session, {
					selection: {
						cards: combined,
						ids: combined.map(function (card) { return card.identity.uci || card.identity.name || ""; })
					}
				}), { status: "working" });
			}
			this.RenderBrewerySelectionSummary();
			return true;
		}
		this.IntakeBrewerySession(pending.session, pending.command);
		return true;
	},

	GetBreweryState: function () {
		return this.breweryState || { profile: "magic", selection: [], session: null };
	},

	MarkBreweryDirty: function (reason) {
		var state = this.GetBreweryState();
		state.dirty = true;
		state.dirtyReasons = Array.isArray(state.dirtyReasons) ? state.dirtyReasons : [];
		if (reason && state.dirtyReasons.indexOf(reason) < 0) state.dirtyReasons.push(reason);
	},

	GetBreweryDirtyMessage: function () {
		var reasons = this.GetBreweryState().dirtyReasons || [];
		if (reasons.indexOf("rename") >= 0 && reasons.indexOf("quantity") >= 0) return "Deck renamed and card quantities changed. Save to apply changes to Collection.";
		if (reasons.indexOf("rename") >= 0) return "Deck renamed. Save to apply changes to Collection.";
		if (reasons.indexOf("quantity") >= 0) return "Card quantities changed. Save to apply changes to Collection.";
		if (reasons.indexOf("cards") >= 0) return "Cards changed. Save to apply changes to Collection.";
		return "Deck has unsaved changes. Save to apply changes to Collection.";
	},

	EnsureBreweryDirtyMarker: function () {
		var title = document.querySelector('#brewery-wrapper [data-brewery-deck-header] .brewery-surface__title');
		if (!title || title.querySelector(".brewery-deck-surface__dirty-marker")) return;
		var marker = document.createElement("span");
		var message = this.GetBreweryDirtyMessage();
		marker.className = "brewery-deck-surface__dirty-marker";
		marker.title = message;
		marker.setAttribute("aria-label", message);
		marker.setAttribute("tabindex", "0");
		var icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		icon.setAttribute("class", "icon");
		icon.setAttribute("aria-hidden", "true");
		var use = document.createElementNS("http://www.w3.org/2000/svg", "use");
		use.setAttribute("href", "#icon-warningthin");
		use.setAttributeNS("http://www.w3.org/1999/xlink", "href", "#icon-warningthin");
		icon.appendChild(use);
		marker.appendChild(icon);
		marker.addEventListener("mouseenter", function () { this.ShowBreweryHoverStatus(this.GetBreweryDirtyMessage(), "brewery-deck-dirty"); }.bind(this));
		marker.addEventListener("mouseleave", function () { this.ClearBreweryHoverStatus("brewery-deck-dirty"); }.bind(this));
		marker.addEventListener("focus", function () { this.ShowBreweryHoverStatus(this.GetBreweryDirtyMessage(), "brewery-deck-dirty"); }.bind(this));
		marker.addEventListener("blur", function () { this.ClearBreweryHoverStatus("brewery-deck-dirty"); }.bind(this));
		title.appendChild(marker);
	},

	IsBreweryMagicBasicLand: function (card) {
		var name = String(card && card.identity && card.identity.name || "").toLowerCase().trim();
		return ["plains", "island", "swamp", "mountain", "forest", "wastes"].indexOf(name) >= 0;
	},

	UpdateBreweryCardQuantity: function (index, delta) {
		var state = this.GetBreweryState();
		var card = Array.isArray(state.selection) ? state.selection[index] : null;
		if (!card) return false;
		var current = Math.max(1, parseInt(card.quantity, 10) || 1);
		delta = parseInt(delta, 10) || 0;
		if (delta > 0 && current === 4 && String(state.profile || "").toLowerCase() === "magic" && !this.IsBreweryMagicBasicLand(card)) {
			if (!window.confirm("Are you sure you want more than 4 of this type of card?")) return false;
		}
		if (delta < 0 && current === 1) {
			var cardName = card.identity && card.identity.name || "this card";
			if (!window.confirm("Remove " + cardName + " from Brewery?")) return false;
		}
		var next = current + delta;
		if (next < 1) {
			state.selection.splice(index, 1);
		} else {
			card.quantity = next;
			if (card.source_card && typeof card.source_card === "object") card.source_card.count = next;
		}
		this.MarkBreweryDirty(next < 1 ? "cards" : "quantity");
		this.EnsureBreweryDirtyMarker();
		if (next >= 1) {
			var row = document.querySelector('#brewery-wrapper [data-brewery-deck-list] .brewery-card-list__item:nth-child(' + (index + 1) + ')');
			var stepper = row && row.querySelector(".brewery-card-list__quantity");
			if (stepper) {
				stepper.setAttribute("aria-label", String(next) + " copies");
				stepper.setAttribute("data-cardfile-deck-count", String(next));
				var value = stepper.querySelector(".promptcard-card__count-stepper-value");
				var decrement = stepper.querySelector(".promptcard-card__count-stepper-button--decrement");
				if (value) value.textContent = String(next);
				if (decrement) {
					decrement.textContent = next <= 1 ? "X" : "-";
					decrement.setAttribute("aria-label", next <= 1 ? "Remove card from Brewery" : "Decrease card count");
				}
				if (next >= 4) stepper.setAttribute("data-count-warning", "true"); else stepper.removeAttribute("data-count-warning");
				var increment = stepper.querySelector(".promptcard-card__count-stepper-button--increment");
				if (next >= 4) {
					if (increment) increment.setAttribute("data-count-warning", "true");
				} else if (increment) {
					increment.removeAttribute("data-count-warning");
				}
				if (decrement) {
					if (next <= 1) {
						if (decrement.className.indexOf("promptcard-card__count-stepper-button--danger") < 0) decrement.className += " promptcard-card__count-stepper-button--danger";
					} else {
						decrement.className = decrement.className.replace(/\s*promptcard-card__count-stepper-button--danger/g, "");
					}
				}
				if (increment) increment.setAttribute("aria-label", next >= 4 ? "Maximum copies reached" : "Increase card count");
			}
			this.UpdateBreweryCountSurfaces();
			if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") this.gCinter.UpdateStatusBar(this.GetBreweryDirtyMessage(), { origin: "Brewery.Decks", state: "working" });
		} else {
			this.RenderBrewerySelectionSummary();
		}
		this.SyncBrewerySessionState();
		return true;
	},

	UpdateBreweryZoneCardQuantity: function (zone, index, delta) {
		var state = this.GetBreweryState();
		var cards = state.zones && Array.isArray(state.zones[zone]) ? state.zones[zone] : [];
		var card = cards[index];
		if (!card) return false;
		var current = Math.max(1, parseInt(card.quantity, 10) || 1);
		delta = parseInt(delta, 10) || 0;
		if (delta > 0 && current === 4 && String(state.profile || "").toLowerCase() === "magic" && !this.IsBreweryMagicBasicLand(card)) {
			if (!window.confirm("Are you sure you want more than 4 of this type of card?")) return false;
		}
		if (delta < 0 && current === 1 && !window.confirm("Remove " + ((card.identity && card.identity.name) || "this card") + " from " + zone + "?")) return false;
		var next = current + delta;
		if (next < 1) cards.splice(index, 1);
		else card.quantity = next;
		this.MarkBreweryDirty(next < 1 ? "cards" : "quantity");
		this.SyncBrewerySessionState();
		this.RenderBrewerySurfaceState();
		return true;
	},

	UpdateBreweryCountSurfaces: function () {
		this.RenderBrewerySelectionSummary();
	},

	RenderBrewerySelectionSummary: function () {
		var state = this.GetBreweryState();
		var intentBar = document.querySelector('#brewery-wrapper [data-surface="intent-bar"]');
		var cards = Array.isArray(state.selection) ? state.selection : [];
		var count = cards.length;
		var total = cards.reduce(function (sum, card) { return sum + (parseInt(card.quantity, 10) || 1); }, 0);
		if (intentBar) {
			intentBar.textContent = "";
			var intentLabel = document.createElement("span");
			intentLabel.className = "brewery-surface__label";
			intentLabel.textContent = "Intent";
			intentBar.appendChild(intentLabel);
			var chips = [
				["Game", String(state.profile || "magic").toUpperCase()],
				["Cards", String(total)],
				["Types", String(count)],
				["Source", state.session && String(state.session.source || "").indexOf("deck") >= 0 ? "Deck handoff" : (count ? "Brewery selection" : "Awaiting selection")]
			];
			chips.forEach(function (entry) {
				var chip = document.createElement("span");
				chip.className = "brewery-intent__chip";
				chip.textContent = entry[0] + ": " + entry[1];
				intentBar.appendChild(chip);
			});
			var template = document.querySelector("#brewery-intent-select-template");
			var intent = state.intent || (state.intent = { format: "standard", mode: "arena", color: "any", searchScope: "working-deck" });
			var capabilities = BreweryIntentCapabilities.get(state.profile);
			capabilities.controls.filter(function (control) { return control.type === "select"; }).forEach(function (controlDefinition) {
				if (!template) return;
				var fragment = template.content.cloneNode(true);
				var label = fragment.querySelector("[data-intent-label]");
				var select = fragment.querySelector("[data-intent-select]");
				label.textContent = controlDefinition.label;
				label.setAttribute("for", "brewery-intent-" + controlDefinition.key);
				select.id = "brewery-intent-" + controlDefinition.key;
				select.name = controlDefinition.key;
				select.setAttribute("aria-label", controlDefinition.label);
				controlDefinition.options.forEach(function (optionDefinition) {
					var option = document.createElement("option");
					option.value = optionDefinition[0];
					option.textContent = optionDefinition[1];
					select.appendChild(option);
				});
				select.value = intent[controlDefinition.key] || controlDefinition.options[0][0];
				select.addEventListener("change", function (event) {
					intent[controlDefinition.key] = event.target.value;
					if (window.CardQueryContract) state.query = window.CardQueryContract.fromBreweryIntent(intent, state.profile);
					state.lastInteractionLabel = controlDefinition.label + " updated · Canvas refreshed";
					this.RenderBrewerySurfaceState();
				}.bind(this));
				intentBar.appendChild(fragment);
			}.bind(this));
			intentBar.setAttribute("data-brewery-selection-count", String(count));
		}
		this.RenderBrewerySurfaceState();
	},

	RenderBrewerySynergyCanvas: function (view, cards, state) {
		if (!view) return;
		view.textContent = "";
		var total = cards.reduce(function (sum, card) { return sum + (parseInt(card.quantity, 10) || 1); }, 0);
		var game = String((cards[0] && cards[0].game) || state.profile || "magic").toLowerCase();
		var gameLabels = { magic: "Magic", pokemon: "Pokémon", yugioh: "Yu-Gi-Oh!" };
		var gameLabel = gameLabels[game] || game;
		var cardKey = function (card) { return String(card && card.identity && (card.identity.uci || card.identity.name) || ""); };
		var selectedId = String(state.selectedCardId || "");
		var selected = cards.filter(function (card) { return cardKey(card) === selectedId; })[0] || null;
		var intent = state.intent || {};
		var searchScope = String(intent.searchScope || "working-deck");
		var demoMatches = selected && searchScope === "working-deck" ? this.GetBreweryDemoSynergyMatches(cards, selected, intent) : [];
		view.setAttribute("data-brewery-synergy-game", game);
		if (!cards.length) {
			view.setAttribute("data-brewery-synergy-state", "empty");
			var empty = document.createElement("div");
			empty.className = "brewery-surface__empty brewery-synergy__empty-state";
			var emptyTitle = document.createElement("strong");
			emptyTitle.textContent = "Add cards to begin the synergy view.";
			empty.appendChild(emptyTitle);
			var emptyMessage = document.createElement("span");
			emptyMessage.textContent = "Use Add Cards, Send to Brewery, or send a deck from Collection.";
			empty.appendChild(emptyMessage);
			view.appendChild(empty);
			return;
		}
		var partial = cards.some(function (card) {
			return !(card.identity && card.identity.name) || !(card.common && card.common.type_line);
		});
		view.setAttribute("data-brewery-synergy-state", partial ? "partial" : "ready");
		var surface = document.createElement("section");
		surface.className = "brewery-synergy";
		surface.setAttribute("aria-label", gameLabel + " synergy canvas");
		var header = document.createElement("header");
		header.className = "brewery-synergy__header";
		var heading = document.createElement("h2");
		heading.textContent = "Synergy Canvas";
		header.appendChild(heading);
		var summary = document.createElement("p");
		summary.className = "brewery-synergy__summary";
		summary.textContent = total + " card" + (total === 1 ? "" : "s") + " · " + cards.length + " type" + (cards.length === 1 ? "" : "s");
		header.appendChild(summary);
		if (state.lastInteractionLabel) {
			var interaction = document.createElement("span");
			interaction.className = "brewery-synergy__interaction";
			interaction.textContent = state.lastInteractionLabel;
			header.appendChild(interaction);
		}
		if (partial) {
			var partialMessage = document.createElement("p");
			partialMessage.className = "brewery-synergy__state";
			partialMessage.textContent = "Some card metadata is still incomplete. Review the Diagnostics rail; analysis remains provider-pending.";
			header.appendChild(partialMessage);
		}
		surface.appendChild(header);
		var focus = document.createElement("section");
		focus.className = "brewery-synergy__focus";
		var focusLabel = document.createElement("span");
		focusLabel.className = "brewery-synergy__eyebrow";
		focusLabel.textContent = "Focus card";
		focus.appendChild(focusLabel);
		if (!selected) {
			var prompt = document.createElement("p");
			prompt.className = "brewery-synergy__focus-prompt";
			prompt.textContent = "Select a card from the Deck Rail to begin exploring relationships.";
			focus.appendChild(prompt);
			var promptHint = document.createElement("span");
			promptHint.textContent = "Matches will be scoped to the Working deck and organized by available metadata.";
			focus.appendChild(promptHint);
			var promptAction = document.createElement("button");
			promptAction.type = "button";
			promptAction.className = "brewery-synergy__focus-prompt-action";
			promptAction.textContent = "Choose a focus card";
			promptAction.addEventListener("click", function () {
				var firstCard = document.querySelector('#brewery-wrapper [data-surface="deck-drawer"] .brewery-card-list__item');
				if (firstCard) firstCard.click();
			});
			focus.appendChild(promptAction);
		} else {
			var focusCard = document.createElement("button");
			focusCard.type = "button";
			focusCard.className = "brewery-synergy__focus-card brewery-synergy__card";
			focusCard.setAttribute("data-card-state", "focused");
			focusCard.setAttribute("aria-label", "Focused card: " + (selected.identity.name || "card") + ". Clear focus.");
			var focusImageUrl = selected.visual && (selected.visual.image_url || selected.visual.imageUrl || selected.visual.url);
			var focusMedia = document.createElement("span");
			focusMedia.className = "brewery-synergy__card-media";
			if (focusImageUrl) {
				var focusImage = document.createElement("img");
				focusImage.src = focusImageUrl;
				focusImage.alt = selected.identity.name || "Focused card";
				focusMedia.appendChild(focusImage);
			} else {
				var focusPlaceholder = document.createElement("span");
				focusPlaceholder.className = "brewery-synergy__card-image-placeholder";
				focusPlaceholder.setAttribute("aria-hidden", "true");
				focusMedia.appendChild(focusPlaceholder);
			}
			focusCard.appendChild(focusMedia);
			var focusCopy = document.createElement("span");
			focusCopy.className = "brewery-synergy__focus-copy brewery-synergy__card-content";
			focusCopy.innerHTML = "<span class=\"brewery-synergy__card-state\">FOCUSED · CLEAR TO RESET</span><strong></strong><small></small><small class=\"brewery-synergy__card-provenance\"></small>";
			focusCopy.querySelector("strong").textContent = selected.identity.name || "Card metadata pending";
			focusCopy.querySelector("small").textContent = (selected.common && selected.common.type_line) || "Type metadata pending";
			focusCopy.querySelector(".brewery-synergy__card-provenance").textContent = "Source: " + String(selected.provenance && selected.provenance.provider || "working selection") + " · × " + (parseInt(selected.quantity, 10) || 1);
			focusCard.appendChild(focusCopy);
			focusCard.addEventListener("click", function () {
				state.selectedCardId = "";
				state.lastInteractionLabel = "Focus cleared";
				this.RenderBrewerySurfaceState();
			}.bind(this));
			focus.appendChild(focusCard);
			var focusStatus = document.createElement("span");
			focusStatus.className = "brewery-synergy__focus-status";
			focusStatus.textContent = "Focused from Deck Rail · reversible";
			focus.appendChild(focusStatus);
		}
		surface.appendChild(focus);
		var relationNote = document.createElement("div");
		relationNote.className = "brewery-synergy__relation-note";
		var intentSummary = [];
		if (intent.format) intentSummary.push(String(intent.format).toUpperCase());
		if (intent.mode) intentSummary.push(String(intent.mode).toUpperCase());
		if (intent.color && intent.color !== "any") intentSummary.push("Color: " + String(intent.color));
		if (selected && searchScope === "working-deck") relationNote.textContent = "Deterministic demo matches from the Working deck for " + (selected.identity.name || "the focused card") + (intentSummary.length ? " · " + intentSummary.join(" · ") : "") + " · " + demoMatches.length + " result" + (demoMatches.length === 1 ? "" : "s");
		else if (selected) relationNote.textContent = "Search scope: " + searchScope + " · provider pending for this source";
		else relationNote.textContent = "Choose a focus card to make the relationship rail specific.";
		surface.appendChild(relationNote);
		var branches = document.createElement("div");
		branches.className = "brewery-synergy__branches";
		var groups = {};
		var branchCards = selected && searchScope === "working-deck" ? demoMatches : (selected ? [] : cards);
		branchCards.forEach(function (card) {
			var typeLine = String(card.common && card.common.type_line || "Metadata pending");
			var groupName = typeLine.split("—")[0].trim() || "Metadata pending";
			if (!groups[groupName]) groups[groupName] = [];
			groups[groupName].push(card);
		});
		var branchDefinitions = [{ name: selected ? (searchScope === "working-deck" ? "Demo matches" : "Provider pending") : "Loaded cards", note: selected ? (searchScope === "working-deck" ? "matched from current working deck" : "search source is not connected") : "deterministic view from current selection", cards: branchCards }];
		if (!selected) Object.keys(groups).forEach(function (groupName) {
			branchDefinitions.push({
				name: groupName,
				note: String(groups[groupName].length) + " type" + (groups[groupName].length === 1 ? "" : "s"),
				cards: groups[groupName]
			});
		});
		branchDefinitions.forEach(function (branchDefinition, branchIndex) {
			var groupName = branchDefinition.name;
			var branch = document.createElement("section");
			branch.className = "brewery-synergy__branch";
			var branchHeader = document.createElement("div");
			branchHeader.className = "brewery-synergy__branch-header";
			var branchTitle = document.createElement("h3");
			branchTitle.textContent = branchDefinition.name;
			branchHeader.appendChild(branchTitle);
			var branchNote = document.createElement("span");
			branchNote.textContent = branchDefinition.note;
			branchHeader.appendChild(branchNote);
			branch.appendChild(branchHeader);
			var grid = document.createElement("div");
			grid.className = "brewery-synergy__grid";
			branchDefinition.cards.forEach(function (card) {
				var item = document.createElement("article");
				item.className = "brewery-synergy__card";
				item.setAttribute("tabindex", "0");
				item.setAttribute("data-card-state", cardKey(card) === selectedId ? "focused" : (card.common && card.common.type_line ? "loaded" : "metadata-pending"));
				item.setAttribute("aria-pressed", cardKey(card) === selectedId ? "true" : "false");
				item.setAttribute("aria-label", "Focus " + ((card.identity && card.identity.name) || "card"));
				item.addEventListener("keydown", function (event) {
					if (event.key !== "Enter" && event.key !== " ") return;
					event.preventDefault();
					this.SetBreweryFocusCard(card);
				}.bind(this));
				item.addEventListener("click", function () {
					this.SetBreweryFocusCard(card);
				}.bind(this));
				var media = document.createElement("div");
				media.className = "brewery-synergy__card-media";
				var imageUrl = card.visual && (card.visual.image_url || card.visual.imageUrl || card.visual.url);
				if (imageUrl && !/^blob:/i.test(String(imageUrl))) {
					var image = document.createElement("img");
					image.src = imageUrl;
					image.loading = "lazy";
					image.decoding = "async";
					image.alt = (card.identity && card.identity.name) || "Card";
					media.appendChild(image);
				} else {
					var imagePlaceholder = document.createElement("span");
					imagePlaceholder.className = "brewery-synergy__card-image-placeholder";
					imagePlaceholder.setAttribute("aria-hidden", "true");
					media.appendChild(imagePlaceholder);
				}
				item.appendChild(media);
				var content = document.createElement("div");
				content.className = "brewery-synergy__card-content";
				var cardMeta = document.createElement("div");
				cardMeta.className = "brewery-synergy__card-meta";
				var stateBadge = document.createElement("span");
				stateBadge.className = "brewery-synergy__card-state";
				stateBadge.textContent = cardKey(card) === selectedId ? "FOCUS" : (card.common && card.common.type_line ? "LOADED" : "METADATA PENDING");
				cardMeta.appendChild(stateBadge);
				var quantityLabel = document.createElement("span");
				quantityLabel.className = "brewery-synergy__card-quantity";
				quantityLabel.textContent = "× " + (parseInt(card.quantity, 10) || 1);
				cardMeta.appendChild(quantityLabel);
				content.appendChild(cardMeta);
				var name = document.createElement("h3");
				name.textContent = (card.identity && card.identity.name) || "Card metadata pending";
				content.appendChild(name);
				var type = document.createElement("p");
				type.textContent = (card.common && card.common.type_line) || "Type metadata pending";
				content.appendChild(type);
				var provenance = document.createElement("small");
				provenance.className = "brewery-synergy__card-provenance";
				provenance.textContent = "Source: " + String(card.provenance && card.provenance.provider || "working selection");
				content.appendChild(provenance);
				var actions = document.createElement("div");
				actions.className = "brewery-synergy__card-actions";
				var focusAction = document.createElement("button");
				focusAction.type = "button";
				focusAction.className = "brewery-synergy__card-focus-action";
				focusAction.textContent = cardKey(card) === selectedId ? "Focused" : "Focus card";
				focusAction.setAttribute("aria-label", cardKey(card) === selectedId ? "Focused card" : "Focus " + ((card.identity && card.identity.name) || "card"));
				focusAction.addEventListener("click", function (event) {
					event.stopPropagation();
					this.SetBreweryFocusCard(card);
				}.bind(this));
				actions.appendChild(focusAction);
				content.appendChild(actions);
				item.appendChild(content);
				grid.appendChild(item);
			}.bind(this));
			branch.appendChild(grid);
			branches.appendChild(branch);
		});
		surface.appendChild(branches);
		this.BindBrewerySynergyScrollFallback(branches);
		view.appendChild(surface);
	},

	/*
	 * The canvas has two nested scroll axes: branches scroll vertically and the
	 * cards in each branch scroll horizontally.  Some embedded webviews route a
	 * trackpad or touch gesture to neither native overflow element.  Keep the
	 * native scrollbars, but provide a small axis-aware fallback for those input
	 * paths.  A drag only suppresses activation after it has crossed the
	 * threshold, so ordinary card clicks and keyboard selection are unchanged.
	 */
	BindBrewerySynergyScrollFallback: function (branches) {
		if (!branches || branches.__brewerySynergyScrollBound) return;
		branches.__brewerySynergyScrollBound = true;
		var dragThreshold = 6;
		var bindGrid = function (grid) {
			var drag = null;
			grid.setAttribute("tabindex", "0");
			grid.setAttribute("role", "region");
			grid.setAttribute("aria-label", "Related cards. Scroll horizontally.");
			var routeWheel = function (event) {
				// Steam/embedded WebKit can dispatch legacy mousewheel events instead
				// of the standard WheelEvent used by current browsers.
				var verticalDelta = typeof event.deltaY === "number" ? event.deltaY : (typeof event.wheelDeltaY === "number" ? -event.wheelDeltaY : (event.detail || 0) * 16);
				var horizontalDelta = typeof event.deltaX === "number" ? event.deltaX : (typeof event.wheelDeltaX === "number" ? -event.wheelDeltaX : 0);
				horizontalDelta = horizontalDelta || (event.shiftKey ? verticalDelta : 0);
				if (Math.abs(horizontalDelta) > Math.abs(verticalDelta) || event.shiftKey) {
					if (!horizontalDelta) return;
					grid.scrollLeft += horizontalDelta;
					event.preventDefault();
					return;
				}
				if (!verticalDelta) return;
				branches.scrollTop += verticalDelta;
				event.preventDefault();
			};
			grid.addEventListener("wheel", routeWheel, { passive: false });
			grid.addEventListener("mousewheel", routeWheel, { passive: false });
			grid.addEventListener("DOMMouseScroll", routeWheel, { passive: false });
			grid.addEventListener("keydown", function (event) {
				var amount = Math.max(120, Math.round(grid.clientWidth * .75));
				if (event.key === "ArrowLeft") grid.scrollLeft -= 48;
				else if (event.key === "ArrowRight") grid.scrollLeft += 48;
				else if (event.key === "PageUp") grid.scrollLeft -= amount;
				else if (event.key === "PageDown") grid.scrollLeft += amount;
				else if (event.key === "Home") grid.scrollLeft = 0;
				else if (event.key === "End") grid.scrollLeft = grid.scrollWidth;
				else return;
				event.preventDefault();
			});
			grid.addEventListener("pointerdown", function (event) {
				if (event.button !== undefined && event.button !== 0) return;
				drag = {
					pointerId: event.pointerId,
					startX: event.clientX,
					startY: event.clientY,
					gridLeft: grid.scrollLeft,
					branchesTop: branches.scrollTop,
					axis: ""
				};
				try { grid.setPointerCapture(event.pointerId); } catch (_) { }
			});
			grid.addEventListener("pointermove", function (event) {
				if (!drag || event.pointerId !== drag.pointerId) return;
				var x = event.clientX - drag.startX;
				var y = event.clientY - drag.startY;
				if (!drag.axis && Math.max(Math.abs(x), Math.abs(y)) >= dragThreshold) drag.axis = Math.abs(x) >= Math.abs(y) ? "x" : "y";
				if (!drag.axis) return;
				if (drag.axis === "x") grid.scrollLeft = drag.gridLeft - x;
				else branches.scrollTop = drag.branchesTop - y;
				event.preventDefault();
			}, { passive: false });
			var finishDrag = function (event) {
				if (!drag || event.pointerId !== drag.pointerId) return;
				if (drag.axis) grid.__brewerySuppressCardClickUntil = Date.now() + 250;
				try { grid.releasePointerCapture(event.pointerId); } catch (_) { }
				drag = null;
			};
			grid.addEventListener("pointerup", finishDrag);
			grid.addEventListener("pointercancel", finishDrag);
			// Older embedded WebKit builds have touch events but no PointerEvent.
			// Give them the same axis lock and click-vs-drag behavior.
			if (typeof window.PointerEvent === "undefined") {
				var touchDrag = null;
				grid.addEventListener("touchstart", function (event) {
					var touch = event.changedTouches && event.changedTouches[0];
					if (!touch) return;
					touchDrag = { identifier: touch.identifier, startX: touch.clientX, startY: touch.clientY, gridLeft: grid.scrollLeft, branchesTop: branches.scrollTop, axis: "" };
				}, { passive: true });
				grid.addEventListener("touchmove", function (event) {
					if (!touchDrag) return;
					var touch = Array.prototype.filter.call(event.changedTouches || [], function (entry) { return entry.identifier === touchDrag.identifier; })[0];
					if (!touch) return;
					var x = touch.clientX - touchDrag.startX;
					var y = touch.clientY - touchDrag.startY;
					if (!touchDrag.axis && Math.max(Math.abs(x), Math.abs(y)) >= dragThreshold) touchDrag.axis = Math.abs(x) >= Math.abs(y) ? "x" : "y";
					if (!touchDrag.axis) return;
					if (touchDrag.axis === "x") grid.scrollLeft = touchDrag.gridLeft - x;
					else branches.scrollTop = touchDrag.branchesTop - y;
					event.preventDefault();
				}, { passive: false });
				var finishTouchDrag = function () {
					if (touchDrag && touchDrag.axis) grid.__brewerySuppressCardClickUntil = Date.now() + 250;
					touchDrag = null;
				};
				grid.addEventListener("touchend", finishTouchDrag);
				grid.addEventListener("touchcancel", finishTouchDrag);
			}
			grid.addEventListener("click", function (event) {
				if (Date.now() > (grid.__brewerySuppressCardClickUntil || 0)) return;
				event.preventDefault();
				event.stopImmediatePropagation();
			}, true);
		};
		Array.prototype.forEach.call(branches.querySelectorAll(".brewery-synergy__grid"), bindGrid);
	},

	SetBreweryFocusCard: function (card) {
		var state = this.GetBreweryState();
		if (!state || !card) return;
		state.selectedCardId = card.identity && (card.identity.uci || card.identity.name) || "";
		state.lastInteractionLabel = "Focus updated · Canvas refreshed from Working deck";
		this.RenderBrewerySurfaceState();
	},

	GetBreweryDemoSynergyMatches: function (cards, selected, intent) {
		var selectedType = String(selected && selected.common && selected.common.type_line || "").toLowerCase();
		var selectedGame = String(selected && selected.game || "").toLowerCase();
		var selectedKeywords = Array.isArray(selected && selected.common && selected.common.keywords) ? selected.common.keywords.map(function (keyword) { return String(keyword).toLowerCase(); }) : [];
		var color = String(intent && intent.color || "any").toLowerCase();
		return cards.filter(function (card) { return card !== selected && card && card.identity; }).map(function (card) {
			var type = String(card.common && card.common.type_line || "").toLowerCase();
			var keywords = Array.isArray(card.common && card.common.keywords) ? card.common.keywords.map(function (keyword) { return String(keyword).toLowerCase(); }) : [];
			var score = 0;
			if (selectedGame && String(card.game || "").toLowerCase() === selectedGame) score += 2;
			if (selectedType && type && type.split(/[,— -]+/).some(function (token) { return token.length > 2 && selectedType.indexOf(token) >= 0; })) score += 3;
			if (selectedKeywords.some(function (keyword) { return keywords.indexOf(keyword) >= 0; })) score += 4;
			if (color !== "any" && type.indexOf(color) >= 0) score += 1;
			return { card: card, score: score };
		}).sort(function (left, right) {
			return right.score - left.score || String(left.card.identity.name || "").localeCompare(String(right.card.identity.name || ""));
		}).slice(0, 12).map(function (entry) { return entry.card; });
	},

	RenderBrewerySurfaceState: function () {
		var state = this.GetBreweryState();
		var cards = Array.isArray(state.selection) ? state.selection : [];
		state.zones = state.zones && typeof state.zones === "object" ? state.zones : {};
		state.zones["main-deck"] = cards;
		if (!Array.isArray(state.zones.sideboard)) state.zones.sideboard = [];
		var total = cards.reduce(function (sum, card) { return sum + (parseInt(card.quantity, 10) || 1); }, 0);
		var deckDrawer = document.querySelector('#brewery-wrapper [data-surface="deck-drawer"] [data-brewery-deck-surface]');
		var deckHeader = deckDrawer && deckDrawer.querySelector("[data-brewery-deck-header]");
		var deckList = deckDrawer && deckDrawer.querySelector("[data-brewery-deck-list]");
		var view = document.querySelector('#brewery-wrapper [data-surface="synergy-canvas"]');
		var diagnostics = document.querySelector('#brewery-wrapper [data-surface="diagnostics-bar"]');
		var toolbarCenter = document.querySelector('#brewery-wrapper [data-surface="toolbar"] .toolbar-center');
		if (toolbarCenter) {
			toolbarCenter.textContent = "";
			var status = document.createElement("div");
			status.className = "brewery-status-indicators";
			[["Source", cards.length ? "Retrieved" : "Waiting"], ["Metadata", cards.length && cards.every(function (card) { return card.identity && card.identity.name; }) ? "Available" : "Partial"], ["Analysis", "Provider pending"]].forEach(function (entry) {
				var indicator = document.createElement("span");
				indicator.className = "brewery-status-indicator";
				indicator.textContent = entry[0] + ": " + entry[1];
				status.appendChild(indicator);
			});
			toolbarCenter.appendChild(status);
		}
		var environment = document.querySelector('#brewery-wrapper [data-brewery-environment-status]');
		if (environment) {
			environment.textContent = "";
			[["Game", String(state.profile || "magic").toUpperCase()], ["Cards", String(total)], ["Source", state.session && state.session.source ? state.session.source : "Local selection"], ["State", state.dirty ? "Unsaved changes" : "Working state"]].forEach(function (entry) {
				var item = document.createElement("div");
				item.className = "brewery-environment-status__item";
				var label = document.createElement("span");
				label.textContent = entry[0];
				var value = document.createElement("strong");
				value.textContent = entry[1];
				item.appendChild(label);
				item.appendChild(value);
				environment.appendChild(item);
			});
		}
		if (deckDrawer) {
			if (!deckHeader) { deckHeader = document.createElement("div"); deckHeader.setAttribute("data-brewery-deck-header", ""); deckDrawer.insertBefore(deckHeader, deckDrawer.firstChild); }
			if (!deckList) { deckList = document.createElement("div"); deckList.setAttribute("data-brewery-deck-list", ""); deckDrawer.appendChild(deckList); }
			deckHeader.textContent = "";
			deckList.textContent = "";
			var title = document.createElement("div");
			title.className = "brewery-surface__title";
			var titleText = document.createElement("span");
			titleText.textContent = state.workingTitle || (cards.length ? "Working cards" : "Deck workspace");
			title.appendChild(titleText);
			if (state.dirty) {
				var dirtyMarker = document.createElement("span");
				dirtyMarker.className = "brewery-deck-surface__dirty-marker";
				var dirtyMessage = this.GetBreweryDirtyMessage();
				dirtyMarker.title = dirtyMessage;
				dirtyMarker.setAttribute("aria-label", dirtyMessage);
				dirtyMarker.setAttribute("tabindex", "0");
				dirtyMarker.addEventListener("mouseenter", function () { this.ShowBreweryHoverStatus(this.GetBreweryDirtyMessage(), "brewery-deck-dirty"); }.bind(this));
				dirtyMarker.addEventListener("mouseleave", function () { this.ClearBreweryHoverStatus("brewery-deck-dirty"); }.bind(this));
				dirtyMarker.addEventListener("focus", function () { this.ShowBreweryHoverStatus(this.GetBreweryDirtyMessage(), "brewery-deck-dirty"); }.bind(this));
				dirtyMarker.addEventListener("blur", function () { this.ClearBreweryHoverStatus("brewery-deck-dirty"); }.bind(this));
				var warningIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
				warningIcon.className.baseVal = "icon";
				warningIcon.setAttribute("aria-hidden", "true");
				warningIcon.setAttribute("focusable", "false");
				var warningUse = document.createElementNS("http://www.w3.org/2000/svg", "use");
				warningUse.setAttribute("href", "#icon-warningthin");
				warningUse.setAttributeNS("http://www.w3.org/1999/xlink", "href", "#icon-warningthin");
				warningIcon.appendChild(warningUse);
				dirtyMarker.appendChild(warningIcon);
				title.appendChild(dirtyMarker);
			}
			if (cards.length || state.workingTitle) {
				var editButton = document.createElement("button");
				editButton.type = "button";
				editButton.className = "brewery-deck-surface__edit";
				editButton.setAttribute("aria-label", "Edit deck name");
				editButton.title = "Edit deck name";
				var editIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
				editIcon.setAttribute("class", "icon");
				editIcon.setAttribute("aria-hidden", "true");
				editIcon.setAttribute("focusable", "false");
				var editUse = document.createElementNS("http://www.w3.org/2000/svg", "use");
				editUse.setAttribute("href", "#icon-pencil");
				editUse.setAttributeNS("http://www.w3.org/1999/xlink", "href", "#icon-pencil");
				editIcon.appendChild(editUse);
				editButton.appendChild(editIcon);
				editButton.addEventListener("click", function () { this.BeginBreweryDeckNameEdit(title, titleText); }.bind(this));
				title.appendChild(editButton);
			}
			deckHeader.appendChild(title);
			var mainZoneLabel = document.createElement("div");
			mainZoneLabel.className = "brewery-deck-zone__label";
			mainZoneLabel.textContent = "Main deck · " + total + " card" + (total === 1 ? "" : "s");
			deckList.appendChild(mainZoneLabel);
			if (!cards.length) {
				var empty = document.createElement("p");
				empty.className = "brewery-surface__empty";
				empty.textContent = "Add cards to begin building this Brewery work.";
				deckList.appendChild(empty);
			} else {
				var list = document.createElement("div");
				list.className = "brewery-card-list";
				cards.forEach(function (card, cardIndex) {
					var row = document.createElement("article");
					row.className = "brewery-card-list__item";
					row.setAttribute("data-brewery-card-index", String(cardIndex));
					row.setAttribute("tabindex", "0");
					row.setAttribute("role", "button");
					row.setAttribute("aria-label", "Focus " + ((card.identity && card.identity.name) || "card") + " in Synergy Canvas");
					row.addEventListener("click", function (event) {
						if (event.target && event.target.closest("button, input, select, textarea")) return;
						this.breweryState.selectedCardId = card.identity && (card.identity.uci || card.identity.name) || "";
						this.RenderBrewerySurfaceState();
					}.bind(this));
					row.addEventListener("keydown", function (event) {
						if (event.key !== "Enter" && event.key !== " ") return;
						event.preventDefault();
						this.breweryState.selectedCardId = card.identity && (card.identity.uci || card.identity.name) || "";
						this.RenderBrewerySurfaceState();
					}.bind(this));
					var sourceCard = card.source_card && typeof card.source_card === "object" ? card.source_card : {};
					var sourceSnapshot = sourceCard.snapshot && typeof sourceCard.snapshot === "object" ? sourceCard.snapshot : {};
					var sourceReference = sourceCard.reference && typeof sourceCard.reference === "object" ? sourceCard.reference : {};
					var referenceSnapshot = sourceReference.snapshot && typeof sourceReference.snapshot === "object" ? sourceReference.snapshot : {};
					var imageCandidates = [card.visual && (card.visual.image_url || card.visual.imageUrl || card.visual.url), card.image_url, card.imageUrl, card.card_url, sourceCard.image_url, sourceCard.imageUrl, sourceCard.card_url, sourceSnapshot.image_url, sourceSnapshot.card_url, sourceSnapshot.image_uris && sourceSnapshot.image_uris.normal, sourceReference.image_url, sourceReference.card_url, sourceReference.image_uris && sourceReference.image_uris.normal, referenceSnapshot.image_url, referenceSnapshot.card_url, referenceSnapshot.image_uris && referenceSnapshot.image_uris.normal];
					var imageUrl = "";
					for (var imageIndex = 0; imageIndex < imageCandidates.length; imageIndex++) {
						var candidate = String(imageCandidates[imageIndex] || "").trim();
						if (candidate && !/^blob:/i.test(candidate)) { imageUrl = candidate; break; }
					}
					if (imageUrl) {
						var popoverId = "brewery-card-preview-" + String(cards.indexOf(card));
						var thumbButton = document.createElement("button");
						thumbButton.type = "button";
						thumbButton.className = "brewery-card-list__image-button";
						thumbButton.setAttribute("popovertarget", popoverId);
						thumbButton.setAttribute("popovertargetaction", "toggle");
						thumbButton.setAttribute("aria-label", "Preview " + (card.identity && card.identity.name || "card image"));
						thumbButton.title = "Preview card image";
						var image = document.createElement("img");
						image.className = "brewery-card-list__image";
						image.dataset.thumbState = "loading";
						image.src = imageUrl;
						image.alt = "";
						image.addEventListener("load", function () { image.dataset.thumbState = "loaded"; });
						image.addEventListener("error", function () { image.dataset.thumbState = "error"; });
						thumbButton.appendChild(image);
						row.appendChild(thumbButton);
						var popover = document.createElement("div");
						popover.id = popoverId;
						popover.className = "brewery-card-list__preview";
						popover.setAttribute("popover", "auto");
						popover.setAttribute("data-animation", "dollyIn");
						popover.setAttribute("data-anim-duration", "240");
						popover.setAttribute("data-anim-when", "group");
						var previewStack = document.createElement("div");
						previewStack.className = "brewery-card-list__preview-stack";
						var previewCount = Math.min(Math.max(1, parseInt(card.quantity, 10) || 1), 8);
						for (var previewIndex = previewCount - 1; previewIndex >= 0; previewIndex--) {
							var previewCard = document.createElement("div");
							previewCard.className = "brewery-card-list__preview-card" + (previewIndex === 0 ? " is-lead" : "");
							previewCard.style.setProperty("--card-copy-index", String(previewIndex));
							previewCard.style.setProperty("--card-fan-offset", String(previewIndex));
							previewCard.style.zIndex = String(100 - previewIndex);
							if (previewIndex !== 0) {
								previewCard.setAttribute("data-anim-item", "true");
								previewCard.setAttribute("data-animation", "cardFanOpen");
								previewCard.setAttribute("data-anim-duration", "360");
								previewCard.setAttribute("data-anim-when", "group");
							}
							var previewImage = document.createElement("img");
							previewImage.dataset.thumbState = "loading";
							previewImage.src = imageUrl;
							previewImage.alt = previewIndex === 0 ? (card.identity && card.identity.name || "Card preview") : "";
							previewImage.addEventListener("load", function () { this.dataset.thumbState = "loaded"; });
							previewImage.addEventListener("error", function () { this.dataset.thumbState = "error"; });
							previewCard.appendChild(previewImage);
							previewStack.appendChild(previewCard);
						}
						popover.appendChild(previewStack);
						row.appendChild(popover);
						var positionPreview = function () {
							if (!popover.matches(":popover-open")) return;
							var thumbRect = thumbButton.getBoundingClientRect();
							var popoverRect = popover.getBoundingClientRect();
							var gap = 8;
							var left = thumbRect.left - popoverRect.width - gap;
							if (left < gap) left = thumbRect.right + gap;
							var top = thumbRect.top + ((thumbRect.height - popoverRect.height) / 2);
							var maxTop = window.innerHeight - popoverRect.height - gap;
							if (maxTop < gap) maxTop = gap;
							var maxLeft = window.innerWidth - popoverRect.width - gap;
							if (maxLeft < gap) maxLeft = gap;
							popover.style.left = Math.max(gap, Math.min(left, maxLeft)) + "px";
							popover.style.top = Math.max(gap, Math.min(top, maxTop)) + "px";
						};
						var hoverTimer = null;
						var showPreview = function () {
							if (typeof popover.showPopover !== "function") return;
							popover.showPopover();
							var animationManager = window.__AnimationManager || (window.Cinter && window.Cinter.Animation);
							if (animationManager && typeof animationManager.play === "function") {
								animationManager.play(popover, "dollyIn", { durationMs: 240 });
							}
							window.requestAnimationFrame(function () {
								positionPreview();
								if (!animationManager || typeof animationManager.stagger !== "function") return;
								var copyCards = Array.prototype.slice.call(previewStack.querySelectorAll(".brewery-card-list__preview-card:not(.is-lead)"));
								animationManager.stagger(copyCards, {
									eachMs: 45,
									name: "cardFanOpen",
									opts: { durationMs: 360, delayMs: 240 }
								});
							});
						};
						row.addEventListener("mouseenter", function () {
							hoverTimer = window.setTimeout(showPreview, 180);
						});
						row.addEventListener("mouseleave", function () {
							if (hoverTimer) window.clearTimeout(hoverTimer);
							if (typeof popover.hidePopover === "function") popover.hidePopover();
						});
						row.addEventListener("focusin", showPreview);
						row.addEventListener("focusout", function (event) {
							if (event.relatedTarget && row.contains(event.relatedTarget)) return;
							if (typeof popover.hidePopover === "function") popover.hidePopover();
						});
						window.addEventListener("resize", positionPreview);
						window.addEventListener("scroll", positionPreview, true);
					} else {
						var placeholder = document.createElement("span");
						placeholder.className = "brewery-card-list__image brewery-card-list__image--placeholder";
						placeholder.setAttribute("aria-hidden", "true");
						row.appendChild(placeholder);
					}
					var name = document.createElement("span");
					name.className = "brewery-card-list__name";
					var nameLabel = document.createElement("strong");
					nameLabel.className = "brewery-card-list__name-label";
					nameLabel.textContent = card.identity && card.identity.name || "Card metadata pending";
					name.appendChild(nameLabel);
					var uciLabel = document.createElement("small");
					uciLabel.className = "brewery-card-list__uci";
					uciLabel.textContent = card.identity && card.identity.uci || "";
					if (uciLabel.textContent) name.appendChild(uciLabel);
					row.appendChild(name);
					var quantity = document.createElement("div");
					quantity.className = "brewery-card-list__quantity promptcard-card__count-stepper";
					var count = Math.max(1, parseInt(card.quantity, 10) || 1);
					quantity.setAttribute("aria-label", String(count) + " copies");
					quantity.setAttribute("data-cardfile-deck-count", String(count));
					if (count >= 4) quantity.setAttribute("data-count-warning", "true");
					var decrement = document.createElement("button");
					decrement.type = "button";
					decrement.className = "promptcard-card__count-stepper-button promptcard-card__count-stepper-button--decrement" + (count <= 1 ? " promptcard-card__count-stepper-button--danger" : "");
					decrement.textContent = count <= 1 ? "X" : "-";
					decrement.setAttribute("aria-label", count <= 1 ? "Remove card from Brewery" : "Decrease card count");
					var countText = document.createElement("span");
					countText.className = "promptcard-card__count-stepper-value";
					countText.textContent = String(count);
					var increment = document.createElement("button");
					increment.type = "button";
					increment.className = "promptcard-card__count-stepper-button promptcard-card__count-stepper-button--increment";
					increment.textContent = "+";
					increment.setAttribute("aria-label", count >= 4 ? "Maximum copies reached" : "Increase card count");
					if (count >= 4) increment.setAttribute("data-count-warning", "true");
					decrement.addEventListener("click", function (event) {
						event.preventDefault();
						event.stopPropagation();
						this.UpdateBreweryCardQuantity(cardIndex, -1);
						if (event.currentTarget && typeof event.currentTarget.blur === "function") event.currentTarget.blur();
					}.bind(this));
					increment.addEventListener("click", function (event) {
						event.preventDefault();
						event.stopPropagation();
						this.UpdateBreweryCardQuantity(cardIndex, 1);
						if (event.currentTarget && typeof event.currentTarget.blur === "function") event.currentTarget.blur();
					}.bind(this));
					quantity.appendChild(decrement);
					quantity.appendChild(countText);
					quantity.appendChild(increment);
					row.appendChild(quantity);
					list.appendChild(row);
				}.bind(this));
				deckList.appendChild(list);
			}
			var sideboardCards = state.zones && Array.isArray(state.zones.sideboard) ? state.zones.sideboard : [];
			var sideboardTotal = sideboardCards.reduce(function (sum, card) { return sum + (parseInt(card.quantity, 10) || 1); }, 0);
			var sideboardSection = document.createElement("section");
			sideboardSection.className = "brewery-deck-zone brewery-deck-zone--sideboard";
			sideboardSection.setAttribute("data-brewery-zone", "sideboard");
			var sideboardLabel = document.createElement("div");
			sideboardLabel.className = "brewery-deck-zone__label";
			sideboardLabel.textContent = "Sideboard · " + sideboardTotal + " card" + (sideboardTotal === 1 ? "" : "s");
			sideboardSection.appendChild(sideboardLabel);
			var sideboardAdd = document.createElement("button");
			sideboardAdd.type = "button";
			sideboardAdd.className = "brewery-deck-zone__add";
			sideboardAdd.textContent = "Add cards";
			sideboardAdd.addEventListener("click", function () { this.OpenBreweryCardPicker("sideboard"); }.bind(this));
			sideboardSection.appendChild(sideboardAdd);
			if (!sideboardCards.length) {
				var sideboardMessage = document.createElement("p");
				sideboardMessage.className = "brewery-surface__empty";
				sideboardMessage.textContent = "No sideboard cards loaded yet.";
				sideboardSection.appendChild(sideboardMessage);
			} else {
				var sideboardList = document.createElement("div");
				sideboardList.className = "brewery-card-list brewery-card-list--zone";
				sideboardCards.forEach(function (card, cardIndex) {
					var row = document.createElement("article");
					row.className = "brewery-card-list__item brewery-card-list__item--zone";
					var name = document.createElement("strong");
					name.className = "brewery-card-list__name-label";
					name.textContent = card.identity && card.identity.name || "Card metadata pending";
					row.appendChild(name);
					var quantity = document.createElement("span");
					quantity.className = "brewery-card-list__zone-quantity";
					quantity.textContent = "× " + (parseInt(card.quantity, 10) || 1);
					row.appendChild(quantity);
					var remove = document.createElement("button");
					remove.type = "button";
					remove.className = "brewery-card-list__zone-remove";
					remove.textContent = "Remove";
					remove.addEventListener("click", function () { this.UpdateBreweryZoneCardQuantity("sideboard", cardIndex, -1); }.bind(this));
					row.appendChild(remove);
					sideboardList.appendChild(row);
				}.bind(this));
				sideboardSection.appendChild(sideboardList);
			}
			deckList.appendChild(sideboardSection);
		}
		this.RenderBrewerySynergyCanvas(view, cards, state);
		if (diagnostics) {
			diagnostics.textContent = "";
			var diagnosticsLabel = document.createElement("span");
			diagnosticsLabel.className = "brewery-surface__label brewery-surface__label--diagnostics";
			diagnosticsLabel.textContent = "Diagnostics";
			diagnostics.appendChild(diagnosticsLabel);
			var metadataReady = cards.filter(function (card) { return card.identity && card.identity.name && card.common && card.common.type_line; }).length;
			[["Loaded", total + " card" + (total === 1 ? "" : "s")], ["Types", cards.length + " type" + (cards.length === 1 ? "" : "s")], ["Metadata", metadataReady + "/" + cards.length], ["Readiness", cards.length && metadataReady === cards.length ? "Presentation ready" : "Presentation partial"], ["Analysis", "Provider pending"]].forEach(function (entry) {
				var diagnostic = document.createElement("span");
				diagnostic.className = "brewery-surface__diagnostic";
				var label = document.createElement("small");
				label.textContent = entry[0];
				diagnostic.appendChild(label);
				var value = document.createElement("strong");
				value.className = "brewery-surface__diagnostic-value";
				value.textContent = entry[1];
				diagnostic.appendChild(value);
				diagnostics.appendChild(diagnostic);
			});
		}
	},

	BeginBreweryDeckNameEdit: function (title, titleText) {
		if (!title || !titleText || title.querySelector("input")) return;
		var state = this.GetBreweryState();
		var input = document.createElement("input");
		input.type = "text";
		input.className = "brewery-deck-surface__name-input";
		input.value = state.workingTitle || titleText.textContent || "";
		input.setAttribute("aria-label", "Deck name");
		var finish = function (commit) {
			var value = String(input.value || "").trim();
			if (commit && value) {
				state.workingTitle = value;
				this.MarkBreweryDirty("rename");
				if (state.deck) state.deck.name = value;
				if (state.session) {
					state.session = Object.assign({}, state.session, {
						deck: Object.assign({}, state.session.deck || {}, { name: value, title: value })
					});
				}
				if (this.gCinter && typeof this.gCinter.UpdateStatusBar === "function") this.gCinter.UpdateStatusBar(this.GetBreweryDirtyMessage(), { origin: "Brewery.Decks", state: "info" });
			}
			this.RenderBrewerySelectionSummary();
		}.bind(this);
		input.addEventListener("keydown", function (event) {
			if (event.key === "Enter") { event.preventDefault(); finish(true); }
			if (event.key === "Escape") { event.preventDefault(); finish(false); }
		});
		input.addEventListener("blur", function () { finish(true); }, { once: true });
		titleText.replaceWith(input);
		input.focus();
		input.select();
	},

	bindDrawerToggles: function () {
		var ws = document.getElementById('brewery-wrapper');
		if (!ws) return;
		var self = this;

		function bind(btn, side) {
			if (!btn || btn.__breweryToggleBound) return;
			btn.__breweryToggleBound = true;
			btn.addEventListener("click", function (e) {
				try { e.preventDefault(); } catch (_) { }
				self.toggleDrawer(side);
			});
		}

		var btnLeft = ws.querySelector('[data-brewery-toolbar] [data-toggle="left"]');
		var btnRight = ws.querySelector('[data-brewery-toolbar] [data-toggle="right"]');
		bind(btnLeft, "left");
		bind(btnRight, "right");
	},

	syncDrawerAriaFromClasses: function () {
		var ws = document.getElementById('brewery-wrapper');
		if (!ws) return;
		var leftClosed = ws.classList.contains('ws--no-left');
		var rightClosed = ws.classList.contains('ws--no-right');

		var leftBtn = ws.querySelector('[data-brewery-toolbar] [data-toggle="left"]');
		var rightBtn = ws.querySelector('[data-brewery-toolbar] [data-toggle="right"]');
		var leftDrawer = this.getDrawerElement(ws, 'left', 'left-drawer');
		var rightDrawer = this.getDrawerElement(ws, 'right', 'right-drawer');

		try { if (leftBtn) leftBtn.setAttribute('aria-expanded', leftClosed ? 'false' : 'true'); } catch (_) { }
		try { if (rightBtn) rightBtn.setAttribute('aria-expanded', rightClosed ? 'false' : 'true'); } catch (_) { }
		try { if (leftDrawer) leftDrawer.setAttribute('aria-hidden', leftClosed ? 'true' : 'false'); } catch (_) { }
		try { if (rightDrawer) rightDrawer.setAttribute('aria-hidden', rightClosed ? 'true' : 'false'); } catch (_) { }
	},

	bindWorkspaceHotkeys: function () {
		if (this._boundHotkeyHandler) return;
		var self = this;
		this._boundHotkeyHandler = function (event) {
			self.handleWorkspaceHotkey(event);
		};
		document.addEventListener('keydown', this._boundHotkeyHandler);
	},

	unbindWorkspaceHotkeys: function () {
		if (!this._boundHotkeyHandler) return;
		document.removeEventListener('keydown', this._boundHotkeyHandler);
		this._boundHotkeyHandler = null;
	},

	handleWorkspaceHotkey: function (event) {
		if (!event) return;
		if (event.defaultPrevented) return;
		if (!event.metaKey || event.ctrlKey || event.altKey) return;

		var ws = document.getElementById('brewery-wrapper');
		if (!ws) return;

		var key = event.key || '';
		var code = event.code || '';
		var side = null;

		if (key === '[' || code === 'BracketLeft') side = 'left';
		else if (key === ']' || code === 'BracketRight') side = 'right';
		if (!side) return;

		var btn = ws.querySelector('[data-brewery-toolbar] [data-toggle="' + side + '"]');
		if (!btn || btn.disabled) return;

		try { event.preventDefault(); } catch (_) { }
		this.toggleDrawer(side);
	},

	CanHandleCommand: function (commandName) {
		var command = String(commandName || "");
		return command === "toggle-left-drawer" ||
			command === "toggle-right-drawer" ||
			command === "open-brewery";
	},

	GetKeybindingContext: function () {
		return {
			workspace: "Brewery",
			commands: [
				"toggle-left-drawer",
				"toggle-right-drawer"
			],
			capabilities: {
				leftDrawer: true,
				rightDrawer: true
			}
		};
	},

	HandleEvent: function (cinter, e) {
		if (!e) return false;
		if (e.type === "enter") {
			this.BindBreweryToolbar();
			this.BindBreweryDeckActions();
			if (!this.ConsumePendingBrewerySession() && cinter && cinter !== this.gCinter) {
				this.gCinter = cinter;
				this.ConsumePendingBrewerySession();
			}
			this.bindDrawerToggles();
			this.syncDrawerAriaFromClasses();
			this.bindWorkspaceHotkeys();
			this.BindBreweryToolbarHoverStatuses();
			this.RenderBrewerySelectionSummary();
			return true;
		}
		if (e.type === "exit") {
			this.unbindWorkspaceHotkeys();
			return true;
		}
		return false;
	},

	ShowBreweryHoverStatus: function (message, token) {
		if (!message || !this.gCinter || typeof this.gCinter.UpdateStatusBar !== "function") return;
		this.gCinter.UpdateStatusBar(message, { mode: "hover", state: "info", origin: "Brewery.Toolbar", token: token || "brewery-toolbar" });
	},

	ClearBreweryHoverStatus: function (token) {
		if (!this.gCinter || typeof this.gCinter.UpdateStatusBar !== "function") return;
		this.gCinter.UpdateStatusBar("", { mode: "hover", clear: true, clearDelayMs: 0, token: token || "brewery-toolbar" });
	},

	BindBreweryToolbarHoverStatuses: function () {
		var root = document.getElementById("brewery-wrapper");
		if (!root) return;
		var bindings = [
			{ selector: "[data-brewery-add-cards]", message: "Add cards to Brewery.", token: "brewery-add-cards" },
			{ selector: "[data-toggle='left']", message: "Show or hide the Assistant drawer.", token: "brewery-left-drawer" },
			{ selector: "[data-toggle='right']", message: "Show or hide the Deck drawer.", token: "brewery-right-drawer" }
		];
		for (var i = 0; i < bindings.length; i++) {
			var binding = bindings[i];
			var el = root.querySelector(binding.selector);
			if (!el || el.__breweryHoverStatusBound) continue;
			el.__breweryHoverStatusBound = true;
			el.setAttribute("title", binding.message);
			(function (workspace, target, item) {
				target.addEventListener("mouseenter", function () { workspace.ShowBreweryHoverStatus(item.message, item.token); });
				target.addEventListener("mouseleave", function () { workspace.ClearBreweryHoverStatus(item.token); });
				target.addEventListener("focus", function () { workspace.ShowBreweryHoverStatus(item.message, item.token); });
				target.addEventListener("blur", function () { workspace.ClearBreweryHoverStatus(item.token); });
			})(this, el, binding);
		}
	},

	HandleCommand: function (commandDict) {
		var command = String(
			(commandDict && (commandDict.name || commandDict.action || commandDict.value)) || ""
		);
		if (command === "toggle-left-drawer") return this.toggleDrawer("left");
		if (command === "toggle-right-drawer") return this.toggleDrawer("right");
		if (command === "open-brewery") {
			var cinter = this.gCinter || window.Cinter;
			if (cinter && typeof cinter.ConsumeBrewerySession === "function") {
				var session = cinter.ConsumeBrewerySession();
				if (session && session.selection) { this.RequestBrewerySession(session, commandDict); return true; }
			}
		}
		return false;
	},
	/*
	 * PROPOSED (Hunk 4, new method) — consumes a Cinter-owned Brewery session from
	 * a Collection -> Brewery workspace switch, then routes the selection into the
	 * P0 coordinator spine.  Wired into HandleCommand's new "open-brewery" branch.
	*/
	OpenBrewerySession: function (session, commandDict) {
		if (this.gCinter && typeof this.gCinter.log === "function") {
			this.gCinter.log("[Brewery] OpenBrewerySession", (session.profile || "magic"),
				((session.selection && session.selection.ids || []).length) + " cards");
		}
		this.IntakeBrewerySession(session, commandDict);
	},
};
