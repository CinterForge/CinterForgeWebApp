/*

CinterForge Universe Renderer
*/


/*
- This code was originally a renderer built to display the entire known universe
- It was the modified to render the Even Online Universe
- It has been abstracted into a "Universe Engine" 

- Eve data
"Jita": {
    "name": "Jita",
    "system_id": 30000142
    "constellation_id": 20000020, //parent (set)

    "star_id": 40009076,
    "position": {
        "x": -0.009350911693268668,
        "y": 0.009969226893036328,
        "z": 0.011168044404404744
    },

    "security_status": 0.9459131360054016, //Determines color (hisec,losec,etc)

    "security_class": "B",
    "planets": [  { "planet_id": 40009077 }, { "moons": [ 40009081,... ],"planet_id": 40009080 }, ...],
    "stargates": [ 50001248,... ],
    "stations": [  60000361,... ],

},

 - Known Universe data
 ["WISEA J000001.32+153034.7",0.000061,0.000017,0.627782,0.000000,0.000000,0.627782,"G",38.860000,0.460000,"SPEC"],

- Sample data
var data = new Array();
for(var i=0;i<10000;i++) {
    var system = new Object();
    system.name = "System " + i;
    system.x = 2*(Math.random()-0.5);
    system.y = 0.2*(Math.random()-0.5);
    system.z = 2*(Math.random()-0.5);
    system.security_status = Math.random();
    data.push(system);
}


Separate data loading and processing into separate js files
- SampleData
- EveOnline
- KnownUniverse
- Magic
- YuGiOh
- Pokemon
- TCG

*/
var purple = [1, 0, 1];
var blue = [0, 0, 1];
var cyan = [0, 1, 1];
var green = [0, 1, 0];
var yellow = [1, 1, 0];
var orange = [1, 0.5, 0];
var red = [1, 0.6, 0.6];
var darkRed = [1, 0.2, 0.2];
var black = [0, 0, 0];
var white = [1, 1, 1];
var gray = [0.5, 0.5, 0.5];

UniverseEngine = function (container, disableEvents) {
    this.init(container, disableEvents);
};

