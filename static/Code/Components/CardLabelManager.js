/*
CardLabelManager
----------------
Manages visual labels (tags) for cards in the Collection workspace gallery.

Features:
- Per-card label storage via localStorage + card metadata JSON sidecar
- Label overlay rendered on each card thumbnail in the gallery grid
- Inline add/edit/remove UI on hover/long-press
- Filter gallery by selected labels
- Color-coded label badges with user-defined colors

Usage:
  var manager = new CardLabelManager(cinter, rootEl);
  manager.init();
  // After cards are rendered, call:
  manager.reconcileCards(cardsData);
*/
(function (global) {
  "use strict";

  var STORAGE_KEY = "cinter.collection.cardLabels";
  var LABEL_COLORS = [
    "#ff6b6b", "#ffa94d", "#ffd43b", "#94d82d", "#69db7c",
    "#4dabf7", "#9775fa", "#f06595", "#e8590c", "#20c997",
    "#5c7cfa", "#ecc94b", "#ff8787", "#74c0fc", "#b2f2bb"
  ];

  function createEl(tag, className) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    return el;
  }

  function generateId() {
    return "lbl_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  function getCardKey(cardEl) {
    if (!cardEl || !cardEl.getAttribute) return "";
    var folder = String(cardEl.getAttribute("data-cardInfo-folder") || "").trim();
    var file = String(cardEl.getAttribute("data-cardInfo-file") || "").trim();
    var base = String(cardEl.getAttribute("data-cardInfo-base") || "").trim();
    return [folder, file, base].filter(Boolean).join("|");
  }

  function loadLabelsFromStorage() {
    try {
      var raw = window.localStorage ? window.localStorage.getItem(STORAGE_KEY) : "";
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === "object") ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveLabelsToStorage(labels) {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(labels || {}));
      }
    } catch (_) { }
  }

  function loadCardMetadata(cardKey) {
    // Try to read from card's embedded metadata if available via Cinter API
    var cinter = global.Cinter || (this && this.gCinter);
    if (!cinter || !cinter.GetCardMetadata) return null;
    try {
      return cinter.GetCardMetadata(cardKey);
    } catch (_) {
      return null;
    }
  }

  function saveCardMetadata(cardKey, metadata) {
    var cinter = global.Cinter || (this && this.gCinter);
    if (!cinter || !cinter.SaveCardMetadata) return false;
    try {
      return cinter.SaveCardMetadata(cardKey, metadata);
    } catch (_) {
      return false;
    }
  }

  function CardLabelManager(cinter, rootEl) {
    this.gCinter = cinter;
    this.root = rootEl || document.body;
    this.labels = loadLabelsFromStorage();
    this.activeFilters = {}; // { labelId: true }
    this._boundCardClick = null;
    this._contextMenuHandler = null;
    this._hoverTimeout = null;
    this._currentPicker = null;
    this._pickerCloseHandler = null;
  }

  CardLabelManager.prototype.init = function () {
    if (this._boundCardClick) return; // already initialized

    this._boundCardClick = this.onCardClick.bind(this);
    // Capture label-button clicks before the gallery/article activation
    // handlers can claim the event for detail selection.
    this.root.addEventListener("click", this._boundCardClick, true);

    // Dispatch ready event
    try {
      this.root.dispatchEvent(new CustomEvent("cardlabels:ready", { bubbles: true }));
    } catch (_) { }
  };

  CardLabelManager.prototype.destroy = function () {
    if (this._boundCardClick) {
      this.root.removeEventListener("click", this._boundCardClick, true);
      this._boundCardClick = null;
    }
    this._contextMenuHandler = null;
    this.cleanupLabelUI();
  };

  /*
  reconcileCards — Called after CardFileBrowser renders gallery cards.
  cardsData: array of { folder, file, base, cardEl } or just DOM elements.
  */
  CardLabelManager.prototype.reconcileCards = function (cardsData) {
    var cardEls = [];

    if (Array.isArray(cardsData)) {
      for (var i = 0; i < cardsData.length; i++) {
        var cd = cardsData[i];
        if (cd && cd.cardEl) cardEls.push(cd.cardEl);
        else if (cd && cd.getAttribute) cardEls.push(cd);
      }
    } else if (cardsData instanceof NodeList || cardsData.querySelectorAll) {
      cardEls = Array.prototype.slice.call(cardsData.querySelectorAll ? cardsData.querySelectorAll("[name='cardfile-card']") : []);
    }

    for (var c = 0; c < cardEls.length; c++) {
      var cardEl = cardEls[c];
      var cardKey = getCardKey(cardEl);
      if (!cardKey) continue;

      this.ensureLabelOverlay(cardEl, cardKey);
    }
  };

  /*
  ensureLabelOverlay — Adds/updates the label overlay on a single card.
  */
  CardLabelManager.prototype.ensureLabelOverlay = function (cardEl, cardKey) {
    if (!cardEl || !cardKey) return;

    var self = this;

    // Remove existing overlay if present — search on cardEl directly (not nested in thumbnail)
    var existingOverlay = cardEl.querySelector("[data-label-overlay]");
    if (existingOverlay) existingOverlay.remove();

    var cardLabels = this.labels[cardKey] || [];
    if (cardLabels.length) {
      cardEl.classList.add("has-card-labels");
    } else {
      cardEl.classList.remove("has-card-labels");
    }

    var overlay = createEl("div", "label-overlay");
    overlay.setAttribute("data-label-overlay", "");
    overlay.setAttribute("aria-hidden", "true");
    // Position overlay relative to the card article, not the thumbnail
    overlay.style.position = "absolute";
    overlay.style.bottom = "4px";
    overlay.style.left = "4px";
    overlay.style.display = "flex";
    overlay.style.flexWrap = "wrap";
    overlay.style.gap = "3px";
    overlay.style.zIndex = "10";

    // Existing label badges (shown only if any exist)
    for (var i = 0; i < cardLabels.length; i++) {
      var lbl = cardLabels[i];
      var badge = createEl("span", "label-badge");
      badge.setAttribute("data-label-id", lbl.id);
      badge.style.backgroundColor = lbl.color || LABEL_COLORS[0];
      badge.style.color = "#fff";
      badge.style.fontSize = "10px";
      badge.style.padding = "2px 6px";
      badge.style.borderRadius = "3px";
      badge.style.whiteSpace = "nowrap";
      badge.textContent = lbl.text;
      overlay.appendChild(badge);
    }

    // Add label button (plus icon) — always shown so users can add labels
    var addBtn = createEl("button", "label-add-btn");
    addBtn.setAttribute("aria-label", "Add label to card");
    addBtn.title = "Add label";
    addBtn.type = "button";
    addBtn.innerHTML = "<svg width='12' height='12' viewBox='0 0 12 12'><path d='M6 1v10M1 6h10' stroke='white' stroke-width='2' fill='none'/></svg>";
    addBtn.style.background = "rgba(0,0,0,0.5)";
    addBtn.style.border = "1px solid rgba(255,255,255,0.3)";
    addBtn.style.borderRadius = "50%";
    addBtn.style.width = "20px";
    addBtn.style.height = "20px";
    addBtn.style.cursor = "pointer";
    var stopCardActivation = function (e) {
      e.preventDefault();
      e.stopPropagation();
    };
    addBtn.addEventListener("pointerdown", stopCardActivation);
    addBtn.addEventListener("mousedown", stopCardActivation);
    addBtn.addEventListener("click", (function (cKey, oLay) {
      return function (e) {
        e.preventDefault();
        e.stopPropagation();
        self.showLabelPicker(cKey, oLay);
      };
    })(cardKey, overlay));

    overlay.appendChild(addBtn);

    // CRITICAL FIX: Insert overlay as sibling of .promptcard-card__thumbnail,
    // not inside it. This ensures the overlay is not clipped by overflow:hidden
    // on the thumbnail and has proper z-order stacking within the card article.
    var thumb = cardEl.querySelector(".promptcard-card__thumbnail");
    if (thumb && thumb.parentNode) {
      thumb.parentNode.insertBefore(overlay, thumb.nextSibling);
    } else {
      // Fallback: append to cardEl if no thumbnail found
      cardEl.appendChild(overlay);
    }
  };

  /*
  showLabelPicker — Shows a popup to add/edit/remove labels for a card.
  */
  CardLabelManager.prototype.showLabelPicker = function (cardKey, overlayEl) {
    var self = this;
    this.removeLabelPicker();

    var pickerCard = overlayEl && overlayEl.closest ? overlayEl.closest(".promptcard-card") : null;
    if (pickerCard) pickerCard.classList.add("has-label-picker");

    var picker = createEl("div", "label-picker");
    picker.setAttribute("data-label-picker", "");
    picker.style.position = "absolute";
    picker.style.bottom = "4px";
    picker.style.left = "4px";
    picker.style.zIndex = "100";

    var surface = createEl("div", "label-picker-surface");
    surface.setAttribute("data-role", "surface");
    surface.style.background = "rgba(40, 40, 50, 0.96)";
    surface.style.border = "1px solid rgba(255,255,255,0.2)";
    surface.style.borderRadius = "8px";
    surface.style.padding = "6px";
    surface.style.minWidth = "140px";
    surface.style.boxShadow = "0 8px 20px rgba(0,0,0,0.5)";

    var existingLabels = this.labels[cardKey] || [];

    // Existing labels with remove buttons
    for (var i = 0; i < existingLabels.length; i++) {
      var lbl = existingLabels[i];
      var row = createEl("div", "label-picker-row");
      row.style.display = "flex";
      row.style.alignItems = "center";
      row.style.gap = "4px";
      row.style.marginBottom = "3px";

      var colorDot = createEl("span", "label-color-dot");
      colorDot.style.width = "10px";
      colorDot.style.height = "10px";
      colorDot.style.borderRadius = "50%";
      colorDot.style.backgroundColor = lbl.color || LABEL_COLORS[0];
      colorDot.style.flexShrink = "0";

      var textSpan = createEl("span", "label-picker-text");
      textSpan.textContent = lbl.text;
      textSpan.style.color = "#fff";
      textSpan.style.fontSize = "12px";
      textSpan.style.flexGrow = "1";
      textSpan.style.overflow = "hidden";
      textSpan.style.textOverflow = "ellipsis";
      textSpan.style.whiteSpace = "nowrap";

      var removeBtn = createEl("button", "label-remove-btn");
      removeBtn.type = "button";
      removeBtn.textContent = "\u00d7";
      removeBtn.title = "Remove label";
      removeBtn.style.background = "transparent";
      removeBtn.style.border = "none";
      removeBtn.style.color = "#aaa";
      removeBtn.style.fontSize = "14px";
      removeBtn.style.cursor = "pointer";
      removeBtn.addEventListener("click", (function (cKey, labelId) {
        return function () {
          self.removeLabel(cKey, labelId);
          self.showLabelPicker(cKey, overlayEl); // refresh picker
        };
      })(cardKey, lbl.id));

      row.appendChild(colorDot);
      row.appendChild(textSpan);
      row.appendChild(removeBtn);
      surface.appendChild(row);
    }

    // Color selector row
    var colorRow = createEl("div", "label-color-row");
    colorRow.style.display = "flex";
    colorRow.style.gap = "3px";
    colorRow.style.marginTop = "4px";
    colorRow.style.paddingTop = "4px";
    colorRow.style.borderTop = "1px solid rgba(255,255,255,0.1)";

    for (var c = 0; c < LABEL_COLORS.length; c++) {
      var dot = createEl("span", "label-color-option");
      dot.style.width = "14px";
      dot.style.height = "14px";
      dot.style.borderRadius = "50%";
      dot.style.backgroundColor = LABEL_COLORS[c];
      dot.style.cursor = "pointer";
      dot.title = "Select color";
      colorRow.appendChild(dot);
    }

    surface.appendChild(colorRow);

    // Text input row
    var textRow = createEl("div", "label-text-row");
    textRow.style.display = "flex";
    textRow.style.gap = "3px";
    textRow.style.marginTop = "4px";

    var textInput = createEl("input", "label-text-input");
    textInput.type = "text";
    textInput.placeholder = "Label name...";
    var datalistId = "card-label-options-" + String(Date.now());
    var datalist = createEl("datalist", "label-text-options");
    datalist.id = datalistId;
    var knownLabels = {};
    Object.keys(this.labels || {}).forEach(function (key) {
      var entries = Array.isArray(self.labels[key]) ? self.labels[key] : [];
      entries.forEach(function (label) {
        var value = String(label && label.text || "").trim();
        if (!value || knownLabels[value.toLowerCase()]) return;
        knownLabels[value.toLowerCase()] = true;
        var option = document.createElement("option");
        option.value = value;
        datalist.appendChild(option);
      });
    });
    textInput.setAttribute("list", datalistId);
    textInput.setAttribute("aria-label", "Choose an existing label or enter a new label");
    surface.appendChild(datalist);
    textInput.style.flexGrow = "1";
    textInput.style.background = "rgba(255,255,255,0.1)";
    textInput.style.border = "1px solid rgba(255,255,255,0.2)";
    textInput.style.borderRadius = "4px";
    textInput.style.color = "#fff";
    textInput.style.fontSize = "12px";
    textInput.style.padding = "3px 6px";
    textInput.style.outline = "none";

    var addLabelBtn = createEl("button", "label-add-confirm-btn");
    addLabelBtn.type = "button";
    addLabelBtn.textContent = "+";
    addLabelBtn.title = "Add label";
    addLabelBtn.style.background = "rgba(255,255,255,0.15)";
    addLabelBtn.style.border = "none";
    addLabelBtn.style.borderRadius = "4px";
    addLabelBtn.style.color = "#fff";
    addLabelBtn.style.fontSize = "14px";
    addLabelBtn.style.cursor = "pointer";
    addLabelBtn.style.padding = "3px 8px";

    var selectedColor = LABEL_COLORS[0];
    textInput.addEventListener("keydown", (function () {
      return function (e) {
        if (e.key === "Enter") {
          var name = textInput.value.trim();
          if (name) {
            self.addLabel(cardKey, name, selectedColor);
            self.showLabelPicker(cardKey, overlayEl); // dynamic structural loop sync
          }
        } else if (e.key === "Escape") {
          self.removeLabelPicker();
        }
      };
    })());

    addLabelBtn.addEventListener("click", function () {
      var text = textInput.value.trim();
      if (text) {
        self.addLabel(cardKey, text, selectedColor);
        self.showLabelPicker(cardKey, overlayEl);
      }
    });

    textInput.addEventListener("change", function () {
      var chosen = textInput.value.trim();
      if (!chosen) return;
      var canonical = Object.keys(knownLabels).find(function (key) { return key === chosen.toLowerCase(); });
      if (canonical) {
        for (var labelKey in self.labels) {
          var matches = Array.isArray(self.labels[labelKey]) ? self.labels[labelKey] : [];
          for (var labelIndex = 0; labelIndex < matches.length; labelIndex++) {
            if (String(matches[labelIndex].text || "").trim().toLowerCase() === canonical) {
              textInput.value = String(matches[labelIndex].text || "").trim();
              return;
            }
          }
        }
      }
    });

    // Click on color dot to select it (Using hex index matching to keep data unified format-agnostic)
    var colorDots = surface.querySelectorAll(".label-color-option");
    for (var cd = 0; cd < colorDots.length; cd++) {
      colorDots[cd].addEventListener("click", (function (dot, hexColor) {
        return function () {
          selectedColor = hexColor;
          var dots = surface.querySelectorAll(".label-color-option");
          for (var d = 0; d < dots.length; d++) {
            dots[d].style.outline = "none";
          }
          dot.style.outline = "2px solid #fff";
        };
      })(colorDots[cd], LABEL_COLORS[cd]));
    }

    // Default select active layout visual highlight context matching line item sequence loop
    if (colorDots[0]) colorDots[0].style.outline = "2px solid #fff";

    textRow.appendChild(textInput);
    textRow.appendChild(addLabelBtn);
    surface.appendChild(textRow);

    picker.appendChild(surface);
    overlayEl.parentNode.insertBefore(picker, overlayEl.nextSibling);

    this._currentPicker = picker;
    this._currentPickerCard = pickerCard;
    textInput.focus();

    // Prevent component context-actions from firing root triggers
    picker.addEventListener("click", function (event) { event.stopPropagation(); });
    picker.addEventListener("contextmenu", function (event) { event.stopPropagation(); });

    // Close on outside click
    this._pickerCloseHandler = function (e) {
      if (!picker.contains(e.target) && !overlayEl.contains(e.target)) {
        self.removeLabelPicker();
      }
    };
    setTimeout(function () {
      if (self._currentPicker === picker) {
        // Capture before card/article handlers can stop propagation. This
        // ensures clicking another card dismisses the active picker too.
        document.addEventListener("click", self._pickerCloseHandler, true);
      }
    }, 10);
  };

  CardLabelManager.prototype.removeLabelPicker = function () {
    if (this._pickerCloseHandler) {
      document.removeEventListener("click", this._pickerCloseHandler, true);
      this._pickerCloseHandler = null;
    }
    if (this._currentPicker) {
      this._currentPicker.remove();
      this._currentPicker = null;
    }
    if (this._currentPickerCard) {
      this._currentPickerCard.classList.remove("has-label-picker");
      this._currentPickerCard = null;
    }
  };

  CardLabelManager.prototype.cleanupLabelUI = function () {
    var overlays = this.root.querySelectorAll("[data-label-overlay]");
    for (var i = 0; i < overlays.length; i++) {
      overlays[i].remove();
    }
    this.removeLabelPicker();
  };

  /*
  addLabel — Adds a label to a card.
  */
  CardLabelManager.prototype.addLabel = function (cardKey, text, color) {
    if (!cardKey) return null;
    text = String(text || "").trim().slice(0, 50);
    color = String(color || LABEL_COLORS[0]);

    if (!this.labels[cardKey]) this.labels[cardKey] = [];
    var normalizedText = text.toLowerCase();
    for (var existingIndex = 0; existingIndex < this.labels[cardKey].length; existingIndex++) {
      if (String(this.labels[cardKey][existingIndex].text || "").trim().toLowerCase() === normalizedText) {
        return this.labels[cardKey][existingIndex];
      }
    }

    var labelObj = {
      id: generateId(),
      text: text,
      color: color,
      created: Date.now()
    };

    this.labels[cardKey].push(labelObj);
    saveLabelsToStorage(this.labels);

    // Sync card label state update layout inline rendering node metrics loop updates
    var cardEls = this.root.querySelectorAll("[name='cardfile-card']");
    for (var i = 0; i < cardEls.length; i++) {
      if (getCardKey(cardEls[i]) === cardKey) {
        this.ensureLabelOverlay(cardEls[i], cardKey);
      }
    }

    // Dispatch event for UI update
    try {
      document.dispatchEvent(new CustomEvent("cardlabel:add", {
        bubbles: true,
        detail: { cardKey: cardKey, label: labelObj }
      }));
    } catch (_) { }

    return labelObj;
  };

  /*
  removeLabel — Removes a label from a card.
  */
  CardLabelManager.prototype.removeLabel = function (cardKey, labelId) {
    if (!cardKey || !labelId) return false;
    if (!this.labels[cardKey]) return false;

    var idx = -1;
    for (var i = 0; i < this.labels[cardKey].length; i++) {
      if (this.labels[cardKey][i].id === labelId) {
        idx = i;
        break;
      }
    }
    if (idx === -1) return false;

    this.labels[cardKey].splice(idx, 1);

    if (!this.labels[cardKey].length) {
      delete this.labels[cardKey];
    }

    saveLabelsToStorage(this.labels);

    // Repaint affected card overlays safely inline structure matrix matching
    var cardEls = this.root.querySelectorAll("[name='cardfile-card']");
    for (var i = 0; i < cardEls.length; i++) {
      if (getCardKey(cardEls[i]) === cardKey) {
        this.ensureLabelOverlay(cardEls[i], cardKey);
      }
    }

    try {
      document.dispatchEvent(new CustomEvent("cardlabel:remove", {
        bubbles: true,
        detail: { cardKey: cardKey, labelId: labelId }
      }));
    } catch (_) { }

    return true;
  };

  /*
  getLabelsForCard — Returns labels for a given card key.
  */
  CardLabelManager.prototype.getLabelsForCard = function (cardKey) {
    if (!cardKey) return [];
    return this.labels[cardKey] || [];
  };

  CardLabelManager.prototype.matchesCardKey = function (cardKey, activeFilters) {
    var filterKeys = Object.keys(activeFilters || this.activeFilters || {});
    if (!filterKeys.length) return true;

    var cardLabels = this.getLabelsForCard(cardKey);
    for (var f = 0; f < filterKeys.length; f++) {
      var found = false;
      for (var l = 0; l < cardLabels.length; l++) {
        var label = cardLabels[l] || {};
        if (String(label.id || "") === String(filterKeys[f]) || String(label.text || "") === String(filterKeys[f])) {
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
  };

  /*
  toggleFilter — Toggles a label as an active gallery filter.
  */
  CardLabelManager.prototype.toggleFilter = function (labelKey) {
    labelKey = String(labelKey || "").trim();
    if (!labelKey) return;

    if (this.activeFilters[labelKey]) {
      delete this.activeFilters[labelKey];
    } else {
      this.activeFilters[labelKey] = true;
    }

    try {
      document.dispatchEvent(new CustomEvent("cardlabel:filter-change", {
        bubbles: true,
        detail: { activeFilters: Object.assign({}, this.activeFilters) }
      }));
    } catch (_) { }
  };

  /*
  filterCardsByLabels — Returns array of card elements that match all active filters.
  If no filters are active, returns all cards.
  */
  CardLabelManager.prototype.filterCardsByLabels = function (cardEls) {
    var filterKeys = Object.keys(this.activeFilters);
    if (!filterKeys.length) return cardEls;

    var result = [];
    for (var i = 0; i < cardEls.length; i++) {
      var cardEl = cardEls[i];
      var cardKey = getCardKey(cardEl);
      if (!cardKey) continue;

      if (this.matchesCardKey(cardKey, this.activeFilters)) result.push(cardEl);
    }

    return result;
  };

  /*
  onCardClick — Handles card clicks for label interactions.
  */
  CardLabelManager.prototype.onCardClick = function (e) {
    var target = e.target;
    if (!target) return;

    // Handle label badge click (view/edit)
    var badge = target.closest("[data-label-id]");
    if (badge) {
      e.stopPropagation();
      return; // Future: show label details
    }

    // Handle add button click
    var addBtn = target.closest(".label-add-btn");
    if (addBtn) {
      e.preventDefault();
      e.stopPropagation();
      var overlay = addBtn.closest("[data-label-overlay]");
      var cardEl = addBtn.closest("[name='cardfile-card']");
      if (overlay && cardEl) {
        var cardKey = getCardKey(cardEl);
        this.showLabelPicker(cardKey, overlay);
      }
      return;
    }

    // Long press for mobile label picker
    if (e.detail === 0 && target.closest) {
      var card = target.closest("[name='cardfile-card']");
      if (card) {
        this._longPressCard = card;
        this._longPressTimer = setTimeout((function () {
          if (this._longPressCard) {
            var key = getCardKey(this._longPressCard);
            var overlay = this._longPressCard.querySelector("[data-label-overlay]");
            if (key && overlay) this.showLabelPicker(key, overlay);
          }
          this._longPressTimer = null;
        }).bind(this), 500);
      }
    }
  };

  /*
  onContextMenu — Reserved for the future global contextual menu. Label
  management is intentionally activated by the article's add-label button.
  */
  CardLabelManager.prototype.onContextMenu = function (e) {
    var card = e.target ? e.target.closest("[name='cardfile-card']") : null;
    if (!card) return;

    e.preventDefault();
    var key = getCardKey(card);
    var overlay = card.querySelector("[data-label-overlay]");
    if (key && !overlay) {
      // Create a temporary overlay for context menu
      var thumb = card.querySelector(".promptcard-card__thumbnail");
      if (thumb) {
        overlay = createEl("div", "label-overlay");
        overlay.setAttribute("data-label-overlay", "");
        thumb.appendChild(overlay);
      }
    }
    if (key && overlay) this.showLabelPicker(key, overlay);
  };

  /*
  getAllLabels — Returns all unique labels across all cards.
  */
  CardLabelManager.prototype.getAllLabels = function () {
    var map = {};
    for (var cardKey in this.labels) {
      if (!this.labels.hasOwnProperty(cardKey)) continue;
      var cardLabels = this.labels[cardKey];
      for (var i = 0; i < cardLabels.length; i++) {
        var lbl = cardLabels[i];
        if (!map[lbl.text]) {
          map[lbl.text] = { id: lbl.text, text: lbl.text, color: lbl.color, count: 0 };
        }
        map[lbl.text].count++;
      }
    }
    return Object.values(map);
  };

  /*
  clearAllLabels — Removes all labels (with confirmation).
  */
  CardLabelManager.prototype.clearAllLabels = function () {
    if (!confirm("Clear all card labels? This cannot be undone.")) return false;
    this.labels = {};
    saveLabelsToStorage({});
    this.activeFilters = {};

    this.cleanupLabelUI();

    try {
      document.dispatchEvent(new CustomEvent("cardlabels:cleared", { bubbles: true }));
    } catch (_) { }

    return true;
  };

  global.CardLabelManager = CardLabelManager;
})(window);
