(function () {
  var root = document.documentElement;
  var scheduled = false;
  var observer = null;
  var lengthProbe = null;

  function getPanel() {
    return document.getElementById('viewport-diagnostics');
  }

  function asNumber(value) {
    var n = parseFloat(value);
    return Number.isFinite(n) ? n : null;
  }

  function fmt(value, digits) {
    if (value == null || !Number.isFinite(value)) return '-';
    return Number(value).toFixed(typeof digits === 'number' ? digits : 2);
  }

  function rectFor(selector) {
    var el = typeof selector === 'string' ? document.querySelector(selector) : selector;
    if (!el) return null;
    var rect = el.getBoundingClientRect();
    return {
      height: rect.height,
      width: rect.width,
      top: rect.top,
      bottom: rect.bottom
    };
  }

  function getLengthProbe() {
    if (lengthProbe && lengthProbe.isConnected) return lengthProbe;
    if (!document.body) return null;

    lengthProbe = document.createElement('div');
    lengthProbe.setAttribute('aria-hidden', 'true');
    lengthProbe.style.position = 'absolute';
    lengthProbe.style.visibility = 'hidden';
    lengthProbe.style.pointerEvents = 'none';
    lengthProbe.style.inset = '0 auto auto 0';
    lengthProbe.style.height = '0';
    lengthProbe.style.width = '0';
    lengthProbe.style.overflow = 'hidden';
    lengthProbe.style.padding = '0';
    lengthProbe.style.border = '0';
    lengthProbe.style.margin = '0';
    document.body.appendChild(lengthProbe);
    return lengthProbe;
  }

  function resolveLength(expression) {
    var probe = getLengthProbe();
    if (!probe || !expression) return null;

    probe.style.width = expression;
    var value = asNumber(getComputedStyle(probe).width);
    probe.style.width = '0px';
    return value;
  }

  function pxVar(name) {
    return resolveLength('var(' + name + ')');
  }

  function px(value, digits) {
    if (value == null || !Number.isFinite(value)) return '-';
    return fmt(value, typeof digits === 'number' ? digits : 0) + 'px';
  }

  function setText(panel, key, value) {
    var el = panel.querySelector('[data-vd-target="' + key + '"]');
    if (el) el.textContent = value;
  }

  function setTone(panel, key, tone) {
    var el = panel.querySelector('[data-vd-target="' + key + '"]');
    var field = panel.querySelector('[data-vd-field="' + key + '"]');
    if (el) {
      if (tone) el.setAttribute('data-vd-tone', tone);
      else el.removeAttribute('data-vd-tone');
    }
    if (field) {
      if (tone) field.setAttribute('data-vd-tone', tone);
      else field.removeAttribute('data-vd-tone');
    }
  }

  function absAtLeast(value, threshold) {
    return Number.isFinite(value) && Math.abs(value) >= threshold;
  }

  function update() {
    scheduled = false;

    var panel = getPanel();
    if (!panel) return;

    var vv = window.visualViewport || null;
    var viewportBottom = vv ? (vv.offsetTop + vv.height) : window.innerHeight;
    var bodyRect = rectFor(document.body);
    var workspaceRect = rectFor('#workspace[data-workspace-container]');
    var workspaceUIRect = rectFor('#WorkspaceUI');
    var collectionRect = rectFor('#collection-workspace');
    var statusRect = rectFor('#status');

    var metrics = {
      dpr: window.devicePixelRatio || 1,
      screenWidth: window.screen ? window.screen.width : null,
      screenHeight: window.screen ? window.screen.height : null,
      availWidth: window.screen ? window.screen.availWidth : null,
      availHeight: window.screen ? window.screen.availHeight : null,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      clientWidth: root.clientWidth,
      clientHeight: root.clientHeight,
      bodyHeight: bodyRect ? bodyRect.height : null,
      workspaceHeight: workspaceRect ? workspaceRect.height : null,
      workspaceUIHeight: workspaceUIRect ? workspaceUIRect.height : null,
      collectionHeight: collectionRect ? collectionRect.height : null,
      statusHeight: statusRect ? statusRect.height : null,
      workspaceBottomGap: workspaceRect ? viewportBottom - workspaceRect.bottom : null,
      workspaceUIBottomGap: workspaceUIRect ? viewportBottom - workspaceUIRect.bottom : null,
      collectionBottomGap: collectionRect ? viewportBottom - collectionRect.bottom : null,
      bodyBottomGap: bodyRect ? viewportBottom - bodyRect.bottom : null,
      topOffset: pxVar('--app-top-offset'),
      bottomOffset: pxVar('--app-bottom-offset'),
      statusVar: pxVar('--app-status-height'),
      clientHeightVar: pxVar('--app-client-height'),
      workspaceHeightVar: pxVar('--app-workspace-height'),
      workspaceClearanceVar: pxVar('--app-workspace-bottom-clearance')
    };

    var deltaInnerDoc = metrics.innerHeight - metrics.clientHeight;
    var deltaInnerBody = metrics.innerHeight - (metrics.bodyHeight || 0);
    var clearStatusBottom = Number.isFinite(metrics.workspaceClearanceVar) && Number.isFinite(metrics.statusVar) && Number.isFinite(metrics.bottomOffset)
      ? metrics.workspaceClearanceVar - metrics.statusVar - metrics.bottomOffset
      : null;
    var primaryGap = metrics.collectionBottomGap;
    if (!Number.isFinite(primaryGap)) primaryGap = metrics.workspaceUIBottomGap;
    if (!Number.isFinite(primaryGap)) primaryGap = metrics.workspaceBottomGap;
    if (!Number.isFinite(primaryGap)) primaryGap = metrics.bodyBottomGap;

    var severity = 'ok';
    var suspiciousGap = [
      metrics.bodyBottomGap,
      metrics.workspaceBottomGap,
      metrics.workspaceUIBottomGap,
      metrics.collectionBottomGap,
      deltaInnerDoc
    ].some(function (value) {
      return absAtLeast(value, 20);
    });

    if (suspiciousGap) severity = 'alert';
    else if (metrics.dpr !== 1 || (vv && Math.abs(vv.scale - 1) > 0.001)) severity = 'warn';

    panel.setAttribute('data-state', severity);
    setText(panel, 'state-label', severity);
    setText(panel, 'viewport-source', 'Visible bottom uses ' + (vv ? 'visualViewport' : 'innerHeight'));
    setText(panel, 'dpr', fmt(metrics.dpr, 3));
    setText(panel, 'vv-scale', vv ? fmt(vv.scale, 3) : '-');
    setText(panel, 'primary-gap', px(primaryGap, 2));

    setText(panel, 'screen-size', fmt(metrics.screenWidth, 0) + ' x ' + fmt(metrics.screenHeight, 0));
    setText(panel, 'available-size', fmt(metrics.availWidth, 0) + ' x ' + fmt(metrics.availHeight, 0));
    setText(panel, 'inner-size', fmt(metrics.innerWidth, 0) + ' x ' + fmt(metrics.innerHeight, 0));
    setText(panel, 'outer-size', fmt(metrics.outerWidth, 0) + ' x ' + fmt(metrics.outerHeight, 0));
    setText(panel, 'document-size', fmt(metrics.clientWidth, 0) + ' x ' + fmt(metrics.clientHeight, 0));
    setText(panel, 'visual-viewport-size', vv ? (fmt(vv.width, 0) + ' x ' + fmt(vv.height, 0)) : '-');
    setText(panel, 'visual-viewport-scale', vv ? fmt(vv.scale, 3) : '-');
    setText(panel, 'visual-viewport-offset', vv ? (px(vv.offsetLeft, 2) + ', ' + px(vv.offsetTop, 2)) : '-');

    setText(panel, 'top-offset', px(metrics.topOffset, 2));
    setText(panel, 'bottom-offset', px(metrics.bottomOffset, 2));
    setText(panel, 'status-height-var', px(metrics.statusVar, 2));
    setText(panel, 'client-height-var', px(metrics.clientHeightVar, 2));
    setText(panel, 'workspace-height-var', px(metrics.workspaceHeightVar, 2));
    setText(panel, 'bottom-clearance-var', px(metrics.workspaceClearanceVar, 2));
    setText(panel, 'clear-status-bottom', px(clearStatusBottom, 2));

    setText(panel, 'body-height', px(metrics.bodyHeight, 2));
    setText(panel, 'workspace-height', px(metrics.workspaceHeight, 2));
    setText(panel, 'workspace-ui-height', px(metrics.workspaceUIHeight, 2));
    setText(panel, 'collection-height', px(metrics.collectionHeight, 2));
    setText(panel, 'status-height', px(metrics.statusHeight, 2));

    setText(panel, 'viewport-bottom', px(viewportBottom, 2));
    setText(panel, 'body-gap', px(metrics.bodyBottomGap, 2));
    setText(panel, 'workspace-gap', px(metrics.workspaceBottomGap, 2));
    setText(panel, 'workspace-ui-gap', px(metrics.workspaceUIBottomGap, 2));
    setText(panel, 'collection-gap', px(metrics.collectionBottomGap, 2));
    setText(panel, 'inner-doc-gap', px(deltaInnerDoc, 2));
    setText(panel, 'inner-body-gap', px(deltaInnerBody, 2));

    setTone(panel, 'dpr', severity === 'warn' ? 'warn' : null);
    setTone(panel, 'vv-scale', severity === 'warn' ? 'warn' : null);
    setTone(panel, 'visual-viewport-scale', severity === 'warn' ? 'warn' : null);

    setTone(panel, 'primary-gap', severity === 'alert' && absAtLeast(primaryGap, 20) ? 'alert' : null);
    setTone(panel, 'body-gap', severity === 'alert' && absAtLeast(metrics.bodyBottomGap, 20) ? 'alert' : null);
    setTone(panel, 'workspace-gap', severity === 'alert' && absAtLeast(metrics.workspaceBottomGap, 20) ? 'alert' : null);
    setTone(panel, 'workspace-ui-gap', severity === 'alert' && absAtLeast(metrics.workspaceUIBottomGap, 20) ? 'alert' : null);
    setTone(panel, 'collection-gap', severity === 'alert' && absAtLeast(metrics.collectionBottomGap, 20) ? 'alert' : null);
    setTone(panel, 'inner-doc-gap', severity === 'alert' && absAtLeast(deltaInnerDoc, 20) ? 'alert' : null);
    setTone(panel, 'inner-body-gap', severity === 'alert' && absAtLeast(deltaInnerBody, 20) ? 'alert' : null);
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(update);
  }

  function init() {
    schedule();

    if (observer) return;

    try {
      observer = new MutationObserver(schedule);
      observer.observe(document.documentElement, {
        attributes: true,
        childList: true,
        subtree: true
      });
    } catch (_) {
      // MutationObserver is optional here.
    }
  }

  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('orientationchange', schedule, { passive: true });
  window.addEventListener('load', init, { passive: true });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', schedule, { passive: true });
    window.visualViewport.addEventListener('scroll', schedule, { passive: true });
  }

  window.__viewportDiagnostics = {
    update: update,
    schedule: schedule,
    init: init,
    resolveLength: resolveLength
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