UniverseEngine.prototype = {
    constructor: UniverseEngine,

    init: function (container, disableEvents) {

        this.g3DScene = null;
        this.gInitialized = false;
        this.sceneToRender = null;
        window.scene = null;

        this.canvas = null;
        this.engine = null;

        this.gCamera = null;
        this.gNavigatorCamera = null;


        this.galaxies = null;
        this.gPointCloud = null;
        this.gSelectedGalaxy = "";
        this.gSystems = new Object();
        this.gSystemList = new Array();
        this.galaxiesMin = new Object();
        this.galaxiesMax = new Object();
        this.gScale = 100;


        this.toggler = null;
        this.gCurrentSystemIO = 0;
        this.universeLoadedCallback = null

    },

    /*
    Support Functions
    */

    vecToLocal: function (vector, mesh) {
        var m = mesh.getWorldMatrix();
        var v = BABYLON.Vector3.TransformCoordinates(vector, m);
        return v;
    },

    createDefaultEngine: function () {
        return new BABYLON.Engine(this.canvas, true, {
            preserveDrawingBuffer: true,
            stencil: true,
            disableWebGL2Support: false
        });
    },
    startRenderLoop: function () {
        this.engine.runRenderLoop(function () {
            if (gUniverse.g3DScene != null) {
                gUniverse.g3DScene.render();
            }
        });
    },

    loadExternalFile: function (file, callback) {
        var responseHandled = false;
        var rawFile = new XMLHttpRequest();
        rawFile.overrideMimeType("application/json");
        rawFile.open("GET", file, true);
        rawFile.onreadystatechange = function () {
            if (rawFile.readyState === 4 && !responseHandled) {
                responseHandled = true;
                delete rawFile;
                callback(rawFile.responseText);
            }
        }
        rawFile.send(null);
    },

    click_download: function () {
        var dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(this.galaxies));
        var dlAnchorElem = document.getElementById('downloadAnchorElem');
        dlAnchorElem.setAttribute("href", dataStr);
        dlAnchorElem.setAttribute("download", "scene.json");
        dlAnchorElem.click();
    },

    sendCommand: function (commandName, paramString, callback) {
        function reqListener() {
            // console.log(this.responseText);
            try {
                callback(JSON.parse(this.responseText));
            } catch {
                callback(null);
            }
        }

        const req = new XMLHttpRequest();
        req.addEventListener("load", reqListener);
        var url = commandName + "?" + paramString
        req.open("GET", url);
        req.send();
    },

    createScene: async function () {

        this.galaxies = new Object();
        var scene = new BABYLON.Scene(this.engine);
        var black = [0, 0, 0];
        scene.clearColor = new BABYLON.Color4(128, 128, 128, 0);
        // scene.clearColor = [128,128,128];

        // Create camera and light
        // const light = new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, 0), scene);
        // const light2 = new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, -1, 0), scene);

        var camera = new BABYLON.ArcRotateCamera("Camera", 0.7, 0.7, 150, new BABYLON.Vector3(0, 0, 0), scene);
        camera.wheelPrecision = 60;
        camera.attachControl(this.canvas, true);

        camera.minZ = 0.01;
        camera.maxZ = 1000;
        this.gCamera = camera;

        this.gNavigatorCamera = new BABYLON.ArcRotateCamera("Camera", 0, 0, 150, new BABYLON.Vector3(0, 0, 0), scene);

        this.gNavigatorCamera.minZ = 0.0001;
        this.gNavigatorCamera.maxZ = 1000;
        this.gNavigatorCamera.viewport = new BABYLON.Viewport(0, 0.8, 0.2, 0.2);
        scene.activeCameras.push(camera);
        scene.activeCameras.push(this.gNavigatorCamera);

        BABYLON.RegisterMaterialPlugin("SizeAttenuation", (material) => {
            material.sizeAttenuationPlugin = new SizeAttenuationMaterialPlugin(material);
            return material.colorify;
        });

        /*
        Ask plugin to create Galaxies object, including point cloud
        */

        var promisedGalaxies = await this.gPlugin.GenerateUniverse()
        this.galaxies = promisedGalaxies

        /*
        Selection
        */
        this.gSelectedGalaxy = this.gPlugin.DefaultGalaxy()
        this.gPlugin.CreateHoverCage(this.gSelectedGalaxy);
        this.gPlugin.CreateSelectionCage(this.gSelectedGalaxy);


        this.g3DScene = scene;
        scene.onPointerObservable.add((pointerInfo) => {
            switch (pointerInfo.type) {
                case BABYLON.PointerEventTypes.POINTERDOWN:
                    console.log("POINTER DOWN");
                    break;
                case BABYLON.PointerEventTypes.POINTERUP:
                    console.log("POINTER UP");
                    break;
                case BABYLON.PointerEventTypes.POINTERMOVE:
                    console.log("POINTER MOVE");
                    break;
                case BABYLON.PointerEventTypes.POINTERWHEEL:
                    console.log("POINTER WHEEL");
                    break;
                case BABYLON.PointerEventTypes.POINTERPICK:
                    console.log("POINTER PICK");
                    break;
                case BABYLON.PointerEventTypes.POINTERTAP:
                    console.log("POINTER TAP");
                    break;
                case BABYLON.PointerEventTypes.POINTERDOUBLETAP:
                    console.log("POINTER DOUBLE-TAP");
                    break;
            }

            if (pointerInfo._pickInfo != undefined && pointerInfo._pickInfo.hit) {
                //Does not work with point cloud
                console.log("Picked!")
                console.log(pointerInfo._pickInfo);
            }
        });


        this.gInitialized = true;
        return scene;
    },
    NavigateTo: function (target_i) {
        // var galaxyData = this.gSystems[galaxyName];



        // Creating an easing function
        const easingFunction = new BABYLON.ExponentialEase(3);

        // For each easing function, you can choose between EASEIN (default), EASEOUT, EASEINOUT
        easingFunction.setEasingMode(BABYLON.EasingFunction.EASINGMODE_EASEINOUT);

        // Adding the easing function to the animation


        // Assuming you have a camera and a target mesh
        var camera = this.gCamera; // Or your camera variable
        // camera.position.x = this.gScale * camera.position.x;
        // camera.position.y = this.gScale * camera.position.y;
        // camera.position.z = this.gScale * camera.position.z;

        var target = target_i.clone(); // The mesh you want to move to
        // target.position.x = target.position.x * this.gScale
        // target.position.y = target.position.y * this.gScale
        // target.position.z = target.position.z * this.gScale
        // Define animation properties
        const animation = new BABYLON.Animation(
            "cameraMove",
            "position",
            30, // Frames per second
            BABYLON.Animation.ANIMATIONTYPE_VECTOR3
        );
        animation.setEasingFunction(easingFunction);

        // Define keyframes
        const keys = [];
        keys.push({
            frame: 0,
            value: camera.position.clone() // Start position
        });
        keys.push({
            frame: 10, // End frame (adjust as needed)
            value: new BABYLON.Vector3(10, 200, -200)
        });
        keys.push({
            frame: 70, // End frame (adjust as needed)
            value: target.position.clone().add(new BABYLON.Vector3(0, 1, -1))
        });
        keys.push({
            frame: 90, // End frame (adjust as needed)
            value: target.position.clone().add(new BABYLON.Vector3(0, 0, -0.13))
        });

        animation.setKeys(keys);

        // Animate the camera
        this.gCamera.animations = [];
        this.gCamera.animations.push(animation);
        // Optionally, animate the camera target as well
        const targetAnimation = new BABYLON.Animation(
            "cameraTargetMove",
            "target",
            30,
            BABYLON.Animation.ANIMATIONTYPE_VECTOR3,
            BABYLON.Animation.ANIMATIONLOOPMODE_CYCLE
        );
        targetAnimation.setEasingFunction(easingFunction);

        const targetKeys = [];
        targetKeys.push({
            frame: 0,
            value: camera.target.clone()
        });
        targetKeys.push({
            frame: 45,
            value: new BABYLON.Vector3(target.position.x, target.position.y, target.position.z)
        });
        targetAnimation.setKeys(targetKeys);
        // this.gCamera.setTarget(new BABYLON.Vector3(target.position.x,target.position.y,target.position.z));

        this.gCamera.animations.push(targetAnimation);
        this.g3DScene.beginAnimation(this.gCamera, 0, 90, false);
    },
    /*
    Load (you call) and Run (called by Plugin when loaded)
    */
    LoadUniverse: function (plugin, callback) {
        this.galaxiesMin.x = 0;
        this.galaxiesMin.y = 0;
        this.galaxiesMin.z = 0;
        this.galaxiesMax.x = 0;
        this.galaxiesMax.y = 0;
        this.galaxiesMax.z = 0;
        this.canvas = document.getElementById("renderCanvas");
        this.toggler = document.getElementsByClassName("box");

        var i;
        for (i = 0; i < this.toggler.length; i++) {
            this.toggler[i].addEventListener("click", function () {
                this.parentElement.querySelector(".nested").classList.toggle("active");
                this.classList.toggle("check-box");
            });
        }
        this.universeLoadedCallback = callback
        this.gPlugin = plugin

        this.gPlugin.LoadUniverse(this.RunUniverse)
    },

    addItemToFolder: function (menuName, parentName) {
        var ul = document.getElementById(parentName);
        var li = document.createElement("li");
        var textNode = document.createTextNode(menuName);
        li.appendChild(textNode);
        li.addEventListener("mouseover", gUniverse.hover_callback);
        li.addEventListener("mousedown", gUniverse.click_callback);
        ul.appendChild(li);
    },

    addFolderToMenu: function (rangeName, parentName) {
        var universeMenu = document.getElementById(parentName);

        var span = document.createElement("span");
        span.classList.add('box');
        span.innerHTML = rangeName
        span.addEventListener("click", function () {
            this.parentElement.querySelector(".nested").classList.toggle("active");
            this.classList.toggle("check-box");
        });


        var ul = document.createElement("ul");
        ul.setAttribute("id", rangeName);
        ul.classList.add('nested');

        var li = document.createElement("li");
        li.appendChild(span);
        li.appendChild(ul);

        universeMenu.appendChild(li)
        return li
    },

    GenerateMenus: function () {
        console.log("GenerateMenus")
        self.gPlugin.GenerateMenus(this.addFolderToMenu, this.addItemToFolder)
    },

    RunUniverse: function (systems) {
        //Once Plugin load completes, we get called here with the systems
        self = gUniverse
        self.gPlugin.CopyUniverse(self)
        if (self.universeLoadedCallback != undefined) {
            self.universeLoadedCallback()
        }

        //This is SOOOOO ugly
        window.initFunction = async function () {
            var asyncEngineCreation = async function () {
                try {
                    return gUniverse.createDefaultEngine();
                } catch (e) {
                    console.log("the available createEngine function failed. Creating the default engine instead");
                    return gUniverse.createDefaultEngine();
                }
            }

            gUniverse.engine = await asyncEngineCreation();
            if (!gUniverse.engine) throw 'engine should not be null.';
            window.scene = gUniverse.createScene();
            gUniverse.startRenderLoop();
        };
        initFunction().then(() => {
            scene.then(returnedScene => { this.sceneToRender = returnedScene; });
        });

        // Resize
        window.addEventListener("resize", function () {
            gUniverse.engine.resize();
        });
    },

    /*
    Interaction
    */
    hover_callback: function () {
        gUniverse.gPlugin.GalaxyHover(this.innerHTML)
    },
    click_callback: function () {
        gUniverse.gPlugin.GalaxyClicked(this.innerHTML)
    },


}



