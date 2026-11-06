(function () {
	if (window.CinterPopoverDropdown) return;

	var supportsNativePopover = typeof HTMLElement !== "undefined"
		&& "showPopover" in HTMLElement.prototype
		&& "hidePopover" in HTMLElement.prototype;

	function getHosts(root) {
		if (!root || !root.querySelectorAll) return [];
		var hosts = Array.prototype.slice.call(root.querySelectorAll('[data-popover="dropdown"]'));
		if (root.matches && root.matches('[data-popover="dropdown"]')) hosts.unshift(root);
		return hosts;
	}

	function getHost(node) {
		return node && node.closest ? node.closest('[data-popover="dropdown"]') : null;
	}

	function getTrigger(host) {
		return host ? host.querySelector('[data-role="trigger"]') : null;
	}

	function getPanel(host) {
		return host ? host.querySelector('[data-role="panel"]') : null;
	}

	function getInput(host) {
		return host ? host.querySelector('[data-role="input"]') : null;
	}

	function parseOffset(value) {
		var n = parseFloat(value);
		return isFinite(n) ? n : 0;
	}

	function getPrimaryLabel(trigger) {
		return trigger ? trigger.querySelector('[data-slot="label-primary"]') : null;
	}

	function getMetaLabel(trigger) {
		return trigger ? trigger.querySelector('[data-slot="label-meta"]') : null;
	}

	function getLeadingSlot(node) {
		return node ? node.querySelector('[data-slot="leading"]') : null;
	}

	function getSelectedOption(host) {
		if (!host) return null;
		return host.querySelector('[data-role="option"][aria-selected="true"]');
	}

	function isStaticOption(option) {
		return !!(option && option.getAttribute('data-static') === 'true');
	}

	function isDisabledOption(option) {
		if (!option) return true;
		return option.hasAttribute("disabled")
			|| option.getAttribute("aria-disabled") === "true"
			|| option.getAttribute("data-state") === "disabled";
	}

	function isManagedSelection(host) {
		if (!host) return false;
		var variant = host.getAttribute("data-variant") || "select";
		return variant === "select" || variant === "listbox";
	}

	function isNativeOpen(panel) {
		if (!supportsNativePopover || !panel || !panel.matches) return false;
		try {
			return panel.matches(':popover-open');
		} catch (_) {
			return false;
		}
	}

	function isOpen(host) {
		var panel = getPanel(host);
		if (!panel) return false;
		return isNativeOpen(panel) || panel.getAttribute("data-open") === "true";
	}

	function setExpanded(host, expanded) {
		var trigger = getTrigger(host);
		if (!trigger) return;
		trigger.setAttribute("aria-expanded", expanded ? "true" : "false");
	}

	function clamp(value, min, max) {
		return Math.max(min, Math.min(value, max));
	}

	function resetPanelScroll(host) {
		var panel = getPanel(host);
		if (!panel) return;

		panel.scrollTop = 0;
		panel.scrollLeft = 0;

		var scrollLayers = panel.querySelectorAll('[data-role="surface"], [data-role="list"], [data-role="group-list"]');
		for (var i = 0; i < scrollLayers.length; i++) {
			scrollLayers[i].scrollTop = 0;
			scrollLayers[i].scrollLeft = 0;
		}
	}

	function resetPanelScrollAfterOpen(host) {
		if (!host) return;
		resetPanelScroll(host);
		window.requestAnimationFrame(function () {
			resetPanelScroll(host);
			window.requestAnimationFrame(function () {
				resetPanelScroll(host);
			});
		});
	}

	function emitSelectionChange(host, option) {
		if (!host || !option) return;

		var input = getInput(host);
		if (input) {
			var eventOptions = { bubbles: true };
			try {
				input.dispatchEvent(new Event("input", eventOptions));
				input.dispatchEvent(new Event("change", eventOptions));
			} catch (_) {
				var legacyInput = document.createEvent("Event");
				legacyInput.initEvent("input", true, false);
				input.dispatchEvent(legacyInput);

				var legacyChange = document.createEvent("Event");
				legacyChange.initEvent("change", true, false);
				input.dispatchEvent(legacyChange);
			}
		}

		if (typeof CustomEvent !== "undefined") {
			host.dispatchEvent(new CustomEvent("popover-dropdown:change", {
				bubbles: true,
				detail: {
					host: host,
					option: option,
					value: option.getAttribute("data-value") || ""
				}
			}));
		}
	}

	function positionPanel(host) {
		if (!host) return;

		var trigger = getTrigger(host);
		var panel = getPanel(host);
		if (!trigger || !panel || !isOpen(host)) return;
		if (host.getAttribute("data-reset-scroll") === "true") resetPanelScroll(host);

		host.setAttribute("data-positioning", "script");
		panel.style.position = "fixed";
		panel.style.inset = "auto";
		panel.style.right = "auto";
		panel.style.bottom = "auto";
		panel.style.transform = "none";

		var triggerRect = trigger.getBoundingClientRect();
		var viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
		var viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
		var computed = window.getComputedStyle ? window.getComputedStyle(host) : null;
		var offsetX = computed ? parseOffset(computed.getPropertyValue("--panel-offset-x")) : 0;
		var offsetY = computed ? parseOffset(computed.getPropertyValue("--panel-offset-y")) : 0;
		var configuredMaxHeight = computed ? parseOffset(computed.getPropertyValue("--panel-max-block-size")) : 0;
		var preferredSide = host.getAttribute("data-popover-side") || "bottom";
		var align = host.getAttribute("data-popover-align") || "start";
		var minMargin = 16;
		var availableBelow = Math.max(0, viewportHeight - triggerRect.bottom - offsetY - minMargin);
		var availableAbove = Math.max(0, triggerRect.top - offsetY - minMargin);
		var availableFullHeight = Math.max(0, viewportHeight - (minMargin * 2));
		var side = preferredSide;
		var left = triggerRect.left;
		var top = triggerRect.bottom + offsetY;

		panel.style.maxHeight = "none";
		panel.style.maxBlockSize = "none";
		panel.style.minWidth = Math.max(triggerRect.width, 0) + "px";

		var panelRect = panel.getBoundingClientRect();
		var naturalHeight = panelRect.height;
		var naturalWidth = panelRect.width;
		var resolvedMaxHeight = availableFullHeight;

		if (preferredSide === "bottom" || preferredSide === "top") {
			if (preferredSide === "bottom" && naturalHeight > availableBelow && availableAbove > availableBelow) {
				side = "top";
			} else if (preferredSide === "top" && naturalHeight > availableAbove && availableBelow > availableAbove) {
				side = "bottom";
			}
			resolvedMaxHeight = side === "top" ? availableAbove : availableBelow;
		} else {
			resolvedMaxHeight = availableFullHeight;
		}

		resolvedMaxHeight = Math.max(0, resolvedMaxHeight);
		if (configuredMaxHeight > 0) {
			resolvedMaxHeight = Math.min(resolvedMaxHeight, configuredMaxHeight);
		}
		panel.style.maxHeight = Math.floor(resolvedMaxHeight) + "px";
		panel.style.maxBlockSize = Math.floor(resolvedMaxHeight) + "px";

		var fittedHeight = Math.min(naturalHeight, Math.max(0, resolvedMaxHeight));

		if (side === "top") {
			top = triggerRect.top - fittedHeight - offsetY;
		} else if (side === "left") {
			left = triggerRect.left - naturalWidth - offsetX;
			if (align === "end") top = triggerRect.bottom - fittedHeight + offsetY;
			else if (align === "center") top = triggerRect.top + (triggerRect.height - fittedHeight) / 2 + offsetY;
			else top = triggerRect.top + offsetY;
		} else if (side === "right") {
			left = triggerRect.right + offsetX;
			if (align === "end") top = triggerRect.bottom - fittedHeight + offsetY;
			else if (align === "center") top = triggerRect.top + (triggerRect.height - fittedHeight) / 2 + offsetY;
			else top = triggerRect.top + offsetY;
		} else {
			top = triggerRect.bottom + offsetY;
		}

		if (side === "top" || side === "bottom") {
			if (align === "end") left = triggerRect.right - naturalWidth + offsetX;
			else if (align === "center") left = triggerRect.left + (triggerRect.width - naturalWidth) / 2 + offsetX;
			else left = triggerRect.left + offsetX;
		}

		left = clamp(left, minMargin, viewportWidth - naturalWidth - minMargin);
		top = clamp(top, minMargin, viewportHeight - fittedHeight - minMargin);

		panel.style.left = Math.round(left) + "px";
		panel.style.top = Math.round(top) + "px";
		host.setAttribute("data-resolved-side", side);
		if (host.getAttribute("data-reset-scroll") === "true") {
			host.removeAttribute("data-reset-scroll");
			resetPanelScrollAfterOpen(host);
		}
	}

	function positionPanelNextFrame(host) {
		if (!host) return;
		window.requestAnimationFrame(function () {
			positionPanel(host);
		});
	}

	function positionOpenHosts() {
		var hosts = getHosts(document);
		for (var i = 0; i < hosts.length; i++) {
			if (isOpen(hosts[i])) positionPanel(hosts[i]);
		}
	}

	function handleDocumentScroll(event) {
		var target = event ? event.target : null;
		if (getHost(target)) return;
		positionOpenHosts();
	}

	function closeFallback(host) {
		var panel = getPanel(host);
		if (!panel) return;
		panel.removeAttribute("data-open");
		setExpanded(host, false);
	}

	function openFallback(host) {
		var panel = getPanel(host);
		if (!panel) return;
		panel.setAttribute("data-open", "true");
		host.setAttribute("data-reset-scroll", "true");
		setExpanded(host, true);
		positionPanelNextFrame(host);
	}

	function toggleFallback(host) {
		if (isOpen(host)) {
			closeFallback(host);
			return;
		}
		closeAllFallback(host);
		openFallback(host);
	}

	function closeNative(host) {
		var panel = getPanel(host);
		if (!panel || !supportsNativePopover) return;
		try {
			if (isNativeOpen(panel)) panel.hidePopover();
		} catch (_) { }
		setExpanded(host, false);
	}

	function closeHost(host) {
		if (supportsNativePopover) closeNative(host);
		else closeFallback(host);
	}

	function closeAllFallback(exceptHost) {
		var hosts = getHosts(document);
		for (var i = 0; i < hosts.length; i++) {
			if (exceptHost && hosts[i] === exceptHost) continue;
			closeHost(hosts[i]);
		}
	}

	function setTriggerLeading(host, option) {
		var triggerLeading = getLeadingSlot(getTrigger(host));
		var optionLeading = getLeadingSlot(option);
		if (!triggerLeading || !optionLeading) return;
		triggerLeading.innerHTML = optionLeading.innerHTML;
	}

	function setTriggerText(host, option) {
		var trigger = getTrigger(host);
		if (!trigger || !option) return;

		var title = option.querySelector('[data-slot="title"]');
		var info = option.querySelector('[data-slot="info"]');
		var meta = option.querySelector('[data-slot="meta"]');
		var eyebrow = option.querySelector('[data-slot="eyebrow"]');

		var primary = getPrimaryLabel(trigger);
		if (primary && title) {
			primary.textContent = title.textContent.trim();
		}

		var metaLabel = getMetaLabel(trigger);
		var nextMeta = "";
		if (meta && meta.textContent.trim()) nextMeta = meta.textContent.trim();
		else if (info && info.textContent.trim()) nextMeta = info.textContent.trim();
		else if (eyebrow && eyebrow.textContent.trim()) nextMeta = eyebrow.textContent.trim();

		if (nextMeta) {
			if (!metaLabel) {
				var labelWrap = trigger.querySelector('[data-slot="label"]');
				if (labelWrap) {
					metaLabel = document.createElement("span");
					metaLabel.setAttribute("data-slot", "label-meta");
					labelWrap.appendChild(metaLabel);
				}
			}
			if (metaLabel) metaLabel.textContent = nextMeta;
		} else if (metaLabel) {
			metaLabel.remove();
		}
	}

	function setSelection(host, option) {
		if (!host || !option || !isManagedSelection(host)) return;

		var input = getInput(host);
		var previousValue = input ? input.value : "";
		var previousOption = getSelectedOption(host);

		var options = host.querySelectorAll('[data-role="option"][aria-selected]');
		for (var i = 0; i < options.length; i++) {
			options[i].setAttribute("aria-selected", options[i] === option ? "true" : "false");
		}

		if (input) {
			input.value = option.getAttribute("data-value") || "";
		}

		setTriggerText(host, option);
		setTriggerLeading(host, option);

		if ((input && input.value !== previousValue) || previousOption !== option) {
			emitSelectionChange(host, option);
		}
	}

	function maybeCloseAfterSelect(host) {
		if (!host) return;
		if (host.getAttribute("data-close-on-select") === "false") return;

		var panel = getPanel(host);
		if (!panel) return;

		if (supportsNativePopover) {
			try {
				if (isNativeOpen(panel)) panel.hidePopover();
			} catch (_) { }
		} else {
			closeFallback(host);
		}
	}

	function syncHost(host) {
		if (!host) return;

		host.setAttribute("data-positioning", "script");
		if (supportsNativePopover) host.removeAttribute("data-fallback");
		else host.setAttribute("data-fallback", "true");

		setExpanded(host, isOpen(host));
		if (isOpen(host)) positionPanelNextFrame(host);

		if (!isManagedSelection(host)) return;
		var selected = getSelectedOption(host);
		if (!selected) return;
		setTriggerText(host, selected);
		setTriggerLeading(host, selected);
		var input = getInput(host);
		if (input && !input.value) {
			input.value = selected.getAttribute("data-value") || "";
		}
	}

	function handleTriggerClick(event) {
		var trigger = event.target.closest('[data-popover="dropdown"] [data-role="trigger"]');
		if (!trigger) return false;

		if (supportsNativePopover) return true;

		event.preventDefault();
		var host = getHost(trigger);
		if (!host) return true;
		toggleFallback(host);
		return true;
	}

	function handleOptionClick(event) {
		var option = event.target.closest('[data-popover="dropdown"] [data-role="option"]');
		if (!option) return false;

		var host = getHost(option);
		if (!host || isDisabledOption(option) || isStaticOption(option)) {
			if (isDisabledOption(option)) event.preventDefault();
			return true;
		}

		// Menu commands are dispatched by the shared component, not by inline
		// onclick attributes (which may be blocked by the host's CSP).
		// This is the same click path that closes the visible dropdown.
		if (host.getAttribute("data-variant") === "menu") {
			var action = option.getAttribute("data-action");
			if (action) {
				event.preventDefault();
				console.log("[PopoverDropdown] menu action", action);
				if (!window.Cinter || typeof window.Cinter.HandleCommand !== "function") {
					console.error("[PopoverDropdown] application command handler unavailable", action);
				} else {
					try {
						window.Cinter.HandleCommand(option);
					} catch (error) {
						console.error("[PopoverDropdown] menu command failed", action, error);
					}
				}
			}
		}

		if (isManagedSelection(host) && option.tagName !== "A") {
			event.preventDefault();
			setSelection(host, option);
		}

		maybeCloseAfterSelect(host);
		return true;
	}

	function handleDocumentClick(event) {
		var host = getHost(event.target);
		if (host) return;
		closeAllFallback(null);
	}

	function handleToggle(event) {
		var panel = event.target;
		if (!panel || !panel.matches || !panel.matches('[data-popover="dropdown"] [data-role="panel"], [data-role="panel"][popover]')) return;
		var host = getHost(panel);
		if (!host) return;
		setExpanded(host, isOpen(host));
		if (isOpen(host)) {
			host.setAttribute("data-reset-scroll", "true");
			positionPanelNextFrame(host);
		}
	}

	function handleKeydown(event) {
		if (event.key !== "Escape" || supportsNativePopover) return;
		closeAllFallback(null);
	}

	document.addEventListener("click", function (event) {
		if (handleTriggerClick(event)) return;
		if (handleOptionClick(event)) return;
		handleDocumentClick(event);
	});

	document.addEventListener("keydown", handleKeydown);
	window.addEventListener("resize", positionOpenHosts);
	document.addEventListener("scroll", handleDocumentScroll, true);

	if (supportsNativePopover) {
		document.addEventListener("toggle", handleToggle, true);
	}

	window.CinterPopoverDropdown = {
		refresh: function (root) {
			var hosts = getHosts(root || document);
			for (var i = 0; i < hosts.length; i++) {
				syncHost(hosts[i]);
			}
		},
		closeAll: function () {
			closeAllFallback(null);
		}
	};

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", function () {
			window.CinterPopoverDropdown.refresh(document);
		});
	} else {
		window.CinterPopoverDropdown.refresh(document);
	}
})();
