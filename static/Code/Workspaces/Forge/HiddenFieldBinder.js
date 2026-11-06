// Mirror visible controls into hidden fields (prompt form)
(function mirrorToHidden() {
const $ = (sel) => document.querySelector(sel);
const set = (sel, v) => { const el = $(sel); if (el) el.value = v ?? ''; };

// Helper to bind one source control to a function that sets hidden(s)
function bind(srcSel, syncFn) {
const src = $(srcSel);
if (!src) return;
const sync = () => { try { syncFn(src); } catch(_){} };
src.addEventListener('input', sync);
src.addEventListener('change', sync);
sync(); // initial fill
}

// Source Image
bind('#source-strength-input', (el) => {
set('#source-image-strength', el.value);
});
// Optionally set ID/URI when your uploader knows them:
// set('#source-image-id', theId); set('#source-image-uri', theUri);

// Model
bind('#model-select', (el) => {
const o = el.selectedOptions && el.selectedOptions[0];
if (!o) return;
set('#model-id', o.value);
set('#model-name', o.dataset.name);
set('#model-desc', o.dataset.desc);
set('#model-size', o.dataset.size);
set('#model-tested', o.dataset.tested);
set('#model-available', o.dataset.available);
set('#model-updatable', o.dataset.updatable);
set('#model-bucket', o.dataset.bucket);
});

// Style
bind('#style-select', (el) => {
set('#style-name', el.value);
});
bind('#style-descriptor', (el) => {
set('#style-description', el.value);
});

// Avoid
bind('#avoid-text-input', (el) => {
set('#avoid-text', el.value);
});

// Settings
bind('#seed-input', (el) => { set('#seed-value', el.value); });
bind('#seed-randomize', (el) => { set('#seed-randomize-hidden', el.value); });
bind('#steps-range', (el) => { set('#steps-amount', el.value); });
bind('#match-range', (el) => { set('#match-amount', el.value); });

// Properties
bind('#text-label-input', (el) => { set('#properties-text', el.value); });
bind('#range-label-input', (el) => { set('#properties-range', el.value); });
bind('#number-label-input',(el) => { set('#properties-number', el.value); });

// Prompt
bind('#prompt-textarea-input', (el) => { set('#prompt-text', el.value); });

// ControlNet image
bind('#cn-strength-input', (el) => { set('#controlnet-image-strength', el.value); });
// Optionally set controlnet image id/uri when available:
// set('#controlnet-image-id', theId); set('#controlnet-image-uri', theUri);

// ControlNet module
bind('#controlnet-select', (el) => {
const o = el.selectedOptions && el.selectedOptions[0];
if (!o) return;
set('#controlnet-id', o.value);
set('#controlnet-name', o.dataset.name);
set('#controlnet-desc', o.dataset.desc);
set('#controlnet-size', o.dataset.size);
set('#controlnet-tested', o.dataset.tested);
set('#controlnet-available', o.dataset.available);
set('#controlnet-updatable', o.dataset.updatable);
set('#controlnet-bucket', o.dataset.bucket);
});

// Canny
bind('#canny-number-input', (el) => { set('#canny-number', el.value); });
bind('#canny-range-input', (el) => { set('#canny-amount', el.value); });

// Depth
bind('#depth-range', (el) => { set('#depth-amount', el.value); });

// Options
bind('#option-a-input', (el) => { set('#options-a-text', el.value); });
bind('#option-b-input', (el) => { set('#options-b-range', el.value); });
bind('#option-c-input', (el) => { set('#options-c-number', el.value); });
})();
