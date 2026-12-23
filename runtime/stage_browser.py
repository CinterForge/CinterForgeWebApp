"""Assemble only reviewed browser components in the existing Hugo output.
Never embed the desktop Plugins loader, private Projects, user Assets or models.
Optional missing owner builds are reported, not replaced by invented UI.
"""
import argparse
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

def stage(builds,site,hugo):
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
    for path in site.rglob('*'):
        if path.is_symlink(): raise RuntimeError('Staging output must not contain symlinks: '+str(path.relative_to(site)))
        if path.is_file() and (path.name.startswith('.') or path.suffix.lower() in ('.py','.php','.sqlite','.sqlite3','.db','.pem','.key','.p8','.sh','.ps1','.gguf')):
            path.unlink()
    (site/'cinterforge-staging-components.json').write_text(json.dumps(ready,indent=2)+'\n')
    print('[Staging] browser component readiness: '+json.dumps(ready),flush=True)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--builds',type=Path,required=True);p.add_argument('--site',type=Path,required=True);p.add_argument('--hugo',required=True);a=p.parse_args();stage(a.builds,a.site,a.hugo)
