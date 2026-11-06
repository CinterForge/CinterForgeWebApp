/*
CardGalleryFilterControl
------------------------
Shared DOM helpers for profile-backed gallery filter chips and menus.

The helpers are stateless. Surfaces provide option, selected-value, menu-id, and
metadata callbacks, while owning event handlers, focus policy, and query updates.
*/
(function (global) {
  "use strict";

  function callOption(options, name, fallback) {
    options = options || {};
    return typeof options[name] === "function" ? options[name] : fallback;
  }

  function getMenuId(filter, index, options) {
    filter = filter || {};
    var callback = callOption(options, "getMenuId", null);
    if (callback) return callback(filter.name || "", index || 0, filter);
    var safe = String(filter.name || "filter").toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
    return "card-gallery-filter-menu-" + safe + "-" + (index || 0);
  }

  function getSelectedValues(filter, options) {
    var callback = callOption(options, "getSelectedValues", null);
    var values = callback ? callback(filter.name || "", filter) : [];
    return Array.isArray(values) ? values.slice() : [];
  }

  function getFilter(name, options) {
    var callback = callOption(options, "getFilter", null);
    var filter = callback ? callback(name || "") : null;
    return filter || { name: name || "" };
  }

  function getFilterOptions(filter, options) {
    var callback = callOption(options, "getFilterOptions", null);
    var values = callback
      ? callback(filter)
      : (global.CardGalleryFilterState && typeof global.CardGalleryFilterState.getFilterOptions === "function"
        ? global.CardGalleryFilterState.getFilterOptions(filter, [])
        : []);
    return Array.isArray(values) ? values : [];
  }

  function getAvailability(filter, options) {
    var callback = callOption(options, "getAvailability", null);
    var availability = callback
      ? callback(filter)
      : (global.CardGalleryFilterState && typeof global.CardGalleryFilterState.getFilterAvailability === "function"
        ? global.CardGalleryFilterState.getFilterAvailability(filter, [])
        : null);
    return availability || { field: "", total: 0, available: 0, missing: 0, state: "unknown" };
  }

  function formatMessage(template, values) {
    var message = template === undefined || template === null ? "" : String(template);
    values = values || {};
    return message.replace(/\{([^}]+)\}/g, function (match, key) {
      key = String(key || "").trim();
      return values[key] === undefined || values[key] === null ? "" : String(values[key]);
    });
  }

  function resolveMessage(descriptor, options) {
    if (descriptor === undefined || descriptor === null) return "";
    if (typeof descriptor !== "object") return String(descriptor);
    var callback = callOption(options, "resolveMessage", null);

    var key = String(descriptor.key || descriptor.i18nKey || "").trim();
    var values = descriptor.values || descriptor.params || {};
    var fallback = descriptor.fallback;
    if (fallback === undefined || fallback === null) fallback = descriptor.text || descriptor.message || key || "";
    if (callback) {
      var resolved = callback(descriptor);
      if (resolved !== undefined && resolved !== null && String(resolved) !== "") return String(resolved);
    }
    var template = "";
    try {
      var catalog = global.CinterForgeI18n || {};
      if (catalog && key) {
        if (catalog.messages && catalog.messages[key] !== undefined) template = catalog.messages[key];
        else if (catalog.status && catalog.status[key] !== undefined) template = catalog.status[key];
        else if (catalog[key] !== undefined) template = catalog[key];
      }
    } catch (_) { }
    return formatMessage(template || fallback, values);
  }

  function syncMetadataAttributes(element, availability) {
    if (!element || !availability) return;
    element.setAttribute("data-metadata-state", availability.state || "unknown");
    element.setAttribute("data-metadata-field", availability.field || "");
    element.setAttribute("data-metadata-missing", String(availability.missing || 0));
    if (element.classList && typeof element.classList.toggle === "function") {
      element.classList.toggle("has-partial-metadata", availability.state === "partial");
      element.classList.toggle("has-missing-metadata", availability.state === "missing");
    }
  }

  function createChip(filter, index, options) {
    filter = filter || {};
    var chip = document.createElement("button");
    chip.type = "button";
    chip.className = "filter-chip";
    chip.setAttribute("data-filter-segment", filter.name || "");
    chip.setAttribute("data-filter-type", filter.type || "multi-select");
    chip.setAttribute("aria-haspopup", "menu");
    chip.setAttribute("aria-expanded", "false");
    chip.setAttribute("aria-controls", getMenuId(filter, index, options));
    chip.setAttribute("aria-pressed", "false");
    chip.title = filter.description || "Filter by " + (filter.label || filter.name || "value");
    chip.textContent = filter.label || filter.name || "Filter";
    syncMetadataAttributes(chip, getAvailability(filter, options));

    var values = getSelectedValues(filter, options);
    var count = values.length || filter.count || 0;
    if (count) {
      var countBadge = document.createElement("span");
      countBadge.className = "filter-chip__count";
      countBadge.textContent = String(count);
      chip.appendChild(countBadge);
    }
    return chip;
  }

  function appendMetadataNote(menu, availability, options) {
    if (!menu || !availability) return;
    if (availability.state !== "partial" && availability.state !== "missing") return;
    var note = document.createElement("div");
    note.className = "filter-menu__note";
    note.setAttribute("role", availability.state === "missing" ? "alert" : "note");
    note.textContent = availability.state === "missing"
      ? resolveMessage({
        key: "gallery.filter.metadata.missing",
        fallback: "No cards in this view include this metadata."
      }, options)
      : resolveMessage({
        key: availability.missing === 1 ? "gallery.filter.metadata.partial" : "gallery.filter.metadata.partialMany",
        values: { count: availability.missing || 0 },
        fallback: "{count} card" + (availability.missing === 1 ? "" : "s") + " in this view do not include this metadata."
      }, options);
    menu.appendChild(note);
  }

  function populateMenu(menu, filter, options) {
    if (!menu || !filter) return;
    menu.innerHTML = "";
    var filterOptions = getFilterOptions(filter, options);
    var availability = getAvailability(filter, options);
    syncMetadataAttributes(menu, availability);

    if (!filterOptions.length) {
      var none = document.createElement("div");
      none.className = "filter-menu__empty";
      none.textContent = resolveMessage({
        key: filter.optionsSource ? "gallery.filter.empty.metadataValues" : "gallery.filter.empty.noOptions",
        fallback: filter.optionsSource ? "No metadata values in this view." : "No filter options."
      }, options);
      menu.appendChild(none);
      appendMetadataNote(menu, availability, options);
      return;
    }

    for (var i = 0; i < filterOptions.length; i++) {
      var option = filterOptions[i] || {};
      var value = option.value !== undefined && option.value !== null ? option.value : option.label;
      value = String(value || "").trim();
      if (!value) continue;
      var item = document.createElement("button");
      item.type = "button";
      item.className = "filter-menu__item";
      item.setAttribute("role", "menuitemcheckbox");
      item.setAttribute("aria-checked", "false");
      item.setAttribute("data-filter-name", filter.name || "");
      item.setAttribute("data-filter-value", value);
      item.textContent = option.label || value;
      menu.appendChild(item);
    }
    appendMetadataNote(menu, availability, options);
  }

  function createMenu(filter, index, options) {
    filter = filter || {};
    var menu = document.createElement("div");
    menu.className = "filter-menu";
    menu.setAttribute("data-filter-menu", filter.name || "");
    menu.id = getMenuId(filter, index, options);
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    populateMenu(menu, filter, options);
    return menu;
  }

  function renderSegments(container, filters, options) {
    if (!container) return;
    container.innerHTML = "";
    if (!Array.isArray(filters)) return;

    for (var i = 0; i < filters.length; i++) {
      var filter = filters[i] || {};
      var group = document.createElement("div");
      group.className = "filter-segment";
      group.appendChild(createChip(filter, i, options));
      group.appendChild(createMenu(filter, i, options));
      container.appendChild(group);
    }
  }

  function syncChipState(container, name, options) {
    if (!container) return;
    var filter = getFilter(name, options);
    var chip = container.querySelector('[data-filter-segment="' + String(name || "") + '"]');
    if (!chip) return;

    var values = getSelectedValues(filter, options);
    chip.setAttribute("aria-pressed", values.length ? "true" : "false");
    if (chip.classList && typeof chip.classList.toggle === "function") chip.classList.toggle("is-active", !!values.length);

    var badge = chip.querySelector(".filter-chip__count");
    if (values.length && !badge) {
      badge = document.createElement("span");
      badge.className = "filter-chip__count";
      chip.appendChild(badge);
    }
    if (badge) {
      badge.textContent = String(values.length);
      badge.hidden = !values.length;
    }
    syncMetadataAttributes(chip, getAvailability(filter, options));
  }

  function syncMenuState(container, name, options) {
    if (!container) return;
    var filter = getFilter(name, options);
    var values = getSelectedValues(filter, options);
    var items = container.querySelectorAll('[data-filter-name="' + String(name || "") + '"]');
    for (var i = 0; i < items.length; i++) {
      var checked = values.indexOf(items[i].getAttribute("data-filter-value") || "") >= 0;
      items[i].setAttribute("aria-checked", checked ? "true" : "false");
      if (items[i].classList && typeof items[i].classList.toggle === "function") {
        items[i].classList.toggle("is-selected", checked);
      }
    }
  }

  global.CardGalleryFilterControl = {
    getMenuId: getMenuId,
    renderSegments: renderSegments,
    createChip: createChip,
    createMenu: createMenu,
    populateMenu: populateMenu,
    appendMetadataNote: appendMetadataNote,
    syncMetadataAttributes: syncMetadataAttributes,
    syncChipState: syncChipState,
    syncMenuState: syncMenuState,
    resolveMessage: resolveMessage
  };
})(typeof window !== "undefined" ? window : this);
