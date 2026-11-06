/*
CardGalleryQuery
----------------
Shared query helpers for gallery-like card surfaces.

The helpers are data-only. UI components own rendering, focus, and status copy.
*/
(function (global) {
  "use strict";

  function valueAtPath(item, path) {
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

  function itemHasFieldValue(item, field) {
    var value = valueAtPath(item, field);
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === "object") return Object.keys(value).length > 0;
    return String(value || "").trim() !== "";
  }

  function getFieldAvailability(field, items) {
    items = Array.isArray(items) ? items : [];
    var available = 0;
    for (var i = 0; i < items.length; i++) {
      if (itemHasFieldValue(items[i], field)) available++;
    }
    return {
      field: field,
      total: items.length,
      available: available,
      missing: Math.max(0, items.length - available),
      state: !items.length ? "unknown" : (available ? (available === items.length ? "complete" : "partial") : "missing")
    };
  }

  function getQueryFieldAvailability(filters, sort, items) {
    var fields = {};
    filters = Array.isArray(filters) ? filters : [];
    for (var i = 0; i < filters.length; i++) {
      if (filters[i] && filters[i].field) fields[filters[i].field] = true;
    }
    if (sort && sort.field) fields[sort.field] = true;

    var result = {};
    for (var field in fields) {
      if (fields.hasOwnProperty(field)) result[field] = getFieldAvailability(field, items);
    }
    return result;
  }

  function getMetadataRequirementAvailability(requirements, items) {
    requirements = requirements || {};
    var required = Array.isArray(requirements.required) ? requirements.required : [];
    var recommended = Array.isArray(requirements.recommended) ? requirements.recommended : [];
    var fields = [];
    var result = {
      required: {},
      recommended: {},
      missingRequired: [],
      missingRecommended: [],
      partialRequired: [],
      partialRecommended: [],
      state: "unknown"
    };

    for (var r = 0; r < required.length; r++) {
      var requiredField = String(required[r] || "").trim();
      if (!requiredField) continue;
      result.required[requiredField] = getFieldAvailability(requiredField, items);
      fields.push(result.required[requiredField]);
      if (result.required[requiredField].state === "missing") result.missingRequired.push(requiredField);
      else if (result.required[requiredField].state === "partial") result.partialRequired.push(requiredField);
    }
    for (var c = 0; c < recommended.length; c++) {
      var recommendedField = String(recommended[c] || "").trim();
      if (!recommendedField) continue;
      result.recommended[recommendedField] = getFieldAvailability(recommendedField, items);
      fields.push(result.recommended[recommendedField]);
      if (result.recommended[recommendedField].state === "missing") result.missingRecommended.push(recommendedField);
      else if (result.recommended[recommendedField].state === "partial") result.partialRecommended.push(recommendedField);
    }

    if (!fields.length) result.state = "unknown";
    else if (result.missingRequired.length) result.state = "missing-required";
    else {
      var hasPartial = false;
      var hasUnknown = false;
      var hasMissingRecommended = !!result.missingRecommended.length;
      for (var i = 0; i < fields.length; i++) {
        if (fields[i].state === "partial") hasPartial = true;
        else if (fields[i].state === "unknown") hasUnknown = true;
      }
      result.state = hasUnknown ? "unknown" : (hasPartial ? "partial" : (hasMissingRecommended ? "missing-recommended" : "complete"));
    }
    return result;
  }

  function discoverOptions(items, field) {
    items = Array.isArray(items) ? items : [];
    var seen = {};
    var options = [];
    for (var i = 0; i < items.length; i++) {
      var value = valueAtPath(items[i], field);
      var values = Array.isArray(value) ? value : [value];
      for (var v = 0; v < values.length; v++) {
        var text = String(values[v] || "").trim();
        if (!text || seen[text.toLowerCase()]) continue;
        seen[text.toLowerCase()] = true;
        options.push({ value: text, label: text });
      }
    }
    options.sort(function (a, b) {
      return String(a.label || "").localeCompare(String(b.label || ""), undefined, { numeric: true, sensitivity: "base" });
    });
    return options;
  }

  function matchesLegalityFilter(itemValue, values) {
    if (!itemValue || typeof itemValue !== "object") return false;
    for (var i = 0; i < values.length; i++) {
      var key = String(values[i] || "").toLowerCase();
      var state = itemValue[key] || itemValue[String(values[i] || "")];
      if (String(state || "").toLowerCase() === "legal") return true;
    }
    return false;
  }

  function matchesTextContainsAny(itemValue, values) {
    var haystack = Array.isArray(itemValue) ? itemValue.join(" ") : String(itemValue || "");
    haystack = haystack.toLowerCase();
    if (!haystack) return false;
    for (var i = 0; i < values.length; i++) {
      if (haystack.indexOf(String(values[i] || "").toLowerCase()) >= 0) return true;
    }
    return false;
  }

  function matchesArrayContainsAny(itemValue, values) {
    var list = Array.isArray(itemValue) ? itemValue : (itemValue === "" || itemValue === undefined || itemValue === null ? [] : [itemValue]);
    for (var i = 0; i < list.length; i++) {
      for (var v = 0; v < values.length; v++) {
        if (String(list[i] || "").toLowerCase() === String(values[v] || "").toLowerCase()) return true;
      }
    }
    return false;
  }

  function matchesAnyValue(itemValue, values) {
    if (Array.isArray(itemValue)) return matchesArrayContainsAny(itemValue, values);
    var text = String(itemValue || "").toLowerCase();
    if (!text) return false;
    for (var i = 0; i < values.length; i++) {
      if (text === String(values[i] || "").toLowerCase()) return true;
    }
    return false;
  }

  function matchesFilter(item, filter) {
    filter = filter || {};
    var values = Array.isArray(filter.values) ? filter.values : [];
    if (!values.length) return true;
    var itemValue = valueAtPath(item, filter.field || filter.name);
    var operator = String(filter.operator || "in");
    if (operator === "legality") return matchesLegalityFilter(itemValue, values);
    if (operator === "containsAnyText") return matchesTextContainsAny(itemValue, values);
    if (operator === "containsAny") return matchesArrayContainsAny(itemValue, values);
    return matchesAnyValue(itemValue, values);
  }

  function matchesFilters(item, filters) {
    filters = Array.isArray(filters) ? filters : [];
    for (var i = 0; i < filters.length; i++) {
      if (!matchesFilter(item, filters[i])) return false;
    }
    return true;
  }

  function getItemText(item, paths) {
    paths = Array.isArray(paths) ? paths : [];
    for (var i = 0; i < paths.length; i++) {
      var value = valueAtPath(item, paths[i]);
      if (String(value || "").trim()) return String(value || "");
    }
    return "";
  }

  function getItemNumber(item, paths) {
    var value = getItemText(item, paths);
    var n = Number(value);
    return isFinite(n) ? n : 0;
  }

  function getItemTime(item) {
    var value = getItemText(item, ["created", "modified", "date", "metadata.created", "metadata.modified", "metadata.date"]);
    var t = Date.parse(value);
    return isFinite(t) ? t : 0;
  }

  function getFieldTime(item, field) {
    var value = field ? valueAtPath(item, field) : "";
    if (Array.isArray(value)) value = value.length ? value[0] : "";
    var t = Date.parse(value);
    return isFinite(t) ? t : getItemTime(item);
  }

  function compareFieldValue(a, b, field, key) {
    if (field === "created" || field === "modified" || /(^|\.)created$|(^|\.)modified$|(^|\.)date$/i.test(String(field || "")) || key === "date") {
      return getFieldTime(a, field) - getFieldTime(b, field);
    }

    var av = valueAtPath(a, field);
    var bv = valueAtPath(b, field);
    var an = Number(av);
    var bn = Number(bv);
    var numericSort = /^(mana|cmc|hp|level|rank|link|atk|def|power|toughness|count|quantity)$/i.test(String(key || "")) || (av !== "" && bv !== "" && isFinite(an) && isFinite(bn));
    if (numericSort) {
      if (!isFinite(an)) an = 0;
      if (!isFinite(bn)) bn = 0;
      return an - bn;
    }
    return String(av || "").localeCompare(String(bv || ""), undefined, { numeric: true, sensitivity: "base" });
  }

  function pluralize(value) {
    value = String(value || "").trim();
    if (!value) return "";
    if (/s$/i.test(value)) return value;
    return value + "s";
  }

  function getProfileNouns(profile) {
    profile = profile || {};
    var copy = profile.copy || profile.galleryCopy || {};
    var singular = copy.itemSingular || profile.itemSingular || profile.itemNounSingular || profile.itemNoun || "card";
    var plural = copy.itemPlural || profile.itemPlural || profile.itemNounPlural || pluralize(singular);
    var collection = copy.itemCollection || profile.itemCollection || plural;
    return {
      singular: String(singular || "card"),
      plural: String(plural || "cards"),
      collection: String(collection || plural || "cards")
    };
  }

  function getProfileCapabilities(profile) {
    profile = profile || {};
    var explicit = profile.capabilities && typeof profile.capabilities === "object" ? profile.capabilities : {};
    var filters = Array.isArray(profile.filters) ? profile.filters : [];
    var sortOptions = Array.isArray(profile.sortOptions) ? profile.sortOptions : [];
    var searchFields = Array.isArray(profile.searchFields) ? profile.searchFields : [];
    var surfaceKinds = Array.isArray(profile.surfaceKinds) ? profile.surfaceKinds : [];
    return Object.assign({
      search: !!searchFields.length,
      filters: !!filters.length,
      sort: !!sortOptions.length,
      select: true,
      deck: surfaceKinds.indexOf("deck") >= 0,
      binder: surfaceKinds.indexOf("binder") >= 0,
      brewery: surfaceKinds.indexOf("brewery") >= 0,
      picker: surfaceKinds.indexOf("picker") >= 0
    }, explicit);
  }

  function normalizeLabels(labels) {
    labels = Array.isArray(labels) ? labels : [];
    var result = [];
    for (var i = 0; i < labels.length; i++) {
      var label = labels[i] || {};
      if (typeof label !== "object") label = { id: label, label: label };
      var id = label.id !== undefined && label.id !== null ? label.id : (label.value !== undefined && label.value !== null ? label.value : label.text);
      id = String(id || "").trim();
      var text = label.label !== undefined && label.label !== null ? label.label : (label.text !== undefined && label.text !== null ? label.text : id);
      if (!id && !text) continue;
      result.push({
        id: id || String(text || "").trim(),
        label: String(text || id || "").trim(),
        text: String(text || id || "").trim(),
        color: label.color || "",
        count: Number(label.count || 0) || 0
      });
    }
    return result;
  }

  function normalizeContext(options) {
    options = options || {};
    var context = options.context && typeof options.context === "object" ? options.context : {};
    return Object.assign({}, context, {
      scope: String(context.scope !== undefined ? context.scope : (options.scope || "")),
      folder: String(context.folder !== undefined ? context.folder : (options.folder || "")),
      parent: String(context.parent !== undefined ? context.parent : (options.parent || "")),
      container: String(context.container !== undefined ? context.container : (options.container || ""))
    });
  }

  function createConstraintSummary(options) {
    options = options || {};
    var search = String(options.search || "").trim();
    var filters = Array.isArray(options.filters) ? options.filters : [];
    var labels = normalizeLabels(options.labels || options.labelFilters || []);
    var context = normalizeContext(options);
    var contextActive = !!(context.folder || context.parent || context.container);
    var activeCount = 0;
    if (search) activeCount++;
    activeCount += filters.length;
    activeCount += labels.length;
    if (contextActive) activeCount++;
    return {
      active: activeCount > 0,
      activeCount: activeCount,
      search: search,
      hasSearch: !!search,
      filterCount: filters.length,
      labelCount: labels.length,
      hasContext: contextActive,
      context: context
    };
  }

  function getProfileMetadataRequirements(profile) {
    profile = profile || {};
    var requirements = profile.metadataRequirements || profile.metadata || {};
    var required = Array.isArray(requirements.required) ? requirements.required.slice() : [];
    var recommended = Array.isArray(requirements.recommended) ? requirements.recommended.slice() : [];
    return {
      required: required,
      recommended: recommended,
      fields: required.concat(recommended)
    };
  }

  function createState(options) {
    options = options || {};
    var filters = Array.isArray(options.filters) ? options.filters : [];
    var labels = normalizeLabels(options.labels || options.labelFilters || []);
    var sort = options.sort || null;
    var items = Array.isArray(options.items) ? options.items : [];
    var profile = options.profile || null;
    var context = normalizeContext(options);
    var constraints = createConstraintSummary(Object.assign({}, options, {
      labels: labels,
      context: context
    }));
    var metadataRequirements = getProfileMetadataRequirements(profile);
    return {
      search: String(options.search || ""),
      filters: filters,
      labels: labels,
      labelFilters: labels,
      sort: sort,
      availability: options.availability || getQueryFieldAvailability(filters, sort, items),
      profile: profile,
      profileId: profile && profile.id ? profile.id : "",
      profileName: profile && profile.name ? profile.name : "",
      itemNouns: getProfileNouns(profile),
      capabilities: getProfileCapabilities(profile),
      metadataRequirements: metadataRequirements,
      metadataRequirementAvailability: getMetadataRequirementAvailability(metadataRequirements, items),
      context: context,
      constraints: constraints,
      surface: options.surface || "",
      scope: context.scope || options.scope || ""
    };
  }

  function createResultState(options) {
    options = options || {};
    var sourceItems = Array.isArray(options.sourceItems) ? options.sourceItems : [];
    var renderItems = Array.isArray(options.renderItems) ? options.renderItems : [];
    var galleryItems = Array.isArray(options.galleryItems) ? options.galleryItems : [];
    var queryState = options.queryState || {};
    var filters = Array.isArray(queryState.filters) ? queryState.filters : [];
    var labels = normalizeLabels(queryState.labels || queryState.labelFilters || []);
    var search = String(queryState.search || "").trim();
    var emptyState = options.emptyState || null;
    var constraints = queryState.constraints || createConstraintSummary(queryState);
    var metadataRequirements = queryState.metadataRequirements || getProfileMetadataRequirements(queryState.profile || null);
    return {
      sourceCount: sourceItems.length,
      matchedCount: renderItems.length,
      visibleCount: galleryItems.length,
      hiddenByQueryCount: Math.max(0, sourceItems.length - renderItems.length),
      nonRenderableCount: Math.max(0, renderItems.length - galleryItems.length),
      hasQuery: !!(search || filters.length),
      hasConstraints: !!(constraints && constraints.active),
      search: search,
      filterCount: filters.length,
      labelCount: labels.length,
      labels: labels,
      constraints: constraints,
      sort: queryState.sort || null,
      profileId: queryState.profile && queryState.profile.id ? queryState.profile.id : "",
      profileName: queryState.profileName || (queryState.profile && queryState.profile.name ? queryState.profile.name : ""),
      itemNouns: queryState.itemNouns || getProfileNouns(queryState.profile || null),
      capabilities: queryState.capabilities || getProfileCapabilities(queryState.profile || null),
      metadataRequirements: metadataRequirements,
      metadataRequirementAvailability: queryState.metadataRequirementAvailability || getMetadataRequirementAvailability(metadataRequirements, sourceItems),
      context: queryState.context || normalizeContext(queryState),
      surface: queryState.surface || "",
      scope: queryState.scope || "",
      emptyReason: emptyState && emptyState.reason ? emptyState.reason : ""
    };
  }

  function createResultStatus(resultState) {
    resultState = resultState || {};
    var sourceCount = Number(resultState.sourceCount || 0);
    var visibleCount = Number(resultState.visibleCount || 0);
    var nonRenderableCount = Number(resultState.nonRenderableCount || 0);
    if (!isFinite(sourceCount)) sourceCount = 0;
    if (!isFinite(visibleCount)) visibleCount = 0;
    if (!isFinite(nonRenderableCount)) nonRenderableCount = 0;
    var nouns = resultState.itemNouns || getProfileNouns(null);
    var requirementAvailability = resultState.metadataRequirementAvailability || {};
    var commonValues = {
      source: sourceCount,
      visible: visibleCount,
      query: resultState.search || "",
      filters: resultState.filterCount || 0,
      labels: resultState.labelCount || 0,
      metadataRequirementState: requirementAvailability.state || "unknown",
      missingRequiredMetadata: Array.isArray(requirementAvailability.missingRequired) ? requirementAvailability.missingRequired.length : 0,
      missingRecommendedMetadata: Array.isArray(requirementAvailability.missingRecommended) ? requirementAvailability.missingRecommended.length : 0,
      partialRequiredMetadata: Array.isArray(requirementAvailability.partialRequired) ? requirementAvailability.partialRequired.length : 0,
      partialRecommendedMetadata: Array.isArray(requirementAvailability.partialRecommended) ? requirementAvailability.partialRecommended.length : 0,
      item: nouns.singular,
      items: nouns.plural,
      itemCollection: nouns.collection,
      profile: resultState.profileName || ""
    };

    if (resultState.emptyReason === "no-results") {
      return {
        key: "gallery.result.noResults",
        values: commonValues,
        fallback: "No matching {items}."
      };
    }
    if (resultState.emptyReason === "no-renderable") {
      return {
        key: nonRenderableCount === 1 ? "gallery.result.noRenderable" : "gallery.result.noRenderableMany",
        values: Object.assign({ count: nonRenderableCount }, commonValues),
        fallback: nonRenderableCount === 1 ? "{count} matched {item} cannot be shown in the gallery." : "{count} matched {items} cannot be shown in the gallery."
      };
    }
    if (!sourceCount) {
      return {
        key: "gallery.result.empty",
        values: commonValues,
        fallback: "No {items} loaded."
      };
    }
    if (resultState.hasConstraints || resultState.hasQuery) {
      return {
        key: "gallery.result.filtered",
        values: Object.assign({ hidden: resultState.hiddenByQueryCount || 0 }, commonValues),
        fallback: "Showing {visible} of {source} {items}."
      };
    }
    return {
      key: "gallery.result.showing",
      values: commonValues,
      fallback: "Showing {visible} {items}."
    };
  }

  function dispatchChange(target, reason, queryState, extraDetail) {
    if (!target || typeof global.CustomEvent !== "function") return false;
    var detail = Object.assign({
      reason: reason || "query",
      queryState: queryState || createState({})
    }, extraDetail || {});
    detail.reason = reason || detail.reason || "query";
    detail.queryState = queryState || detail.queryState || createState({});
    var dispatched = false;
    try {
      target.dispatchEvent(new global.CustomEvent("cardgallery:query-change", {
        bubbles: true,
        detail: detail
      }));
      dispatched = true;
    } catch (_) { }
    try {
      target.dispatchEvent(new global.CustomEvent("gallery:query-change", {
        bubbles: true,
        detail: detail
      }));
      dispatched = true;
    } catch (_) { }
    return dispatched;
  }

  function getLatestResultDetail(browser) {
    if (!browser) return null;
    var latest = typeof browser.getLatestGalleryState === "function" ? browser.getLatestGalleryState() : (browser.latestGalleryState || null);
    if (!latest) return null;
    return {
      emptyState: latest.emptyState || null,
      resultState: latest.resultState || null,
      resultStatus: latest.resultStatus || null,
      visibleCount: latest.visibleCount || 0,
      scope: latest.scope || "",
      parent: latest.parent || ""
    };
  }

  function getNoResultsMessageDescriptor(search, filters, queryState) {
    var filterCount = Array.isArray(filters) ? filters.length : 0;
    search = String(search || "").trim();
    queryState = queryState || {};
    var labels = normalizeLabels(queryState.labels || queryState.labelFilters || []);
    var labelCount = labels.length;
    var nouns = queryState.itemNouns || getProfileNouns(queryState.profile || null);
    var values = {
      query: search,
      count: filterCount,
      labelCount: labelCount,
      item: nouns.singular,
      items: nouns.plural,
      itemCollection: nouns.collection,
      profile: queryState.profileName || (queryState.profile && queryState.profile.name ? queryState.profile.name : "")
    };
    if (search && filterCount) return {
      key: "gallery.empty.noResults.searchAndFilters",
      values: values,
      fallback: "No {items} match this search and filter combination."
    };
    if (search) return {
      key: "gallery.empty.noResults.search",
      values: values,
      fallback: "No {items} match \"{query}\"."
    };
    if (filterCount === 1) return {
      key: "gallery.empty.noResults.filter",
      values: values,
      fallback: "No {items} match the active filter."
    };
    if (filterCount > 1) return {
      key: "gallery.empty.noResults.filters",
      values: values,
      fallback: "No {items} match the active filters."
    };
    if (labelCount === 1) return {
      key: "gallery.empty.noResults.label",
      values: values,
      fallback: "No {items} match the active label."
    };
    if (labelCount > 1) return {
      key: "gallery.empty.noResults.labels",
      values: values,
      fallback: "No {items} match the active labels."
    };
    return {
      key: "gallery.empty.noResults.default",
      values: values,
      fallback: "No {items} match the current view."
    };
  }

  function getNoResultsMessage(search, filters, queryState) {
    return getNoResultsMessageDescriptor(search, filters, queryState).fallback;
  }

  function resolveEmptyState(options) {
    options = options || {};
    var renderItems = Array.isArray(options.renderItems) ? options.renderItems : [];
    var sourceItems = Array.isArray(options.sourceItems) ? options.sourceItems : [];
    var galleryItems = Array.isArray(options.galleryItems) ? options.galleryItems : [];
    if (galleryItems.length) return { visible: false, reason: "default" };

    var queryState = options.queryState || {};
    var search = String(queryState.search || "").trim();
    var filters = Array.isArray(queryState.filters) ? queryState.filters : [];
    var labels = normalizeLabels(queryState.labels || queryState.labelFilters || []);
    var nouns = queryState.itemNouns || getProfileNouns(queryState.profile || null);
    var values = {
      item: nouns.singular,
      items: nouns.plural,
      itemCollection: nouns.collection,
      profile: queryState.profileName || (queryState.profile && queryState.profile.name ? queryState.profile.name : "")
    };
    if (sourceItems.length && !renderItems.length && (search || filters.length || labels.length)) {
      return {
        visible: true,
        reason: "no-results",
        title: {
          key: "gallery.empty.noResults.title",
          values: values,
          fallback: "No matching {items}"
        },
        body: getNoResultsMessageDescriptor(search, filters, queryState)
      };
    }
    if (sourceItems.length && renderItems.length && !galleryItems.length) {
      return {
        visible: true,
        reason: "no-renderable",
        title: {
          key: "gallery.empty.noRenderable.title",
          values: values,
          fallback: "No renderable {items}"
        },
        body: {
          key: "gallery.empty.noRenderable.body",
          values: values,
          fallback: "This view has {items}, but none can be shown in the card gallery yet."
        }
      };
    }
    return {
      visible: true,
      reason: "empty",
      title: "",
      body: ""
    };
  }

  global.CardGalleryQuery = {
    valueAtPath: valueAtPath,
    itemHasFieldValue: itemHasFieldValue,
    getFieldAvailability: getFieldAvailability,
    getQueryFieldAvailability: getQueryFieldAvailability,
    getMetadataRequirementAvailability: getMetadataRequirementAvailability,
    discoverOptions: discoverOptions,
    matchesFilter: matchesFilter,
    matchesFilters: matchesFilters,
    matchesLegalityFilter: matchesLegalityFilter,
    matchesTextContainsAny: matchesTextContainsAny,
    matchesArrayContainsAny: matchesArrayContainsAny,
    matchesAnyValue: matchesAnyValue,
    getItemText: getItemText,
    getItemNumber: getItemNumber,
    getItemTime: getItemTime,
    getFieldTime: getFieldTime,
    compareFieldValue: compareFieldValue,
    getProfileNouns: getProfileNouns,
    getProfileCapabilities: getProfileCapabilities,
    normalizeLabels: normalizeLabels,
    normalizeContext: normalizeContext,
    createConstraintSummary: createConstraintSummary,
    getProfileMetadataRequirements: getProfileMetadataRequirements,
    createState: createState,
    createResultState: createResultState,
    createResultStatus: createResultStatus,
    dispatchChange: dispatchChange,
    getLatestResultDetail: getLatestResultDetail,
    getNoResultsMessage: getNoResultsMessage,
    getNoResultsMessageDescriptor: getNoResultsMessageDescriptor,
    resolveEmptyState: resolveEmptyState
  };
})(typeof window !== "undefined" ? window : this);
