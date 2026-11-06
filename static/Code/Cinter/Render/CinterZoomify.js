/*

CinterZoomify - Class that handles Image Operations

*/


(function () {
	var global = (function () { return this; }).call();
	global.CinterZoomify = {};
})();

CinterZoomify.initialize = function () {
}


CinterZoomify.GetScreenCoordinates = function (worldCoord) {
	if (Z.Viewport == undefined) {
		return
	}
	var zVal = Z.Viewport.getZoom();
	var screenOrigin = { x: 0, y: 84 };
	var screenOriginInImage = Z.Viewport.getClickCoordsInImage(screenOrigin, zVal, screenOrigin);

	var screenBotRight = { x: Z.viewerW, y: 84 + Z.viewerH };
	var screenBotRightInImage = Z.Viewport.getClickCoordsInImage(screenBotRight, zVal, screenBotRight);

	var top = 0;
	var left = 0;

	var imageCoords = new Object();
	imageCoords.x = (worldCoord.x - left);
	imageCoords.y = (worldCoord.z - top);

	var originInWorld = new Object();
	originInWorld.x = screenOriginInImage.x + left;
	originInWorld.y = screenOriginInImage.y + top;


	var bottomRightInWorld = new Object();
	bottomRightInWorld.x = screenBotRightInImage.x + left;
	bottomRightInWorld.y = screenBotRightInImage.y + top;

	var deltaFromOrigin = new Object();
	deltaFromOrigin.x = worldCoord.x - originInWorld.x;
	deltaFromOrigin.y = worldCoord.z - originInWorld.y;

	var xPercent = (worldCoord.x - originInWorld.x) / (bottomRightInWorld.x - originInWorld.x);
	var yPercent = (worldCoord.z - originInWorld.y) / (bottomRightInWorld.y - originInWorld.y);

	var screenPoint = new Object();

	screenPoint.x = screenOrigin.x + xPercent * (Z.viewerW);
	screenPoint.y = screenOrigin.y + yPercent * (Z.viewerH) - 84;

	return screenPoint;
}

CinterZoomify.GenerateZoomifyPOIs = function () {
	Z.annotationPanelVisible = 0;

	var zoomifyParameters = new Object();

	// zoomifyParameters.zAnnotationJSONObject = new Object();
	// zoomifyParameters.zAnnotationJSONObject.ZAS = new Object();

	// zoomifyParameters.zAnnotationJSONObject.ZAS.SETUP = new Object();
	// zoomifyParameters.zAnnotationJSONObject.ZAS.SETUP.PANELPOSITION="2";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.SETUP.INITIALVISIBILITY=1;
	// zoomifyParameters.zAnnotationJSONObject.ZAS.SETUP.POIVISIBILITY="1";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.SETUP.LABELVISIBILITY="1";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.SETUP.NOTEVISIBILITY="1";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.SETUP.MINSCALE=10;
	// zoomifyParameters.zAnnotationJSONObject.ZAS.SETUP.MAXSCALE=800;


	// zoomifyParameters.zAnnotationJSONObject.ZAS.POI = new Object();
	// zoomifyParameters.zAnnotationJSONObject.ZAS.POI.ID = "0";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.POI.NAME = "Cinter Points Of Interest";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.POI.X = "center";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.POI.Y = "center";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.POI.ZOOM = "-1";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.POI.USER = "Cinter Software";
	// zoomifyParameters.zAnnotationJSONObject.ZAS.POI.DATE = 19990901200444;
	// var doExample = true;
	// {
	//     //Example params
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS = new Array();
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0] = new Object();
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL = new Array();
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0] = new Object();
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].ID = 0;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].NAME = "Origin";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].X = 100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].Y = 100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].ZOOM = 100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].XSÇALE = 100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].YSCALE = 100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].YSCALE = 100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].CLICKURL = "http://www.zoomify.com";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].URLTARGET = "_blank";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].ROLLOVER = "0";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].CAPTION = "Zoomify Label Test";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].TOOLTIP = "This is a polygonal label";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].USER = "Guest";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].DATE = "20090114073026";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].FILLCOLOR = "990000";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].CAPTIONPOSITION = "5";

	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].LINECOLOR = "ff0000";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].MEDIATYPE = "polygon";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].MEDIA = "polygon";
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON = new Object();
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT = new Array();

	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[0]=new Object();
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[0].X=100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[0].Y=100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[1]=new Object();
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[1].X=108;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[1].Y=100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[2]=new Object();
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[2].X=108;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[2].Y=108;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[3]=new Object();
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[3].X=100;
	//     zoomifyParameters.zAnnotationJSONObject.ZAS.POI.LABELS[0].LABEL[0].POLYGON.POINT[3].Y=108;
	// }

	zoomifyParameters.zTextVisible = "1";
	zoomifyParameters.zToolbarVisible = 0;

	zoomifyParameters.zTooltipsVisible = "1";
	zoomifyParameters.zAutoResize = 0;
	zoomifyParameters.zMinimizeVisible = 0;
	zoomifyParameters.zPanButtonsVisible = 0;
	zoomifyParameters.zLogoVisible = 0;
	zoomifyParameters.zResetVisible = 0;
	zoomifyParameters.zFullViewVisible = 0;
	zoomifyParameters.zHelpVisible = 0;
	zoomifyParameters.zTilesPNG = 1;
	zoomifyParameters.zToolbarPosition = 0;
	zoomifyParameters.zNavigatorWidth = 160;
	zoomifyParameters.zNavigatorHeight = 120;
	zoomifyParameters.zNavigatorTop = 10;
	zoomifyParameters.zNavigatorLeft = window.innerWidth - 10 - zoomifyParameters.zNavigatorWidth;
	zoomifyParameters.zNavigatorVisible = 1;

	zoomifyParameters.zMessagesVisible = 0;
	zoomifyParameters.zMinZoom = 10;
	zoomifyParameters.zMaxZoom = 1600;
	return zoomifyParameters;
}

CinterZoomify.ViewLoaded = function () {
	Z.initialX = Cinter.initailX;
	Z.initialY = Cinter.initialY;
	Z.initialZ = Cinter.initialZ;
	Cinter.log(Z.initialX + "," + Z.initialY + "," + Z.initialZ);
	Z.clearCallback('viewUpdateComplete', CinterZoomify.ViewLoaded);
}

CinterZoomify.UpdateZoomifyView = function () {
	// var tempPath = CinterZoomify.GetCurrentPNGPath();
	// var newImageURL = tempPath + "/";

	if (Cinter.gViewerMode != "Zoomify")
		return;

	var zoomifyParameters = CinterZoomify.GenerateZoomifyPOIs();
	var x, y, zoom;

	if (Z.Viewport == undefined) {
		return
	}
	zoom = Z.Viewport.getZoom(true) * 50;
	x = Z.Viewport.getX();
	y = Z.Viewport.getY();

	zoomifyParameters.zInitialX = x;
	zoomifyParameters.zInitialY = y;
	zoomifyParameters.zInitialZoom = zoom;
	Cinter.initialX = Z.initialX;
	Cinter.initialY = Z.initialY;
	Cinter.initialZ = Z.initialZ;
	Z.setCallback('viewUpdateComplete', CinterZoomify.ViewLoaded);


	Z.annotationPanelVisible = 0;
	Z.clickZoom = false;
	Z.clickPan = false;
	Z.touchSupport = true;

	// Z.Viewport.setView(x, y, zoom);
}

