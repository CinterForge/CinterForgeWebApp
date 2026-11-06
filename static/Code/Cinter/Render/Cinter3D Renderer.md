# Cinter3D Renderer Document

## Overview

**Cinter3D** is the rendering and interaction layer responsible for hosting the Babylon.js scene and presenting card-driven visual content. It acts as the viewer runtime for CinterForge content, loading cards, unpacking their assets, instantiating their scripts, and exposing a controllable 3D scene to the rest of the application.

Cinter3D is not only a scene viewer. It is the runtime that connects:

* card files,
* embedded assets,
* template scripts,
* Babylon.js rendering,
* scene/property inspection,
* playback,
* and multiple presentation modes.

Its job is to make a card renderable, interactive, and externally controllable.

---

# Responsibilities

Cinter3D is responsible for:

* owning the Babylon.js scene and viewer runtime,
* managing renderable assets needed by a card,
* instantiating card/template scripts,
* exposing scene properties in a structured way,
* applying property updates back into the scene,
* supporting animation control,
* rendering content in multiple presentation modes,
* handling viewer input and passing relevant events back to the host application.

Cinter3D should be thought of as the central rendering shell around which card-specific behavior is attached.

---

# Support Classes

Cinter3D depends on several supporting systems:

## Compositor

Responsible for texture composition and any buffer-based artwork assembly. This is used when card appearance depends on dynamically generated textures or layered imagery.

## Asset Manager

Responsible for downloading, unpacking, caching, and tracking assets required by the active card. Assets may include 3D scenes, images, sound, scripts, JSON, and other embedded payloads.

## EXIF Parser

Responsible for reading embedded metadata and offsets from card files. This is especially important for cards that append data after image EOF markers or store card-related metadata in EXIF-accessible structures.

## Carousel (Plug-in-ify?)

Responsible for carousel-style presentation and output modes where multiple card views or assets are displayed in a browsable or rotating presentation.

---

# Core Data Model

Cinter3D maintains two primary maps:

## assetMap

The `assetMap` contains loaded assets. Each asset type requires an appropriate loader and lifecycle manager.

Expected asset categories include:

* **3d scene**
* **image**
* **sound**

This map stores the raw or runtime-ready resources that entity renderers consume.

## entityMap

The `entityMap` contains logical renderable entities. Each entity type requires its own renderer or rendering strategy.

Expected entity types include:

* **Card** — 1 texture
* **Character** — 2 textures, 1 object
* **Map** — 1 texture
* **Village** — 2 textures, 1 object
* **Structure** — 1 object
* **TCG** — 2 textures
* **Scan** — 1 texture

The distinction is important:

* `assetMap` stores the underlying resources,
* `entityMap` stores higher-level semantic objects that know how to render using those resources.

---

# Scene Ownership

## scene

Cinter3D owns a pointer/reference to the Babylon.js scene.

This scene is the root rendering context used for:

* cameras,
* lights,
* meshes,
* materials,
* animation playback,
* picking,
* user interaction,
* and scene graph inspection.

All rendering and scene property operations are performed relative to this scene.

---

# Lifecycle

## Initialize(container, eventHandler)

Initializes the Cinter3D runtime and binds it to a host container.

### Responsibilities

* bind the Babylon.js viewer to the provided container,
* create and configure the Babylon.js scene,
* create/configure the camera,
* initialize input control management,
* connect pointer and interaction events,
* route user interaction callbacks through the provided `eventHandler`.

### Notes

The input control manager should normalize viewer interaction and call back into the host application with relevant user events such as:

* pointer movement,
* clicks/taps,
* selection/picking,
* drag gestures,
* camera interaction events,
* other UI-relevant events.

---

## Terminate()

Shuts down the Cinter3D runtime.

### Responsibilities

* unload active card content,
* dispose of scene resources,
* release textures/materials/meshes,
* shut down input controls,
* remove event bindings,
* clean up asset and entity maps.

This method should leave the runtime in a fully detached state so it can be reinitialized cleanly.

---

# Card Loading Pipeline

## LoadCard(url)

Loads a card and instantiates its rendering behavior.

### Responsibilities

1. **Download the card**

   * Retrieve the card from the provided URL or source path.

2. **Unpack internal data**

   * Extract embedded assets and metadata into the `assetMap`.
   * This includes:

     * card JavaScript,
     * card JSON,
     * textures,
     * 3D assets,
     * sound,
     * and any additional required payloads.

3. **Instantiate the card script**

   * Load and instantiate the card’s JavaScript/template runtime.

4. **Parse card JSON**

   * Read card-defined data and unpack any referenced assets needed for rendering.

5. **Build renderable content**

   * Use the template script and card data to populate scene content.

6. **Return scene metadata to the host**

   * Call back with scene JSON describing the loaded scene.
   * This should include:

     * modifiable textures,
     * IDs,
     * types,
     * names,
     * and other externally editable elements.

### Template Script Role

Every template includes a script that knows how to handle:

* **UI**

  * how the card exposes editable controls,
* **I/O**

  * how the card stores and restores changes,
* **appearance**

  * how the card renders itself inside Cinter3D.

This means Cinter3D provides the runtime host, while the template script provides card-specific behavior.

