/*
Cinter AI Babylon.js Panel
*/

var canvas = document.getElementById("renderCanvas");
var engine = null;
var scene = null;
var sceneToRender = null;
var anchor = null;
var manager = null;
var panel = null;
var gModelIsLoaded = false;
var gModel = null;
var gTokenizer = null;

var advancedTexture = null;
var chatButton = null;
var loadModelButton = null;
var unloadModelButton = null;

var startRenderLoop = (engine, canvas) => {
  if (engine == undefined)
    return
  engine.runRenderLoop(function () {
    if (sceneToRender && sceneToRender.activeCamera) {
      sceneToRender.render();
    }
  });
}

var createDefaultEngine = function () { return new BABYLON.Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true, disableWebGL2Support: false }); };


const createScene = () => {
  const scene = new BABYLON.Scene(engine);
  scene.clearColor = new BABYLON.Color3(0, 0, 0)

  var Camera = new BABYLON.ArcRotateCamera("Camera", 0, 0, 3, new BABYLON.Vector3(0, 1, 0), scene);

  Camera.setPosition(new BABYLON.Vector3(0, 1, 3));
  Camera.fov = 1
  Camera.attachControl(canvas, true);
  Camera.wheelPrecision = 20
  Camera.minZ = 0.1
  // scene.debugLayer.show({ showExplorer: true });//????inspector????

  // var light = new BABYLON.PointLight("light", new BABYLON.Vector3(3, 20, 10), scene);
  // var light2 = new BABYLON.PointLight("light2", new BABYLON.Vector3(3, 20, -10), scene);
  // BABYLON.SceneLoader.Append("https://smashelbow.github.io/xinyan/", "xinyanBabylon.gltf", scene, function (scene) {
  BABYLON.SceneLoader.Append("./Assets/3D/Card/", "Card.gltf", scene, function (scene) {

  });


  // // The first parameter can be used to specify which mesh to import. Here we import all meshes
  // BABYLON.SceneLoader.ImportMesh("", "https://david.blob.core.windows.net/babylonjs/MRTK/", "pushButton.glb", scene, function (newMeshes) {
  //   pushButtonCore = newMeshes[0];
  //   makePushButtons();
  //   pushButtonCore.setEnabled(false);
  // });



  return scene;
}


window.initFunction = async function () {


  var asyncEngineCreation = async function () {
    try {
      return createDefaultEngine();
    } catch (e) {
      console.log("the available createEngine function failed. Creating the default engine instead");
      return createDefaultEngine();
    }
  }

  window.engine = await asyncEngineCreation();
  if (!window.engine) throw 'engine should not be null.';
  startRenderLoop(window.engine, canvas);
  window.scene = createScene();
};
initFunction().then(() => {
  sceneToRender = scene
});

// Resize
window.addEventListener("resize", function () {
  window.engine.resize();
});
