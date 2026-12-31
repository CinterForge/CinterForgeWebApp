"""Assemble only reviewed browser components in the existing Hugo output.
Never embed the desktop Plugins loader, private Projects, user Assets or models.
Optional missing owner builds are reported, not replaced by invented UI.
"""
import argparse
import os
from pathlib import Path
import shutil
import sys
import json
import subprocess
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT.parent/'CinterForgeServer'))
sys.path.insert(0,str(ROOT/'tools'))
from build_integrated_webapps import (bundle_terminal_games,bundle_approved_if_games,
    bundle_browser_dialogue,bundle_browser_faq,bundle_identifire_renderers,IDENTIFIRE_RENDERERS)
from web_lifecycle import code,voxel,creative_tools

def prepare_private_assets(site):
    """Filter the exclusively owned candidate, never the producer's build."""
    from cf.hosted.cloudflare_account import staging_asset_excluded
    from ServerSDK.Common.Hosting.filesystem import remove_generated_tree

    # Reject links even inside excluded subtrees before removing anything.
    for path in site.rglob('*'):
        if path.is_symlink():
            raise RuntimeError('Staging output must not contain symlinks: '+str(path.relative_to(site)))

    def fail(error):
        raise error

    # Prune entire excluded subtrees, not just dot-prefixed file basenames.
    # All component producers (including Hugo) feed this same final policy.
    for root, directories, files in os.walk(site, onerror=fail):
        root = Path(root)
        for name in directories[:]:
            if staging_asset_excluded((name,), directory=True):
                remove_generated_tree(root / name)
                directories.remove(name)
        for name in files:
            if staging_asset_excluded((name,)):
                (root / name).unlink()


def stage(builds,site,hugo, *, private_staging=False):
    if not (site/'index.html').is_file(): raise RuntimeError('Hugo staging output is missing')
    ready={}
    def component(name,relative,build,required=False):
        target=site/relative
        try:
            build()
            ready[name]=True
        except (OSError,RuntimeError,ValueError,ImportError,subprocess.CalledProcessError) as exc:
            if target.is_dir(): shutil.rmtree(target)
            elif target.exists(): target.unlink()
            if required: raise
            ready[name]=False
            print('[Staging] '+name+' unavailable: '+str(exc),flush=True)
    component('Terminal','terminal-games',lambda:bundle_terminal_games(ROOT,site/'terminal-games',local=False),True)
    component('Code','codeoss',lambda:code.build(builds,site,site,None))
    component('Approved games','codeoss/if',lambda:bundle_approved_if_games(builds,site/'codeoss/if'))
    component('RiveScript','cinter/dialogue',lambda:bundle_browser_dialogue(builds,site/'cinter/dialogue'))
    component('Cinter FAQ','cinter/faq.json',lambda:bundle_browser_faq(ROOT,site/'cinter/faq.json'))
    component('Blockbench','blockbench',lambda:voxel.build(builds,site,site,None))
    component('Media browser','creative-suite/media-encoder',lambda:creative_tools.build_converter(builds,site))
    component('Terrain Atelier','terrain-atelier',lambda:creative_tools.build_terrain(ROOT.parent,site,hugo))
    component('Identifire','identifire/renderers',lambda:bundle_identifire_renderers(ROOT,site/'identifire/renderers'))
    for name in IDENTIFIRE_RENDERERS:
        for folder in ('Templates/Output','Catalog/Templates'):
            candidate=builds/folder/(name+'.jpg')
            if candidate.is_file() and not candidate.is_symlink() and candidate.resolve().is_relative_to(builds.resolve()):
                target=site/'identifire/templates'/(name+'.jpg');target.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(candidate,target);break
    if not private_staging:
        for path in site.rglob('*'):
            if path.is_symlink(): raise RuntimeError('Staging output must not contain symlinks: '+str(path.relative_to(site)))
            if path.is_file() and (path.name.startswith('.') or path.suffix.lower() in ('.py','.php','.sqlite','.sqlite3','.db','.pem','.key','.p8','.sh','.ps1','.gguf')):
                path.unlink()
    else:
        prepare_private_assets(site)
        # Reuse the portable public catalog and initialization dispatcher. Only
        # read reviewed public metadata; never inspect a local Builds catalog.
        from cf.hosted.cloudflare_account import _RUNTIME_ASSETS
        import CinterRuntime as runtime
        if os.environ.get('CINTERFORGE_LOCAL_BUILDS') or runtime._builds_root() is not None:
            raise RuntimeError('Private staging cannot publish a local Builds catalog')
        runtime._LOCAL_SITE = site
        for route, target in _RUNTIME_ASSETS.items():
            status, _, payload = runtime.dispatch(route, 'GET')
            if status != 200:
                raise RuntimeError(f'Cannot stage public browser metadata: {route} HTTP {status}')
            value = json.loads(payload)
            if route in ('/api/initialize','/api/capabilities','/api/health'):
                value.update(execution_mode='website', entitlement_policy='account', local_preview=False)
            destination = site / target.lstrip('/')
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(json.dumps(value, ensure_ascii=False)+'\n',encoding='utf-8')
            if route == '/api/initialize':
                # Same authored app-mode configuration; do not expose private
                # workspace catalog or session data through the public boot.
                public = {key: value[key] for key in (
                    'app_mode','execution_mode','entitlement_policy','local_preview',
                    'workspace_buttons','status_bar','help_button','cinter_button',
                    'helper_overlay','build_mode','machine_name','platform') if key in value}
                public.update(default_workspace='Universe', help_button=False, cinter_button=False,
                              templates=[], current_number=0, steam_id_hashed='')
                (destination.parent/'public-initialize.json').write_text(json.dumps(public,ensure_ascii=False)+'\n',encoding='utf-8')
    (site/'cinterforge-staging-components.json').write_text(json.dumps(ready,indent=2)+'\n')
    print('[Staging] browser component readiness: '+json.dumps(ready),flush=True)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--builds',type=Path,required=True);p.add_argument('--site',type=Path,required=True);p.add_argument('--hugo',required=True);p.add_argument('--private-staging',action='store_true');a=p.parse_args();stage(a.builds,a.site,a.hugo,private_staging=a.private_staging)
