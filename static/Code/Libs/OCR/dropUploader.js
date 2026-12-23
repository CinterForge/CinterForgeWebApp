// /assets/js/dropUploader.js  (Hugo assets)  or  /static/js/dropUploader.js
(function () {
  'use strict';
  var gCinter
  // ---------- Config ----------
  const DEFAULTS = {
    selectors: {
      component: '[data-dropUploader]',
      dropArea: '[data-dropUploader-dragArea]',
      fileInput: '[data-dropUploader-fileInput]',
      resultWrapper: '[data-dropUploader-resultImages]',
      resultList: '[data-dropUploader-resultList]',
      resultTemplate: '[data-dropUploader-resultTemplate]',
      resultName: '[data-dropUploader-resultName]',
      resultValue: '[data-dropUploader-resultValue]',
      count: '[data-dropUploader-count]',
      total: '[data-dropUploader-total]',
      actionButton: '[data-dropUploader-action],[data-dropUploader-loadImageBtn]',
      single: '[data-dropUploader-single]',
    },
    hoverClass: 'over',
    maxWidth: 1024,        // match original behavior
    mimePrefix: '', // accepts all file types; source-card classification happens in Cinter
    defaultPrice: 0.99,
  };

  // ---------- Internal state ----------
  const attachedAreas = new WeakSet();
  const attachedInputs = new WeakSet();
  const componentState = new WeakMap();
  let observer = null;
  let OPTIONS = { ...DEFAULTS };
  let ocrCallback = null;
  const DEFAULT_ITEM_PRICE = Number(DEFAULTS.defaultPrice) || 0.99;
  const currencyFormatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  // ---------- Helpers ----------


  function dispatchClear(comp) {
    if (!comp) return;
    const name = comp.getAttribute('data-dropUploader-name') || '';
    // Tell listeners explicitly: cleared
    dispatchResult(comp, {
      name,
      clear: true,
      dataUrl: '',
      fileName: '',
      component: comp,
    });
  }

  function isStringYear(str) {
    if (isNaN(parseInt(str)))
      return false
    console.log("isStringYear:" + str)
    let value = parseInt(str)
    if (value > 1800 && value < 2500) {
      return true
    }
    return false;
  }
  function isAlphanumeric(char) {
    return /^[a-zA-Z0-9]$/.test(char);
  }

  function resizeImage(file, maxWidth) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = async function () {
        const scale = 1//img.width > maxWidth ? (maxWidth / img.width) : 1;
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;

        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);


        let P = new Pixastic(ctx, "./Code/Libs/OCR/");
        P["soften3x3"]({
          levels: 1
        }).done(async function () {
          // canvas.style.display = "block";
          // perform edge detection
          // const img2 = new Image();
          // img2.src = canvas.toDataURL('image/png')
          P["edgeenhance3x3"]({
          }).done(async function () {

            P["edgeenhance5x5"]({
              brightness: 1.0,
              contrast: 1.1
            }).done(async function () {

              P["brightness"]({
                brightness: 0.2,
                contrast: 0.4
              }).done(async function () {

                P["removenoise"]({

                }).done(async function () {
                  // canvas.drawImage(img2, 0, 0, w, h);

                  // StackBlur.image(img2, canvas, 1, false);

                  // var imageData = CannyJS.canny(canvas);
                  // // overwrites the original canvas 
                  // imageData.drawOn(canvas);
                  let new_file = canvas.toDataURL('image/png')

                  // Recognition should not depend on the Pixastic edge/contrast pass.
                  // That image can be useful as a fallback for old scans, but it often
                  // destroys small trading-card title text. Try the original first, then
                  // the processed image only if the original produced no usable OCR.
                  let ocrResult = await performOCR(file, file, 'original');
                  let ocrSource = 'original';
                  if (!hasUsableOCR(ocrResult)) {
                    console.warn('[DropUploader.OCR] original produced no usable OCR; retrying processed image', { file: file && file.name ? file.name : '' });
                    const retryResult = await performOCR(file, new_file, 'pixastic-preprocessed');
                    if (hasUsableOCR(retryResult)) {
                      ocrResult = retryResult;
                      ocrSource = 'pixastic-preprocessed';
                    }
                  }

                  try {
                    resolve({ dataUrl: new_file, ocrDataUrl: ocrSource === 'pixastic-preprocessed' ? new_file : '', ocr: ocrResult, ocrSource });
                  } catch (err) {
                    reject(err);
                  } finally {
                    URL.revokeObjectURL(img.src);
                  }
                })
              })
            })
          })

        }, function (p) {
          // progress.style.height = (p * 100) + "%";
        });


      };
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }

  function getPlaceholderDataUrl() {
    return './Assets/Images/ArtworkPlaceHolder.png';
  }

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      try {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result || '');
        reader.onerror = reject;
        reader.readAsDataURL(file);
      } catch (err) {
        reject(err);
      }
    });
  }

  async function notifyCinterFileImported(file, originalDataUrl, ocrPayload) {
    try {
      if (!window.Cinter || typeof window.Cinter.FileImported !== 'function') return;
      const ocr = ocrPayload && ocrPayload.ocr ? ocrPayload.ocr : (ocrPayload || {});
      const text = ocr && ocr.text ? ocr.text : '';
      const words = Array.isArray(ocr && ocr.words) ? ocr.words : [];
      const lines = Array.isArray(ocr && ocr.lines) ? ocr.lines : [];
      const paragraphs = Array.isArray(ocr && ocr.paragraphs) ? ocr.paragraphs : [];
      const info = {
        name: file && file.name ? file.name : 'Dropped File',
        originalFilename: file && file.name ? file.name : '',
        type: file && file.type ? file.type : 'application/octet-stream',
        mimeType: file && file.type ? file.type : 'application/octet-stream',
        size: file && file.size ? file.size : 0,
        source_image_uri: originalDataUrl || '',
        original_source_image_uri: originalDataUrl || '',
        ocr_image_uri: (ocrPayload && ocrPayload.ocrDataUrl) || (ocrPayload && ocrPayload.dataUrl) || '',
        ocr_text: text,
        ocr_words: words,
        ocr_lines: lines,
        ocr_paragraphs: paragraphs
      };
      // One import notification only: original bytes + OCR boxes.
      // The OCR/preprocessed image is only a hint and must not become the source card artwork.
      window.Cinter.FileImported(info, file, text, words, lines, paragraphs);
    } catch (e) {
      console.error('[dropUploader][FATAL] Cinter.FileImported failed', e);
      throw e;
    }
  }

  function clear(component) {
    var comp = null;
    if (typeof component === "string") comp = document.querySelector(component);
    const state = ensureComponentState(comp);
    clearComponent(state);
    dispatchClear(comp);
  }
  // Append a generated thumbnail to a specific uploader component
  function appendToComponent(comp, file, dataUrl, extra = {}) {
    if (!comp) return;
    const state = ensureComponentState(comp);

    // SINGLE MODE: replace previous
    if (state?.single) {
      clearComponent(state);
    }


    if (state && state.isList && state.listContainer && state.template) {
      const item = createListItem(comp, state, file, dataUrl, extra);
      if (!item) return;
      state.listContainer.appendChild(item.element);
      state.items.push(item);
      if (state.itemMap) {
        state.itemMap.set(item.id, item);
      }
      updateSummary(state);

      const name = comp.getAttribute('data-dropUploader-name');
      dispatchResult(item.element, {
        name,
        dataUrl,
        originalDataUrl: item.originalDataUrl || dataUrl,
        ocrDataUrl: item.ocrDataUrl || '',
        text: item.text || '',
        words: item.words || [],
        lines: item.lines || [],
        paragraphs: item.paragraphs || [],
        fileName: item.name,
        component: comp,
        item,
      });
      return;
    }

    const wrapper = state?.resultWrapper || comp.querySelector(OPTIONS.selectors.resultWrapper);
    if (!wrapper) return;

    if (state?.single) {
      wrapper.innerHTML = '';
    }

    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = file?.name || 'Uploaded image';

    if (state?.single) {
      img.style.width = '100%';
      img.style.height = 'auto';
      img.style.maxWidth = '100%';
      img.style.display = 'block';
    }
    // SHIFT+CLICK to clear (single mode is the main target, but harmless elsewhere)
    img.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();

      const state = ensureComponentState(comp);
      clearComponent(state);
      dispatchClear(comp);
    });
    wrapper.appendChild(img);
    wrapper.style.display = 'block';



    const name = comp.getAttribute('data-dropUploader-name');
    dispatchResult(wrapper, {
      name,
      dataUrl,
      originalDataUrl: extra.originalDataUrl || dataUrl,
      ocrDataUrl: extra.ocrDataUrl || '',
      text: extra.text || '',
      words: extra.words || [],
      lines: extra.lines || [],
      paragraphs: extra.paragraphs || [],
      fileName: file?.name || '',
      component: comp,
    });
  }

  async function handleFiles(fileList, scope) {
    const files = Array.from(fileList);
    const comp = scope || null;
    const state = ensureComponentState(comp);
    const single = isSingleMode(comp);

    const browserScan = !!(comp?.closest('#identifire-panel-1') && window.Cinter?.IsHostedBrowser?.());
    for (const file of files) {
      try {
        if (browserScan && !comp.isConnected) return;
        const isImage = !!(file && file.type && file.type.startsWith('image/'));
        const originalDataUrl = isImage ? await readFileAsDataURL(file) : getPlaceholderDataUrl();
        if (browserScan && !isImage) { window.Cinter.UpdateStatusBar('Select a Card image.'); continue; }
        if (browserScan) window.Cinter.UpdateStatusBar('Reading original Card image…');
        const ocrPayload = browserScan ? {dataUrl:originalDataUrl, ocr:null} : (isImage ? await resizeImage(file, OPTIONS.maxWidth) : { dataUrl: originalDataUrl, ocrDataUrl: '', ocr: null });
        if (browserScan && (!comp.isConnected || window.Cinter.gCurrentWorkspaceName !== 'Identifire')) return;
        const previewDataUrl = originalDataUrl;
        const ocr = ocrPayload && ocrPayload.ocr ? ocrPayload.ocr : {};

        // single mode: also clear list state if this uploader happens to be list-based
        if (single && state && state.isList && state.listContainer) {
          state.listContainer.innerHTML = '';
          state.items = [];
          state.itemMap = new Map();
          updateSummary(state);
        }

        appendToComponent(comp, file, previewDataUrl, {
          originalDataUrl,
          ocrDataUrl: (ocrPayload && (ocrPayload.ocrDataUrl || ocrPayload.dataUrl)) || '',
          text: ocr.text || '',
          words: Array.isArray(ocr.words) ? ocr.words : [],
          lines: Array.isArray(ocr.lines) ? ocr.lines : [],
          paragraphs: Array.isArray(ocr.paragraphs) ? ocr.paragraphs : []
        });
        await notifyCinterFileImported(file, originalDataUrl, ocrPayload);

        // only keep/preview one file
        if (single) break;

      } catch (err) {
        console.error('[dropUploader][FATAL] file processing failed:', err);
      }
    }
  }



  function dispatchResult(target, detail) {
    target.dispatchEvent(new CustomEvent('dropuploader:result', {
      detail,
      bubbles: true,
      composed: true
    }));
  }

  function dispatchLoadRequest(state, item, trigger) {
    if (!state?.component || !item) return;
    const detail = {
      component: state.component,
      componentName: state.componentName,
      itemId: item.id,
      dataUrl: item.dataUrl,
      originalDataUrl: item.originalDataUrl || item.dataUrl,
      ocrDataUrl: item.ocrDataUrl || '',
      text: item.text || '',
      words: item.words || [],
      lines: item.lines || [],
      paragraphs: item.paragraphs || [],
      file: item.file,
      item,
      trigger,
    };
    console.debug('dropUploader: dispatching load-card', detail);
    state.component.dispatchEvent(new CustomEvent('dropuploader:load-card', {
      detail,
      bubbles: true,
      composed: true,
    }));
  }
  function clearComponent(state) {
    if (!state) return;

    // Clear data structures
    state.items = [];
    if (state.itemMap) state.itemMap.clear();

    // Clear DOM
    if (state.isList && state.listContainer) {
      state.listContainer.innerHTML = '';
    } else if (state.resultWrapper) {
      state.resultWrapper.innerHTML = '';
      state.resultWrapper.style.display = 'none';
    }

    updateSummary(state);
  }

  function ensureComponentState(comp) {
    if (!comp) return null;
    if (componentState.has(comp)) return componentState.get(comp);
    const single = isSingleMode(comp);


    const componentName = comp.getAttribute('data-dropUploader-name') || '';
    const listContainer = comp.querySelector(OPTIONS.selectors.resultList);
    const templateEl = listContainer ? listContainer.querySelector(OPTIONS.selectors.resultTemplate) : null;
    let template = null;
    if (templateEl) {
      template = templateEl.cloneNode(true);
      templateEl.remove();
    }

    const state = {
      items: [],
      itemMap: new Map(),
      listContainer: listContainer || null,
      template,
      countEl: comp.querySelector(OPTIONS.selectors.count),
      totalEl: comp.querySelector(OPTIONS.selectors.total),
      resultWrapper: listContainer ? null : comp.querySelector(OPTIONS.selectors.resultWrapper),
      isList: !!(listContainer && template),
      component: comp,
      componentName,
      single,
    };

    if (state.countEl) state.countEl.textContent = '0';
    if (state.totalEl) state.totalEl.textContent = formatCurrency(0);

    if (state.isList) {
      const actionHandler = (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const action = target.closest(OPTIONS.selectors.actionButton);
        if (!action) return;
        const row = action.closest('[data-drop-uploader-item]');
        if (!row) return;
        const itemId = row.getAttribute('data-drop-uploader-item-id') || row.dataset.dropUploaderItemId;
        if (!itemId) return;
        let item = state.itemMap.get(itemId);
        if (!item && Array.isArray(state.items)) {
          item = state.items.find((entry) => entry && entry.id === itemId);
        }
        if (!item) {
          const fallbackDataUrl = row.getAttribute('data-drop-uploader-dataurl');
          if (!fallbackDataUrl) return;
          item = {
            id: itemId,
            dataUrl: fallbackDataUrl,
            file: null,
            element: row,
            name: row.querySelector(OPTIONS.selectors.resultName)?.textContent?.trim() || '',
            price: Number(row.dataset.dropUploaderValue) || 0,
          };
        }
        event.preventDefault();
        dispatchLoadRequest(state, item, action);
      };
      comp.addEventListener('click', actionHandler);
      state.actionHandler = actionHandler;
    }

    componentState.set(comp, state);
    return state;
  }

  function formatCurrency(amount) {
    const value = Number.isFinite(amount) ? amount : 0;
    try {
      return currencyFormatter.format(value);
    } catch (err) {
      // Fallback if Intl fails for any reason
      return `$${value.toFixed(2)}`;
    }
  }

  function updateSummary(state) {
    if (!state) return;
    if (state.countEl) {
      state.countEl.textContent = String(state.items.length);
    }
    if (state.totalEl) {
      const total = state.items.reduce((sum, item) => {
        const price = Number.isFinite(item.price) ? item.price : 0;
        return sum + price;
      }, 0);
      state.totalEl.textContent = formatCurrency(total);
    }
  }

  function isSingleMode(comp) {
    if (!comp) return false;
    const v = comp.getAttribute('data-dropUploader-single');
    return v === '' || v === 'true' || v === '1';
  }
  function createListItem(comp, state, file, dataUrl, extra = {}) {
    if (!state?.template || !state.listContainer) return null;
    const row = state.template.cloneNode(true);
    row.removeAttribute('data-dropUploader-resultTemplate');

    const id = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : `du-item-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    row.dataset.dropUploaderItemId = id;
    row.dataset.dropUploaderItem = 'true';

    const imageWrapper = row.querySelector(OPTIONS.selectors.resultWrapper);
    if (imageWrapper) {
      imageWrapper.innerHTML = '';
      const img = document.createElement('img');
      img.src = dataUrl;
      img.alt = file?.name || 'Uploaded image';
      imageWrapper.appendChild(img);
    }


    const nameEl = row.querySelector(OPTIONS.selectors.resultName);
    const itemName = getFileDisplayName(file);
    if (nameEl) {
      nameEl.textContent = itemName;
      nameEl.title = file?.name || itemName;
    }

    const valueEl = row.querySelector(OPTIONS.selectors.resultValue);
    const resolvePrice = () => {
      const userDefined = typeof OPTIONS.defaultPrice === 'number' ? OPTIONS.defaultPrice : null;
      if (Number.isFinite(userDefined)) return userDefined;
      return DEFAULT_ITEM_PRICE;
    };

    const itemPrice = comp.closest('#identifire-panel-1') && window.Cinter?.IsHostedBrowser?.() ? 0 : resolvePrice();
    if (valueEl) {
      const unpriced = comp.closest('#identifire-panel-1') && window.Cinter?.IsHostedBrowser?.();
      valueEl.textContent = unpriced ? '' : formatCurrency(itemPrice);
      valueEl.title = unpriced ? '' : `Estimated value ${formatCurrency(itemPrice)}`;
    }

    const item = {
      id,
      name: itemName,
      price: itemPrice,
      element: row,
      file,
      valueEl,
      dataUrl,
      originalDataUrl: extra.originalDataUrl || dataUrl,
      ocrDataUrl: extra.ocrDataUrl || '',
      text: extra.text || '',
      words: extra.words || [],
      lines: extra.lines || [],
      paragraphs: extra.paragraphs || [],
    };
    row.dataset.dropUploaderValue = String(itemPrice);
    row.setAttribute('data-drop-uploader-item-id', id);
    row.setAttribute('data-drop-uploader-item', 'true');
    row.setAttribute('data-drop-uploader-dataurl', dataUrl);

    return item;
  }

  function getFileDisplayName(file) {
    if (!file?.name) return 'Untitled Card';
    const idx = file.name.lastIndexOf('.');
    const base = idx > 0 ? file.name.slice(0, idx) : file.name;
    return base || 'Untitled Card';
  }


  // ---------- Attach listeners ----------
  async function attachDropArea(area) {
    if (!area || attachedAreas.has(area)) return;
    attachedAreas.add(area);

    const addHover = () => area.classList.add(OPTIONS.hoverClass);
    const removeHover = () => area.classList.remove(OPTIONS.hoverClass);

    area.addEventListener('dragover', (e) => {
      e.preventDefault(); // required to allow drop
      addHover();
    });
    area.addEventListener('dragenter', (e) => {
      e.preventDefault();
      addHover();
    });
    area.addEventListener('dragleave', removeHover);
    area.addEventListener('drop', async (e) => {
      e.preventDefault();
      removeHover();
      const dt = e.dataTransfer;
      if (dt && dt.files && dt.files.length) {
        const comp = area.closest('[data-dropUploader]');
        ensureComponentState(comp);
        await handleFiles(dt.files, comp);
        // await ocrFiles(dt.files);
      }
    });
  }
  function normalizeOCRResult(result, sourceLabel) {
    const data = result && result.data ? result.data : (result || {});
    const text = typeof data.text === 'string' ? data.text : '';
    const words = Array.isArray(data.words) ? data.words : [];
    const lines = Array.isArray(data.lines) ? data.lines : [];
    const paragraphs = Array.isArray(data.paragraphs) ? data.paragraphs : [];
    return { text, words, lines, paragraphs, sourceLabel: sourceLabel || 'unknown' };
  }

  function hasUsableOCR(result) {
    if (!result) return false;
    if (String(result.text || '').replace(/\s+/g, '').length >= 3) return true;
    if (Array.isArray(result.words) && result.words.length) return true;
    if (Array.isArray(result.lines) && result.lines.length) return true;
    return false;
  }

  async function performOCR(file_info, file, sourceLabel) {
    sourceLabel = sourceLabel || 'unknown';
    if (typeof Tesseract === 'undefined' || !Tesseract || typeof Tesseract.createWorker !== 'function') {
      console.warn('[DropUploader.OCR] unavailable', { source: sourceLabel, reason: 'Tesseract.createWorker missing' });
      return null;
    }
    let worker = null;
    try {
      const fileName = file_info && file_info.name ? file_info.name : '';
      const inputKind = typeof file === 'string' ? 'data-url' : (file && file.constructor && file.constructor.name ? file.constructor.name : typeof file);
      console.log('[DropUploader.OCR] start', { source: sourceLabel, file: fileName, inputKind });
      worker = await Tesseract.createWorker('eng', 1, {
        logger: (m) => {
          if (m && (m.status === 'recognizing text' || m.status === 'loading tesseract core' || m.status === 'initializing api')) {
            console.debug('[DropUploader.OCR]', sourceLabel, m);
          }
        }
      });
      const recognized = await worker.recognize(file);
      const ocrResult = normalizeOCRResult(recognized, sourceLabel);
      console.log('[DropUploader.OCR] done', {
        source: sourceLabel,
        file: fileName,
        textLength: ocrResult.text.length,
        textSample: ocrResult.text.slice(0, 160),
        words: ocrResult.words.length,
        lines: ocrResult.lines.length,
        paragraphs: ocrResult.paragraphs.length
      });

      dispatchResult(document, {
        ocr: true,
        source: sourceLabel,
        text: ocrResult.text,
        words: ocrResult.words,
        lines: ocrResult.lines,
        paragraphs: ocrResult.paragraphs
      });

      return ocrResult;
    } catch (error) {
      console.warn('[DropUploader.OCR] failed', { source: sourceLabel, error: error && error.message ? error.message : String(error) });
      return null;
    } finally {
      try { if (worker && typeof worker.terminate === 'function') await worker.terminate(); } catch (_) { }
    }
  }
  async function attachFileInput(input) {
    if (!input || attachedInputs.has(input)) return;
    attachedInputs.add(input);

    const comp = input.closest('[data-dropUploader]');
    if (isSingleMode(comp)) {
      input.removeAttribute('multiple');
    }

    input.addEventListener('change', async (e) => {
      try {
        if (e.target.files && e.target.files.length) {
          ensureComponentState(comp);
          await handleFiles(e.target.files, comp);
          // await ocrFiles(e.target.files);
        }
      } finally {
        //critical so selecting the same file again still triggers change
        e.target.value = '';
      }
    });

  }

  function scan(root = document) {
    root.querySelectorAll(OPTIONS.selectors.dropArea).forEach(attachDropArea);
    root.querySelectorAll(OPTIONS.selectors.fileInput).forEach(attachFileInput);
    root.querySelectorAll(OPTIONS.selectors.component).forEach(ensureComponentState);
  }

  // Prevent browser from navigating away when user drops outside the area
  function installGlobalGuards() {
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      // If not dropping on a valid drop area, prevent default to avoid file-open navigation
      if (!e.target.closest || !e.target.closest(OPTIONS.selectors.dropArea)) {
        e.preventDefault();
      }
    });
  }

  function startObserver() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList' && (m.addedNodes && m.addedNodes.length)) {
          m.addedNodes.forEach((node) => {
            if (node.nodeType !== 1) return; // ELEMENT_NODE
            // If the added node itself is a target, attach
            if (node.matches && (node.matches(OPTIONS.selectors.dropArea) || node.matches(OPTIONS.selectors.fileInput))) {
              scan(node.parentNode || document);
            }
            // Otherwise, scan its subtree
            scan(node);
          });
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function stopObserver() {
    if (observer) observer.disconnect();
    observer = null;
  }

  // ---------- Public API ----------
  function init(cinter, callback) {
    gCinter = cinter
    OPTIONS = { ...DEFAULTS, ...(cinter || {}) };
    ocrCallback = typeof callback === 'function' ? callback : null;
    installGlobalGuards();
    scan(document);
    startObserver();
  }

  function attach(targetOrSelector) {
    if (typeof targetOrSelector === 'string') {
      document.querySelectorAll(targetOrSelector).forEach(el => {
        if (el.matches(OPTIONS.selectors.dropArea)) attachDropArea(el);
        if (el.matches(OPTIONS.selectors.fileInput)) attachFileInput(el);
      });
    } else if (targetOrSelector && targetOrSelector.nodeType === 1) {
      // Element
      if (targetOrSelector.matches(OPTIONS.selectors.dropArea)) attachDropArea(targetOrSelector);
      if (targetOrSelector.matches(OPTIONS.selectors.fileInput)) attachFileInput(targetOrSelector);
      // Also scan its subtree
      scan(targetOrSelector);
    }
  }

  function destroy() {
    stopObserver();
    ocrCallback = null;
    // (Listeners are left attached; WeakSets allow GC when nodes are removed)
  }


  async function addNativeImport(import_info) {
    const comp = document.querySelector(OPTIONS.selectors.component);
    if (!comp) {
      console.warn("DropUploader.addNativeImport: component not found");
      return null;
    }

    const state = ensureComponentState(comp);

    const scansPath = import_info.scansPath || import_info.path || "";
    const name = import_info.name || (scansPath ? scansPath.split('/').pop() : "scan.png");
    const url = import_info.url || ("http://127.0.0.1:20380/user?" + encodeURIComponent(scansPath));

    // fetch -> dataUrl
    const dataUrl = await fetch(url)
      .then(r => r.blob())
      .then(b => new Promise(res => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.readAsDataURL(b);
      }));

    // Create a “fake file” object for naming (createListItem/getFileDisplayName uses .name)
    const fakeFile = { name, type: "image/png" };

    // Render into UI using the same internal path
    if (state && state.isList && state.listContainer && state.template) {
      const item = createListItem(comp, state, fakeFile, dataUrl);
      if (item) {
        state.listContainer.appendChild(item.element);
        state.items.push(item);
        state.itemMap.set(item.id, item);
        updateSummary(state);
      }
    } else {
      appendToComponent(comp, fakeFile, dataUrl);
    }

    // Dispatch result event like normal (optional, but keeps your pipeline)
    dispatchResult(comp, {
      name: comp.getAttribute('data-dropUploader-name') || 'dropUploader',
      dataUrl,
      fileName: name,
      component: comp,
      scansPath,
      url,
      native: true
    });

    return { name, scansPath, url, dataUrl };
  }
  // --- Public helper: push a dataUrl into the UI (like a dropped file) ---
  async function setFromDataUrl(dataUrl, opts = {}) {
    const {
      component = null,          // HTMLElement or selector string, optional
      name = "image.png",        // shown filename
      mime = "image/png",        // used for fakeFile.type
      replace = true,            // in single-mode, replace previous
      dispatch = true,           // dispatch dropuploader:result
    } = opts;

    // resolve component
    let comp = null;
    if (typeof component === "string") comp = document.querySelector(component);
    else if (component && component.nodeType === 1) comp = component;
    else comp = document.querySelector(OPTIONS.selectors.component);

    if (!comp) {
      console.warn("DropUploader.setFromDataUrl: component not found");
      return null;
    }

    const state = ensureComponentState(comp);

    // If single uploader, replacing means clear first (appendToComponent already clears in single-mode,
    // but we also clear list-mode state if needed).
    if (replace && state?.single) {
      clearComponent(state);
    }

    // "fake file" for naming + alt text (matches what you do in addNativeImport)
    const fakeFile = { name, type: mime };

    // LIST MODE: add a row
    if (state && state.isList && state.listContainer && state.template) {
      const item = createListItem(comp, state, fakeFile, dataUrl);
      if (item) {
        state.listContainer.appendChild(item.element);
        state.items.push(item);
        state.itemMap.set(item.id, item);
        updateSummary(state);

        if (dispatch) {
          dispatchResult(comp, {
            name: comp.getAttribute("data-dropUploader-name") || "dropUploader",
            dataUrl,
            fileName: name,
            component: comp,
            item,
            fromDataUrl: true,
          });
        }
        return { component: comp, dataUrl, fileName: name, item };
      }
      return null;
    }

    // SINGLE/WRAPPER MODE: replace preview image
    appendToComponent(comp, fakeFile, dataUrl);

    if (dispatch) {
      dispatchResult(comp, {
        name: comp.getAttribute("data-dropUploader-name") || "dropUploader",
        dataUrl,
        fileName: name,
        component: comp,
        fromDataUrl: true,
      });
    }

    return { component: comp, dataUrl, fileName: name };
  }
  // Expose
  parent.window.DropUploader = { init, attach, destroy, addNativeImport, clear, setFromDataUrl, version: '1.1.1-identifire-ocr-original-first' };


  // // Auto-init (safe if loaded before/after content; observer handles later insertions)
  // if (document.readyState === 'loading') {
  //   document.addEventListener('DOMContentLoaded', () => init());
  // } else {
  //   init();
  // }
})();
