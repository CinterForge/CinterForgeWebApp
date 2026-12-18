"""Exercise the existing browser compositor against the live SVG DOM."""
from pathlib import Path
import shutil

import pytest


WEBAPP = Path(__file__).resolve().parents[1]
COMPOSITOR = WEBAPP / 'static/Code/Cinter/Render/CinterCompositor.js'


def run_browser(source, checks):
    browser = shutil.which('chromium') or shutil.which('chromium-browser')
    if not browser:
        pytest.skip('Chromium is required for the SVG DOM test')
    playwright = pytest.importorskip('playwright.sync_api')
    with playwright.sync_playwright() as runtime:
        chromium = runtime.chromium.launch(executable_path=browser)
        try:
            page = chromium.new_page()
            page.add_script_tag(path=str(COMPOSITOR))
            page.evaluate(
                'async (source) => { const compositor = new CinterCompositor({}); '
                'function check(condition, message) { if (!condition) throw new Error(message); }'
                + checks + '}', source,
            )
        finally:
            chromium.close()


def test_svg_composition():
    source = '''<svg xmlns="http://www.w3.org/2000/svg"
      xmlns:i="http://www.inkscape.org/namespaces/inkscape"
      xmlns:cf="http://www.cfvector.org/namespaces/cfvector" width="100" height="100">
      <g i:label="Views"><g i:label="Front"><g i:label="Prompt (textarea)">
      <text x="10" y="20"><tspan x="10" dy="0">Old</tspan><tspan x="10" dy="12">Old</tspan></text>
      </g><g i:label="Model (select:models)"><text>Picker</text></g>
      <g i:label="Cover (artwork)"><image width="50" height="40"/></g></g>
      <g i:label="Back"><text>Back only</text></g></g>
      <g i:label="Shared"><g cf:binding='{"key":"title","kind":"text","bind":"meta.card_title"}'>
      <text>Default</text></g></g></svg>'''
    run_browser(source, '''
        const uri = "data:image/png;base64,AA==";
        const root = compositor.ComposeSVG(source, {
            metadata: {card_title: "A & <B>", prompt: "One\\nTwo"}, artwork: {cover: uri}
        });
        check(root.querySelector("text").textContent === "OneTwo", "textarea values");
        check(root.querySelectorAll("tspan")[1].getAttribute("dy") === "12", "line geometry");
        check(root.textContent.includes("A & <B>"), "explicit metadata path");
        check(!root.textContent.includes("Back only"), "inactive view removed");
        check(root.querySelector("[display=none]").textContent === "Picker", "picker hidden");
        check(root.querySelector("image").getAttributeNS("http://www.w3.org/1999/xlink", "href") === uri, "artwork binding");
        compositor.svgComposite = root;
        check(compositor.GetSVGComposite().type === "image/svg+xml", "SVG export");
        check(compositor.ComposeSVG(source, {}, "Back").textContent.includes("Default"), "fresh shared values");
        for (const action of [() => compositor.ComposeSVG(source, {}, "Unknown"),
                              () => compositor.ComposeSVG(source, {metadata: {prompt: "a\\nb\\nc"}}),
                              () => compositor.ComposeSVG("<broken>")]) {
            let failed = false;
            try { action(); } catch (error) { failed = true; }
            check(failed, "invalid input rejected");
        }
    ''')


def test_current_story_template():
    templates = WEBAPP.parent / 'Builds/Templates/SVG/IDE'
    matches = list(templates.rglob('PACK-STORY-Welcome-To-The-Lobby.svg'))
    if not matches:
        pytest.skip('Current authored Lobby SVG is not mounted')
    assert len(matches) == 1
    run_browser(matches[0].read_text(encoding='utf-8'), '''
        const root = compositor.ComposeSVG(source, {metadata: {title: "Let's All Go to the Lobby"}});
        const ns = "http://www.inkscape.org/namespaces/inkscape";
        const groups = Array.from(root.querySelectorAll("g"));
        const title = groups.find(group => group.getAttributeNS(ns, "label") === "Title (text)");
        check(title.querySelector("text").textContent === "Let's All Go to the Lobby", "actual title changed");
        check(!groups.some(group => group.getAttributeNS(ns, "label") === "Back"), "actual back removed");
        check(groups.some(group => group.getAttributeNS(ns, "label") === "Shared"), "actual shared retained");
    ''')


