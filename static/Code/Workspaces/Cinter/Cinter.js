/*
CinterWorkspace - Class that governs the Cinter Workspace.
*/
var gCinter

CinterWorkspace = function () {
  // simple state for current plugin + values
  this.properties = {}
  this.gCinter = null
  this.currentPlugin = null     // loaded plugin JSON
  this.values = {}              // controlId -> value (string|number|boolean|File)
  this.messages = []            // last 20 messages (rendered in output area)

  this.generativeModelsManifest = null
  this.personalityConfig = null
  this.personalityConfigPromise = null

  // Interactive Fiction is a native Cinter tool, not a separate chat UI.
  // When active, the existing prompt box routes directly to libfizmo and the
  // Z-machine transcript is appended to this same conversation.
  this.interactiveFiction = {
    active: false,
    story: "",
    busy: false,
    stories: []
  }
};

CinterWorkspace.prototype = {

  constructor: CinterWorkspace,

  /*
  DRAWER LOOKUP CANONICALIZATION (Cinter):
  - Canonical runtime names are drawer-based (`left-drawer/right-drawer`).
  - Use drawer-first runtime method names throughout.
  */
  drawerIdForSide: function (side) {
    return side === 'right' ? 'right-drawer' : 'left-drawer'
  },

  drawerSelectorForSide: function (side) {
    if (side === 'right') return '#right-drawer, .right-drawer, [data-drawer="right"], [data-drawer-id="right-drawer"]'
    return '#left-drawer, .left-drawer, [data-drawer="left"], [data-drawer-id="left-drawer"]'
  },

  getDrawerElement: function (ws, side, explicitDrawerId) {
    var drawer = null
    if (explicitDrawerId) {
      var drawerSelector = '[data-drawer-id="' + explicitDrawerId + '"]'
      if (ws && ws.querySelector) {
        drawer = ws.querySelector(drawerSelector)
        if (drawer) return drawer
      }
      drawer = document.querySelector(drawerSelector)
      if (drawer) return drawer
      drawer = document.getElementById(explicitDrawerId)
      if (drawer) return drawer
    }
    drawer = document.getElementById(this.drawerIdForSide(side))
    if (drawer) return drawer
    var selector = this.drawerSelectorForSide(side)
    if (!selector) return null
    if (ws && ws.querySelector) {
      drawer = ws.querySelector(selector)
      if (drawer) return drawer
    }
    return document.querySelector(selector)
  },

  toggleDrawer: function (side) {
    var ws = document.getElementById('cinter-wrapper')
    if (!ws) return false

    var normalizedSide = side === 'right' ? 'right' : 'left'
    this.bindDrawerToggles()
    var btn = ws.querySelector('[data-cinter-toolbar] [data-toggle="' + normalizedSide + '"]')
    if (!btn || btn.disabled) return false

    try { btn.click() } catch (_) { return false }
    return true
  },

  init: function (cinter, properties, callback) {
    this.properties = properties || {}
    this.gCinter = cinter
    if (cinter.Web?.enabled && window.CINTERFORGE_DESKTOP_HOST !== true) { callback(); return; }
    this.bindChatSend()
    this.UpdateInteractiveFictionUi()
    this.LoadInteractiveFictionStateFromCinter();

    // Assistant and local-model menus are live installed-DLC state.  Rebuild
    // both whenever Collection changes the installed Pack manifest.
    if (!this._boundInstalledPluginsChangedHandler) {
      this._boundInstalledPluginsChangedHandler = async () => {
        if (this._installedPluginsRefreshPromise) {
          return this._installedPluginsRefreshPromise;
        }
        this._installedPluginsRefreshPromise = (async () => {
          try {
            this.generativeModelsManifest = null;
            var options = (typeof this.GetConversationTypeOptions === "function") ? this.GetConversationTypeOptions() : [{ value: "CONV-CINTER", label: "Cinter" }];
            var allowed = options.map(function (option) { return String(option.value || '').toUpperCase(); });
            var current = this.GetConversationType ? this.GetConversationType() : String(this.currentConvType || 'CONV-CINTER').toUpperCase();
            if (allowed.indexOf(current) < 0) current = allowed[0] || 'CONV-CINTER';
            // Rebuilding the stage for an unchanged conversation discards the
            // active editor controls while a Pack installs in the background.
            // Only switch the conversation when its assistant was removed.
            if (current !== this.GetConversationType() || !this.currentPlugin) {
              await this.UsePlugin(current);
            } else {
              await this.EnsureGenerativeModelsManifest();
              this.PopulateModelSelect();
            }
            // RAG availability is derived from installed Packs, not from the
            // conversation template menu. Refresh it after the native inventory
            // publishes the new install state, including after uninstall.
            if (typeof this.RefreshRagStatus === 'function') {
              await this.RefreshRagStatus();
            }
            console.log('[Cinter] refreshed installed assistants, RAG and local models', { conversation_type: current, assistants: allowed });
          } catch (error) {
            console.error('[Cinter] live assistant/model refresh failed', error);
            throw error;
          }
        })();
        try {
          return await this._installedPluginsRefreshPromise;
        } finally {
          this._installedPluginsRefreshPromise = null;
        }
      };
      // Native rescan publishes installed-plugins-changed after rebuilding the
      // plugin tree. Some hosts separately publish feature-inventory-changed.
      // Listen to both; coalesce the duplicate notifications in the handler.
      document.addEventListener('cinter:installed-plugins-changed', this._boundInstalledPluginsChangedHandler, false);
      document.addEventListener('cinter:native-feature-inventory-changed', this._boundInstalledPluginsChangedHandler, false);
    }

    // Prime the native CinterSteam inventory on first entry. The menu must not be
    // built from CONV templates before C++ has reported actual install state.
    var installedService = window.CinterForgeSteam && window.CinterForgeSteam.installedContent;
    if (installedService && typeof installedService.loadManifest === 'function') {
      installedService.loadManifest(false).then(() => this._boundInstalledPluginsChangedHandler()).catch((error) => {
        console.warn('[Cinter] native installed feature inventory unavailable', error);
      });
    }
    callback()
  },

  // ------------------------------------------------------------
  // Command dispatch
  // ------------------------------------------------------------
  HandleCommand: function (control_element) {
    try {
      if (!control_element) return
      var command = String(
        (control_element && (control_element.name || control_element.action || control_element.value)) || ""
      )
      if (command === "toggle-left-drawer") return this.toggleDrawer("left")
      if (command === "toggle-right-drawer") return this.toggleDrawer("right")

      const action = control_element.getAttribute ? control_element.getAttribute("data-action") : "";
      if (action === "new-chat" || action === "current-conversation-card") {
        return this.StartNewConversation ? this.StartNewConversation() : false;
      }
      if (action === "interactive-fiction-toggle") {
        if (this.interactiveFiction && this.interactiveFiction.active) {
          this.StopInteractiveFiction();
        } else {
          const select = document.getElementById("cinter-if-story-select");
          const story = select ? String(select.value || "") : "";
          const option = select && select.options ? select.options[select.selectedIndex] : null;
          const title = option ? String(option.getAttribute("data-story-title") || option.textContent || story) : story;
          this.StartInteractiveFiction(story, title);
        }
        return false;
      }
      if (action === "interactive-fiction-start") {
        const story = control_element.getAttribute ? String(control_element.getAttribute("data-story") || "") : "";
        const title = control_element.getAttribute ? String(control_element.getAttribute("data-story-title") || "") : "";
        this.StartInteractiveFiction(story, title);
        return false;
      }

      // Primary dispatch for plugin menu
      if (control_element.id === "cinter-plugin-select" ||
        control_element.name === "cinter_plugins" ||
        control_element.name === "plugins") {
        this.HandlePluginMenu(control_element)
        return false
      } else if (control_element.id === "cinter-send") {
        this.SendMessage()
        return false
      }

      // If a right-panel control changed, store value
      const ctrlId = control_element.id || control_element.name
      if (ctrlId) this.CaptureControlValue(control_element)

    } catch (e) {
      console.error("CinterWorkspace HandleCommand error", e)
    }
  },

  CanHandleCommand: function (commandName) {
    var command = String(commandName || "")
    return command === "toggle-left-drawer" || command === "toggle-right-drawer"
  },

  GetKeybindingContext: function () {
    return {
      workspace: "Cinter",
      commands: [
        "toggle-left-drawer",
        "toggle-right-drawer"
      ],
      capabilities: {
        leftDrawer: true,
        rightDrawer: true
      }
    }
  },

  // ------------------------------------------------------------
  // Plugin loading + UI rendering
  // ------------------------------------------------------------
  HandlePluginMenu: async function (menu_element) {
    const opt = menu_element.selectedOptions?.[0];
    if (!opt) return;

    const pluginId = menu_element.value;
    this.UsePlugin(pluginId)
  },

  // ------------------------------------------------------------
  // Plugin loading + UI rendering
  // ------------------------------------------------------------
  UsePlugin: async function (pluginId) {
    // folder/json are stored as data-* on <option>
    const folder = pluginId;
    const jsonFile = pluginId.toLowerCase() + ".json";
    const url = `/Code/API/${encodeURIComponent(folder)}/${encodeURIComponent(jsonFile)}`;

    try {
      const r = await fetch(url, { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      const pluginJson = await r.json();

      this.currentPlugin = pluginJson;
      this.values = {};

      // hydrate defaults from right-panel controls
      this.HydrateDefaults(pluginJson);

      // stage header
      this.SetStage(pluginJson);

      // right panel controls
      this.RenderRightPanel(pluginJson);

      // reset chat area with example messages (or keep existing if same plugin)
      this.ResetChat(pluginJson);

    } catch (e) {
      console.error("Failed to load plugin JSON", e);
      this.SetStage({ plugin: { name: "Failed to load plugin", description: String(e) }, stage: { instructions: "" } });
      this.RenderRightPanel({ panels: { right: [] } });
    }
  },

  HydrateDefaults: function (pluginJson) {
    const right = (pluginJson && pluginJson.panels && pluginJson.panels.right) ? pluginJson.panels.right : [];
    const sections = this.NormalizeSections(right);

    for (const sec of sections) {
      const ctrls = sec.controls || [];
      for (const c of ctrls) {
        if (!c || !c.id) continue;
        if (c.default !== undefined) this.values[c.id] = c.default;
      }
    }
  },

  SetStage: function (pluginJson) {
    // Plugin info now lives in the LEFT panel (under the plugin menu).
    // const titleEl = document.getElementById("cinter-plugin-title");
    // const descEl = document.getElementById("cinter-plugin-desc");
    // const idEl = document.getElementById("cinter-plugin-id");
    // const verEl = document.getElementById("cinter-plugin-version");

    // const name = pluginJson?.plugin?.name || "Cinter";
    // const desc = pluginJson?.plugin?.description || "";
    // const pid = pluginJson?.plugin?.id || "";
    // const ver = pluginJson?.plugin?.version || "";

    // if (titleEl) titleEl.textContent = name;
    // if (descEl) descEl.textContent = desc;
    // if (idEl) idEl.textContent = pid ? `ID: ${pid}` : "";
    // if (verEl) verEl.textContent = ver ? `Version: ${ver}` : "";
  },

  LoadPanelSamples: async function () {
    const fallback = {
      left: {
        sample_conversations: [
          { title: "Drafted Cinter Intro Flow", subtitle: "Onboarding copy pass", date: "2026-03-28", model: "SmolLM3" },
          { title: "Prompt Tuning for Card Lore", subtitle: "Style + tone alignment", date: "2026-03-25", model: "SmolLM3" },
          { title: "Chat Stream Rendering Fixes", subtitle: "Output bubble cleanup", date: "2026-03-20", model: "SmolLM3" },
          { title: "Workspace Sidebar Experiments", subtitle: "Panel layout tests", date: "2026-03-16", model: "SmolLM3" },
          { title: "Asset Metadata Formatting", subtitle: "Badge and label updates", date: "2026-03-12", model: "SmolLM3" },
          { title: "Cinter Prompt UX Notes", subtitle: "Input affordance review", date: "2026-03-07", model: "SmolLM3" }
        ]
      },
      right: {
        sample_assets: [
          { name: "Generated Card Art", type: "PNG", date: "2026-03-30" },
          { name: "Channel Memory Snapshot", type: "JSON", date: "2026-03-27" },
          { name: "Prompt Summary", type: "MD", date: "2026-03-24" },
          { name: "Conversation Export", type: "JSON", date: "2026-03-22" },
          { name: "Card Back Draft", type: "JPG", date: "2026-03-19" },
          { name: "Lore Notes", type: "MD", date: "2026-03-15" },
          { name: "Generated Metadata", type: "JSON", date: "2026-03-11" },
          { name: "Reference Composite", type: "PNG", date: "2026-03-09" }
        ]
      }
    };

    const url = "/Code/Workspaces/Cinter/Cinter.panelSamples.json";
    let payload = fallback;
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (response.ok) payload = await response.json();
    } catch (_) { }

    this.RenderSamplePanelData(payload || fallback);
  },

  RenderSamplePanelData: function (data) {
    const leftItems = (data && data.left && Array.isArray(data.left.sample_conversations)) ? data.left.sample_conversations : [];
    const rightItems = (data && data.right && Array.isArray(data.right.sample_assets)) ? data.right.sample_assets : [];
    this.RenderSampleConversations(leftItems);
    this.RenderSampleAssets(rightItems);
  },

  RenderSampleConversations: function (items) {
    const host = document.getElementById("cinter-sample-conversations");
    if (!host) return;

    const rows = (items || []).slice(0, 6).map((entry) => {
      const title = this.EscapeHtml(entry && entry.title ? entry.title : "Untitled conversation");
      const subtitle = this.EscapeHtml(entry && entry.subtitle ? entry.subtitle : "");
      const date = this.EscapeHtml(entry && entry.date ? entry.date : "");
      const model = this.EscapeHtml(entry && entry.model ? entry.model : "SmolLM3");
      return `<li class="cinter-sample-list__item">
        <button type="button" class="cinter-sample-list__button cinter-sample-list__button--with-thumb" data-action="sample-conversation">
          <span class="cinter-conv-thumb cinter-conv-thumb--empty">CONV</span>
          <span class="cinter-sample-list__body">
            <span class="cinter-sample-list__title">${title}</span>
            <span class="cinter-sample-list__meta">${subtitle}</span>
            <span class="cinter-sample-list__footer">
              <span class="cinter-sample-list__tag">${date}</span>
              <span class="cinter-sample-list__model">${model}</span>
            </span>
          </span>
        </button>
      </li>`;
    }).join("");

    host.innerHTML = `<ul class="cinter-sample-list__rows">${rows}</ul>`;
  },

  RenderSampleAssets: function (items) {
    const host = document.getElementById("cinter-sample-assets");
    if (!host) return;

    const rows = (items || []).slice(0, 8).map((entry) => {
      const name = this.EscapeHtml(entry && entry.name ? entry.name : "Untitled asset");
      const type = this.EscapeHtml(entry && entry.type ? entry.type : "FILE");
      const date = this.EscapeHtml(entry && entry.date ? entry.date : "");
      return `<li class="cinter-sample-list__item">
        <div class="cinter-sample-list__asset-row">
          <span class="cinter-sample-list__title">${name}</span>
          <span class="cinter-sample-list__tags">
            <span class="cinter-sample-list__tag">${type}</span>
            <span class="cinter-sample-list__tag">${date}</span>
          </span>
        </div>
      </li>`;
    }).join("");

    host.innerHTML = `<ul class="cinter-sample-list__rows">${rows}</ul>`;
  },

  NormalizeSections: function (items) {
    const arr = items || [];
    const hasSection = arr.some(x => x && x.type === "section");
    if (hasSection) return arr;
    return [{ type: "section", title: "Parameters", open: true, controls: arr }];
  },

  RenderRightPanel: function (pluginJson) {
    const host = document.getElementById("cinter-right-controls");
    if (!host) return;
    host.innerHTML = "";

    const right = (pluginJson && pluginJson.panels && pluginJson.panels.right) ? pluginJson.panels.right : [];
    const sections = this.NormalizeSections(right);

    sections.forEach((sec, index) => host.appendChild(this.RenderSection(sec, index)));
  },

  RenderSection: function (section, index) {
    const slug = String(section.id || section.key || section.name || section.title || `section-${(index || 0) + 1}`)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || `section-${(index || 0) + 1}`;
    const sectionId = `cinter-panel-${slug}`;

    const details = document.createElement("details")
    details.id = sectionId
    details.name = sectionId
    details.setAttribute("data-component", "panel")
    details.setAttribute("data-workspace", "cinter")
    details.setAttribute("data-panel", "")
    details.open = (section.open !== false)

    const summary = document.createElement("summary")
    summary.setAttribute("data-panel-summary", "")
    summary.title = section.title || ""
    summary.textContent = section.title || "Section"

    // IMPORTANT: use a non-conflicting variable name
    const contentEl = document.createElement("div")
    contentEl.setAttribute("data-panel-content", "")
    contentEl.setAttribute("data-panel-controls", "")

    const controls = Array.isArray(section.controls) ? section.controls : []
    controls.forEach(ctrl => {
      contentEl.appendChild(this.RenderControl(ctrl))
    })

    details.appendChild(summary)
    details.appendChild(contentEl)
    return details
  },


  RenderControl: function (ctrl) {
    const wrap = document.createElement("div");
    wrap.className = "form-group";

    const type = (ctrl.type || "text").toLowerCase();
    const id = ctrl.id || ("ctrl_" + Math.random().toString(16).slice(2));

    if (type !== "button") {
      const label = document.createElement("label");
      label.htmlFor = id;
      label.textContent = ctrl.label || id;
      wrap.appendChild(label);
    }

    const currentVal = this.values[id];

    // helper to wire change
    const wire = (el) => {
      el.onchange = () => this.CaptureControlValue(el, ctrl);
      // also route through HandleCommand so existing plumbing still works
      el.addEventListener("change", () => {
        try { this.HandleCommand(el); } catch (_) { }
      });
    };

    if (type === "text") {
      const input = document.createElement("input");
      input.type = "text";
      input.id = id; input.name = id;
      input.value = (currentVal ?? ctrl.default ?? "");
      wire(input);
      wrap.appendChild(input);
    } else if (type === "number") {
      const input = document.createElement("input");
      input.type = "number";
      input.id = id; input.name = id;
      if (Array.isArray(ctrl.range)) {
        const [min, max, step] = ctrl.range;
        if (min !== undefined) input.min = String(min);
        if (max !== undefined) input.max = String(max);
        if (step !== undefined) input.step = String(step);
      }
      input.value = (currentVal ?? ctrl.default ?? "");
      wire(input);
      wrap.appendChild(input);
    } else if (type === "range") {
      const input = document.createElement("input");
      input.type = "range";
      input.id = id; input.name = id;
      let min = 0, max = 1, step = 0.01;
      if (Array.isArray(ctrl.range)) [min, max, step] = ctrl.range;
      input.min = String(min); input.max = String(max); input.step = String(step ?? 0.01);
      input.value = String(currentVal ?? ctrl.default ?? min);

      const out = document.createElement("span");
      out.className = "output-value";
      out.textContent = input.value;
      input.oninput = () => out.textContent = input.value;

      wire(input);
      wrap.appendChild(input);
      wrap.appendChild(out);
    } else if (type === "select") {
      const sel = document.createElement("select");
      sel.className = "style-select";
      sel.id = id; sel.name = id;
      (ctrl.options || []).forEach(o => {
        const opt = document.createElement("option");
        opt.value = String(o.value);
        opt.textContent = o.label ?? String(o.value);
        sel.appendChild(opt);
      });
      sel.value = String(currentVal ?? ctrl.default ?? "");
      wire(sel);
      wrap.appendChild(sel);
    } else if (type === "checkbox") {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.id = id; input.name = id;
      input.checked = Boolean(currentVal ?? ctrl.default ?? false);
      wire(input);
      wrap.appendChild(input);
    } else if (type === "file") {
      const input = document.createElement("input");
      input.type = "file";
      input.id = id; input.name = id;
      if (ctrl.accept) input.accept = ctrl.accept;
      wire(input);
      wrap.appendChild(input);
    } else if (type === "button") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = id;
      btn.textContent = ctrl.label || "Button";
      btn.onclick = () => this.HandleAction(ctrl);
      wrap.appendChild(btn);
    } else {
      const input = document.createElement("input");
      input.type = "text";
      input.id = id; input.name = id;
      input.value = (currentVal ?? ctrl.default ?? "");
      wire(input);
      wrap.appendChild(input);
    }

    return wrap;
  },

  CaptureControlValue: function (el, ctrlMeta) {
    const id = el.id || el.name;
    if (!id) return;

    if (el.type === "checkbox") {
      this.values[id] = el.checked ? "1" : "0";
    } else if (el.type === "file") {
      this.values[id] = (el.files && el.files.length) ? el.files[0] : null;
    } else {
      this.values[id] = el.value;
    }
  },

  // ------------------------------------------------------------
  // Chat area (center column)
  // ------------------------------------------------------------
  bindChatSend: function () {
    const self = this;
    const btn = document.getElementById("cinter-send");
    const input = document.getElementById("cinter-input");
    const form = document.getElementById("cinter-send-form");

    // The Cinter panel is rebuilt when assistants/conversations change. Use
    // replaceable DOM handlers so every rebuilt panel gets exactly one live
    // send path and old listeners cannot stack up.
    const submit = function (e) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      console.log("[Cinter] send requested", {
        source: e && e.type ? e.type : "command",
        conv_type: self.GetConversationType ? self.GetConversationType() : self.currentConvType || "CONV-CINTER"
      });
      Promise.resolve(self.SendMessage()).catch(function (error) {
        console.error("[Cinter] send rejected", error);
      });
      return false;
    };

    if (form) form.onsubmit = submit;
    if (btn) btn.onclick = submit;
    if (input) {
      input.onkeydown = function (e) {
        if (e.key !== "Enter" || e.shiftKey) return true;
        return submit(e);
      };
    }
  },


  ResetChat: function (pluginJson) {
    // Browser FAQ is deterministic and must never display fake model replies.
    if (this.IsBrowserFAQ()) {
      this.messages = [];
      this.AppendMessage('assistant',
        'Welcome to Cinter FAQ. Ask about Collection, Forge, Code, Voxel, CFOS or playable IF games. ' +
        'Responses come from the local FAQ; no AI model is installed.',
        {speaker:'Cinter FAQ',meta:'Local · no AI model'});
      this.RenderMessages();
      return;
    }
    // seed with example messages if empty
    this.messages = [];
    this.AppendMessage("assistant", `Welcome to <b>CinterForge</b>. I am Cinter.<br>What would you like to do today?<br><br>1. Create Cards<br>2. Scan Your Cards<br>3. Play a Card Game`, {
      meta: "Ready now"
    });
    this.AppendMessage("user", `How should I organize my card ideas while we talk?`, {
      meta: "Just now"
    });
    this.AppendMessage("assistant", `Use a conversation card for the active thread, then file older chats into folders when the topic changes. I can keep the current card focused while Recent becomes your archive.`, {
      meta: "Thought for 00:04"
    });
    this.RenderMessages();
  },

  AppendMessage: function (role, html, options) {
    options = options || {};
    const convType = options.conv_type || options.conversation_type || (this.GetConversationType ? this.GetConversationType() : (this.currentConvType || "CONV-CINTER"));
    this.messages.push({
      role,
      html,
      ts: Date.now(),
      message_id: options.message_id || ("cinter-msg-" + Date.now() + "-" + Math.floor(Math.random() * 1000000)),
      conv_type: convType,
      speaker: options.speaker || (role === "user" ? "You" : "Cinter"),
      meta: options.meta || (role === "user" ? "Just now" : "Thought for 00:02"),
      function_name: options.function_name || "",
      rewritten_prompt: options.rewritten_prompt || "",
      feedback_vote: options.feedback_vote || "",
      answer_kind: this.NormalizeAnswerKind ? this.NormalizeAnswerKind(options.answer_kind || options.answerKind || "") : (options.answer_kind || ""),
      answer_label: options.answer_label || options.answerLabel || "",
      rag_skipped: options.rag_skipped === true,
      context: (options.context && typeof options.context === "object") ? options.context : null,
      interactive_fiction: options.interactive_fiction === true,
      if_transcript_text: options.if_transcript_text != null ? String(options.if_transcript_text) : ""
    });
    if (this.messages.length > 20) this.messages = this.messages.slice(this.messages.length - 20);
  },

  RenderMessageActions: function (role, msg) {
    msg = msg || {};
    const templateId = role === "user"
      ? "cinter-message-actions-user-template"
      : "cinter-message-actions-assistant-template";
    const template = document.getElementById(templateId);
    if (template && "content" in template) {
      const holder = document.createElement("div");
      holder.appendChild(template.content.cloneNode(true));
      return `<div class="cinter-message__actions" aria-label="Message actions">${holder.innerHTML}</div>`;
    }

    if (role === "user") {
      return `<div class="cinter-message__actions" aria-label="Message actions">
        <button type="button" class="cinter-message__action" data-action="copy-message" title="Copy message">Copy</button>
        <button type="button" class="cinter-message__action" data-action="edit-message" title="Edit message">Edit</button>
        <button type="button" class="cinter-message__action" data-action="split-conversation" title="Split conversation">Split</button>
      </div>`;
    }

    return `<div class="cinter-message__actions" aria-label="Message actions">
      <button type="button" class="cinter-message__action ${msg.feedback_vote === "up" ? "is-selected" : ""}" data-action="vote-up" title="Good response">
        <svg class="icon" aria-hidden="true" focusable="false"><use href="#icon-thumbup"></use></svg>
      </button>
      <button type="button" class="cinter-message__action ${msg.feedback_vote === "down" ? "is-selected" : ""}" data-action="vote-down" title="Bad response">
        <svg class="icon" aria-hidden="true" focusable="false"><use href="#icon-thumbdown"></use></svg>
      </button>
      <button type="button" class="cinter-message__action" data-action="correct-answer" title="Teach Cinter what was wrong">Correct</button>
      <button type="button" class="cinter-message__action" data-action="copy-message" title="Copy message">Copy</button>
      <button type="button" class="cinter-message__action" data-action="regenerate-response" title="Regenerate response">Retry</button>
      <button type="button" class="cinter-message__action" data-action="split-conversation" title="Split conversation">Split</button>
    </div>`;
  },

  FormatThoughtDuration: function (startedAt, endedAt) {
    const seconds = Math.max(0, Math.round(((endedAt || Date.now()) - startedAt) / 1000));
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  },

  NormalizeAnswerKind: function (kind) {
    kind = String(kind || "").trim().toLowerCase();
    if (kind === "verified" || kind === "rag" || kind === "local" || kind === "grounded") return "verified";
    if (kind === "clarification" || kind === "clarify" || kind === "needs_clarification") return "clarification";
    if (kind === "error") return "error";
    if (kind === "llm") return "llm";
    if (kind === "conversation" || kind === "cinter" || kind === "chat") return "conversation";
    return "";
  },

  InferAnswerKind: function (msg) {
    msg = msg || {};
    if (msg.role === "user") return "";
    const explicit = this.NormalizeAnswerKind(msg.answer_kind || msg.answerKind || msg.kind);
    if (explicit) return explicit;
    const text = String(msg.stream || msg.html || msg.text || "").trim();
    if (/^error\s*:/i.test(text)) return "error";
    const ctx = msg.context && typeof msg.context === "object" ? msg.context : {};
    const reason = String(ctx.resolution_reason || msg.resolution_reason || "").toLowerCase();
    if (reason.indexOf("clarification") >= 0 || msg.clarification) return "clarification";
    if (msg.rag_skipped === true || reason.indexOf("speed_values_unavailable") >= 0 || reason.indexOf("wrong_card") >= 0 || reason.indexOf("low_evidence") >= 0 || reason.indexOf("identity") >= 0) return "conversation";
    if (msg.function_name || msg.rewritten_prompt || msg.function_funnel || msg.direct_response || msg.rag_hits || (ctx && (ctx.function_name || ctx.rag_hits || ctx.direct_response))) return "verified";
    return "conversation";
  },

  AnswerKindClass: function (msg) {
    const kind = this.InferAnswerKind(msg);
    return kind ? (" is-answer-" + kind) : "";
  },

  AnswerKindLabel: function (msg) {
    const kind = this.InferAnswerKind(msg);
    if (kind === "verified") return "Verified";
    if (kind === "clarification") return "Clarify";
    if (kind === "error") return "Error";
    if (kind === "llm") return "LLM";
    if (kind === "conversation") return "Cinter";
    return "";
  },

  RenderMessages: function () {
    const out = document.getElementById("cinter-output");
    if (!out) return;

    out.innerHTML = this.messages.map((m, i) => {
      const cls = (m.role === "user")
        ? "msg-row msg-user"
        : ("msg-row msg-assistant" + this.AnswerKindClass(m));

      let html = m.html || "";

      // Rehydrate streamed assistant text after any full chat re-render.
      // Stream ids include a timestamp plus a random suffix, so match the full
      // quoted id instead of the older numeric-only form.
      if (m.role === "assistant" && m.stream) {
        html = html.replace(
          /(<span class="stream" id="cinter-stream-[^"]*">)(<\/span>)/,
          `$1${m.stream}$2`
        );
      }
      html = this.NormalizeRenderedMessageHtml ? this.NormalizeRenderedMessageHtml(html) : html;

      // One canonical Interactive Fiction render path for BOTH live turns and
      // saved/reloaded CONV messages. Live messages preserve the raw transcript,
      // so formatting is never reconstructed from already-rendered HTML.
      if (m.role === "assistant" && this.InteractiveFictionTranscriptHtml && this.HtmlToPlainText) {
        const ifMeta = String(m.meta || "");
        const ifSpeaker = String(m.speaker || "");
        const isInteractiveFictionTurn =
          m.interactive_fiction === true ||
          /Z-machine/i.test(ifMeta) ||
          /Interactive Fiction/i.test(ifMeta) ||
          /^Z-machine$/i.test(ifSpeaker);
        if (isInteractiveFictionTurn && !/Error/i.test(ifMeta)) {
          const transcriptText = String(m.if_transcript_text || this.HtmlToPlainText(html) || "");
          html = this.InteractiveFictionTranscriptHtml(transcriptText);
        }
      }

      if (m.role === "assistant" && this.LooksLikeCollapsedLoadedAnswer && this.HtmlToPlainText && this.FormatAssistantText) {
        const plainProbe = this.HtmlToPlainText(html);
        if (this.LooksLikeCollapsedLoadedAnswer(plainProbe)) {
          html = this.FormatAssistantText(this.NormalizeAssistantPlainText(plainProbe));
        }
      }

      const speaker = this.EscapeHtml(m.speaker || (m.role === "user" ? "You" : "Cinter"));
      const meta = this.EscapeHtml(this.PublicFriendlyAnswerText ? this.PublicFriendlyAnswerText(m.meta || "") : (m.meta || ""));
      // The answer kind stays on the row class for the color bar. Do not add a
      // visible status label inside the conversation chrome.
      const avatar = m.role === "user" ? "You" : "Ci";
      const actions = this.RenderMessageActions(m.role, m);

      const messageId = this.EscapeHtml(m.message_id || "");
      return `<article class="${cls} cinter-message" data-message-index="${i}" data-message-id="${messageId}">
        <div class="cinter-message__avatar" aria-hidden="true">${avatar}</div>
        <div class="cinter-message__content">
          <div class="cinter-message__meta">
            <span class="cinter-message__speaker">${speaker}</span>
            <span class="cinter-message__status">${meta}</span>
          </div>
          <div class="cinter-message__bubble">
            <div class="msg">${html}</div>
          </div>
          ${actions}
        </div>
      </article>`;
    }).join("");

    // Keep scroll pinned to bottom
    out.scrollTop = out.scrollHeight;
  },




  LooksLikeClarificationChoiceText: function (text, msg) {
    const kind = this.NormalizeAnswerKind ? this.NormalizeAnswerKind((msg && (msg.answer_kind || msg.answerKind || msg.kind)) || "") : "";
    const value = String(text || "").replace(/\u00a0/g, " ").trim();
    if (kind === "clarification") return true;
    return /(?:pick one|which one did you mean|not sure which one)/i.test(value) && /(?:^|\n)\s*A[.)]\s+/i.test(value);
  },

  TableTsvFromHtml: function (html) {
    const host = document.createElement("div");
    host.innerHTML = String(html || "");
    const tables = Array.prototype.slice.call(host.querySelectorAll("table"));
    if (!tables.length) return "";
    const tableText = tables.map((table) => {
      const rows = Array.prototype.slice.call(table.querySelectorAll("tr"));
      return rows.map((row) => {
        const cells = Array.prototype.slice.call(row.querySelectorAll("th,td"));
        return cells.map((cell) => {
          return String(cell.textContent || "")
            .replace(/\u00a0/g, " ")
            .replace(/[\t\r\n]+/g, " ")
            .replace(/\s{2,}/g, " ")
            .trim();
        }).join("\t");
      }).filter(Boolean).join("\n");
    }).filter(Boolean).join("\n\n");
    return tableText.trim();
  },

  MarkdownTableTsvFromText: function (text) {
    const lines = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const tableLines = [];
    for (const raw of lines) {
      const line = String(raw || "").trim();
      if (line.indexOf("|") < 0 || !/^\|?.+\|.+/.test(line)) {
        if (tableLines.length) break;
        continue;
      }
      tableLines.push(line);
    }
    if (!tableLines.length) return "";
    const rows = tableLines.map((line) => {
      const cells = line.replace(/^\||\|$/g, "").split("|").map((cell) => String(cell || "").trim());
      if (cells.length && cells.every((cell) => /^:?-{3,}:?$/.test(cell))) return null;
      return cells.map((cell) => cell.replace(/[\t\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim()).join("\t");
    }).filter(Boolean);
    return rows.join("\n").trim();
  },

  CopyTextForMessage: function (msg) {
    msg = msg || {};
    const html = String(msg.stream || msg.html || "");

    const host = document.createElement("div");
    host.innerHTML = html;
    Array.prototype.slice.call(host.querySelectorAll(".cinter-message__meta,.cinter-message__actions,.cinter-message__status,.cinter-answer-badge")).forEach(function (node) {
      if (node && node.parentNode) node.parentNode.removeChild(node);
    });
    let text = String(host.textContent || host.innerText || msg.text || "")
      .replace(/\u00a0/g, " ")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n");
    if (this.LooksLikeClarificationChoiceText && this.LooksLikeClarificationChoiceText(text, msg)) {
      return text.split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .join("\n")
        .trim();
    }
    const tableTsv = this.TableTsvFromHtml ? this.TableTsvFromHtml(html) : "";
    if (tableTsv) return tableTsv;
    const markdownTsv = this.MarkdownTableTsvFromText ? this.MarkdownTableTsvFromText(text) : "";
    if (markdownTsv) return markdownTsv;
    text = text.split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !(this.IsHiddenAnswerStatusLine && this.IsHiddenAnswerStatusLine(line)))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return text;
  },

  BindMessageActions: function () {
    const out = document.getElementById("cinter-output");
    if (!out || out.__cinterMessageActionsBound) return;
    out.__cinterMessageActionsBound = true;
    const self = this;
    const textFromHtml = function (html) {
      const div = document.createElement("div");
      div.innerHTML = String(html || "");
      return div.textContent || div.innerText || "";
    };
    out.addEventListener("click", async function (e) {
      const btn = e.target && e.target.closest ? e.target.closest("[data-action]") : null;
      if (!btn) return;
      const action = btn.getAttribute("data-action") || "";
      const article = btn.closest ? btn.closest("[data-message-index]") : null;
      const index = article ? parseInt(article.getAttribute("data-message-index") || "-1", 10) : -1;
      if (action === "vote-up" || action === "vote-down") {
        e.preventDefault();
        e.stopPropagation();
        try { await self.SaveResponseFeedback(index, action === "vote-up" ? "up" : "down"); }
        catch (err) {
          console.warn("[CinterFeedback] vote save failed", err);
          self.gCinter && self.gCinter.UpdateStatus && self.gCinter.UpdateStatus("Feedback save failed");
        }
        return false;
      }
      if (action === "correct-answer") {
        e.preventDefault();
        e.stopPropagation();
        self.OpenCorrectionDialog(index);
        return false;
      }
      if (action === "copy-message") {
        e.preventDefault();
        e.stopPropagation();
        const msg = self.messages && self.messages[index];
        const text = self.CopyTextForMessage ? self.CopyTextForMessage(msg) : textFromHtml((msg && (msg.stream || msg.html)) || "");
        try { navigator.clipboard && navigator.clipboard.writeText(text); } catch (_) { }
        return false;
      }
    });
  },

  FindPreviousUserMessage: function (assistantIndex) {
    for (let i = Math.min((assistantIndex || 0) - 1, (this.messages || []).length - 1); i >= 0; --i) {
      const msg = this.messages[i];
      if (msg && msg.role === "user") return msg;
    }
    return null;
  },

  OpenCorrectionDialog: async function (assistantIndex) {
    const messages = this.messages || [];
    const msg = messages[assistantIndex];
    if (!msg || msg.role !== "assistant") return;
    const previousUser = this.FindPreviousUserMessage(assistantIndex);
    const promptText = stripHtml((previousUser && (previousUser.stream || previousUser.html)) || "");
    const answerText = stripHtml(msg.stream || msg.html || "");
    const issue = window.prompt("What was wrong or missing? This will be saved for end-of-night review.", "");
    if (issue === null) return;
    const correction = window.prompt("What should Cinter say or remember instead?", "");
    if (correction === null) return;
    try {
      const result = await this.SaveHumanCorrection({
        prompt: promptText,
        assistant_answer: answerText,
        issue: issue || "",
        correction: correction || "",
        message_index: assistantIndex
      });
      if (result && result.ok) {
        msg.meta = "Correction saved";
        msg.correctionSaved = true;
        this.RenderMessages();
        this.gCinter && this.gCinter.UpdateStatus && this.gCinter.UpdateStatus("Correction saved for review");
      } else {
        throw new Error((result && result.error) || "Correction save failed");
      }
    } catch (err) {
      console.warn("[CinterFeedback] correction save failed", err);
      this.gCinter && this.gCinter.UpdateStatus && this.gCinter.UpdateStatus("Correction save failed");
      window.alert("Could not save correction: " + (err && err.message ? err.message : err));
    }
  },

  SaveHumanCorrection: async function (payload) {
    payload = payload || {};
    const c = this.EnsureConversationDefaultsForCurrentType ? this.EnsureConversationDefaultsForCurrentType() : {};
    const body = Object.assign({}, payload, {
      conv_type: this.GetConversationType ? this.GetConversationType() : (this.currentConvType || "CONV-CINTER"),
      conversation_uci: this.currentConversationUCI || "",
      game: (this.values && this.values.game) || c.game || "",
      pack_ids: String((this.values && this.values.rag_pack_ids) || c.pack || "").split(",").map(function (p) { return p.trim(); }).filter(Boolean)
    });
    const response = await fetch("/cinter.feedback.correct", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  },


  SaveResponseFeedback: async function (assistantIndex, vote) {
    const messages = this.messages || [];
    const msg = messages[assistantIndex];
    if (!msg || msg.role !== "assistant") return { ok: false, error: "No assistant response at index." };
    const previousUser = this.FindPreviousUserMessage(assistantIndex);
    const textFromHtml = function (html) {
      const div = document.createElement("div");
      div.innerHTML = String(html || "");
      return div.textContent || div.innerText || "";
    };
    const c = this.EnsureConversationDefaultsForCurrentType ? this.EnsureConversationDefaultsForCurrentType() : {};
    const body = {
      vote: vote,
      conv_type: this.GetConversationType ? this.GetConversationType() : (this.currentConvType || "CONV-CINTER"),
      conversation_uci: this.currentConversationUCI || "",
      game: (this.values && this.values.game) || c.game || "",
      pack_ids: String((this.values && this.values.rag_pack_ids) || c.pack || "").split(",").map(function (p) { return p.trim(); }).filter(Boolean),
      message_id: msg.message_id || "",
      message_index: assistantIndex,
      prompt: textFromHtml((previousUser && (previousUser.stream || previousUser.html)) || ""),
      normalized_prompt: (previousUser && previousUser.normalized_text) || "",
      resolved_prompt: (previousUser && previousUser.resolved_text) || "",
      rewritten_prompt: msg.rewritten_prompt || (previousUser && previousUser.rewritten_prompt) || "",
      function_name: msg.function_name || (previousUser && previousUser.function_name) || "",
      assistant_answer: textFromHtml(msg.stream || msg.html || "")
    };
    const response = await fetch("/cinter.feedback.vote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const result = await response.json();
    if (result && result.ok) {
      msg.feedback_vote = vote;
      msg.meta = vote === "up" ? "Feedback saved: good response" : "Feedback saved: needs work";
      this.RenderMessages();
      this.gCinter && this.gCinter.UpdateStatus && this.gCinter.UpdateStatus(msg.meta);
    }
    return result;
  },


  LoadInteractiveFictionStateFromCinter: function () {
    const shared = (this.gCinter && this.gCinter.gInteractiveFiction) || {};
    const stories = Array.isArray(shared.stories) ? shared.stories : [];

    this.interactiveFiction = this.interactiveFiction || {
      active: false,
      story: "",
      busy: false,
      stories: []
    };
    this.interactiveFiction.stories = stories;
    if (!this.IsTerminalInteractiveFiction()) {
      this.interactiveFiction.active = !!shared.active;
      this.interactiveFiction.story = String(shared.story || "");
      this.interactiveFiction.busy = false;
    }

    console.log("[CinterIF] loaded Cinter-owned state", {
      initialized: shared.initialized === true,
      stories: stories.length,
      active: this.interactiveFiction.active,
      story: this.interactiveFiction.story,
      error: String(shared.error || "")
    });

    this.RenderInteractiveFictionStories(stories);
    this.UpdateInteractiveFictionUi();
    if ((this.IsTerminalInteractiveFiction() || this.IsBrowserInteractiveFiction()) && !this._ifInventoryRequest) {
      this._ifInventoryRequest = this.RefreshInteractiveFictionStories().catch(error => {
        this.interactiveFiction.inventoryError = String(error.message || error);
        this.RenderInteractiveFictionStories(this.interactiveFiction.stories);
        this.UpdateInteractiveFictionUi();
        console.error("[CinterIF] Story catalog unavailable", error);
      }).finally(() => { this._ifInventoryRequest = null; });
    }
    return this._ifInventoryRequest;
  },

  RenderInteractiveFictionStories: function (stories) {
    stories = Array.isArray(stories) ? stories : [];
    const select = document.getElementById("cinter-if-story-select");
    if (!select) return stories;

    const previous = String(this.interactiveFiction.story || select.value || "");
    select.innerHTML = "";

    if (!stories.length) {
      const empty = document.createElement("option");
      empty.value = "";
      const shared = (this.gCinter && this.gCinter.gInteractiveFiction) || {};
      empty.textContent = this.interactiveFiction.inventoryLoading ? "Loading stories…" : (this.interactiveFiction.inventoryError || shared.error ? "Story inventory unavailable" : "No Z-machine stories found");
      empty.disabled = true;
      empty.selected = true;
      select.appendChild(empty);
      return stories;
    }

    const groups = new Map();
    stories.forEach((story) => {
      const category = String(story.category || "Interactive Fiction");
      let group = groups.get(category);
      if (!group) {
        group = document.createElement("optgroup");
        group.label = category;
        groups.set(category, group);
        select.appendChild(group);
      }

      const option = document.createElement("option");
      option.value = String(story.id || "");
      option.setAttribute("data-story-title", String(story.title || story.id || "Story"));
      const folder = String(story.subfolder || "");
      const format = String(story.format || "");
      const resumed = story.has_autosave === true ? " · Resume" : "";
      option.textContent =
        (folder ? folder + " — " : "") +
        String(story.title || story.id || "Story") +
        (format ? " [" + format + "]" : "") +
        resumed;
      group.appendChild(option);
    });

    const allOptions = Array.from(select.options || []);
    const match = allOptions.find((option) => option.value === previous);
    if (match) select.value = previous;
    else if (allOptions.length) select.value = allOptions[0].value;
    return stories;
  },

  IsBrowserInteractiveFiction: function () {
    // Web mode has a read-only mini-server; it cannot accept native Cinter
    // commands. CFOS and IFEditor keep their existing native bridge.
    return /(?:^|\/)websites\/dev(?:\/|$)/.test(window.location.pathname) &&
      !(window.CinterForgeNativeIF === true || window.CINTERFORGE_DESKTOP_HOST === true);
  },

  BrowserIFStorageKey: function (uci, date) {
    // The same logical Cards/<owner>/CONV/<day>/<card> layout used by native
    // Cinter. A browser cannot write filesystem directories: localStorage
    // stores each complete CONV card at this logical Cards path instead.
    const safeUci = String(uci || "").replace(/[^A-Za-z0-9_-]/g, "");
    const day = String(date || new Date().toISOString().slice(0, 10)).replace(/-/g, "");
    if (!safeUci || !/^\d{8}$/.test(day)) throw new Error("Invalid browser CONV card identity");
    return "Cards/CinterForge/CONV/" + day + "/" + safeUci + ".json";
  },

  BrowserIFListCards: function (story) {
    const cards = [];
    try {
      const storage = window.localStorage;
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key || !/^Cards\/CinterForge\/CONV\/\d{8}\/CONV-IF-[A-Za-z0-9_-]+\.json$/.test(key)) continue;
        try {
          const item = JSON.parse(storage.getItem(key) || "null");
          if (item && item.schema === "cinterforge.conv.if.v1" && item.card_type === "CONV" &&
              (!story || item.story === story) && item.card_path === key) cards.push(item);
        } catch (_) { /* A damaged card must not hide the other saved cards. */ }
      }
    } catch (error) {
      console.warn("[CinterIF] Unable to list local CONV cards", error);
    }
    return cards.sort((left, right) =>
      String(right.updated_at || "").localeCompare(String(left.updated_at || "")));
  },

  BrowserIFRead: function (story) {
    if (this._browserIFNewSession) return null;
    const cards = this.BrowserIFListCards(story);
    const selected = String(this.currentConversationUCI || "");
    return (selected && cards.find(card => card.uci === selected)) || cards[0] || null;
  },

  BrowserIFSave: async function () {
    const game = String(this.interactiveFiction && this.interactiveFiction.story || "");
    if (!game) return null;
    const entry = this._browserIFCatalog && this._browserIFCatalog.find(item => item.id === game);
    if (!entry) throw new Error("Game is absent from the approved browser catalog");
    if (typeof window.cinterZMachinePlayerSnapshot !== "function")
      throw new Error("Z-machine save-state interface is unavailable");
    const snapshot = await window.cinterZMachinePlayerSnapshot(game);
    if (!snapshot || !snapshot.vm_state || snapshot.vm_state.schema !== "cinterforge.if.quetzal.v1" ||
        !snapshot.session_state) throw new Error("Z-machine did not provide a restorable snapshot");
    const candidate = this.BrowserIFRead(game);
    const prior = candidate && candidate.story_sha256 === entry.story_sha256 &&
      candidate.vm_state && candidate.vm_state.schema === "cinterforge.if.quetzal.v1" ? candidate : null;
    const now = new Date().toISOString();
    const uci = prior && prior.uci || "CONV-IF-" + game.replace(/[^A-Za-z0-9_-]/g, "-") +
      "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    const path = prior && prior.card_path || this.BrowserIFStorageKey(uci, now.slice(0, 10));
    const card = {
      schema: "cinterforge.conv.if.v1", card_type: "CONV", card_path: path,
      story: game, story_sha256: entry.story_sha256,
      uci, title: entry.title, conv_type: "CONV-CINTER",
      interpreter: "zmachine", vm_state: snapshot.vm_state,
      session_state: snapshot.session_state,
      commands: (this._browserIFCommands || []).map(String).slice(-1500),
      messages: (this.messages || []).map(m => ({role:m.role, html:m.html,
        speaker:m.speaker, meta:m.meta, ts:m.ts, interactive_fiction:m.interactive_fiction,
        if_transcript_text:m.if_transcript_text})).slice(-3000),
      created_at: prior && prior.created_at || now, updated_at: now
    };
    // Write the complete card in a single operation. If browser storage is
    // unavailable/full, propagate the failure; never report a false autosave.
    window.localStorage.setItem(path, JSON.stringify(card));
    this.currentConversationUCI = card.uci;
    this._browserIFNewSession = false;
    return card;
  },

  BrowserIFCatalog: async function () {
    if (Array.isArray(this._browserIFCatalog)) return this._browserIFCatalog;
    const prefix = /(?:^|\/)websites\/dev(?:\/|$)/.test(window.location.pathname)
      ? "/websites/dev" : "";
    const response = await fetch(prefix + "/codeoss/if/games.json", {cache:"no-store"});
    if (!response.ok) throw new Error("IF demo catalog unavailable (HTTP " + response.status + ")");
    const value = await response.json();
    if (!value || value.schema !== "cinterforge.if.demo.v1" || !Array.isArray(value.games))
      throw new Error("Invalid IF demo catalog");
    this._browserIFPrefix = prefix;
    this._browserIFCatalog = value.games.filter(item =>
      item && typeof item.id === "string" && !/(?:zork|frobozz)/i.test(item.id + " " + item.title));
    return this._browserIFCatalog;
  },

  BrowserIFCommand: async function (command) {
    const matched = /^\/interactive-fiction\/(start|input|stop|list)(?:\?(.*))?$/.exec(String(command || ""));
    if (!matched) throw new Error("Unsupported browser IF command");
    const operation = matched[1];
    const params = new URLSearchParams(matched[2] || "");
    if (operation === "list") return {stories: await this.BrowserIFCatalog()};
    if (operation === "stop") { await this.BrowserIFSave(); return {ok:true, active:false, autosaved:true}; }
    const game = operation === "start" ? String(params.get("story") || "")
      : String(this.interactiveFiction && this.interactiveFiction.story || "");
    const catalog = await this.BrowserIFCatalog();
    const entry = catalog.find(item => item.id === game);
    if (!entry) throw new Error("Selected IF story is not in approved catalog");
    // The authored JS interpreter is shared with Code's alternate terminal
    // presentations. Cinter merely displays its turns in the normal chat UI.
    const prefix = this._browserIFPrefix || "";
    window.CINTERFORGE_IF_BROWSER_STORIES = window.CINTERFORGE_IF_BROWSER_STORIES || {};
    window.CINTERFORGE_IF_STORIES = window.CINTERFORGE_IF_STORIES || {};
    window.CINTERFORGE_IF_STORIES[game] = {title:entry.title};
    window.CINTERFORGE_IF_BROWSER_STORIES[game] = {
      story_url: prefix + "/codeoss/if/" + entry.story,
      story_sha256: entry.story_sha256,
      zmachine_base_url: prefix + "/Code/IFPlayer/Runtime/Libs/ZMachine/dist/",
    };
    window.CINTERFORGE_IF_CINTER_GAME = game;
    if (typeof window.cinterZMachinePlayerSession !== "function") {
      await import(prefix + "/Code/IFPlayer/Runtime/Engine/Session/CinterZMachineRuntime.js");
    }
    if (operation === "start") {
      const saved = this.BrowserIFRead(game);
      // A CONV card must contain an authentic Quetzal snapshot for this exact
      // story version. Transcript replay is never treated as state restoration.
      const canResume = !!(saved && saved.story_sha256 === entry.story_sha256 &&
        saved.vm_state && saved.vm_state.schema === "cinterforge.if.quetzal.v1" &&
        saved.session_state);
      this._browserIFCommands = canResume && Array.isArray(saved.commands) ? saved.commands.slice() : [];
      if (canResume) {
        const world = await window.cinterZMachinePlayerResume(game, {
          vm_state: saved.vm_state, session_state: saved.session_state
        });
        if (Array.isArray(saved.messages)) this.messages = saved.messages.map(m => ({...m}));
        this.currentConversationUCI = saved.uci;
        return {ok:true,active:true,story:game,output:"",restored:!!world.ok};
      }
      const world = await window.cinterZMachinePlayerNew(game);
      const events = world.player_session && world.player_session.events || [];
      const starting = events.find(e => e.kind === "response");
      return {ok:true,active:true,story:game,output:String(starting && starting.text || "")};
    }
    const move = String(params.get("text") || "").trim();
    if (!move) throw new Error("Story command is empty");
    const next = await window.cinterZMachinePlayerCommand(move);
    this._browserIFCommands = this._browserIFCommands || [];
    this._browserIFCommands.push(move);
    return {ok:true,active:true,story:game,
      output:String(next.player_session && next.player_session.last_response || "")};
  },

  IsTerminalInteractiveFiction: function () {
    return window.CINTERFORGE_DESKTOP_HOST === true;
  },

  TerminalIFRequest: async function (path, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    const token = document.documentElement.dataset.cphToken;
    if (token) headers["X-CPH-Token"] = token;
    const response = await fetch(path, {...options, headers, credentials: "same-origin", cache: "no-store"});
    if (!response.ok) {
      const detail = await response.text();
      throw new Error("Interactive Fiction HTTP " + response.status + ": " + detail);
    }
    return response;
  },

  TerminalIFSave: async function () {
    const session = this._terminalIFSession;
    if (!session || session.runtime.ended) return false;
    const vm_state = await session.runtime.snapshot();
    await this.TerminalIFRequest("/api/if/save/" + encodeURIComponent(session.story), {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({schema: "cinterforge.conv.if.v1", card_type: "CONV",
        story: session.story, story_sha256: session.hash, vm_state,
        uci: this.currentConversationUCI || "", messages: this.messages || [], updated_at: new Date().toISOString()})
    });
    return true;
  },

  TerminalIFCommand: async function (command) {
    const match = /^\/interactive-fiction\/(start|input|stop)(?:\?(.*))?$/.exec(String(command));
    if (!match) throw new Error("Unsupported Terminal IF command");
    const params = new URLSearchParams(match[2] || "");
    if (match[1] === "start") {
      const story = String(params.get("story") || "");
      const encoded = encodeURIComponent(story);
      const saved = await (await this.TerminalIFRequest("/api/if/save/" + encoded)).json();
      const binary = await (await this.TerminalIFRequest("/api/if/story/" + encoded)).arrayBuffer();
      if (typeof window.CinterZMachineRuntime !== "function")
        await import("/Code/IFPlayer/Runtime/Engine/Session/CinterZMachineRuntime.js");
      const runtime = new window.CinterZMachineRuntime(binary, {host: {zmachineBaseUrl: "/zmachine/"}});
      const output = await runtime.start(saved.found ? saved.save.vm_state : null);
      this._terminalIFSession = {story, hash: saved.story_sha256, runtime};
      this.currentConversationUCI = saved.found ? String(saved.save.uci || "") : "";
      this.currentConversationCardUrl = "";
      this.messages = saved.found && Array.isArray(saved.save.messages) ? saved.save.messages : [];
      this.values = this.values || {};
      this.values.conversation_title = this.InteractiveFictionStoryTitle(story);
      this.values.conversation_summary = "Interactive Fiction — " + this.values.conversation_title;
      this.RenderMessages();
      return {ok: true, active: !runtime.ended, story, output, restored: saved.found === true};
    }
    const session = this._terminalIFSession;
    if (!session) throw new Error("No active Terminal story");
    if (match[1] === "stop") {
      const autosaved = await this.TerminalIFSave();
      this._terminalIFSession = null;
      return {ok: true, active: false, autosaved};
    }
    const output = await session.runtime.command(String(params.get("text") || ""));
    return {ok: true, active: !session.runtime.ended, story: session.story, output};
  },

  NativeInteractiveFictionCommand: async function (command) {
    if (this.IsTerminalInteractiveFiction()) return this.TerminalIFCommand(command);
    if (this.IsBrowserInteractiveFiction()) return this.BrowserIFCommand(command);
    if (!window.CinterBridge || typeof window.CinterBridge.request !== "function") {
      throw new Error("Native Cinter bridge is not available");
    }

    // Cinter workspace can initialize before the native bridge handshake has
    // completed. CinterBridge.request() cannot dispatch until reset()/pong has
    // established the bridge, so wait for the existing readiness contract
    // instead of allowing the first IF inventory/status request to be dropped.
    if (typeof window.CinterBridge.ready === "function") {
      const ready = await window.CinterBridge.ready(15000);
      if (!ready) throw new Error("Native Cinter bridge did not become ready");
    }

    console.log("[CinterIF] send", command);
    const envelope = await window.CinterBridge.request(
      "cinter.command",
      { command: command },
      { timeoutMs: 15000, acceptedTimeoutMs: 45000 }
    );
    console.log("[CinterIF] receive", command, envelope);

    // cinter.command returns a transport envelope whose native payload lives in
    // `result`.  Keep IF on the same bridge contract used by the Steam/native
    // surfaces instead of making every IF caller understand transport details.
    let result = envelope || {};
    if (result && result.result && typeof result.result === "object") result = result.result;
    if (result && result.result && typeof result.result === "object" && result.success === undefined) result = result.result;

    if (!envelope || envelope.ok === false || envelope.timeout === true || result.success === false) {
      throw new Error((result && result.error) || (envelope && envelope.error) || "Interactive Fiction command failed");
    }

    if (this.gCinter) {
      this.gCinter.gInteractiveFiction = this.gCinter.gInteractiveFiction || {};
      if (result.active !== undefined) this.gCinter.gInteractiveFiction.active = !!result.active;
      if (result.story !== undefined) this.gCinter.gInteractiveFiction.story = String(result.story || "");
      if (result.waiting_for_input !== undefined) this.gCinter.gInteractiveFiction.waiting_for_input = !!result.waiting_for_input;
    }
    return result || {};
  },

  InteractiveFictionTranscriptHtml: function (text) {
    let normalized = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");

    // libfizmo emits the Z-machine input prompt as transcript text. The Cinter
    // input box is the prompt in this UI, so do not render a trailing prompt-only
    // ">" line in the conversation.
    normalized = normalized.replace(/(?:^|\n)[ \t]*>[ \t]*(?:\n[ \t]*)*$/, "");

    const lines = normalized.split("\n");
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (!lines.length) return "";

    // Z-machine room descriptions conventionally begin with a short heading
    // followed by prose. Preserve that visual hierarchy instead of collapsing
    // the room title into the description. Ordinary one-line responses such as
    // "Taken." or "The door is locked." remain normal transcript text.
    const first = lines[0].trim();
    const hasDescription = lines.slice(1).some((line) => line.trim().length > 0);
    const looksLikeRoomTitle =
      hasDescription &&
      first.length > 0 &&
      first.length <= 80 &&
      !/[.!?;:]$/.test(first);

    if (looksLikeRoomTitle) {
      const body = lines.slice(1)
        .map((line) => this.EscapeHtml(line))
        .join("<br>");
      return '<div class="cinter-if-room-title" style="display:block;font-size:1.18em;font-weight:700;line-height:1.2;letter-spacing:0.01em;margin:0 0 0.38rem 0;">' +
        this.EscapeHtml(first) +
        "</div>" +
        body;
    }

    return lines.map((line) => this.EscapeHtml(line)).join("<br>");
  },

  RefreshInteractiveFictionStories: async function () {
    if (this.IsTerminalInteractiveFiction()) {
      const state = this.interactiveFiction;
      state.inventoryLoading = true;
      state.inventoryError = "";
      this.RenderInteractiveFictionStories(state.stories);
      this.UpdateInteractiveFictionUi();
      try {
        const data = await (await this.TerminalIFRequest("/api/if/catalog")).json();
        if (!Array.isArray(data.stories)) throw new Error("Invalid Terminal story catalog");
        state.stories = data.stories;
        if (this.gCinter) this.gCinter.gInteractiveFiction = {...this.gCinter.gInteractiveFiction, stories: data.stories, initialized: true, error: ""};
        return data.stories;
      } catch (error) {
        state.inventoryError = String(error.message || error);
        state.stories = [];
        throw error;
      } finally {
        state.inventoryLoading = false;
        this.RenderInteractiveFictionStories(state.stories);
        this.UpdateInteractiveFictionUi();
      }
    }
    if (this.IsBrowserInteractiveFiction()) {
      const stories = await this.BrowserIFCatalog();
      this.interactiveFiction.stories = stories.map(story => ({...story,
        has_autosave: this.BrowserIFListCards(story.id).some(card =>
          card.story_sha256 === story.story_sha256 && card.vm_state &&
          card.vm_state.schema === "cinterforge.if.quetzal.v1")
      }));
      this.RenderInteractiveFictionStories(this.interactiveFiction.stories);
      this.UpdateInteractiveFictionUi();
      return stories;
    }
    if (!this.gCinter || typeof this.gCinter.RefreshInteractiveFictionInventory !== "function") {
      throw new Error("Cinter Interactive Fiction inventory service is unavailable");
    }
    const stories = await this.gCinter.RefreshInteractiveFictionInventory();
    this.interactiveFiction = this.interactiveFiction || { active: false, story: "", busy: false, stories: [] };
    this.interactiveFiction.stories = Array.isArray(stories) ? stories : [];
    this.RenderInteractiveFictionStories(this.interactiveFiction.stories);
    this.UpdateInteractiveFictionUi();
    return this.interactiveFiction.stories;
  },

  InteractiveFictionStoryTitle: function (storyId) {
    const story = String(storyId || "");
    const rows = (this.interactiveFiction && Array.isArray(this.interactiveFiction.stories)) ? this.interactiveFiction.stories : [];
    const row = rows.find((item) => String(item.id || "") === story);
    return row ? String(row.title || story) : story;
  },

  UpdateInteractiveFictionUi: function () {
    const state = this.interactiveFiction || { active: false, story: "", busy: false };
    const status = document.getElementById("cinter-if-status");
    const select = document.getElementById("cinter-if-story-select");
    const toggle = document.getElementById("cinter-if-toggle");
    if (status) {
      status.textContent = state.busy ? (state.active ? "Stopping…" : "Starting…") : (state.active ? "Playing" : "Ready");
      status.classList.toggle("is-active", !!state.active);
    }
    if (select) {
      if (state.active && state.story) select.value = String(state.story);
      select.disabled = !!state.active || !!state.busy || !!state.inventoryLoading;
    }
    if (toggle) {
      toggle.textContent = state.active ? "Stop Story" : "Start Story";
      toggle.classList.toggle("is-active", !!state.active);
      toggle.disabled = !!state.busy || !!state.inventoryLoading || (!state.active && !(state.stories || []).length);
      toggle.setAttribute("aria-pressed", state.active ? "true" : "false");
    }
    const input = document.getElementById("cinter-input");
    if (input) input.placeholder = state.active ? "Enter a story command…" : "Type here…";
  },

  StartInteractiveFiction: async function (storyId, storyTitle) {
    if (this.interactiveFiction && (this.interactiveFiction.active || this.interactiveFiction.busy)) return false;
    const story = String(storyId || "");
    if (!story) return false;
    const title = String(storyTitle || this.InteractiveFictionStoryTitle(story) || story);
    if (this.IsBrowserInteractiveFiction()) {
      const previous = this.BrowserIFRead(story);
      const entry = (this._browserIFCatalog || []).find(game => game.id === story);
      const canResume = previous && entry && previous.story_sha256 === entry.story_sha256 &&
        previous.vm_state && previous.vm_state.schema === "cinterforge.if.quetzal.v1";
      this.currentConversationUCI = canResume ? previous.uci : "";
      this.values = this.values || {};
      this.values.conversation_title = title;
      this.values.conversation_summary = "Interactive Fiction — " + title;
      if (!canResume) this.ResetChat(this.currentPlugin);
    }
    const stories = (this.interactiveFiction && this.interactiveFiction.stories) || [];
    this.interactiveFiction = { active: false, story: story, busy: true, stories: stories };
    this.UpdateInteractiveFictionUi();
    if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus("Starting Interactive Fiction…");
    try {
      const result = await this.NativeInteractiveFictionCommand(
        "/interactive-fiction/start?story=" + encodeURIComponent(story)
      );
      this.interactiveFiction.active = !!result.active;
      this.interactiveFiction.story = String(result.story || story);
      this.interactiveFiction.busy = false;
      const output = String(result.output || "").trim();
      if (output) {
        this.AppendMessage("assistant", this.EscapeHtml(output), {
          speaker: title,
          meta: result.restored ? "Z-machine · Resumed autosave" : "Z-machine",
          interactive_fiction: true,
          if_transcript_text: output
        });
        this.RenderMessages();
      }
      this.UpdateInteractiveFictionUi();
      if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus(title + " is ready");
      return true;
    } catch (error) {
      this.interactiveFiction.active = false;
      this.interactiveFiction.busy = false;
      this.UpdateInteractiveFictionUi();
      const message = String(error && error.message || error);
      this.AppendMessage("assistant", this.EscapeHtml("Interactive Fiction error: " + message), {
        speaker: "Z-machine",
        meta: "Error"
      });
      this.RenderMessages();
      if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus("Interactive Fiction error: " + message);
      return false;
    }
  },

  StopInteractiveFiction: async function () {
    const state = this.interactiveFiction || {};
    if (!state.active || state.busy) return false;
    state.busy = true;
    this.UpdateInteractiveFictionUi();
    if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus("Saving and stopping story…");
    try {
      const result = await this.NativeInteractiveFictionCommand("/interactive-fiction/stop");
      state.active = false;
      state.busy = false;
      if (this.gCinter && this.gCinter.gInteractiveFiction) {
        this.gCinter.gInteractiveFiction.active = false;
        this.gCinter.gInteractiveFiction.story = "";
      }
      this.UpdateInteractiveFictionUi();
      const meta = result.autosaved === false ? "Stopped · Autosave error" : "Stopped · Autosaved";
      this.AppendMessage("assistant", this.EscapeHtml("Interactive Fiction stopped. Cinter chat is active again."), {
        speaker: "Cinter",
        meta: meta
      });
      this.RenderMessages();
      if (result.autosave_error) console.error("[Cinter] Interactive Fiction autosave failed", result.autosave_error);
      if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus(meta);
      try {
        if (this.IsBrowserInteractiveFiction()) await this.BrowserIFSave();
        else await this.SaveCurrentConversationCardWithCompositor({ reason: "interactive-fiction-stop" });
      }
      catch (saveError) { console.warn("[Cinter] Interactive Fiction CONV autosave failed", saveError); }
      try { await this.RefreshInteractiveFictionStories(); }
      catch (inventoryError) { console.warn("[Cinter] Interactive Fiction inventory refresh after stop failed", inventoryError); }
      return true;
    } catch (error) {
      state.busy = false;
      this.UpdateInteractiveFictionUi();
      const message = String(error && error.message || error);
      if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus("Interactive Fiction stop failed: " + message);
      console.error("[Cinter] Interactive Fiction stop failed", error);
      return false;
    }
  },

  SendInteractiveFictionCommand: async function (text) {
    const state = this.interactiveFiction || {};
    if (!state.active || state.busy) return false;
    state.busy = true;
    this.UpdateInteractiveFictionUi();
    this.AppendMessage("user", this.EscapeHtml(text), { meta: "Story command" });
    this.RenderMessages();
    if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus("Waiting for Z-machine…");
    try {
      const result = await this.NativeInteractiveFictionCommand(
        "/interactive-fiction/input?text=" + encodeURIComponent(text)
      );
      const output = String(result.output || "").trim();
      this.AppendMessage("assistant", output ? this.EscapeHtml(output) : "<em>No story output.</em>", {
        speaker: "Z-machine",
        meta: "Interactive Fiction",
        interactive_fiction: true,
        if_transcript_text: output
      });
      state.active = result.active !== false;
      state.busy = false;
      if (this.gCinter && this.gCinter.gInteractiveFiction) {
        this.gCinter.gInteractiveFiction.active = state.active;
        this.gCinter.gInteractiveFiction.story = String(result.story || state.story || "");
      }
      if (result.autosaved === false) {
        console.error("[Cinter] Z-machine autosave failed", result.autosave_error || "unknown autosave error");
        if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus("Story command completed, but autosave failed");
      }
      this.RenderMessages();
      this.UpdateInteractiveFictionUi();
      if (this.gCinter && this.gCinter.UpdateStatus) {
        this.gCinter.UpdateStatus(state.active ? "Story is ready" : "Story ended");
      }
      try {
        if (this.IsBrowserInteractiveFiction()) await this.BrowserIFSave();
        else if (this.IsTerminalInteractiveFiction()) {
          if (state.active) await this.TerminalIFSave();
          await this.SaveCurrentConversationCardWithCompositor({ reason: "interactive-fiction-turn" });

        } else await this.SaveCurrentConversationCardWithCompositor({ reason: "interactive-fiction-turn" });
      }
      catch (saveError) { console.warn("[Cinter] Interactive Fiction CONV autosave failed", saveError); }
      if (!state.active) {
        try { await this.RefreshInteractiveFictionStories(); }
        catch (inventoryError) { console.warn("[Cinter] Interactive Fiction inventory refresh after story end failed", inventoryError); }
      }
      return true;
    } catch (error) {
      state.busy = false;
      this.UpdateInteractiveFictionUi();
      const message = String(error && error.message || error);
      this.AppendMessage("assistant", this.EscapeHtml("Interactive Fiction error: " + message), {
        speaker: "Z-machine",
        meta: "Error"
      });
      this.RenderMessages();
      if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus("Interactive Fiction error: " + message);
      return false;
    }
  },

  // No-model browser mode answers ONLY from the packaged FAQ. Game turns
  // use BrowserIFCommand instead, so neither route invokes native Cinter APIs.
  IsBrowserFAQ: function () {
    return /(?:^|\/)websites\/dev(?:\/|$)/.test(window.location.pathname) &&
      !(window.CinterForgeNativeIF === true || window.CINTERFORGE_DESKTOP_HOST === true);
  },

  BrowserFAQNormalize: function (value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
  },

  BrowserFAQEntries: async function () {
    if (this._browserFAQEntries) return this._browserFAQEntries;
    if (this._browserFAQPromise) return this._browserFAQPromise;
    this._browserFAQPromise = (async () => {
      const response = await fetch('/websites/dev/cinter/faq.json', {cache:'no-store'});
      if (!response.ok) throw new Error('FAQ unavailable (HTTP ' + response.status + ')');
      const data = await response.json();
      if (!data || data.schema !== 'cinterforge.faq.browser.v1' || !Array.isArray(data.entries))
        throw new Error('Invalid packaged FAQ');
      this._browserFAQEntries = data.entries;
      return data.entries;
    })();
    try { return await this._browserFAQPromise; }
    finally { this._browserFAQPromise = null; }
  },

  BrowserFAQAnswer: function (question, entries) {
    const normalized = this.BrowserFAQNormalize(question);
    if (!normalized) return null;
    // Exact authored synonyms win. Partial phrases cannot manufacture facts:
    // only an unambiguous high-overlap match is returned.
    const words = new Set(normalized.split(' ').filter(w => w.length > 2 &&
      !['what','where','which','does','have','with','about','could','would'].includes(w)));
    let best = null, bestScore = 0, second = 0;
    for (const entry of entries) {
      let score = 0;
      for (const phrase of (entry.questions || [])) {
        const candidate = this.BrowserFAQNormalize(phrase);
        if (normalized === candidate) { score = 1; break; }
        const candidateWords = new Set(candidate.split(' ').filter(w => w.length > 2 &&
          !['what','where','which','does','have','with','about','could','would'].includes(w)));
        const intersection = [...words].filter(w => candidateWords.has(w)).length;
        const union = new Set([...words, ...candidateWords]).size;
        score = Math.max(score, union ? intersection / union : 0);
      }
      if (score > bestScore) { second = bestScore; bestScore = score; best = entry; }
      else if (score > second) second = score;
    }
    return bestScore >= 0.8 && bestScore - second >= 0.15 ? best : null;
  },

  BrowserFAQListCards: function () {
    const cards = [];
    try {
      const store = window.localStorage;
      for (let index = 0; index < store.length; index++) {
        const key = store.key(index);
        if (!key || !/^Cards\/CinterForge\/CONV\/\d{8}\/CONV-FAQ-[a-z0-9-]+\.json$/.test(key)) continue;
        try {
          const card = JSON.parse(store.getItem(key));
          if (card && card.schema === 'cinterforge.conv.faq.v1' &&
              card.card_type === 'CONV' && card.card_path === key &&
              Array.isArray(card.messages)) cards.push(card);
        } catch (_) { /* A bad FAQ card cannot hide the other conversations. */ }
      }
    } catch (error) { console.warn('[Cinter FAQ] Cannot list saved cards', error); }
    return cards.sort((a,b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  },

  BrowserFAQOpenCard: function (uci) {
    const card = this.BrowserFAQListCards().find(item => item.uci === uci);
    if (!card) throw new Error('Saved FAQ conversation not found');
    this._browserFAQUCI = uci;
    this._browserFAQCardPath = card.card_path;
    this._browserFAQCreatedAt = card.created_at;
    this._browserFAQTurns = card.messages.map(item => ({
      role: item.role === 'user' ? 'user' : 'assistant',
      text: String(item.text || '').slice(0, 5000),
      link: String(item.link || '')
    })).slice(-1500);
    this.messages = [];
    for (const item of this._browserFAQTurns) {
      const safeLink = /^\/(?!\/)[A-Za-z0-9_\/.-]+$/.test(item.link)
        ? '<br><a href="' + item.link + '" target="_blank" rel="noopener">Learn more</a>' : '';
      this.AppendMessage(item.role, this.EscapeHtml(item.text) + safeLink,
        {speaker:item.role === 'user' ? 'You' : 'Cinter FAQ', meta:'Local · no AI model'});
    }
    this.RenderMessages();
    this.currentConversationUCI = uci;
    if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus('Loaded local CONV card');
    return card;
  },

  BrowserFAQSaveConversation: function () {
    const now = new Date().toISOString();
    if (!this._browserFAQUCI) {
      this._browserFAQUCI = 'CONV-FAQ-' + Date.now().toString(36) + '-' +
        Math.random().toString(36).slice(2, 10);
    }
    const path = this._browserFAQCardPath || this.BrowserIFStorageKey(this._browserFAQUCI, now.slice(0, 10));
    const card = {
      schema:'cinterforge.conv.faq.v1', card_type:'CONV', conv_type:'CONV-CINTER',
      uci:this._browserFAQUCI, card_path:path, title:'Cinter FAQ',
      mode:'browser-faq', created_at:this._browserFAQCreatedAt || now, updated_at:now,
      messages:(this._browserFAQTurns || []).slice(-1500)
    };
    // Each card is one atomic browser storage operation, not a transcript sidecar.
    window.localStorage.setItem(path, JSON.stringify(card));
    this.currentConversationUCI = card.uci;
    this._browserFAQCardPath = card.card_path;
    this._browserFAQCreatedAt = card.created_at;
    return card;
  },

  SendBrowserFAQ: async function (question, input) {
    input.value = '';
    this.AppendMessage('user', this.EscapeHtml(question), {meta:'Just now'});
    let answerText, answerLink = '';
    try {
      const entries = await this.BrowserFAQEntries();
      const match = this.BrowserFAQAnswer(question, entries);
      if (match) {
        answerText = String(match.answer);
        answerLink = String(match.link || '');
      } else {
        answerText = 'I do not have a verified FAQ answer for that question. ' +
          'Try asking about Collection, Cinter, Forge, IF games, Code, Voxel, or CFOS.';
      }
    } catch (error) {
      answerText = 'The local FAQ could not be loaded. Please try again after reloading the WebApp.';
      console.warn('[Cinter FAQ] Cannot load packaged FAQ', error);
    }
    const link = /^\/(?!\/)[A-Za-z0-9_\/.-]+$/.test(answerLink)
      ? '<br><a href="' + answerLink + '" target="_blank" rel="noopener">Learn more</a>' : '';
    this.AppendMessage('assistant', this.EscapeHtml(answerText) + link,
      {speaker:'Cinter FAQ', meta:'Local · no AI model'});
    this.RenderMessages();
    this._browserFAQTurns = this._browserFAQTurns || [];
    this._browserFAQTurns.push({role:'user', text:question},
                               {role:'assistant', text:answerText, link:answerLink});
    try { this.BrowserFAQSaveConversation(); }
    catch (error) {
      this.AppendMessage('assistant', this.EscapeHtml('This conversation could not be saved to browser storage: ' +
        String(error && error.message || error)), {speaker:'Cinter FAQ',meta:'Save failed'});
      this.RenderMessages();
    }
    if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus('Cinter FAQ ready · local');
    return true;
  },

  // Hosted dialogue is a transport for the existing Cinter conversation UI.
  SendHostedDialogue: async function (text, input) {
    if (this._hostedDialogueBusy) return;
    this._hostedDialogueBusy = true;
    input.value = '';
    this.AppendMessage('user', this.EscapeHtml(text), {meta:'Just now'});
    this.RenderMessages();
    try {
      if (!this._hostedDialogueBrain) {
        if (typeof window.RiveScript !== 'function') await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = new URL('cinter/dialogue/rivescript.min.js', document.baseURI).href;
          script.onload = resolve;
          script.onerror = () => {script.remove(); reject(new Error('RiveScript runtime is not staged'));};
          document.head.appendChild(script);
        });
        const brain = new window.RiveScript({utf8:true});
        const response = await fetch(new URL('cinter/cinter.rive', document.baseURI), {cache:'no-store'});
        if (!response.ok) throw new Error('Cinter dialogue HTTP ' + response.status);
        brain.stream(await response.text()); brain.sortReplies();
        this._hostedDialogueBrain = brain;
      }
      const answer = await this._hostedDialogueBrain.reply('browser-session', text);
      this.AppendMessage('assistant', this.EscapeHtml(answer), {speaker:'Cinter', meta:'RiveScript'});
    } catch (error) {
      this.AppendMessage('assistant', this.EscapeHtml('Cinter dialogue unavailable: ' + error.message), {speaker:'Cinter', meta:'Unavailable'});
    } finally {
      this._hostedDialogueBusy = false;
      if (this.gCinter.gCurrentWorkspace === 'Cinter') this.RenderMessages();
    }
  },

  SendMessage: async function () {
    const input = document.getElementById("cinter-input");
    if (!input) {
      console.error("[Cinter] send aborted: #cinter-input is missing");
      return;
    }
    const text = (input.value || "").trim();
    if (!text) return;

    if (this.gCinter?.IsHostedBrowser?.()) return this.SendHostedDialogue(text, input);
    if (this.interactiveFiction && this.interactiveFiction.active) {
      input.value = "";
      return this.SendInteractiveFictionCommand(text);
    }
    if (this.IsBrowserFAQ()) return this.SendBrowserFAQ(text, input);

    const pluginId = this.GetSelectedPluginId();
    if (!pluginId) {
      console.error("[Cinter] send aborted: no chat plugin selected");
      return;
    }
    console.log("[Cinter] send begin", { conv_type: this.GetConversationType ? this.GetConversationType() : this.currentConvType, plugin_id: pluginId, length: text.length });
    if (this.gCinter && this.gCinter.UpdateStatus) this.gCinter.UpdateStatus("Waiting for Cinter...")
    // add user message immediately
    this.AppendMessage("user", this.EscapeHtml(text), { meta: "Just now" });
    this.RenderMessages();
    input.value = "";

    // Stream assistant response into a new message bubble. AppendMessage trims
    // the rolling transcript at 20 entries, so capture the actual appended
    // index after trimming instead of assuming the pre-append length survived.
    const streamId = "cinter-stream-" + Date.now() + "-" + Math.floor(Math.random() * 100000);
    const label = (this.currentPlugin && this.currentPlugin.plugin && (this.currentPlugin.plugin.name || this.currentPlugin.plugin.id)) || pluginId;
    const thoughtStartedAt = Date.now();
    this.AppendMessage("assistant", `<span class="stream" id="${streamId}"></span>`, {
      speaker: label,
      meta: "Thinking..."
    });
    const msgIndex = this.messages.length - 1;
    if (this.messages[msgIndex]) this.messages[msgIndex].stream = "";
    this.RenderMessages();
    // build multipart fields: user prompt + right panel controls + AI text contract
    await this.EnsureGenerativeModelsManifest();
    const fields = this.BuildBoundFields(text);
    var self = this
    try {
      await this.PostMultipartStream(pluginId, fields, (chunkHtml) => {
        // Persist streamed HTML into message model so it survives RenderMessages() calls.
        const msg = self.messages[msgIndex];
        if (msg) msg.stream = (msg.stream || "") + chunkHtml;
        const span = document.getElementById(streamId);
        if (span) {
          span.insertAdjacentHTML("beforeend", chunkHtml);
          const out = document.getElementById("cinter-output");
          if (out) out.scrollTop = out.scrollHeight;
        }

      }, (evt) => {
        const msg = self.messages[msgIndex];
        if (!msg || !evt) return;
        if (evt.answer_kind || evt.answer_label) {
          msg.answer_kind = self.NormalizeAnswerKind(evt.answer_kind || msg.answer_kind || "");
          msg.answer_label = evt.answer_label || msg.answer_label || "";
        }
        if (evt.type === "text" && (evt.answer_kind || evt.answer_label)) {
          self.RenderMessages();
        }
        if (evt.type === "status" && evt.text === "function_rewrite") {
          const rewritten = String(evt.rewritten_prompt || (evt.function_funnel && evt.function_funnel.rewritten_prompt) || "").trim();
          const fn = String(evt.function_name || (evt.function_funnel && evt.function_funnel.function_name) || "").trim();
          msg.rewritten_prompt = rewritten;
          msg.function_name = fn;
          // Keep routed capability names in logs/state, not in customer-facing chrome.
          // Replace the generic thinking/loading chrome with the readable routed question.
          const publicRewrite = self.PublicFriendlyRewriteQuestion(rewritten, fields && fields.prompt);
          msg.meta = publicRewrite || "Thinking...";
          if (publicRewrite && self.gCinter && self.gCinter.UpdateStatus) self.gCinter.UpdateStatus(publicRewrite);
          self.RenderMessages();
        } else if (evt.type === "status" && evt.text === "function_rewrite_failed") {
          msg.meta = "Could not rewrite to a supported function";
          self.RenderMessages();
        }
      });

      const msg = self.messages[msgIndex];
      if (msg) msg.meta = `${msg.answer_kind === "llm" ? "LLM" : "Done"} • Thought for ${self.FormatThoughtDuration(thoughtStartedAt, Date.now())}`;
      self.RenderMessages();
      self.gCinter.UpdateStatus("Cinter is ready")
      try { await self.SaveCurrentConversationCardWithCompositor({ reason: "assistant-response" }); }
      catch (saveError) {
        console.error("[Cinter] autosave/rendered CONV card failed", saveError);
        if (self.gCinter && self.gCinter.UpdateStatus) self.gCinter.UpdateStatus("CONV Card save failed: " + String(saveError.message || saveError));
      }
    } catch (e) {
      console.error("[Cinter] send failed", e);
      const span = document.getElementById(streamId);
      const msg = self.messages[msgIndex];
      if (msg) {
        msg.meta = "Error";
        msg.stream = this.EscapeHtml(`Error: ${String(e && e.message || e)}`);
      }
      if (span) span.textContent = `Error: ${String(e && e.message || e)}`;
      self.RenderMessages();
      if (self.gCinter && self.gCinter.UpdateStatus) self.gCinter.UpdateStatus("Cinter error: " + String(e && e.message || e));
      throw e;
    }
  },

  GetSelectedPluginId: function () {
    return "Chat";
  },

  BuildBoundFields: function (promptText) {
    const pluginJson = this.currentPlugin || {};
    const fields = {};

    // always include prompt
    fields["prompt"] = promptText;

    // map right controls by bind (input.*)
    const right = pluginJson?.panels?.right || [];
    const sections = this.NormalizeSections(right);
    for (const sec of sections) {
      for (const ctrl of (sec.controls || [])) {
        const bind = ctrl.bind || "";
        if (!bind.startsWith("input.")) continue;
        const key = bind.slice("input.".length);
        fields[key] = this.values[ctrl.id];
      }
    }

    // include plugin_id too (handy on server)
    fields["plugin_id"] = pluginJson?.plugin?.id || this.GetSelectedPluginId();

    this.AddLLMContractFields(fields);

    return fields;
  },

  // PostMultipartStream: async function (pluginId, fields, onChunkHtml) {
  //   const endpoint = `/Code/API/${encodeURIComponent(pluginId)}/${encodeURIComponent(this.currentPlugin.plugin.python)}`;

  //   const fd = new FormData();

  //   for (const k in fields) {
  //     const v = fields[k];
  //     if (v === undefined || v === null) continue;

  //     // File
  //     if (typeof File !== "undefined" && v instanceof File) {
  //       fd.append(k, v, v.name);
  //     } else {
  //       fd.append(k, String(v));
  //     }
  //   }


  //   var res = {}
  //   res.ok = false
  //   await fetch(endpoint, { method: "POST", body: fd })
  //     .then(t => {
  //       // consume response
  //       console.log(t)
  //       res = t
  //     });;

  //   if (!res.ok) throw new Error(`HTTP ${res.status}`);

  //   // stream chunks (assumes server responds with text/html)
  //   const reader = res.body.getReader();
  //   const decoder = new TextDecoder();

  //   while (true) {
  //     const { done, value } = await reader.read();
  //     if (done) break;
  //     const chunk = decoder.decode(value, { stream: true });
  //     if (chunk) onChunkHtml(chunk);
  //   }
  // },
  PostMultipartStream: async function (pluginId, fields, onChunkHtml) {
    const endpoint = `/Code/API/${encodeURIComponent(pluginId)}/${encodeURIComponent(this.currentPlugin.plugin.python)}`;
    const fd = new FormData();

    for (const k in fields) {
      const v = fields[k];
      if (v === undefined || v === null) continue;
      if (typeof File !== "undefined" && v instanceof File) fd.append(k, v, v.name);
      else fd.append(k, String(v));
    }

    const res = await fetch(endpoint, { method: "POST", body: fd });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    let buffer = "";
    const PREFIX = "@@HOPE@@";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // Process complete lines
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);

        if (!line) continue;

        // Backward compatibility: if it's not an event, treat as HTML chunk
        if (!line.startsWith(PREFIX)) {
          onChunkHtml(line);
          continue;
        }

        let evt;
        try {
          evt = JSON.parse(line.slice(PREFIX.length));
        } catch (e) {
          console.warn("Bad HOPE event JSON", e, line.slice(0, 120));
          continue;
        }

        // Give the caller every structured event first so metadata such as
        // answer_kind/answer_label can style both live and loaded messages.
        if (onEvent) {
          try { onEvent(evt); } catch (eventError) { console.warn("Cinter event callback failed", eventError, evt); }
        }

        // Render events
        if (evt.type === "text") {
          const textKind = this.NormalizeAnswerKind ? this.NormalizeAnswerKind(evt.answer_kind || evt.answerKind || evt.kind || "") : "";
          onChunkHtml(this.FormatAssistantText ? this.FormatAssistantText(evt.text || "", { answer_kind: textKind }) : this.EscapeHtml(evt.text || ""));
        } else if (evt.type === "html") {
          onChunkHtml(evt.html || "");
        } else if (evt.type === "image") {
          const mime = evt.mime || "image/jpeg";
          const title = evt.title ? `<div><b>${this.EscapeHtml(evt.title)}</b></div>` : "";
          const img = `${title}<img class="cinter-stream-image" src="data:${mime};base64,${evt.b64}" />`;
          onChunkHtml(img);
        } else {
          console.warn("Unknown event type", evt);
        }
      }
    }
  },

  HandleAction: function (ctrl) {
    // optional for future (buttons on right panel)
    console.log("Action", ctrl);
  },

  // ------------------------------------------------------------
  // Wiring + parity with workspace drawer toggles.
  // ------------------------------------------------------------
  // bindPluginMenu: function () {
  //   const sel = document.getElementById("cinter-plugin-select");
  //   if (!sel) return;

  //   // Ensure menu element has a command name that routes through HandleCommand
  //   if (!sel.name) sel.name = "cinter_plugins";

  //   // If someone wires directly to onchange="Cinter.HandleCommand(this)" this still works,
  //   // but also add an explicit listener so it works without inline handlers.
  //   sel.addEventListener("change", () => this.HandlePluginMenu(sel));

  //   // Load the default selection once DOM is ready
  //   setTimeout(() => {
  //     try { this.HandlePluginMenu(sel); } catch (_) { }
  //   }, 0);
  // },

  bindDrawerToggles: function () {
    const ws = document.getElementById('cinter-wrapper');
    if (!ws) return;
    const am = (typeof window !== 'undefined' && window.__AnimationManager) ? window.__AnimationManager : null;
    const self = this;

    // Coordinate dual-panel close animations before collapsing grid columns.
    if (!ws.__cinterCloseState) {
      ws.__cinterCloseState = {
        closing: { left: false, right: false },
        done: { left: false, right: false },
        panels: { left: null, right: null }
      };
    }
    var CS = ws.__cinterCloseState;

    function finalizeBatch() {
      var bothClosing = CS.closing.left && CS.closing.right;
      if (bothClosing && !(CS.done.left && CS.done.right)) return;

      if (CS.done.left) {
        ws.classList.add('ws--no-left');
        try { CS.panels.left && CS.panels.left.setAttribute('aria-hidden', 'true'); } catch (_) { }
      }
      if (CS.done.right) {
        ws.classList.add('ws--no-right');
        try { CS.panels.right && CS.panels.right.setAttribute('aria-hidden', 'true'); } catch (_) { }
      }

      ['left', 'right'].forEach(function (side) {
        if (CS.done[side]) { CS.closing[side] = false; CS.done[side] = false; CS.panels[side] = null; }
      });
    }

    var buttons = ws.querySelectorAll('[data-cinter-toolbar] [data-toggle]');
    if (!buttons || !buttons.length) return;

    buttons.forEach(function (btn) {
      if (btn.__cinterToggleBound) return;
      btn.__cinterToggleBound = true;

      btn.addEventListener("click", function (e) {
        try { e.preventDefault(); } catch (_) { }

        var side = btn.getAttribute('data-toggle');
        var isLeft = side === 'left';
        var drawerId = btn.getAttribute('data-controls-drawer') || btn.getAttribute('aria-controls') || self.drawerIdForSide(side);
        var drawer = self.getDrawerElement(ws, side, drawerId);
        if (!drawer) return;

        var cls = isLeft ? 'ws--no-left' : 'ws--no-right';
        var willOpen = ws.classList.contains(cls);
        btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');

        if (willOpen) {
          ws.classList.remove(cls);
          try { drawer.setAttribute('aria-hidden', 'false'); } catch (_) { }
          if (am && typeof am.play === 'function') {
            try { am.play(drawer, isLeft ? 'slideInLeft' : 'slideInRight', { durationMs: 220, delayMs: 0 }); } catch (_) { }
          }
        } else {
          CS.closing[isLeft ? 'left' : 'right'] = true;
          CS.panels[isLeft ? 'left' : 'right'] = drawer;
          var markDone = function () { CS.done[isLeft ? 'left' : 'right'] = true; finalizeBatch(); };

          if (am && typeof am.play === 'function') {
            var done = false;
            var onEnd = function () {
              if (done) return;
              done = true;
              try { drawer.removeEventListener('animationend', onEnd); } catch (_) { }
              markDone();
            };
            try { drawer.addEventListener('animationend', onEnd, { once: true }); } catch (_) { }
            try { am.play(drawer, isLeft ? 'slideOutLeft' : 'slideOutRight', { durationMs: 220, delayMs: 0 }); } catch (_) { markDone(); return; }
            setTimeout(onEnd, 260);
          } else {
            markDone();
          }
        }
      });
    });
  },

  syncDrawerAriaFromClasses: function () {
    var ws = document.getElementById('cinter-wrapper');
    if (!ws) return;
    var leftClosed = ws.classList.contains('ws--no-left');
    var rightClosed = ws.classList.contains('ws--no-right');

    var leftBtn = ws.querySelector('[data-cinter-toolbar] [data-toggle="left"]');
    var rightBtn = ws.querySelector('[data-cinter-toolbar] [data-toggle="right"]');
    var leftDrawer = this.getDrawerElement(ws, 'left', 'left-drawer');
    var rightDrawer = this.getDrawerElement(ws, 'right', 'right-drawer');

    try { if (leftBtn) leftBtn.setAttribute('aria-expanded', leftClosed ? 'false' : 'true'); } catch (_) { }
    try { if (rightBtn) rightBtn.setAttribute('aria-expanded', rightClosed ? 'false' : 'true'); } catch (_) { }
    try { if (leftDrawer) leftDrawer.setAttribute('aria-hidden', leftClosed ? 'true' : 'false'); } catch (_) { }
    try { if (rightDrawer) rightDrawer.setAttribute('aria-hidden', rightClosed ? 'true' : 'false'); } catch (_) { }
  },

  EscapeHtml: function (s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  },

  FormatInlineMarkdown: function (s) {
    // Escape first, then enable the tiny inline subset produced by local LLMs
    // and curated playbooks.  This keeps chat safe while making **bold**
    // headings and `code` readable instead of showing raw markdown markers.
    return this.EscapeHtml(s)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  },

  IsHiddenAnswerStatusLine: function (line) {
    const text = String(line || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").trim();
    if (!text) return false;
    return /^(?:\*\*)?\s*Answer status\s*:/i.test(text)
      || /^Local RAG status\s*:/i.test(text)
      || /^This is from .*?(records|data|memory)\.?$/i.test(text)
      || /^This answer (?:is|was) assembled from .*?$/i.test(text)
      || /^This came directly from .*?$/i.test(text)
      || /^I used .*?(RAG|local|plugin|records|data).*?$/i.test(text)
      || /^Crafting table warmed up and ready\.?$/i.test(text)
      || /^Let[’']s keep this creeper-proof\.?$/i.test(text)
      || /official Java datagen records/i.test(text)
      || /model memory/i.test(text)
      || /locked tables/i.test(text)
      || /conversation cards/i.test(text);
  },

  NormalizeRenderedMessageHtml: function (html) {
    // Saved cards can contain older rendered chat HTML. Normalize it at display
    // time so loaded conversations use the same compact bubble treatment as new
    // turns, and hide old provenance/status sections that now belong in logs.
    let out = this.PublicFriendlyAnswerText(String(html || ""))
      .replace(/<div[^>]*class=["'][^"']*cinter-answer-status[^"']*["'][\s\S]*?<\/div>/gi, '')
      .replace(/<span[^>]*class=["'][^"']*cinter-answer-badge[^"']*["'][\s\S]*?<\/span>/gi, '')
      .replace(/(?:\s*<br\s*\/?>(?:\s|&nbsp;)*){2,}/gi, '<br>')
      .replace(/(?:\s*<br\s*\/?>(?:\s|&nbsp;)*)+(<\/(?:p|li|h[1-6]|div)>)/gi, '$1')
      .replace(/(<(?:p|li|h[1-6]|div)[^>]*>)(?:\s*<br\s*\/?>(?:\s|&nbsp;)*)+/gi, '$1')
      .replace(/<p class="cinter-md-p">\s*(?:<br\s*\/?>)?\s*<\/p>/gi, '');

    out = out.replace(/<p([^>]*)>([\s\S]*?)<\/p>/gi, (match, attrs, body) => {
      if (this.IsHiddenAnswerStatusLine(body)) return '';
      const a = String(attrs || '');
      return /\bclass\s*=/.test(a) ? `<p${a}>${body}</p>` : `<p class="cinter-md-p"${a}>${body}</p>`;
    });
    out = out.replace(/<ul(?![^>]*\bclass=)([^>]*)>/gi, '<ul class="cinter-md-list"$1>');
    out = out.replace(/<ol(?![^>]*\bclass=)([^>]*)>/gi, '<ol class="cinter-md-list"$1>');
    out = out.replace(/<table(?![^>]*\bclass=)([^>]*)>/gi, '<table class="cinter-md-table"$1>');
    out = out.replace(/<(?:div|span)[^>]*class=["'][^"']*cinter-message__status[^"']*["'][\s\S]*?<\/(?:div|span)>/gi, '');
    out = out.replace(/(?:\s*<br\s*\/?>(?:\s|&nbsp;)*){2,}/gi, '<br>');
    return out.trim();
  },

  LoadedMessageFormatScore: function (value) {
    // Pick the saved representation that still has the most structure. Some
    // older CONV cards saved both HTML and plain text; the HTML copy can be a
    // flattened textContent dump, while the text copy still has rows/newlines.
    const text = String(value || "");
    if (!text.trim()) return -1;
    let score = 0;
    score += (text.match(/\n/g) || []).length * 3;
    score += (text.match(/\t/g) || []).length * 8;
    score += (text.match(/<table\b/gi) || []).length * 80;
    score += (text.match(/<tr\b/gi) || []).length * 10;
    score += (text.match(/^\s*\|.+\|\s*$/gm) || []).length * 8;
    score += (text.match(/<p\b|<br\b|<li\b|<ul\b|<ol\b/gi) || []).length * 4;
    if (/TableMinecraft Java|[A-Za-z]BiomeMinecraft IDs|Generated from official/i.test(text) && !/[\n\t]/.test(text)) score -= 60;
    return score;
  },

  ReflowCollapsedLoadedAnswerText: function (text) {
    // Best-effort repair for older saved cards that flattened table answers into
    // one long text node. New saves keep TSV/HTML, but this keeps old cards from
    // opening as an unreadable wall of words.
    let out = String(text || "").replace(/\u00a0/g, " ").trim();
    if (!out || /[\n\t]/.test(out)) return out;
    out = out.replace(/\s+/g, " ");
    out = this.PublicFriendlyAnswerText ? this.PublicFriendlyAnswerText(out) : out;
    out = out.replace(/(This should help!)(?=\S)/i, "$1\n");
    out = out.replace(/(Where To Find [A-Z][A-Za-z0-9 \/-]* Table)(?=Minecraft Java|[A-Z][a-z])/g, "$1\n");
    out = out.replace(/(Minecraft Java [0-9.]+\.)(?=Generated|Here|[A-Z])/gi, "$1\n");
    out = out.replace(/Generated from official[^.]*\./gi, "");
    out = out.replace(/Only [^.]*downloaded Java data[^.]*\./gi, "");

    // Repair the common CraftMaster table headers that older cards saved as a
    // single text node. The repaired text becomes TSV, so FormatAssistantText()
    // renders a real table and Copy stays spreadsheet-friendly.
    out = out
      .replace(/FlowerBiomeMinecraft IDs/gi, "Flower\tBiome\tMinecraft IDs\n")
      .replace(/Wood typeWhere to find it/gi, "Wood type\tWhere to find it\n")
      .replace(/Wood typeWhere to findNotes/gi, "Wood type\tWhere to find\tNotes\n")
      .replace(/Wood TypeWhere To FindNotes/gi, "Wood type\tWhere to find\tNotes\n")
      .replace(/Plank typeMade from/gi, "Plank type\tMade from\n")
      .replace(/Plank typeMade fromNotes/gi, "Plank type\tMade from\tNotes\n")
      .replace(/ItemKind/gi, "Item\tKind\n");

    const flowerNames = [
      "Allium", "Azure Bluet", "Blue Orchid", "Cactus Flower", "Closed Eyeblossom", "Cornflower",
      "Dandelion", "Lilac", "Lily Of The Valley", "Orange Tulip", "Oxeye Daisy", "Pale Hanging Moss",
      "Peony", "Pink Petals", "Pink Tulip", "Poppy", "Red Tulip", "Rose Bush", "Spore Blossom",
      "Sunflower", "Torchflower", "White Tulip", "Wildflowers", "Wither Rose"
    ];
    flowerNames.forEach((name) => {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp("(\\S)(" + esc + ")(?=[A-Z][a-z]|Flower|Deep|Meadow|Plains|minecraft|[A-Za-z])", "g"), "$1\n$2");
    });
    // Split before common item-list names when old one-column TSV answers were
    // saved as plain text. This is only a display repair; source data remains
    // plugin-owned on the backend.
    const itemListNames = [
      "Acacia", "Bamboo", "Birch", "Cherry", "Crimson", "Dark Oak", "Jungle", "Mangrove", "Oak", "Pale Oak", "Spruce", "Warped"
    ];
    itemListNames.forEach((name) => {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp("(\\S)(" + esc + "(?: Wood| Planks| Door| Tree)?)", "g"), "$1\n$2");
    });

    out = out.replace(/(Forests, plains, and lots of starter areas|Birch forests and regular forests|Taiga, snowy taiga, groves, and old growth taiga|Jungle biomes|Savannas|Dark forests|Mangrove swamps|Cherry groves|Pale gardens|Jungles and bamboo jungles|Crimson forests in the Nether|Warped forests in the Nether)(?=[A-Z][a-z])/g, "$1\n");
    out = out.replace(/\bBiome\b\s*\bMinecraft IDs\b/gi, "Biome\tMinecraft IDs");
    out = out.replace(/\n{3,}/g, "\n\n").trim();
    return out;
  },

  NormalizeAssistantPlainText: function (text) {
    // Old saved cards may only have plain text. Remove legacy visible status
    // and provenance lines before the markdown renderer creates paragraphs.
    return this.NormalizeLoadedClarificationText(this.PublicFriendlyAnswerText(this.ReflowCollapsedLoadedAnswerText(String(text || "")))
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n")
      .filter(line => !this.IsHiddenAnswerStatusLine(line))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim());
  },

  NormalizeLoadedClarificationText: function (text) {
    // Some older saved cards stored clarification bubbles as a single paragraph
    // such as "A. FooB. BarC. BazReply...".  Rebuild the compact live shape so
    // loaded conversations get the same spacing and option styling.
    let out = String(text || "").replace(/\u00a0/g, " ").trim();
    if (!out) return out;
    out = out.replace(/\s*(?:Reply with A, B, C,?\s*)?or say it in your own words\.?\s*$/i, "");
    out = out.replace(/(which one did you mean\??)\s+(?=[A-C][.)]\s+)/i, "$1\n");
    out = out.replace(/(pick one:)\s+(?=[A-C][.)]\s+)/i, "$1\n");
    out = out.replace(/\s+([A-C][.)]\s+)/g, "\n$1");
    out = out.replace(/([^\n])([A-C][.)]\s+)/g, "$1\n$2");
    out = out.replace(/\n{3,}/g, "\n\n");
    return out.trim();
  },

  ExtractLoadedMessageBody: function (raw) {
    // Older CONV cards sometimes saved full rendered rows instead of just the
    // bubble body. Pull the inner message content back out so loaded messages
    // do not nest stale rows, metadata, or status wrappers inside a new bubble.
    const text = String(raw || "");
    if (!text) return "";
    if (!/<\/?[a-z][\s\S]*>/i.test(text)) return text;
    try {
      const host = document.createElement("div");
      host.innerHTML = text;
      const node = host.querySelector(".cinter-message__bubble .msg, .cinter-message__bubble, .cmsg__body, .msg, .stream");
      if (node) return node.innerHTML || node.textContent || text;
    } catch (_) { }
    return text;
  },

  InferLoadedAnswerKind: function (message, html, rawText) {
    const explicit = this.NormalizeAnswerKind(message && (message.answer_kind || message.answerKind || message.kind));
    if (explicit) return explicit;
    const ctx = message && message.context && typeof message.context === "object" ? message.context : {};
    const ctxKind = this.NormalizeAnswerKind(ctx.answer_kind || ctx.kind || "");
    if (ctxKind) return ctxKind;
    const reason = String((ctx && ctx.resolution_reason) || message.resolution_reason || "").toLowerCase();
    if (reason.indexOf("clarification") >= 0 || message.clarification) return "clarification";
    if (message.function_name || message.function_funnel || message.rewritten_prompt || message.function_rewrite) return "verified";
    if (message.rag_skipped === true || reason.indexOf("low_evidence") >= 0 || reason.indexOf("wrong_card") >= 0 || reason.indexOf("speed_values_unavailable") >= 0 || reason.indexOf("identity") >= 0) return "conversation";

    const probe = String(rawText || html || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").trim();
    if (/^I[’']?m not sure which one you mean/i.test(probe) || /pick one\s*:/i.test(probe)) return "clarification";
    if (/official Java datagen records|model memory|local official|This answer assembled from|This is from/i.test(probe)) return "verified";
    return "conversation";
  },

  GetLoadedMessageRawBody: function (role, message) {
    // Assistant messages saved by older builds often have both plain text and
    // rendered HTML. Prefer rendered body for assistants because plain text from
    // tables can be collapsed into unreadable paragraphs in old JSON payloads.
    const m = (message && typeof message === "object") ? message : {};
    const candidates = [];
    const addCandidate = (value) => {
      if (value === undefined || value === null) return;
      const text = String(value);
      if (text.trim()) candidates.push(text);
    };
    if (String(role || "").toLowerCase() === "assistant") {
      // Prefer the representation that still has rows, tabs, markdown, or HTML
      // structure. This fixes reloads where an old rendered HTML field survived
      // as one flattened paragraph even though another field had usable rows.
      addCandidate(m.html);
      addCandidate(m.rendered_html);
      addCandidate(m.rendered);
      addCandidate(m.body);
      addCandidate(m.stream);
      addCandidate(m.text);
      addCandidate(m.content);
      addCandidate(m.message);
      addCandidate(m.response);
      if (!candidates.length) return "";
      candidates.sort((a, b) => this.LoadedMessageFormatScore(b) - this.LoadedMessageFormatScore(a));
      return candidates[0] || "";
    }
    return (m.text || m.content || m.message || m.html || m.stream || m.response || "");
  },

  PublicFriendlyRewriteQuestion: function (rewritten, fallback) {
    let text = String(rewritten || fallback || "").trim();
    text = text
      .replace(/^\s*(?:the\s+)?user\s+seems\s+to\s+want\s+to\s+know\s*:\s*/i, "")
      .replace(/^\s*minecraft\.[a-z0-9_.]+\s*:\s*/i, "");
    text = text.replace(/\s+/g, " ").trim();
    if (!text) return "";
    if (!/[?.!]$/.test(text)) text += "?";
    return text;
  },

  PublicFriendlyAnswerText: function (text) {
    return String(text || "")
      // Function names are routing/debug text. Never show them in kid-facing UI.
      .replace(/User seems to want to know:\s*minecraft\.[a-z0-9_.]+\s*:\s*/gi, "")
      .replace(/(?:^|\n)\s*minecraft\.[a-z0-9_.]+\s*:\s*/gi, "\n")
      .replace(/minecraft\.recipe\.craft/gi, "")
      .replace(/minecraft\.resource\.find/gi, "")
      .replace(/minecraft\.table\.lookup/gi, "")
      .replace(/minecraft\.glossary\.explain/gi, "")
      .replace(/minecraft\.scenario\.playbook/gi, "")
      .replace(/minecraft\.[a-z0-9_.]+/gi, "")
      .replace(/Biome evidence/gi, "Biome")
      .replace(/Worldgen feature evidence/gi, "Minecraft IDs")
      .replace(/Worldgen features/gi, "Minecraft IDs")
      .replace(/worldgen configured features/gi, "Minecraft IDs")
      .replace(/configured feature/gi, "Minecraft ID")
      .replace(/worldgen/gi, "Minecraft")
      .replace(/configured features/gi, "Minecraft IDs")
      .replace(/downloaded records/gi, "Minecraft data")
      .replace(/official Java datagen records/gi, "Minecraft data")
      .replace(/feature evidence/gi, "Minecraft IDs")
      .replace(/evidence/gi, "")
      .replace(/biome feature lists/gi, "biome lists")
      .replace(/User seems to want to know:\s*/gi, "")
      .replace(/Generated from official[^.]*\.\s*/gi, "")
      .replace(/Only [^.]*downloaded Java data[^.]*\.?/gi, "")
      .replace(/downloaded Java data/gi, "Minecraft data")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  },

  HtmlToPlainText: function (html) {
    try {
      const host = document.createElement("div");
      host.innerHTML = String(html || "");
      host.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
      host.querySelectorAll("p,div,li,tr,h1,h2,h3,h4,h5,h6").forEach(node => {
        node.appendChild(document.createTextNode("\n"));
      });
      return host.textContent || "";
    } catch (_) {
      return String(html || "").replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]+>/g, " ");
    }
  },

  LooksLikeCollapsedLoadedAnswer: function (value) {
    const text = String(value || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").trim();
    if (!text || /[\n\t]/.test(text)) return false;
    return /TableMinecraft Java|This should help!\s*Where To Find|BiomeMinecraft IDs|FlowerBiome|Wood typeWhere to find|Plank typeMade from/i.test(text);
  },

  RenderLoadedMessageHtml: function (role, message) {
    const rawBody = this.ExtractLoadedMessageBody(this.GetLoadedMessageRawBody(role, message));
    if (role !== "assistant") return this.EscapeHtml(String(rawBody || ""));
    const looksRendered = /<\/?(?:p|div|ul|ol|li|table|br|span|strong|em|h[1-6])\b/i.test(String(rawBody));
    if (looksRendered && this.LooksLikeCollapsedLoadedAnswer(rawBody)) {
      return this.FormatAssistantText(this.NormalizeAssistantPlainText(this.HtmlToPlainText(rawBody)));
    }
    if (looksRendered) return this.NormalizeRenderedMessageHtml(rawBody);
    const loadedKind = this.InferLoadedAnswerKind ? this.InferLoadedAnswerKind(message || {}, "", rawBody) : "";
    return this.FormatAssistantText(this.NormalizeAssistantPlainText(rawBody), { answer_kind: loadedKind });
  },

  FormatAssistantText: function (text, options) {
    // Cinter chat streams plain text from the backend.  Render the small
    // markdown subset the assistant uses for checklist/table answers while
    // escaping all user/model text first.  Clarification choices deliberately
    // stay as plain A/B/C lines; only real table/list answers get converted to
    // spreadsheet-friendly HTML tables.
    options = options || {};
    const answerKind = this.NormalizeAnswerKind ? this.NormalizeAnswerKind(options.answer_kind || options.answerKind || options.kind || "") : String(options.answer_kind || options.kind || "");
    const raw = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const renderAsPlainChoice = answerKind === "clarification" || (this.LooksLikeClarificationChoiceText && this.LooksLikeClarificationChoiceText(raw, { answer_kind: answerKind }));
    const lines = raw.split("\n");
    const out = [];
    let inList = false;
    let tableBuffer = [];
    let tsvBuffer = [];

    const flushList = () => { if (inList) { out.push("</ul>"); inList = false; } };
    const renderTableRows = (rows, splitFn, separatorRowTest) => {
      if (!rows.length) return;
      flushList();
      out.push('<table class="cinter-md-table">');
      rows.forEach((row, idx) => {
        const cells = splitFn(row);
        if (idx === 1 && separatorRowTest && cells.every(separatorRowTest)) return;
        const tag = idx === 0 ? "th" : "td";
        out.push("<tr>" + cells.map(c => `<${tag}>${this.FormatInlineMarkdown(String(c || "").trim())}</${tag}>`).join("") + "</tr>");
      });
      out.push("</table>");
    };
    const flushTable = () => {
      if (!tableBuffer.length) return;
      const rows = tableBuffer.map(row => row.trim()).filter(Boolean);
      tableBuffer = [];
      renderTableRows(rows, row => row.replace(/^\||\|$/g, "").split("|").map(c => c.trim()), c => /^:?-{3,}:?$/.test(c));
    };
    const flushTsv = () => {
      if (!tsvBuffer.length) return;
      const rows = tsvBuffer.map(row => row.trim()).filter(Boolean);
      tsvBuffer = [];
      renderTableRows(rows, row => row.split("\t").map(c => c.trim()), null);
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!renderAsPlainChoice && trimmed.indexOf("|") >= 0 && /^\|?.+\|.+/.test(trimmed)) {
        flushTsv();
        tableBuffer.push(trimmed);
        continue;
      }
      if (!renderAsPlainChoice && trimmed.indexOf("\t") >= 0) {
        flushTable();
        tsvBuffer.push(trimmed);
        continue;
      }
      flushTable();
      flushTsv();
      if (!trimmed) { flushList(); continue; }
      if (this.IsHiddenAnswerStatusLine(trimmed)) { flushList(); continue; }
      const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (heading) {
        flushList();
        const level = Math.min(3, heading[1].length + 2);
        out.push(`<h${level} class="cinter-md-heading">${this.FormatInlineMarkdown(heading[2])}</h${level}>`);
        continue;
      }
      const bullet = trimmed.match(/^[-*]\s+(.+)$/);
      if (bullet) {
        if (!inList) { out.push('<ul class="cinter-md-list">'); inList = true; }
        out.push(`<li>${this.FormatInlineMarkdown(bullet[1])}</li>`);
        continue;
      }
      const letteredChoice = trimmed.match(/^([A-C])[.)]\s+(.+)$/i);
      if (letteredChoice && !renderAsPlainChoice) {
        if (!inList) { out.push('<ul class="cinter-md-list cinter-md-choices">'); inList = true; }
        out.push(`<li><strong>${this.EscapeHtml(letteredChoice[1].toUpperCase())}.</strong> ${this.FormatInlineMarkdown(letteredChoice[2])}</li>`);
        continue;
      }
      const numbered = trimmed.match(/^\d+[.)]\s+(.+)$/);
      if (numbered) {
        if (!inList) { out.push('<ul class="cinter-md-list">'); inList = true; }
        out.push(`<li>${this.FormatInlineMarkdown(numbered[1])}</li>`);
        continue;
      }
      flushList();
      out.push(`<p class="cinter-md-p">${this.FormatInlineMarkdown(trimmed)}</p>`);
    }
    flushTable();
    flushTsv();
    flushList();
    return out.join("");
  },

  HandleEvent: function (cinter, event_info) {
    try {
      if (!event_info) return false

      if (event_info.type == "enter") {
        this.LoadPanelSamples()
        var installedService = window.CinterForgeSteam && window.CinterForgeSteam.installedContent;
        var self = this;
        Promise.resolve(installedService && typeof installedService.loadManifest === "function" ? installedService.loadManifest(false) : null).then(function () {
          var options = self.GetConversationTypeOptions ? self.GetConversationTypeOptions() : [];
          var requested = self.GetConversationType ? self.GetConversationType() : "CONV-CINTER";
          var allowed = options.map(function (option) { return String(option.value || "").toUpperCase(); });
          if (allowed.indexOf(String(requested || "").toUpperCase()) < 0) requested = allowed[0] || "CONV-CINTER";
          return self.UsePlugin(requested);
        }).catch(function (error) { console.warn("[Cinter] installed menu initialization failed", error); });
        this.bindDrawerToggles()
        this.bindChatSend()
        this.BindMessageActions && this.BindMessageActions()
        this.syncDrawerAriaFromClasses()

        this.gCinter.UpdateStatus("Cinter is ready")
        return true
      }

    } catch (e) {
      console.error("Cinter Workspace HandleEvent error", e)
    }
    return false
  },
};


