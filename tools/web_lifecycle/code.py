"""Code browser lifecycle: consume the maintained IFPlayer/Code producer sources."""
from __future__ import annotations

from pathlib import Path
import sys


def valid(builds: Path) -> bool:
    web = builds / 'InteractiveFiction/CodeOSS/Web'
    return all((web / name).is_file() for name in (
        'out/vs/code/browser/workbench/workbench.html',
        'out/vs/code/browser/workbench/workbench.css',
        'out/vs/code/browser/workbench/workbench.js',
        'out/nls.messages.js'))


def setup(workspace: Path, builds: Path, *, refresh: bool = False) -> None:
    if not (workspace / 'CinterForgeCode').is_dir():
        raise RuntimeError('Code browser source checkout missing: CinterForgeCode')
    server = workspace / 'CinterForgeServer'
    producer = server / 'cf/ifserver/maintenance/install/codeoss_install.py'
    if not producer.is_file():
        raise RuntimeError(f'IFPlayer Code producer missing: {producer}')
    if str(server) not in sys.path:
        sys.path.insert(0, str(server))
    from cf.ifserver.maintenance.install.codeoss_install import ensure_codeoss, validate_codeoss_web
    output = builds / 'InteractiveFiction/CodeOSS/Web'
    should_build = refresh or not valid(builds)
    if not should_build:
        try:
            validate_codeoss_web(output)
        except (OSError, RuntimeError) as error:
            print(f'[WebApp Code setup] Cached CodeOSS invalid: {error}', flush=True)
            should_build = True
    if should_build:
        print('[WebApp Code setup] Building CodeOSS browser source', flush=True)
        ensure_codeoss(workspace, refresh=True)
    validate_codeoss_web(output)
    if not valid(builds):
        raise RuntimeError(f'Code source build missing required browser assets: {output}')


def build(builds: Path, site: Path, release_dir: Path, zip_tree) -> dict:
    """Stage and archive the source-built Code Web workbench for Hugo."""
    from build_integrated_webapps import copy_source_build
    name = 'CodeOSS'
    source = builds / 'InteractiveFiction/CodeOSS/Web'
    if not source.is_dir():
        raise RuntimeError(f'Code source-built browser output missing: {source}; run ./Cinter setup web')
    destination = site / 'codeoss'
    result = copy_source_build(source, destination, name)
    archive = 'CinterForgeCode-Web-2026.zip'
    zip_tree(destination, release_dir / archive)
    return {'path': 'codeoss', 'marker': 'out/vs/code/browser/workbench/workbench.html',
            'zip': archive, **result}
