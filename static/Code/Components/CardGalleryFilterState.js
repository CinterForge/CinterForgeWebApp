/*
CardGalleryFilterState
----------------------
Shared state helpers for profile-backed gallery filter controls.

UI components still own rendering, focus, and menus. These helpers keep selected
filter values, active query filters, and metadata availability semantics aligned.
*/
(function (global) {
  "use strict";

  function getSelectedValues(activeFilterValues, name) {
    var values = activeFilterValues && activeFilterValues[name];
    return Array.isArray(values) ? values.slice() : [];
  }

  function setSelectedValues(activeFilterValues, name, values) {
    activeFilterValues = activeFilterValues || {};
    values = Array.isArray(values) ? values.slice() : [];
    if (values.length) activeFilterValues[name] = values;
    else delete activeFilterValues[name];
    return activeFilterValues;
  }

  function toggleValue(activeFilterValues, filter, value) {
    filter = filter || {};
    var name = filter.name || "";
    value = String(value || "");
    var values = getSelectedValues(activeFilterValues, name);
    var exists = values.indexOf(value) >= 0;
    if (filter.type === "single-select") {
      values = exists ? [] : [value];
    } else if (exists) {
      values = values.filter(function (candidate) { return candidate !== value; });
    } else {
      values.push(value);
    }
    setSelectedValues(activeFilterValues, name, values);
    return values;
  }

  function buildActiveFilters(profileFilters, activeFilterValues) {
    var result = [];
    profileFilters = Array.isArray(profileFilters) ? profileFilters : [];
    for (var i = 0; i < profileFilters.length; i++) {
      var filter = profileFilters[i] || {};
      var values = getSelectedValues(activeFilterValues, filter.name);
      if (!values.length) continue;
      result.push({
        name: filter.name,
        label: filter.label || filter.name,
        field: filter.field || filter.name,
        operator: filter.operator || "in",
        values: values
      });
    }
    return result;
  }

  function getFilterField(filter) {
    filter = filter || {};
    return filter.optionsSource || filter.field || filter.name || "";
  }

  function getFilterAvailability(filter, items) {
    var field = getFilterField(filter);
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.getFieldAvailability === "function") {
      return global.CardGalleryQuery.getFieldAvailability(field, items);
    }
    items = Array.isArray(items) ? items : [];
    return {
      field: field,
      total: items.length,
      available: 0,
      missing: items.length,
      state: items.length ? "missing" : "unknown"
    };
  }

  function normalizeOption(option) {
    if (option && typeof option === "object") {
      var value = option.value !== undefined && option.value !== null ? option.value : option.label;
      value = String(value || "").trim();
      var label = option.label !== undefined && option.label !== null ? option.label : value;
      var result = {};
      for (var key in option) {
        if (option.hasOwnProperty(key)) result[key] = option[key];
      }
      result.value = value;
      result.label = String(label || value);
      return result;
    }
    var text = String(option || "").trim();
    return { value: text, label: text };
  }

  function valueAtPath(item, path) {
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.valueAtPath === "function") {
      return global.CardGalleryQuery.valueAtPath(item, path);
    }
    var cur = item || {};
    var parts = String(path || "").split(".");
    for (var i = 0; i < parts.length; i++) {
      if (cur === undefined || cur === null) return "";
      if (Array.isArray(cur)) {
        var rest = parts.slice(i).join(".");
        var values = [];
        for (var a = 0; a < cur.length; a++) {
          var nested = valueAtPath(cur[a], rest);
          if (Array.isArray(nested)) values = values.concat(nested);
          else if (nested !== "") values.push(nested);
        }
        return values;
      }
      cur = cur[parts[i]];
    }
    return cur === undefined || cur === null ? "" : cur;
  }

  function discoverOptions(items, field) {
    if (global.CardGalleryQuery && typeof global.CardGalleryQuery.discoverOptions === "function") {
      return global.CardGalleryQuery.discoverOptions(items, field);
    }
    items = Array.isArray(items) ? items : [];
    var seen = {};
    var options = [];
    for (var i = 0; i < items.length; i++) {
      var value = valueAtPath(items[i], field);
      var values = Array.isArray(value) ? value : [value];
      for (var v = 0; v < values.length; v++) {
        var option = normalizeOption(values[v]);
        if (!option.value || seen[option.value.toLowerCase()]) continue;
        seen[option.value.toLowerCase()] = true;
        options.push(option);
      }
    }
    options.sort(function (a, b) {
      return String(a.label || "").localeCompare(String(b.label || ""), undefined, { numeric: true, sensitivity: "base" });
    });
    return options;
  }

  function getFilterOptions(filter, items) {
    if (filter && Array.isArray(filter.options) && filter.options.length) {
      var fixedOptions = [];
      for (var i = 0; i < filter.options.length; i++) {
        var fixedOption = normalizeOption(filter.options[i]);
        if (fixedOption.value) fixedOptions.push(fixedOption);
      }
      return fixedOptions;
    }
    if (filter && filter.optionsSource) return discoverOptions(items, filter.optionsSource);
    return [];
  }

  global.CardGalleryFilterState = {
    getSelectedValues: getSelectedValues,
    setSelectedValues: setSelectedValues,
    toggleValue: toggleValue,
    buildActiveFilters: buildActiveFilters,
    getFilterField: getFilterField,
    getFilterAvailability: getFilterAvailability,
    normalizeOption: normalizeOption,
    discoverOptions: discoverOptions,
    getFilterOptions: getFilterOptions
  };
})(typeof window !== "undefined" ? window : this);
