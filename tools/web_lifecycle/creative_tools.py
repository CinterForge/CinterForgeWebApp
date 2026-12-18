"""Consume Converter's owner-built browser artifact and CraftMaster Terrain Atelier.

Native services are not copied into the public Hugo tree. The single shared
Babylon runtime is served from the WebApp's existing pinned library directory.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil
import subprocess

CONVERTER = Path('CreativeSuite/Built/cfconverter/web/2026')
CONVERTER_ROUTE = 'creative-suite/media-encoder'
TERRAIN_ROUTE = 'terrain-atelier'
BABYLON = 'Code/Libs/Babylon/9.26.1'
CONVERTER_REQUIRED = (
    'frontend/index.html', 'frontend/MediaEncoder/index.html',
    'frontend/MediaEncoder/app.js', 'frontend/DataSources/index.html',
    'frontend/formats.html', 'frontend/Blockify/index.html',
    'frontend/Blockify/app.js', 'frontend/Blockify/styles.css',
    'frontend/ifplayer/blockify/CIFBlockify.js',
    'frontend/ifplayer/blockify/CIFBlockifyPreview.js',
    'frontend/ifplayer/blockify/CIFBlockifyBatch.js',
    'frontend/ifplayer/blockify/CIFBlockifyMinecraftServer.js',
)
MARKERS = (
    f'{CONVERTER_ROUTE}/MediaEncoder/index.html',
    f'{CONVERTER_ROUTE}/DataSources/index.html',
    f'{CONVERTER_ROUTE}/Blockify/index.html',
    f'{TERRAIN_ROUTE}/index.html',
    f'{TERRAIN_ROUTE}/css/app.css', f'{TERRAIN_ROUTE}/js/app.js',
)


def _metadata(path: Path) -> bool:
    return any(part in {'.DS_Store', '__MACOSX', '.AppleDouble'}
               or part.startswith('._') for part in path.parts)


def _digest(path: Path) -> str:
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def converter_inventory(builds: Path) -> dict[str, Path]:
    """Verify the producer manifest and actual browser artifact before consuming it."""
    root = builds / CONVERTER
    manifest = root / 'manifest.json'
    if not manifest.is_file() or manifest.is_symlink():
        raise RuntimeError(f'Converter Web build missing: {manifest}; run ./CC all web in CinterForgeConverter')
    data = json.loads(manifest.read_text(encoding='utf-8'))
    if (data.get('schema') != 'cinterforge.cfconverter.v1'
            or data.get('key') != 'cfconverter' or data.get('version') != '2026'
            or data.get('frontend') != 'frontend'
            or not isinstance(data.get('source_files'), dict)):
        raise RuntimeError(f'Invalid Converter Web manifest: {manifest}')
    files = {}
    for path in root.rglob('*'):
        relative = path.relative_to(root)
        if _metadata(relative):
            continue
        if path.is_symlink():
            raise RuntimeError(f'Linked Converter artifact: {path}')
        if path.is_file() and relative.as_posix() != 'manifest.json':
            files[relative.as_posix()] = path
    expected = {name: value for name, value in data['source_files'].items()
                if not _metadata(Path(name))}
    if set(files) != set(expected):
        raise RuntimeError(f'Converter Web inventory mismatch: missing={sorted(set(expected)-set(files))}, extra={sorted(set(files)-set(expected))}')
    for name, path in files.items():
        if _digest(path) != expected[name]:
            raise RuntimeError(f'Converter Web hash mismatch: {path}')
    missing = set(CONVERTER_REQUIRED) - files.keys()
    if missing:
        raise RuntimeError(f'Incomplete Converter Web frontend: {sorted(missing)}')
    return files


def setup(workspace: Path, builds: Path) -> None:
    """Reuse the existing verified Converter output; never invoke native/DB builds."""
    converter_inventory(builds)
    terrain = workspace / 'cinterforge-craftmaster/terrain/studio'
    for name in ('hugo.toml', 'layouts/index.html', 'static/css/app.css', 'static/js/app.js'):
        if not (terrain / name).is_file():
            raise RuntimeError(f'Terrain Atelier authored source missing: {terrain / name}')


def _rewrite(path: Path, replacements: dict[str, str]) -> None:
    text = path.read_text(encoding='utf-8')
    for old, new in replacements.items():
        text = text.replace(old, new)
    path.write_text(text, encoding='utf-8')


def build_converter(builds: Path, site: Path) -> dict:
    files = converter_inventory(builds)
    destination = site / CONVERTER_ROUTE
    if destination.exists():
        shutil.rmtree(destination)
    # Only browser content, not the owner backend, desktop Swift sources,
    # generated Pack gallery templates, or a duplicate Babylon installation.
    for name, source in files.items():
        if not name.startswith('frontend/'):
            continue
        relative = Path(name).relative_to('frontend')
        if relative.parts[0] in ('desktop', 'vendor'):
            continue
        if relative.as_posix() in ('Blockify/pack-gallery.html', 'sources.html'):
            continue
        if relative.suffix.lower() not in {'.html', '.js', '.css', '.json', '.png', '.jpg', '.jpeg', '.svg', '.webp', '.ico', '.woff', '.woff2'}:
            raise RuntimeError(f'Unexpected Converter browser member: {relative}')
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
    _rewrite(destination / 'Blockify/index.html', {
        '../vendor/babylon.js': f'../../../{BABYLON}/babylon.js',
        '../vendor/babylonjs.loaders.min.js': f'../../../{BABYLON}/babylonjs.loaders.min.js',
    })
    _rewrite(destination / 'MediaEncoder/index.html', {'href="/formats.html"': 'href="../formats.html"'})
    _rewrite(destination / 'MediaEncoder/app.js', {"'/Blockify/": "'../Blockify/"})
    _rewrite(destination / 'formats.html', {'href="/"': 'href="./"', 'href="/MediaEncoder/"': 'href="MediaEncoder/"'})
    _rewrite(destination / 'DataSources/index.html', {'href="/"': 'href="../"', 'href="/DataSources/"': 'href="./"',
        "'/Blockify/'": "'../Blockify/'"})
    return {'path': CONVERTER_ROUTE, 'marker': 'MediaEncoder/index.html',
            'source_manifest_sha256': _digest(builds / CONVERTER / 'manifest.json'),
            'files': sum(p.is_file() for p in destination.rglob('*'))}


def build_terrain(workspace: Path, site: Path, hugo: str) -> dict:
    source = workspace / 'cinterforge-craftmaster/terrain/studio'
    if not hugo:
        raise RuntimeError('Terrain Atelier requires the Website-owned pinned Hugo executable')
    destination = site / TERRAIN_ROUTE
    if destination.exists():
        shutil.rmtree(destination)
    # Build the actual authored Hugo application, not its checked-in dev-server
    # public/ tree (which contains livereload scripts and stale CDN references).
    subprocess.run([hugo, '--source', str(source), '--destination', str(destination),
                    '--environment', 'production', '--noBuildLock'], check=True)
    for name in ('index.html', 'css/app.css', 'js/app.js'):
        if not (destination / name).is_file():
            raise RuntimeError(f'Incomplete Terrain Atelier output: {destination / name}')
    _rewrite(destination / 'index.html', {
        'https://cdn.babylonjs.com/babylon.js': f'../{BABYLON}/babylon.js',
        'href="/css/app.css"': 'href="css/app.css"',
        'src="/js/app.js"': 'src="js/app.js"',
    })
    return {'path': TERRAIN_ROUTE, 'marker': 'index.html',
            'files': sum(p.is_file() for p in destination.rglob('*'))}


def build(workspace: Path, builds: Path, site: Path, hugo: str) -> dict:
    for name in ('babylon.js', 'babylonjs.loaders.min.js'):
        if not (site / BABYLON / name).is_file():
            raise RuntimeError(f'Shared Babylon runtime missing: {site / BABYLON / name}')
    return {'Converter': build_converter(builds, site),
            'TerrainAtelier': build_terrain(workspace, site, hugo)}
