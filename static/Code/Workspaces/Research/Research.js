/*
ResearchWorkspace - Class that governs the Research Workspace.
Updated:
- Adds textarea support (real multi-line)
- Applies mode presets when Mode select changes (bind: input.mode)
- Layout: labels are naturally above inputs (CSS + simple DOM structure)
*/
var gCinter

ResearchWorkspace = function () {
  this.properties = {}
  this.gCinter = null
  this.currentPlugin = null
  this.values = {}
  this.messages = []
};

ResearchWorkspace.prototype = {

  constructor: ResearchWorkspace,
  getWorkspaceElementById: function (suffix) {
    return document.getElementById("research-" + suffix)
  },
  getWorkspaceWrapper: function () {
    return document.getElementById("research-wrapper")
  },
  getWorkspaceForm: function (classSuffix) {
    return document.querySelector(".research-" + classSuffix)
  },

  init: function (cinter, properties, callback) {
    this.properties = properties || {}
    this.gCinter = cinter
    this.panelRenderer = null
    this.values = {}
    this.messages = []

    var rightControlsHost = this.getWorkspaceElementById("right-controls")
    this.panelRenderer = new PanelRenderer({
      hostId: rightControlsHost ? rightControlsHost.id : "research-right-controls",
      workspace: "research",
      values: this.values, // by reference
      onChange: (e) => this.onPanelChanged(e),
      onAction: (e) => this.HandleAction(e.ctrl),
      applyModeAsync: (modeId) => this.ApplyModeAsync(modeId),
      afterModeApplied: (modeId) => {
        // Keep renderer values object aligned to this.values if you ever replace it
        // (Normally you don't need anything here.)
      }
    });

    callback()
  },
  AutoSelectAndLoadPlugin: function (preferredValue) {
    const self = this;

    function tryBoot() {
      const sel = self.getWorkspaceElementById("plugin-select");
      if (!sel) return false;

      // Must have options
      if (!sel.options || sel.options.length === 0) return false;

      // Pick preferred if provided and enabled
      let idx = -1;
      if (preferredValue) {
        for (let i = 0; i < sel.options.length; i++) {
          const o = sel.options[i];
          if (o && !o.disabled && o.value === preferredValue) { idx = i; break; }
        }
      }

      // Else pick first enabled option
      if (idx < 0) {
        for (let i = 0; i < sel.options.length; i++) {
          const o = sel.options[i];
          if (o && !o.disabled && o.value) { idx = i; break; }
        }
      }

      if (idx < 0) return false;

      sel.selectedIndex = idx;

      // IMPORTANT: fire change event (same path as user selection)
      sel.dispatchEvent(new Event("change", { bubbles: true }));

      return true;
    }

    // Try immediately
    if (tryBoot()) return;

    // Poll briefly until options exist
    let tries = 0;
    const maxTries = 120; // ~2 seconds at 16ms
    const t = setInterval(() => {
      tries++;
      if (tryBoot() || tries >= maxTries) clearInterval(t);
    }, 16);
  },
  HandleEvent: function (ope, event_info) {
    try {
      if (!event_info) return false

      if (event_info.type == "enter") {
        this.bindDrawerToggles()
        this.syncDrawerAriaFromClasses()
        this.bindChatSend()
        this.bindPluginMenu()
        this.AutoSelectAndLoadPlugin("Chat");

        return true
      }

    } catch (e) {
      console.error("ResearchWorkspace HandleEvent error", e)
    }
    return false
  },
  HandleCommand: function (control_element) {
    try {
      if (!control_element) return

      if (control_element.id === "research-plugin-select" ||
        control_element.name === "research_plugins" ||
        control_element.name === "plugins") {
        this.HandlePluginMenu(control_element)
        return false
      } else if (control_element.id === "research-send") {
        this.SendMessage()
        return false
      }


    } catch (e) {
      console.error("ResearchWorkspace HandleCommand error", e)
    }
  },

  HandlePluginMenu: async function (menu_element) {
    const opt = menu_element.selectedOptions?.[0];
    if (!opt) return;

    const pluginId = menu_element.value;

    const folder = opt.dataset.folder || opt.dataset.id || pluginId;
    const jsonFile = opt.dataset.json || (pluginId.toLowerCase() + ".json");
    const url = `/Code/API/${encodeURIComponent(folder)}/${encodeURIComponent(jsonFile)}`;
    // after: const folder = opt.dataset.folder || opt.dataset.id || pluginId;
    this.currentPluginFolder = folder;


    try {
      const r = await fetch(url, { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      const pluginJson = await r.json();

      this.currentPlugin = pluginJson;

      // instead of: this.values = {};
      this.values = this.values || {};
      for (const k in this.values) delete this.values[k];

      // hydrate defaults into existing object
      this.panelRenderer.hydrateDefaults(pluginJson);

      // default mode apply (same logic as before)
      const defaultMode = this.values["channel"] || pluginJson?.panels?.right?.[0]?.controls?.[0]?.default;
      if (defaultMode) await this.ApplyModeAsync(defaultMode);

      // stage + right panel
      this.SetStage(pluginJson);

      this.panelRenderer.setValues(this.values);     // safe even if same object
      this.panelRenderer.setSchema(pluginJson);
      this.panelRenderer.render();

      this.ResetChat(pluginJson);


    } catch (e) {
      console.error("Failed to load plugin JSON", e);
      this.SetStage({ plugin: { name: "Failed to load plugin", description: String(e) }, stage: { instructions: "" } });
      this.RenderRightPanel({ panels: { right: [] } });
    }
  },

  SetStage: function (pluginJson) {
    const titleEl = this.getWorkspaceElementById("plugin-title");
    const descEl = this.getWorkspaceElementById("plugin-desc");
    const idEl = this.getWorkspaceElementById("plugin-id");
    const verEl = this.getWorkspaceElementById("plugin-version");

    const name = pluginJson?.plugin?.name || "Research";
    const desc = pluginJson?.plugin?.description || "";
    const pid = pluginJson?.plugin?.id || "";
    const ver = pluginJson?.plugin?.version || "";

    if (titleEl) titleEl.textContent = name;
    if (descEl) descEl.textContent = desc;
    if (idEl) idEl.textContent = pid ? `ID: ${pid}` : "";
    if (verEl) verEl.textContent = ver ? `Version: ${ver}` : "";
  },

  ApplyModeAsync: async function (modeId) {
    if (!modeId || !this.currentPluginFolder) return;

    const pj = this.currentPlugin || {};
    pj.modes = pj.modes || {};

    // Cached?
    if (!pj.modes[modeId]) {
      const safeMode = encodeURIComponent(modeId);
      const url =
        `/Code/API/${encodeURIComponent(this.currentPluginFolder)}/modes/${safeMode}.json`;

      const r = await fetch(url, { cache: "no-store" });
      if (!r.ok) {
        console.warn("Mode preset not found:", url);
        return;
      }

      pj.modes[modeId] = await r.json();
    }

    const preset = pj.modes[modeId];
    if (!preset) return;

    for (const k in preset) this.values[k] = preset[k];
    this.values.channel = modeId;
  },


  ApplyModeSync: function (modeId) {
    const pj = this.currentPlugin || {};
    const preset = (pj.modes || {})[modeId];
    if (!preset) return;

    for (const key in preset) this.values[key] = preset[key];

    // keep mode selector synced (control id is "channel")
    this.values["channel"] = modeId;
  },


  bindChatSend: function () {
    const self = this;
    const btn = this.getWorkspaceElementById("send");
    const input = this.getWorkspaceElementById("input");

    const formEl = this.getWorkspaceForm("send-form");
    if (formEl) {
      formEl.addEventListener("submit", function (e) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      });
    }

    // if (btn) {
    //   btn.addEventListener("click", function (e) {
    //     e.preventDefault();
    //     e.stopPropagation();
    //     self.SendMessage();
    //     return false;
    //   });
    // }

    // if (input) {
    if (input) {
      input.addEventListener("keydown", function (e) {
        // Enter = send
        // Shift+Enter = newline
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          self.SendMessage();
          return false;
        }
      });
    }

    // }
  },

  ResetChat: function (pluginJson) {
    this.messages = [];
    this.AppendMessage("assistant", `<div class="msg"><b>Cinter</b> is Online and ready to go!</div>`);
    this.AppendMessage("assistant", `<div class="msg">Select a Channel on the right and I will speak in that voice.</div>`);
    this.RenderMessages();
  },

  AppendMessage: function (role, html) {
    this.messages.push({ role, html, ts: Date.now() });
    if (this.messages.length > 20) this.messages = this.messages.slice(this.messages.length - 20);
  },

  RenderMessages: function () {
    const out = this.getWorkspaceElementById("output");
    if (!out) return;

    out.innerHTML = this.messages.map(m => {
      const cls = (m.role === "user") ? "msg-row msg-user" : "msg-row msg-assistant";
      let html = m.html || "";

      if (m.role === "assistant" && m.stream) {
        html = html.replace(/(<span class="stream" id="research-stream-\d+">)(<\/span>)/, `$1${m.stream}$2`);
      }

      return `<div class="${cls}">${html}</div>`;
    }).join("");

    out.scrollTop = out.scrollHeight;
  },

  SendMessage: async function () {
    const input = this.getWorkspaceElementById("input");
    const pluginId = this.GetSelectedPluginId();
    if (!input || !pluginId) return;

    const text = (input.value || "").trim();
    if (!text) return;

    this.AppendMessage("user", `<div class="msg"><b>You:</b> ${this.EscapeHtml(text)}</div>`);
    this.RenderMessages();
    input.value = "";

    const msgIndex = this.messages.length;
    const label = (this.currentPlugin && this.currentPlugin.plugin && (this.currentPlugin.plugin.name || this.currentPlugin.plugin.id)) || pluginId;

    this.AppendMessage("assistant", `<div class="msg"><b>${this.EscapeHtml(label)}:</b> <span class="stream" id="research-stream-${msgIndex}"></span></div>`);
    this.messages[msgIndex].stream = "";
    this.RenderMessages();

    const fields = this.BuildBoundFields(text);

    var self = this
    try {
      await this.PostMultipartStream(pluginId, fields, (chunkHtml) => {
        const msg = self.messages[msgIndex];
        if (msg) msg.stream = (msg.stream || "") + chunkHtml;

        const span = document.getElementById(`research-stream-${msgIndex}`);
        if (span) {
          // Put this near the top of SendMessage(), before PostMultipartStream:
          let pending = "";

          // In onChunkHtml callback:
          pending += chunkHtml;

          while (pending.length) {
            const imgStart = pending.indexOf("<img");
            if (imgStart === -1) {
              // No <img> tag start anywhere — safe to render as text/html chunk
              span.insertAdjacentHTML("beforeend", pending);
              pending = "";
              break;
            }

            // Render anything before the <img> immediately (text can stream)
            if (imgStart > 0) {
              const before = pending.slice(0, imgStart);
              span.insertAdjacentHTML("beforeend", before);
              pending = pending.slice(imgStart);
            }

            // Now pending starts with "<img"
            const tagEnd = pending.indexOf(">");
            if (tagEnd === -1) {
              // Not complete yet — wait for more chunks
              break;
            }

            // We have a full <img ...> tag
            const imgTag = pending.slice(0, tagEnd + 1);
            span.insertAdjacentHTML("beforeend", imgTag);
            pending = pending.slice(tagEnd + 1);
          }

          const out = self.getWorkspaceElementById("output");
          if (out) out.scrollTop = out.scrollHeight;

        }
      });
    } catch (e) {
      const span = document.getElementById(`research-stream-${msgIndex}`);
      if (span) span.textContent = `Error: ${String(e)}`;
    }
  },

  GetSelectedPluginId: function () {
    const sel = this.getWorkspaceElementById("plugin-select");
    if (!sel) return "";
    return sel.value || "";
  },

  BuildBoundFields: function (promptText) {
    const pluginJson = this.currentPlugin || {};
    const fields = {};

    fields["prompt"] = promptText;

    const right = pluginJson?.panels?.right || [];
    const sections = this.panelRenderer
      ? this.panelRenderer.NormalizeSections(right)
      : [{ type: "section", title: "Parameters", open: true, controls: right }];

    for (const sec of sections) {
      for (const ctrl of (sec.controls || [])) {
        const bind = ctrl.bind || "";
        if (!bind.startsWith("input.")) continue;
        const key = bind.slice("input.".length);
        fields[key] = this.values[ctrl.id];
      }
    }

    fields["plugin_id"] = pluginJson?.plugin?.id || this.GetSelectedPluginId();
    return fields;
  },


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

        // Render events
        if (evt.type === "text") {
          // Escape text -> safe HTML
          const safe = this.EscapeHtml(evt.text || "");
          onChunkHtml(safe);
        } else if (evt.type === "html") {
          onChunkHtml(evt.html || "");
        } else if (evt.type === "image") {
          const mime = evt.mime || "image/jpeg";
          const w = evt.width || 512;
          const title = evt.title ? `<div><b>${this.EscapeHtml(evt.title)}</b></div>` : "";
          const img = `${title}<img style="max-width:${w}px;height:auto;border-radius:12px;" src="data:${mime};base64,${evt.b64}" />`;
          onChunkHtml(img);
        } else {
          console.warn("Unknown event type", evt);
        }
      }
    }

    // If buffer has trailing non-newline data, you can optionally append it:
    // if (buffer) onChunkHtml(buffer);
  },


  HandleAction: function (ctrl) {
    console.log("Action", ctrl);
  },

  bindPluginMenu: function () {
    const sel = this.getWorkspaceElementById("plugin-select");
    if (!sel) return;

    if (!sel.name) sel.name = "plugins";
    sel.addEventListener("change", () => this.HandlePluginMenu(sel));

    setTimeout(() => {
      try { this.HandlePluginMenu(sel); } catch (_) { }
    }, 0);
  },

  bindDrawerToggles: function () {
    const ws = this.getWorkspaceWrapper();
    if (!ws) return;
    const self = this;

    const btnLeft = ws.querySelector('[data-toggle="left"]');
    const btnRight = ws.querySelector('[data-toggle="right"]');
    function bind(btn, side) {
      if (!btn || btn.__cinterToggleBound) return;
      btn.__cinterToggleBound = true;
      btn.addEventListener("click", (e) => {
        try { e.preventDefault(); } catch (_) { }
        const cls = (side === "left") ? "ws--no-left" : "ws--no-right";
        const drawerRef = btn.getAttribute('data-controls-drawer') || btn.getAttribute('aria-controls') || self.drawerIdForSide(side)
        const drawer = self.getDrawerElement(ws, side, drawerRef)
        const willOpen = ws.classList.contains(cls)
        ws.classList.toggle(cls);
        try { btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false') } catch (_) { }
        try { if (drawer) drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true') } catch (_) { }
      });
    }
    bind(btnLeft, "left");
    bind(btnRight, "right");
  },
  /*
  DRAWER LOOKUP CANONICALIZATION (Research):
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

  syncDrawerAriaFromClasses: function () {
    const ws = this.getWorkspaceWrapper()
    if (!ws) return
    const leftClosed = ws.classList.contains('ws--no-left')
    const rightClosed = ws.classList.contains('ws--no-right')
    const leftBtn = ws.querySelector('[data-toggle="left"]')
    const rightBtn = ws.querySelector('[data-toggle="right"]')
    const leftDrawer = this.getDrawerElement(ws, 'left', 'left-drawer')
    const rightDrawer = this.getDrawerElement(ws, 'right', 'right-drawer')

    try { if (leftBtn) leftBtn.setAttribute('aria-expanded', leftClosed ? 'false' : 'true') } catch (_) { }
    try { if (rightBtn) rightBtn.setAttribute('aria-expanded', rightClosed ? 'false' : 'true') } catch (_) { }
    try { if (leftDrawer) leftDrawer.setAttribute('aria-hidden', leftClosed ? 'true' : 'false') } catch (_) { }
    try { if (rightDrawer) rightDrawer.setAttribute('aria-hidden', rightClosed ? 'true' : 'false') } catch (_) { }
  },

  EscapeHtml: function (s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  },
  onPanelChanged: function (e) {
    // At this point:
    // - this.values[e.id] is already updated (renderer wrote it)
    // - if it was a mode change, ApplyModeAsync already ran and renderer re-rendered

    // If you want any side effects (enable buttons, update UI, etc) do it here.
    // Example: console.log("Panel changed", e.id, e.value);
  },

};
