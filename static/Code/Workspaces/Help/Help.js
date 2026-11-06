
/*

CinterHelp - Help system

*/

CinterHelp = function () {
};

CinterHelp.prototype = {

	constructor: CinterHelp,

	init: function (cinter, properties, callback) {
		this.properties = properties
		this.gCinter = cinter;
		callback()
	},

	FillOptions: function () {
		this.gCinter.ShowHTML();
	},

	HandleEvent: function (cinter, e) {
		if (e == null)
			return;
		console.log("CinterHelp.js HandleEvent = " + e.type + "," + e.keyCode);
		if (e.type == "enter") {
			this.FillOptions()
		}
		return false;
	},

	HandleCommand: function (optionSelected) {
		console.log("CinterHelp HandleCommand " + optionSelected.value)
	},
}

