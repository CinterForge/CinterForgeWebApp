#!/usr/bin/env python3
"""Embed Code-OSS and Voxel/Blockbench in the ONE Hugo WebApp.

Consume CodeOSS and Blockbench source-build outputs from Builds/InteractiveFiction,
never compiled artifacts checked into CinterForgeWebApp source. WebApp Setup
owns producer invocation. This Build phase verifies and embeds those outputs.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import os
import json
import re
from pathlib import Path, PurePosixPath
import shutil
import sys
import stat
import zipfile

VERSION = '2026'
BUNDLES = {
    'CodeOSS': ('CodeOSS', 'codeoss',
                'out/vs/code/browser/workbench/workbench.html', 'CinterForgeCode-Web-2026.zip'),
    'Blockbench': ('Blockbench', 'blockbench',
                   'index.html', 'CinterForgeVoxel-Web-2026.zip'),
}


# Existing template render implementations, not a browser Plugin installer.
IDENTIFIRE_RENDERERS = {
    'SOURCE-Timestamp': 'Assistants/Cinter Assistant/PluginCode/SOURCE-Timestamp.js',
    'UCREG-MAGIC': 'Assistants/Identifire/PluginCode/UCREG-SCRY.js',
    'UCREG-POKEMON': 'Assistants/Identifire/PluginCode/UCREG-PTCG.js',
    'UCREG-YUGIOH': 'Assistants/Identifire/PluginCode/UCREG-YGDB.js',
}


def identifire_renderer(repo: Path, name: str) -> Path:
    if name not in IDENTIFIRE_RENDERERS:
        raise ValueError('Unknown Identifire renderer')
    owner = (repo.parent / 'CinterForgePlugins').resolve()
    path = owner / IDENTIFIRE_RENDERERS[name]
    if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(owner):
        raise FileNotFoundError('Missing owner renderer: ' + name)
    return path


def bundle_identifire_renderers(repo: Path, destination: Path):
    sources = {name: identifire_renderer(repo, name) for name in IDENTIFIRE_RENDERERS}
    destination.mkdir(parents=True, exist_ok=True)
    for name, source in sources.items():
        shutil.copyfile(source, destination / (name + '.js'))


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def copy_source_build(source: Path, destination: Path, tool: str) -> dict:
    """Copy verified source-built assets; do not synthesize an empty demo."""
    required = (('out/vs/code/browser/workbench/workbench.html',
                 'out/vs/code/browser/workbench/workbench.css',
                 'out/vs/code/browser/workbench/workbench.js',
                 'out/nls.messages.js') if tool == 'CodeOSS'
                else ('index.html', 'dist/bundle.js'))
    missing = [name for name in required if not (source / name).is_file()]
    if missing:
        raise RuntimeError(f'{tool} source build is missing assets: {missing}; run ./Cinter setup web')
    if any(path.is_symlink() for path in source.rglob('*')):
        raise RuntimeError(f'{tool} source build contains symlinks; refusing to package')
    if destination.exists():
        shutil.rmtree(destination)
    shutil.copytree(source, destination, symlinks=False,
                    ignore=shutil.ignore_patterns('.DS_Store', '._*', '__MACOSX'))
    return {'files': sum(1 for p in destination.rglob('*') if p.is_file()),
            'source_root': str(source.relative_to(source.parents[2]))}


# The only stories allowed into a public Code/WebApp bundle are explicitly
# approved by an authored/reviewed manifest. Generated IF Projects alone are
# not proof of redistribution rights. In particular, Zork and Frobozz are not
# distribution inputs, even if a developer has local compiled copies.
_IF_SOURCE_EXTENSIONS = {'.ni', '.i7', '.inf', '.zil', '.txt'}
_IF_BINARY_EXTENSIONS = {'.z3', '.z4', '.z5', '.z6', '.z7', '.z8', '.zblorb', '.zlb'}
_IF_FORBIDDEN = re.compile(r'(?:zork|frobozz)', re.IGNORECASE)


def bundle_approved_if_games(builds: Path, destination: Path) -> dict:
    approvals = builds / 'InteractiveFiction/CodeDemo/approved_games.json'
    entries = []
    destination.mkdir(parents=True, exist_ok=True)
    if approvals.is_file():
        data = json.loads(approvals.read_text(encoding='utf-8'))
        if data.get('schema') != 'cinterforge.if.demo.approved.v1' or not isinstance(data.get('games'), list):
            raise RuntimeError(f'Invalid approved IF demo manifest: {approvals}')
        entries = data['games']
    if entries:
        server = str(Path(__file__).resolve().parents[2] / 'CinterForgeServer')
        if server not in sys.path:
            sys.path.insert(0, server)
        from cf.ifserver.data.project_paths import story_root
        projects = story_root()
    catalog = []
    for item in entries:
        if not isinstance(item, dict):
            raise RuntimeError('IF demo approval entry must be an object')
        story_id = str(item.get('story_id') or '')
        title = str(item.get('title') or '')
        license_name = str(item.get('license') or '').strip()
        if (not re.fullmatch(r'STORY-[A-Za-z0-9_-]+', story_id)
                or _IF_FORBIDDEN.search(story_id + ' ' + title)
                or item.get('redistribution_approved') is not True
                or not license_name):
            raise RuntimeError(f'IF demo is not approved for redistribution: {story_id!r}')
        project = projects / story_id
        if not project.is_dir():
            raise RuntimeError(f'Approved IF project missing: {project}')
        def approved_file(field: str, folder: str, extensions: set[str]) -> Path:
            relative = item.get(field)
            if not isinstance(relative, str) or not relative or Path(relative).name != relative:
                raise RuntimeError(f'{story_id}: {field} must name one file in {folder}')
            source = project / folder / relative
            if source.is_symlink() or not source.is_file() or source.suffix.lower() not in extensions:
                raise RuntimeError(f'{story_id}: approved {field} missing or invalid: {source}')
            if source.stat().st_size > (12 * 1024 * 1024) or not source.stat().st_size:
                raise RuntimeError(f'{story_id}: approved {field} has invalid size: {source}')
            return source
        source = approved_file('source_file', 'Source', _IF_SOURCE_EXTENSIONS)
        binary = approved_file('story_file', 'Story', _IF_BINARY_EXTENSIONS)
        # Only the two explicitly named files are copied. Never mirror an entire
        # authored Project, with its collaboration data or private assets.
        target = destination / 'games' / story_id
        target.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target / source.name)
        shutil.copy2(binary, target / binary.name)
        catalog.append({
            'id': story_id, 'title': title or story_id,
            'source': f'games/{story_id}/{source.name}',
            'story': f'games/{story_id}/{binary.name}',
            'format': binary.suffix.lower().lstrip('.'),
            'license': license_name,
            'source_sha256': digest(source), 'story_sha256': digest(binary),
        })
    manifest = {'schema': 'cinterforge.if.demo.v1', 'games': catalog}
    (destination / 'games.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    return manifest


LOBBY_ID = 'STORY-Lets-All-Go-to-the-Lobby'


def lobby_project(repo: Path) -> Path | None:
    """Resolve the native author's canonical Projects root, not a copied tree."""
    server = str(repo.parent / 'CinterForgeServer')
    if server not in sys.path:
        sys.path.insert(0, server)
    from cf.ifserver.data.project_paths import story_root
    project = story_root() / LOBBY_ID
    if not project.is_dir() or any(p.is_symlink() for p in (project, *project.parents)):
        return None
    return project


