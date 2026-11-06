/*
CardGallerySearchControl
------------------------
Small shared controller for compact gallery search controls.
It owns UI state only; each surface owns its search/filter behavior.
*/
(function (global) {
  "use strict";

  function noop() { }

  function CardGallerySearchControl(options) {
    this.options = Object.assign({
      root: null,
      searchRoot: null,
      input: null,
      submitButton: null,
      clearButton: null,
      selectOnOpen: false,
      collapseOnBlur: false,
      onInput: noop,
      onSubmit: noop,
      onClear: noop,
      onOpen: noop,
      onCollapse: noop
    }, options || {});

    this.root = this.options.root || null;
    this.searchRoot = this.options.searchRoot || null;
    this.input = this.options.input || null;
    this.submitButton = this.options.submitButton || null;
    this.clearButton = this.options.clearButton || null;
    this.query = "";
    this._bound = false;
    this._handlers = null;
  }

  CardGallerySearchControl.prototype.bind = function () {
    if (this._bound || !this.input || !this.searchRoot) return;
    this._bound = true;
    this.query = String(this.input.value || "").trim();

    this._handlers = {
      focus: this.open.bind(this),
      blur: (function () {
        this.collapse(this.options.collapseOnBlur ? { collapse: true } : { collapseIfEmpty: true });
      }).bind(this),
      input: (function (event) {
        this.query = String((event && event.target && event.target.value) || "").trim();
        this.update();
        this.options.onInput(this.query, event);
      }).bind(this),
      keydown: (function (event) {
        if (!event) return;
        if (event.key === "Enter") {
          event.preventDefault();
          this.submit(event);
        } else if (event.key === "Escape") {
          event.preventDefault();
          if (this.query) this.clear(event);
          else this.collapse({ collapse: true, blur: true });
        }
      }).bind(this),
      rootClick: (function () {
        this.open();
      }).bind(this),
      submitClick: this.submit.bind(this),
      clearClick: this.clear.bind(this)
    };

    this.input.addEventListener("focus", this._handlers.focus);
    this.input.addEventListener("blur", this._handlers.blur);
    this.input.addEventListener("input", this._handlers.input);
    this.input.addEventListener("keydown", this._handlers.keydown);

    this.searchRoot.addEventListener("click", this._handlers.rootClick);

    if (this.submitButton) {
      this.submitButton.addEventListener("click", this._handlers.submitClick);
    }
    if (this.clearButton) {
      this.clearButton.addEventListener("click", this._handlers.clearClick);
    }

    this.update();
  };

  CardGallerySearchControl.prototype.open = function () {
    if (this.searchRoot) this.searchRoot.classList.add("is-open");
    if (this.input) {
      var alreadyFocused = document.activeElement === this.input;
      this.input.focus();
      if (this.options.selectOnOpen && !alreadyFocused && typeof this.input.select === "function") {
        try { this.input.select(); } catch (_) { }
      }
    }
    this.options.onOpen(this.query);
  };

  CardGallerySearchControl.prototype.collapse = function (opts) {
    opts = opts || {};
    if (opts.blur && this.input) {
      try { this.input.blur(); } catch (_) { }
    }
    this.update(opts);
    this.options.onCollapse(this.query);
  };

  CardGallerySearchControl.prototype.submit = function (event) {
    if (event && event.preventDefault) event.preventDefault();
    if (event && event.stopPropagation) event.stopPropagation();
    this.query = String(this.input && this.input.value || "").trim();
    this.update();
    this.options.onSubmit(this.query, event);
  };

  CardGallerySearchControl.prototype.clear = function (event) {
    if (event && event.preventDefault) event.preventDefault();
    if (event && event.stopPropagation) event.stopPropagation();
    if (this.input) this.input.value = "";
    this.query = "";
    this.update({ collapseIfEmpty: true });
    this.options.onClear(this.query, event);
  };

  CardGallerySearchControl.prototype.update = function (opts) {
    opts = opts || {};
    if (!this.searchRoot) return;
    var hasValue = !!String((this.input && this.input.value) || this.query || "").trim();
    this.searchRoot.classList.toggle("has-value", hasValue);
    if (opts.collapse || (opts.collapseIfEmpty && !hasValue)) {
      if (!this.input || document.activeElement !== this.input) {
        this.searchRoot.classList.remove("is-open");
      }
    }
  };

  CardGallerySearchControl.prototype.destroy = function () {
    if (!this._bound || !this._handlers) return;
    try {
      if (this.input) {
        this.input.removeEventListener("focus", this._handlers.focus);
        this.input.removeEventListener("blur", this._handlers.blur);
        this.input.removeEventListener("input", this._handlers.input);
        this.input.removeEventListener("keydown", this._handlers.keydown);
      }
      if (this.searchRoot) this.searchRoot.removeEventListener("click", this._handlers.rootClick);
      if (this.submitButton) this.submitButton.removeEventListener("click", this._handlers.submitClick);
      if (this.clearButton) this.clearButton.removeEventListener("click", this._handlers.clearClick);
    } catch (_) { }
    this._bound = false;
    this._handlers = null;
  };

  global.CardGallerySearchControl = CardGallerySearchControl;
})(typeof window !== "undefined" ? window : this);
