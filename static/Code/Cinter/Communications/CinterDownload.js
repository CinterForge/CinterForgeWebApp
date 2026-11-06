/*
CinterDownload- Holds a single download
*/



(function () {
	// Declare global-to-page object to contain global-to-viewer elements.
	var global = (function () { return this; }).call();
	global.CinterDownload = {};
})();

CinterDownload = CinterDownload || function () { }; // keep existing namespace if defined

CinterDownload = function (cinter, url, path, type, completion, progress) {
	this.init(cinter, url, path, type, completion, progress);
};

CinterDownload.prototype = {

	constructor: CinterDownload,

	init: function (cinter, url, path, type, completion, progress) {
		this.cinter = cinter
		this.url = url
		this.path = path
		this.type = type
		this.completion = completion
		this.progress = progress
	}

};
