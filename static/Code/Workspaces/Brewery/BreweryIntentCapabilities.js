/*
 * Brewery intent capability contract.
 * The shared envelope stays game-neutral; each game declares only the controls
 * and values that its search/retrieval providers can understand.
 */
var BreweryIntentCapabilities = {
	magic: {
		game: "magic",
		controls: [
			{ key: "format", label: "Format", type: "select", options: [["standard", "Standard"], ["historic", "Historic"], ["commander", "Commander"]] },
			{ key: "mode", label: "Mode", type: "select", options: [["arena", "Arena"], ["paper", "Paper"]] },
			{ key: "color", label: "Colors", type: "select", options: [["any", "Any colors"], ["white", "White"], ["blue", "Blue"], ["black", "Black"], ["red", "Red"], ["green", "Green"], ["colorless", "Colorless"]] },
			{ key: "searchScope", label: "Search", type: "select", options: [["working-deck", "Working deck"], ["collection", "Current collection"], ["set", "Set or product"], ["deck", "Another deck"]] }
		],
		searchScopes: [
			["working-deck", "Working deck"],
			["collection", "Current collection"],
			["set", "Set or product"],
			["deck", "Another deck"]
		],
		availability: [["any", "Any"], ["owned", "Owned"], ["craftable", "Craftable"], ["buyable", "Buyable"]]
	},

	get: function (game) {
		return this[String(game || "magic").toLowerCase()] || this.magic;
	}
};