---

# Scene and Property Control

Cinter3D exposes a property inspection and mutation API for the active 3D scene.

## GetProperties(target, recursion_depth)

Returns a displayable scene graph containing objects with externally settable properties.

### Purpose

This method is used to inspect scene content in a structured way so that the host UI or editor can present editable scene state.

### Output

The returned structure should include:

* scene nodes,
* materials,
* textures,
* cameras,
* transforms,
* other relevant render objects,
* and only the properties that are meaningful and safe to expose.

### recursion_depth

Controls how deeply the scene graph is traversed.

---

## SetProperties(target, json)

Applies property changes to the target object or subtree.

### Purpose

Allows the host application or template logic to modify scene state dynamically.

### Supported Property Types

Expected supported updates include:

#### Texture(id, url)

Handled through `SetProperties`.

Responsibilities:

* download the texture,
* locate the appropriate compositing or texture target,
* draw into the proper buffer,
* update the scene material or render target accordingly.

#### Camera

Support camera property updates such as:

* position,
* target,
* field of view,
* limits,
* interaction constraints.

#### Material

Support changes such as:

* assigned textures,
* colors,
* scalar parameters,
* transparency,
* render flags,
* material bindings.

#### Mesh Transform

Support mesh:

* position,
* rotation,
* scale.

This allows external systems to drive layout and appearance without directly manipulating Babylon internals.

---

# Animation Control

Cinter3D provides playback controls over scene animation.

## Play / Pause

Controls animation playback state for the scene.

## PlayAllAnimations

Starts all scene animations.

## Rewind

Resets playback to the beginning.

## GetTime / SetTime

Queries or sets the current playback time.

## GetDuration

Returns total animation duration.

## Loop

Gets or sets looping behavior.

### Notes

Animation control should operate over:

* Babylon animation groups,
* scene-level playback state,
* and any template-defined time-based behaviors if applicable.

---

# Render Modes

Cinter3D supports multiple presentation modes through `Render(mode)`.

## Render(mode)

Renders the active content using the specified mode.

### Supported Modes

## artwork

Used when the output is intended as artwork or presentation imagery.

## carousel

Used for carousel-style presentation of content.

## tabletop

Used for a tabletop-style presentation context.

## card

Used for card rendering and card-specific display behavior.

The `card` mode further supports specialized template/display families:

* **AICTRL** — AI Control Card
* **CRAFTMASTER** — Base, Character, Map, Structure, Village
* **TCG** — Creature, Food, Magical Being, Magical Item
* **UCREG-Slab** — Used to obtain a UCI assignment and display it
* **IMPORT-Timestamp** — Used to display image provenance info

### Purpose of Render Modes

Render modes allow the same underlying content to be presented differently depending on use case:

* interactive editing,
* preview,
* export,
* sharing,
* catalog display,
* AR prep,
* carousel browsing,
* or card-specific presentation.

---

# Entity Rendering Model

Each entity type has distinct rendering expectations.

## Card

Rendered primarily from a single texture.

## Character

Rendered using one object plus two textures.

## Map

Rendered from a single texture.

## Village

Rendered using one object plus two textures.

## Structure

Rendered primarily as a 3D object.

## TCG

Rendered using two textures.

## Scan

Rendered from a single texture.

These are semantic categories, not just raw assets. Their renderers should decide:

* how assets are combined,
* what geometry is used,
* which materials are assigned,
* how interaction works,
* and which properties are exposed.

---

# Host Integration

Cinter3D is designed to sit between card/template logic and the outer application shell.

## Input Flow

Cinter3D captures user interaction within the viewer and routes relevant events through the provided event handler.

## Data Flow

* card file enters Cinter3D,
* assets are unpacked,
* template logic instantiates,
* scene is created,
* scene metadata is exposed back to the host,
* host can inspect/update properties,
* Cinter3D applies those changes to the live scene.

This enables a clean split between:

* rendering/runtime responsibilities,
* and higher-level UI/editor responsibilities.

---

# Design Principles

## 1. Card-Driven Rendering

Cinter3D should not hardcode the behavior of every card. Template scripts define card-specific UI, I/O, and appearance.

## 2. Asset and Entity Separation

Raw resources and semantic render objects should remain separate. This improves flexibility and makes loaders/renderers easier to maintain.

## 3. Inspectable Scene State

The host application must be able to query a structured, displayable scene graph and edit safe properties without depending directly on Babylon internals.

## 4. Multiple Presentation Modes

The same card content may need to render as artwork, tabletop content, a carousel item, or a domain-specific card. Render modes are first-class behavior.

## 5. Runtime Extensibility

New asset types, entity types, and card families should be addable without redesigning the Cinter3D core.

---

# Summary

Cinter3D is the Babylon.js-based rendering runtime for CinterForge cards. It hosts the scene, manages rendering assets, instantiates template scripts, exposes editable scene properties, controls playback, and supports multiple display modes.

Its role is to provide a generic rendering shell while allowing each card template to define:

* how it looks,
* how it behaves,
* how it stores changes,
* and how it integrates with the rest of the system.

In practical terms, Cinter3D is the component that turns a card file into a live, interactive, controllable visual experience.