def lobby_game(repo: Path) -> Path | None:
    project = lobby_project(repo)
    if project is None:
        return None
    game = project / 'Game'
    manifest = game / 'manifest.json'
    if not manifest.is_file() or not (game / 'index.html').is_file():
        return None
    if any(p.is_symlink() for p in (game, manifest, game / 'index.html')):
        return None
    value = json.loads(manifest.read_text(encoding='utf-8'))
    if value.get('story_id') != LOBBY_ID or value.get('kind') != 'playable-pack' or value.get('entry') != 'index.html':
        return None
    return game


def published_lobby_url(repo: Path) -> str:
    """Use the existing Story publisher's public URL convention, not a guessed CDN."""
    from urllib.parse import urlsplit
    server = str(repo.parent / 'CinterForgeServer')
    if server not in sys.path:
        sys.path.insert(0, server)
    from cf.build_cinterforge.interactiveFiction import publish_if_story_game as owner
    explicit = os.environ.get('CINTERFORGE_IF_GAMES_PUBLIC_BASE_URL', '').strip()
    if explicit:
        base = explicit.rstrip('/')
    else:
        try:
            config = owner._config_path(None)
            provider = (os.environ.get('CINTERFORGE_IF_GAME_PUBLISH_PROVIDER') or os.environ.get('CINTERFORGE_ASSETS_CLOUDFLARE_PROVIDER') or owner.DEFAULT_PROVIDER).strip()
            base = owner._public_base(owner._provider_config(config, provider))
        except (OSError, ValueError, RuntimeError):
            return ''
    url = urlsplit(base)
    prefix = (os.environ.get('CINTERFORGE_IF_GAME_PUBLISH_PREFIX') or owner.DEFAULT_PREFIX).strip('/')
    if (url.scheme != 'https' or not url.hostname or url.username or url.password or url.query or url.fragment
            or not all(re.fullmatch(r'[A-Za-z0-9_.-]+', p) and p not in ('.','..') for p in prefix.split('/'))):
        raise RuntimeError('Invalid public Story game base or prefix')
    return f'{base}/{prefix}/{LOBBY_ID}/index.html'


