"""Code browser lifecycle: consume Terminal’s maintained CinterForgeCode producer."""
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
    terminal = workspace / 'CinterForgeTerminal'
    owner = terminal / 'host/codeoss/producer.py'
    if not owner.is_file():
        raise RuntimeError(f'Maintained Code browser producer missing: {owner}')
    if str(terminal) not in sys.path:
        sys.path.insert(0, str(terminal))
    from host.codeoss import producer
    from host.lifecycle.assets_dependency import provision_asset_dependencies

    if Path(producer.__file__).resolve() != owner.resolve():
        raise RuntimeError(f'Unexpected Code browser producer: {producer.__file__}; expected {owner}')
    output = builds / 'InteractiveFiction/CodeOSS/Web'
    actual = producer.codeoss_web_root(workspace)
    if actual.resolve() != output.resolve():
        raise RuntimeError(f'Code browser producer output mismatch: {actual}; expected {output}')

    # Use the same maintained fork and Setup receipts as native Terminal.
    # The historical Server IFPlayer producer owns a different runtime and
    # validates a different upstream extension inventory/bootstrap format.
    # Both stage the same Server-owned CinterForge extension.
    print('[WebApp Code setup] Preparing maintained CinterForgeCode dependencies', flush=True)
    provision_asset_dependencies(builds)
    producer.provision_codeoss(workspace, force=refresh)
    print('[WebApp Code setup] Building maintained CinterForgeCode browser product', flush=True)
    producer.ensure_codeoss(workspace, force=refresh)
    producer.validate_codeoss_web(output)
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
    if zip_tree is not None:
        zip_tree(destination, release_dir / archive)
    return {'path': 'codeoss', 'marker': 'out/vs/code/browser/workbench/workbench.html',
            **({'zip': archive} if zip_tree is not None else {}), **result}
