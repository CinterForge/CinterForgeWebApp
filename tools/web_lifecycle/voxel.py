"""Voxel browser lifecycle: source-owned Blockbench producer invoked by WebApp."""
from __future__ import annotations

from pathlib import Path
import sys


def valid(builds: Path) -> bool:
    web = builds / 'InteractiveFiction/Blockbench/Web'
    return all((web / name).is_file() for name in ('index.html', 'dist/bundle.js'))


def setup(workspace: Path, builds: Path, *, refresh: bool = False) -> None:
    if not (workspace / 'CinterForgeVoxel').is_dir():
        raise RuntimeError('Voxel browser source checkout missing: CinterForgeVoxel')
    server = workspace / 'CinterForgeServer'
    producer = server / 'cf/ifserver/maintenance/install/blockbench_install.py'
    if not producer.is_file():
        raise RuntimeError(f'IFPlayer Blockbench producer missing: {producer}')
    if str(server) not in sys.path:
        sys.path.insert(0, str(server))
    from cf.ifserver.maintenance.install.blockbench_install import ensure_blockbench
    if refresh or not valid(builds):
        print('[WebApp Voxel setup] Building Blockbench browser source', flush=True)
        ensure_blockbench(workspace, refresh=True)
    if not valid(builds):
        raise RuntimeError('Blockbench browser build is incomplete')


def build(builds: Path, site: Path, release_dir: Path, zip_tree, *, source: Path | None = None) -> dict:
    """Stage and archive source-built Voxel for the shared WebApp."""
    from build_integrated_webapps import copy_source_build
    source = source if source is not None else builds / 'InteractiveFiction/Blockbench/Web'
    if not source.is_dir():
        raise RuntimeError(f'Voxel source-built browser output missing: {source}; run ./Cinter setup web')
    destination = site / 'blockbench'
    result = copy_source_build(source, destination, 'Blockbench')
    archive = 'CinterForgeVoxel-Web-2026.zip'
    if zip_tree is not None:
        zip_tree(destination, release_dir / archive)
    return {'path': 'blockbench', 'marker': 'index.html', **({'zip': archive} if zip_tree is not None else {}), **result}
