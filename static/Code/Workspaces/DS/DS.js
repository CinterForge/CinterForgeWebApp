/*
DesignSystemWorkspace - Development catalog and component laboratory.
*/

DesignSystemWorkspace = function () {
    this.gCinter = null;
};

DesignSystemWorkspace.prototype = {
    constructor: DesignSystemWorkspace,

    init: function (cinter, properties, callback) {
        this.gCinter = cinter;
        this.properties = properties || {};
        // Bind immediately as well as on workspace entry. The DS catalog can
        // be rendered before the normal workspace lifecycle event is emitted.
        this.bindDrawerToggles();
        this.bindWorkspaceHotkeys();
        this.bindAnimationDemos();
        if (!document.getElementById('ds-wrapper') && !this._dsDomReadyBound) {
            var self = this;
            this._dsDomReadyBound = true;
            document.addEventListener('DOMContentLoaded', function () {
                self.bindDrawerToggles();
                self.bindWorkspaceHotkeys();
                self.bindAnimationDemos();
            }, { once: true });
        }
        if (typeof callback === 'function') callback();
    },

    bindAnimationDemos: function () {
        var ws = document.getElementById('ds-wrapper');
        if (!ws || ws.__dsAnimationDemosBound) return;
        if (!window.Cinter || !window.Cinter.Animation) return;
        var stage = ws.querySelector('[data-ds-motion-stage]');
        var cards = stage ? Array.prototype.slice.call(stage.querySelectorAll('[data-ds-motion-card]')) : [];
        this._motionDemo = { cards: cards, activeRun: null };
        ws.__dsAnimationDemosBound = true;
        var self = this;
        ws.querySelectorAll('[data-ds-motion-command]').forEach(function (button) {
            button.addEventListener('click', function () {
                self.HandleCommand({ name: button.getAttribute('data-ds-motion-command') });
            });
        });
    },

    drawerIdForSide: function (side) {
        return side === 'right' ? 'right-drawer' : 'left-drawer';
    },

    getDrawerElement: function (ws, side, explicitDrawerId) {
        var drawerId = explicitDrawerId || this.drawerIdForSide(side);
        var drawer = ws && ws.querySelector ? ws.querySelector('[data-drawer-id="' + drawerId + '"]') : null;
        return drawer || (ws && ws.querySelector ? ws.querySelector('[data-drawer="' + side + '"]') : null) || document.getElementById(drawerId);
    },

    toggleDrawer: function (side) {
        var ws = document.getElementById('ds-wrapper');
        if (!ws) return false;
        var normalizedSide = side === 'right' ? 'right' : 'left';
        this.bindDrawerToggles();
        var cls = normalizedSide === 'left' ? 'ws--no-left' : 'ws--no-right';
        var button = ws.querySelector('[data-ds-toolbar] [data-toggle="' + normalizedSide + '"]');
        var drawer = this.getDrawerElement(ws, normalizedSide, button && button.getAttribute('data-controls-drawer'));
        var willOpen = ws.classList.contains(cls);
        if (willOpen) ws.classList.remove(cls);
        else ws.classList.add(cls);
        if (button) button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        if (drawer) drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true');
        return true;
    },

    bindDrawerToggles: function () {
        var ws = document.getElementById('ds-wrapper');
        if (!ws) return;
        var self = this;

        function bind(btn, side) {
            if (!btn || btn.__dsToggleBound) return;
            btn.__dsToggleBound = true;
            btn.addEventListener('click', function (e) {
                try { e.preventDefault(); } catch (_) { }
                self.toggleDrawer(side);
            });
        }

        bind(ws.querySelector('[data-ds-toolbar] [data-toggle="left"]'), 'left');
        bind(ws.querySelector('[data-ds-toolbar] [data-toggle="right"]'), 'right');
        this.bindCatalogSections(ws);
        this.bindKeyboardChecklist(ws);
    },

    bindKeyboardChecklist: function (ws) {
        var checklist = ws.querySelector('[data-ds-keyboard-checklist]');
        if (!checklist || checklist.__dsChecklistBound) return;
        checklist.__dsChecklistBound = true;
        var checks = checklist.querySelectorAll('input[type="checkbox"]');
        var output = checklist.querySelector('[data-ds-keyboard-status]');
        function update() {
            var complete = Array.prototype.filter.call(checks, function (check) { return check.checked; }).length;
            if (output) output.value = complete + ' of ' + checks.length + ' checks complete';
        }
        checks.forEach(function (check) { check.addEventListener('change', update); });
        update();
    },

    bindCatalogSections: function (ws) {
        var buttons = ws.querySelectorAll('[data-ds-section]');
        var subsectionButtons = ws.querySelectorAll('[data-ds-subsection]');
        var subsectionContent = ws.querySelectorAll('[data-ds-subsection-content]');
        var title = ws.querySelector('[data-ds-section-title]');
        var panels = ws.querySelectorAll('[data-ds-panel]');
        var header = ws.querySelector('[data-ds-catalog-header]');
        var headerEyebrow = ws.querySelector('[data-ds-header-eyebrow]');
        var headerTitle = ws.querySelector('[data-ds-header-title]');
        var headerDescription = ws.querySelector('[data-ds-header-description]');
        var referenceTitle = ws.querySelector('[data-ds-reference-title]');
        var referenceStatus = ws.querySelector('[data-ds-reference-status]');
        var referenceSource = ws.querySelector('[data-ds-reference-source]');
        var referenceContext = ws.querySelector('[data-ds-reference-context]');
        var referenceConsumers = ws.querySelector('[data-ds-reference-consumers]');
        var foundationDescriptions = {
            'foundations-color': ['Color foundations', 'Semantic roles, system colors, and Forge brand values used to communicate surface, action, text, and state.'],
            'foundations-typography': ['Typography foundations', 'Type families, sizes, weights, and reading roles that establish hierarchy across the application.'],
            'foundations-spacing': ['Spacing foundations', 'The shared spacing scale used to create consistent gaps, padding, and layout rhythm.'],
            'foundations-radius': ['Radius foundations', 'Surface and control corner scales used to create consistent shape relationships.'],
            'foundations-shadows': ['Shadow foundations', 'Depth, focus, glass, and Forge elevation treatments used to establish hierarchy.'],
            'foundations-motion': ['Motion foundations', 'Animation behaviors that communicate entry, exit, state change, and interaction feedback.'],
            'foundations-icons': ['Icon foundations', 'The icon language used for navigation and actions, including accessible labeling requirements.'],
            'foundations-background-stacks': ['Background stack foundations', 'Layered background treatments that establish workspace atmosphere and visual context.'],
            'foundations-glass-surfaces': ['Glass surface foundations', 'Blur, translucency, border, and material treatments used by panels and shells.'],
            'foundations-component-surfaces': ['Component surface foundations', 'Surface roles for shared controls and component-level visual treatments.'],
            'foundations-surface-variants': ['Surface variant foundations', 'Related panel and popover materials that remain distinct by semantic context and owner.'],
            'foundations-borders': ['Border foundations', 'Semantic border roles that establish grouping, separation, and control boundaries.'],
            'foundations-elevation': ['Elevation foundations', 'Shadow and depth roles that distinguish cards, glass surfaces, and overlays.'],
            'foundations-focus-states': ['Focus foundations', 'Visible keyboard focus treatment distinct from hover and selected states.'],
            'foundations-responsive-rules': ['Responsive foundations', 'Rules for deciding when layout responds to the viewport or its container.'],
            'foundations-token-map': ['Foundation token role map', 'A working map from raw and primitive values to semantic roles and current consumers.']
        };

        function updateReference(item, fallbackTitle) {
            if (!item) {
                if (referenceTitle) referenceTitle.textContent = fallbackTitle || 'Design System reference';
                if (referenceStatus) referenceStatus.textContent = 'Select a nested item to inspect a specific example.';
                if (referenceSource) referenceSource.textContent = 'The active catalog is rendered from production partials and data fixtures.';
                if (referenceContext) referenceContext.textContent = 'Use the canvas examples to compare states and behavior before approving a pattern.';
                if (referenceConsumers) referenceConsumers.textContent = 'Consumers are recorded as the foundation audit progresses.';
                return;
            }
            var card = ws.querySelector('[data-ds-subsection-content="' + item.getAttribute('data-ds-subsection') + '"]');
            var heading = card && card.querySelector('h3');
            var status = card && card.querySelector('.ds-status');
            var footer = card && card.querySelector('footer');
            var source = card && card.getAttribute('data-ds-source');
            var behavior = card && card.getAttribute('data-ds-behavior');
            var consumers = card && card.getAttribute('data-ds-consumers');
            if (referenceTitle) referenceTitle.textContent = heading ? heading.textContent.trim() : item.textContent.trim();
            if (referenceStatus) referenceStatus.textContent = status ? status.textContent.trim() : 'Catalog reference';
            if (referenceSource) referenceSource.textContent = source || (footer ? footer.innerText.trim() : 'Source reference is being documented.');
            if (referenceContext) referenceContext.textContent = behavior || 'Inspect the example in the canvas and compare its behavior with the documented pattern boundary.';
            if (referenceConsumers) referenceConsumers.textContent = consumers || 'Consumer map is documented in content/DS/foundation-inventory.md.';
        }
        function showSection(sectionId) {
            panels.forEach(function (panel) { panel.hidden = panel.getAttribute('data-ds-panel') !== sectionId; });
            if (header) header.hidden = sectionId !== 'foundations';
            if (headerEyebrow) headerEyebrow.textContent = sectionId === 'foundations' ? 'Development catalog' : '';
            if (headerTitle) headerTitle.textContent = sectionId === 'foundations' ? 'CinterForge Design System' : '';
            if (headerDescription) headerDescription.textContent = sectionId === 'foundations' ? 'Use this workspace to see how the system is composed, how components behave, and which patterns are approved for reuse.' : '';
        }
        buttons.forEach(function (button) {
            if (button.__dsSectionBound) return;
            button.__dsSectionBound = true;
            button.addEventListener('click', function () {
                buttons.forEach(function (item) { item.removeAttribute('aria-current'); });
                subsectionButtons.forEach(function (item) { item.removeAttribute('aria-current'); });
                button.setAttribute('aria-current', 'page');
                if (title) title.textContent = button.textContent.trim();
                ws.setAttribute('data-ds-section', button.getAttribute('data-ds-section') || '');
                showSection(button.getAttribute('data-ds-section'));
                subsectionContent.forEach(function (item) { item.hidden = false; });
                updateReference(null, button.textContent.trim());
            });
        });

        subsectionButtons.forEach(function (button) {
            if (button.__dsSubsectionBound) return;
            button.__dsSubsectionBound = true;
            button.addEventListener('click', function () {
                var subsection = button.getAttribute('data-ds-subsection') || '';
                var sectionId = subsection.split('-')[0];
                buttons.forEach(function (item) { item.removeAttribute('aria-current'); });
                var parentButton = ws.querySelector('[data-ds-section="' + sectionId + '"]');
                if (parentButton) parentButton.setAttribute('aria-current', 'page');
                showSection(sectionId);
                if (header) header.hidden = false;
                var foundationDescription = foundationDescriptions[subsection];
                if (foundationDescription) {
                    if (headerEyebrow) headerEyebrow.textContent = 'Foundations';
                    if (headerTitle) headerTitle.textContent = foundationDescription[0];
                    if (headerDescription) headerDescription.textContent = foundationDescription[1];
                }
                subsectionButtons.forEach(function (item) { item.removeAttribute('aria-current'); });
                button.setAttribute('aria-current', 'page');
                if (title) title.textContent = button.textContent.trim();
                ws.setAttribute('data-ds-section', sectionId);
                ws.setAttribute('data-ds-subsection', subsection);
                subsectionContent.forEach(function (item) {
                    item.hidden = item.getAttribute('data-ds-subsection-content') !== subsection;
                });
                updateReference(button, button.textContent.trim());
            });
        });
    },

    syncDrawerAriaFromClasses: function () {
        var ws = document.getElementById('ds-wrapper');
        if (!ws) return;
        var leftClosed = ws.classList.contains('ws--no-left');
        var rightClosed = ws.classList.contains('ws--no-right');
        var leftButton = ws.querySelector('[data-ds-toolbar] [data-toggle="left"]');
        var rightButton = ws.querySelector('[data-ds-toolbar] [data-toggle="right"]');
        if (leftButton) leftButton.setAttribute('aria-expanded', leftClosed ? 'false' : 'true');
        if (rightButton) rightButton.setAttribute('aria-expanded', rightClosed ? 'false' : 'true');
        var leftDrawer = this.getDrawerElement(ws, 'left', 'left-drawer');
        var rightDrawer = this.getDrawerElement(ws, 'right', 'right-drawer');
        if (leftDrawer) leftDrawer.setAttribute('aria-hidden', leftClosed ? 'true' : 'false');
        if (rightDrawer) rightDrawer.setAttribute('aria-hidden', rightClosed ? 'true' : 'false');
    },

    bindWorkspaceHotkeys: function () {
        if (this._boundHotkeyHandler) return;
        var self = this;
        this._boundHotkeyHandler = function (event) {
            // Keep the DS binding aligned with Brewery and Lobby: Command +
            // brackets toggles drawers, while ordinary bracket input is left
            // alone for catalog controls and other page interactions.
            if (!event || event.defaultPrevented || !event.metaKey || event.ctrlKey || event.altKey) return;
            var active = document.activeElement;
            if (active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return;
            var key = event.key || '';
            var code = event.code || '';
            var side = key === '[' || code === 'BracketLeft' ? 'left' : (key === ']' || code === 'BracketRight' ? 'right' : null);
            if (!side) return;
            var ws = document.getElementById('ds-wrapper');
            var button = ws && ws.querySelector('[data-ds-toolbar] [data-toggle="' + side + '"]');
            if (!button || button.disabled) return;
            event.preventDefault();
            self.toggleDrawer(side);
        };
        document.addEventListener('keydown', this._boundHotkeyHandler);
    },

    unbindWorkspaceHotkeys: function () {
        if (!this._boundHotkeyHandler) return;
        document.removeEventListener('keydown', this._boundHotkeyHandler);
        this._boundHotkeyHandler = null;
    },

    HandleEvent: function (cinter, e) {
        if (!e) return false;
        if (e.type === 'enter') {
            this.bindDrawerToggles();
            this.syncDrawerAriaFromClasses();
            this.bindWorkspaceHotkeys();
            this.bindAnimationDemos();
            return true;
        }
        if (e.type === 'exit') {
            this.unbindWorkspaceHotkeys();
            return true;
        }
        return false;
    },

    CanHandleCommand: function (commandName) {
        var command = String(commandName || '');
        return command === 'toggle-left-drawer' || command === 'toggle-right-drawer' || /^ds-motion-(play-(fadeIn|zoomIn|slideInUp)|stagger|cancel)$/.test(command);
    },

    GetKeybindingContext: function () {
        return {
            workspace: 'DS',
            commands: ['toggle-left-drawer', 'toggle-right-drawer'],
            capabilities: { leftDrawer: true, rightDrawer: true }
        };
    },

    HandleCommand: function (commandDict) {
        var command = String((commandDict && (commandDict.name || commandDict.action || commandDict.value)) || '');
        var ws = document.getElementById('ds-wrapper');
        var button = ws && (command === 'toggle-left-drawer'
            ? ws.querySelector('[data-ds-toolbar] [data-toggle="left"]')
            : ws.querySelector('[data-ds-toolbar] [data-toggle="right"]'));
        if (/^ds-motion-play-(fadeIn|zoomIn|slideInUp)$/.test(command) && this._motionDemo) {
            var name = command.replace('ds-motion-play-', '');
            var target = this._motionDemo.cards.filter(function (card) { return card.getAttribute('data-animation') === name; })[0] || this._motionDemo.cards[0];
            if (target && window.Cinter && Cinter.Animation && typeof Cinter.Animation.playRun === 'function') {
                this._motionDemo.activeRun = Cinter.Animation.playRun(target, name, { easing: 'ease-out' });
                return true;
            }
        }
        if (command === 'ds-motion-stagger' && this._motionDemo && window.Cinter && Cinter.Animation && typeof Cinter.Animation.staggerRun === 'function') {
            this._motionDemo.activeRun = Cinter.Animation.staggerRun(this._motionDemo.cards, { eachMs: 80, waitForEnd: true });
            return true;
        }
        if (command === 'ds-motion-cancel' && this._motionDemo && this._motionDemo.activeRun && typeof this._motionDemo.activeRun.cancel === 'function') {
            this._motionDemo.activeRun.cancel('design-system-demo');
            return true;
        }
        if (this.CanHandleCommand(command) && button) {
            return this.toggleDrawer(command === 'toggle-left-drawer' ? 'left' : 'right');
        }
        return false;
    }
};
