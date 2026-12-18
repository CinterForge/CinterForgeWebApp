"""Exercise Forge's SVG-only template package entry point in Chromium."""
from pathlib import Path
import shutil

import pytest

WEBAPP = Path(__file__).resolve().parents[1]


def test_forge_svg_template_package():
    browser = shutil.which('chromium') or shutil.which('chromium-browser')
    if not browser:
        pytest.skip('Chromium is required')
    playwright = pytest.importorskip('playwright.sync_api')
    with playwright.sync_playwright() as runtime:
        chromium = runtime.chromium.launch(executable_path=browser)
        try:
            page = chromium.new_page()
            for name in ('Cinter/Document/CinterCardIO.js', 'Cinter/Render/CinterCompositor.js',
                         'Workspaces/Forge/Forge.js'):
                page.add_script_tag(path=str(WEBAPP / 'static/Code' / name))
            page.evaluate('''async () => {
                const name = 'PACK-STORY-Test';
                const svg = `<svg xmlns="http://www.w3.org/2000/svg"
                    xmlns:cf="http://www.cfvector.org/namespaces/cfvector">
                    <metadata><cf:cinterui>{"panel":{"sections":[{"title":"Identity","controls":[]}]}}</cf:cinterui></metadata>
                    <text>Original</text></svg>`;
                const io = new CinterCardIO({});
                const forge = new ForgeWorkspace();
                function check(ok, message) { if (!ok) throw new Error(message); }
                function asset(path, mime, text) {
                    return {path, mime, dataUrl: 'data:' + mime + ';base64,' + btoa(text)};
                }
                function card(assets) { return {extra_json_blobs: {asset_list: assets}}; }
                const svgAsset = asset(name + '.svg', 'image/svg+xml', svg);
                const jsonAsset = asset(name + '.json', 'application/json', '{"layers":[]}');
                const bundle = io.GetSVGTemplateBundle(card([svgAsset, jsonAsset]), name);
                check(bundle.svgSource === svg, 'embedded SVG is authoritative');
                const savedAsset = asset('template/' + name + '.svg', 'image/svg+xml', svg);
                check(io.GetSVGTemplateBundle(card([savedAsset]), name).svgSource === svg, 'saved portable Card SVG resolves');
                let duplicateRejected = false;
                try { io.GetSVGTemplateBundle(card([svgAsset, savedAsset]), name); }
                catch (error) { duplicateRejected = true; }
                check(duplicateRejected, 'ambiguous installed and portable SVG rejected');
                check(forge.getTemplateDefinitionFromBundle(name, bundle).cinterui.panel.sections[0].title === 'Identity', 'panel from SVG');
                const compositor = new CinterCompositor({});
                check(compositor.ResolveTemplateSource(bundle).svgSource === svg, 'bundle accepted directly by compositor');
                for (const assets of [[jsonAsset], [svgAsset, svgAsset],
                    [asset(name + '.svg', 'image/svg+xml', '<broken>')],
                    [asset(name + '.svg', 'application/json', svg)]]) {
                    let failed = false;
                    try { io.GetSVGTemplateBundle(card(assets), name); } catch (error) { failed = true; }
                    check(failed, 'invalid SVG package rejected');
                }
                const bare = io.GetSVGTemplateBundle(card([asset(name + '.svg', 'image/svg+xml',
                    '<svg xmlns="http://www.w3.org/2000/svg"/>'), jsonAsset]), name);
                let failed = false;
                try { forge.getTemplateDefinitionFromBundle(name, bare); } catch (error) {
                    failed = error.message.includes('missing embedded CinterUI panel');
                }
                check(failed, 'no JSON panel fallback');
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 16;
                const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
                forge.gCinter = {controlCardIO: io, GetCardIO: () => io, DownloadItem: (a,b,c,cb) => cb(jpeg)};
                forge.buildTemplateCardUrl = () => '/test.jpg';
                io.LoadCinterCardFromMemory = (img, blob, cb) => cb(card([svgAsset]));
                const loaded = await forge.loadTemplateCardBundle(name);
                check(loaded.svgSource === svg, 'actual Forge loader routes to SVG reader');
                io.LoadCinterCardFromMemory = (img, blob, cb) => cb(card([jsonAsset]));
                failed = false;
                try { await forge.loadTemplateCardBundle(name, true); } catch (error) {
                    failed = error.message.includes('Expected exactly one SVG template asset');
                }
                check(failed, 'Forge rejects JSON-only package');
            }''')
        finally:
            chromium.close()


def test_current_lobby_svg_package():
    source = list((WEBAPP.parent / 'Builds/Templates/SVG/IDE').rglob('PACK-STORY-Welcome-To-The-Lobby.svg'))
    if not source:
        pytest.skip('Current authored SVG library is not mounted')
    assert len(source) == 1
    browser = shutil.which('chromium') or shutil.which('chromium-browser')
    if not browser:
        pytest.skip('Chromium is required')
    playwright = pytest.importorskip('playwright.sync_api')
    import base64
    uri = 'data:image/svg+xml;base64,' + base64.b64encode(source[0].read_bytes()).decode('ascii')
    with playwright.sync_playwright() as runtime:
        chromium = runtime.chromium.launch(executable_path=browser)
        try:
            page = chromium.new_page()
            page.add_script_tag(path=str(WEBAPP / 'static/Code/Cinter/Document/CinterCardIO.js'))
            page.add_script_tag(path=str(WEBAPP / 'static/Code/Cinter/Render/CinterCompositor.js'))
            page.evaluate('''uri => {
                const name = 'PACK-STORY-Welcome-To-The-Lobby';
                const io = new CinterCardIO({});
                const bundle = io.GetSVGTemplateBundle({extra_json_blobs: {asset_list: [
                    {path: name + '.svg', mime: 'image/svg+xml', dataUrl: uri}
                ]}}, name);
                if (!bundle.template || !bundle.template.cinterui) throw new Error('Lobby SVG lacks embedded panel');
                const controls = bundle.template.cinterui.panel.sections.flatMap(section => section.controls);
                if (!controls.some(control => control.id === 'title' && control.type === 'text')) {
                    throw new Error('Actual Lobby title control missing');
                }
                if (!controls.some(control => control.id === 'prompt' && control.type === 'textarea')) {
                    throw new Error('Actual Lobby prompt control missing');
                }
                const root = new CinterCompositor({}).ComposeSVG(bundle.svgSource, {metadata: {title: 'Lobby test'}});
                if (!root.textContent.includes('Lobby test')) throw new Error('Actual Lobby SVG not composed');
            }''', uri)
        finally:
            chromium.close()
