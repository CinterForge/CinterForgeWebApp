/*
TabletopWorkspace - Development workspace for tabletop game design.
*/

// Using the Global Registry Pattern to avoid ES Module import errors.
// We assume TabletopStateEngine and TabletopZoneManager are attached to the window object.
const TabletopStateEngine = window.TabletopStateEngine;
const TabletopZoneManager = window.TabletopZoneManager;

TabletopWorkspace = function () {
	// We add these to the instance via the init method
	this.stateEngine = null;
	this.zoneManager = null;
};

TabletopWorkspace.prototype = {

	constructor: TabletopWorkspace,

	/*
	DRAWER LOOKUP CANONICALIZATION (Tabletop):
	- Canonical runtime names are drawer-based (`left-drawer/right-drawer`).
	- Use drawer-first runtime method names throughout.
	*/
	drawerIdForSide: function (side) {
		return side === 'right' ? 'right-drawer' : 'left-drawer';
	},

	drawerSelectorForSide: function (side) {
		if (side === 'running') return '#right-drawer, .right-drawer, [data-drawer="right"], [data-drawer-id="right-drawer"]';
		if (side === 'left') return '#left-drawer, .left-drawer, [data-drawer="left"], [data-drawer-id="left-drawer"]';
		return side === 'right' ? '#right-drawer, .right-drawer' : '#left-drawer, .left-drawer';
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

	init: function (cinter, properties, callback) {
		this.properties = properties || {};
		this.gCinter = cinter;

		// --- ROBUST INTEGRATION START ---
		// We check if the classes are available. If they aren't (due to loading order),
		// we don't crash. We rely on HandleEvent('enter') to try again.
		if (window.TabletopStateEngine && window.TabletopZoneManager) {
			this.stateEngine = new window.TabletopStateEngine();
			this.zoneManager = new window.TabletopZoneManager(this.stateEngine, '[data-tabletop-viewport]');
			console.log("[Tabletop] Engine and ZoneManager initialized successfully.");
		} else {
			console.warn("[Tabletop] TabletopStateEngine or TabletopZoneManager not found on window yet. Waiting for 'enter' event...");
		}
		// --- ROBUST INTEGRATION END ---

		if (typeof callback === "function") callback();
	},

	bindDrawerToggles: function () {
		var ws = document.getElementById('tabletop-wrapper');
		if (!ws) return;
		var self = this;

		function bind(btn, side) {
			if (!btn || btn.__tabletopToggleBound) return;
			btn.__tabletopToggleBound = true;
			btn.addEventListener("click", function (e) {
				try { e.preventDefault(); } catch (_) { }
				var cls = side === "left" ? "ws--no-left" : "ws--no-right";
				var willOpen = ws.classList.contains(cls);
				var drawerRef = btn.getAttribute('data-controls-drawer') || btn.getAttribute('aria-controls') || self.drawerIdForSide(side);
				var drawer = self.getDrawerElement(ws, side, drawerRef);
				ws.classList.toggle(cls);
				try { btn.setAttribute("aria-expanded", willOpen ? "true" : "false"); } catch (_) { }
				try { if (drawer) drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true'); } catch (_) { }
			});
		}

		var btnLeft = ws.querySelector('[data-tabletop-toolbar] [data-toggle="left"]');
		var btnRight = ws.querySelector('[data-tabletop-toolbar] [data-toggle="right"]');
		bind(btnLeft, "left");
		bind(btnRight, "right");
	},

	syncDrawerAriaFromClasses: function () {
		var ws = document.getElementById('tabletop-wrapper');
		if (!ws) return;
		var leftClosed = ws.classList.contains('ws--no-left');
		var rightClosed = ws.classList.contains('ws--no-right');

		var leftBtn = ws.querySelector('[data-tabletop-toolbar] [data-toggle="left"]');
		var rightBtn = ws.querySelector('[data-tabletop-toolbar] [data-toggle="right"]');
		var leftDrawer = this.getDrawerElement(ws, 'left', 'left-drawer');
		var rightDrawer = this.getDrawerElement(ws, 'right', 'right-drawer');

		try { if (leftBtn) leftBtn.setAttribute('aria-expanded', leftClosed ? 'false' : 'true'); } catch (_) { }
		try { if (rightBtn) rightBtn.setAttribute('aria-expanded', rightClosed ? 'false' : 'true'); } catch (_) { }
		try { if (leftDrawer) leftDrawer.setAttribute('aria-hidden', leftClosed ? 'true' : 'false'); } catch (_) { }
		try { if (rightDrawer) rightDrawer.setAttribute('aria-hidden', rightClosed ? 'true' : 'false'); } catch (_) { }
	},

	HandleEvent: function (cinter, e) {
		if (!e) return false;
		if (e.type === "enter") {
			this.bindDrawerToggles();
			this.syncDrawerAriaFromClasses();

			// --- RE-TRY INTEGRATION ON ENTER ---
			// If the engine failed to load in init(), attempt to load it now.
			if (!this.stateEngine && window.TabletopStateEngine && window.TabletopZoneManager) {
				this.stateEngine = new window.TabletopStateEngine();
				this.zoneManager = new window.TabletopZoneManager(this.stateEngine, '[data-tabletop-viewport]');
				console.log("[Tabletop] Engine and ZoneManager successfully initialized on 'enter' event.");
			}

			this.InitializeCards();
			return true;
		}
		return false;
	},

	HandleCommand: function () {
		return false;
	},

	InitializeCards: function () {
		if (!this.stateEngine) {
			console.warn("[Tabletop] Cannot initialize cards: stateEngine is not available.");
			return;
		}

		// --- REFINING THE EXISTING LOGIC ---
		CinterCards.init({ table: '#card-table' });

		// Create a new deck of CinterCards
		deck = new CinterCards.Deck();
		deck.addCards(CinterCards.all);
		deck.x = 40;
		deck.y = 50;

		// Create a second deck
		deck2 = new CinterCards.Deck();
		deck2.x = 40;
		deck2.y = 350;
		for (var card_index = 0; card_index < 52; card_index += 2) {
			deck2.addCards([deck.topCard()]);
		}
		deck.render({ immediate: true });
		deck2.render({ immediate: true });

		upperhand = new CinterCards.Hand({ faceUp: false, y: 50 });
		lowerhand = new CinterCards.Hand({ faceUp: true, y: 350 });

		deck.deal(5, [upperhand], 50);
		deck2.deal(5, [lowerhand], 50);

		discardPile = new CinterCards.Deck({ faceUp: true });
		discardPile.x = 550;
		discardPile.y = 50;
		deck.render({
			callback: function () {
				discardPile.addCard(deck.topCard());
				discardPile.render();
			}
		});

		discardPile2 = new CinterCards.Deck({ faceUp: true });
		discardPile2.x = 550;
		discardPile2.y = 350;
		deck2.render({
			callback: function () {
				discardPile2.addCard(deck2.topCard());
				discardPile2.render();
			}
		});

		upperhand_middle = new CinterCards.Hand({ faceUp: true, y: 150 });
		lowerhand_middle = new CinterCards.Hand({ faceUp: true, y: 250 });

		deck.deal(7, [upperhand_middle], 50);
		deck2.deal(7, [lowerhand_middle], 50);

		// Add a hook to the existing click logic to inform our StateEngine
		deck.click(function (card) {
			if (card === deck.topCard()) {
				upperhand.addCard(deck.topCard());
				upperhand.render();

				// NEW: Tell the engine a move happened in the DOM
				if (this.stateEngine) {
					this.stateEngine.moveCard(card.id, 'deck', 'hand');
				}
			}
		}.bind(this));

		deck2.click(function (card) {
			if (card === deck2.topCard()) {
				lowerhand.addCard(deck2.topCard());
				lowerhand.render();
			}
		});

		lowerhand.click(function (card) {
			lowerhand_middle.addCard(card);
			lowerhand_middle.render();
			lowerhand.render();
		});

		upperhand.click(function (card) {
			upperhand_middle.addCard(card);
			upperhand_middle.render();
			upperhand.render();
		});

		lowerhand_middle.click(function (card) {
			discardPile2.addCard(card);
			discardPile2.render();
			lowerhand.render();
		});

		upperhand_middle.click(function (card) {
			discardPile.addCard(card);
			discardPile.render();
			upperhand.render();
		});
	}
};
