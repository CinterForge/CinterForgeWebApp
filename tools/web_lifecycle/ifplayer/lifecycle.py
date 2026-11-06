#!/usr/bin/env python3
"""WebApp-owned IFPlayer Setup -> Build -> Stage -> Test source graph.

All IF maintainer source files have been moved here in one cutover. Producers
may fail until their relocated imports/paths are repaired; no global Server
--update-data fallback is permitted. Browser-only Website setup can inspect
source availability without doing heavyweight IF source acquisition.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
WORKSPACE = ROOT.parents[3]
GRAPH = {
 'setup': (
    ('browser-babylon', 'runtime/pin_ifplayer_browser_libs.py'),
    ('frontend-libs', 'runtime/external_frontend_libs.py'),
    ('frontend-audit', 'runtime/frontend_dependency_audit.py'),
    ('inform-toolchain', 'interactiveFiction/build_if_inform_toolchain.py'),
    ('stories-and-inform', 'interactiveFiction/update_interactive_fiction.py'),
    ('collaboration', 'interactiveFiction/build_if_collaboration.py'),
 ),
 'build': (
    ('story-solutions', 'interactiveFiction/update_interactive_fiction_solutions.py'),
    ('story-product', 'interactiveFiction/build_if_product_bundle.py'),
    ('story-packs', 'interactiveFiction/build_if_packs.py'),
 ),
 'stage': (
    ('stage-stories', 'interactiveFiction/stage_if_story_products.py'),
    ('stage-player', 'interactiveFiction/stage_if_runtime.py'),
 ),
 'test': (
    ('browser-audit', 'runtime/frontend_dependency_audit.py'),
 ),
}


def plan(phase: str, builds: Path) -> list[dict]:
    return [{'owner': 'CinterForgeWebApp', 'phase': phase, 'name': name, 'source': source,
             'exists': (ROOT/source).is_file(),
             'command': [sys.executable, str(ROOT/source), '--repo-root', str(WORKSPACE)]}
            for name, source in GRAPH[phase]]


def execute(phase: str, builds: Path, *, inspect_only: bool = False) -> dict:
    tasks = plan(phase, builds)
    if inspect_only:
        missing = [t['source'] for t in tasks if not t['exists']]
        if missing:
            raise RuntimeError(f'Missing WebApp IFPlayer producer sources: {missing}')
        return {'phase': phase, 'inspected': len(tasks), 'executed': 0}
    completed = []
    for task in tasks:
        task['returncode'] = (subprocess.run(task['command'], cwd=WORKSPACE, check=False).returncode
                              if task['exists'] else 127)
        completed.append(task)
        if task['returncode']:
            break
    output = builds/'Intermediates/InteractiveFiction/OwnerCutover'/f'{phase}.json'
    output.parent.mkdir(parents=True, exist_ok=True)
    result = {'schema': 'cinterforge.ifplayer.owner-cutover.v1', 'phase': phase,
              'ok': len(completed) == len(tasks) and all(t['returncode'] == 0 for t in completed),
              'completed': completed, 'remaining': [t['name'] for t in tasks[len(completed):]]}
    output.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    if not result['ok']:
        raise RuntimeError(f"WebApp IFPlayer {phase} failed at {completed[-1]['name']} — {output}")
    return result


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('phase', choices=tuple(GRAPH))
    p.add_argument('--builds', type=Path, default=WORKSPACE/'Builds')
    p.add_argument('--plan', action='store_true')
    p.add_argument('--inspect-only', action='store_true')
    a = p.parse_args()
    print(json.dumps({'tasks':plan(a.phase, a.builds)} if a.plan else execute(a.phase,a.builds,inspect_only=a.inspect_only), indent=2))
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