def bundle_terminal_games(repo: Path, destination: Path, *, local: bool = False) -> dict:
    """Mount the complete Terminal client; native host code is never staged."""
    owner = repo.parent / 'CinterForgeTerminal/webapp'
    html = (owner / 'index.html').read_text(encoding='utf-8')
    html = html.replace('data-cph-token="__CPH_TOKEN__"', 'data-cinter-terminal-mode="browser"')
    html = html.replace('__CPH_PLATFORM__', 'web')
    html = re.sub(r'((?:src|href)=")/', r'\1', html)
    destination.mkdir(parents=True, exist_ok=True)
    (destination / 'index.html').write_text(html, encoding='utf-8')
    shutil.copy2(owner / 'CinterForgeTerminal.js', destination / 'CinterForgeTerminal.js')
    for folder in ('client', 'css', 'data', 'ocr', 'joshua'):
        source = owner / folder
        if any(p.is_symlink() for p in source.rglob('*')):
            raise RuntimeError('Terminal browser owner asset contains symlinks: ' + folder)
        shutil.copytree(source, destination / folder, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('.DS_Store', '._*', '__MACOSX', '__pycache__'))
    (destination / 'codeoss').mkdir(exist_ok=True)
    shutil.copy2(owner / 'codeoss/CinterForgeCodeOSS.js', destination / 'codeoss/CinterForgeCodeOSS.js')
    games = [{'id':'joshua', 'title':'JOSHUA', 'url':'joshua/index.html'}]
    # Published catalogs are explicit reviewed public content. Never guess an R2 key
    # from the local Projects directory in a hosted build.
    catalog_file = os.environ.get('CINTERFORGE_IF_PUBLIC_GAMES_CATALOG', '').strip()
    catalog_url = os.environ.get('CINTERFORGE_IF_PUBLIC_GAMES_CATALOG_URL', '').strip()
    if catalog_file or catalog_url:
        from urllib.parse import urlsplit
        def public_url(value):
            parts = urlsplit(value)
            return parts.scheme == 'https' and parts.hostname and not parts.username and not parts.password and parts.port in (None,443) and not parts.fragment
        try:
            if catalog_file:
                raw = Path(catalog_file).read_bytes()
            else:
                from urllib.request import build_opener, HTTPRedirectHandler
                class NoRedirect(HTTPRedirectHandler):
                    def redirect_request(self,*args,**kwargs): return None
                if not public_url(catalog_url): raise ValueError('Invalid public catalog URL')
                with build_opener(NoRedirect).open(catalog_url,timeout=8) as response:
                    raw = response.read(2*1024*1024+1)
            if len(raw)>2*1024*1024: raise ValueError('Public game catalog too large')
            public=json.loads(raw)
            if public.get('schema') != 'cinterforge.terminal.browser-games.v1' or not isinstance(public.get('games'),list):
                raise ValueError('Invalid public game catalog schema')
            seen={'joshua'}; published=[]
            for item in public['games']:
                if not re.fullmatch(r'[A-Za-z0-9_-]+',item['id']) or item['id'] in seen or not public_url(item['url']):
                    raise ValueError('Invalid or duplicate public game entry')
                seen.add(item['id']);published.append({'id':item['id'],'title':item['title'],'url':item['url']})
            games.extend(published)
        except (OSError,ValueError,KeyError,TypeError) as exc:
            if not local: raise RuntimeError('Public game catalog unavailable: '+str(exc)) from exc
            print('[WebApp] Public game catalog unavailable: '+str(exc),flush=True)
    if local:
        server = str(repo.parent / 'CinterForgeServer')
        if server not in sys.path: sys.path.insert(0, server)
        # Developer-only discovery of actual owner-built Game closures; no upload.
        from cf.ifserver.data.project_paths import story_root
        for project in sorted(story_root().glob('STORY-*')):
            game = project / 'Game'
            try:
                if any(p.is_symlink() for p in (project, game, game/'manifest.json', game/'index.html')):
                    continue
                value = json.loads((game/'manifest.json').read_text(encoding='utf-8'))
                if value.get('story_id') != project.name or value.get('kind') != 'playable-pack' or value.get('entry') != 'index.html' or not (game/'index.html').is_file():
                    continue
                if not re.fullmatch(r'STORY-[A-Za-z0-9_-]+', project.name): continue
                ident = 'lobby' if project.name == LOBBY_ID else project.name
                if any(g['id'] == ident for g in games): continue
                games.append({'id':ident, 'title':value.get('title') or project.name[6:].replace('-', ' '),
                              'url':f'projects/{project.name}/index.html'})
            except (OSError, ValueError):
                continue
    # Same owner-published 68K distribution used by the native Terminal.
    media = {'infinitemac': {'configured':True,'url':'https://cinterforge.ucreg.io/CinterForgeTerminal/Distribution/beta/CinterForgeTerminal.68k.img'}}
    catalog = {'schema':'cinterforge.terminal.browser-games.v1', 'games':games, 'media':media}
    (destination / 'games.json').write_text(json.dumps(catalog, indent=2) + '\n', encoding='utf-8')
    return catalog