def test_svg_loader_and_texture_boundary():
    source = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="red"/></svg>'
    run_browser(source, """
        const url = "http://localhost/card.svg";
        const backend = {DownloadItem: (a, b, type, callback) => callback(source)};
        compositor.gCinter = backend;
        await new Promise(resolve => compositor.DownloadTemplate(backend, url, null, resolve));
        check(backend.templateCache[url].svgSource === source, "SVG cached without JSON");
        // The browser decodes the SVG; only the GPU upload is replaced for this test.
        compositor.DrawImageToTexture = (scene, index, image) => {
            check(index === 2 && image.naturalWidth === 12 && image.naturalHeight === 8, "decoded SVG dimensions");
            compositor.compositingCanvas = document.createElement("canvas");
            compositor.compositingCanvas.width = 12;
            compositor.compositingCanvas.height = 8;
            compositor.compositingCanvas.getContext("2d").drawImage(image, 0, 0);
        };
        await compositor.DrawCardToTexture({}, 2, url, null, {});
        const blob = await compositor.GetComposite("image/svg+xml");
        check(blob.type === "image/svg+xml" && (await blob.text()).includes("rect"), "native SVG export");
        check(compositor.compositingCanvas.getContext("2d").getImageData(1, 1, 1, 1).data[0] === 255, "decoded artwork pixels");
    """)


def test_registered_svg_bundle_renders_and_refreshes_without_json():
    source = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="red"/></svg>'
    run_browser(source, """
        const url = "template-card://AICTRL-Full-Gold";
        let bundle = {templateName: "AICTRL-Full-Gold", cacheKey: url,
            svgSource: source, template: {cinterui: {panel: {sections: []}}}};
        const backend = {GetRegisteredTemplateSourceBundle: key => key === url ? bundle : null,
            DownloadItem: () => {throw Error("unexpected remote template request");}};
        compositor.gCinter = backend;
        let pixel;
        compositor.DrawImageToTexture = (scene, index, image) => {
            const canvas = document.createElement("canvas"); canvas.width = 12; canvas.height = 8;
            const ctx = canvas.getContext("2d"); ctx.drawImage(image, 0, 0);
            pixel = Array.from(ctx.getImageData(1, 1, 1, 1).data);
        };
        await new Promise(resolve => compositor.DownloadTemplate(backend, url, null, resolve));
        check(backend.templateCache[url].svgSource === source, "registered SVG cached");
        await compositor.DrawCardToTexture({}, 0, url, null, {});
        check(pixel[0] === 255 && pixel[2] === 0, "registered SVG rendered");
        bundle = {...bundle, svgSource: source.replace("red", "blue")};
        await new Promise(resolve => compositor.DownloadTemplate(backend, bundle, null, resolve));
        await compositor.DrawCardToTexture({}, 0, url, null, {});
        check(pixel[0] === 0 && pixel[2] === 255, "edited SVG rendered without stale cache");
    """)


def test_zoomify_navigator_requires_no_canvas_readback():
    vendor = (WEBAPP / 'static/Code/Libs/Zoomify/ZoomifyImageViewerEnterprise-src.js').read_text()
    start = vendor.index('this.createUnconvertedImageThumbnail = function (image) {')
    end = vendor.index('\n\t}', start) + len('\n\t}')
    run_browser(vendor[start:end], """
        const unconvertedImage = new Image();
        unconvertedImage.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150"><rect width="300" height="150" fill="red"/></svg>');
        await unconvertedImage.decode();
        // Simulate a browser that denies canvas readback, without disabling
        // its security policy or changing the actual image decoder.
        HTMLCanvasElement.prototype.toDataURL = () => {throw new DOMException('Origin restricted', 'SecurityError');};
        const Z = {useCanvas: true};
        const navigator = {};
        new Function('Z', 'unconvertedImage', source).call(navigator, Z, unconvertedImage);
        const thumbnail = navigator.createUnconvertedImageThumbnail();
        document.body.appendChild(thumbnail);
        await thumbnail.decode();
        check(thumbnail.width === 150 && thumbnail.height === 75, 'navigator dimensions');
        check(thumbnail.src === unconvertedImage.src && unconvertedImage.width === 300, 'original image retained');
    """)
