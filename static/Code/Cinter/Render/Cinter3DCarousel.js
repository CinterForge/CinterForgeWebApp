(function () {
    /*
    Declare a page-global namespace container for carousel-related viewer state.
    This preserves the existing pattern used by other viewer-side components.
    */
    var global = (function () { return this; }).call();
    global.Cinter3DCarousel = {};
})();

Cinter3DCarousel = Cinter3DCarousel || function () { }; // keep existing namespace if defined

/*
Constructs the 3D carousel controller.

State initialized here:
    - gCinter: application/service bridge
    - routerInit: reserved routing initialization flag
    - clickCallback / hoverCallback: external interaction hooks
*/
Cinter3DCarousel = function (cinter) {
    this.gCinter = cinter
    this.routerInit = false
    this.hoverCallback = null
    this._cardfileSelectBound = false
    this._onCardfileSelect = null
};


Cinter3DCarousel.prototype = {

    constructor: Cinter3DCarousel,

    /*
    ----------------------------------------------------------------------------
    EnableCarouselMode
    ----------------------------------------------------------------------------
    Enables and configures carousel presentation mode.

    This method merges caller-provided options with carousel defaults, stores
    the current scene/card selection state, prepares carousel infrastructure if
    the scene already exists, and then populates the carousel with card data.

    Configuration categories:
        - geometry and placement
        - spacing and scale
        - animation behavior
        - texture orientation behavior
        - current card list and selection state

    The options object is stored in this._carouselMode and reused by the rest of
    the carousel methods.
    */
    EnableCarouselMode: function (opts) {
        // Carousel-only config. Nothing changes unless enabled=true.
        this._carouselMode = Object.assign({
            enabled: true,

            // Full ring
            fullCircle: true,

            // Position relative to the selected center card / camera target.
            // Do NOT parent the ring to the camera.  The ring belongs around the
            // card, not around the viewer, otherwise cards can pass between the
            // camera and the selected card and steal interaction.
            eyeY: -0.25,
            forwardZ: 0.0,
            parentToCamera: false,
            cameraRadiusMargin: 1.25,

            // Spacing / size
            scale: 0.42,
            selectedBoost: 1.05,
            gapPercent: 0.26,
            minRadius: 4.60,

            // Motion
            idleRotate: true,
            idleRotateSpeed: 0.20,
            bob: false,
            bobAmount: 0.03,
            bobSpeed: 1.3,

            // Texture orientation fix for the thumbs
            flipV: true,

            cards: [],
            current_uci: "",

            scene: null

        }, opts || {});

        /*
        Persist the active scene, card list, and current selection so later
        methods can build and update the carousel without re-reading opts.
        */
        this.scene = opts.scene
        this.camera = opts.camera || (this.scene && this.scene.activeCamera ? this.scene.activeCamera : null)
        this.cards = opts.cards
        this.current_uci = opts.current_uci
        this.onSelect = (typeof opts.onSelect === "function") ? opts.onSelect : null
        this.onChange = (typeof opts.onChange === "function") ? opts.onChange : null
        this.onSelectedCardChanged = (typeof opts.onSelectedCardChanged === "function") ? opts.onSelectedCardChanged : null

        /*
        If the scene already exists, build the carousel infrastructure
        immediately so cards can be laid out without waiting for another init
        step.
        */
        if (this._carouselMode.enabled && this.scene) {
            this.EnsureCarouselReady();
        }

        /*
        Populate the carousel with the provided cards and synchronize selection
        state.
        */
        this.SetCarouselCards(opts.cards, opts.current_uci);
    },

    /*
    ----------------------------------------------------------------------------
    EnsureCarouselReady
    ----------------------------------------------------------------------------
    Ensures the scene-side carousel infrastructure exists.

    Responsibilities:
        - validate that carousel mode is enabled
        - validate that a scene is available
        - create the carousel root TransformNode if needed
        - parent the carousel root to the active camera when possible
        - initialize animation state and before-render observer exactly once

    The carousel root is parented to the camera so the ring remains centered
    relative to the viewer rather than staying fixed in world space.
    */
    EnsureCarouselReady: function () {
        if (!this._carouselMode || !this._carouselMode.enabled) return false;
        if (!this.scene) return false;

        // Older experimental drops created a fake center-card plane inside the
        // carousel.  Collection must use the real Card.gltf card as the center
        // card; the carousel owns only the surrounding ring.  Dispose any stale
        // center-card artifacts whenever the carousel wakes up so hot-reload or
        // workspace switches cannot leave a second card in front of the real one.
        this.DisposeCenterCardArtifacts();

        /*
        If the carousel root already exists, infrastructure is already ready.
        Reattach it to the current camera and re-enable it; detail-card capture
        can temporarily hide the root, and folder switches can leave it stale.
        */
        if (this._carousel && this._carousel.root) {
            try {
                this.PositionCarouselRootAroundTarget();
                if (typeof this._carousel.root.setEnabled === "function") this._carousel.root.setEnabled(true);
                else this._carousel.root.isVisible = true;
            } catch (_) { }
            this.BindCardfileSelectOnce();
            this.BindCarouselPointerSelectOnce();
            return true;
        }

        const scene = this.scene;

        /*
        Scene-owned runtime structure for the carousel ring and card entries.
        */
        this._carousel = {
            root: new BABYLON.TransformNode("carouselRoot", scene),
            cards: [],
            selectedIndex: 0
        };

        // Center the carousel in world space around the selected card / camera target.
        // It is intentionally NOT parented to the camera.
        try { this.PositionCarouselRootAroundTarget(); } catch (_) { }

        /*
        Install the per-frame observer once. This observer handles:
            - easing the ring toward the target angle
            - optional idle spin
            - optional vertical bobbing animation
        */
        if (!this._carouselObserver) {
            this._carouselAngle = 0;
            this._carouselTargetAngle = 0;
            this._carouselIdle = true;
            this._carouselTime = 0;

            this._carouselObserver = scene.onBeforeRenderObservable.add(() => {
                if (!this._carousel || !this._carousel.root) return;
                if (!this._carouselMode || !this._carouselMode.enabled) return;

                const mode = this._carouselMode;
                const dt = scene.getEngine().getDeltaTime() / 1000.0;

                // ease ring rotation to target
                const k = 10.0;
                this._carouselAngle += (this._carouselTargetAngle - this._carouselAngle) * Math.min(1, k * dt);
                this._carousel.root.rotation.y = this._carouselAngle;

                // idle rotation
                if (this._carouselIdle && mode.idleRotate) {
                    this._carouselTargetAngle += dt * mode.idleRotateSpeed;
                }

                // bob cards
                if (mode.bob && this._carousel.cards && this._carousel.cards.length) {
                    this._carouselTime += dt * mode.bobSpeed;
                    const bob = Math.sin(this._carouselTime) * mode.bobAmount;
                    for (let i = 0; i < this._carousel.cards.length; i++) {
                        const c = this._carousel.cards[i];
                        if (c && c.mesh) c.mesh.position.y = (c.baseY || 0) + bob;
                    }
                }
            });
        }

        /*
        Bind cardfile selection synchronization exactly once per carousel
        controller instance. Avoid listener stacking when SetCarouselCards is
        called repeatedly as folder contents refresh.
        */
        this.BindCardfileSelectOnce();
        this.BindCarouselPointerSelectOnce();

        return true;
    },


    DisposeCenterCardArtifacts: function () {
        if (!this.scene) return;

        var names = ["carouselCenterCard", "carouselCenterCardRoot"];
        for (var i = 0; i < names.length; i++) {
            var name = names[i];
            try {
                if (this.scene.getMeshByName) {
                    var mesh = this.scene.getMeshByName(name);
                    if (mesh && mesh.dispose) mesh.dispose();
                }
            } catch (_) { }
            try {
                if (this.scene.getTransformNodeByName) {
                    var transform = this.scene.getTransformNodeByName(name);
                    if (transform && transform.dispose) transform.dispose();
                }
            } catch (_) { }
            try {
                if (this.scene.getNodes) {
                    var nodes = this.scene.getNodes();
                    for (var j = 0; j < nodes.length; j++) {
                        var node = nodes[j];
                        if (node && node.name === name && node.dispose) node.dispose();
                    }
                }
            } catch (_) { }
        }

        this._centerCard = null;
        this._centerExplicitUrl = "";
    },


    GetCarouselTargetWorld: function () {
        try {
            if (this.camera && this.camera.target) {
                return this.camera.target.clone ? this.camera.target.clone() : new BABYLON.Vector3(this.camera.target.x || 0, this.camera.target.y || 0, this.camera.target.z || 0);
            }
        } catch (_) { }
        return new BABYLON.Vector3(0, 0, 0);
    },

    PositionCarouselRootAroundTarget: function () {
        if (!this._carousel || !this._carousel.root) return false;
        var mode = this._carouselMode || {};
        var target = this.GetCarouselTargetWorld();
        this._carousel.root.parent = null;
        this._carousel.root.position.x = target.x;
        this._carousel.root.position.y = target.y + ((mode.eyeY != null) ? Number(mode.eyeY) : -0.25);
        this._carousel.root.position.z = target.z + ((mode.forwardZ != null) ? Number(mode.forwardZ) : 0.0);
        return true;
    },

    /*
    ----------------------------------------------------------------------------
    BindCardfileSelectOnce
    ----------------------------------------------------------------------------
    Attaches a single document-level listener that keeps carousel selection
    synchronized with cardfile selection events.
    */
    BindCardfileSelectOnce: function () {
        if (this._cardfileSelectBound) return;
        this._cardfileSelectBound = true;

        this._onCardfileSelect = (e) => {
            var uci = e && e.detail ? e.detail.uci : null;
            if (uci) {
                this.SelectCarouselCardByUCI(String(uci));
            }
        };

        document.addEventListener("cardfile:select", this._onCardfileSelect);
    },


    /*
    ----------------------------------------------------------------------------
    BindCarouselPointerSelectOnce
    ----------------------------------------------------------------------------
    Makes the 3D carousel itself authoritative when the user clicks a carousel
    card. CardFileBrowser events only cover grid clicks; without this, clicking a
    card in the carousel rotates/selects visually but Collection never learns the
    selected card, so the previous folder/card can remain "stuck".
    */
    BindCarouselPointerSelectOnce: function () {
        if (this._carouselPointerSelectBound) return;
        if (!this.scene || !this.scene.onPointerObservable) return;
        this._carouselPointerSelectBound = true;

        this._carouselPointerObserver = this.scene.onPointerObservable.add((pointerInfo) => {
            try {
                if (!this._carousel || !this._carousel.cards || !this._carousel.cards.length) return;
                if (!pointerInfo || pointerInfo.type !== BABYLON.PointerEventTypes.POINTERPICK) return;
                var pick = pointerInfo.pickInfo || null;
                var mesh = pick && pick.pickedMesh ? pick.pickedMesh : null;
                if (!mesh || !mesh.metadata || mesh.metadata.__cinterCarousel !== true) return;
                var idx = Number(mesh.metadata.carouselIndex);
                if (!isFinite(idx)) return;
                this.SelectCarouselIndex(idx, { source: "pointer" });
            } catch (e) {
                console.warn("[Carousel] pointer selection failed", e);
            }
        });
    },

    GetSelectedCard: function () {
        var C = this._carousel;
        if (!C || !C.cards || !C.cards.length) return null;
        var idx = Number(C.selectedIndex || 0);
        if (!isFinite(idx) || idx < 0 || idx >= C.cards.length) idx = 0;
        return C.cards[idx] || null;
    },

    GetCurrentCard: function () {
        return this.GetSelectedCard();
    },

    GetSelectedUCI: function () {
        var card = this.GetSelectedCard();
        return card && card.uci ? String(card.uci) : "";
    },

    GetCurrentUCI: function () {
        return this.GetSelectedUCI();
    },

    NotifyCarouselSelection: function (entry, options) {
        options = options || {};
        if (options.silent === true) return;
        if (!entry) return;

        this.selectedCard = entry;
        this.currentCard = entry;
        this.selected_uci = entry.uci || "";
        this.current_uci = entry.uci || "";
        this.selectedUCI = this.selected_uci;
        this.currentUCI = this.current_uci;
        this.selectedCardUCI = this.selected_uci;
        this.currentCardUCI = this.current_uci;

        if (this._carousel) {
            this._carousel.selectedCard = entry;
            this._carousel.currentCard = entry;
            this._carousel.selected_uci = this.selected_uci;
            this._carousel.current_uci = this.current_uci;
            this._carousel.selectedUCI = this.selected_uci;
            this._carousel.currentUCI = this.current_uci;
        }

        var callbacks = [this.onSelectedCardChanged, this.onChange, this.onSelect];
        for (var i = 0; i < callbacks.length; i++) {
            var cb = callbacks[i];
            if (typeof cb !== "function") continue;
            try { cb(entry, options); } catch (e) { console.warn("[Carousel] selection callback failed", e); }
        }
    },

    /*
    ----------------------------------------------------------------------------
    SetCarouselCards
    ----------------------------------------------------------------------------
    Rebuilds the carousel card ring from the supplied card list.

    Responsibilities:
        - ensure carousel infrastructure exists
        - destroy any previous card meshes/materials/textures
        - create a plane and material for each carousel card
        - request thumbnail data for each card through the host bridge
        - build Babylon textures from returned data URLs
        - adjust scaling based on loaded texture aspect ratio
        - lay out the ring
        - synchronize selected card state
        - subscribe to card selection events to keep the carousel in sync

    The method is intentionally tolerant of incomplete card records. Entries
    without required fields are skipped where necessary.
    */
    SetCarouselCards: function (cardList, selectedUci) {
        /*
        NOTE:
        This method may be called repeatedly as folder contents refresh.
        Avoid adding global/document listeners here unless they are guarded.
        */
        if (!this.EnsureCarouselReady(selectedUci)) return;

        this.DisposeCenterCardArtifacts();

        const scene = this.scene;
        const C = this._carousel;
        const mode = this._carouselMode || {};
        const cinter = this.gCinter;

        try {
            if (C && C.root) {
                this.PositionCarouselRootAroundTarget();
                if (typeof C.root.setEnabled === "function") C.root.setEnabled(true);
                else C.root.isVisible = true;
            }
        } catch (_) { }

        // ---- helpers ----

        /*
        Infers an image MIME type from a filename. JPEG is used as the default
        fallback when the extension is missing or unsupported.
        */
        function guessMime(name) {
            const s = String(name || "").toLowerCase();
            if (s.endsWith(".png")) return "image/png";
            if (s.endsWith(".jpg") || s.endsWith(".jpeg")) return "image/jpeg";
            if (s.endsWith(".webp")) return "image/webp";
            if (s.endsWith(".gif")) return "image/gif";
            return "image/jpeg";
        }

        /*
        Converts a Uint8Array into a base64 string in chunks to avoid large
        apply(...) argument lists.
        */
        function uint8ToBase64(u8) {
            let binary = "";
            const chunk = 0x8000;
            for (let i = 0; i < u8.length; i += chunk) {
                binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
            }
            return btoa(binary);
        }

        /*
        Wraps image bytes in a data URL using the supplied MIME type.
        */
        function bytesToDataUrl(bytes, mime) {
            const u8 = (bytes instanceof Uint8Array) ? bytes : new Uint8Array(bytes);
            return `data:${mime};base64,${uint8ToBase64(u8)}`;
        }

        // ---- destroy old ----

        /*
        Dispose the previous carousel contents before rebuilding the ring.
        Each record may own a mesh, material, and texture.
        */
        for (let i = 0; i < C.cards.length; i++) {
            try {
                const entry = C.cards[i];
                if (entry?.mesh) entry.mesh.dispose();
                if (entry?.mat) entry.mat.dispose();
                if (entry?.tex) entry.tex.dispose();
                if (entry?.objectUrl) URL.revokeObjectURL(entry.objectUrl);
            } catch (_) { }
        }
        C.cards.length = 0;

        const list = Array.isArray(cardList) ? cardList : [];
        if (!list.length) return;

        /*
        Determine the viewer-service base URL. Prefer the host-provided base if
        available, otherwise build one from the current page host.
        */
        const host = (window.location && window.location.hostname) ? window.location.hostname : "127.0.0.1";
        const base = (cinter && cinter.viewerServiceBase)
            ? cinter.viewerServiceBase
            : (`http://${host}:20380`);

        // Create planes + kick off thumb loads
        for (let i = 0; i < list.length; i++) {
            const entry = list[i];
            if (!entry || !entry.uci) continue;

            const planeW = 1.0;
            const planeH = 1.4;

            /*
            Create a plane mesh for the card thumbnail. All planes are parented
            to the carousel root so rotating the root rotates the entire ring.
            */
            const mesh = BABYLON.MeshBuilder.CreatePlane("carouselCard_" + i, { width: planeW, height: planeH }, scene);
            mesh.parent = C.root;

            // base size
            mesh.scaling.setAll(mode.scale != null ? mode.scale : 0.55);

            /*
            Build a simple emissive/unlit-style material setup for card display.
            Specular is suppressed and emissive is set to white so the card art
            remains visually consistent.
            */
            const mat = new BABYLON.StandardMaterial("carouselMat_" + i, scene);
            mat.backFaceCulling = false;
            mat.diffuseColor = new BABYLON.Color3(1, 1, 1);
            mat.specularColor = new BABYLON.Color3(0, 0, 0);
            mat.emissiveColor = new BABYLON.Color3(1, 1, 1);

            mesh.material = mat;

            /*
            Store the runtime record used by layout, selection, and async texture
            loading logic.
            */
            const rec = {
                uci: String(entry.uci),
                folder: entry.folder != null ? String(entry.folder) : "",
                file: entry.file != null ? String(entry.file) : "",
                parent: entry.parent != null ? String(entry.parent) : "",
                scope: entry.scope != null ? String(entry.scope) : "",
                kind: entry.kind != null ? String(entry.kind) : "",
                cardUrl: entry.card_url != null ? String(entry.card_url) : "",
                imageUrl: entry.image_url != null ? String(entry.image_url) : "",
                mesh: mesh,
                mat: mat,
                tex: null,
                objectUrl: "",
                baseY: 0
            };
            mesh.metadata = Object.assign({}, mesh.metadata || {}, {
                __cinterCarousel: true,
                carouselIndex: i,
                uci: rec.uci,
                folder: rec.folder,
                file: rec.file,
                parent: rec.parent,
                scope: rec.scope,
                kind: rec.kind
            });
            C.cards.push(rec);

            // Prefer the exact HTTP URL already resolved by CardFileBrowser.
            // Rebuilding /ai from folder/file loses virtual/user path semantics
            // for user cards and was the source of the carousel-only 404s.
            let url = rec.imageUrl || rec.cardUrl || "";
            if (url && url.indexOf("/") === 0) {
                url = base.replace(/\/$/, "") + url;
            }
            if (!url && rec.file) {
                const p = new URLSearchParams();
                p.set("folder", rec.folder || "");
                p.set("file", rec.file);
                p.set("_", Date.now());
                url = base.replace(/\/$/, "") + "/ai?" + p.toString();
            }
            if (!url) continue;

            // IMPORTANT: fetch bytes using your manager, then feed Babylon a data URL
            (function (record, urlForFetch) {
                try {
                    /*
                    Fetch the same thumbnail URL used by CardFileBrowser and feed
                    Babylon an object URL. This keeps carousel thumbnails on the
                    same HTTP path as the visible card grid.
                    */
                    if (!(window.CardTransport && typeof window.CardTransport.readImageBlob === "function")) {
                        throw new Error("CardTransport is required for carousel card-image requests.");
                    }
                    const imageRequest = window.CardTransport.readImageBlob(urlForFetch, { isCard: true });

                    imageRequest.then((blob) => {
                        if (!(blob instanceof Blob)) {
                            console.warn("[Carousel] thumb missing:", record.file);
                            return;
                        }

                        /*
                        Create the Babylon texture from the returned object URL.
                        */
                        const dataURL = URL.createObjectURL(blob);
                        record.objectUrl = dataURL;
                        // Babylon's card plane UVs expect the normal texture-upload Y inversion.
                        // Keep caller-controlled flipV separate below.
                        const tex = new BABYLON.Texture(dataURL, scene, false, true);

                        /*
                        Apply texture orientation explicitly every time.  The default Collection carousel
                        passes flipV:false for already-rendered card JPEGs.  Other callers can still opt in.
                        */
                        tex.vScale = mode.flipV ? -1 : 1;
                        tex.vOffset = mode.flipV ? 1 : 0;
                        tex.uScale = 1;
                        tex.uOffset = 0;

                        rec.tex = tex;
                        rec.mat.diffuseTexture = tex;

                        tex.onLoadObservable.add(() => {
                            try {
                                /*
                                Once the texture size is known, preserve the
                                image aspect ratio by adjusting mesh X/Y/Z scale
                                relative to the base card size.
                                */
                                const sz = tex.getSize();
                                if (sz && sz.width && sz.height) {
                                    const aspect = sz.width / sz.height;
                                    const baseScale = (mode.scale != null) ? mode.scale : 0.55;
                                    const sy = baseScale;
                                    const sx = aspect * (planeH / planeW) * sy;

                                    rec.mesh.scaling.y = sy;
                                    rec.mesh.scaling.x = sx;
                                    rec.mesh.scaling.z = sy;

                                    /*
                                    Persist the aspect-correct base scaling so
                                    later selection boosts can scale uniformly
                                    without losing aspect ratio.
                                    */
                                    rec._aspectBaseScaling = { x: sx, y: sy, z: sy };

                                    /*
                                    Re-layout after aspect scaling becomes known
                                    and re-apply the current selection emphasis.
                                    */
                                    this._layoutCarousel();
                                    this.SelectCarouselIndex(C.selectedIndex || 0, { silent: true, source: "texture-load" });
                                }
                            } catch (_) { }
                        });
                    }).catch(function (error) {
                        console.warn("[Carousel] thumb request failed:", record.file, error);
                    });

                } catch (e) {
                    console.warn("[Carousel] thumb request failed:", record.file, e);
                }
            }).call(this, rec, url);
        }

        /*
        Perform an initial layout immediately, even before textures finish
        loading, so the ring exists and can later refine itself as aspect
        information becomes available.
        */
        this._layoutCarousel();

        /*
        Initialize selection state using the requested selected UCI when
        provided; otherwise default to the first card.
        */
        if (selectedUci) this.SelectCarouselCardByUCI(selectedUci);
        else this.SelectCarouselIndex(0);

        // Folder changes should not ease from the previous folder's angle.
        // Apply the target immediately and keep the ring idle-rotating.
        try {
            this._carouselAngle = this._carouselTargetAngle || 0;
            if (C.root) C.root.rotation.y = this._carouselAngle;
            this._carouselIdle = true;
        } catch (_) { }

        // cardfile:select synchronization is bound once in BindCardfileSelectOnce.
    },




    /*
    ----------------------------------------------------------------------------
    _layoutCarousel
    ----------------------------------------------------------------------------
    Computes card placement around the carousel ring and applies transforms.

    Responsibilities:
        - measure the widest current card after aspect scaling
        - derive the spacing/chord requirement
        - choose the angular step for full-circle or spread mode
        - compute a minimum radius that prevents overlap
        - place cards around the Y axis
        - orient cards inward toward the ring center

    The computed radius is stored on this._carouselRadius for later inspection
    or reuse.
    */
    _layoutCarousel: function () {
        const C = this._carousel;
        const mode = this._carouselMode || {};
        if (!C || !C.cards || !C.cards.length) return;

        const n = C.cards.length;

        // Measure max card width in world units (after aspect scaling), for spacing
        let maxW = 1.0;
        for (let i = 0; i < n; i++) {
            const m = C.cards[i] && C.cards[i].mesh;
            if (!m) continue;
            try {
                m.computeWorldMatrix(true);
                const bb = m.getBoundingInfo().boundingBox;
                const w = bb.maximumWorld.x - bb.minimumWorld.x;
                if (isFinite(w) && w > maxW) maxW = w;
            } catch (_) { }
        }

        const gap = (mode.gapPercent != null) ? mode.gapPercent : 0.12;
        const requiredChord = maxW * (1 + gap);

        // Full circle step
        const step = (mode.fullCircle !== false)
            ? (2 * Math.PI / n)
            : ((mode.spread || 1.6) / Math.max(1, (n - 1)));

        // Radius that guarantees chord length separation:
        // chord = 2 R sin(step/2) >= requiredChord  =>  R >= requiredChord / (2 sin(step/2))
        let radius = (mode.radius != null) ? Number(mode.radius) : 2.0;
        if (!isFinite(radius) || radius <= 0) radius = 2.0;

        const configuredMinRadius = (mode.minRadius != null) ? Number(mode.minRadius) : 0;
        if (isFinite(configuredMinRadius) && configuredMinRadius > radius) radius = configuredMinRadius;

        // Keep the carousel ring outside the user's orbit around the center
        // card. If the camera radius is 3, a radius of ~4.25+ means the ring
        // cards are outside the camera path instead of passing between the
        // camera and the center card.
        try {
            const camRadius = this.camera && isFinite(Number(this.camera.radius)) ? Number(this.camera.radius) : 0;
            const margin = (mode.cameraRadiusMargin != null) ? Number(mode.cameraRadiusMargin) : 1.25;
            const cameraSafeRadius = camRadius + (isFinite(margin) ? margin : 1.25);
            if (cameraSafeRadius > radius) radius = cameraSafeRadius;
        } catch (_) { }
        const denom = 2 * Math.sin(step * 0.5);
        if (denom > 1e-4) {
            const minR = requiredChord / denom;
            if (minR > radius) radius = minR;
        }
        this._carouselRadius = radius;

        // Place cards around Y axis
        for (let i = 0; i < n; i++) {
            const ang = i * step;

            const x = Math.sin(ang) * radius;
            const z = Math.cos(ang) * radius;

            const card = C.cards[i];
            if (!card || !card.mesh) continue;

            card.mesh.position.x = x;
            card.mesh.position.z = z;
            card.mesh.position.y = 0; // y handled by root (eyeY)
            card.baseY = 0;

            // Face inward (towards ring center)
            card.mesh.rotation.x = 0;
            card.mesh.rotation.z = 0;
            card.mesh.rotation.y = ang + Math.PI;
        }
    },





    /*
    ----------------------------------------------------------------------------
    SelectCarouselCardByUCI
    ----------------------------------------------------------------------------
    Selects a carousel entry by UCI string.

    Matching strategy:
        1. exact normalized UCI match
        2. fallback startsWith / contains matching

    Normalization removes:
        - common image extensions
        - trailing _original
        - case differences
        - leading/trailing whitespace

    This allows selection requests from multiple sources to match even when one
    side includes filename decoration and the other does not.
    */
    SelectCarouselCardByUCI: function (uciString) {
        const C = this._carousel;
        if (!C || !C.cards || !C.cards.length) return;
        if (!uciString) return;

        const norm = (s) => {
            s = String(s || "");
            s = s.replace(/\.(jpg|jpeg|png|webp)$/i, "");
            s = s.replace(/_original$/i, "");
            return s.trim().toLowerCase();
        };

        const wanted = norm(uciString);
        let idx = -1;

        // exact normalized match
        for (let i = 0; i < C.cards.length; i++) {
            if (norm(C.cards[i].uci) === wanted) { idx = i; break; }
        }

        // fallback contains/startsWith
        if (idx < 0) {
            for (let i = 0; i < C.cards.length; i++) {
                const have = norm(C.cards[i].uci);
                if (have.startsWith(wanted) || wanted.startsWith(have) || have.includes(wanted) || wanted.includes(have)) {
                    idx = i;
                    break;
                }
            }
        }

        if (idx < 0) return;

        this.SelectCarouselIndex(idx);
    },



    /*
    ----------------------------------------------------------------------------
    SelectCarouselIndex
    ----------------------------------------------------------------------------
    Selects a carousel entry by numeric index and updates presentation state.

    Responsibilities:
        - clamp the index into the valid card range
        - persist selectedIndex
        - compute the ring rotation target that brings the selected card to the
          front
        - apply the selected size boost to the chosen card
        - preserve previously established aspect scaling while boosting

    Selection emphasis is implemented by scaling relative to the stored
    _aspectBaseScaling values rather than overwriting the card’s aspect ratio.
    */
    SelectCarouselIndex: function (idx, options) {
        const C = this._carousel;
        const mode = this._carouselMode || {};
        if (!C || !C.cards || !C.cards.length) return;

        options = options || {};
        idx = Math.max(0, Math.min(C.cards.length - 1, idx));
        C.selectedIndex = idx;
        var selectedEntry = C.cards[idx] || null;
        if (selectedEntry) {
            this.selectedCard = selectedEntry;
            this.currentCard = selectedEntry;
            this.selected_uci = selectedEntry.uci || "";
            this.current_uci = selectedEntry.uci || "";
            this.selectedUCI = this.selected_uci;
            this.currentUCI = this.current_uci;
            this.selectedCardUCI = this.selected_uci;
            this.currentCardUCI = this.current_uci;
            C.selectedCard = selectedEntry;
            C.currentCard = selectedEntry;
            C.selected_uci = this.selected_uci;
            C.current_uci = this.current_uci;
            C.selectedUCI = this.selected_uci;
            C.currentUCI = this.current_uci;
        }

        const n = C.cards.length;
        const step = (mode.fullCircle !== false)
            ? (2 * Math.PI / n)
            : ((mode.spread || 1.6) / Math.max(1, (n - 1)));

        // Rotate ring so selected card is at "front" (towards camera forward)
        // With cards facing inward, we want selected at local angle 0 (z = +R).
        this._carouselTargetAngle = Math.PI - (idx * step);

        // Scale selected slightly
        const base = (mode.scale != null) ? mode.scale : 0.55;
        const boost = (mode.selectedBoost != null) ? mode.selectedBoost : 1.05;

        for (let i = 0; i < C.cards.length; i++) {
            const card = C.cards[i];
            if (!card || !card.mesh) continue;

            const s = (i === idx) ? (base * boost) : base;

            // Preserve aspect scaling if SetCarouselCards adjusted X/Y differently
            // If you’ve set mesh.scaling.x/y already for aspect, multiply uniformly:
            if (!card._aspectBaseScaling) {
                card._aspectBaseScaling = {
                    x: card.mesh.scaling.x || 1,
                    y: card.mesh.scaling.y || 1,
                    z: card.mesh.scaling.z || 1
                };
            }
            card.mesh.scaling.x = card._aspectBaseScaling.x * (s / base);
            card.mesh.scaling.y = card._aspectBaseScaling.y * (s / base);
            card.mesh.scaling.z = card._aspectBaseScaling.z * (s / base);
        }

        this.NotifyCarouselSelection(selectedEntry, options);
    },



    /*
    ----------------------------------------------------------------------------
    StartCarouselIdle / StopCarouselIdle
    ----------------------------------------------------------------------------
    Toggle the idle rotation mode processed by the before-render observer.
    */
    StartCarouselIdle: function () { this._carouselIdle = true; },
    StopCarouselIdle: function () { this._carouselIdle = false; },


};