def bundle_browser_dialogue(builds: Path, destination: Path) -> dict:
    """Stage only the receipt-verified RiveScript JS runtime, not native Plugins or models."""
    server = str(Path(__file__).resolve().parents[2] / 'CinterForgeServer')
    if server not in sys.path:
        sys.path.insert(0, server)
    from cf.ifserver.maintenance.install import rivescript_install as dialogue
    root = builds / 'InteractiveFiction/Dialogue/Runtime' / dialogue.VERSION / 'StandardBrain'
    verified = dialogue.verify_runtime(root)
    destination.mkdir(parents=True, exist_ok=True)
    for name in ('rivescript.min.js', 'RiveScript-LICENSE'):
        source = verified[name]
        target = destination / name
        shutil.copy2(source, target)
        if digest(target) != digest(source):
            raise RuntimeError(f'Browser dialogue staging digest mismatch: {name}')
    return {'version': dialogue.VERSION, 'sha256': digest(destination / 'rivescript.min.js')}


def bundle_browser_faq(repo: Path, destination: Path) -> dict:
    """Compile the editable FAQ spreadsheet into a read-only browser knowledge base.

    A Plugins-owned FAQ may replace this bootstrap source when the Plugins
    lifecycle exists; the web application must not require an inference server.
    """
    source = repo / 'tools/faq/cinter_faq.csv'
    if not source.is_file():
        raise RuntimeError(f'Browser FAQ spreadsheet missing: {source}')
    entries = []
    seen = set()
    with source.open(encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != ['id', 'questions', 'answer', 'link']:
            raise RuntimeError('Browser FAQ spreadsheet must have id,questions,answer,link columns')
        for row in reader:
            identifier = (row.get('id') or '').strip()
            questions = [(question.strip()) for question in (row.get('questions') or '').split('|')]
            answer = (row.get('answer') or '').strip()
            link = (row.get('link') or '').strip()
            if (not re.fullmatch(r'[a-z][a-z0-9-]{0,63}', identifier) or identifier in seen
                    or not questions or any(not q or len(q) > 180 for q in questions)
                    or not answer or len(answer) > 1200 or not link.startswith('/')
                    or link.startswith('//') or any(c in link for c in ('\\', '?', '#'))
                    or '..' in PurePosixPath(link).parts):
                raise RuntimeError(f'Invalid browser FAQ spreadsheet entry: {identifier!r}')
            seen.add(identifier)
            entries.append({'id': identifier, 'questions': questions, 'answer': answer, 'link': link})
    if not entries:
        raise RuntimeError('Browser FAQ spreadsheet has no entries')
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps({'schema':'cinterforge.faq.browser.v1','entries':entries},
                                      indent=2, ensure_ascii=False, sort_keys=True) + '\n', encoding='utf-8')
    return {'entries': len(entries), 'source_sha256': digest(source)}


