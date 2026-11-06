/*
CinterForgeI18n
---------------
Default localization catalog for structured UI/status messages.

Runtime locale loaders can merge over this object before or after startup.
*/
(function (global) {
  "use strict";

  var existing = global.CinterForgeI18n || {};
  var status = Object.assign({
    "gallery.query.searchSubmitted": "Searching {items} for \"{query}\".",
    "gallery.query.searchShowingAll": "Showing all {items}.",
    "gallery.query.searchCleared": "{itemCollection} search cleared.",
    "gallery.query.filtersCleared": "Gallery filters cleared.",
    "gallery.query.filtersUpdated": "Gallery filters active: {count}.",
    "gallery.query.sortUpdated": "Sorted {items} by {label}.",
    "gallery.query.metadataMissing": "Metadata unavailable for {field}.",
    "gallery.query.metadataMissingMany": "Metadata unavailable for {count} active fields.",
    "gallery.query.metadataPartial": "Some {items} do not include metadata for {field}.",
    "gallery.query.metadataPartialMany": "Some {items} do not include metadata for {count} active fields."
  }, existing.status || {});

  var messages = Object.assign({
    "gallery.empty.noResults.title": "No matching {items}",
    "gallery.empty.noResults.searchAndFilters": "No {items} match this search and filter combination.",
    "gallery.empty.noResults.search": "No {items} match \"{query}\".",
    "gallery.empty.noResults.filter": "No {items} match the active filter.",
    "gallery.empty.noResults.filters": "No {items} match the active filters.",
    "gallery.empty.noResults.label": "No {items} match the active label.",
    "gallery.empty.noResults.labels": "No {items} match the active labels.",
    "gallery.empty.noResults.default": "No {items} match the current view.",
    "gallery.empty.noRenderable.title": "No renderable {items}",
    "gallery.empty.noRenderable.body": "This view has {items}, but none can be shown in the card gallery yet.",
    "gallery.result.empty": "No {items} loaded.",
    "gallery.result.noResults": "No matching {items}.",
    "gallery.result.noRenderable": "{count} matched {item} cannot be shown in the gallery.",
    "gallery.result.noRenderableMany": "{count} matched {items} cannot be shown in the gallery.",
    "gallery.result.filtered": "Showing {visible} of {source} {items}.",
    "gallery.result.showing": "Showing {visible} {items}.",
    "gallery.filter.empty.metadataValues": "No metadata values in this view.",
    "gallery.filter.empty.noOptions": "No filter options.",
    "gallery.filter.metadata.missing": "No cards in this view include this metadata.",
    "gallery.filter.metadata.partial": "{count} card in this view does not include this metadata.",
    "gallery.filter.metadata.partialMany": "{count} cards in this view do not include this metadata."
  }, existing.messages || {});

  global.CinterForgeI18n = Object.assign({}, existing, {
    status: status,
    messages: messages
  });
})(typeof window !== "undefined" ? window : this);
