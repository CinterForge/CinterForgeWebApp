#!/usr/bin/env python3
"""WebApp-owned preparation of CodeOSS, Voxel and Plugins browser inputs.

Website invokes this during Setup; CFOS is never part of this dependency chain.
All compiled browser outputs are under the shared sibling Builds directory.
Existing source checkouts are never reset or replaced.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

SOURCES = {
    'CinterForgeServer': ('SERVER', 'https://github.com/CinterForge/CinterForgeServer.git'),
    'CinterForgeCode': ('CODE', 'https://github.com/CinterForge/CinterForgeCode.git'),
    'CinterForgeVoxel': ('VOXEL', 'https://github.com/CinterForge/CinterForgeVoxel.git'),
    'CinterForgePlugins': ('PLUGINS', 'https://github.com/CinterForge/CinterForgePlugins.git'),
}


def ensure_checkout(workspace: Path, builds: Path, name: str, env: str, url: str) -> Path:
    destination = workspace / name
    if destination.exists():
        if not destination.is_dir():
            raise RuntimeError(f'Expected source checkout directory: {destination}')
        return destination
    git = shutil.which('git')
    if not git:
        raise RuntimeError(f'git is required to clone {name}')
    staging = builds / 'Intermediates/RepoClone'
    staging.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=f'{name}-', dir=staging) as temporary:
        source = Path(temporary) / name
        address = os.environ.get(f'CINTERFORGE_{env}_URL', url)
        print(f'[WebApp setup] Cloning {name}: {address}', flush=True)
        subprocess.run([git, 'clone', '--depth', '1', address, str(source)], check=True)
        if not source.is_dir():
            raise RuntimeError(f'Clone did not produce {name}')
        if destination.exists():
            raise RuntimeError(f'Concurrent checkout appeared: {destination}')
        shutil.move(str(source), str(destination))
    return destination


def _valid_web(builds: Path, tool: str) -> bool:
    """Compatibility query for browser component readiness tests."""
    from web_lifecycle import code, voxel
    return {'CodeOSS': code.valid, 'Blockbench': voxel.valid}[tool](builds)


def setup(workspace: Path, builds: Path, *, refresh: bool = False) -> None:
    """Delegate each browser product to its WebApp-owned lifecycle file."""
    from web_lifecycle import code, voxel, plugins, ifplayer, companion, creative_tools
    workspace = workspace.resolve()
    builds = builds.resolve()
    for name, (env, url) in SOURCES.items():
        ensure_checkout(workspace, builds, name, env, url)
    creative_tools.setup(workspace, builds)
    ifplayer.execute('setup', builds, inspect_only=True)
    code.setup(workspace, builds, refresh=refresh)
    voxel.setup(workspace, builds, refresh=refresh)
    plugins.setup(workspace, builds)
    # Companion remains the App Clip source owner. Build its website association
    # via this WebApp-owned adapter, without forcing a native Xcode compile.
    companion_checkout = workspace / 'CinterForgeCompanion'
    (builds / 'websites/content/CinterForgeCompanion/static').mkdir(parents=True, exist_ok=True)
    if companion_checkout.is_dir():
        companion.setup(workspace, builds)
        print('[WebApp setup] Companion App Clip website association staged', flush=True)
    else:
        print('[WebApp setup] Companion checkout missing; native App Clip web integration skipped', flush=True)
    print(f'[WebApp setup] Verified CodeOSS and Voxel browser outputs in {builds / "InteractiveFiction"}', flush=True)
    print(f'[WebApp setup] Plugins browser-safe Packs staged in {builds / "Intermediates/Plugins/FAQ/Approved"}', flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace', type=Path, required=True)
    parser.add_argument('--builds', type=Path, required=True)
    parser.add_argument('--refresh', action='store_true')
    args = parser.parse_args()
    setup(args.workspace, args.builds, refresh=args.refresh)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
