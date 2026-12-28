#!/usr/bin/env python3
"""Package the ONE CinterForge Hugo WebApp and its owned standalone API.

CodeOSS, Blockbench/Voxel, Converter browser assets and Terrain Atelier are
packaged into the compiled Hugo site. Native services remain separate.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import zipfile
from uuid import uuid4

VERSION = '2026'
SCHEMA = 'cinterforge.webapp.bundle.v1'

# Finder may update .DS_Store while a Hugo tree is mounted or copied. Such
# host-local metadata is not part of a release and must never be hashed,
# copied, or archived; only authored content belongs in the manifest.
HOST_METADATA = frozenset({
    '.DS_Store', '.AppleDouble', '__MACOSX', '.Spotlight-V100',
    '.Trashes', '.fseventsd', '.TemporaryItems',
})


def _is_host_metadata(path: Path) -> bool:
    return any(part in HOST_METADATA or part.startswith('._') for part in path.parts)


def _ignore_host_metadata(_parent: str, names: list[str]) -> set[str]:
    return {name for name in names if _is_host_metadata(Path(name))}



def sha(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for part in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(part)
    return h.hexdigest()


def write_bundle_manifest(candidate: Path) -> None:
    """Record the exact owner-produced bundle, excluding host metadata."""
    asset_digests = {}
    for file in sorted(candidate.rglob('*')):
        if file.is_file() and file != candidate / 'manifest.json' and not _is_host_metadata(file.relative_to(candidate)):
            asset_digests[file.relative_to(candidate).as_posix()] = sha(file)
    (candidate / 'manifest.json').write_text(json.dumps({
        'schema': SCHEMA, 'version': VERSION,
        'launchable_webapps': ['CinterForgeWebApp'],
        'embedded': ['CodeOSS', 'Voxel/Blockbench', 'Converter', 'TerrainAtelier'],
        'files': asset_digests,
    }, indent=2, sort_keys=True) + '\n')


def package_paths(repo: Path, builds: Path) -> tuple[Path, Path]:
    return (builds / 'WebApps/CinterForgeWebApp' / VERSION,
            builds / 'CreativeSuite/Zipped')


def zip_tree(source: Path, output: Path) -> None:
    """Reproducible ZIP with a single logical root, no symlinks or host paths."""
    if not source.is_dir():
        raise RuntimeError(f'Missing product to ZIP: {source}')
    output.parent.mkdir(parents=True, exist_ok=True)
    temp = output.with_suffix('.zip.partial')
    try:
        with zipfile.ZipFile(temp, 'w', compression=zipfile.ZIP_DEFLATED,
                             compresslevel=6, allowZip64=True) as archive:
            found = False
            for file in sorted(source.rglob('*'), key=lambda p: p.relative_to(source).as_posix()):
                if file.is_symlink():
                    raise RuntimeError(f'Unexpected symlink in product: {file}')
                if not file.is_file() or _is_host_metadata(file.relative_to(source)):
                    continue
                found = True
                name = source.name + '/' + file.relative_to(source).as_posix()
                info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = 0o100644 << 16
                with file.open('rb') as reader, archive.open(info, 'w', force_zip64=True) as writer:
                    shutil.copyfileobj(reader, writer, 1024 * 1024)
            if not found:
                raise RuntimeError(f'Empty product: {source}')
        temp.replace(output)
    finally:
        temp.unlink(missing_ok=True)



def _clean_retired_packages(builds: Path) -> None:
    """Reclaim replaced packages without making a good new release fail.

    Finder and other readers may create directory entries while rmtree walks
    a previous version (macOS ENOTEMPTY / errno 66). Retired output is never
    the current release or the staged runnable bundle, so a failed reclaim may
    remain under Builds/Intermediates until a later build can remove it.
    """
    retired_root = builds / 'Intermediates/WebApps/Retired'
    if not retired_root.is_dir():
        return
    for old in retired_root.iterdir():
        if not old.is_dir() or not old.name.startswith(f'CinterForgeWebApp-{VERSION}-'):
            continue
        try:
            shutil.rmtree(old)
        except OSError as error:
            print(f'[WebApp] Retained previous package for later cleanup: {old} ({error})', flush=True)


def build(repo: Path, builds: Path, corporate_output: Path | None = None) -> Path:
    site = builds / 'websites/dev'
    corporate = corporate_output if corporate_output is not None else builds / 'websites/site'
    if not (site / 'index.html').is_file():
        raise RuntimeError(f'Hugo must build the integrated site first: {site}/index.html')
    for requirement in ('codeoss/out/vs/code/browser/workbench/workbench.html',
                        'blockbench/index.html',
                        'creative-suite/media-encoder/MediaEncoder/index.html',
                        'creative-suite/media-encoder/DataSources/index.html',
                        'terrain-atelier/index.html'):
        if not (site / requirement).is_file():
            raise RuntimeError(f'Integrated WebApp is incomplete: {requirement}')
    for requirement in ('index.html', 'products/cinterforge-desktop/index.html',
                        'technology/index.html', 'technology/cinterforgeos/index.html',
                        'websites/dev/index.html'):
        if not (corporate / requirement).is_file():
            raise RuntimeError(f'Corporate Website is incomplete: {requirement}')
    source = repo / 'runtime/CinterRuntime.py'
    if not source.is_file():
        raise RuntimeError(f'WebApp mini-server source missing: {source}')
    for tree in (site, corporate):
        for path in tree.rglob('*'):
            if path.is_symlink():
                raise RuntimeError(f'Hugo output contains an unsafe symlink: {path}')
    destination, zips = package_paths(repo, builds)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='cinterforge-webapp-', dir=destination.parent) as workspace:
        candidate = Path(workspace) / destination.name
        shutil.copytree(site, candidate / 'websites/dev', symlinks=False,
                        ignore=_ignore_host_metadata)
        shutil.copytree(corporate, candidate / 'websites/site', symlinks=False,
                        ignore=_ignore_host_metadata)
        (candidate / 'runtime').mkdir(parents=True)
        shutil.copy2(source, candidate / 'runtime/CinterRuntime.py')
        (candidate / 'Intermediates/Reports/Builds').mkdir(parents=True)
        catalog = builds / 'Intermediates/Reports/Builds/BUILDS_CATALOG.json'
        # The raw developer catalog may include internal absolute paths, private
        # metadata or unshipped assets. Never place it in a release ZIP.
        public_catalog = {'schema': 'cinterforge.builds.catalog.v1',
                          'files': [], 'assistant_packs': []}
        if catalog.is_file():
            raw = json.loads(catalog.read_text(encoding='utf-8'))
            if raw.get('schema') != 'cinterforge.builds.catalog.v1':
                raise RuntimeError('Invalid authoritative Builds catalog schema')
            for record in raw.get('files', []):
                if (isinstance(record, dict) and record.get('classification') == 'production'
                        and record.get('kind') in {'pack-card','pack-install-card','pack-master','template'}):
                    key, rel = record.get('object_key'), record.get('path')
                    if all(isinstance(v, str) and v and not v.startswith('/')
                           and all(p and p not in ('.', '..') and not p.startswith('.')
                                   for p in v.split('/')) for v in (key, rel)):
                        public_catalog['files'].append({key: record[key] for key in
                            ('path', 'object_key', 'classification', 'kind')})
            public_catalog['assistant_packs'] = [
                {'id': record['id']} for record in raw.get('assistant_packs', [])
                if isinstance(record, dict) and isinstance(record.get('id'), str)
                and record['id'].startswith('PACK-')]
        (candidate / 'Intermediates/Reports/Builds/BUILDS_CATALOG.json').write_text(
            json.dumps(public_catalog, sort_keys=True) + '\n')
        write_bundle_manifest(candidate)
        # Complete and validate the immutable archive while the candidate is
        # private. No release is touched if ZIP creation fails.
        candidate_zip = Path(workspace) / f'CinterForgeWebApp-{VERSION}.zip'
        zip_tree(candidate, candidate_zip)
        release_zip = zips / candidate_zip.name
        release_zip.parent.mkdir(parents=True, exist_ok=True)
        previous_zip = Path(workspace) / 'previous-release.zip'
        retired_root = builds / 'Intermediates/WebApps/Retired'
        retired_root.mkdir(parents=True, exist_ok=True)
        previous = retired_root / f'CinterForgeWebApp-{VERSION}-{uuid4().hex}'
        promoted = False
        try:
            if destination.exists():
                destination.rename(previous)
            if release_zip.exists():
                release_zip.rename(previous_zip)
            candidate.rename(destination)
            promoted = True
            candidate_zip.rename(release_zip)
        except BaseException:
            # A failure in either promotion restores both the directory and
            # the exact old ZIP; Stage cannot consume a mixed-version pair.
            if promoted and destination.exists():
                destination.rename(candidate)
            if previous.exists():
                previous.rename(destination)
            if previous_zip.exists():
                previous_zip.rename(release_zip)
            raise
    # Older released versions are no longer inputs to the build. Their
    # deletion is intentionally separate from the successful promotion; do
    # not fail Build after a working directory and ZIP have been installed.
    _clean_retired_packages(builds)
    print(f'[WebApp] BUILT one standalone CinterForgeWebApp + mini-server: {destination}', flush=True)
    return destination


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('build',))
    parser.add_argument('--repo-root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--builds', type=Path)
    parser.add_argument('--corporate-output', type=Path, help='Fresh corporate Hugo candidate')
    args = parser.parse_args()
    repo = args.repo_root.resolve()
    builds = (args.builds or repo.parent / 'Builds').resolve()
    build(repo, builds, args.corporate_output.resolve() if args.corporate_output else None)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
