/*
 * CardQueryContract
 * ------------------
 * Shared, game-neutral query envelope for Collection, card pickers, and
 * Brewery.  Consumers may expose different controls, but they pass the same
 * normalized shape to filtering, sorting, retrieval, and future providers.
 */
(function (global) {
  "use strict";

  var DEFAULTS = {
    game: "",
    search: "",
    scope: "",
    filters: {},
    sort: { key: "name", direction: "asc" },
    availability: "any",
    context: {}
  };

  function cloneObject(value) {
    var result = {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return result;
    for (var key in value) if (value.hasOwnProperty(key)) result[key] = value[key];
    return result;
  }

  function normalizeValues(value) {
    var values = Array.isArray(value) ? value : (value === undefined || value === null || value === "" ? [] : [value]);
    return values.map(function (entry) { return String(entry || "").trim(); }).filter(Boolean);
  }

  function normalizeSort(sort) {
    sort = sort && typeof sort === "object" ? sort : {};
    return {
      key: String(sort.key || sort.field || DEFAULTS.sort.key),
      direction: String(sort.direction || "asc").toLowerCase() === "desc" ? "desc" : "asc"
    };
  }

  function normalize(options) {
    options = options && typeof options === "object" ? options : {};
    var filters = {};
    var sourceFilters = options.filters && typeof options.filters === "object" ? options.filters : {};
    for (var filterKey in sourceFilters) {
      if (sourceFilters.hasOwnProperty(filterKey)) {
        var values = normalizeValues(sourceFilters[filterKey]);
        if (values.length) filters[String(filterKey)] = values;
      }
    }
    return {
      game: String(options.game || DEFAULTS.game).toLowerCase(),
      search: String(options.search || "").trim(),
      scope: String(options.scope || "").trim(),
      filters: filters,
      sort: normalizeSort(options.sort),
      availability: String(options.availability || DEFAULTS.availability).toLowerCase(),
      context: cloneObject(options.context)
    };
  }

  function fromBreweryIntent(intent, game) {
    intent = intent && typeof intent === "object" ? intent : {};
    return normalize({
      game: game,
      scope: intent.searchScope || "working-deck",
      filters: {
        format: intent.format,
        mode: intent.mode,
        colors: intent.color && intent.color !== "any" ? intent.color : ""
      },
      context: { source: "brewery-intent" }
    });
  }

  global.CardQueryContract = {
    defaults: function () { return normalize(DEFAULTS); },
    normalize: normalize,
    fromBreweryIntent: fromBreweryIntent,
    normalizeValues: normalizeValues
  };
})(typeof window !== "undefined" ? window : this);
