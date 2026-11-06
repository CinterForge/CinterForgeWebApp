"""Browser Plugins lifecycle: invoke the sibling owner and vet staged Packs."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

SCHEMA = 'cinterforge.plugins.browser-packs.v1'


def setup(workspace: Path, builds: Path) -> None:
    owner = workspace / 'CinterForgePlugins'
    command = owner / 'lifecycle.py'
    if not command.is_file():
        raise RuntimeError(f'Plugins lifecycle source missing: {command}')
    # Only the owning repository can create Pack outputs; never call global
    # Server update-data/update-assets or silently ship unchecked source files.
    for phase in ('setup', 'build', 'stage', 'test'):
        subprocess.run([sys.executable, str(command), phase, 'plugins',
                        '--repo-root', str(owner), '--builds', str(builds)]
                       + (['--scope', 'browser'] if phase == 'setup' else []),
                       cwd=owner, check=True)


def embed(builds: Path, site: Path) -> dict:
    source = builds / 'Packs/Plugins/Staged/Browser'
    catalog_path = source / 'catalog.json'
    if not catalog_path.is_file():
        raise RuntimeError(f'Plugins browser staging missing: {catalog_path}; run ./Cinter setup web')
    catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
    if catalog.get('schema') != SCHEMA or not isinstance(catalog.get('packs'), list):
        raise RuntimeError('Invalid Plugins browser catalog')
    allowed = {'catalog.json'}
    for item in catalog['packs']:
        ident = item.get('id')
        if not isinstance(ident, str) or not ident.startswith('CONV-') or '/' in ident:
            raise RuntimeError(f'Invalid staged Plugins Pack identity: {ident!r}')
        for key, sha_key in (('faq', 'faq_sha256'), ('metadata', 'metadata_sha256')):
            relative = item.get(key)
            if (not isinstance(relative, str) or not relative.startswith(ident + '/')
                    or '..' in Path(relative).parts or Path(relative).is_absolute()):
                raise RuntimeError(f'Unsafe staged Plugins path: {relative!r}')
            file = source / relative
            if file.is_symlink() or not file.is_file() or not file.resolve().is_relative_to(source.resolve()):
                raise RuntimeError(f'Invalid staged Plugins file: {file}')
            if hashlib.sha256(file.read_bytes()).hexdigest() != item.get(sha_key):
                raise RuntimeError(f'Unverified staged Plugins Pack: {file}')
            allowed.add(relative)
    for path in source.rglob('*'):
        if path.is_symlink() or (path.is_file() and path.relative_to(source).as_posix() not in allowed):
            raise RuntimeError(f'Unreviewed file in browser Pack staging: {path}')
    target = site / 'plugins'
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(source, target)
    return {'packs': len(catalog['packs']), 'path': 'plugins/catalog.json'}
