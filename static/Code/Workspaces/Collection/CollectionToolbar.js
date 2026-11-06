/* CollectionToolbar.js // was CardFileToolbar.js
 * Multi-Select Filter + Search Toolbar Component
 * Mounts to .gallery-toolbar__actions in the main gallery area
 */

CardFileToolbar = function (options) {
  this.gCinter = options.gCinter || null;
  this.workspace = options.workspace || null;
  this.profile = options.profile || null;
  this.cardFileBrowser = options.cardFileBrowser || null;
  this.searchAdapter = options.searchAdapter || (typeof LocalGallerySearchAdapter === "function" ? new LocalGallerySearchAdapter() : null);

  this.container = null;
  this.activeFilters = [];
  this.activeFilterValues = {};
  this.searchQuery = "";
  this.sortValue = "";
  this.searchControl = null;
  this.sortControl = null;
  this.isSearchExpanded = false;
  this._boundFilterClick = null;
  this._boundFilterKeydown = null;
  this._boundDocumentClick = null;
  this._boundDocumentKeydown = null;

  console.log('[CardFileToolbar] Created with profile:', this.profile ? this.profile.name : 'None');
};

CardFileToolbar.prototype = {
  constructor: CardFileToolbar,

  mount: function (mountPoint) {
    console.log('[CardFileToolbar] Mount called with container:', mountPoint);
    this.container = mountPoint;

    if (!this.container) {
      console.error('[CardFileToolbar] No container provided for mounting');
      return;
    }

    console.log('[CardFileToolbar] Ensuring toolbar structure');
    this._createStructure();
    console.log('[CardFileToolbar] Rendering UI');
    this._renderUI();
    console.log('[CardFileToolbar] Setting up event listeners');
    this._setupEventListeners();

    console.log('[CardFileToolbar] Toolbar mounted successfully');
  },

  _createStructure: function () {
    // Preferred path: markup is server-rendered via
    // layouts/partials/components/collection_search_filter.html.
    if (this.container.querySelector('[data-cardfile-toolbar-root]')) {
      return;
    }

    // Fallback path: if the partial is missing, build a minimal local structure
    // so the toolbar remains functional.
    this.container.innerHTML = [
      '<div class="cardfile-toolbar" data-cardfile-toolbar-root>',
      '  <div class="cardfile-toolbar__filters">',
      '    <div class="filter-segments" data-filter-segments></div>',
      '  </div>',
      '  <div class="cardfile-toolbar__search">',
      '    <div class="search-container" data-card-gallery-search>',
      '      <input type="search" class="search-input" placeholder="Search cards..." data-search-input aria-label="Search cards" autocomplete="off" />',
      '      <button class="search-submit" type="submit" data-search-submit title="Submit Search" aria-label="Submit Search">🔍</button>',
      '      <button class="search-clear" type="button" data-search-clear title="Clear search" aria-label="Clear search">X</button>',
      '    </div>',
      '  </div>',
      '  <div class="cardfile-toolbar__actions">',
      '    <div class="sort-control" data-sort-control></div>',
      '  </div>',
      '</div>'
    ].join('');
  },

  _renderUI: function () {
    if (!this.container) return;

    // Render filter segments based on profile
    const filterSegmentsContainer = this.container.querySelector('[data-filter-segments]');
    if (filterSegmentsContainer && this.profile && this.profile.filters) {
      this._renderFilterSegments(filterSegmentsContainer, this.profile.filters);
    }

    // Render sort control
    const sortControlContainer = this.container.querySelector('[data-sort-control]');
    if (sortControlContainer && this.profile && this.profile.sortOptions) {
      this._renderSortControl(sortControlContainer, this.profile.sortOptions);
    }
  },

  _renderFilterSegments: function (container, filters) {
    if (typeof CardGalleryFilterControl !== "undefined" && CardGalleryFilterControl && typeof CardGalleryFilterControl.renderSegments === "function") {
      CardGalleryFilterControl.renderSegments(container, filters, this._getFilterControlOptions());
      return;
    }
    container.innerHTML = "";

    if (!Array.isArray(filters)) return;

    filters.forEach((filter, index) => {
      const filterGroup = document.createElement("div");
      filterGroup.className = "filter-segment";

      const filterChip = document.createElement("button");
      filterChip.type = "button";
      filterChip.className = "filter-chip";
      filterChip.setAttribute("data-filter-segment", filter.name);
      filterChip.setAttribute("data-filter-type", filter.type || "multi-select");
      filterChip.setAttribute("aria-haspopup", "menu");
      filterChip.setAttribute("aria-expanded", "false");
      filterChip.setAttribute("aria-controls", this._getFilterMenuId(filter.name, index));
      this._syncFilterChipMetadataAttributes(filterChip, filter);
      filterChip.textContent = filter.label || filter.name;
      filterChip.setAttribute("aria-pressed", "false");
      filterChip.title = filter.description || `Filter by ${filter.label}`;

      var values = this._getSelectedFilterValues(filter.name);
      var count = values.length || filter.count || 0;
      if (count) {
        const countBadge = document.createElement("span");
        countBadge.className = "filter-chip__count";
        countBadge.textContent = String(count);
        filterChip.appendChild(countBadge);
      }

      filterGroup.appendChild(filterChip);
      filterGroup.appendChild(this._createFilterMenu(filter, index));
      container.appendChild(filterGroup);
    });
  },

  _createFilterMenu: function (filter, index) {
    if (typeof CardGalleryFilterControl !== "undefined" && CardGalleryFilterControl && typeof CardGalleryFilterControl.createMenu === "function") {
      return CardGalleryFilterControl.createMenu(filter, index, this._getFilterControlOptions());
    }
    var menu = document.createElement("div");
    menu.className = "filter-menu";
    menu.setAttribute("data-filter-menu", filter.name || "");
    menu.id = this._getFilterMenuId(filter.name, index);
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    this._populateFilterMenu(menu, filter);
    return menu;
  },

  _populateFilterMenu: function (menu, filter) {
    if (typeof CardGalleryFilterControl !== "undefined" && CardGalleryFilterControl && typeof CardGalleryFilterControl.populateMenu === "function") {
      CardGalleryFilterControl.populateMenu(menu, filter, this._getFilterControlOptions());
      return;
    }
    if (!menu || !filter) return;
    menu.innerHTML = "";
    var options = this._getFilterOptions(filter);
    var availability = this._getFilterAvailability(filter);
    menu.setAttribute("data-metadata-state", availability.state || "unknown");

    if (!options.length) {
      var none = document.createElement("div");
      none.className = "filter-menu__empty";
      none.textContent = filter.optionsSource ? "No metadata values in this view." : "No filter options.";
      menu.appendChild(none);
      this._appendFilterMenuMetadataNote(menu, availability);
      return;
    }

    for (var i = 0; i < options.length; i++) {
      var option = options[i] || {};
      var item = document.createElement("button");
      item.type = "button";
      item.className = "filter-menu__item";
      item.setAttribute("role", "menuitemcheckbox");
      item.setAttribute("aria-checked", "false");
      item.setAttribute("data-filter-name", filter.name || "");
      item.setAttribute("data-filter-value", option.value);
      item.textContent = option.label || option.value;
      menu.appendChild(item);
    }
    this._appendFilterMenuMetadataNote(menu, availability);
  },

  _appendFilterMenuMetadataNote: function (menu, availability) {
    if (typeof CardGalleryFilterControl !== "undefined" && CardGalleryFilterControl && typeof CardGalleryFilterControl.appendMetadataNote === "function") {
      CardGalleryFilterControl.appendMetadataNote(menu, availability);
      return;
    }
    if (!menu || !availability) return;
    if (availability.state !== "partial" && availability.state !== "missing") return;
    var note = document.createElement("div");
    note.className = "filter-menu__note";
    note.setAttribute("role", availability.state === "missing" ? "alert" : "note");
    note.textContent = availability.state === "missing"
      ? "No cards in this view include this metadata."
      : String(availability.missing || 0) + " card" + (availability.missing === 1 ? "" : "s") + " in this view do not include this metadata.";
    menu.appendChild(note);
  },

  _getFilterControlOptions: function () {
    var options = {
      getMenuId: (name, index) => this._getFilterMenuId(name, index),
      getFilter: (name) => this._getProfileFilter(name),
      getSelectedValues: (name) => this._getSelectedFilterValues(name),
      getFilterOptions: (filter) => this._getFilterOptions(filter),
      getAvailability: (filter) => this._getFilterAvailability(filter)
    };
    if (this.gCinter && typeof this.gCinter.ResolveStatusMessage === "function") {
      options.resolveMessage = (descriptor) => this.gCinter.ResolveStatusMessage(descriptor);
    } else if (typeof Cinter !== "undefined" && Cinter && typeof Cinter.ResolveStatusMessage === "function") {
      options.resolveMessage = (descriptor) => Cinter.ResolveStatusMessage(descriptor);
    }
    return options;
  },

  _renderSortControl: function (container, sortOptions) {
    if (!container) return;

    // Preserve any static markup (e.g., sort icon) authored in the template.
    // We only replace dynamic sort UI elements.
    const existingDynamic = container.querySelectorAll(".sort-select, .sort-control__label");
    existingDynamic.forEach(node => node.remove());

    if (!Array.isArray(sortOptions) || !sortOptions.length) {
      const fallbackLabel = document.createElement("span");
      fallbackLabel.className = "sort-control__label";
      fallbackLabel.textContent = "Sort: Default";
      container.appendChild(fallbackLabel);
      return;
    }

    const select = document.createElement("select");
    select.className = "sort-select";
    select.setAttribute("data-sort-select", "");
    var selectedValue = "";

    sortOptions.forEach(option => {
      const optgroup = document.createElement("optgroup");
      optgroup.label = option.group || "Sort Options";

      if (Array.isArray(option.options)) {
        option.options.forEach(opt => {
          const optionEl = document.createElement("option");
          optionEl.value = opt.value;
          optionEl.textContent = opt.label;
          if (opt.default) {
            optionEl.selected = true;
            selectedValue = opt.value;
          }
          if (!selectedValue) selectedValue = opt.value;
          optgroup.appendChild(optionEl);
        });
      }

      select.appendChild(optgroup);
    });

    container.appendChild(select);
    this.sortValue = selectedValue || select.value || "";
  },

  _setupEventListeners: function () {
    if (!this.container) return;

    if (!this._boundFilterClick) this._boundFilterClick = (e) => this._handleFilterClick(e);
    if (!this._boundFilterKeydown) this._boundFilterKeydown = (e) => this._handleFilterKeydown(e);
    this.container.addEventListener("click", this._boundFilterClick);
    this.container.addEventListener("keydown", this._boundFilterKeydown);
    this._bindDocumentDismissHandlers();

    // Search input
    const searchInput = this.container.querySelector('[data-search-input]');
    const searchRoot = this.container.querySelector('[data-card-gallery-search]');
    const searchSubmit = this.container.querySelector('[data-search-submit]');
    const searchClear = this.container.querySelector('[data-search-clear]');
    if (searchInput && searchRoot && typeof CardGallerySearchControl === "function") {
      this.searchControl = new CardGallerySearchControl({
        root: this.container,
        searchRoot: searchRoot,
        input: searchInput,
        submitButton: searchSubmit,
        clearButton: searchClear,
        selectOnOpen: true,
        onInput: (query) => {
          this.searchQuery = query;
          console.log('[CollectionToolbar] Search query updated:', this.searchQuery);
          this._applyFilters("search-input");
        },
        onSubmit: (query) => {
          this.searchQuery = query;
          console.log('[CollectionToolbar] Submitting search');
          this._applyFilters("search-submit");
          this._emitQueryStatus("search");
          if (this.searchControl) this.searchControl.collapse({ collapse: true, blur: true });
        },
        onClear: () => {
          this.searchQuery = "";
          this._applyFilters("search-clear");
          this._emitQueryStatus("search-clear");
        },
        onOpen: () => {
          this.isSearchExpanded = true;
        },
        onCollapse: () => {
          this.isSearchExpanded = false;
        }
      });
      this.searchControl.bind();
    } else if (searchInput) {
      searchInput.addEventListener("focus", () => this._expandSearch());
      searchInput.addEventListener("blur", () => this._collapseSearch());
      searchInput.addEventListener("input", (e) => this._handleSearchInput(e));
      searchInput.addEventListener("keydown", (e) => this._handleSearchKeydown(e));

      // Search shell
      if (searchRoot) {
        searchRoot.addEventListener("click", () => this._expandSearch());
      }

      // Search submit
      if (searchSubmit) {
        searchSubmit.addEventListener("click", (e) => this._submitSearch(e));
      }

      // Search clear
      if (searchClear) {
        searchClear.addEventListener("click", (e) => this._clearSearch(e));
      }

      this._updateSearchControlState();
    }

    // Sort control
    const sortSelect = this.container.querySelector('[data-sort-select]');
    if (sortSelect && typeof CardGallerySortControl === "function") {
      this.sortControl = new CardGallerySortControl({
        select: sortSelect,
        value: this.sortValue || sortSelect.value,
        onChange: (state) => {
          this.sortValue = state.value;
          console.log('[CollectionToolbar] Sort changed to:', this.sortValue);
          this._applyFilters("sort");
          this._emitQueryStatus("sort");
        }
      });
      this.sortControl.bind();
    } else if (sortSelect) {
      sortSelect.addEventListener("change", (e) => this._handleSortChange(e));
    }
  },

  _handleFilterClick: function (e) {
    var chip = e && e.target && e.target.closest ? e.target.closest(".filter-chip") : null;
    if (chip && this.container.contains(chip)) {
      e.preventDefault();
      e.stopPropagation();
      this._toggleFilterMenu(chip);
      return;
    }

    var option = e && e.target && e.target.closest ? e.target.closest(".filter-menu__item") : null;
    if (option && this.container.contains(option)) {
      e.preventDefault();
      e.stopPropagation();
      this._toggleFilterValue(option);
    }
  },

  _handleFilterKeydown: function (e) {
    if (!e) return;
    var chip = e.target && e.target.closest ? e.target.closest(".filter-chip") : null;
    if (chip && this.container.contains(chip) && (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      this._toggleFilterMenu(chip);
      this._focusFilterMenuItem(chip.getAttribute("data-filter-segment") || "", e.key === "ArrowUp" ? "last" : "first");
      return;
    }
    var option = e.target && e.target.closest ? e.target.closest(".filter-menu__item") : null;
    if (option && this.container.contains(option)) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this._toggleFilterValue(option);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
        e.preventDefault();
        this._moveFilterMenuFocus(option, e.key);
        return;
      }
    }
    if (e.key === "Escape") {
      var focusName = chip ? chip.getAttribute("data-filter-segment") : (option ? option.getAttribute("data-filter-name") : "");
      this._closeFilterMenus();
      this._focusFilterChip(focusName);
    }
  },

  _bindDocumentDismissHandlers: function () {
    if (this._boundDocumentClick || typeof document === "undefined") return;
    this._boundDocumentClick = (event) => {
      if (!this.container || (event && event.target && this.container.contains(event.target))) return;
      this._closeFilterMenus();
    };
    this._boundDocumentKeydown = (event) => {
      if (event && event.key === "Escape") this._closeFilterMenus();
    };
    document.addEventListener("click", this._boundDocumentClick, true);
    document.addEventListener("keydown", this._boundDocumentKeydown, true);
  },

  _toggleFilterMenu: function (chip) {
    if (!chip) return;
    var filterName = chip.getAttribute("data-filter-segment") || "";
    var menu = this.container.querySelector('[data-filter-menu="' + filterName + '"]');
    if (!menu) return;
    var willOpen = !!menu.hidden;
    this._closeFilterMenus();
    if (willOpen) this._refreshFilterMenu(filterName);
    menu.hidden = !willOpen;
    chip.setAttribute("aria-expanded", willOpen ? "true" : "false");
    if (willOpen) this._syncFilterMenuState(filterName);
  },

  _getFilterMenuId: function (name, index) {
    var safe = String(name || "filter").toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
    return "collection-filter-menu-" + safe + "-" + (index || 0);
  },

  _focusFilterChip: function (filterName) {
    if (!this.container || !filterName) return;
    var chip = this.container.querySelector('[data-filter-segment="' + filterName + '"]');
    if (chip && typeof chip.focus === "function") chip.focus();
  },

  _focusFilterMenuItem: function (filterName, position) {
    if (!this.container || !filterName) return;
    var options = this.container.querySelectorAll('[data-filter-name="' + filterName + '"]');
    if (!options.length) return;
    var index = position === "last" ? options.length - 1 : 0;
    if (options[index] && typeof options[index].focus === "function") options[index].focus();
  },

  _moveFilterMenuFocus: function (option, key) {
    if (!option || !this.container) return;
    var name = option.getAttribute("data-filter-name") || "";
    var options = Array.prototype.slice.call(this.container.querySelectorAll('[data-filter-name="' + name + '"]'));
    if (!options.length) return;
    var current = options.indexOf(option);
    var next = current;
    if (key === "Home") next = 0;
    else if (key === "End") next = options.length - 1;
    else if (key === "ArrowDown") next = current >= options.length - 1 ? 0 : current + 1;
    else if (key === "ArrowUp") next = current <= 0 ? options.length - 1 : current - 1;
    if (options[next] && typeof options[next].focus === "function") options[next].focus();
  },

  _refreshFilterMenu: function (filterName) {
    var filter = this._getProfileFilter(filterName);
    var menu = this.container ? this.container.querySelector('[data-filter-menu="' + filterName + '"]') : null;
    if (!filter || !menu) return;
    this._populateFilterMenu(menu, filter);
    this._syncFilterChipMetadataState(filterName);
  },

  _closeFilterMenus: function () {
    if (!this.container) return;
    var menus = this.container.querySelectorAll("[data-filter-menu]");
    for (var i = 0; i < menus.length; i++) menus[i].hidden = true;
    var chips = this.container.querySelectorAll(".filter-chip[aria-expanded]");
    for (var c = 0; c < chips.length; c++) chips[c].setAttribute("aria-expanded", "false");
  },

  _toggleFilterValue: function (option) {
    var name = option.getAttribute("data-filter-name") || "";
    var value = option.getAttribute("data-filter-value") || "";
    var filter = this._getProfileFilter(name);
    if (!name || value === "") return;

    if (typeof CardGalleryFilterState !== "undefined" && CardGalleryFilterState && typeof CardGalleryFilterState.toggleValue === "function") {
      CardGalleryFilterState.toggleValue(this.activeFilterValues, filter || { name: name }, value);
    } else {
      var values = this._getSelectedFilterValues(name);
      var exists = values.indexOf(value) >= 0;
      if (filter && filter.type === "single-select") {
        values = exists ? [] : [value];
      } else if (exists) {
        values = values.filter(function (candidate) { return candidate !== value; });
      } else {
        values.push(value);
      }

      if (values.length) this.activeFilterValues[name] = values;
      else delete this.activeFilterValues[name];
    }
    this._syncFilterChipState(name);
    this._syncFilterMenuState(name);
    this.activeFilters = this._buildActiveFilters();

    console.log('[CollectionToolbar] Active filters:', this.activeFilters);
    this._applyFilters("filter");
    this._emitQueryStatus("filter");
  },

  _getSelectedFilterValues: function (name) {
    if (typeof CardGalleryFilterState !== "undefined" && CardGalleryFilterState && typeof CardGalleryFilterState.getSelectedValues === "function") {
      return CardGalleryFilterState.getSelectedValues(this.activeFilterValues, name);
    }
    var values = this.activeFilterValues && this.activeFilterValues[name];
    return Array.isArray(values) ? values.slice() : [];
  },

  _getProfileFilter: function (name) {
    var filters = this.profile && Array.isArray(this.profile.filters) ? this.profile.filters : [];
    for (var i = 0; i < filters.length; i++) {
      if (String(filters[i] && filters[i].name || "") === String(name || "")) return filters[i];
    }
    return null;
  },

  _getFilterOptions: function (filter) {
    if (typeof CardGalleryFilterState !== "undefined" && CardGalleryFilterState && typeof CardGalleryFilterState.getFilterOptions === "function") {
      return CardGalleryFilterState.getFilterOptions(filter, this._getCurrentItems());
    }
    if (filter && Array.isArray(filter.options) && filter.options.length) return filter.options.slice();
    if (filter && filter.optionsSource) return this._discoverFilterOptions(filter.optionsSource);
    return [];
  },

  _discoverFilterOptions: function (field) {
    if (typeof CardGalleryFilterState !== "undefined" && CardGalleryFilterState && typeof CardGalleryFilterState.discoverOptions === "function") {
      return CardGalleryFilterState.discoverOptions(this._getCurrentItems(), field);
    }
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.discoverOptions === "function") {
      return CardGalleryQuery.discoverOptions(this._getCurrentItems(), field);
    }
    var items = this._getCurrentItems();
    var seen = {};
    var options = [];
    for (var i = 0; i < items.length; i++) {
      var value = this._getItemValue(items[i], field);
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
  },

  _syncFilterChipState: function (name) {
    if (typeof CardGalleryFilterControl !== "undefined" && CardGalleryFilterControl && typeof CardGalleryFilterControl.syncChipState === "function") {
      CardGalleryFilterControl.syncChipState(this.container, name, this._getFilterControlOptions());
      return;
    }
    if (!this.container) return;
    var chip = this.container.querySelector('[data-filter-segment="' + name + '"]');
    if (!chip) return;
    var values = this._getSelectedFilterValues(name);
    chip.setAttribute("aria-pressed", values.length ? "true" : "false");
    chip.classList.toggle("is-active", !!values.length);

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
    this._syncFilterChipMetadataState(name);
  },

  _syncFilterChipMetadataState: function (name) {
    if (!this.container) return;
    var chip = this.container.querySelector('[data-filter-segment="' + name + '"]');
    var filter = this._getProfileFilter(name);
    this._syncFilterChipMetadataAttributes(chip, filter);
  },

  _syncFilterChipMetadataAttributes: function (chip, filter) {
    if (!chip || !filter) return;
    var availability = this._getFilterAvailability(filter);
    if (typeof CardGalleryFilterControl !== "undefined" && CardGalleryFilterControl && typeof CardGalleryFilterControl.syncMetadataAttributes === "function") {
      CardGalleryFilterControl.syncMetadataAttributes(chip, availability);
      return;
    }
    chip.setAttribute("data-metadata-state", availability.state || "unknown");
    chip.setAttribute("data-metadata-field", availability.field || "");
    chip.setAttribute("data-metadata-missing", String(availability.missing || 0));
    chip.classList.toggle("has-partial-metadata", availability.state === "partial");
    chip.classList.toggle("has-missing-metadata", availability.state === "missing");
  },

  _getFilterAvailability: function (filter) {
    if (typeof CardGalleryFilterState !== "undefined" && CardGalleryFilterState && typeof CardGalleryFilterState.getFilterAvailability === "function") {
      return CardGalleryFilterState.getFilterAvailability(filter, this._getCurrentItems());
    }
    filter = filter || {};
    return this._getFieldAvailability(filter.optionsSource || filter.field || filter.name, this._getCurrentItems());
  },

  _syncFilterMenuState: function (name) {
    if (typeof CardGalleryFilterControl !== "undefined" && CardGalleryFilterControl && typeof CardGalleryFilterControl.syncMenuState === "function") {
      CardGalleryFilterControl.syncMenuState(this.container, name, this._getFilterControlOptions());
      return;
    }
    if (!this.container) return;
    var values = this._getSelectedFilterValues(name);
    var options = this.container.querySelectorAll('[data-filter-name="' + name + '"]');
    for (var i = 0; i < options.length; i++) {
      var checked = values.indexOf(options[i].getAttribute("data-filter-value") || "") >= 0;
      options[i].setAttribute("aria-checked", checked ? "true" : "false");
      options[i].classList.toggle("is-selected", checked);
    }
  },

  _buildActiveFilters: function () {
    if (typeof CardGalleryFilterState !== "undefined" && CardGalleryFilterState && typeof CardGalleryFilterState.buildActiveFilters === "function") {
      var profileFilters = this.profile && Array.isArray(this.profile.filters) ? this.profile.filters : [];
      return CardGalleryFilterState.buildActiveFilters(profileFilters, this.activeFilterValues);
    }
    var result = [];
    var filters = this.profile && Array.isArray(this.profile.filters) ? this.profile.filters : [];
    for (var i = 0; i < filters.length; i++) {
      var filter = filters[i] || {};
      var values = this._getSelectedFilterValues(filter.name);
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
  },

  getQueryState: function () {
    var filters = this._buildActiveFilters();
    var labels = this._getActiveLabelFilters();
    var sort = this._getSortOption(this.sortValue) || { value: this.sortValue };
    var context = this._getQueryContext();
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.createState === "function") {
      return CardGalleryQuery.createState({
        search: this.searchQuery,
        filters: filters,
        labels: labels,
        sort: sort,
        items: this._getCurrentItems(),
        profile: this.profile || null,
        surface: "collection-toolbar",
        context: context,
        scope: this.profile && this.profile.id ? this.profile.id : ""
      });
    }
    return {
      search: this.searchQuery,
      filters: filters,
      labels: labels,
      labelFilters: labels,
      sort: sort,
      availability: this._getQueryFieldAvailability(filters, sort),
      context: context,
      profile: this.profile || null
    };
  },

  _getQueryContext: function () {
    var browser = this.cardFileBrowser || (this.workspace && this.workspace.cardFileBrowser) || null;
    var selectedFolder = browser && browser.state ? String(browser.state.selectedFolder || "") : "";
    var options = browser && browser.options ? browser.options : {};
    return {
      scope: this.profile && this.profile.id ? this.profile.id : String(options.scope || ""),
      folder: selectedFolder,
      parent: String(options.parent || ""),
      container: String(options.parent || selectedFolder || "")
    };
  },

  _getActiveLabelFilters: function () {
    var labelMgr = this.workspace && this.workspace.cardLabelManager ? this.workspace.cardLabelManager : null;
    if (!labelMgr || !labelMgr.activeFilters) return [];
    var active = labelMgr.activeFilters || {};
    var keys = Object.keys(active).filter(function (key) { return !!active[key]; });
    if (!keys.length) return [];

    var known = typeof labelMgr.getAllLabels === "function" ? labelMgr.getAllLabels() : [];
    var result = [];
    for (var i = 0; i < keys.length; i++) {
      var key = String(keys[i] || "");
      var match = null;
      for (var l = 0; l < known.length; l++) {
        if (String(known[l] && (known[l].id || known[l].text) || "") === key || String(known[l] && known[l].text || "") === key) {
          match = known[l];
          break;
        }
      }
      result.push({
        id: key,
        label: match && (match.label || match.text) ? (match.label || match.text) : key,
        text: match && match.text ? match.text : key,
        color: match && match.color ? match.color : "",
        count: match && match.count ? match.count : 0
      });
    }
    return result;
  },

  _getQueryFieldAvailability: function (filters, sort) {
    var items = this._getCurrentItems();
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getQueryFieldAvailability === "function") {
      return CardGalleryQuery.getQueryFieldAvailability(filters, sort, items);
    }
    var fields = {};
    filters = Array.isArray(filters) ? filters : [];
    for (var i = 0; i < filters.length; i++) {
      if (filters[i] && filters[i].field) fields[filters[i].field] = true;
    }
    if (sort && sort.field) fields[sort.field] = true;

    var result = {};
    for (var field in fields) {
      if (!fields.hasOwnProperty(field)) continue;
      result[field] = this._getFieldAvailability(field, items);
    }
    return result;
  },

  _getCurrentItems: function () {
    var cardFileBrowser = this.cardFileBrowser || (this.workspace && this.workspace.cardFileBrowser);
    return cardFileBrowser && cardFileBrowser.state && Array.isArray(cardFileBrowser.state.items) ? cardFileBrowser.state.items : [];
  },

  _getFieldAvailability: function (field, items) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getFieldAvailability === "function") {
      return CardGalleryQuery.getFieldAvailability(field, items);
    }
    items = Array.isArray(items) ? items : [];
    var available = 0;
    for (var i = 0; i < items.length; i++) {
      if (this._itemHasFieldValue(items[i], field)) available++;
    }
    return {
      field: field,
      total: items.length,
      available: available,
      missing: Math.max(0, items.length - available),
      state: !items.length ? "unknown" : (available ? (available === items.length ? "complete" : "partial") : "missing")
    };
  },

  _itemHasFieldValue: function (item, field) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.itemHasFieldValue === "function") {
      return CardGalleryQuery.itemHasFieldValue(item, field);
    }
    var value = this._getItemValue(item, field);
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === "object") return Object.keys(value).length > 0;
    return String(value || "").trim() !== "";
  },

  _expandSearch: function () {
    this.isSearchExpanded = true;
    const searchInput = this.container.querySelector('[data-search-input]');
    const searchRoot = this.container.querySelector('[data-card-gallery-search]');
    if (searchRoot) searchRoot.classList.add("is-open");
    if (searchInput) {
      searchInput.focus();
      searchInput.select();
    }
  },

  _collapseSearch: function () {
    this.isSearchExpanded = false;
    const searchInput = this.container.querySelector('[data-search-input]');
    if (searchInput) {
      searchInput.blur();
    }
    this._updateSearchControlState({ collapseIfEmpty: true });
  },

  _handleSearchInput: function (e) {
    this.searchQuery = e.target.value.trim();
    console.log('[CollectionToolbar] Search query updated:', this.searchQuery);
    this._updateSearchControlState();
    this._applyFilters("search-input");
  },

  _handleSearchKeydown: function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      this._submitSearch();
    } else if (e.key === "Escape") {
      if (this.searchQuery) this._clearSearch(e);
      else this._collapseSearch();
    }
  },

  _submitSearch: function (e) {
    if (e && e.preventDefault) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    console.log('[CollectionToolbar] Submitting search');
    this._applyFilters("search-submit");
    this._emitQueryStatus("search");
    this._collapseSearch();
  },

  _clearSearch: function (e) {
    if (e && e.preventDefault) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();
    const searchInput = this.container.querySelector('[data-search-input]');
    if (searchInput) searchInput.value = "";
    this.searchQuery = "";
    this._updateSearchControlState({ collapseIfEmpty: true });
    this._applyFilters("search-clear");
    this._emitQueryStatus("search-clear");
  },

  _updateSearchControlState: function (opts) {
    const searchRoot = this.container ? this.container.querySelector('[data-card-gallery-search]') : null;
    const searchInput = this.container ? this.container.querySelector('[data-search-input]') : null;
    if (!searchRoot || !searchInput) return;
    const hasValue = !!String(searchInput.value || this.searchQuery || "").trim();
    searchRoot.classList.toggle("has-value", hasValue);
    if (opts && opts.collapseIfEmpty && !hasValue && document.activeElement !== searchInput) {
      searchRoot.classList.remove("is-open");
    }
  },

  _handleSortChange: function (e) {
    const sortValue = e.target.value;
    this.sortValue = sortValue;
    console.log('[CollectionToolbar] Sort changed to:', sortValue);
    this._applyFilters("sort");
    this._emitQueryStatus("sort");
  },

  _applyFilters: function (reason) {
    console.log('[CollectionToolbar] Applying filters:', {
      activeFilters: this.activeFilters,
      searchQuery: this.searchQuery
    });

    var cardFileBrowser = this.cardFileBrowser || (this.workspace && this.workspace.cardFileBrowser);
    if (!cardFileBrowser) {
      console.error('[CollectionToolbar] No cardFileBrowser available');
      return;
    }

    var self = this;

    if (typeof cardFileBrowser.setOptions === "function") {
      cardFileBrowser.setOptions({
        itemFilter: function (item, folderName) {
          return self._matchesSearch(item, folderName) && self._matchesProfileFilters(item, folderName) && self._matchesLabelFilter(item, folderName);
        },
        itemSort: function (a, b, folderName) {
          return self._compareSearchResults(a, b, folderName);
        },
        galleryQueryState: this.getQueryState()
      });
    } else {
      var allItems = cardFileBrowser.state && Array.isArray(cardFileBrowser.state.items) ? cardFileBrowser.state.items : [];
      cardFileBrowser.renderItems(this._filterItemsFallback(allItems), this.searchQuery);
    }

    try {
      if (this.workspace && this.workspace.cardLabelManager && this.workspace.applyLabelFilter) {
        this.workspace.applyLabelFilter(this.workspace.cardLabelManager.activeFilters || {}, { skipToolbarRefresh: true });
      }
    } catch (_) { }

    this._dispatchQueryChange(reason || "query");
  },

  _matchesSearch: function (item, folderName) {
    if (!this.searchQuery || !this.searchQuery.trim()) return true;
    if (this.searchAdapter && this.searchAdapter.matchItem) {
      return this.searchAdapter.matchItem(item, { query: this.searchQuery }, this.profile, folderName || (item && item.folder));
    }
    var searchLower = this.searchQuery.toLowerCase();
    var matchText = item && item.name && item.name.toLowerCase().includes(searchLower);
    return !!matchText;
  },

  _matchesProfileFilters: function (item, folderName) {
    var filters = this._buildActiveFilters();
    if (!filters.length) return true;
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.matchesFilters === "function") {
      return CardGalleryQuery.matchesFilters(item, filters);
    }
    for (var i = 0; i < filters.length; i++) {
      if (!this._matchesProfileFilter(item, filters[i], folderName)) return false;
    }
    return true;
  },

  _matchesProfileFilter: function (item, filter, folderName) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.matchesFilter === "function") {
      return CardGalleryQuery.matchesFilter(item, filter);
    }
    filter = filter || {};
    var values = Array.isArray(filter.values) ? filter.values : [];
    if (!values.length) return true;
    var itemValue = this._getItemValue(item, filter.field || filter.name);
    var operator = String(filter.operator || "in");

    if (operator === "legality") {
      return this._matchesLegalityFilter(itemValue, values);
    }
    if (operator === "containsAnyText") {
      return this._matchesTextContainsAny(itemValue, values);
    }
    if (operator === "containsAny") {
      return this._matchesArrayContainsAny(itemValue, values);
    }
    return this._matchesAnyValue(itemValue, values);
  },

  _matchesLegalityFilter: function (itemValue, values) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.matchesLegalityFilter === "function") {
      return CardGalleryQuery.matchesLegalityFilter(itemValue, values);
    }
    if (!itemValue || typeof itemValue !== "object") return false;
    for (var i = 0; i < values.length; i++) {
      var key = String(values[i] || "").toLowerCase();
      var state = itemValue[key] || itemValue[String(values[i] || "")];
      if (String(state || "").toLowerCase() === "legal") return true;
    }
    return false;
  },

  _matchesTextContainsAny: function (itemValue, values) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.matchesTextContainsAny === "function") {
      return CardGalleryQuery.matchesTextContainsAny(itemValue, values);
    }
    var haystack = Array.isArray(itemValue) ? itemValue.join(" ") : String(itemValue || "");
    haystack = haystack.toLowerCase();
    if (!haystack) return false;
    for (var i = 0; i < values.length; i++) {
      if (haystack.indexOf(String(values[i] || "").toLowerCase()) >= 0) return true;
    }
    return false;
  },

  _matchesArrayContainsAny: function (itemValue, values) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.matchesArrayContainsAny === "function") {
      return CardGalleryQuery.matchesArrayContainsAny(itemValue, values);
    }
    var list = Array.isArray(itemValue) ? itemValue : (itemValue === "" || itemValue === undefined || itemValue === null ? [] : [itemValue]);
    for (var i = 0; i < list.length; i++) {
      for (var v = 0; v < values.length; v++) {
        if (String(list[i] || "").toLowerCase() === String(values[v] || "").toLowerCase()) return true;
      }
    }
    return false;
  },

  _matchesAnyValue: function (itemValue, values) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.matchesAnyValue === "function") {
      return CardGalleryQuery.matchesAnyValue(itemValue, values);
    }
    if (Array.isArray(itemValue)) return this._matchesArrayContainsAny(itemValue, values);
    var text = String(itemValue || "").toLowerCase();
    if (!text) return false;
    for (var i = 0; i < values.length; i++) {
      if (text === String(values[i] || "").toLowerCase()) return true;
    }
    return false;
  },

  _matchesLabelFilter: function (item, folderName) {
    var labelMgr = this.workspace && this.workspace.cardLabelManager ? this.workspace.cardLabelManager : null;
    if (!labelMgr || !labelMgr.activeFilters) return true;
    var activeFilters = labelMgr.activeFilters || {};
    if (!Object.keys(activeFilters).length) return true;
    var cardKey = this._getItemCardKey(item, folderName);
    if (!cardKey) return false;
    if (typeof labelMgr.matchesCardKey === "function") return labelMgr.matchesCardKey(cardKey, activeFilters);

    var labels = typeof labelMgr.getLabelsForCard === "function" ? labelMgr.getLabelsForCard(cardKey) : [];
    for (var key in activeFilters) {
      if (!activeFilters.hasOwnProperty(key)) continue;
      var found = false;
      for (var i = 0; i < labels.length; i++) {
        if (String(labels[i] && (labels[i].id || labels[i].text) || "") === String(key) || String(labels[i] && labels[i].text || "") === String(key)) {
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
  },

  _getItemCardKey: function (item, folderName) {
    item = item || {};
    var folder = String(item.folder || folderName || "").trim();
    var file = String(item.name || item.file || "").trim();
    var base = String(item.base || (file ? file.replace(/\.(jpg|jpeg|png|json)$/i, "") : (item.uci || item.card_uci || ""))).trim();
    return [folder, file, base].filter(Boolean).join("|");
  },

  _compareSearchResults: function (a, b, folderName) {
    var searchResult = 0;
    if (this.searchQuery && this.searchQuery.trim() && this.searchAdapter && this.searchAdapter.compareItems) {
      searchResult = this.searchAdapter.compareItems(a, b, { query: this.searchQuery }, this.profile, folderName);
      if (searchResult) return searchResult;
    }
    return this._compareSortValue(a, b, folderName);
  },

  _compareSortValue: function (a, b, folderName) {
    var sortValue = String(this.sortValue || "");
    if (!sortValue) return 0;

    var sortOption = this._getSortOption(sortValue);
    var direction = sortOption && sortOption.direction === "desc" ? -1 : (sortValue.indexOf("_desc") >= 0 ? -1 : 1);
    var field = sortOption && sortOption.field ? String(sortOption.field) : "";
    var key = sortValue.replace(/_(asc|desc)$/i, "");
    var result = 0;

    if (field) {
      result = this._compareFieldValue(a, b, field, key);
    } else if (key === "date") {
      result = this._getItemTime(a) - this._getItemTime(b);
    } else if (key === "rarity") {
      result = this._getItemText(a, ["rarity", "pack.rarity", "metadata.rarity"]).localeCompare(this._getItemText(b, ["rarity", "pack.rarity", "metadata.rarity"]), undefined, { numeric: true, sensitivity: "base" });
    } else if (key === "mana") {
      result = this._getItemNumber(a, ["mana_value", "manaCost", "cmc", "metadata.mana_value"]) - this._getItemNumber(b, ["mana_value", "manaCost", "cmc", "metadata.mana_value"]);
    } else if (key === "hp") {
      result = this._getItemNumber(a, ["hp", "metadata.hp", "pack.hp"]) - this._getItemNumber(b, ["hp", "metadata.hp", "pack.hp"]);
    } else {
      result = this._getItemText(a, ["name", "file", "uci"]).localeCompare(this._getItemText(b, ["name", "file", "uci"]), undefined, { numeric: true, sensitivity: "base" });
    }

    if (!result) result = this._getItemText(a, ["name", "file", "uci"]).localeCompare(this._getItemText(b, ["name", "file", "uci"]), undefined, { numeric: true, sensitivity: "base" });
    return result * direction;
  },

  _getSortOption: function (sortValue) {
    var groups = this.profile && Array.isArray(this.profile.sortOptions) ? this.profile.sortOptions : [];
    for (var g = 0; g < groups.length; g++) {
      var options = groups[g] && Array.isArray(groups[g].options) ? groups[g].options : [];
      for (var i = 0; i < options.length; i++) {
        if (String(options[i] && options[i].value || "") === String(sortValue || "")) return options[i];
      }
    }
    return null;
  },

  _compareFieldValue: function (a, b, field, key) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.compareFieldValue === "function") {
      return CardGalleryQuery.compareFieldValue(a, b, field, key);
    }
    if (field === "created" || field === "modified" || /(^|\.)created$|(^|\.)modified$|(^|\.)date$/i.test(String(field || "")) || key === "date") {
      return this._getFieldTime(a, field) - this._getFieldTime(b, field);
    }

    var av = this._getItemValue(a, field);
    var bv = this._getItemValue(b, field);
    var an = Number(av);
    var bn = Number(bv);
    var numericSort = /^(mana|cmc|hp|level|rank|link|atk|def|power|toughness|count|quantity)$/i.test(String(key || "")) || (av !== "" && bv !== "" && isFinite(an) && isFinite(bn));

    if (numericSort) {
      if (!isFinite(an)) an = 0;
      if (!isFinite(bn)) bn = 0;
      return an - bn;
    }

    return String(av || "").localeCompare(String(bv || ""), undefined, { numeric: true, sensitivity: "base" });
  },

  _getItemValue: function (item, path) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.valueAtPath === "function") {
      return CardGalleryQuery.valueAtPath(item, path);
    }
    var cur = item || {};
    var parts = String(path || "").split(".");
    for (var i = 0; i < parts.length; i++) {
      if (cur === undefined || cur === null) return "";
      if (Array.isArray(cur)) {
        var rest = parts.slice(i).join(".");
        var values = [];
        for (var a = 0; a < cur.length; a++) {
          var nested = this._getItemValue(cur[a], rest);
          if (Array.isArray(nested)) values = values.concat(nested);
          else if (nested !== "") values.push(nested);
        }
        return values;
      }
      cur = cur[parts[i]];
    }
    return cur === undefined || cur === null ? "" : cur;
  },

  _getItemText: function (item, paths) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getItemText === "function") {
      return CardGalleryQuery.getItemText(item, paths);
    }
    paths = Array.isArray(paths) ? paths : [];
    for (var i = 0; i < paths.length; i++) {
      var value = this._getItemValue(item, paths[i]);
      if (String(value || "").trim()) return String(value || "");
    }
    return "";
  },

  _getItemNumber: function (item, paths) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getItemNumber === "function") {
      return CardGalleryQuery.getItemNumber(item, paths);
    }
    var value = this._getItemText(item, paths);
    var n = Number(value);
    return isFinite(n) ? n : 0;
  },

  _getItemTime: function (item) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getItemTime === "function") {
      return CardGalleryQuery.getItemTime(item);
    }
    var value = this._getItemText(item, ["created", "modified", "date", "metadata.created", "metadata.modified", "metadata.date"]);
    var t = Date.parse(value);
    return isFinite(t) ? t : 0;
  },

  _getFieldTime: function (item, field) {
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getFieldTime === "function") {
      return CardGalleryQuery.getFieldTime(item, field);
    }
    var value = field ? this._getItemValue(item, field) : "";
    if (Array.isArray(value)) value = value.length ? value[0] : "";
    var t = Date.parse(value);
    return isFinite(t) ? t : this._getItemTime(item);
  },

  _filterItemsFallback: function (items) {
    if (!items || !items.length) return items;

    var self = this;
    var filtered = items.filter(function (item) {
      return self._matchesSearch(item, item && item.folder) && self._matchesProfileFilters(item, item && item.folder) && self._matchesLabelFilter(item, item && item.folder);
    });

    return filtered.sort(function (a, b) {
      return self._compareSearchResults(a, b, a && a.folder);
    });
  },

  _emitQueryStatus: function (reason) {
    if (!this.gCinter || typeof this.gCinter.UpdateStatusBar !== "function") return;
    var state = this.getQueryState();
    var nouns = state && state.itemNouns ? state.itemNouns : { singular: "card", plural: "cards", collection: "cards" };
    var nounValues = {
      item: nouns.singular || "card",
      items: nouns.plural || "cards",
      itemCollection: nouns.collection || nouns.plural || "cards"
    };
    var availability = state && state.availability ? state.availability : {};
    var missing = [];
    var partial = [];
    for (var field in availability) {
      if (!availability.hasOwnProperty(field)) continue;
      var fieldState = availability[field] && availability[field].state;
      if (fieldState === "missing") missing.push(field);
      else if (fieldState === "partial") partial.push(field);
    }

    if (missing.length) {
      this.gCinter.UpdateStatusBar({
        key: missing.length === 1 ? "gallery.query.metadataMissing" : "gallery.query.metadataMissingMany",
        values: Object.assign({ count: missing.length, field: missing[0] }, nounValues),
        fallback: missing.length === 1 ? "This view has no metadata for {field}." : "This view is missing metadata for {count} active fields."
      }, { origin: "Collection.Toolbar", state: "warning", durationMs: 4200 });
      return;
    }

    if (partial.length) {
      this.gCinter.UpdateStatusBar({
        key: partial.length === 1 ? "gallery.query.metadataPartial" : "gallery.query.metadataPartialMany",
        values: Object.assign({ count: partial.length, field: partial[0] }, nounValues),
        fallback: partial.length === 1 ? "Some {items} do not include metadata for {field}." : "Some {items} do not include metadata for {count} active fields."
      }, { origin: "Collection.Toolbar", state: "info", durationMs: 3200 });
      return;
    }

    if (reason === "filter") {
      var filters = state && Array.isArray(state.filters) ? state.filters : [];
      this.gCinter.UpdateStatusBar({
        key: filters.length ? "gallery.query.filtersUpdated" : "gallery.query.filtersCleared",
        values: Object.assign({ count: filters.length }, nounValues),
        fallback: filters.length === 1 ? "1 gallery filter active." : (filters.length ? "{count} gallery filters active." : "Gallery filters cleared.")
      }, { origin: "Collection.Toolbar", state: "info", durationMs: 2200 });
      return;
    }

    if (reason === "sort") {
      var sort = state && state.sort ? state.sort : {};
      this.gCinter.UpdateStatusBar({
        key: "gallery.query.sortUpdated",
        values: Object.assign({ label: sort.label || "Default" }, nounValues),
        fallback: "Sorted {items} by {label}."
      }, { origin: "Collection.Toolbar", state: "info", durationMs: 2200 });
      return;
    }

    if (reason === "search") {
      var query = String(state && state.search || "").trim();
      this.gCinter.UpdateStatusBar({
        key: query ? "gallery.query.searchSubmitted" : "gallery.query.searchShowingAll",
        values: Object.assign({ query: query }, nounValues),
        fallback: query ? 'Searching {items} for "{query}".' : "Showing all {items}."
      }, { origin: "Collection.Toolbar", state: "info", durationMs: 2200 });
      return;
    }

    if (reason === "search-clear") {
      this.gCinter.UpdateStatusBar({
        key: "gallery.query.searchCleared",
        values: nounValues,
        fallback: "{itemCollection} search cleared."
      }, { origin: "Collection.Toolbar", state: "info", durationMs: 1800 });
    }
  },

  _dispatchQueryChange: function (reason) {
    if (!this.container) return;
    var state = this.getQueryState();
    var resultDetail = this._getLatestGalleryResultDetail();
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.dispatchChange === "function") {
      CardGalleryQuery.dispatchChange(this.container, reason || "query", state, resultDetail);
      return;
    }
    if (typeof CustomEvent !== "function") return;
    var detail = Object.assign({
      reason: reason || "query",
      queryState: state
    }, resultDetail || {});
    try {
      this.container.dispatchEvent(new CustomEvent("cardgallery:query-change", {
        bubbles: true,
        detail: detail
      }));
    } catch (_) { }
    try {
      this.container.dispatchEvent(new CustomEvent("gallery:query-change", {
        bubbles: true,
        detail: detail
      }));
    } catch (_) { }
  },

  _getLatestGalleryResultDetail: function () {
    var cardFileBrowser = this.cardFileBrowser || (this.workspace && this.workspace.cardFileBrowser);
    if (!cardFileBrowser) return null;
    if (typeof CardGalleryQuery !== "undefined" && CardGalleryQuery && typeof CardGalleryQuery.getLatestResultDetail === "function") {
      return CardGalleryQuery.getLatestResultDetail(cardFileBrowser);
    }
    var latest = null;
    if (typeof cardFileBrowser.getLatestGalleryState === "function") latest = cardFileBrowser.getLatestGalleryState();
    else latest = cardFileBrowser.latestGalleryState || null;
    if (!latest) return null;
    return {
      emptyState: latest.emptyState || null,
      resultState: latest.resultState || null,
      resultStatus: latest.resultStatus || null,
      visibleCount: latest.visibleCount || 0,
      scope: latest.scope || "",
      parent: latest.parent || ""
    };
  },

  destroy: function () {
    if (this.container && this._boundFilterClick) {
      this.container.removeEventListener("click", this._boundFilterClick);
    }
    if (this.container && this._boundFilterKeydown) {
      this.container.removeEventListener("keydown", this._boundFilterKeydown);
    }
    if (this._boundDocumentClick && typeof document !== "undefined") {
      document.removeEventListener("click", this._boundDocumentClick, true);
    }
    if (this._boundDocumentKeydown && typeof document !== "undefined") {
      document.removeEventListener("keydown", this._boundDocumentKeydown, true);
    }
    if (this.searchControl && typeof this.searchControl.destroy === "function") {
      this.searchControl.destroy();
    }
    if (this.sortControl && typeof this.sortControl.destroy === "function") {
      this.sortControl.destroy();
    }
    if (this.container) {
      this.container.innerHTML = "";
      this.container = null;
    }
    this.activeFilters = [];
    this.activeFilterValues = {};
    this.searchQuery = "";
    this.isSearchExpanded = false;
    this.searchControl = null;
    this.sortControl = null;
    this._boundFilterClick = null;
    this._boundFilterKeydown = null;
    this._boundDocumentClick = null;
    this._boundDocumentKeydown = null;
    console.log("[CollectionToolbar] Destroyed");
  }
};
