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
    web = builds / 'InteractiveFiction' / tool / 'Web'
    if tool == 'CodeOSS':
        return all((web / p).is_file() for p in (
            'out/vs/code/browser/workbench/workbench.html',
            'out/vs/code/browser/workbench/workbench.css',
            'out/vs/code/browser/workbench/workbench.js',
            'out/nls.messages.js',
        ))
    return all((web / p).is_file() for p in ('index.html', 'dist/bundle.js'))


def setup(workspace: Path, builds: Path, *, refresh: bool = False) -> None:
    workspace = workspace.resolve()
    builds = builds.resolve()
    for name, (env, url) in SOURCES.items():
        ensure_checkout(workspace, builds, name, env, url)
    server = workspace / 'CinterForgeServer'
    required = server / 'cf/ifserver/maintenance/install'
    for script in ('codeoss_install.py', 'blockbench_install.py'):
        if not (required / script).is_file():
            raise RuntimeError(f'Server IFPlayer producer missing: {required / script}')
    # The Server retains these existing IFPlayer producer implementations while
    # ownership of the *browser lifecycle* is WebApp. No update-data invocation.
    sys.path.insert(0, str(server))
    from cf.ifserver.maintenance.install.codeoss_install import ensure_codeoss, validate_codeoss_web
    from cf.ifserver.maintenance.install.blockbench_install import ensure_blockbench

    code_web = builds / 'InteractiveFiction/CodeOSS/Web'
    should_build_code = refresh or not _valid_web(builds, 'CodeOSS')
    if not should_build_code:
        try:
            validate_codeoss_web(code_web)
        except (OSError, RuntimeError) as exc:
            print(f'[WebApp setup] Cached CodeOSS is invalid: {exc}', flush=True)
            should_build_code = True
    if should_build_code:
        print('[WebApp setup] Building CodeOSS browser runtime from source', flush=True)
        ensure_codeoss(workspace, refresh=True)
    validate_codeoss_web(code_web)
    if refresh or not _valid_web(builds, 'Blockbench'):
        print('[WebApp setup] Building Voxel/Blockbench browser runtime from source', flush=True)
        ensure_blockbench(workspace, refresh=True)
    if not _valid_web(builds, 'Blockbench'):
        raise RuntimeError('Blockbench browser build is incomplete')

    # Plugins is an authored source input. Invoke its OWN lifecycle if it has
    # implemented one; never invent an executable or run Server update-data.
    plugins = workspace / 'CinterForgePlugins'
    plugin_cli = plugins / 'Cinter'
    if plugin_cli.is_file():
        for phase in ('setup', 'build'):
            subprocess.run(['bash', str(plugin_cli), phase, 'plugins'],
                           cwd=plugins, check=True)
    else:
        print('[WebApp setup] Plugins checkout present; no Plugins lifecycle entry point yet. '
              'No unreviewed plugin packs will be embedded.', flush=True)
    print(f'[WebApp setup] Verified CodeOSS and Voxel browser outputs in {builds / "InteractiveFiction"}', flush=True)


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