// // If navigation is happening, you'll see it.
// window.addEventListener("beforeunload", () => console.log("[NAV] beforeunload"));
// document.addEventListener("click", (e) => {
//   const a = e.target.closest?.("a");
//   if (a) console.log("[CLICK] link:", a.href, "target=", a.target);
// }, true);

// // Catch window.open usage (some libs still use it)
// const _open = window.open;
// window.open = function (...args) {
//   console.log("[WINDOW.OPEN]", ...args);
//   return null; // block
// };


/*
Cinter first-class CONV wiring.
This override keeps the original UI/rendering code and replaces only the old
/Code/API/Chat/chat.py live path with /cinter.chat plus CONV card persistence.
*/
; (function () {
  if (typeof CinterWorkspace === "undefined" || !CinterWorkspace.prototype) return;
  var P = CinterWorkspace.prototype;

  function assistantRegistryEntries(visibleOnly) {
    var steamContent = window.CinterForgeSteam && window.CinterForgeSteam.installedContent;
    if (!steamContent || typeof steamContent.getAssistants !== "function") return [];
    return steamContent.getAssistants(visibleOnly !== false);
  }

  function assistantRegistryEntry(type) {
    var wanted = String(type || "").toUpperCase();
    var entries = assistantRegistryEntries(false);
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i] || {};
      var runtime = entry.runtime || {};
      if (String(runtime.conv_type || "").toUpperCase() === wanted ||
        String(entry.assistant_id || "").toUpperCase() === wanted) return entry;
    }
    return null;
  }

  function convPluginConfigs() {
    // The Cinter workspace owns conversation routing.  Template renderers are
    // optional: chat must not depend on Forge or on a global CONVPlugin alias.
    // Minecraft and Cinter have distinct constructors, so never read whichever
    // constructor happened to load last.
    var cinter = window.CinterConversationPlugin;
    var minecraft = window.CraftmasterConversationPlugin;
    var configs = {};
    if (cinter && cinter.Configs) {
      Object.assign(configs, cinter.Configs);
    }
    if (minecraft && minecraft.Configs) {
      Object.assign(configs, minecraft.Configs);
    }
    return configs;
  }

  function cfg(type) {
    var key = String(type || "CONV-CINTER").toUpperCase();
    var entry = assistantRegistryEntry(key);
    if (!entry || !entry.runtime) throw new Error("CinterSteam Assistant Registry has no entry for " + key);
    var runtime = entry.runtime || {};
    var pluginCfg = convPluginConfigs()[key] || {};
    return Object.assign({}, runtime, pluginCfg, {
      assistantId: entry.assistant_id,
      label: pluginCfg.label || pluginCfg.displayLabel || pluginCfg.display_label || runtime.label || entry.name || entry.assistant_id,
      title: pluginCfg.title || runtime.title || entry.name || entry.assistant_id,
      rag: pluginCfg.rag || runtime.rag || "",
      data: pluginCfg.data || runtime.data || "",
      game: pluginCfg.game || runtime.game || entry.assistant_id,
      pack: pluginCfg.pack || runtime.rag_pack || "",
      ragEnabled: pluginCfg.ragEnabled != null ? !!pluginCfg.ragEnabled : !!runtime.rag_required,
      ragAvailable: entry.rag_available === true,
      installed: entry.installed === true,
      visible: entry.visible === true
    });
  }


  function normalizeLegacyConvType(value) {
    var key = String(value || "CONV-CINTER").toUpperCase().trim();
    var aliases = { "CONV-CNTR": "CONV-CINTER", "CNTR": "CONV-CINTER", "CINTER": "CONV-CINTER", "CONV": "CONV-CINTER" };
    return aliases[key] || key;
  }

  function isKnownConvType(type) {
    return !!assistantRegistryEntry(String(type || "").toUpperCase());
  }

  function conversationTypeOptions() {
    return assistantRegistryEntries(true).map(function (entry) {
      var runtime = entry.runtime || {};
      return { value: String(runtime.conv_type || "").toUpperCase(), label: runtime.label || entry.name || entry.assistant_id };
    }).filter(function (option) { return !!option.value; });
  }
  P.GetConversationTypeOptions = conversationTypeOptions;

  var FALLBACK_PERSONALITY_OPTIONS = [
    { value: "off", label: "No Flavor" },
    { value: "plain", label: "Helpful" },
    { value: "playful_light", label: "Playful Light" },
    { value: "adventure_guide", label: "Adventure Guide" },
    { value: "coach", label: "Friendly Coach" },
    { value: "big_arcade_host", label: "BIG: Arcade Host" },
    { value: "big_dungeon_master", label: "BIG: Dungeon Master" },
    { value: "big_mad_scientist", label: "BIG: Mad Scientist" },
    { value: "big_roast_helpful", label: "BIG: Roast Me, Then Help" },
    { value: "big_saturday_morning", label: "BIG: Saturday Morning Cartoon" }
  ];


  function convDataCodeFromUCI(uci) {
    var m = String(uci || "").match(/^[A-Za-z0-9]{6}CONV\d{8}([A-Z0-9]+)#/);
    return m ? m[1] : "";
  }
  function encodeCardUrlHash(url) {
    // UCI filenames contain '#'. Browsers treat a raw # in an <img src> as a
    // fragment separator, so always encode it when building card image URLs.
    return String(url || "").replace(/#/g, "%23");
  }

  function desktopConversationCardURL(url) {
    return (window.CINTERFORGE_HOST_MODE === "Terminal" || window.CINTERFORGE_DESKTOP_HOST === true) && String(url || "").startsWith("/user?")
      ? "/card-service" + url : url;
  }

  function conversationCardUrl(uci, base) {
    try {
      if (!uci || typeof UCI !== "function") return "";
      return encodeCardUrlHash(new UCI(String(uci)).getURL(base || (window.Cinter && window.Cinter.viewerServiceBase) || ""));
    } catch (_) {
      return "";
    }
  }
  function safeJsonParse(text, fallback) { try { return JSON.parse(text); } catch (_) { return fallback; } }
  function stripHtml(html) {
    // Preserve answer structure when mirroring live chat into WorkingJson.
    // textContent on a table collapses every cell together, which made reloaded
    // CONV cards unreadable and broke spreadsheet-style copy for old rows.
    var div = document.createElement("div");
    div.innerHTML = String(html || "");
    Array.prototype.slice.call(div.querySelectorAll("script,style,.cinter-message__meta,.cinter-message__actions,.cinter-answer-badge")).forEach(function (node) {
      if (node && node.parentNode) node.parentNode.removeChild(node);
    });
    var blocks = [];
    function cleanText(node) {
      return String((node && (node.textContent || node.innerText)) || "")
        .replace(/\u00a0/g, " ")
        .replace(/[\t\r\n]+/g, " ")
        .replace(/\s{2,}/g, " ")
        .trim();
    }
    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        var t = String(node.nodeValue || "").replace(/\s{2,}/g, " ").trim();
        if (t) blocks.push(t);
        return;
      }
      if (node.nodeType !== 1) return;
      var tag = String(node.tagName || "").toLowerCase();
      if (tag === "table") {
        Array.prototype.slice.call(node.querySelectorAll("tr")).forEach(function (tr) {
          var cells = Array.prototype.slice.call(tr.querySelectorAll("th,td")).map(cleanText);
          if (cells.length) blocks.push(cells.join("\t"));
        });
        blocks.push("");
        return;
      }
      if (tag === "ul" || tag === "ol") {
        Array.prototype.slice.call(node.children || []).forEach(function (li) {
          if (String(li.tagName || "").toLowerCase() === "li") blocks.push("- " + cleanText(li));
          else walk(li);
        });
        blocks.push("");
        return;
      }
      if (tag === "br") { blocks.push(""); return; }
      if (/^(p|div|section|article|header|footer|h[1-6])$/.test(tag)) {
        var before = blocks.length;
        Array.prototype.slice.call(node.childNodes || []).forEach(walk);
        if (blocks.length === before) {
          var text = cleanText(node);
          if (text) blocks.push(text);
        }
        blocks.push("");
        return;
      }
      Array.prototype.slice.call(node.childNodes || []).forEach(walk);
    }
    Array.prototype.slice.call(div.childNodes || []).forEach(walk);
    return blocks.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function messageHtmlForPayload(m) {
    var html = String((m && (m.stream || m.html)) || "").trim();
    if (!html) return "";
    if (P.NormalizeRenderedMessageHtml) html = P.NormalizeRenderedMessageHtml(html);
    return html;
  }

  P.GetConversationType = function () {
    // currentConvType is the authoritative assistant selection.  values.conv_type
    // is a rendered-control mirror and can briefly retain the previous assistant
    // while the right panel is being rebuilt.  Preferring that stale mirror sent
    // Cinter conversations to the CONV-CINTER backend even though the UI showed Cinter.
    var selected = String(this.currentConvType || "").toUpperCase();
    if (isKnownConvType(selected)) return selected;
    selected = String(this.values && this.values.conv_type || "").toUpperCase();
    return isKnownConvType(selected) ? selected : "CONV-CINTER";
  };

  P.SetConversationType = function (convType, options) {
    options = options || {};
    var nextType = normalizeLegacyConvType(convType);
    if (!isKnownConvType(nextType)) nextType = "CONV-CINTER";
    var previousType = String(this.currentConvType || (this.values && this.values.conv_type) || "").toUpperCase();
    this.currentConvType = nextType;
    this.values = this.values || {};
    this.values.conv_type = this.currentConvType;
    var c = cfg(this.currentConvType);
    this.values.rag_enabled = c.ragEnabled ? "1" : "0";
    this.values.rag_pack_ids = c.pack || "";
    this.values.rag_publisher = c.rag;
    this.values.rag_name = c.rag;
    this.values.data_code = c.data;
    this.values.data = c.data;
    this.values.game = c.game;
    this.values._conv_defaults_for = this.currentConvType;
    // A CONV UCI encodes the Data segment (CNTR/SCRY/YGDB/PTCG/CRFT).  Switching
    // modes should create a new CONV card instead of overwriting a card whose
    // UCI has a different data segment.  Loading an existing card opts out.
    if (!options.preserveUci && previousType && previousType !== this.currentConvType) {
      this.currentConversationUCI = "";
      this.currentConversationCardUrl = "";
      this.RenderActiveConversationThumbnail && this.RenderActiveConversationThumbnail();
    }
  };

  P.EnsureConversationDefaultsForCurrentType = function () {
    var convType = this.GetConversationType();
    if (!this.values || this.values._conv_defaults_for !== convType) this.SetConversationType(convType, { preserveUci: true });
    return cfg(convType);
  };

  P.BuildBuiltinConversationPlugin = function (convType) {
    var c = cfg(convType);
    return {
      plugin: {
        id: c.label,
        name: c.title,
        description: "Saved Cinter CONV card conversation.",
        python: "cinter.chat"
      },
      panels: {
        right: [
          {
            type: "section", id: "conversation", title: "Conversation", open: true, controls: [
              {
                type: "select", id: "conv_type", label: "Conversation Type", default: this.GetConversationType(), bind: "input.conv_type", options: conversationTypeOptions()
              },
              { type: "select", id: "personality_id", label: "Personality", default: (this.values && this.values.personality_id) || "playful_light", bind: "input.personality_id", options: FALLBACK_PERSONALITY_OPTIONS },
              { type: "text", id: "conversation_title", label: "Title", default: c.title, bind: "input.title" },
              { type: "text", id: "conversation_summary", label: "Summary", default: "", bind: "input.summary" }
            ]
          },
          {
            type: "section", id: "model", title: "Model", open: true, controls: [
              { type: "select", id: "response_mode", label: "Response Mode", default: "auto", bind: "input.response_mode", options: [{ value: "auto", label: "Auto (use RAG setting)" }, { value: "llm", label: "LLM (direct)" }] },
              { type: "select", id: "model_preset", label: "Local Model", default: "", bind: "input.model_preset", options: [{ value: "", label: "Loading models..." }] },
              { type: "number", id: "temperature", label: "Temperature", default: 0.7, bind: "input.temperature", range: [0, 2, 0.1] },
              { type: "number", id: "max_tokens", label: "Max Tokens", default: 1024, bind: "input.max_tokens", range: [64, 8192, 64] }
            ]
          },
          {
            type: "section", id: "rag", title: "RAG", open: true, controls: [
              { type: "checkbox", id: "rag_enabled", label: "Use Local RAG", default: c.ragEnabled, bind: "input.rag_enabled" },
              { type: "text", id: "rag_publisher", label: "RAG", default: c.rag, bind: "input.rag_publisher" },
              { type: "text", id: "data_code", label: "Data", default: c.data, bind: "input.data_code" },
              { type: "text", id: "rag_pack_ids", label: "RAG Pack IDs", default: c.pack, bind: "input.rag_pack_ids" },
              { type: "text", id: "rag_status", label: "RAG Status", default: c.ragEnabled ? "Checking..." : "Disabled", bind: "input.rag_status" }
            ]
          }
        ]
      }
    };
  };

  var oldCapture = P.CaptureControlValue;
  P.CaptureControlValue = function (el, ctrlMeta) {
    if (oldCapture) oldCapture.call(this, el, ctrlMeta);
    var id = el && (el.id || el.name);
    if (id === "conv_type") {
      this.SetConversationType(el.value || "CONV-CINTER");
      this.UsePlugin(this.currentConvType);
    }
    if (id === "personality_id") {
      this.values = this.values || {};
      this.values.personality_id = String(el.value || "");
      try {
        var key = "cinter.personality." + (this.GetConversationType ? this.GetConversationType() : (this.currentConvType || "CONV-CINTER"));
        window.localStorage && window.localStorage.setItem(key, this.values.personality_id);
        window.localStorage && window.localStorage.setItem("cinter.personality.last", this.values.personality_id);
      } catch (_) { }
      this.SaveCurrentConversationCardWithCompositor && this.SaveCurrentConversationCardWithCompositor({ reason: "personality-change" }).catch(function (e) { console.warn("[Cinter] personality autosave failed", e); });
    }
    if (id === "rag_enabled" || id === "rag_pack_ids" || id === "rag_publisher" || id === "data_code") {
      this.RefreshRagStatus && this.RefreshRagStatus();
    }
  };

  P.UsePlugin = async function (pluginId) {
    var convType = String(pluginId || this.GetConversationType() || "CONV-CINTER").toUpperCase();
    if (convType === "CHAT") convType = "CONV-CINTER";
    this.SetConversationType(convType);
    var pluginJson = this.BuildBuiltinConversationPlugin(convType);
    this.currentPlugin = pluginJson;
    this.HydrateDefaults(pluginJson);
    this.SetStage(pluginJson);
    this.RenderRightPanel(pluginJson);
    await this.PopulatePersonalitySelect();
    await this.EnsureGenerativeModelsManifest();
    this.PopulateModelSelect();
    this.RefreshRagStatus && this.RefreshRagStatus();
    if (!this.messages || !this.messages.length) this.ResetChat(pluginJson);
  };

  P.ReadEmbeddedPersonalityConfig = function () {
    var node = document.getElementById('cinter-personalities-json');
    if (!node) return null;
    var text = String(node.textContent || '').trim();
    if (!text) return null;
    try {
      var parsed = JSON.parse(text);
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
      console.warn('[Cinter] embedded personality JSON could not be parsed', e && e.message ? e.message : e);
      return null;
    }
  };

  P.EnsurePersonalityConfig = async function () {
    if (this.personalityConfig) return this.personalityConfig;
    if (this.personalityConfigPromise) return this.personalityConfigPromise;
    var self = this;
    this.personalityConfigPromise = (async function () {
      var config = self.ReadEmbeddedPersonalityConfig && self.ReadEmbeddedPersonalityConfig();
      if (!config) {
        try {
          // Fallback for older dev/site bundles. The preferred source is the
          // Hugo data file embedded into the page by layouts/workspace/cinter.html.
          var response = await fetch('/Code/Workspaces/Cinter/cinter_personalities.json', { cache: 'no-store' });
          if (!response.ok) throw new Error('HTTP ' + response.status);
          config = await response.json();
        } catch (e) {
          console.warn('[Cinter] personality menu JSON unavailable; using fallback labels', e && e.message ? e.message : e);
          config = { default_personality: 'playful_light', ui_order: FALLBACK_PERSONALITY_OPTIONS.map(function (o) { return o.value; }), personalities: {} };
        }
      }
      self.personalityConfig = config || {};
      return self.personalityConfig;
    })();
    return this.personalityConfigPromise;
  };

  P.PersonalityOptionsFromConfig = function (config) {
    config = config || {};
    var personalities = (config.personalities && typeof config.personalities === 'object') ? config.personalities : {};
    var order = Array.isArray(config.ui_order) ? config.ui_order.slice() : Object.keys(personalities);
    if (!order.length) return FALLBACK_PERSONALITY_OPTIONS.slice();
    var seen = {};
    var options = [];
    order.forEach(function (id) {
      id = String(id || '').trim();
      if (!id || seen[id]) return;
      seen[id] = true;
      var p = personalities[id] || {};
      if (p.enabled === false && id !== 'off') return;
      if (p.kid_safe === false) return;
      options.push({ value: id, label: String(p.label || id) });
    });
    Object.keys(personalities).forEach(function (id) {
      if (seen[id]) return;
      var p = personalities[id] || {};
      if (p.enabled === false && id !== 'off') return;
      if (p.kid_safe === false) return;
      options.push({ value: id, label: String(p.label || id) });
    });
    return options.length ? options : FALLBACK_PERSONALITY_OPTIONS.slice();
  };

  P.GetPersistedPersonalityId = function (fallback) {
    var value = String((this.values && this.values.personality_id) || "").trim();
    if (value) return value;
    try {
      var convType = this.GetConversationType ? this.GetConversationType() : (this.currentConvType || "CONV-CINTER");
      value = String((window.localStorage && window.localStorage.getItem("cinter.personality." + convType)) || "").trim();
      if (value) return value;
      value = String((window.localStorage && window.localStorage.getItem("cinter.personality.last")) || "").trim();
      if (value) return value;
    } catch (_) { }
    return String(fallback || "playful_light");
  };

  P.PopulatePersonalitySelect = async function () {
    var select = document.getElementById('personality_id');
    if (!select) return;
    var configuredDefault = String((this.personalityConfig && this.personalityConfig.default_personality) || 'playful_light');
    var previous = this.GetPersistedPersonalityId ? this.GetPersistedPersonalityId(select.value || configuredDefault) : String((this.values && this.values.personality_id) || select.value || configuredDefault);
    var config = await this.EnsurePersonalityConfig();
    var options = this.PersonalityOptionsFromConfig(config);
    select.innerHTML = '';
    options.forEach(function (o) {
      var opt = document.createElement('option');
      opt.value = String(o.value || '');
      opt.textContent = String(o.label || o.value || 'Personality');
      select.appendChild(opt);
    });
    configuredDefault = String(config.default_personality || configuredDefault || 'playful_light');
    select.value = previous || configuredDefault;
    if (!select.value) select.value = configuredDefault;
    if (!select.value && options[0]) select.value = String(options[0].value || '');
    this.values.personality_id = select.value;
  };

  P.EnsureGenerativeModelsManifest = async function () {
    var convType = this.GetConversationType();
    if (this.generativeModelsManifest && this.generativeModelsManifest.__convType === convType) return this.generativeModelsManifest;

    // Model inventory is app-owned. CONV cards/plugins may request a model role
    // or default id, but they must not carry their own generative_models.json.
    // Ask the backend for the single app-level manifest used by all workspaces.
    var manifest = null;
    try {
      var service = window.CinterForgeSteam && window.CinterForgeSteam.installedContent;
      if (!service || typeof service.loadFilteredModelManifest !== "function") {
        throw new Error("CinterSteam installed-content service is unavailable");
      }
      manifest = await service.loadFilteredModelManifest({ workspace: "Cinter", conv_type: convType }, "llm", false);
    } catch (e) {
      console.warn("[Cinter] CinterSteam installed LLM inventory lookup failed", { convType: convType, error: e && e.message ? e.message : String(e) });
    }

    if (!manifest || !Array.isArray(manifest.buckets)) {
      console.warn("[Cinter] No app generative_models.json found", { convType: convType });
      manifest = { buckets: [], defaults: {}, __convType: convType, __source: "missing-app-model-manifest" };
    } else {
      manifest.__convType = convType;
      manifest.__source = manifest.__source || "app-model-manifest";
    }
    this.generativeModelsManifest = manifest;
    return manifest;
  };

  P.GetLLMModelOptions = function () {
    var manifest = this.generativeModelsManifest || {};
    var out = [];
    (manifest.buckets || []).forEach(function (bucket) {
      (bucket.models || []).forEach(function (m) {
        if (String(m.selection_kind || "").toLowerCase() !== "llm") return;
        out.push(m);
      });
    });
    return out;
  };

  P.ParseModelSizeBytes = function (value) {
    var text = String(value || "").replace(/,/g, "").trim().toLowerCase();
    var match = text.match(/([0-9]+(?:\.[0-9]+)?)\s*([kmgt]?b)/);
    if (!match) return 0;
    var amount = parseFloat(match[1] || "0") || 0;
    var unit = match[2] || "b";
    var scale = { b: 1, kb: 1024, mb: 1024 * 1024, gb: 1024 * 1024 * 1024, tb: 1024 * 1024 * 1024 * 1024 }[unit] || 1;
    return amount * scale;
  };

  P.ScoreLLMModelForDefault = function (model) {
    model = model || {};
    var availableRaw = String(model.available);
    var available = availableRaw === "" || !/^(false|0|no|off)$/i.test(availableRaw);
    var size = this.ParseModelSizeBytes(model.size);
    var text = [model.id, model.name, model.model_file_path, model.model_path].join(" ").toLowerCase();
    var precision = 0;
    if (text.indexOf("f16") >= 0 || text.indexOf("fp16") >= 0) precision = 500;
    else if (text.indexOf("q8") >= 0) precision = 400;
    else if (text.indexOf("q6") >= 0) precision = 300;
    else if (text.indexOf("q5") >= 0) precision = 200;
    else if (text.indexOf("q4") >= 0) precision = 100;
    return (available ? 100000000 : 0) + size + precision + (model.tested ? 50 : 0);
  };

  P.GetBestLLMDefaultId = function (options) {
    options = options || this.GetLLMModelOptions();
    if (!options || !options.length) return "";
    var best = options[0];
    var bestScore = this.ScoreLLMModelForDefault(best);
    for (var i = 1; i < options.length; i++) {
      var score = this.ScoreLLMModelForDefault(options[i]);
      if (score > bestScore) {
        best = options[i];
        bestScore = score;
      }
    }
    return String((best && (best.id || best.value || best.name)) || "");
  };

  P.PopulateModelSelect = function () {
    var select = document.getElementById("model_preset");
    if (!select) return;
    var options = this.GetLLMModelOptions();
    select.innerHTML = "";
    if (!options.length) {
      var empty = document.createElement("option"); empty.value = ""; empty.textContent = "No LLM models found"; select.appendChild(empty); return;
    }
    var defaultId = String((this.generativeModelsManifest.defaults || {}).llm_model_id || this.GetBestLLMDefaultId(options) || options[0].id || options[0].value || "");
    for (var i = 0; i < options.length; i++) {
      var m = options[i] || {};
      var opt = document.createElement("option");
      opt.value = String(m.id || m.value || m.name || "");
      opt.textContent = String(m.name || m.id || opt.value);
      select.appendChild(opt);
    }
    var desired = this.values.model_preset || defaultId;
    select.value = desired;
    if (!select.value && defaultId) select.value = defaultId;
    if (!select.value && options[0]) select.value = String(options[0].id || options[0].value || options[0].name || "");
    this.values.model_preset = select.value;
    if (select.value) {
      try { select.dispatchEvent(new Event("change", { bubbles: true })); } catch (_) { }
    }
  };

  P.AddLLMContractFields = function (fields) {
    fields = fields || {};
    var options = this.GetLLMModelOptions();
    var selectedId = String(this.values && this.values.model_preset || (this.generativeModelsManifest && this.generativeModelsManifest.defaults && this.generativeModelsManifest.defaults.llm_model_id) || this.GetBestLLMDefaultId(options) || "");
    var model = null;
    for (var i = 0; i < options.length; i++) {
      var o = options[i] || {};
      if (String(o.id || o.value || "") === selectedId || String(o.name || "") === selectedId) { model = o; break; }
    }
    model = model || options[0] || null;
    if (!model) {
      // Leave the strict text contract blank. The backend will resolve the same
      // installed manifest and either select the default LLM or return a clear
      // manifest/model error. Do not send runtime=gguf with an empty id.
      return fields;
    }
    fields.llm_model_runtime = String(model.model_runtime || model.runtime || "gguf");
    fields.llm_model_id = String(model.id || model.value || selectedId || "");
    fields.llm_model_name = String(model.name || model.id || "");
    fields.llm_model_path = String(model.model_file_path || model.modelFilePath || model.model_path || model.modelPath || "");
    return fields;
  };


  P.GetRagEnabledForCurrentType = function () {
    var c = cfg(this.GetConversationType());
    var raw = this.values && Object.prototype.hasOwnProperty.call(this.values, "rag_enabled") ? this.values.rag_enabled : (c.ragEnabled ? "1" : "0");
    if (raw === true) return true;
    if (raw === false) return false;
    return String(raw || "").toLowerCase() !== "0" && String(raw || "").toLowerCase() !== "false" && String(raw || "").toLowerCase() !== "off";
  };

  P.SetRagStatusText = function (text, status) {
    var value = String(text || "RAG status unknown");
    this.values = this.values || {};
    this.values.rag_status = value;
    var el = document.getElementById("rag_status");
    if (el) {
      try { el.value = value; } catch (_) { }
      try { el.title = value; } catch (_) { }
      try { el.dataset.ragState = status && status.state ? String(status.state) : "unknown"; } catch (_) { }
    }
  };

  P.RefreshRagStatus = async function () {
    var c = this.EnsureConversationDefaultsForCurrentType();
    var enabled = this.GetRagEnabledForCurrentType();
    var packs = String(this.values && this.values.rag_pack_ids || c.pack || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean);
    if (!enabled) {
      this.SetRagStatusText("Disabled: " + (packs.join(", ") || c.pack || "local RAG"), { state: "disabled" });
      return;
    }
    this.SetRagStatusText("Checking: " + (packs.join(", ") || c.pack || "local RAG"), { state: "checking" });
    try {
      var r = await fetch("/rag.status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conv_type: this.GetConversationType(), packs: packs, game: c.game, enabled: enabled })
      });
      var data = await r.json();
      if (!data || !data.ok) throw new Error(data && data.error || "rag.status failed");
      var text = data.message || (String(data.state || "unknown") + ": " + (packs.join(", ") || c.pack || "local RAG"));
      if (data.state === "loaded") text = "Loaded: " + (packs.join(", ") || c.pack) + " • " + (data.records || 0) + " records" + (data.last_hits ? " • hits=" + data.last_hits : "");
      if (data.state === "missing") text = "Missing: " + (packs.join(", ") || c.pack) + " not found in CONV payloads";
      if (data.state === "empty") text = "Empty: " + (packs.join(", ") || c.pack) + " has no records";
      this.SetRagStatusText(text, data);
    } catch (e) {
      console.warn("[CinterRAG] status failed", e);
      this.SetRagStatusText("RAG status error: " + (e && e.message ? e.message : e), { state: "error" });
    }
  };

  P.BuildBoundFields = function (promptText) {
    var fields = {};
    var c = this.EnsureConversationDefaultsForCurrentType();
    fields.prompt = promptText;
    fields.conversation_uci = this.currentConversationUCI || "";
    fields.conv_type = this.GetConversationType();
    fields.messages = JSON.stringify((this.messages || []).map(function (m) {
      return {
        role: m.role,
        text: stripHtml(m.stream || m.html || ""),
        html: messageHtmlForPayload(m),
        created_at: new Date(m.ts || Date.now()).toISOString(),
        conv_type: m.conv_type || (this.GetConversationType ? this.GetConversationType() : (this.currentConvType || "CONV-CINTER")),
        message_id: m.message_id || "",
        rewritten_prompt: m.rewritten_prompt || "",
        function_name: m.function_name || ""
      };
    }, this));
    fields.response_mode = String(this.values && this.values.response_mode || "auto");
    fields.rag_enabled = fields.response_mode === "llm" ? "0" : (this.GetRagEnabledForCurrentType() ? "1" : "0");
    fields.rag_pack_ids = String(this.values && this.values.rag_pack_ids || c.pack || "");
    fields.rag_publisher = String(this.values && this.values.rag_publisher || c.rag || "");
    fields.data_code = String(this.values && this.values.data_code || c.data || "");
    fields.game = String(this.values && this.values.game || c.game || "");
    fields.title = this.values.conversation_title || c.title;
    fields.summary = this.values.conversation_summary || "";
    fields.personality_id = String((this.values && this.values.personality_id) || "");
    fields.personality = fields.personality_id;
    fields.temperature = String(this.values.temperature ?? "0.7");
    fields.max_tokens = this.values.max_tokens || "1024";
    this.AddLLMContractFields(fields);
    return fields;
  };

  P.PostMultipartStream = async function (pluginId, fields, onChunkHtml, onEvent) {
    var auditStarted = Date.now();
    var auditConvType = String((fields && fields.conv_type) || pluginId || "CONV-CINTER").toUpperCase();
    if (window.CinterBridge && typeof CinterBridge.runtimeAudit === "function") {
      CinterBridge.runtimeAudit("cinter.request.begin", {
        conv_type: auditConvType,
        plugin_id: String(pluginId || ""),
        conversation_uci: String((fields && fields.conversation_uci) || ""),
        rag_enabled: String((fields && fields.rag_enabled) || ""),
        rag_pack_ids: String((fields && fields.rag_pack_ids) || ""),
        model_id: String((fields && fields.llm_model_id) || "")
      });
    }
    var auditSummary = { text_events: 0, status_events: 0, error_events: 0, rag_state: "", rag_hits: 0, model: "" };
    var originalOnEvent = onEvent;
    onEvent = function (evt) {
      if (evt && evt.type === "text") auditSummary.text_events += 1;
      if (evt && evt.type === "status") {
        auditSummary.status_events += 1;
        if (evt.rag_status) auditSummary.rag_state = String(evt.rag_status.state || "");
        if (evt.rag_hits !== undefined) auditSummary.rag_hits = Number(evt.rag_hits || 0);
        if (evt.model) auditSummary.model = String(evt.model || "");
      }
      if (evt && evt.type === "error") auditSummary.error_events += 1;
      if (originalOnEvent) originalOnEvent(evt);
    };
    var fd = new FormData();
    for (var k in fields) {
      var v = fields[k];
      if (v === undefined || v === null) continue;
      fd.append(k, String(v));
    }
    var res;
    try {
      res = await fetch("/cinter.chat", { method: "POST", body: fd });
      if (!res.ok) throw new Error("HTTP " + res.status);
    } catch (auditError) {
      if (window.CinterBridge && typeof CinterBridge.runtimeAudit === "function") {
        CinterBridge.runtimeAudit("cinter.request.failed", { conv_type: auditConvType, elapsed_ms: Date.now() - auditStarted, error: String(auditError && auditError.message || auditError || "") });
      }
      throw auditError;
    }
    if (!res.body || typeof res.body.getReader !== "function") {
      throw new Error("Cinter chat response does not support streaming");
    }

    var reader = res.body.getReader();
    var decoder = new TextDecoder();
    var buffer = "";
    var prefix = "@@HOPE@@";
    var streamError = null;
    var self = this;

    function consumeLine(line) {
      if (!line) return;
      if (!line.startsWith(prefix)) {
        onChunkHtml(self.FormatAssistantText(line));
        return;
      }

      var event = safeJsonParse(line.slice(prefix.length), null);
      if (!event || !event.type) {
        throw new Error("Malformed Cinter chat stream event");
      }
      if (onEvent) onEvent(event);

      if (event.type === "text") {
        var textKind = self.NormalizeAnswerKind
          ? self.NormalizeAnswerKind(event.answer_kind || event.answerKind || event.kind || "")
          : "";
        onChunkHtml(self.FormatAssistantText(event.text || "", { answer_kind: textKind }));
      } else if (event.type === "html") {
        onChunkHtml(event.html || "");
      } else if (event.type === "status" && event.rag_status) {
        var status = event.rag_status;
        var packs = status.packs && status.packs.length
          ? status.packs.join(", ")
          : (self.values && self.values.rag_pack_ids || "local RAG");
        var message = status.message || (String(status.state || "unknown") + ": " + packs);
        if (status.state === "loaded") {
          message = "Loaded: " + packs + " • " + (status.records || 0) +
            " records • hits=" + (event.rag_hits || status.last_hits || 0);
        }
        if (self.SetRagStatusText) self.SetRagStatusText(message, status);
      } else if (event.type === "conversation" && event.conversation) {
        self.currentConversationUCI = event.conversation.uci || self.currentConversationUCI || "";
        self.currentConversationCardUrl = desktopConversationCardURL(event.conversation.card_uri ||
          event.conversation.card_url ||
          conversationCardUrl(self.currentConversationUCI, self.gCinter && self.gCinter.viewerServiceBase));
        self.RenderActiveConversationThumbnail();
        self.RefreshConversationCards();
      } else if (event.type === "error") {
        streamError = new Error(String(event.text || "Cinter chat backend failed"));
        onChunkHtml("<br><b>Error:</b> " + self.EscapeHtml(streamError.message));
      }
    }

    try {
      while (true) {
        var packet = await reader.read();
        if (packet.done) break;
        buffer += decoder.decode(packet.value, { stream: true });
        var newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          var line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          consumeLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) consumeLine(buffer.replace(/\r$/, ""));
    } finally {
      reader.releaseLock();
    }
    if (streamError) {
      throw streamError;
    }
    if (window.CinterBridge && typeof CinterBridge.runtimeAudit === "function") {
      CinterBridge.runtimeAudit("cinter.request.complete", Object.assign({ conv_type: auditConvType, elapsed_ms: Date.now() - auditStarted }, auditSummary));
    }
  };

  P.LoadPanelSamples = async function () { return this.RefreshConversationCards(); };

  P.SyncConversationActiveState = function () {
    var activeUci = String(this.currentConversationUCI || "");
    var currentBtn = document.querySelector('[data-action="current-conversation-card"]');
    if (currentBtn) {
      var currentActive = !activeUci;
      currentBtn.classList.toggle("is-active", currentActive);
      currentBtn.setAttribute("aria-current", currentActive ? "true" : "false");
    }
    document.querySelectorAll('[data-action="load-conversation"][data-uci]').forEach(function (btn) {
      var isActive = !!activeUci && String(btn.getAttribute("data-uci") || "") === activeUci;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-current", isActive ? "true" : "false");
    });
  };

  P.LoadBrowserIFConversation = async function (uci) {
    const list = await this.BrowserIFCatalog();
    const game = list.find(entry =>
      this.BrowserIFListCards(entry.id).some(saved => saved.uci === uci));
    if (!game) throw new Error("Saved IF CONV card was not found");
    const card = this.BrowserIFListCards(game.id).find(saved => saved.uci === uci);
    if (!card || card.story_sha256 !== game.story_sha256 ||
        !card.vm_state || card.vm_state.schema !== "cinterforge.if.quetzal.v1")
      throw new Error("Saved IF CONV card cannot resume against this story version");
    if (this.interactiveFiction.active) await this.StopInteractiveFiction();
    this._browserIFNewSession = false;
    this.currentConversationUCI = uci;
    return this.StartInteractiveFiction(game.id, game.title);
  };

  P.StartNewConversation = function () {
    if (this.IsBrowserFAQ()) { this._browserFAQUCI = ''; this._browserFAQTurns = []; this._browserFAQCardPath = ''; this._browserFAQCreatedAt = ''; }
    if (this.IsBrowserInteractiveFiction()) this._browserIFNewSession = true;
    this.currentConversationUCI = "";
    this.currentConversationCardUrl = "";
    this.ResetChat(this.currentPlugin || this.BuildBuiltinConversationPlugin(this.GetConversationType()));
    this.SyncConversationActiveState();
    this.gCinter && this.gCinter.UpdateStatus && this.gCinter.UpdateStatus("Started new Cinter conversation");
    return false;
  };

  P.RefreshConversationCards = async function () {
    if (this.IsBrowserInteractiveFiction()) {
      const stories = await this.BrowserIFCatalog().catch(() => []);
      const games = stories.flatMap(story => this.BrowserIFListCards(story.id))
        .map(saved => ({...saved, summary:'Interactive Fiction · Resume'}));
      const faq = this.BrowserFAQListCards()
        .map(saved => ({...saved, summary:'Local FAQ conversation'}));
      const items = [...games, ...faq]
        .sort((a,b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
        .map(saved => ({title:saved.title, summary:saved.summary,
          uci:saved.uci, conv_type:saved.conv_type, updated_at:saved.updated_at}));
      this.RenderSampleConversations(items);
      return;
    }
    try {
      var r = await fetch("/cinter.conversation.list", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ limit: 20 }) });
      var data = await r.json();
      if (!r.ok || !data || !data.ok) throw new Error(data?.error || "Conversation list HTTP " + r.status);
      this.RenderSampleConversations(data.conversations || []);
    } catch (e) {
      console.warn("[Cinter] conversation list failed", e);
      const host = document.getElementById("cinter-sample-conversations");
      if (host) host.textContent = "Unable to load saved conversations: " + e.message;
      this.gCinter?.UpdateStatusBar?.("Conversation list failed: " + e.message);
    }
  };

  P.RenderSampleConversations = function (items) {
    var host = document.getElementById("cinter-sample-conversations");
    if (!host) return;
    this.RenderActiveConversationThumbnail();
    var base = this.gCinter && this.gCinter.viewerServiceBase;
    var activeUci = String(this.currentConversationUCI || "");
    var rows = (items || []).slice(0, 12).map((entry) => {
      var title = this.EscapeHtml(entry && entry.title ? entry.title : "Untitled conversation");
      var subtitle = this.EscapeHtml(entry && (entry.summary || entry.conv_type) ? (entry.summary || entry.conv_type) : "");
      var date = this.EscapeHtml(entry && entry.updated_at ? String(entry.updated_at).slice(0, 10) : "");
      var model = this.EscapeHtml(entry && entry.conv_type ? entry.conv_type : "CONV");
      var rawUci = entry && entry.uci ? String(entry.uci) : "";
      var uci = this.EscapeHtml(rawUci);
      var isActive = !!activeUci && rawUci === activeUci;
      var activeClass = isActive ? " is-active" : "";
      var ariaCurrent = isActive ? "true" : "false";
      var thumbUrl = entry?.draft ? "" : entry && (entry.card_uri || entry.card_url) ? String(entry.card_uri || entry.card_url) : conversationCardUrl(rawUci, base);
      thumbUrl = desktopConversationCardURL(thumbUrl);
      if (thumbUrl && thumbUrl.indexOf("/user?") === 0 && base) thumbUrl = String(base).replace(/\/$/, "") + thumbUrl;
      thumbUrl = encodeCardUrlHash(thumbUrl);
      var thumb = thumbUrl ? `<span class="cinter-conv-thumb"><img src="${this.EscapeHtml(thumbUrl)}" alt="" loading="lazy"></span>` : `<span class="cinter-conv-thumb cinter-conv-thumb--empty">${entry?.draft ? "Draft" : "CONV"}</span>`;
      return `<li class="cinter-sample-list__item">
        <button type="button" class="cinter-sample-list__button cinter-sample-list__button--with-thumb${activeClass}" data-action="load-conversation" data-uci="${uci}" aria-current="${ariaCurrent}">
          ${thumb}
          <span class="cinter-sample-list__body">
            <span class="cinter-sample-list__title">${title}</span>
            <span class="cinter-sample-list__meta">${subtitle}${entry?.draft ? " · Card not rendered" : ""}</span>
            <span class="cinter-sample-list__footer">
              <span class="cinter-sample-list__tag">${date}</span>
              <span class="cinter-sample-list__model">${model}</span>
            </span>
          </span>
        </button>
      </li>`;
    }).join("");
    host.innerHTML = rows ? `<ul class="cinter-sample-list__rows">${rows}</ul>` : `<p class="cinter-empty-state">No saved CONV cards yet.</p>`;
    var self = this;
    host.querySelectorAll("[data-action='load-conversation']").forEach(function (btn) {
      btn.addEventListener("click", function () { self.LoadConversationCard(btn.getAttribute("data-uci") || ""); });
    });
    this.SyncConversationActiveState();
  };

  P.RenderActiveConversationThumbnail = function () {
    // The Cinter left drawer already has a Current Conversation card.  Do not
    // inject a second thumbnail-only cell above Recent; thumbnails belong inside
    // each Recent row returned by cinter.conversation.list.
    var old = document.getElementById("cinter-active-conv-card");
    if (old && old.parentNode) old.parentNode.removeChild(old);
  };

  P.LoadConversationCard = async function (uci) {
    if (this.IsBrowserFAQ() && /^CONV-FAQ-/.test(String(uci || '')))
      return this.BrowserFAQOpenCard(String(uci));
    if (this.IsBrowserInteractiveFiction()) return this.LoadBrowserIFConversation(String(uci || ""));
    if (!uci) return;
    try {
      var r = await fetch("/cinter.conversation.load", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uci: uci }) });
      if (!r.ok) throw new Error("Conversation load HTTP " + r.status);
      var data = await r.json();
      if (!data || !data.ok || !data.conversation) throw new Error(data && data.error || "load failed");
      var conv = data.conversation;
      if (conv.uci !== uci) throw new Error("Loaded conversation identity does not match requested UCI");
      this.currentConversationUCI = conv.uci || uci;
      this.currentConversationCardUrl = conv.draft ? "" : desktopConversationCardURL(conv.card_uri || conv.card_url || conversationCardUrl(this.currentConversationUCI, this.gCinter && this.gCinter.viewerServiceBase));
      this.SyncConversationActiveState();
      var loadedConvType = normalizeLegacyConvType(conv.conv_type || conv.conversation_type || (conv.template && conv.template.template_id) || "CONV-CINTER");
      this.SetConversationType(loadedConvType, { preserveUci: true });
      this.values = this.values || {};
      var loadedBrain = (conv.brain && typeof conv.brain === "object") ? conv.brain : {};
      var loadedPersonality = String(conv.personality_id || loadedBrain.personality_id || loadedBrain.personality || "").trim();
      if (loadedPersonality) {
        this.values.personality_id = loadedPersonality;
        try { window.localStorage && window.localStorage.setItem("cinter.personality." + this.GetConversationType(), loadedPersonality); } catch (_) { }
      }
      // Load the plugin chrome before installing saved messages. UsePlugin
      // resets the chat area, so doing it after mapping a saved CONV card would
      // wipe the rehydrated formatting and make old conversations look plain.
      await this.UsePlugin(this.GetConversationType());
      if (conv.model && ["auto", "llm"].includes(conv.model.response_mode)) {
        this.values.response_mode = conv.model.response_mode;
        var modeControl = document.getElementById("response_mode");
        if (modeControl) modeControl.value = conv.model.response_mode;
      }
      if (conv.rag && typeof conv.rag.enabled === "boolean") {
        this.values.rag_enabled = conv.rag.enabled ? "1" : "0";
        var ragControl = document.getElementById("rag_enabled");
        if (ragControl) ragControl.checked = conv.rag.enabled;
      }
      this.RenderActiveConversationThumbnail();
      var messages = [];
      if (conv.conversation && Array.isArray(conv.conversation.messages)) messages = conv.conversation.messages;
      else if (Array.isArray(conv.conversation)) messages = conv.conversation;
      else if (Array.isArray(conv.messages)) messages = conv.messages;
      else if (Array.isArray(conv.chat)) messages = conv.chat;
      else if (Array.isArray(conv.transcript)) messages = conv.transcript;
      console.log("[Cinter] loading conversation", { uci: this.currentConversationUCI, conv_type: loadedConvType, messages: messages.length });
      this.messages = messages.map((m, i) => {
        m = (m && typeof m === "object") ? m : { role: "assistant", text: String(m || "") };
        const role = m.role || "assistant";
        const html = this.RenderLoadedMessageHtml(role, m);
        const rawBody = this.ExtractLoadedMessageBody(this.GetLoadedMessageRawBody(role, m));
        const answerKind = role === "assistant" ? this.InferLoadedAnswerKind(m, html, rawBody) : "";
        return {
          role: role,
          html: html,
          ts: Date.parse(m.created_at || "") || Date.now(),
          conv_type: m.conv_type || conv.conv_type || this.GetConversationType(),
          message_id: m.message_id || ("loaded-msg-" + i + "-" + Date.now()),
          normalized_text: m.normalized_text || "",
          resolved_text: m.resolved_text || "",
          rewritten_prompt: m.function_rewrite || m.rewritten_prompt || (m.function_funnel && m.function_funnel.rewritten_prompt) || "",
          function_name: m.function_name || (m.function_funnel && m.function_funnel.function_name) || "",
          function_funnel: m.function_funnel || null,
          answer_kind: answerKind,
          answer_label: m.answer_label || (m.context && m.context.answer_label) || "",
          rag_skipped: m.rag_skipped === true,
          context: (m.context && typeof m.context === "object") ? m.context : null,
          speaker: m.speaker || (role === "user" ? "You" : "Cinter"),
          meta: m.meta || (m.created_at ? String(m.created_at).slice(0, 16) : ""),
          interactive_fiction: m.interactive_fiction === true,
          if_transcript_text: m.if_transcript_text || ""
        };
      }).filter(m => String(m.html || "").trim());
      this.RenderMessages();
      this.SyncConversationActiveState();
      this.gCinter && this.gCinter.UpdateStatus && this.gCinter.UpdateStatus((conv.draft ? "Loaded CONV draft " : "Loaded CONV card ") + this.currentConversationUCI);
      if (conv.draft && this.currentConversationUCI === uci) {
        try { await this.SaveCurrentConversationCardWithCompositor({reason:"recover-draft", conversation:conv}); }
        catch (error) { this.gCinter?.UpdateStatus?.("Conversation loaded; Card render failed: " + error.message); console.error("[Cinter] draft recovery", error); }
      }
    } catch (e) {
      console.error("[Cinter] load conversation failed", e);
      this.gCinter && this.gCinter.UpdateStatus && this.gCinter.UpdateStatus("Could not load CONV card: " + (e && e.message ? e.message : e));
    }
  };

  P.ResetChat = function (pluginJson) {
    this.messages = [];
    this.AppendMessage("assistant", `Welcome to <b>CinterForge</b>. I am Cinter. This thread will save as a <b>CONV</b> card.`, { meta: "Ready now" });
    this.RenderMessages();
    this.SyncConversationActiveState && this.SyncConversationActiveState();
  };

  P.GetSelectedPluginId = function () { return this.GetConversationType(); };



  P.GetConversationMessagesForPayload = function () {
    return (this.messages || []).map((m) => {
      return {
        role: m && m.role ? String(m.role) : "assistant",
        text: stripHtml((m && (m.stream || m.html)) || ""),
        html: messageHtmlForPayload(m),
        created_at: new Date((m && m.ts) || Date.now()).toISOString(),
        conv_type: (m && m.conv_type) || (this.GetConversationType ? this.GetConversationType() : (this.currentConvType || "CONV-CINTER")),
        normalized_text: (m && m.normalized_text) || "",
        resolved_text: (m && m.resolved_text) || "",
        function_name: (m && m.function_name) || "",
        function_funnel: (m && m.function_funnel) || null,
        answer_kind: (m && m.answer_kind) || (this.InferAnswerKind ? this.InferAnswerKind(m) : ""),
        answer_label: (m && m.answer_label) || (this.AnswerKindLabel ? this.AnswerKindLabel(m) : ""),
        rag_skipped: !!(m && m.rag_skipped),
        context: (m && m.context) || null,
        speaker: (m && m.speaker) || "",
        meta: (m && m.meta) || "",
        interactive_fiction: !!(m && m.interactive_fiction),
        if_transcript_text: (m && m.if_transcript_text) || ""
      };
    }).filter(function (m) { return !!String(m.text || "").trim(); });
  };

  P.BuildConversationPayload = function () {
    var c = this.EnsureConversationDefaultsForCurrentType();
    var convType = this.GetConversationType();
    var title = String((this.values && this.values.conversation_title) || c.title || "Cinter Conversation").trim();
    var summary = String((this.values && this.values.conversation_summary) || "").trim();
    if (!summary) {
      var msgs = this.GetConversationMessagesForPayload();
      for (var i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role === "user" && msgs[i].text) { summary = msgs[i].text.slice(0, 180); break; }
      }
    }
    var modelName = String((this.values && this.values.llm_model_name) || "").trim();
    var options = this.GetLLMModelOptions ? this.GetLLMModelOptions() : [];
    var selectedId = String(this.values && this.values.model_preset || "").trim();
    for (var mi = 0; mi < options.length; mi++) {
      var opt = options[mi] || {};
      if (String(opt.id || opt.value || "") === selectedId || String(opt.name || "") === selectedId) {
        modelName = String(opt.name || opt.id || selectedId || "");
        break;
      }
    }
    var messages = this.GetConversationMessagesForPayload();
    return {
      card_version: "1.0",
      card_type: "CONV",
      conv_type: convType,
      uci: this.currentConversationUCI || "",
      title: title,
      summary: summary,
      updated_at: new Date().toISOString(),
      template: { template_id: convType, template_version: "1.0" },
      artwork: { asset_id: "ArtworkPlaceholder", kind: "placeholder" },
      workspace: { id: "Cinter", mode: "conversation" },
      conversation: { messages: messages, attachments: [], generated_outputs: [], tags: [] },
      brain: {
        persona_name: "Cinter",
        personality_id: String((this.values && this.values.personality_id) || ""),
        system_prompt: "",
        voice_rules: "",
        world_context: "",
        output_rules: ""
      },
      model: {
        response_mode: String(this.values && this.values.response_mode || "auto"),
        runtime: String(this.values && this.values.llm_model_runtime || ""),
        model_id: String(this.values && (this.values.model_preset || this.values.llm_model_id) || ""),
        model_name: modelName,
        model_path: String(this.values && this.values.llm_model_path || ""),
        temperature: Number(this.values?.temperature ?? 0.7),
        max_tokens: Number(this.values && this.values.max_tokens || 1024)
      },
      rag: {
        enabled: String(this.values && this.values.response_mode || "auto") !== "llm" && this.GetRagEnabledForCurrentType(),
        publisher: String(this.values && this.values.rag_publisher || c.rag),
        data: String(this.values && this.values.data_code || c.data),
        game: String(this.values && this.values.game || c.game),
        packs: String(this.values && this.values.rag_pack_ids || c.pack).split(",").map(function (x) { return x.trim(); }).filter(Boolean),
        last_retrieval: []
      }
    };
  };

  P.FetchArtworkPlaceholderBlob = async function () {
    var urls = [
      "./Assets/Images/ArtworkPlaceHolder.png",
      "./Assets/Images/ArtworkPlaceholder.png",
      "/Assets/Images/ArtworkPlaceHolder.png"
    ];
    for (var i = 0; i < urls.length; i++) {
      try {
        var r = await fetch(urls[i], { cache: "no-store" });
        if (r && r.ok) {
          var b = await r.blob();
          if (b && b.size) return b;
        }
      } catch (_) { }
    }
    // Last resort: transparent 1x1 PNG so the compositor can still render text layers.
    return this.gCinter.DataUrlToBlob ? this.gCinter.DataUrlToBlob("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=") : null;
  };

  P.EnsureConversationUCIForSave = async function (conversation) {
    var c = cfg(conversation && conversation.conv_type || this.GetConversationType());
    if (this.currentConversationUCI && convDataCodeFromUCI(this.currentConversationUCI) === c.data) return this.currentConversationUCI;
    if (this.currentConversationUCI && convDataCodeFromUCI(this.currentConversationUCI) !== c.data) {
      console.warn("[Cinter] current CONV UCI data does not match selected type; allocating new card", { uci: this.currentConversationUCI, selected: c.data });
      this.currentConversationUCI = "";
      if (conversation) conversation.uci = "";
    }
    var r = await fetch("/cinter.conversation.create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conv_type: conversation.conv_type || this.GetConversationType(), title: conversation.title || "" })
    });
    var data = await r.json();
    if (!data || !data.ok || !data.conversation || !data.conversation.uci) {
      throw new Error(data && data.error ? data.error : "Could not allocate CONV UCI");
    }
    this.currentConversationUCI = data.conversation.uci;
    conversation.uci = this.currentConversationUCI;
    return this.currentConversationUCI;
  };

  P.SaveCurrentConversationCardWithCompositor = async function (options) {
    options = options || {};
    var cinter = this.gCinter || window.Cinter || window.gCinter || null;
    if (!cinter || typeof cinter.RenderCardWithTemplateAsync !== "function" || typeof cinter.SaveCardWithMetadataAsync !== "function") {
      throw new Error("Cinter CONV save requires existing RenderCardWithTemplateAsync and SaveCardWithMetadataAsync.");
    }

    var conversation = this.BuildConversationPayload();
    if (options.conversation) {
      if (options.conversation.uci !== this.currentConversationUCI) throw new Error("Conversation selection changed");
      // Keep the original persisted transcript, including server-owned metadata.
      var original = JSON.parse(JSON.stringify(options.conversation));
      delete original.draft; delete original.card_path;
      conversation = {...conversation, ...original, rag:{...conversation.rag,...original.rag}, model:{...conversation.model,...original.model}, conversation:{...conversation.conversation,...original.conversation}};
    }
    var convType = conversation.conv_type || this.GetConversationType();
    var c = cfg(convType);
    await this.EnsureConversationUCIForSave(conversation);

    // CinterBrain owns the model's conversation routing state. Fetch it before
    // rendering so the portable card and its JSON asset contain the same state
    // as WorkingJson. Otherwise the mirror save preserves state only on this
    // computer and reopening the card elsewhere loses the model context.
    var stateResponse = await fetch('/cinter.conversation.load', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uci: conversation.uci })
    });
    if (!stateResponse.ok) {
      throw new Error('Cannot save CONV card: conversation state load HTTP ' + stateResponse.status);
    }
    var stateResult = await stateResponse.json();
    if (!stateResult || stateResult.ok !== true || !stateResult.conversation ||
      stateResult.conversation.uci !== conversation.uci) {
      throw new Error('Cannot save CONV card: authoritative conversation state unavailable or identity mismatch');
    }
    var savedConversation = stateResult.conversation.conversation;
    if (savedConversation && typeof savedConversation === 'object') {
      if (savedConversation.state && typeof savedConversation.state === 'object') {
        conversation.conversation.state = savedConversation.state;
      }
      // Keep server-owned context metadata; the visible UI remains the source
      // for messages because it includes the current unsaved transcript.
      ['attachments', 'generated_outputs', 'tags'].forEach(function (field) {
        if (Array.isArray(savedConversation[field]) && !(conversation.conversation[field] || []).length) {
          conversation.conversation[field] = savedConversation[field];
        }
      });
    }
    if (stateResult.conversation.created_at) {
      conversation.created_at = stateResult.conversation.created_at;
    }

    const faceText = (value, limit) => String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
    const faceSummary = faceText(conversation.summary, 120);
    const faceTitle = faceText(conversation.title, 48);
    var metadata = {
      save_intent: "overwrite",
      uci: conversation.uci,
      generated_card_category: "conversation",
      card_category: "CONV",
      card_section: "CONV",
      card_folder: "CONV",
      cf_card_type: "conversation-card",
      kind: "conversation",
      card_session_type: "conversation",
      uci_type_code: "CONV",
      uci_identifier: c.data,
      template_name: convType,
      template: convType,
      template_id: convType,
      templateId: convType,
      card_type: "CONV",
      conv_type: convType,
      workspace: "Cinter",
      title: faceTitle,
      card_title: faceTitle,
      conversation_title: faceTitle,
      summary: faceSummary,
      conversation_summary: faceSummary,
      saved_cinter_conversation: faceSummary,
      saved_conversation: faceSummary,
      conversation_text: faceSummary,
      prompt: faceSummary,
      prompt_text: faceSummary,
      rag_publisher: conversation.rag.publisher || c.rag,
      rag_name: conversation.rag.publisher || c.rag,
      data_code: conversation.rag.data || c.data,
      data: conversation.rag.data || c.data,
      game: conversation.rag.game || c.game,
      rag_enabled: conversation.rag.enabled ? "1" : "0",
      rag_pack_ids: (conversation.rag.packs || []).join(","),
      llm_model_name: conversation.model.model_name || conversation.model.model_id || "Local Model",
      model_name: conversation.model.model_name || conversation.model.model_id || "Local Model",
      model_display_name: conversation.model.model_name || conversation.model.model_id || "Local Model",
      model_preset: conversation.model.model_name || conversation.model.model_id || "Local Model",
      model_id: conversation.model.model_id || "",
      conversation_length: String((conversation.conversation.messages || []).length),
      length: String((conversation.conversation.messages || []).length),
      json_string: JSON.stringify(conversation)
    };

    var prepared = await cinter.PrepareSaveRequest(metadata);
    if (!prepared || !prepared.uci) {
      throw new Error('CONV save preparation did not return a card UCI');
    }
    // The backend allocated and persisted the conversation under this UCI.
    // Silently accepting a different compositor UCI would leave the rendered
    // card and WorkingJson in separate conversations, breaking reopen/resume.
    if (prepared.uci !== conversation.uci) {
      throw new Error('CONV save identity mismatch: backend allocated ' +
        conversation.uci + ', compositor returned ' + prepared.uci);
    }
    if (prepared && prepared.uci) {
      this.currentConversationUCI = prepared.uci;
      this.currentConversationCardUrl = conversationCardUrl(prepared.uci, this.gCinter && this.gCinter.viewerServiceBase);
      conversation.uci = prepared.uci;
      conversation.card_uri = conversationCardUrl(prepared.uci, "");
      metadata.uci = prepared.uci;
      prepared.json_string = JSON.stringify(conversation);
      prepared.conversation_json = prepared.json_string;
    }

    var convBlob = new Blob([JSON.stringify(conversation, null, 2)], { type: "application/json" });
    prepared.card_assets = [{
      id: "conversation-json",
      name: (conversation.uci || "conversation") + ".card.json",
      path: "conversation/" + (conversation.uci || "conversation") + ".card.json",
      role: "conversation-json",
      kind: "json",
      mime: "application/json",
      blob: convBlob,
      metadata: { card_type: "CONV", conv_type: convType, uci: conversation.uci || "" }
    }];

    var artworkBlob = await this.FetchArtworkPlaceholderBlob();
    if (!(artworkBlob instanceof Blob) || !artworkBlob.size) throw new Error("Could not load ArtworkPlaceHolder for CONV render.");

    // Render each conversation with its own canonical SVG card template.
    var renderTemplateName = convType;
    var rendered = await cinter.RenderCardWithTemplateAsync({
      templateName: renderTemplateName,
      artworkBlob: artworkBlob,
      renderBindings: {
        metadata: prepared,
        templateName: renderTemplateName,
        template_name: renderTemplateName,
        pluginName: renderTemplateName,
        allowArtworkFallback: true
      },
      timeoutMs: 20000
    });

    var savedPath = await cinter.SaveCardWithMetadataAsync(prepared, rendered);
    const check = await fetch('/cinter.conversation.load', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uci:conversation.uci})});
    const confirmed = await check.json();
    if (!check.ok || !confirmed.ok || confirmed.conversation?.uci !== conversation.uci || confirmed.conversation.draft !== false)
      throw new Error('CONV JPEG not found after compositor save');
    this.currentConversationCardUrl = desktopConversationCardURL(confirmed.conversation.card_uri);
    this.RenderActiveConversationThumbnail();

    // Mirror the editable JSON after the real rendered card save.  This does not
    // render or write a second card; it only keeps Conversations/WorkingJson current.
    try {
      var mirrorResponse = await fetch("/cinter.conversation.save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mirror_only: true, conversation: conversation })
      });
      if (!mirrorResponse.ok) {
        throw new Error("Conversation JSON mirror HTTP " + mirrorResponse.status);
      }
      var mirrorResult = await mirrorResponse.json();
      if (!mirrorResult || mirrorResult.ok !== true) {
        throw new Error((mirrorResult && mirrorResult.error) || "Conversation JSON mirror rejected");
      }
      if (!mirrorResult.conversation || mirrorResult.conversation.uci !== conversation.uci) {
        throw new Error("Conversation JSON mirror returned a different UCI");
      }
    } catch (mirrorError) {
      // The portable card is already saved. Report the incomplete mirror rather
      // than claiming the entire save operation completed successfully.
      throw new Error("CONV card saved, but editable conversation JSON was not saved: " + mirrorError.message);
    }

    this.RefreshConversationCards();
    try { console.log("[Cinter] rendered CONV card saved", { uci: conversation.uci, path: savedPath, reason: options.reason || "manual" }); } catch (_) { }
    return { ok: true, uci: conversation.uci, savedPath: savedPath };
  };

  var oldHandleEvent = P.HandleEvent;
  P.HandleEvent = function (cinter, event_info) {
    if (event_info && event_info.type === "enter") {
      try {
        this.gCinter = cinter || this.gCinter;
        if (this.gCinter?.IsHostedBrowser?.()) {
          this.bindDrawerToggles(); this.bindChatSend(); this.syncDrawerAriaFromClasses();
          this.RenderMessages();
          this.gCinter.UpdateStatusBar('RiveScript Cinter');
          return true;
        }
        this.SetConversationType(this.currentConvType || "CONV-CINTER");
        this.RefreshConversationCards();
        this.RenderActiveConversationThumbnail();
        this.UsePlugin(this.GetConversationType());
        this.bindDrawerToggles();
        this.bindChatSend();
        this.BindMessageActions && this.BindMessageActions();
        this.syncDrawerAriaFromClasses();

        // The Cinter sidebar DOM is guaranteed to exist at workspace enter.
        // Cinter has already loaded the process-wide Interactive Fiction inventory,
        // so render that cached state now instead of only during constructor init.
        this.LoadInteractiveFictionStateFromCinter();

        this.gCinter && this.gCinter.UpdateStatus && this.gCinter.UpdateStatus("Cinter is ready");
        return true;
      } catch (e) { console.error("Cinter CONV enter failed", e); }
    }
    return oldHandleEvent ? oldHandleEvent.call(this, cinter, event_info) : false;
  };
})();
