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


def test_registered_svg_artwork_and_metadata_reach_jpeg():
    source = '''<svg xmlns="http://www.w3.org/2000/svg" xmlns:i="http://www.inkscape.org/namespaces/inkscape" width="40" height="30">
    <rect width="40" height="30" fill="white"/>
    <g i:label="Artwork (artwork)"><image x="0" y="0" width="20" height="20"/></g>
    <g i:label="Card Title (text)"><text x="20" y="28">Old</text></g></svg>'''
    run_browser(source, """
        const url = "template-card://AICTRL-Full-Silver";
        const backend = {GetRegisteredTemplateSourceBundle: () => ({templateName: "AICTRL-Full-Silver", cacheKey: url, svgSource: source, template: {cinterui: {panel: {sections: []}}}})};
        compositor.gCinter = backend;
        const art = document.createElement("canvas"); art.width = art.height = 20;
        const ctx = art.getContext("2d"); ctx.fillStyle = "#00ff00"; ctx.fillRect(0, 0, 20, 20);
        const image = new Image(); image.src = art.toDataURL(); await image.decode();
        await new Promise(resolve => compositor.DownloadTemplate(backend, url, null, resolve));
        compositor.DrawImageToTexture = (scene, index, decoded) => {
            const canvas = document.createElement("canvas"); canvas.width = 40; canvas.height = 30;
            canvas.getContext("2d").drawImage(decoded, 0, 0); compositor.compositingCanvas = canvas;
        };
        await compositor.DrawCardToTexture({}, 0, url, image, {metadata: {card_title: "Updated"}});
        const svg = await (await compositor.GetComposite("image/svg+xml")).text();
        check(svg.includes("Updated") && svg.includes("data:image/png;base64,"), "authored text and image bound");
        const jpeg = await compositor.GetComposite("image/jpeg", 0.95);
        const bitmap = await createImageBitmap(jpeg); const output = document.createElement("canvas");
        output.width = bitmap.width; output.height = bitmap.height;
        const out = output.getContext("2d"); out.drawImage(bitmap, 0, 0);
        const px = out.getImageData(8, 8, 1, 1).data;
        check(px[1] > 220 && px[0] < 35 && px[2] < 35, "actual artwork pixels in saved JPEG");
    """)


def test_conversation_transcript_serialization():
    browser = shutil.which('chromium') or shutil.which('chromium-browser')
    if not browser:
        pytest.skip('Chromium is required')
    playwright = pytest.importorskip('playwright.sync_api')
    with playwright.sync_playwright() as runtime:
        chromium = runtime.chromium.launch(executable_path=browser)
        try:
            page = chromium.new_page()
            page.add_script_tag(path=str(WEBAPP / 'static/Code/Workspaces/Cinter/Cinter.js'))
            data = page.evaluate("""() => {
                const c = new CinterWorkspace();
                c.currentConvType = 'CONV-CINTER';
                c.messages = [{role:'user', html:'<p>Hello</p>', ts:1000},
                              {role:'assistant', html:'<p>Hi</p>', ts:2000, answer_kind:'llm'}];
                return c.GetConversationMessagesForPayload();
            }""")
            assert [item['text'] for item in data] == ['Hello', 'Hi']
            assert all(item['conv_type'] == 'CONV-CINTER' for item in data)
            assert data[1]['answer_kind'] == 'llm' and data[1]['answer_label'] == 'LLM'
        finally:
            chromium.close()


def test_upright_export_independent_of_texture_orientation():
    source = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="60"><rect width="40" height="30" fill="red"/><rect y="30" width="40" height="30" fill="blue"/></svg>'
    run_browser(source, """
        window.BABYLON = {
            DynamicTexture: function(name, canvas) {
                this.getContext = () => canvas.getContext("2d");
                this.getSize = () => ({width:canvas.width,height:canvas.height});
                this.update = () => {};
            },
            Texture: {TRILINEAR_SAMPLINGMODE:1, CLAMP_ADDRESSMODE:1}, Engine:{TEXTUREFORMAT_RGBA:1}
        };
        const scene = {materials:[{}]};
        compositor.initialize("orientation");
        async function verifyExport(label) {
            const texture = compositor.compositingCanvas.getContext("2d");
            check(texture.getImageData(10,10,1,1).data[2] === 255, label + " texture top remains blue");
            const bitmap = await createImageBitmap(await compositor.GetComposite("image/jpeg", 0.95));
            const face = document.createElement("canvas"); face.width = bitmap.width; face.height = bitmap.height;
            const pixels = face.getContext("2d"); pixels.drawImage(bitmap, 0, 0);
            const top = pixels.getImageData(10,10,1,1).data;
            const bottom = pixels.getImageData(10,50,1,1).data;
            check(top[0] > 230 && top[2] < 25 && bottom[2] > 230 && bottom[0] < 25, label + " upright JPEG");
            check(texture.getImageData(10,10,1,1).data[2] === 255, label + " export did not mutate texture");
        }
        const ctx = compositor.BeginComposite(scene, 0, 40, 60);
        ctx.fillStyle = "red"; ctx.fillRect(0,0,40,30);
        ctx.fillStyle = "blue"; ctx.fillRect(0,30,40,30);
        compositor.EndComposite(ctx); compositor.UpdateTexture(0);
        await verifyExport("legacy");
        const url = "template-card://Orientation";
        const backend = {GetRegisteredTemplateSourceBundle: () => ({templateName:"Orientation",cacheKey:url,svgSource:source,template:{cinterui:{panel:{sections:[]}}}})};
        compositor.gCinter = backend;
        await new Promise(resolve => compositor.DownloadTemplate(backend,url,null,resolve));
        await compositor.DrawCardToTexture(scene,0,url,null,{});
        await verifyExport("SVG");
    """)