def remove_missing_legacy_vendor_maps(site: Path) -> int:
    """Remove dangling final source-map annotations from the staged legacy UI.

    Never change the source checkout, the version-pinned Babylon subtree, or
    valid source-map references. These annotations do not execute JavaScript.
    """
    libs = site / 'Code/Libs'
    paths = list((libs / 'Babylon').glob('*.js')) + [
        libs / 'jquery/axios.min.js', libs / 'OCR/stackblur.min.js']
    suffix = re.compile(rb'(?m)^[ \t]*//[#@][ \t]*sourceMappingURL=([A-Za-z0-9_.-]+\.map)[ \t]*(?:\r?\n)?\Z')
    changed = 0
    for script in paths:
        if not script.is_file() or script.is_symlink():
            continue
        data = script.read_bytes()
        match = suffix.search(data)
        if match is not None and not (script.parent / match[1].decode('ascii')).is_file():
            script.write_bytes(data[:match.start()])
            changed += 1
    return changed



def collection_catalog_source(builds: Path, *, published: bool) -> Path:
    return builds / ('Packs/Manifest/plugins_distribution.json' if published else
                     'Intermediates/Packs/manifest.json')


def collection_catalog_bytes(builds: Path, *, published: bool) -> tuple[bytes, str]:
    source = collection_catalog_source(builds, published=published)
    if not source.is_file() or source.is_symlink():
        raise RuntimeError(f'Canonical Pack catalog missing or invalid: {source}')
    raw = source.read_bytes()
    source_digest = hashlib.sha256(raw).hexdigest()
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise RuntimeError(f'Invalid canonical Pack catalog: {source}')
    if published:
        if (value.get('schema') != 'cinterforge.plugins.distribution.v2'
                or value.get('family') != 'Native' or value.get('local_development')
                or not isinstance(value.get('catalog'), dict)
                or not isinstance(value['catalog'].get('collection'), list)):
            raise RuntimeError(f'Invalid published Pack catalog: {source}')
        packs = value['catalog']['collection']
        value = {'count': len(packs), 'packs': packs}
        raw = (json.dumps(value, indent=2, sort_keys=True) + '\n').encode('utf-8')
    if (not isinstance(value, dict) or not isinstance(value.get('packs'), list)
            or value.get('count') != len(value['packs'])):
        raise RuntimeError(f'Invalid canonical Pack catalog: {source}')
    return raw, source_digest


def stage_collection_catalog(builds: Path, site: Path, *, required: bool,
                             published: bool = False) -> dict | None:
    """Embed owner Pack metadata; native releases use the accepted publication."""
    if not required and not collection_catalog_source(builds, published=published).exists():
        return None
    raw, _ = collection_catalog_bytes(builds, published=published)
    value = json.loads(raw)
    for relative in ('Code/Workspaces/Collection/cinterforge_packs.json',
                     'data/cinterforge_packs.json'):
        target = site / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.is_file() or target.read_bytes() != raw:
            target.write_bytes(raw)
    print(f'[WebApp] Staged Collection catalog: {value["count"]} Packs', flush=True)
    return {'count': value['count'], 'sha256': hashlib.sha256(raw).hexdigest()}


