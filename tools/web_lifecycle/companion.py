"""WebApp-owned website integration for the sibling Companion App Clip.

The authored native product stays in Companion; no Xcode build is triggered
by Website Build. WebApp prepares its Apple website association and checks
that bundle identifiers, entitlements and the published artifact agree.
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import shutil


def setup(workspace: Path, builds: Path) -> dict:
    owner = workspace / 'CinterForgeCompanion'
    lifecycle = owner / 'build/appclip/lifecycle.py'
    output = builds / 'websites/content/CinterForgeCompanion/static/.well-known/apple-app-site-association'
    if not lifecycle.is_file():
        raise FileNotFoundError(f'Companion App Clip owner lifecycle missing: {lifecycle}')
    spec = importlib.util.spec_from_file_location('companion_appclip_for_web', lifecycle)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.execute('setup', builds=builds)
    module.execute('stage', builds=builds)
    # Website integration validates only the hosted association and must not
    # claim native App Clip acceptance. Companion's separate `test appclip`
    # requires an actual Xcode build receipt and embedded AppClips/*.app.
    source = builds / 'Companion/Website/static/.well-known/apple-app-site-association'
    staged = builds / 'Companion/Staged/AppClip/apple-app-site-association'
    if not staged.is_file() or staged.read_bytes() != source.read_bytes():
        raise RuntimeError('Companion staged App Clip association differs from website source')
    data = json.loads(source.read_text(encoding='utf-8'))
    if 'TAN2T5524R.com.cinterforge.ar.Clip' not in data['appclips']['apps']:
        raise RuntimeError('Companion App Clip AASA identity mismatch')
    output.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, output)
    return {'association': str(output), 'app_clip': data['appclips']['apps'][0]}
