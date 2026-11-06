/* PanelRenderer.js
  Minimal schema renderer for CinterUI-style sections/controls.

  - Renders ONLY into the host you provide
  - Binds to a values object BY REFERENCE
  - Supports readOnly + display fields
  - Supports select options via resolveSelectOptions(source, ctrl, values, schema)
  - onChange fires on edits; onAction fires on button clicks

  Expected schema:
    {
      cinterui: {
        panel: { sections: [ { title, open, hidden, controls:[...] } ] },
        sources: { ... } // optional
      }
    }
*/

(function (global) {
    "use strict";

    function PanelRenderer(opts) {
        opts = opts || {};
        this.host = opts.hostElement || (opts.hostId ? document.getElementById(opts.hostId) : null) || null;
        this.values = opts.values || {};
        this.schema = opts.schema || { cinterui: { panel: { sections: [] }, sources: {} } };
        this.workspace = opts.workspace || "global";
        this.component = opts.component || "panel";

        this.onChange = (typeof opts.onChange === "function") ? opts.onChange : null;
        this.onAction = (typeof opts.onAction === "function") ? opts.onAction : null;

        this.resolveSelectOptions = (typeof opts.resolveSelectOptions === "function") ? opts.resolveSelectOptions : null;
    }

    PanelRenderer.prototype.setHost = function (hostElementOrId) {
        if (!hostElementOrId) return;
        this.host = (typeof hostElementOrId === "string") ? document.getElementById(hostElementOrId) : hostElementOrId;
    };

    PanelRenderer.prototype.setValues = function (valuesObj) {
        this.values = valuesObj || {};
    };

    PanelRenderer.prototype.setSchema = function (schemaObj) {
        this.schema = schemaObj || { cinterui: { panel: { sections: [] }, sources: {} } };
    };

    PanelRenderer.prototype.hydrateDefaults = function (schemaObj) {
        var schema = schemaObj || this.schema || {};
        var panel = ((schema.cinterui || {}).panel || {});
        var sections = Array.isArray(panel.sections) ? panel.sections : [];
        var reverseSections = panel.reverseSections === true;
        var sectionStart = reverseSections ? sections.length - 1 : 0;
        var sectionEnd = reverseSections ? -1 : sections.length;
        var sectionStep = reverseSections ? -1 : 1;

        for (var s = sectionStart; s !== sectionEnd; s += sectionStep) {
            var ctrls = (sections[s] && Array.isArray(sections[s].controls)) ? sections[s].controls : [];
            for (var i = 0; i < ctrls.length; i++) {
                var c = ctrls[i];
                if (!c || !c.id) continue;
                if (this.values[c.id] === undefined && c["default"] !== undefined) {
                    this.values[c.id] = c["default"];
                }
            }
        }
    };

    PanelRenderer.prototype.render = function (schemaObj) {
        if (schemaObj) this.schema = schemaObj;
        if (!this.host) return;

        // Clear ONLY our host
        this.host.innerHTML = "";

        var schema = this.schema || {};
        var panel = ((schema.cinterui || {}).panel || {});
        var sections = Array.isArray(panel.sections) ? panel.sections : [];
        var reverseSections = panel.reverseSections === true;
        var sectionStart = reverseSections ? sections.length - 1 : 0;
        var sectionEnd = reverseSections ? -1 : sections.length;
        var sectionStep = reverseSections ? -1 : 1;

        for (var i = sectionStart; i !== sectionEnd; i += sectionStep) {
            var sec = sections[i] || {};
            if (sec.hidden) continue;
            this.host.appendChild(this._renderSection(sec, i));
        }
    };

    PanelRenderer.prototype._slug = function (value) {
        return String(value || "")
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "");
    };

    PanelRenderer.prototype._renderSection = function (section, index) {
        var details = document.createElement("details");
        var base = this._slug(section.id || section.key || section.name || section.title || ("section-" + (index + 1)));
        if (!base) base = "section-" + (index + 1);
        var sectionId = this.workspace + "-" + this.component + "-" + base;

        details.id = sectionId;
        details.name = sectionId;
        details.setAttribute("data-component", this.component);
        details.setAttribute("data-workspace", this.workspace);
        details.setAttribute("data-panel", "");
        details.open = (section.open === true);

        var summary = document.createElement("summary");
        summary.setAttribute("data-panel-summary", "");
        summary.textContent = section.title || "Section";

        var content = document.createElement("div");
        content.setAttribute("data-panel-content", "");
        content.setAttribute("data-panel-controls", "");

        var schemaPanel = (((this.schema || {}).cinterui || {}).panel || {});
        /*
        Display order is now schema/plugin-controlled.

        PanelRenderer owns the mechanics, but it does not guess that controls
        should be flipped.  Forge/plugin host config writes
        cinterui.panel.reverseControls when a workspace wants PSD bottom-to-top
        traversal displayed as top-to-bottom UI.

        Supported controls:
          - section.reverseControls === true/false
          - cinterui.panel.reverseControls === true/false
          - preserveControlOrder remains as a compatibility no-op unless no
            explicit reverse flag is present.
        */
        var preserveControlOrder = (section.preserveControlOrder === true || schemaPanel.preserveControlOrder === true);
        var explicitReverse = (section.reverseControls === true || schemaPanel.reverseControls === true);
        var explicitForward = (section.reverseControls === false || schemaPanel.reverseControls === false || preserveControlOrder === true);
        var reverseControls = explicitReverse && !explicitForward;
        var ctrls = Array.isArray(section.controls) ? section.controls : [];
        var controlStart = reverseControls ? ctrls.length - 1 : 0;
        var controlEnd = reverseControls ? -1 : ctrls.length;
        var controlStep = reverseControls ? -1 : 1;

        if (schemaPanel.debugOrder === true || section.debugOrder === true) {
            try {
                console.log("[PanelRenderer] control order", {
                    workspace: this.workspace,
                    section: section.title || section.id || section.name || "",
                    reverseControls: reverseControls,
                    preserveControlOrder: preserveControlOrder,
                    explicitReverse: explicitReverse,
                    explicitForward: explicitForward,
                    controls: ctrls.map(function (c) { return c && (c.id || c.label || c.name || c.type) || ""; })
                });
            } catch (_) { }
        }

        for (var i = controlStart; i !== controlEnd; i += controlStep) {
            var ctrl = ctrls[i] || {};
            if (ctrl.hidden) continue;
            content.appendChild(this._renderControl(ctrl));
        }

        details.appendChild(summary);
        details.appendChild(content);
        return details;
    };

    PanelRenderer.prototype._renderControl = function (ctrl) {
        var wrap = document.createElement("div");
        wrap.className = "form-group";

        var type = String(ctrl.type || "text").toLowerCase();
        var id = String(ctrl.id || ("ctrl_" + Math.random().toString(16).slice(2)));
        var labelText = ctrl.label || id;
        wrap.setAttribute("data-control-id", id);

        // Label (always, including display)
        var label = document.createElement("label");
        label.htmlFor = id;
        label.textContent = labelText;
        wrap.appendChild(label);

        var hasValue = (this.values[id] !== undefined);
        var value = hasValue ? this.values[id] : (ctrl.value !== undefined ? ctrl.value : ctrl["default"]);

        // DISPLAY / READONLY (no change events)
        if (ctrl.readOnly === true || type === "display") {
            var box = document.createElement("div");
            box.className = "cinter-display";
            box.id = id;
            box.setAttribute("data-display", "true");
            box.setAttribute("data-control-id", id);
            if (ctrl.bind) box.setAttribute("data-bind", String(ctrl.bind));
            box.textContent = (value === undefined || value === null || value === "") ? "—" : String(value);
            wrap.appendChild(box);
            return wrap;
        }

        // Editable controls
        if (type === "text") {
            var t = document.createElement("input");
            t.type = "text";
            t.id = id; t.name = id;
            t.value = (value === undefined || value === null) ? "" : String(value);
            if (ctrl.placeholder) t.placeholder = ctrl.placeholder;
            this._wire(t, ctrl);
            wrap.appendChild(t);
            return wrap;
        }

        if (type === "number") {
            var n = document.createElement("input");
            n.type = "number";
            n.id = id; n.name = id;
            if (Array.isArray(ctrl.range)) {
                if (ctrl.range[0] !== undefined) n.min = String(ctrl.range[0]);
                if (ctrl.range[1] !== undefined) n.max = String(ctrl.range[1]);
                if (ctrl.range[2] !== undefined) n.step = String(ctrl.range[2]);
            }
            n.value = (value === undefined || value === null) ? "" : String(value);
            this._wire(n, ctrl);
            wrap.appendChild(n);
            return wrap;
        }

        if (type === "range") {
            var r = document.createElement("input");
            r.type = "range";
            r.id = id; r.name = id;

            var min = 0, max = 1, step = 0.01;
            if (Array.isArray(ctrl.range)) {
                if (ctrl.range[0] !== undefined) min = ctrl.range[0];
                if (ctrl.range[1] !== undefined) max = ctrl.range[1];
                if (ctrl.range[2] !== undefined) step = ctrl.range[2];
            }

            r.min = String(min);
            r.max = String(max);
            r.step = String(step);
            r.value = String((value === undefined || value === null || value === "") ? min : value);

            var out = document.createElement("input");
            out.type = "number";
            out.className = "output-value";
            out.id = id + "-value";
            out.name = id + "-value";
            out.min = String(min);
            out.max = String(max);
            out.step = String(step);
            out.value = r.value;

            var self = this;

            function commitRangeValue(v, sourceEl) {
                if (v === undefined || v === null || v === "") v = min;

                var n = Number(v);
                if (isFinite(n)) {
                    if (n < Number(min)) n = Number(min);
                    if (n > Number(max)) n = Number(max);
                    v = String(n);
                } else {
                    v = String(v);
                }

                r.value = v;
                out.value = v;
                self.values[id] = v;

                if (self.onChange) {
                    self.onChange({
                        id: id,
                        value: v,
                        ctrl: ctrl,
                        element: sourceEl || r,
                        values: self.values
                    });
                }
            }

            function syncRangeDisplayFromSlider() {
                out.value = r.value;
            }

            function syncSliderDisplayFromNumber() {
                r.value = out.value;
            }

            r.addEventListener("input", syncRangeDisplayFromSlider);
            r.addEventListener("change", function () {
                commitRangeValue(r.value, r);
            });
            r.addEventListener("blur", function () {
                commitRangeValue(r.value, r);
            });

            out.addEventListener("input", syncSliderDisplayFromNumber);
            out.addEventListener("change", function () {
                commitRangeValue(out.value, out);
            });
            out.addEventListener("blur", function () {
                commitRangeValue(out.value, out);
            });

            wrap.appendChild(r);
            wrap.appendChild(out);
            return wrap;
        }

        if (this._isPopoverSelectControl(ctrl)) {
            wrap.className += " form-group--popover-dropdown";
            wrap.setAttribute("data-control-type", "popover-select");
            wrap.appendChild(this._renderPopoverSelect(ctrl, id, value));
            return wrap;
        }

        if (type === "select") {
            var sel = document.createElement("select");
            sel.className = "style-select";
            sel.id = id; sel.name = id;
            if (ctrl.source) {
                sel.setAttribute("data-source", String(ctrl.source));
                sel.setAttribute("data-cinterui-source", String(ctrl.source));
            }

            var options = this._getSelectOptions(ctrl);
            for (var si = 0; si < options.length; si++) {
                var o = options[si] || {};
                var opt = document.createElement("option");
                opt.value = (o.value === undefined || o.value === null) ? "" : String(o.value);
                opt.textContent = (o.label === undefined || o.label === null) ? String(opt.value) : String(o.label);
                this._setOptionMetadata(opt, o);
                sel.appendChild(opt);
            }

            sel.value = (value === undefined || value === null) ? "" : String(value);
            this._wire(sel, ctrl);
            wrap.appendChild(sel);
            return wrap;
        }

        if (type === "search") {
            return this._renderSearchControl(ctrl, id, value, wrap);
        }

        if (type === "checkbox") {
            var cb = document.createElement("input");
            cb.type = "checkbox";
            cb.id = id; cb.name = id;
            cb.checked = (value === true || value === "1" || value === 1);
            this._wire(cb, ctrl);
            wrap.appendChild(cb);
            return wrap;
        }

        if (type === "file") {
            var f = document.createElement("input");
            f.type = "file";
            f.id = id; f.name = id;
            if (ctrl.accept) f.accept = ctrl.accept;
            this._wire(f, ctrl);
            wrap.appendChild(f);
            return wrap;
        }

        if (type === "textarea") {
            var ta = document.createElement("textarea");
            ta.id = id; ta.name = id;
            ta.rows = (ctrl.rows !== undefined) ? Number(ctrl.rows) : 6;
            ta.value = (value === undefined || value === null) ? "" : String(value);
            if (ctrl.placeholder) ta.placeholder = ctrl.placeholder;
            this._wire(ta, ctrl);
            wrap.appendChild(ta);
            return wrap;
        }

        if (type === "button") {
            var btn = document.createElement("button");
            btn.type = "button";
            btn.id = id;
            btn.textContent = ctrl.label || "Button";
            var self = this;
            btn.addEventListener("click", function () {
                if (self.onAction) self.onAction({ id: id, ctrl: ctrl, values: self.values, element: btn });
            });
            wrap.appendChild(btn);
            return wrap;
        }

        // fallback
        var fb = document.createElement("input");
        fb.type = "text";
        fb.id = id; fb.name = id;
        fb.value = (value === undefined || value === null) ? "" : String(value);
        this._wire(fb, ctrl);
        wrap.appendChild(fb);
        return wrap;
    };


    PanelRenderer.prototype._renderSearchControl = function (ctrl, id, value, wrap) {
        wrap = wrap || document.createElement("div");
        wrap.className += " form-group--search-control";
        wrap.setAttribute("data-control-type", "search");

        var row = document.createElement("div");
        row.className = "cinter-search-control";
        row.setAttribute("data-search-control", "true");
        row.style.display = "flex";
        row.style.alignItems = "center";
        row.style.gap = "8px";
        row.style.width = "100%";

        var input = document.createElement("input");
        input.type = "text";
        input.id = id;
        input.name = id;
        input.value = (value === undefined || value === null) ? "" : String(value);
        input.placeholder = ctrl.placeholder || ctrl.searchPlaceholder || "Search";
        input.setAttribute("data-role", "search-input");
        input.style.flex = "1 1 auto";
        input.style.minWidth = "0";
        input.style.width = "100%";
        if (ctrl.source) {
            input.setAttribute("data-search-source", String(ctrl.source));
            input.setAttribute("data-source", String(ctrl.source));
            input.setAttribute("data-cinterui-source", String(ctrl.source));
        }
        this._wire(input, ctrl);

        var button = document.createElement("button");
        button.type = "button";
        button.id = id + "_button";
        button.textContent = ctrl.buttonLabel || ctrl.buttonText || "Search";
        button.setAttribute("data-role", "search-button");
        button.style.flex = "0 0 auto";
        button.style.marginLeft = "auto";
        if (ctrl.source) button.setAttribute("data-search-source", String(ctrl.source));

        var self = this;
        button.addEventListener("click", function () {
            self.values[id] = input.value;
            if (self.onAction) {
                self.onAction({
                    id: id,
                    value: input.value,
                    ctrl: ctrl,
                    element: button,
                    inputElement: input,
                    values: self.values,
                    action: "search"
                });
            }
        });

        row.appendChild(input);
        row.appendChild(button);
        wrap.appendChild(row);
        return wrap;
    };

    PanelRenderer.prototype._isPopoverSelectControl = function (ctrl) {
        if (!ctrl) return false;

        var type = String(ctrl.type || "").toLowerCase();
        var source = String(ctrl.source || "").trim();
        var variant = String(ctrl.variant || ctrl.view || ctrl.presentation || ctrl.component || "").toLowerCase();
        var style = String(ctrl.style || ctrl.ui || "").toLowerCase();

        /*
        Exact PSD/JSON picker contract.

        These are not fallbacks and they are not aliases. The PSD generator may
        emit either the custom type form or the normalized select+source form:

          { id: "skin",      type: "select", source: "skin_picker" }
          { id: "world",     type: "select", source: "world_picker" }
          { id: "dimension", type: "select", source: "dimension_picker" }

        If Kevin changes those names in the PSD/JSON, this should fail visibly
        instead of guessing.
        */
        if (type === "select:skin_picker" || type === "select:world_picker" || type === "select:dimension_picker") return true;
        if (type === "select" && (source === "skin_picker" || source === "world_picker" || source === "dimension_picker")) return true;

        return type === "combo"
            || type === "image-combo"
            || type === "popover-dropdown"
            || type === "dropdown"
            || type === "menu"
            || (type.indexOf("select:") === 0 && (variant === "popover" || variant === "dropdown" || variant === "menu" || variant === "combo"))
            || (type === "select" && (variant === "popover" || variant === "dropdown" || variant === "menu" || variant === "combo"))
            || style === "popover"
            || style === "combo";
    };

    PanelRenderer.prototype._renderPopoverSelect = function (ctrl, id, value) {
        var host = document.createElement("div");
        host.className = "cinter-popover-dropdown cinter-popover-dropdown--rich";
        host.setAttribute("data-popover", "dropdown");
        host.setAttribute("data-variant", ctrl.menuVariant || ctrl.variant || "select");
        host.setAttribute("data-density", ctrl.density || "default");
        host.setAttribute("data-close-on-select", ctrl.closeOnSelect === false ? "false" : "true");
        host.setAttribute("data-popover-side", ctrl.side || "bottom");
        host.setAttribute("data-popover-align", ctrl.align || "start");

        var self = this;

        var input = document.createElement("input");
        input.type = "hidden";
        input.id = id;
        input.name = id;
        input.setAttribute("data-role", "input");
        input.value = (value === undefined || value === null) ? "" : String(value);
        this._wire(input, ctrl);
        host.appendChild(input);

        var options = this._getSelectOptions(ctrl);
        var selectedOption = null;
        var previewOnlySelect = (ctrl.commitValue === false || ctrl.previewOnly === true || ctrl.readOnlyPreview === true);
        for (var i = 0; i < options.length; i++) {
            var candidate = options[i] || {};
            if (String(candidate.value || "") === String(input.value || "")) {
                selectedOption = candidate;
                break;
            }
        }

        /*
        Read-only/preview selectors are used by Collection Pack cards to show
        Pack contents under a display field such as "Contains 7 Cards".  Do
        not silently choose the first child card as the selected value: doing so
        makes the Card Count row read like "Card Count: CinterAI" and can
        write that child-card path back into card metadata.  Editable selectors
        keep the old first-option default behavior.
        */
        if (!selectedOption && options.length && !previewOnlySelect) selectedOption = options[0];
        if (!input.value && selectedOption && selectedOption.value !== undefined && selectedOption.value !== null && !previewOnlySelect) {
            input.value = String(selectedOption.value);
            this.values[id] = input.value;
        }

        var popoverId = this.workspace + "-" + this.component + "-" + this._slug(id) + "-panel";
        host.setAttribute("data-popover-id", popoverId);

        function getThumb(opt) {
            if (!opt) return "";
            return String(opt.thumbnail || opt.thumb || opt.image || opt.image_src || opt.src || opt.card_url || opt.card_ref || opt.card || opt.icon || opt.leadingImage || "");
        }

        function appendLeading(parent, opt) {
            var thumb = getThumb(opt);
            var leadingText = opt && (opt.leading || opt.initials || opt.badge);
            if (!thumb && !leadingText) return;

            var leading = document.createElement("span");
            leading.setAttribute("data-slot", "leading");

            if (thumb) {
                var img = document.createElement("img");
                img.src = thumb;
                img.alt = "";
                img.loading = "lazy";
                img.onerror = function () { try { this.classList.add("is-missing"); } catch (_) { } };
                img.setAttribute("data-role", "thumb");
                leading.appendChild(img);
            } else {
                var fallback = document.createElement("span");
                fallback.setAttribute("data-role", "thumb");
                fallback.textContent = String(leadingText || "");
                leading.appendChild(fallback);
            }

            parent.appendChild(leading);
        }

        function getIndicatorStatus(status) {
            var s = String(status || "missing").trim().toLowerCase();
            if (s === "up to date" || s === "up-to-date" || s === "uptodate") return "up_to_date";
            if (s === "up_to_date") return "up_to_date";
            if (s === "dirty") return "dirty";
            return "missing";
        }

        function buildIndicator(indicatorData) {
            indicatorData = indicatorData || {};

            var colorKey = String(indicatorData.colorKey || indicatorData.dimension || "overworld").trim().toLowerCase();
            var status = getIndicatorStatus(indicatorData.status || "missing");
            var label = String(indicatorData.label || indicatorData.dimension || colorKey || "");

            var indicator = document.createElement("span");

            /*
            Use CraftMaster-specific attributes/classes here instead of the generic
            popover data-role/data-slot indicator names.  The shared popover CSS also
            styles generic indicators, and that can turn these into corner badges.
            These dots are plain collection-view accessories: compact, round,
            and visually independent from the thumbnail.
            */
            indicator.className = "craftmaster-dimension-state craftmaster-dimension-state--" + colorKey + " craftmaster-dimension-state--" + status;
            indicator.setAttribute("data-craftmaster-dimension-state", status);
            indicator.setAttribute("data-craftmaster-dimension", colorKey);
            indicator.title = label + " — " + (status === "up_to_date" ? "Up to date" : (status === "dirty" ? "Dirty" : "Missing"));
            return indicator;
        }

        function appendIndicators(parent, opt) {
            var indicators = opt && Array.isArray(opt.indicators) ? opt.indicators.slice() : [];

            /*
            Reinforced CraftMaster cell pattern:
            - world rows show three compact dimension indicators as a right accessory
            - dimension rows show one compact indicator in the same right accessory column
            - indicator order is spatial and stable: End / Overworld / Nether
            - missing = dimmed ring, dirty = bright ring, up_to_date = filled dot
            */
            if (!indicators.length && opt && (opt.status || opt.colorKey)) {
                indicators.push({
                    dimension: opt.dimension || opt.label || opt.value || opt.colorKey,
                    label: opt.label || opt.dimension || opt.value || opt.colorKey,
                    status: opt.status || "missing",
                    colorKey: opt.colorKey || opt.dimension || opt.value
                });
            }

            if (!indicators.length) return;

            var order = { end: 0, overworld: 1, nether: 2 };
            indicators.sort(function (a, b) {
                var ak = String((a && (a.colorKey || a.dimension)) || "").trim().toLowerCase();
                var bk = String((b && (b.colorKey || b.dimension)) || "").trim().toLowerCase();
                var ai = order.hasOwnProperty(ak) ? order[ak] : 99;
                var bi = order.hasOwnProperty(bk) ? order[bk] : 99;
                return ai - bi;
            });

            var wrap = document.createElement("span");
            wrap.className = "craftmaster-dimension-state-strip";
            wrap.setAttribute("data-craftmaster-indicators", "true");

            if (indicators.length > 1) {
                wrap.setAttribute("data-craftmaster-indicator-layout", "stack");
            } else {
                wrap.setAttribute("data-craftmaster-indicator-layout", "single");
            }

            for (var ii = 0; ii < indicators.length; ii++) {
                wrap.appendChild(buildIndicator(indicators[ii] || {}));
            }
            parent.appendChild(wrap);
        }

        function makeTextStack(opt, forTrigger) {
            var center = document.createElement("span");
            center.setAttribute("data-slot", "center");

            var title = document.createElement("span");
            title.setAttribute("data-slot", forTrigger ? "label-primary" : "title");
            title.textContent = opt
                ? String(opt.label || opt.title || opt.value || "")
                : String(ctrl.placeholder || ctrl.label || "Select");
            center.appendChild(title);

            var infoText = opt && (opt.info || opt.meta || opt.desc || opt.eyebrow);
            if (infoText) {
                var info = document.createElement("span");
                info.setAttribute("data-slot", forTrigger ? "label-meta" : "info");
                info.textContent = String(infoText);
                center.appendChild(info);
            }

            return center;
        }

        function setTriggerLabel(opt) {
            /*
            Keep the selected readout structurally identical to the popup rows.
            The shared dropdown CSS is written around direct [data-slot="leading"]
            and [data-slot="center"] children on the row.  Wrapping those in an
            extra [data-slot="label"] span makes the selected cell collapse to
            the thumbnail in Forge's right panel.
            */
            if (!trigger) return;
            trigger.innerHTML = "";
            appendLeading(trigger, opt || {});
            trigger.appendChild(makeTextStack(opt, true));
            appendIndicators(trigger, opt || {});
        }

        var trigger = document.createElement("button");
        trigger.type = "button";
        trigger.setAttribute("data-role", "trigger");
        trigger.setAttribute("data-layout", selectedOption && selectedOption.layout ? selectedOption.layout : (getThumb(selectedOption) || (selectedOption && (selectedOption.info || selectedOption.meta || selectedOption.indicators || selectedOption.status || selectedOption.colorKey)) ? "entity" : "option"));
        trigger.setAttribute("aria-haspopup", "listbox");
        trigger.setAttribute("aria-expanded", "false");
        trigger.setAttribute("popovertarget", popoverId);
        trigger.setAttribute("popovertargetaction", "toggle");
        if (selectedOption && selectedOption.kind) trigger.setAttribute("data-kind", String(selectedOption.kind));
        if (selectedOption && selectedOption.status) trigger.setAttribute("data-status", String(selectedOption.status));
        if (selectedOption && selectedOption.colorKey) trigger.setAttribute("data-color-key", String(selectedOption.colorKey));
        if (ctrl.triggerStyle) trigger.setAttribute("data-trigger", ctrl.triggerStyle);
        setTriggerLabel(selectedOption);

        host.appendChild(trigger);

        var caption = null;
        var displayValue = (ctrl.displayValue !== undefined && ctrl.displayValue !== null) ? String(ctrl.displayValue) : "";
        if (displayValue) {
            caption = document.createElement("div");
            caption.className = "cinter-popover-dropdown__caption";
            caption.setAttribute("data-role", "combo-caption");
            caption.textContent = displayValue;
            host.appendChild(caption);
        }

        var previewImage = null;
        if (ctrl.previewImage === true || ctrl.imagePreview === true || String(ctrl.type || "").toLowerCase() === "image-combo") {
            previewImage = document.createElement("img");
            previewImage.className = "cinter-popover-dropdown__preview-image";
            previewImage.setAttribute("data-role", "combo-preview-image");
            previewImage.alt = "";
            previewImage.loading = "lazy";
            previewImage.style.width = "100%";
            previewImage.style.maxHeight = String(ctrl.previewMaxHeight || "220px");
            previewImage.style.objectFit = "contain";
            previewImage.style.marginTop = "8px";
            previewImage.style.borderRadius = "8px";
            previewImage.style.background = "rgba(0,0,0,0.22)";
            previewImage.onerror = function () { try { this.classList.add("is-missing"); } catch (_) { } };
            var initialThumb = getThumb(selectedOption);
            if (initialThumb) previewImage.src = initialThumb;
            host.appendChild(previewImage);
        }

        var panel = document.createElement("div");
        panel.id = popoverId;
        panel.setAttribute("popover", "auto");
        panel.setAttribute("data-role", "panel");
        panel.setAttribute("role", "listbox");

        var surface = document.createElement("div");
        surface.setAttribute("data-role", "surface");

        var list = document.createElement("ul");
        list.setAttribute("data-role", "list");
        list.setAttribute("role", "listbox");

        function selectOption(optionData, optionEl) {
            var newValue = (optionData.value === undefined || optionData.value === null) ? "" : String(optionData.value);
            var shouldCommitValue = !(ctrl.commitValue === false || ctrl.previewOnly === true || ctrl.readOnlyPreview === true);
            if (shouldCommitValue) {
                input.value = newValue;
                self.values[id] = newValue;
            } else {
                input.setAttribute("data-selected-value", newValue);
                input.setAttribute("data-selected-label", String(optionData.label || optionData.title || newValue || ""));
            }
            trigger.setAttribute("data-layout", optionData && optionData.layout ? optionData.layout : (getThumb(optionData) || (optionData && (optionData.info || optionData.meta || optionData.indicators || optionData.status || optionData.colorKey)) ? "entity" : "option"));
            if (optionData && optionData.kind) trigger.setAttribute("data-kind", String(optionData.kind));
            else trigger.removeAttribute("data-kind");
            if (optionData && optionData.status) trigger.setAttribute("data-status", String(optionData.status));
            else trigger.removeAttribute("data-status");
            if (optionData && optionData.colorKey) trigger.setAttribute("data-color-key", String(optionData.colorKey));
            else trigger.removeAttribute("data-color-key");
            setTriggerLabel(optionData);
            if (previewImage) {
                var nextThumb = getThumb(optionData);
                if (nextThumb) {
                    previewImage.src = nextThumb;
                    previewImage.alt = String(optionData.label || optionData.title || optionData.value || "");
                }
            }

            var optionButtons = list.querySelectorAll("[data-role='option']");
            for (var oi = 0; oi < optionButtons.length; oi++) {
                optionButtons[oi].setAttribute("aria-selected", optionButtons[oi] === optionEl ? "true" : "false");
            }

            var shouldNotifyChange = shouldCommitValue || ctrl.notifyPreviewChange === true || ctrl.onPreviewSelect === true;
            if (shouldNotifyChange && self.onChange) {
                self.onChange({
                    id: id,
                    value: newValue,
                    ctrl: ctrl,
                    element: input,
                    option: optionData,
                    optionElement: optionEl,
                    values: self.values
                });
            }

            if (host.getAttribute("data-close-on-select") !== "false" && panel.hidePopover) {
                try { panel.hidePopover(); } catch (_) { }
            }
        }

        for (var oi = 0; oi < options.length; oi++) {
            var optionData = options[oi] || {};
            var item = document.createElement("li");
            item.setAttribute("data-role", "item");

            var option = document.createElement("button");
            option.type = "button";
            option.setAttribute("data-role", "option");
            option.setAttribute("data-layout", optionData.layout || (getThumb(optionData) || optionData.info || optionData.meta || optionData.indicators || optionData.status || optionData.colorKey ? "entity" : (host.getAttribute("data-variant") === "menu" ? "menu" : "option")));
            option.setAttribute("role", host.getAttribute("data-variant") === "menu" ? "menuitem" : "option");
            option.setAttribute("data-value", (optionData.value === undefined || optionData.value === null) ? "" : String(optionData.value));
            option.setAttribute("aria-selected", String(optionData.value || "") === String(input.value || "") ? "true" : "false");
            if (optionData.wrap === true) option.setAttribute("data-wrap", "true");
            if (optionData.kind) option.setAttribute("data-kind", String(optionData.kind));
            if (optionData.status) option.setAttribute("data-status", String(optionData.status));
            if (optionData.colorKey) option.setAttribute("data-color-key", String(optionData.colorKey));
            this._setOptionMetadata(option, optionData);

            appendLeading(option, optionData);
            option.appendChild(makeTextStack(optionData, false));
            appendIndicators(option, optionData);

            (function (optionInfo, optionButton) {
                optionButton.addEventListener("click", function (event) {
                    event.preventDefault();
                    event.stopPropagation();
                    selectOption(optionInfo, optionButton);
                });
            })(optionData, option);

            item.appendChild(option);
            list.appendChild(item);
        }

        surface.appendChild(list);
        panel.appendChild(surface);
        host.appendChild(panel);

        if (typeof window !== "undefined" && window.CinterPopoverDropdown && window.CinterPopoverDropdown.refresh) {
            setTimeout(function () {
                try { window.CinterPopoverDropdown.refresh(host); } catch (_) { }
            }, 0);
        }

        return host;
    };

    PanelRenderer.prototype._normalizeSelectOptions = function (options) {
        if (!Array.isArray(options)) return [];
        var normalized = [];
        for (var i = 0; i < options.length; i++) {
            var item = options[i];

            // CinterUI sources are allowed to be simple strings.  Keep that path
            // working for registry/Universe/Identifire sources instead of
            // treating the string like an object with missing value/label fields.
            if (item === undefined || item === null) continue;
            if (typeof item !== "object") {
                var text = String(item);
                normalized.push({ value: text, label: text });
                continue;
            }

            var value = (item.value === undefined || item.value === null)
                ? ((item.label === undefined || item.label === null) ? "" : String(item.label))
                : String(item.value);
            var label = (item.label === undefined || item.label === null) ? value : String(item.label);
            var copy = Object.assign({}, item, { value: value, label: label });
            normalized.push(copy);
        }
        return normalized;
    };

    PanelRenderer.prototype._getSelectOptions = function (ctrl) {
        if (Array.isArray(ctrl.options)) return this._normalizeSelectOptions(ctrl.options);

        var source = ctrl.source;
        if (!source) return [];

        if (this.resolveSelectOptions) {
            var resolved = this.resolveSelectOptions(source, ctrl, this.values, this.schema);
            if (Array.isArray(resolved)) return this._normalizeSelectOptions(resolved);
        }

        var s = (((this.schema || {}).cinterui || {}).sources || {})[source];
        return Array.isArray(s) ? this._normalizeSelectOptions(s) : [];
    };

    PanelRenderer.prototype._setOptionMetadata = function (optionElement, optionData) {
        if (!optionElement || !optionData || typeof optionData !== "object") return;

        var keys = Object.keys(optionData);
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            if (key === "value" || key === "label") continue;

            var value = optionData[key];
            if (value === undefined || value === null) continue;

            if (typeof value === "object") {
                try { value = JSON.stringify(value); } catch (_) { continue; }
            }

            if (key === "title") {
                optionElement.title = String(value);
                continue;
            }

            if (key === "disabled") {
                optionElement.disabled = !!value;
                continue;
            }

            var datasetKey = String(key)
                .replace(/[^a-zA-Z0-9]+([a-zA-Z0-9])/g, function (_, c) { return c ? c.toUpperCase() : ""; })
                .replace(/^[A-Z]/, function (c) { return c.toLowerCase(); });

            try {
                optionElement.dataset[datasetKey] = String(value);
            } catch (_) {
                optionElement.setAttribute("data-" + String(key).replace(/_/g, "-"), String(value));
            }
        }
    };


    PanelRenderer.prototype.setControlValue = function (id, value) {
        id = String(id || "").trim();
        if (!id) return false;
        this.values[id] = value;

        var text = (value === undefined || value === null || value === "") ? "—" : String(value);
        var root = this.host || document;
        var escaped = id;
        try {
            if (window.CSS && typeof window.CSS.escape === "function") escaped = window.CSS.escape(id);
        } catch (_) { escaped = id; }

        var attrValue = id.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
        var selectors = [
            "#" + escaped,
            "[data-control-id='" + attrValue + "']",
            "[data-bind='" + attrValue + "']"
        ];
        var changed = false;
        for (var i = 0; i < selectors.length; i++) {
            var nodes = [];
            try { nodes = Array.prototype.slice.call(root.querySelectorAll(selectors[i])); } catch (_) { nodes = []; }
            for (var n = 0; n < nodes.length; n++) {
                var el = nodes[n];
                if (!el) continue;
                if (el.value !== undefined) el.value = String(value == null ? "" : value);
                else el.textContent = text;

                // Rich picker controls store their real value in a hidden input.
                // When plugin code updates the live metadata/defaults, keep the
                // visible trigger in sync with the exact option for that source.
                var controlRoot = el.closest ? el.closest("[data-control-id]") : null;
                if (controlRoot && controlRoot.getAttribute("data-control-id") === id && controlRoot.getAttribute("data-control-type") && controlRoot.getAttribute("data-control-type").indexOf("select:") === 0) {
                    var trigger = controlRoot.querySelector("[data-role='trigger']");
                    var optionButton = controlRoot.querySelector("[data-role='option'][data-value='" + String(value == null ? "" : value).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "']");
                    if (trigger && optionButton) {
                        trigger.innerHTML = optionButton.innerHTML;
                    }
                }
                changed = true;
            }
        }
        return changed;
    };

    PanelRenderer.prototype.setControlValues = function (values) {
        values = values || {};
        var keys = Object.keys(values);
        var changed = false;
        for (var i = 0; i < keys.length; i++) {
            if (this.setControlValue(keys[i], values[keys[i]])) changed = true;
        }
        return changed;
    };

    PanelRenderer.prototype._wire = function (el, ctrl) {
        var self = this;

        function commitControlValue() {
            var id = el.id || el.name;
            if (!id) return;

            var v;
            if (el.type === "checkbox") v = el.checked ? "1" : "0";
            else if (el.type === "file") v = (el.files && el.files.length) ? el.files[0] : null;
            else v = el.value;

            self.values[id] = v;

            if (self.onChange) {
                self.onChange({
                    id: id,
                    value: v,
                    ctrl: ctrl,
                    source: ctrl && ctrl.source ? String(ctrl.source) : "",
                    element: el,
                    values: self.values
                });
            }
        }

        el.addEventListener("change", commitControlValue);
        if (el.type !== "checkbox" && el.type !== "file" && el.tagName && el.tagName.toLowerCase() !== "select") {
            el.addEventListener("blur", commitControlValue);
        }
    };

    global.PanelRenderer = PanelRenderer;

})(typeof window !== "undefined" ? window : this);
