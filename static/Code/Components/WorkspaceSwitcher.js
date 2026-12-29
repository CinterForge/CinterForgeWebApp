// WorkspaceSwitcher.js
// Owns workspace-switcher DOM and interaction. Cinter remains the navigation authority.
(function (global) {
    "use strict";

    function WorkspaceSwitcher(cinter) {
        this.gCinter = cinter;
        this.container = null;
        this.viewport = null;
        this.track = null;
        this._state = "collapsed";
        this._initialized = false;
        this.visible = false;
    }

    WorkspaceSwitcher.prototype.Initialize = function () {
        if (this._initialized) return this;
        this._initialized = true;
        this.container = document.querySelector('[data-workspace-switcher]');
        if (this.container) {
            this.viewport = this.container.querySelector('.workspaceSwitcher__viewport');
            this.track = this.container.querySelector('.workspaceSwitcher__track');
            if (!this.viewport) {
                this.viewport = document.createElement('div');
                this.viewport.className = 'workspaceSwitcher__viewport';
                this.track = document.createElement('div');
                this.track.className = 'workspaceSwitcher__track';
                while (this.container.firstChild) this.track.appendChild(this.container.firstChild);
                this.viewport.appendChild(this.track);
                this.container.appendChild(this.viewport);
            }
            let preference;
            try { preference = global.localStorage.getItem("cinter.workspaceSwitcherMotion"); } catch (_) {}
            if (preference !== "animated" && preference !== "fixed") {
                preference = this.container.dataset.workspaceSwitcherMotion || "animated";
            }
            this.container.classList.toggle("is-native-navigation", global.CINTERFORGE_DESKTOP_HOST === true);
            this._applyMotion(preference !== "fixed");
            this.SetVisible(this._readVisiblePreference());
            this.container.addEventListener("pointerenter", this._expand.bind(this));
            this.container.addEventListener("pointerleave", function () {
                if (!this.container.classList.contains("is-touch-open")) this._collapse();
            }.bind(this));
            this.container.addEventListener("pointerout", function (event) {
                if (this.container.classList.contains("is-touch-open") ||
                    !this.container.classList.contains("is-expanded") ||
                    (event.relatedTarget && this.container.contains(event.relatedTarget))) return;
                this._collapse();
            }.bind(this));
            this.container.addEventListener("focusin", function () {
                if (!this.container.classList.contains("is-pointer-selection")) this._expand();
            }.bind(this));
            this.container.addEventListener("pointerdown", function (event) {
                if (!this.fixed && event.pointerType === "touch") {
                    this.container.classList.add("is-touch-open");
                    this._expand();
                }
            }.bind(this));
            this.container.addEventListener("focusout", function (event) {
                if (!this.container.contains(event.relatedTarget)) this._collapse();
            }.bind(this));
            this.viewport.addEventListener("wheel", this._handleWheel.bind(this), { passive: false });
            document.addEventListener("pointerdown", function (event) {
                if (this.container && this.container.classList.contains("is-touch-open") && !this.container.contains(event.target)) {
                    this._collapse();
                }
            }.bind(this));
            var initialWorkspace = this._currentWorkspace();
            if (initialWorkspace) this.SetActiveWorkspace(initialWorkspace);
        }
        return this;
    };

    WorkspaceSwitcher.prototype.SetMotion = function (animated) {
        if (!this.container) return;
        try { global.localStorage.setItem("cinter.workspaceSwitcherMotion", animated ? "animated" : "fixed"); } catch (_) {}
        this._applyMotion(animated);
    };

    WorkspaceSwitcher.prototype._readVisiblePreference = function () {
        try { return global.localStorage.getItem("cinter.deprecatedWorkspaceSwitcherVisible") === "true"; }
        catch (_) { return false; }
    };

    WorkspaceSwitcher.prototype.SetVisible = function (visible) {
        this.visible = Boolean(visible);
        try { global.localStorage.setItem("cinter.deprecatedWorkspaceSwitcherVisible", this.visible ? "true" : "false"); } catch (_) {}
        if (this.container) this.container.style.display = this.visible ? "" : "none";
        return this.visible;
    };

    // The preference is shared by the native host and the standalone WebApp.
    WorkspaceSwitcher.prototype._applyMotion = function (animated) {
        if (this._activeAnchorFrame) cancelAnimationFrame(this._activeAnchorFrame);
        this._activeAnchorFrame = null;
        this.fixed = !animated;
        this.container.classList.remove("is-touch-open", "is-closing");
        this.container.classList.toggle("is-fixed-navigation", this.fixed);
        this.container.classList.toggle("is-expanded", this.fixed);
        this.container.classList.toggle("is-collapsed", !this.fixed);
        this.container.style.removeProperty("width");
        this._state = this.fixed ? "expanded" : "collapsed";
        this._restoreCollapsedScrollPosition();
    };

    WorkspaceSwitcher.prototype._handleWheel = function (event) {
        if (!this.viewport || !this.container.classList.contains("is-expanded")) return;
        if (this._activeAnchorFrame) cancelAnimationFrame(this._activeAnchorFrame);
        this._activeAnchorFrame = null;
        var delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if (!delta || this.viewport.scrollWidth <= this.viewport.clientWidth) return;
        this.viewport.scrollLeft += delta;
        event.preventDefault();
    };

    WorkspaceSwitcher.prototype._expand = function () {
        if (!this.container || this.fixed) return;
        if (this._state === "opening" || this._state === "expanded" || this._state === "touch-open") return;
        this._state = this.container.classList.contains("is-touch-open") ? "touch-open" : "opening";
        var collapsedWidth = this.container.getBoundingClientRect().width;
        this.container.style.width = collapsedWidth + "px";
        void this.container.offsetWidth;
        this.container.classList.add("is-expanded");
        this.container.classList.remove("is-collapsed");
        this._setExpandedWidth();
        this.container.addEventListener("transitionend", function (event) {
            if (event.propertyName === "width" &&
                this.container.classList.contains("is-expanded") &&
                !this.container.classList.contains("is-touch-open") &&
                !this.container.matches(":hover")) {
                this._collapse();
            } else if (event.propertyName === "width" && this._state === "opening") {
                this._state = "expanded";
            }
        }.bind(this), { once: true });
        this._anchorActiveDuringExpansion();
    };

    WorkspaceSwitcher.prototype._anchorActiveDuringExpansion = function () {
        if (!this.container || this.fixed || !this.container.classList.contains("is-expanded")) return;
        var active = (this.track || this.container).querySelector("[data-workspace].is-active");
        if (!active) return;
        if (this._activeAnchorFrame) cancelAnimationFrame(this._activeAnchorFrame);
        var reduced = global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)").matches;
        var duration = reduced ? 0 : 400;
        var started = performance.now();
        var holdCenter = function () {
            if (!this.container || this.fixed || !this.container.classList.contains("is-expanded")) return;
            var target = active.offsetLeft - ((this.viewport.clientWidth - active.offsetWidth) / 2);
            this.viewport.scrollLeft = Math.max(0, Math.min(target, this.viewport.scrollWidth - this.viewport.clientWidth));
            if (performance.now() - started < duration) {
                this._activeAnchorFrame = requestAnimationFrame(holdCenter);
            } else {
                this._activeAnchorFrame = null;
            }
        }.bind(this);
        holdCenter();
    };

    WorkspaceSwitcher.prototype._collapse = function () {
        if (!this.container || this.fixed) return;
        if (this._state === "collapsed" || this._state === "closing") return;
        this._state = "closing";
        if (this._activeAnchorFrame) cancelAnimationFrame(this._activeAnchorFrame);
        this._activeAnchorFrame = null;
        this.container.classList.remove("is-expanded");
        this.container.classList.remove("is-touch-open");
        this.container.style.removeProperty("width");
        this.container.classList.remove("is-closing");
        this.container.classList.add("is-collapsed");
        this._state = "collapsed";
        this._restoreCollapsedScrollPosition();
    };

    WorkspaceSwitcher.prototype._restoreCollapsedScrollPosition = function () {
        if (!this.viewport) return;
        var active = (this.track || this.container).querySelector("[data-workspace].is-active");
        if (!active) return;

        // Expansion may have centered the active button by changing scrollLeft.
        // Recalculate from the viewport center after it narrows; retaining the
        // expanded offset can place the active button outside the compact pill.
        var restore = function () {
            if (!this.viewport) return;
            this.viewport.scrollLeft = 0;
        }.bind(this);
        restore();
        requestAnimationFrame(restore);
    };

    WorkspaceSwitcher.prototype._setExpandedWidth = function () {
        if (!this.container) return;
        var maxWidth = Math.max(120, window.innerWidth - 32);
        if (global.CINTERFORGE_DESKTOP_HOST === true) {
            // Profile and menu controls occupy the right-hand edge.
            maxWidth = Math.max(120, window.innerWidth - (window.innerWidth <= 600 ? 80 : 260));
        }
        this.container.style.width = maxWidth + "px";
    };

    WorkspaceSwitcher.prototype._setCollapsedWidth = function () {
        if (!this.container) return;
        var active = this.container.querySelector("[data-workspace].is-active");
        if (!active) return;
        // Compact sizing is intrinsic: CSS removes inactive controls from the
        // layout, allowing the shell to wrap the active control naturally.
    };

    WorkspaceSwitcher.prototype._style = function () {
        return (this.container && this.container.dataset && this.container.dataset.workspaceSwitcherStyle) || "resizing-icons";
    };

    WorkspaceSwitcher.prototype._currentWorkspace = function () {
        var cinter = this.gCinter || {};
        return cinter.gCurrentWorkspaceName || cinter.gCurrentWorkspace ||
            (cinter.gOriginalWorkspacesJSON && cinter.gOriginalWorkspacesJSON.current) || "";
    };

    WorkspaceSwitcher.prototype.EnsureControl = function (workspaceName, buttonID, iconPath, session) {
        if (!this.container || document.getElementById(buttonID)) return;

        var style = this._style();
        var displayName = session ? session.label : ({DS: "Design System", Universe: "UCReg", Publish: "CraftMaster"}[workspaceName] || workspaceName);
        var control;
        if (style === "button-group" || style === "label-group") {
            control = document.createElement("button");
            control.type = "button";
            control.className = "workspaceSwitcherButton";
            control.setAttribute("aria-pressed", "false");
            control.setAttribute("aria-label", displayName);
            control.title = displayName;
            control.setAttribute("data-workspace", workspaceName);

            if (style === "button-group") {
                var icon = document.createElement("img");
                icon.src = iconPath;
                icon.alt = displayName;
                icon.className = "workspaceSwitcherButton__icon";
                control.appendChild(icon);
            }

            var label = document.createElement("span");
            label.className = "workspaceSwitcherButton__label";
            label.textContent = displayName;
            if (!session && workspaceName === "Vault") {
                const value = document.querySelector("meta[name='cinter-vault-display']")?.content;
                if (value) { label.textContent += " " + value; control.setAttribute("aria-label", label.textContent); }
            }
            control.appendChild(label);
        } else {
            control = document.createElement("img");
            control.className = "workspaceBtn shadowfilter grow";
            control.alt = displayName;
            control.title = displayName;
            control.setAttribute("data-workspace", workspaceName);
            control.src = iconPath;
        }

        control.id = buttonID;
        control.name = workspaceName;
        var cinter = this.gCinter;
        var token = "workspace-switcher-" + workspaceName;
        var clearStatus = function (delay) {
            if (cinter && typeof cinter.UpdateStatusBar === "function") {
                cinter.UpdateStatusBar("", { mode: "hover", clear: true, clearDelayMs: delay, token: token });
            }
        };

        control.addEventListener("click", function () {
            clearStatus(0);
            if (global.SoundManagerInstance) global.SoundManagerInstance.play("workspace-select", { scope: "workspace-switcher", bus: "ui" });
            this.container.classList.add("is-pointer-selection");
            this._collapse();
            if (cinter && typeof cinter.WorkspaceButtonClicked === "function") cinter.WorkspaceButtonClicked(workspaceName);
            global.setTimeout(function () {
                if (this.container) this.container.classList.remove("is-pointer-selection");
            }.bind(this), 0);
        }.bind(this));
        control.addEventListener("mouseenter", function () {
            if (cinter && typeof cinter.UpdateStatusBar === "function") {
                cinter.UpdateStatusBar(workspaceName, { mode: "hover", state: "info", origin: "Cinter.WorkspaceSwitcher", token: token });
            }
            if (global.SoundManagerInstance) global.SoundManagerInstance.play("workspace-hover-in", { scope: "workspace-switcher", bus: "ui" });
        });
        control.addEventListener("mouseleave", function () {
            clearStatus(630);
            if (global.SoundManagerInstance) global.SoundManagerInstance.play("workspace-hover-out", { scope: "workspace-switcher", bus: "ui" });
        });
        control.addEventListener("blur", function () { clearStatus(0); });
        control.addEventListener("pointercancel", function () { clearStatus(0); });
        (this.track || this.container).appendChild(control);
        if (session) {
            const close = document.createElement("button");
            close.type = "button";
            close.className = "workspaceSwitcherButton native-session-close";
            close.dataset.sessionClose = workspaceName;
            close.textContent = "×";
            close.title = "Close " + displayName;
            close.setAttribute("aria-label", close.title);
            close.addEventListener("click", event => {
                event.stopPropagation();
                session.close().catch(error => console.error("Session close failed", error));
            });
            (this.track || this.container).appendChild(close);
        }
        if (String(this._currentWorkspace()) === String(workspaceName)) {
            this.SetActiveWorkspace(workspaceName);
        }
    };

    WorkspaceSwitcher.prototype.RemoveSession = function (name) {
        if (!this.track) return;
        for (const control of this.track.children) {
            if (control.dataset.workspace === name || control.dataset.sessionClose === name) {
                control.remove();
                return this.RemoveSession(name);
            }
        }
    };

    WorkspaceSwitcher.prototype.SetActiveWorkspace = function (workspaceName) {
        if (!this.container) return;
        var previousWorkspace = this.container.getAttribute("data-current-workspace");
        if (previousWorkspace && previousWorkspace !== workspaceName) this.container.classList.remove(previousWorkspace);
        this.container.setAttribute("data-current-workspace", workspaceName);
        this.container.classList.add(workspaceName);
        this.container.classList.add("has-active-workspace");
        var items = (this.track || this.container).querySelectorAll("[data-workspace]");
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            var active = item.getAttribute("data-workspace") === workspaceName;
            item.classList.toggle("is-active", active);
            if (item.tagName === "BUTTON") item.setAttribute("aria-pressed", active ? "true" : "false");
        }
        if (!this.container.classList.contains("is-expanded")) this._setCollapsedWidth();
        if (this.container.classList.contains("is-expanded")) this._anchorActiveDuringExpansion();
    };

    WorkspaceSwitcher.prototype.HandleEvent = function (cinter, event) {
        if (event && event.type === "workspace-changed") this.SetActiveWorkspace(event.workspaceName);
    };

    global.WorkspaceSwitcher = WorkspaceSwitcher;
}(window));
