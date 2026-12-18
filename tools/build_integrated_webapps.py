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



def stage_collection_catalog(builds: Path, site: Path, *, required: bool) -> dict | None:
    """Embed canonical Pack metadata in generated output only, never the checkout."""
    source = builds / 'Intermediates/Packs/manifest.json'
    if not source.is_file():
        if required:
            raise RuntimeError(f'Canonical Pack catalog missing: {source}; build Plugins first')
        # A browser-only WebApp build has no native Pack producer. Its authored
        # public snapshot remains available; a local developer build must not use it.
        return None
    if source.is_symlink():
        raise RuntimeError(f'Invalid canonical Pack catalog symlink: {source}')
    raw = source.read_bytes()
    value = json.loads(raw)
    if (not isinstance(value, dict) or not isinstance(value.get('packs'), list)
            or value.get('count') != len(value['packs'])):
        raise RuntimeError(f'Invalid canonical Pack catalog: {source}')
    for relative in ('Code/Workspaces/Collection/cinterforge_packs.json',
                     'data/cinterforge_packs.json'):
        target = site / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.is_file() or target.read_bytes() != raw:
            target.write_bytes(raw)
    print(f'[WebApp] Staged Collection catalog: {value["count"]} Packs', flush=True)
    return {'count': value['count'], 'sha256': hashlib.sha256(raw).hexdigest()}


def build(repo: Path, builds: Path, site_output: Path | None = None, *, hugo: str = "", archive_components: bool = True) -> dict:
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
    if_games = bundle_approved_if_games(builds, site / 'codeoss/if')
    faq = bundle_browser_faq(repo, site / 'cinter/faq.json')
    from web_lifecycle import plugins
    plugin_packs = plugins.embed(builds, site)
    from web_lifecycle import creative_tools
    products.update(creative_tools.build(repo.parent, builds, site, hugo))
    # Never carry obsolete precompiled vendors into a release even if a local
    # checkout still contains old artifacts from before the ownership migration.
    old_vendor = site / 'Code/Libs/CinterForgeVendor'
    if old_vendor.exists():
        shutil.rmtree(old_vendor)
    collection_catalog = stage_collection_catalog(builds, site, required=not archive_components)
    removed_maps = remove_missing_legacy_vendor_maps(site)
    if removed_maps:
        print(f'[WebApp] Removed {removed_maps} unavailable legacy vendor source-map references', flush=True)
    manifest = {'schema': 'cinterforge.webapp.embedded.v1', 'version': VERSION,
                'launchable': 'CinterForgeWebApp', 'components': products,
                'if_demo_games': len(if_games['games']), 'faq': faq,
                'plugin_packs': plugin_packs, 'collection_catalog': collection_catalog}
    (site / 'cinterforge-web-components.json').write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    print(f'[WebApp] Integrated Code, Voxel, Converter and Terrain Atelier inside one Hugo site: {site}', flush=True)
    return manifest


def verify_collection_catalog(builds: Path, expected: str | None, site: Path | None = None) -> str:
    """Bind the local stage to canonical bytes, including before atomic promotion."""
    source = builds / 'Intermediates/Packs/manifest.json'
    if not source.is_file() or source.is_symlink():
        raise RuntimeError(f'Canonical Pack catalog missing or invalid: {source}')
    actual = digest(source)
    if expected is not None and actual != expected:
        raise RuntimeError(f'Canonical Pack catalog changed: expected {expected}, got {actual}')
    if site is not None:
        for relative in ('Code/Workspaces/Collection/cinterforge_packs.json',
                         'data/cinterforge_packs.json'):
            target = site / relative
            if not target.is_file() or target.is_symlink() or digest(target) != actual:
                raise RuntimeError(f'Integrated WebApp candidate catalog mismatch: {target}')
    return actual


def build_local(repo: Path, builds: Path, destination: Path, *, hugo: str,
                collection_catalog_sha256: str | None = None) -> None:
    """Build the same integrated site without the corporate site or a release ZIP."""
    import tempfile
    import subprocess
    expected = verify_collection_catalog(builds, collection_catalog_sha256)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='webapp-', dir=destination.parent) as temporary:
        candidate = Path(temporary) / 'WebApp'
        site = candidate / 'websites/dev'
        site.mkdir(parents=True)
        subprocess.run([hugo, '--source', str(repo), '--destination', str(site),
                        '--cacheDir', str(builds / 'Intermediates/WebApps/HugoCache'),
                        '--noBuildLock', '--baseURL', 'http://127.0.0.1:20300/'],
                       cwd=repo, check=True, env=dict(os.environ,
                           HUGO_RESOURCEDIR=str(builds / 'Intermediates/WebApps/HugoResources')))
        manifest = build(repo, builds, site, hugo=hugo, archive_components=False)
        verify_collection_catalog(builds, expected, site)
        if (manifest.get('collection_catalog') or {}).get('sha256') != expected:
            raise RuntimeError('Integrated WebApp candidate catalog receipt mismatch')
        # A local candidate is usable only after every component has completed.
        previous = Path(temporary) / 'previous'
        if destination.exists():
            destination.rename(previous)
        try:
            candidate.rename(destination)
        except BaseException:
            if previous.exists():
                previous.rename(destination)
            raise
    print(f'[WebApp] local integrated site: {destination}', flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo-root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--builds', type=Path)
    parser.add_argument('--site-output', type=Path, help='Fresh Hugo candidate output directory')
    parser.add_argument('--local-dev', type=Path, help='Local integrated output, no corporate site or release archive')
    parser.add_argument('--collection-catalog-sha256', help='Expected canonical Pack catalog SHA-256 for local integration')
    parser.add_argument('--hugo', required=True, help='Website-owned pinned Hugo executable')
    args = parser.parse_args()
    repo = args.repo_root.resolve()
    builds = (args.builds or repo.parent / 'Builds').resolve()
    if args.local_dev is not None:
        destination = args.local_dev.resolve()
        if destination != builds / 'Intermediates/CinterForgeTerminal/Dev/WebApp':
            parser.error('Local WebApp output must be the Terminal development intermediate')
        build_local(repo, builds, destination, hugo=args.hugo,
                    collection_catalog_sha256=args.collection_catalog_sha256)
        return 0
    build(repo, builds,
          args.site_output.resolve() if args.site_output else None, hugo=args.hugo)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
