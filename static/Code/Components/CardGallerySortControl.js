/*
CardGallerySortControl
----------------------
Small shared controller for gallery sort controls.
It owns select/direction UI state only; each surface owns sorting behavior.
*/
(function (global) {
  "use strict";

  function noop() { }

  function CardGallerySortControl(options) {
    this.options = Object.assign({
      select: null,
      directionButton: null,
      value: "",
      direction: "desc",
      onChange: noop
    }, options || {});

    this.select = this.options.select || null;
    this.directionButton = this.options.directionButton || null;
    this.value = String(this.options.value || (this.select && this.select.value) || "");
    this.direction = String(this.options.direction || "desc") === "asc" ? "asc" : "desc";
    this._bound = false;
    this._handlers = null;
  }

  CardGallerySortControl.prototype.bind = function () {
    if (this._bound) return;
    this._bound = true;
    this._handlers = {
      selectChange: (function (event) {
        this.value = String((event && event.target && event.target.value) || (this.select && this.select.value) || "");
        this.emit(event);
      }).bind(this),
      directionClick: (function (event) {
        if (event && event.preventDefault) event.preventDefault();
        if (event && event.stopPropagation) event.stopPropagation();
        this.direction = this.direction === "asc" ? "desc" : "asc";
        this.update();
        this.emit(event);
      }).bind(this)
    };

    if (this.select) this.select.addEventListener("change", this._handlers.selectChange);
    if (this.directionButton) this.directionButton.addEventListener("click", this._handlers.directionClick);
    this.update();
  };

  CardGallerySortControl.prototype.getState = function () {
    return {
      value: this.value,
      direction: this.direction
    };
  };

  CardGallerySortControl.prototype.emit = function (event) {
    this.options.onChange(this.getState(), event);
  };

  CardGallerySortControl.prototype.update = function () {
    if (this.select && this.value) this.select.value = this.value;
    if (!this.directionButton) return;
    var isAsc = this.direction === "asc";
    var label = isAsc ? "Sort ascending" : "Sort descending";
    this.directionButton.setAttribute("data-sort-direction", isAsc ? "asc" : "desc");
    this.directionButton.setAttribute("aria-label", label);
    this.directionButton.setAttribute("title", label);
  };

  CardGallerySortControl.prototype.destroy = function () {
    if (!this._bound || !this._handlers) return;
    try {
      if (this.select) this.select.removeEventListener("change", this._handlers.selectChange);
      if (this.directionButton) this.directionButton.removeEventListener("click", this._handlers.directionClick);
    } catch (_) { }
    this._bound = false;
    this._handlers = null;
  };

  global.CardGallerySortControl = CardGallerySortControl;
})(typeof window !== "undefined" ? window : this);
