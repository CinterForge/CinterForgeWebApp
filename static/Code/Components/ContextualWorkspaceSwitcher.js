// ContextualWorkspaceSwitcher
// The header owns the panel; Cinter remains the authority for workspace changes.
(function (global) {
    "use strict";

    var STORAGE_KEY = "cinter.contextualWorkspaceSwitcher.v1";
    var CATALOG = [
        { label: "CraftMaster", workspace: "Publish", description: "Minecraft content creation" },
        { label: "IdentiFire", workspace: "Identifire", description: "Card identification tools" },
        { label: "Brewery", workspace: "Brewery", description: "Deck construction" }
    ];

    function readPreferences() {
        try {
            var value = JSON.parse(global.localStorage.getItem(STORAGE_KEY) || "{}");
            return {
                order: Array.isArray(value.order) ? value.order : [],
                preset: value.preset || "Default",
                customPresets: value.customPresets && typeof value.customPresets === "object" ? value.customPresets : {}
            };
        } catch (_) {
            return { order: [], preset: "Default", customPresets: {} };
        }
    }

    function ContextualWorkspaceSwitcher() {
        this.picker = document.querySelector("[data-contextual-workspace-picker]");
        this.trigger = this.picker && this.picker.querySelector(".appHeader__workspace-trigger");
        this.label = this.picker && this.picker.querySelector("[data-current-workspace]");
        this.panel = this.picker && this.picker.querySelector(".appHeader__workspace-panel");
        this.legacy = document.querySelector("[data-workspace-switcher]");
        this.body = document.getElementById("mainBody");
        this.pageActions = document.querySelector("[data-page-actions]");
        this.workspace = document.getElementById("workspace");
        this.preferences = readPreferences();
        this.view = "workspaces";
        this.orderDraft = null;
        this.draggedName = "";
        this.initialized = false;
    }

    ContextualWorkspaceSwitcher.prototype.init = function () {
        // The component script is loaded from the document head; resolve nodes
        // here, when the header and legacy mount have both entered the DOM.
        this.picker = document.querySelector("[data-contextual-workspace-picker]");
        this.trigger = this.picker && this.picker.querySelector(".appHeader__workspace-trigger");
        this.label = this.picker && this.picker.querySelector("[data-current-workspace]");
        this.panel = this.picker && this.picker.querySelector(".appHeader__workspace-panel");
        this.legacy = document.querySelector("[data-workspace-switcher]");
        this.body = document.getElementById("mainBody");
        this.pageActions = document.querySelector("[data-page-actions]");
        this.workspace = document.getElementById("workspace");
        if (this.initialized || !this.picker || !this.trigger || !this.panel || !this.legacy || !this.body) return;
        this.initialized = true;
        this.trigger.addEventListener("click", this.toggle.bind(this));
        this.trigger.addEventListener("keydown", function (event) {
            if (event.key === "ArrowDown" && this.panel.hidden) { event.preventDefault(); this.open(); }
        }.bind(this));
        this.panel.addEventListener("click", this.handleClick.bind(this));
        this.panel.addEventListener("input", this.handleInput.bind(this));
        this.panel.addEventListener("keydown", this.handleKeydown.bind(this));
        document.addEventListener("keydown", this.handleWorkspaceShortcut.bind(this));
        document.addEventListener("pointerdown", function (event) {
            if (!this.picker.contains(event.target)) this.close(false);
        }.bind(this));
        new MutationObserver(function () { this.sync(); this.syncPageSwitcher(); }.bind(this)).observe(this.body, {
            attributes: true, attributeFilter: ["data-workspace"]
        });
        new MutationObserver(this.syncPageSwitcher.bind(this)).observe(this.body, { childList: true, subtree: true });
        new MutationObserver(this.sync.bind(this)).observe(this.legacy, {
            childList: true, subtree: true, attributes: true,
            attributeFilter: ["aria-pressed", "data-current-workspace"]
        });
        this.sync();
        this.syncPageSwitcher();
    };

    ContextualWorkspaceSwitcher.prototype.displayName = function (name) {
        return ({ Universe: "UCReg", Publish: "Publisher" })[name] || name;
    };

    ContextualWorkspaceSwitcher.prototype.currentName = function () {
        var name = this.body.getAttribute("data-workspace-label") ||
            this.legacy.getAttribute("data-current-workspace") ||
            this.body.getAttribute("data-workspace") || "Universe";
        return this.displayName(name);
    };

    ContextualWorkspaceSwitcher.prototype.presetDisplayName = function () {
        return this.preferences.preset === "Default" ? "Default Set" : this.preferences.preset;
    };

    ContextualWorkspaceSwitcher.prototype.controls = function () {
        return Array.prototype.slice.call(this.legacy.querySelectorAll(".workspaceSwitcherButton[data-workspace], [data-workspace].workspaceBtn"));
    };

    ContextualWorkspaceSwitcher.prototype.controlName = function (control) {
        return control.dataset.workspace || "";
    };

    ContextualWorkspaceSwitcher.prototype.names = function () {
        var source = this.controls().map(this.controlName.bind(this)).filter(Boolean);
        var result = [];
        this.preferences.order.forEach(function (name) {
            if (source.indexOf(name) !== -1 && result.indexOf(name) === -1) result.push(name);
        });
        source.forEach(function (name) {
            if (result.indexOf(name) === -1) result.push(name);
        });
        return result;
    };

    ContextualWorkspaceSwitcher.prototype.isActive = function (name) {
        return this.body.getAttribute("data-workspace") === name;
    };

    ContextualWorkspaceSwitcher.prototype.sync = function () {
        this.label.textContent = this.currentName();
        if (!this.panel.hidden) this.render();
    };

    ContextualWorkspaceSwitcher.prototype.syncPageSwitcher = function () {
        this.pageActions = document.querySelector("[data-page-actions]");
        if (!this.pageActions) return;
        var workspaceName = this.body.getAttribute("data-workspace") || "";
        var eligible = ["Universe", "Voxel", "Publish", "Media"].indexOf(workspaceName) !== -1;
        if (!eligible) {
            this.pageActions.replaceChildren();
            this.pageActions.hidden = true;
            return;
        }
        var switcher = document.querySelector('#workspace .media-workspace__modes[data-page-workspace="' + workspaceName + '"]') ||
            this.pageActions.querySelector('.media-workspace__modes[data-page-workspace="' + workspaceName + '"]');
        if (!switcher) {
            this.pageActions.replaceChildren();
            this.pageActions.hidden = true;
            return;
        }
        if (switcher.parentElement !== this.pageActions) this.pageActions.replaceChildren(switcher);
        this.pageActions.hidden = false;
        switcher.setAttribute("aria-label", this.displayName(workspaceName) + " page switcher");
    };

    ContextualWorkspaceSwitcher.prototype.toggle = function () {
        if (this.panel.hidden) this.open();
        else this.close(false);
    };

    ContextualWorkspaceSwitcher.prototype.open = function () {
        this.view = "workspaces";
        this.render();
        this.panel.hidden = false;
        this.trigger.setAttribute("aria-expanded", "true");
        var input = this.panel.querySelector("[data-workspace-search]");
        if (input) input.focus();
        requestAnimationFrame(this.revealCurrentWorkspace.bind(this));
    };

    ContextualWorkspaceSwitcher.prototype.revealCurrentWorkspace = function () {
        var list = this.panel.querySelector("[data-workspace-list]");
        var current = list && list.querySelector('.appHeader__workspace-destination[aria-current="true"]');
        if (!list || !current) return;
        var listBounds = list.getBoundingClientRect();
        var rowBounds = current.getBoundingClientRect();
        var rowTop = rowBounds.top - listBounds.top + list.scrollTop;
        var centeredTop = rowTop - (list.clientHeight - current.offsetHeight) / 2;
        list.scrollTop = Math.max(0, Math.min(centeredTop, list.scrollHeight - list.clientHeight));
    };

    ContextualWorkspaceSwitcher.prototype.close = function (returnFocus) {
        if (this.panel.hidden) return;
        this.panel.hidden = true;
        this.trigger.setAttribute("aria-expanded", "false");
        if (returnFocus) this.trigger.focus();
    };

    ContextualWorkspaceSwitcher.prototype.element = function (tag, className, text) {
        var element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    };

    ContextualWorkspaceSwitcher.prototype.button = function (className, text, action, attrs) {
        var button = this.element("button", className, text);
        button.type = "button";
        if (action) button.dataset.action = action;
        Object.keys(attrs || {}).forEach(function (name) {
            button.setAttribute(name, attrs[name]);
        });
        return button;
    };

    ContextualWorkspaceSwitcher.prototype.render = function () {
        this.panel.replaceChildren();
        var header = this.element("div", "appHeader__switcher-heading");
        var titleWrap = this.element("div", "appHeader__switcher-title-wrap");
        titleWrap.append(this.element("strong", "appHeader__switcher-title", "Workspaces - " + this.presetDisplayName()));
        header.append(titleWrap, this.button("appHeader__switcher-close", "×", "close", { "aria-label": "Close workspace switcher" }));
        this.panel.appendChild(header);

        var tools = this.element("nav", "appHeader__switcher-tools");
        tools.setAttribute("aria-label", "Workspace switcher tools");
        [
            ["workspaces", "Workspaces"],
            ["order", "Edit order"],
            ["presets", "Presets"],
            ["more", "More workspaces"]
        ].forEach(function (item) {
            var action = item[0] === "workspaces" ? "show-workspaces" : "show-" + item[0];
            tools.appendChild(this.button("appHeader__switcher-tool", item[1], action, {
                "aria-pressed": String(this.view === item[0]),
                "aria-current": this.view === item[0] ? "page" : "false"
            }));
        }, this);
        this.panel.appendChild(tools);

        var content = this.element("div", "appHeader__switcher-content");
        if (this.view === "workspaces") this.renderWorkspaces(content);
        else if (this.view === "order") this.renderOrder(content);
        else if (this.view === "presets") this.renderPresets(content);
        else this.renderMore(content);
        this.panel.appendChild(content);
    };

    ContextualWorkspaceSwitcher.prototype.renderWorkspaces = function (content) {
        var label = this.element("label", "appHeader__switcher-search");
        label.appendChild(this.element("span", "appHeader__switcher-search-icon", "⌕"));
        var input = this.element("input", "appHeader__switcher-search-input");
        input.type = "search";
        input.placeholder = "Find a workspace or view";
        input.setAttribute("aria-label", "Find a workspace or view");
        input.dataset.workspaceSearch = "";
        label.appendChild(input);
        content.appendChild(label);
        var list = this.element("div", "appHeader__workspace-list");
        list.setAttribute("aria-label", "Available workspaces");
        list.dataset.workspaceList = "";
        content.appendChild(list);
        this.renderWorkspaceRows(list, "");
        this.renderWorkspaceFooter(content);
    };

    ContextualWorkspaceSwitcher.prototype.renderWorkspaceRows = function (list, query) {
        list.replaceChildren();
        var normalized = String(query || "").trim().toLowerCase();
        var names = this.names();
        names.forEach(function (name, index) {
            var display = this.displayName(name);
            var isVoxel = name === "Voxel";
            var searchable = display + " " + name + (isVoxel ? " asset gallery terrain atelier assets terrain" : "");
            if (normalized && searchable.toLowerCase().indexOf(normalized) === -1) return;

            var item = this.element("div", "appHeader__workspace-item");
            var button = this.button("appHeader__workspace-destination", "", "select-workspace");
            button.dataset.workspace = name;
            button.setAttribute("aria-current", String(this.isActive(name)));
            var glyph = this.element("span", "appHeader__workspace-glyph", display.slice(0, 2).toUpperCase());
            glyph.setAttribute("aria-hidden", "true");
            var copy = this.element("span", "appHeader__workspace-copy");
            copy.append(
                this.element("span", "appHeader__workspace-name", display),
                this.element("span", "appHeader__workspace-meta", this.isActive(name) ? "Workspace · active" : "Workspace")
            );
            button.append(glyph, copy);
            if (index < 9) {
                var shortcut = this.element("span", "appHeader__workspace-shortcut", "⌘ " + (index + 1));
                shortcut.setAttribute("aria-hidden", "true");
                button.setAttribute("aria-keyshortcuts", "Meta+" + (index + 1) + " Control+" + (index + 1));
                button.appendChild(shortcut);
            }
            item.appendChild(button);
            list.appendChild(item);
        }, this);
        if (!list.children.length) list.appendChild(this.element("p", "appHeader__switcher-empty", "No matching workspace or view."));
    };

    ContextualWorkspaceSwitcher.prototype.renderWorkspaceFooter = function (content) {
        var footer = this.element("div", "appHeader__switcher-footnote");
        footer.append(
            this.element("span", "", "Choose a workspace. Page tools appear in the app header when available."),
            this.button("appHeader__switcher-link", "Manage order", "show-order")
        );
        content.appendChild(footer);
    };

    ContextualWorkspaceSwitcher.prototype.renderOrder = function (content) {
        var intro = this.element("p", "appHeader__switcher-description", "Drag workspaces or use the arrow keys to arrange your personal destination order.");
        content.appendChild(intro);
        var list = this.element("div", "appHeader__workspace-list appHeader__workspace-list--editing");
        list.setAttribute("aria-label", "Edit workspace order");
        this.orderDraft = this.orderDraft || this.names().slice();
        this.orderOriginal = this.orderOriginal || this.names().slice();
        this.orderDraft.forEach(function (name, index) {
            var row = this.element("div", "appHeader__order-row");
            row.dataset.workspace = name;
            var handle = this.button("appHeader__order-handle", "⠿", "reorder-handle", {
                "aria-label": "Reorder " + this.displayName(name)
            });
            handle.dataset.orderIndex = String(index);
            var label = this.element("span", "appHeader__order-name", this.displayName(name));
            var shortcut = this.element("span", "appHeader__order-shortcut", "⌘ " + (index < 9 ? index + 1 : "—"));
            shortcut.setAttribute("aria-hidden", "true");
            row.dataset.order = String(index + 1);
            row.style.viewTransitionName = "workspace-order-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
            if (index < 9) handle.setAttribute("aria-keyshortcuts", "Meta+" + (index + 1) + " Control+" + (index + 1));
            row.append(handle, label, shortcut);
            handle.addEventListener("pointerdown", function (event) {
                this.beginOrderPointerDrag(list, row, name, handle, event);
            }.bind(this));
            handle.addEventListener("pointermove", this.moveOrderPointerDrag.bind(this));
            handle.addEventListener("pointerup", this.finishOrderPointerDrag.bind(this));
            handle.addEventListener("pointercancel", this.cancelOrderPointerDrag.bind(this));
            list.appendChild(row);
        }, this);
        content.appendChild(list);
        var actions = this.element("div", "appHeader__switcher-actions");
        var saveClass = this.isOrderDirty() ? "appHeader__switcher-primary" : "appHeader__switcher-save";
        actions.append(
            this.button("appHeader__switcher-link", "Cancel", "cancel-order"),
            this.button(saveClass, "Save order", "save-order")
        );
        content.appendChild(actions);
    };

    ContextualWorkspaceSwitcher.prototype.beginOrderPointerDrag = function (list, row, name, handle, event) {
        if (event.isPrimary === false || event.button !== 0 || this.dragPointerId !== undefined) return;
        event.preventDefault();
        this.draggedName = name;
        this.dragPointerId = event.pointerId;
        this.dragSourceRow = row;
        this.dragStartX = event.clientX;
        this.dragStartY = event.clientY;
        handle.focus();
        if (handle.setPointerCapture) handle.setPointerCapture(event.pointerId);
    };

    ContextualWorkspaceSwitcher.prototype.moveOrderPointerDrag = function (event) {
        if (event.pointerId !== this.dragPointerId) return;
        if (!this.dragPlaceholder) {
            if (Math.abs(event.clientX - this.dragStartX) < 4 && Math.abs(event.clientY - this.dragStartY) < 4) return;
            this.dragSourceRow.classList.add("is-dragging");
            this.dragPlaceholder = this.element("div", "appHeader__order-dropzone");
            this.dragPlaceholder.setAttribute("aria-hidden", "true");
            this.dragSourceRow.parentElement.insertBefore(this.dragPlaceholder, this.dragSourceRow);
        }
        event.preventDefault();
        var list = this.dragPlaceholder.parentElement;
        var rows = list.querySelectorAll(".appHeader__order-row:not(.is-dragging)");
        var anchor = null;
        for (var i = 0; i < rows.length; i++) {
            var bounds = rows[i].getBoundingClientRect();
            if (event.clientY < bounds.top + bounds.height / 2) { anchor = rows[i]; break; }
        }
        list.insertBefore(this.dragPlaceholder, anchor);
    };

    ContextualWorkspaceSwitcher.prototype.finishOrderPointerDrag = function (event) {
        if (event.pointerId !== this.dragPointerId) return;
        if (!this.dragPlaceholder) { this.clearOrderPointerDrag(); return; }
        this.moveOrderPointerDrag(event);
        var sourceIndex = this.orderDraft.indexOf(this.draggedName);
        var destinationIndex = Array.prototype.slice.call(this.dragPlaceholder.parentElement.children).filter(function (child) {
            return child.classList.contains("appHeader__order-row") && !child.classList.contains("is-dragging") &&
                (child.compareDocumentPosition(this.dragPlaceholder) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        }, this).length;
        var movedName = this.draggedName;
        if (sourceIndex >= 0) {
            var moved = this.orderDraft.splice(sourceIndex, 1)[0];
            this.orderDraft.splice(Math.max(0, Math.min(this.orderDraft.length, destinationIndex)), 0, moved);
        }
        this.clearOrderPointerDrag();
        if (sourceIndex >= 0 && sourceIndex !== destinationIndex) {
            this.renderWithTransition();
            var handle = this.panel.querySelector('[data-workspace="' + movedName + '"] .appHeader__order-handle');
            if (handle) handle.focus();
        }
    };

    ContextualWorkspaceSwitcher.prototype.cancelOrderPointerDrag = function (event) {
        if (event.pointerId === this.dragPointerId) this.clearOrderPointerDrag();
    };

    ContextualWorkspaceSwitcher.prototype.clearOrderPointerDrag = function () {
        if (this.dragSourceRow) this.dragSourceRow.classList.remove("is-dragging");
        if (this.dragPlaceholder) this.dragPlaceholder.remove();
        this.dragSourceRow = null;
        this.dragPlaceholder = null;
        this.dragPointerId = undefined;
        this.dragStartX = undefined;
        this.dragStartY = undefined;
        this.draggedName = "";
    };

    ContextualWorkspaceSwitcher.prototype.renderPresets = function (content) {
        content.appendChild(this.element("p", "appHeader__switcher-description", "Presets recall a personal destination order."));
        var entries = [
            { name: "Default Set", key: "Default", order: this.defaultNames() },
            { name: "Creator setup", order: ["Cinter", "Forge", "Voxel", "Media", "Code", "Collection", "Universe", "Publish", "Identifire", "Vault", "Terminal"] },
            { name: "Play & build", order: ["Collection", "Universe", "Voxel", "Brewery", "Forge", "Media", "Publish", "Cinter", "Code", "Identifire", "Vault", "Terminal"] }
        ];
        Object.keys(this.preferences.customPresets).forEach(function (name) {
            if (Array.isArray(this.preferences.customPresets[name])) entries.push({ name: name, order: this.preferences.customPresets[name], custom: true });
        }, this);
        var group = this.element("div", "appHeader__preset-list");
        entries.forEach(function (entry) {
            var presetKey = entry.key || entry.name;
            var active = this.preferences.preset === presetKey || this.preferences.preset === entry.name;
            var row = this.button("appHeader__preset", "", "apply-preset", {
                "aria-pressed": String(active)
            });
            row.dataset.preset = presetKey;
            row.append(
                this.element("span", "appHeader__preset-dot", active ? "◉" : "○"),
                this.element("span", "appHeader__preset-name", entry.name),
                this.element("span", "appHeader__preset-current", active ? "Current" : "")
            );
            group.appendChild(row);
        }, this);
        content.appendChild(group);
        var saveArea = this.element("form", "appHeader__save-preset-form");
        saveArea.dataset.savePresetForm = "";
        var nameInput = this.element("input", "appHeader__preset-input");
        nameInput.type = "text";
        nameInput.maxLength = 40;
        nameInput.placeholder = "Preset name";
        nameInput.setAttribute("aria-label", "Preset name");
        nameInput.required = true;
        var saveButton = this.button("appHeader__switcher-link", "Save current order as preset…", "toggle-save-preset");
        saveArea.append(nameInput, saveButton);
        content.appendChild(saveArea);
    };

    ContextualWorkspaceSwitcher.prototype.renderMore = function (content) {
        content.appendChild(this.element("p", "appHeader__switcher-description", "Discover optional destinations and add available workspaces to the switcher."));
        var list = this.element("div", "appHeader__catalog-list");
        CATALOG.forEach(function (item) {
            var row = this.element("div", "appHeader__catalog-row");
            var copy = this.element("div", "appHeader__catalog-copy");
            copy.append(
                this.element("strong", "", item.label),
                this.element("span", "", item.description)
            );
            var status = this.catalogStatus(item.workspace);
            var action = status === "available"
                ? this.button("appHeader__catalog-action", "Add", "add-workspace")
                : this.element("span", "appHeader__catalog-state", status === "present" ? "In switcher" : "Unavailable here");
            if (action.dataset) action.dataset.workspace = item.workspace;
            row.append(copy, action);
            list.appendChild(row);
        }, this);
        content.appendChild(list);
    };

    ContextualWorkspaceSwitcher.prototype.catalogStatus = function (name) {
        if (this.controls().some(function (control) { return control.dataset.workspace === name; })) return "present";
        var cinter = global.Cinter;
        var entry = cinter && cinter.gOriginalWorkspacesJSON && Array.isArray(cinter.gOriginalWorkspacesJSON.workspaces)
            ? cinter.gOriginalWorkspacesJSON.workspaces.find(function (candidate) { return candidate.name === name; })
            : null;
        if (!entry || !cinter || typeof cinter.IsWorkspaceAvailable !== "function") return "unavailable";
        return cinter.IsWorkspaceAvailable(entry) ? "available" : "unavailable";
    };

    ContextualWorkspaceSwitcher.prototype.defaultNames = function () {
        return this.controls().map(this.controlName.bind(this)).filter(Boolean);
    };

    ContextualWorkspaceSwitcher.prototype.applyOrder = function (order, preset) {
        var available = this.defaultNames();
        this.preferences.order = order.filter(function (name) { return available.indexOf(name) !== -1; });
        available.forEach(function (name) {
            if (this.preferences.order.indexOf(name) === -1) this.preferences.order.push(name);
        }, this);
        this.preferences.preset = preset;
        this.persist();
    };

    ContextualWorkspaceSwitcher.prototype.persist = function () {
        try { global.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.preferences)); } catch (_) {}
    };

    ContextualWorkspaceSwitcher.prototype.moveDraft = function (fromName, toName) {
        if (!this.orderDraft || !fromName || fromName === toName) return;
        var from = this.orderDraft.indexOf(fromName);
        var to = this.orderDraft.indexOf(toName);
        if (from < 0 || to < 0) return;
        this.orderDraft.splice(to, 0, this.orderDraft.splice(from, 1)[0]);
        this.renderWithTransition();
        var handle = this.panel.querySelector('[data-order-index="' + to + '"]');
        if (handle) handle.focus();
    };

    ContextualWorkspaceSwitcher.prototype.isOrderDirty = function () {
        if (!this.orderDraft || !this.orderOriginal) return false;
        if (this.orderDraft.length !== this.orderOriginal.length) return true;
        return this.orderDraft.some(function (name, index) { return name !== this.orderOriginal[index]; }, this);
    };

    ContextualWorkspaceSwitcher.prototype.moveDraftBy = function (name, delta) {
        if (!this.orderDraft) return;
        var index = this.orderDraft.indexOf(name);
        var next = Math.max(0, Math.min(this.orderDraft.length - 1, index + delta));
        if (index < 0 || next === index) return;
        this.orderDraft.splice(next, 0, this.orderDraft.splice(index, 1)[0]);
        this.renderWithTransition();
        var handle = this.panel.querySelector('[data-workspace="' + name + '"] .appHeader__order-handle');
        if (handle) handle.focus();
    };

    ContextualWorkspaceSwitcher.prototype.renderWithTransition = function () {
        if (document.startViewTransition) document.startViewTransition(this.render.bind(this));
        else this.render();
    };

    ContextualWorkspaceSwitcher.prototype.handleWorkspaceShortcut = function (event) {
        if (this.panel.hidden || (!event.metaKey && !event.ctrlKey) || !/^[1-9]$/.test(event.key)) return;
        if (event.target.matches("input, textarea, select, [contenteditable='true']") &&
            !event.target.matches("[data-workspace-search]")) return;
        var order = this.view === "order" && this.orderDraft ? this.orderDraft : this.names();
        var name = order[Number(event.key) - 1];
        if (!name) return;
        event.preventDefault();
        this.selectWorkspace(name);
    };

    ContextualWorkspaceSwitcher.prototype.selectWorkspace = function (name) {
        var control = this.controls().find(function (item) { return item.dataset.workspace === name; });
        if (control) {
            control.click();
            this.close(false);
            this.trigger.focus();
        }
    };

    ContextualWorkspaceSwitcher.prototype.addWorkspace = function (name) {
        var cinter = global.Cinter;
        var registry = cinter && cinter.gOriginalWorkspacesJSON && cinter.gOriginalWorkspacesJSON.workspaces;
        if (!Array.isArray(registry)) return;
        var index = registry.findIndex(function (entry) { return entry.name === name; });
        var entry = index >= 0 ? registry[index] : null;
        if (!entry || !cinter.IsWorkspaceAvailable(entry)) return;
        if (typeof cinter.EnsureWorkspaceControl === "function") {
            var iconPath = entry.png ? "./Code/Workspaces/" + entry.name + "/" + entry.png : "";
            cinter.EnsureWorkspaceControl(entry.name, "workspaceBtn" + index, iconPath);
            if (Array.isArray(cinter.gActiveWorkspaces) && cinter.gActiveWorkspaces.indexOf(name) === -1) cinter.gActiveWorkspaces.push(name);
            var order = this.names();
            if (order.indexOf(name) === -1) order.push(name);
            this.applyOrder(order, "Custom");
            this.render();
        }
    };

    ContextualWorkspaceSwitcher.prototype.handleInput = function (event) {
        if (event.target.matches("[data-workspace-search]")) {
            var list = this.panel.querySelector("[data-workspace-list]");
            this.renderWorkspaceRows(list, event.target.value);
        }
    };

    ContextualWorkspaceSwitcher.prototype.handleClick = function (event) {
        var action = event.target.closest("[data-action]");
        if (!action) return;
        var name = action.dataset.workspace;
        switch (action.dataset.action) {
            case "close": this.close(true); break;
            case "show-workspaces": this.view = "workspaces"; this.orderDraft = null; this.render(); this.panel.querySelector("[data-workspace-search]")?.focus(); break;
            case "show-order":
                this.view = "order"; this.orderDraft = this.names().slice(); this.orderOriginal = this.orderDraft.slice(); this.render(); break;
            case "show-presets": this.view = "presets"; this.render(); break;
            case "show-more": this.view = "more"; this.render(); break;
            case "select-workspace": this.selectWorkspace(name); break;
            case "cancel-order": this.orderDraft = null; this.orderOriginal = null; this.view = "workspaces"; this.render(); break;
            case "save-order":
                if (this.isOrderDirty()) this.applyOrder(this.orderDraft, "Custom");
                this.orderDraft = null;
                this.orderOriginal = null;
                this.view = "workspaces";
                this.render();
                break;
            case "reorder-handle": break;
            case "add-workspace": this.addWorkspace(name); break;
            case "apply-preset":
                var presetName = action.dataset.preset;
                var known = {
                    Default: this.defaultNames(),
                    "Creator setup": ["Cinter", "Forge", "Voxel", "Media", "Code", "Collection", "Universe", "Publish", "Identifire", "Vault", "Terminal"],
                    "Play & build": ["Collection", "Universe", "Voxel", "Brewery", "Forge", "Media", "Publish", "Cinter", "Code", "Identifire", "Vault", "Terminal"]
                };
                this.applyOrder(this.preferences.customPresets[presetName] || known[presetName] || this.names(), presetName);
                this.view = "workspaces";
                this.render();
                break;
            case "toggle-save-preset":
                event.preventDefault();
                if (action.parentNode.classList.contains("is-saving")) {
                    var presetInput = action.parentNode.querySelector("input");
                    if (presetInput.value.trim()) this.savePreset(presetInput.value);
                    else action.parentNode.classList.remove("is-saving");
                } else {
                    action.parentNode.classList.add("is-saving");
                    action.textContent = "Save preset";
                    action.parentNode.querySelector("input").focus();
                }
                break;
        }
    };

    ContextualWorkspaceSwitcher.prototype.handleKeydown = function (event) {
        if (event.key === "Escape") {
            event.preventDefault();
            this.close(true);
            return;
        }
        var handle = event.target.closest(".appHeader__order-handle");
        if (handle && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            this.moveDraftBy(handle.closest("[data-workspace]").dataset.workspace, event.key === "ArrowDown" ? 1 : -1);
        }
        if (event.target.matches("[data-workspace-search]") && event.key === "ArrowDown") {
            var first = this.panel.querySelector(".appHeader__workspace-destination");
            if (first) { event.preventDefault(); first.focus(); }
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            var destinations = Array.prototype.slice.call(this.panel.querySelectorAll(".appHeader__workspace-destination"));
            var index = destinations.indexOf(event.target);
            if (index >= 0) {
                event.preventDefault();
                destinations[Math.max(0, Math.min(destinations.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))].focus();
            }
        }
        if (event.target.matches("[data-save-preset-form] input") && event.key === "Enter") {
            event.preventDefault();
            this.savePreset(event.target.value);
        }
    };

    ContextualWorkspaceSwitcher.prototype.savePreset = function (name) {
        name = String(name || "").trim();
        if (!name) return;
        this.preferences.customPresets[name] = this.names().slice();
        this.preferences.preset = name;
        this.persist();
        this.render();
    };

    global.CinterContextualWorkspaceSwitcher = new ContextualWorkspaceSwitcher();
}(window));