def build(repo: Path, builds: Path, site_output: Path | None = None, *, hugo: str = "", archive_components: bool = True, published: bool = False) -> dict:
    site = site_output if site_output is not None else builds / 'websites/dev'
    if not (site / 'index.html').is_file():
        raise RuntimeError('Hugo output is missing: build the main CinterForge WebApp first')
    release_dir = builds / 'WebApps/Components'
    if archive_components:
        release_dir.mkdir(parents=True, exist_ok=True)
    # Use the same deterministic ZIP producer as the WebApp aggregate package.
    from sys import path as module_path
    module_path.insert(0, str(repo / 'runtime'))
    from package import zip_tree
    from web_lifecycle import code, voxel
    products = {
        'CodeOSS': code.build(builds, site, release_dir, zip_tree if archive_components else None),
        'Blockbench': voxel.build(builds, site, release_dir, zip_tree if archive_components else None,
                                 source=None if archive_components else builds / 'Applications/CinterForgeTerminal/Dependencies/Voxel/Web'),
    }
    bundle_identifire_renderers(repo, site / 'identifire/renderers')
    if_games = bundle_approved_if_games(builds, site / 'codeoss/if')
    terminal_games = bundle_terminal_games(repo, site / 'terminal-games')
    faq = bundle_browser_faq(repo, site / 'cinter/faq.json')
    dialogue_root = builds / 'InteractiveFiction/Dialogue/Runtime/2.2.1/StandardBrain/manifest.json'
    if dialogue_root.is_file():
        bundle_browser_dialogue(builds, site / 'cinter/dialogue')
    from web_lifecycle import plugins
    plugin_packs = plugins.embed(builds, site)
    from web_lifecycle import creative_tools
    products.update(creative_tools.build(repo.parent, builds, site, hugo))
    # Never carry obsolete precompiled vendors into a release even if a local
    # checkout still contains old artifacts from before the ownership migration.
    old_vendor = site / 'Code/Libs/CinterForgeVendor'
    if old_vendor.exists():
        shutil.rmtree(old_vendor)
    collection_catalog = stage_collection_catalog(builds, site, required=not archive_components, published=published)
    removed_maps = remove_missing_legacy_vendor_maps(site)
    if removed_maps:
        print(f'[WebApp] Removed {removed_maps} unavailable legacy vendor source-map references', flush=True)
    manifest = {'schema': 'cinterforge.webapp.embedded.v1', 'version': VERSION,
                'launchable': 'CinterForgeWebApp', 'components': products,
                'if_demo_games': len(if_games['games']), 'terminal_games': len(terminal_games['games']), 'faq': faq,
                'plugin_packs': plugin_packs, 'collection_catalog': collection_catalog}
    (site / 'cinterforge-web-components.json').write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    print(f'[WebApp] Integrated Code, Voxel, Converter and Terrain Atelier inside one Hugo site: {site}', flush=True)
    return manifest


def verify_collection_catalog(builds: Path, expected: str | None, site: Path | None = None,
                              *, published: bool = False) -> str:
    """Bind the native candidate to its selected owner catalog before promotion."""
    raw, actual = collection_catalog_bytes(builds, published=published)
    embedded = hashlib.sha256(raw).hexdigest()
    if expected is not None and actual != expected:
        raise RuntimeError(f'Canonical Pack catalog changed: expected {expected}, got {actual}')
    if site is not None:
        for relative in ('Code/Workspaces/Collection/cinterforge_packs.json',
                         'data/cinterforge_packs.json'):
            target = site / relative
            if not target.is_file() or target.is_symlink() or digest(target) != embedded:
                raise RuntimeError(f'Integrated WebApp candidate catalog mismatch: {target}')
    return actual


def verify_native_shell(repo: Path, site: Path) -> None:
    """The native site must contain the actual owner controller, registry and icon sprite."""
    for name in ('Code/CinterForge.js', 'Code/Workspaces/Workspaces.json'):
        source, output = repo / 'static' / name, site / name
        if not output.is_file() or digest(output) != digest(source):
            raise RuntimeError(f'Integrated WebApp has stale authored shell: {name}')
    # Match the ID normalization in the existing Hugo sprite partial. Missing
    # symbols are a broken build even when Hugo returned success.
    expected = {'icon-' + re.sub(r'[^A-Za-z0-9_-]+', '-', icon.stem).lower()
                for icon in (repo / 'Assets/svg').glob('*.svg')}
    html = (site / 'index.html').read_text(encoding='utf-8')
    actual = set(re.findall(r'<symbol\b[^>]*\bid=["\']([^"\']+)["\']', html))
    if not expected or not expected <= actual:
        raise RuntimeError(f'Integrated WebApp icon sprite incomplete: {sorted(expected - actual)}')


def build_local(repo: Path, builds: Path, destination: Path, *, hugo: str,
                collection_catalog_sha256: str | None = None) -> None:
    """Build native development or release from the same authored Hugo site."""
    import subprocess
    # Native build-time transaction belongs to the existing Terminal lifecycle.
    terminal = Path(__file__).resolve().parents[2] / 'CinterForgeTerminal'
    sys.path.insert(0, str(terminal))
    from host.lifecycle.development import replace_tree
    from host.lifecycle.webapp_dependency import BUNDLE, workspace_bundle_files
    sys.path.insert(0, str(repo.parent / 'CinterForgeServer'))
    from cf.hosted.store_catalog import hugo_environment
    render_env = hugo_environment(dict(os.environ, HUGO_RESOURCEDIR=str(builds / 'Intermediates/WebApps/HugoResources')))
    published = destination == builds / BUNDLE
    expected = verify_collection_catalog(builds, collection_catalog_sha256, published=published)

    def populate(candidate):
        site = candidate / 'websites/dev'
        site.mkdir(parents=True)
        subprocess.run([hugo, '--source', str(repo), '--destination', str(site),
                        '--cacheDir', str(builds / 'Intermediates/WebApps/HugoCache'),
                        '--noBuildLock', '--baseURL', 'http://127.0.0.1:20300/'],
                       cwd=repo, check=True, env=render_env)
        manifest = build(repo, builds, site, hugo=hugo, archive_components=False,
                         published=published)
        verify_collection_catalog(builds, expected, site, published=published)
        raw, source_digest = collection_catalog_bytes(builds, published=published)
        if source_digest != expected:
            raise RuntimeError('Canonical Pack catalog changed during integration')
        embedded = hashlib.sha256(raw).hexdigest()
        if (manifest.get('collection_catalog') or {}).get('sha256') != embedded:
            raise RuntimeError('Integrated WebApp candidate catalog receipt mismatch')
        verify_native_shell(repo, site)
        if published:
            from package import write_bundle_manifest
            write_bundle_manifest(candidate)
            workspace_bundle_files(candidate)

    replace_tree(destination, populate, scratch=builds / 'Intermediates/WebApps')
    print(f'[WebApp] native integrated site: {destination}', flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo-root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--builds', type=Path)
    parser.add_argument('--site-output', type=Path, help='Fresh Hugo candidate output directory')
    parser.add_argument('--local-dev', type=Path, help='Native integrated output (development or release), no corporate site or release archive')
    parser.add_argument('--collection-catalog-sha256', help='Expected canonical Pack catalog SHA-256 for local integration')
    parser.add_argument('--hugo', required=True, help='Website-owned pinned Hugo executable')
    args = parser.parse_args()
    repo = args.repo_root.resolve()
    builds = (args.builds or repo.parent / 'Builds').resolve()
    if args.local_dev is not None:
        destination = args.local_dev.resolve()
        if destination not in (builds / 'Intermediates/CinterForgeTerminal/Dev/WebApp',
                               builds / 'WebApps/CinterForgeWebApp/2026'):
            parser.error('Native WebApp output must be the existing development or release location')
        build_local(repo, builds, destination, hugo=args.hugo,
                    collection_catalog_sha256=args.collection_catalog_sha256)
        return 0
    build(repo, builds,
          args.site_output.resolve() if args.site_output else None, hugo=args.hugo)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
