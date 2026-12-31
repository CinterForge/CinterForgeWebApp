#!/usr/bin/env python3
"""Offline regression for the one-WebApp / three-component release contract."""
from __future__ import annotations

import hashlib
import errno
import json
from pathlib import Path
import shutil
import tempfile
import unittest
import zipfile
from unittest.mock import patch
from types import SimpleNamespace

from build_integrated_webapps import build as build_components, IDENTIFIRE_RENDERERS
from web_lifecycle import creative_tools
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'runtime'))
from package import build as build_webapp
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'CinterForgeServer'))
from cf.hosted.store_catalog import load_catalog, public_catalog_json, catalog_path


class WebAppReleaseContract(unittest.TestCase):
    def test_terminal_starts_at_prompt_and_launches_only_on_command(self):
        import subprocess
        node = shutil.which('node')
        if not node:
            self.skipTest('Node unavailable')
        owner = Path(__file__).resolve().parents[2]/'CinterForgeTerminal/webapp'
        harness = r"""
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=process.argv[1], events=[], output=[];
const state={browserOnly:true,acceptUI:false,ownerURL:p=>'http://localhost:20380/terminal-games/'+p,
  setWindowsApplicationMenus(){},async initializeApplicationMenus(){events.push('menus')},
  initializeMachineMenus(){events.push('machines')},async openSession(id){events.push(id)},
  notice(s){events.push(s)},async nativeEvent(){},api(){throw Error('native transport forbidden')},
  macCatalog:new Map(),profiles:[]};
const catalog={schema:'cinterforge.terminal.browser-games.v1',games:[{id:'lobby',title:'Lobby',url:'projects/STORY-Lobby/index.html'},{id:'other',title:'Other',url:'https://example.test/other/index.html'}]};
const styles=JSON.parse(fs.readFileSync(path.join(root,'data/terminal_styles.json'),'utf8'));
const mac=JSON.parse(fs.readFileSync(path.join(root,'data/mac_games.json'),'utf8'));
const document={documentElement:{setAttribute(){}},visibilityState:'visible'};
const window={CinterForgeClientState:state,addEventListener(){}};
const ctx=vm.createContext({window,document,URL,console,location:{origin:'http://localhost:20380'},localStorage:{getItem(){return null}},setInterval(){},fetch:async url=>({ok:true,json:async()=>url.endsWith('terminal_styles.json')?styles:url.endsWith('mac_games.json')?mac:catalog})});
for(const file of ['client/CinterForgeCommands.js','CinterForgeTerminal.js']) vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),ctx,{filename:file});
(async()=>{await new Promise(setImmediate);assert.deepEqual(events,['menus','machines','modern']);
  const tab={browserDraft:'',display:{push(s){output.push(s)},reset(){}}};
  state.browserCommandInput(tab,'games\r\n');await tab.browserCommands;assert.match(output.join(''),/Other/);
  state.browserCommandInput(tab,'play other\r');await tab.browserCommands;assert.equal(events.at(-1),'published-other');
  state.browserCommandInput(tab,'echo secret\r');await tab.browserCommands;assert.match(output.join(''),/Unknown game/);
  assert.ok(state.macCatalog.size>0);
})().catch(e=>{console.error(e);process.exitCode=1});
"""
        subprocess.run([node,'-e',harness,str(owner)],check=True,timeout=15)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='webapp-bundle-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.repo = self.root / 'CinterForgeWebApp'
        faq_dir = self.repo / 'tools/faq'
        faq_dir.mkdir(parents=True)
        shutil.copy2(Path(__file__).resolve().parents[1] / 'tools/faq/cinter_faq.csv', faq_dir / 'cinter_faq.csv')
        self.builds = self.root / 'Builds'
        self.vendor = self.repo / 'static/Code/Libs/CinterForgeVendor'
        self.vendor.mkdir(parents=True)
        self.site = self.builds / 'websites/dev'
        self.site.mkdir(parents=True)
        (self.site / 'index.html').write_text('<html>WebApp</html>')
        # Plugins Setup/Build/Stage creates an explicit public-safe catalog.
        # Draft and private CONV FAQs never enter this browser stage.
        plugin_stage = self.builds / 'Intermediates/Plugins/FAQ/Approved'
        plugin_stage.mkdir(parents=True)
        (plugin_stage / 'catalog.json').write_text(json.dumps({
            'schema': 'cinterforge.plugins.browser-packs.v1', 'packs': []
        }))
        # IFPlayer's Blockify implementation must remain when Converter is absent.
        blockify = self.site / 'Code/IFPlayer/Runtime/Engine/Asset/Blockify'
        blockify.mkdir(parents=True)
        (blockify / 'CIFBlockify.js').write_text('class CIFBlockify {}')
        corporate = self.builds / 'websites/site'
        for route in ('index.html', 'products/cinterforge-desktop/index.html',
                      'technology/index.html', 'technology/cinterforgeos/index.html',
                      'websites/dev/index.html'):
            target = corporate / route
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text('<html>Site</html>')
        runtime_dir = self.repo / 'runtime'
        runtime_dir.mkdir()
        shutil.copy2(Path(__file__).resolve().parents[1] / 'runtime/CinterRuntime.py',
                     runtime_dir / 'CinterRuntime.py')
        # Build products are generated OUTSIDE source, under shared Builds.
        for tool, files in {
            'CodeOSS': {
                'out/vs/code/browser/workbench/workbench.html': b'Code',
                'out/vs/code/browser/workbench/workbench.css': b'css',
                'out/vs/code/browser/workbench/workbench.js': b'js',
                'out/nls.messages.js': b'nls',
            },
            'Blockbench': {'index.html': b'Voxel', 'dist/bundle.js': b'bundle'},
        }.items():
            for name, content in files.items():
                output = self.builds / 'InteractiveFiction' / tool / 'Web' / name
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_bytes(content)

        # Use actual Converter-authored frontend source to exercise the owner
        # artifact consumer; the native bridge is never packaged in the site.
        source_root = Path(__file__).resolve().parents[2]
        for relative in IDENTIFIRE_RENDERERS.values():
            target = self.root / 'CinterForgePlugins' / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source_root / 'CinterForgePlugins' / relative, target)
        shutil.copytree(source_root / 'CinterForgeTerminal/webapp', self.root / 'CinterForgeTerminal/webapp',
                        ignore=shutil.ignore_patterns('__pycache__', '.DS_Store'))
        artifact = self.builds / creative_tools.CONVERTER
        shutil.copytree(source_root / 'CinterForgeConverter/web', artifact / 'frontend')
        (artifact / 'ConverterAPI.py').write_text('# local backend, not browser content')
        (artifact / 'frontend/vendor').mkdir()
        for name in ('babylon.js', 'babylonjs.loaders.min.js'):
            (artifact / 'frontend/vendor' / name).write_text('standalone Babylon')
            target = self.site / creative_tools.BABYLON / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text('shared Babylon')
        (artifact / 'manifest.json').write_text(json.dumps({
            'schema': 'cinterforge.cfconverter.v1', 'key': 'cfconverter',
            'version': '2026', 'frontend': 'frontend',
            'source_files': {p.relative_to(artifact).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                             for p in artifact.rglob('*') if p.is_file()}
        }))
        shutil.copytree(source_root / 'cinterforge-craftmaster/terrain/studio',
                        self.root / 'cinterforge-craftmaster/terrain/studio',
                        ignore=shutil.ignore_patterns('public', '.hugo_build.lock'))
        # Offline unit test of the consumer, not a claim of a real Hugo build.
        # Emulate Hugo's output using this specific static authored template.
        def terrain_hugo(command, **kwargs):
            self.assertEqual(command[0], '/fixture/hugo')
            source = Path(command[command.index('--source') + 1])
            output = Path(command[command.index('--destination') + 1])
            shutil.copytree(source / 'static', output)
            shutil.copy2(source / 'layouts/index.html', output / 'index.html')
        self.terrain_hugo = terrain_hugo

    def build_components(self):
        with patch.object(creative_tools.subprocess, 'run', side_effect=self.terrain_hugo), patch('build_integrated_webapps.published_lobby_url', return_value=''):
            return build_components(self.repo, self.builds, hugo='/fixture/hugo')

    def test_collection_catalog_stages_current_bytes_without_touching_source(self):
        from build_integrated_webapps import stage_collection_catalog
        paths = ('Code/Workspaces/Collection/cinterforge_packs.json', 'data/cinterforge_packs.json')
        snapshots = [self.repo / 'static' / paths[0], self.repo / paths[1]]
        for path in snapshots:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('{"packs": []}')
        source = self.builds / 'Intermediates/Packs/manifest.json'
        source.parent.mkdir(parents=True)
        source.write_text(json.dumps({'count': 1, 'packs': [{'content_id': 'PACK-Test', 'size_bytes': 123}]}))
        result = self.build_components()
        self.assertEqual(result['collection_catalog']['sha256'], hashlib.sha256(source.read_bytes()).hexdigest())
        targets = [self.site / rel for rel in paths]
        self.assertTrue(all(p.read_bytes() == source.read_bytes() for p in targets))
        times = [p.stat().st_mtime_ns for p in targets]
        stage_collection_catalog(self.builds, self.site, required=True)
        self.assertEqual(times, [p.stat().st_mtime_ns for p in targets])
        source.write_text(json.dumps({'count': 1, 'packs': [{'content_id': 'PACK-Test', 'size_bytes': 124}]}))
        stage_collection_catalog(self.builds, self.site, required=True)
        self.assertTrue(all(p.read_bytes() == source.read_bytes() for p in targets))
        self.assertTrue(all(p.read_text() == '{"packs": []}' for p in snapshots))
        source.unlink()
        with self.assertRaisesRegex(RuntimeError, 'Canonical Pack catalog missing'):
            stage_collection_catalog(self.builds, self.site, required=True)

    def test_local_catalog_contract_preserves_previous_site_on_mismatch(self):
        from build_integrated_webapps import build_local, stage_collection_catalog
        source = self.builds / 'Intermediates/Packs/manifest.json'
        source.parent.mkdir(parents=True)
        source.write_text(json.dumps({'count': 1, 'packs': [{'content_id': 'PACK-Test'}]}))
        expected = hashlib.sha256(source.read_bytes()).hexdigest()
        destination = self.builds / 'Intermediates/CinterForgeTerminal/Dev/WebApp'
        destination.mkdir(parents=True)
        marker = destination / 'previous.txt'
        marker.write_text('previous')
        owner = Path(__file__).resolve().parents[1]
        for name in ('Code/CinterForge.js', 'Code/Workspaces/Workspaces.json'):
            target = self.repo / 'static' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(owner / 'static' / name, target)
        icon = self.repo / 'Assets/svg/arrowRight.svg'
        icon.parent.mkdir(parents=True)
        shutil.copy2(owner / 'Assets/svg/arrowRight.svg', icon)
        def assemble(repo, builds, site, **kwargs):
            for name in ('Code/CinterForge.js', 'Code/Workspaces/Workspaces.json'):
                target = site / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(repo / 'static' / name, target)
            (site / 'index.html').write_text('<svg><symbol id="icon-arrowright"></symbol></svg>')
            receipt = stage_collection_catalog(builds, site, required=True)
            return {'collection_catalog': receipt}
        with patch('build_integrated_webapps.build', side_effect=assemble), patch('subprocess.run') as hugo:
            with self.assertRaisesRegex(RuntimeError, 'Canonical Pack catalog changed'):
                build_local(self.repo, self.builds, destination, hugo='/fixture/hugo', collection_catalog_sha256='0'*64)
            hugo.assert_not_called()
            self.assertTrue(marker.is_file())
            with patch('build_integrated_webapps.build', return_value={'collection_catalog': {'sha256': expected}}):
                with self.assertRaisesRegex(RuntimeError, 'candidate catalog mismatch'):
                    build_local(self.repo, self.builds, destination, hugo='/fixture/hugo', collection_catalog_sha256=expected)
            self.assertTrue(marker.is_file())
            build_local(self.repo, self.builds, destination, hugo='/fixture/hugo', collection_catalog_sha256=expected)
        self.assertFalse(marker.exists())
        for relative in ('Code/Workspaces/Collection/cinterforge_packs.json', 'data/cinterforge_packs.json'):
            self.assertEqual((destination / 'websites/dev' / relative).read_bytes(), source.read_bytes())

    def test_plugins_stage_missing_fails_closed(self):
        (self.builds / 'Intermediates/Plugins/FAQ/Approved/catalog.json').unlink()
        with self.assertRaisesRegex(RuntimeError, 'Plugins browser staging missing'):
            self.build_components()

    def test_plugins_stage_rejects_unlisted_private_pack(self):
        stage = self.builds / 'Intermediates/Plugins/FAQ/Approved'
        (stage / 'CONV-HOPE').mkdir()
        (stage / 'CONV-HOPE/faq.json').write_text('private')
        with self.assertRaisesRegex(RuntimeError, 'Unreviewed file'):
            self.build_components()

    def test_existing_collection_cinter_forge_modes_remain_loaded(self):
        # The first three website demos are modes of ONE WebApp, not new
        # standalone Hugo products. Preserve their source and load ordering.
        source = Path(__file__).resolve().parents[1]
        loader = (source / 'layouts/partials/loaders/jsCodeFiles.html').read_text()
        for mode in ('Collection', 'Cinter', 'Forge'):
            script = f'static/Code/Workspaces/{mode}/{mode}.js'
            self.assertTrue((source / script).is_file())
            self.assertIn(script, loader)
        self.assertIn('static/Code/CinterForge.js', loader)
        self.assertTrue((source / 'static/Code/CinterForge.js').is_file())
        self.assertFalse((source / 'static/Code/Cinter.js').exists())

    def test_webapp_packages_verified_creative_tools(self):
        built = self.build_components()
        self.assertEqual(set(built['components']), {'CodeOSS', 'Blockbench', 'Converter', 'TerrainAtelier'})
        packaged = build_webapp(self.repo, self.builds)
        release = json.loads((packaged / 'manifest.json').read_text())
        self.assertEqual(release['embedded'], ['CodeOSS', 'Voxel/Blockbench', 'Converter', 'TerrainAtelier'])
        self.assertEqual(release['launchable_webapps'], ['CinterForgeWebApp'])
        self.assertFalse((packaged / 'runtime/cfconverter').exists())
        for component in ('codeoss/out/vs/code/browser/workbench/workbench.html',
                          'blockbench/index.html'):
            self.assertTrue((packaged / 'websites/dev' / component).is_file())
        converter = packaged / 'websites/dev/creative-suite/media-encoder'
        self.assertTrue((converter / 'MediaEncoder/index.html').is_file())
        self.assertTrue((converter / 'DataSources/index.html').is_file())
        self.assertFalse((converter / 'ConverterAPI.py').exists())
        self.assertFalse((converter / 'vendor').exists())
        self.assertFalse((converter / 'desktop').exists())
        self.assertIn('../../../Code/Libs/Babylon/9.26.1/babylon.js',
                      (converter / 'Blockify/index.html').read_text())
        terrain = packaged / 'websites/dev/terrain-atelier/index.html'
        self.assertTrue(terrain.is_file())
        self.assertIn('../Code/Libs/Babylon/9.26.1/babylon.js', terrain.read_text())
        self.assertNotIn('cdn.babylonjs.com', terrain.read_text())
        self.assertTrue((packaged / 'websites/dev/Code/IFPlayer/Runtime/Engine/Asset/Blockify/CIFBlockify.js').is_file())
        self.assertEqual(len(list((self.builds / 'WebApps/Components').glob('*.zip'))), 2)

    def test_no_model_faq_is_built_and_packaged(self):
        built = self.build_components()
        self.assertEqual(built['faq']['entries'], 12)
        faq = json.loads((self.site / 'cinter/faq.json').read_text())
        self.assertEqual(faq['schema'], 'cinterforge.faq.browser.v1')
        self.assertTrue(any(item['id'] == 'games' for item in faq['entries']))
        packaged = build_webapp(self.repo, self.builds)
        self.assertTrue((packaged / 'websites/dev/cinter/faq.json').is_file())
        self.assertTrue((packaged / 'websites/dev/plugins/catalog.json').is_file())

    def test_no_model_faq_rejects_unsafe_links_and_duplicate_ids(self):
        csv_path = self.repo / 'tools/faq/cinter_faq.csv'
        source = csv_path.read_text()
        csv_path.write_text(source.replace('/products/cinterforge-desktop/', '//unsafe.example/', 1))
        with self.assertRaisesRegex(RuntimeError, 'Invalid browser FAQ'):
            self.build_components()
        csv_path.write_text(source)

    def test_approved_if_sources_and_stories_are_packaged(self):
        project = self.root / 'CinterForge/Projects/STORY-Test/Source'
        env = patch.dict('os.environ', {'CINTERFORGE_ROOT': str(self.root / 'CinterForge'),
                                       'CINTERFORGE_PROJECTS_ROOT': ''})
        env.start()
        self.addCleanup(env.stop)
        project.mkdir(parents=True)
        (project / 'story.ni').write_text('Test by Tester.\nThe Test Room is a room.\n')
        game_dir = project.parent / 'Story'
        game_dir.mkdir()
        (game_dir / 'story.z8').write_bytes(bytes([8]) + bytes(63))
        approvals = self.builds / 'InteractiveFiction/CodeDemo/approved_games.json'
        approvals.parent.mkdir(parents=True)
        approvals.write_text(json.dumps({'schema':'cinterforge.if.demo.approved.v1','games':[
            {'story_id':'STORY-Test','title':'Test Story','license':'Test License',
             'redistribution_approved':True,'source_file':'story.ni','story_file':'story.z8'}]}))
        self.build_components()
        manifest = json.loads((self.site / 'codeoss/if/games.json').read_text())
        self.assertEqual([item['id'] for item in manifest['games']], ['STORY-Test'])
        self.assertTrue((self.site / 'codeoss/if/games/STORY-Test/story.ni').is_file())
        self.assertTrue((self.site / 'codeoss/if/games/STORY-Test/story.z8').is_file())
        packaged = build_webapp(self.repo, self.builds)
        self.assertTrue((packaged / 'websites/dev/codeoss/if/games/STORY-Test/story.z8').is_file())

    def test_if_demo_disallows_zork_even_with_approval(self):
        approvals = self.builds / 'InteractiveFiction/CodeDemo/approved_games.json'
        approvals.parent.mkdir(parents=True)
        approvals.write_text(json.dumps({'schema':'cinterforge.if.demo.approved.v1','games':[
            {'story_id':'STORY-Zork','title':'Zork','license':'test',
             'redistribution_approved':True,'source_file':'story.ni','story_file':'story.z8'}]}))
        with self.assertRaisesRegex(RuntimeError, 'not approved for redistribution'):
            self.build_components()

    def test_finder_metadata_is_excluded_and_archive_hashes_match(self):
        # macOS Finder can rewrite these while Hugo mounts the WebApp output.
        # The release must not hash or archive host-local Finder metadata.
        self.build_components()
        for folder in (self.site, self.builds / 'websites/site',
                       self.builds / 'websites/site/websites/dev'):
            folder.mkdir(parents=True, exist_ok=True)
            (folder / '.DS_Store').write_bytes(b'first')
            (folder / '._index.html').write_bytes(b'AppleDouble')
            (folder / '__MACOSX').mkdir(exist_ok=True)
            (folder / '__MACOSX/._temporary').write_bytes(b'metadata')
        packaged = build_webapp(self.repo, self.builds)
        manifest = json.loads((packaged / 'manifest.json').read_text())
        archive = self.builds / 'CreativeSuite/Zipped/CinterForgeWebApp-2026.zip'
        with zipfile.ZipFile(archive) as bundle:
            paths = {p.filename.removeprefix('2026/'): p for p in bundle.infolist()}
            self.assertEqual(set(paths), set(manifest['files']) | {'manifest.json'})
            self.assertFalse(any('.DS_Store' in name or '._' in name or
                                 '__MACOSX' in name for name in paths))
            for name, digest in manifest['files'].items():
                self.assertEqual(hashlib.sha256(bundle.read(paths[name])).hexdigest(), digest)
        self.assertFalse((packaged / 'websites/site/websites/dev/.DS_Store').exists())
        # A Finder update after the package was emitted cannot alter the ZIP.
        (self.builds / 'websites/site/websites/dev/.DS_Store').write_bytes(b'second')
        with zipfile.ZipFile(archive) as bundle:
            self.assertEqual(set(p.filename.removeprefix('2026/') for p in bundle.infolist()),
                             set(manifest['files']) | {'manifest.json'})

    def test_repeat_build_is_safe_when_finder_mutates_old_release_during_cleanup(self):
        # On macOS the old package may receive .DS_Store after rmtree has
        # enumerated a directory. That must never invalidate the new release
        # or leave a .previous-build gate that breaks the next Build.
        self.build_components()
        package = build_webapp(self.repo, self.builds)
        old_manifest = json.loads((package / 'manifest.json').read_text())
        original_rmtree = shutil.rmtree
        failures = []
        retired_root = self.builds / 'Intermediates/WebApps/Retired'

        def concurrent_finder_write(path, *args, **kwargs):
            directory = Path(path)
            if directory.parent == retired_root and not failures:
                (directory / 'websites/dev/.DS_Store').write_bytes(b'Finder changed it')
                failures.append(directory)
                raise OSError(errno.ENOTEMPTY, 'Directory not empty', str(directory))
            return original_rmtree(path, *args, **kwargs)

        with patch('package.shutil.rmtree', side_effect=concurrent_finder_write):
            rebuilt = build_webapp(self.repo, self.builds)
        self.assertEqual(rebuilt, package)
        self.assertEqual(len(failures), 1)
        self.assertTrue(failures[0].exists())
        new_manifest = json.loads((rebuilt / 'manifest.json').read_text())
        self.assertEqual(new_manifest, old_manifest)
        archive = self.builds / 'CreativeSuite/Zipped/CinterForgeWebApp-2026.zip'
        with zipfile.ZipFile(archive) as bundle:
            self.assertEqual({entry.filename.removeprefix('2026/') for entry in bundle.infolist()},
                             set(new_manifest['files']) | {'manifest.json'})
            for path, digest in new_manifest['files'].items():
                self.assertEqual(hashlib.sha256(bundle.read('2026/' + path)).hexdigest(), digest)
        # Next build reclaims the retired package. No manual cleanup needed.
        build_webapp(self.repo, self.builds)
        self.assertFalse(failures[0].exists())
        self.assertFalse(package.with_name(package.name + '.previous-build').exists())

    def test_packaging_failure_keeps_previous_release_and_zip(self):
        self.build_components()
        package = build_webapp(self.repo, self.builds)
        before = (package / 'manifest.json').read_bytes()
        archive = self.builds / 'CreativeSuite/Zipped/CinterForgeWebApp-2026.zip'
        archive_hash = hashlib.sha256(archive.read_bytes()).hexdigest()
        with patch('package.zip_tree', side_effect=RuntimeError('simulated archive failure')):
            with self.assertRaisesRegex(RuntimeError, 'simulated archive failure'):
                build_webapp(self.repo, self.builds)
        self.assertEqual((package / 'manifest.json').read_bytes(), before)
        self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), archive_hash)

    def test_setup_reuses_converter_without_invoking_owner_build(self):
        with patch('subprocess.run', side_effect=AssertionError('Unexpected producer invocation')):
            creative_tools.setup(self.root, self.builds)
        self.assertTrue((self.builds / creative_tools.CONVERTER / 'manifest.json').is_file())

    def test_converter_hash_mismatch_fails_before_copy(self):
        artifact = self.builds / creative_tools.CONVERTER / 'frontend/MediaEncoder/app.js'
        artifact.write_text('modified after owner build')
        with self.assertRaisesRegex(RuntimeError, 'Converter Web hash mismatch'):
            self.build_components()
        self.assertFalse((self.site / creative_tools.CONVERTER_ROUTE).exists())

    def test_missing_converter_output_fails_closed(self):
        (self.builds / creative_tools.CONVERTER / 'manifest.json').unlink()
        with self.assertRaisesRegex(RuntimeError, 'Converter Web build missing'):
            creative_tools.setup(self.root, self.builds)

    def test_converter_vendor_artifact_does_not_ship(self):
        # Hugo copies the complete vendor directory: remove only Converter from
        # the candidate release, while retaining authored sources unchanged.
        candidate = self.site / 'Code/Libs/CinterForgeVendor'
        candidate.mkdir(parents=True)
        (candidate / 'Converter-Web.cflib').write_bytes(b'old executable')
        (candidate / 'vendor_manifest.json').write_text('{"tools": [{"tool":"Converter"}]}')
        old_route = self.site / 'creative-suite/media-encoder'
        old_route.mkdir(parents=True)
        (old_route / 'index.html').write_text('old')
        self.build_components()
        self.assertFalse(candidate.exists())
        self.assertTrue((old_route / "MediaEncoder/index.html").is_file())
        self.assertNotEqual((old_route / "index.html").read_text(), "old")

    def test_web_setup_plugins_use_browser_only_not_full_rag_acquisition(self):
        from web_lifecycle import plugins
        owner = self.root / 'CinterForgePlugins'
        owner.mkdir(exist_ok=True)
        (owner / 'lifecycle.py').write_text('# fixture owner')
        with patch.object(plugins.subprocess, 'run') as run:
            plugins.setup(self.root, self.builds)
        self.assertEqual(run.call_count, 4)
        commands = [call.args[0] for call in run.call_args_list]
        self.assertEqual([command[2] for command in commands], ['setup', 'build', 'stage', 'test'])
        self.assertEqual(commands[0][-2:], ['--scope', 'browser'])
        self.assertTrue(all(command[-2:] == ['--scope', 'browser'] for command in commands[1:]))
        self.assertTrue(all('--repo-root' in command for command in commands))

    def test_web_setup_detects_component_outputs_in_builds(self):
        from web_setup import _valid_web
        self.assertTrue(_valid_web(self.builds, 'CodeOSS'))
        self.assertTrue(_valid_web(self.builds, 'Blockbench'))
        (self.builds / 'InteractiveFiction/Blockbench/Web/dist/bundle.js').unlink()
        self.assertFalse(_valid_web(self.builds, 'Blockbench'))

    def test_web_setup_uses_maintained_code_owner_and_matching_output(self):
        from unittest.mock import Mock
        from web_lifecycle import code

        terminal = self.root / 'CinterForgeTerminal'
        owner = terminal / 'host/codeoss/producer.py'
        owner.parent.mkdir(parents=True)
        owner.write_text('# maintained owner fixture')
        (self.root / 'CinterForgeCode').mkdir()
        expected = self.builds / 'InteractiveFiction/CodeOSS/Web'
        calls = Mock()
        producer = SimpleNamespace(
            __file__=str(owner),
            codeoss_web_root=Mock(return_value=expected),
            provision_codeoss=calls.provision_codeoss,
            ensure_codeoss=calls.ensure_codeoss,
            validate_codeoss_web=calls.validate_codeoss_web,
        )
        modules = {
            'host': SimpleNamespace(),
            'host.codeoss': SimpleNamespace(producer=producer),
            'host.lifecycle': SimpleNamespace(),
            'host.lifecycle.assets_dependency': SimpleNamespace(
                provision_asset_dependencies=calls.provision_asset_dependencies),
        }
        from unittest.mock import call
        with patch.dict(sys.modules, modules), patch.object(sys, 'path', list(sys.path)):
            code.setup(self.root, self.builds)
            self.assertEqual(calls.mock_calls, [
                call.provision_asset_dependencies(self.builds),
                call.provision_codeoss(self.root, force=False),
                call.ensure_codeoss(self.root, force=False),
                call.validate_codeoss_web(expected),
            ])
            calls.reset_mock()
            code.setup(self.root, self.builds, refresh=True)
            calls.provision_codeoss.assert_called_once_with(self.root, force=True)
            calls.ensure_codeoss.assert_called_once_with(self.root, force=True)
            calls.reset_mock()
            producer.codeoss_web_root.return_value = self.builds / 'InteractiveFiction/IFPlayerCodeOSS/Web'
            with self.assertRaisesRegex(RuntimeError, 'output mismatch'):
                code.setup(self.root, self.builds)
            self.assertEqual(calls.mock_calls, [])

    def test_web_setup_reuses_existing_sibling_checkout(self):
        from web_setup import ensure_checkout
        checkout = self.root / 'CinterForgePlugins'
        checkout.mkdir(exist_ok=True)
        with patch('subprocess.run', side_effect=AssertionError('Unexpected git clone')):
            self.assertEqual(ensure_checkout(self.root, self.builds, 'CinterForgePlugins',
                                             'PLUGINS', 'https://example.invalid/git'), checkout)

    def test_missing_source_build_fails_closed(self):
        source = self.builds / 'InteractiveFiction/CodeOSS/Web/out/nls.messages.js'
        source.unlink()
        with self.assertRaisesRegex(RuntimeError, 'source build is missing assets'):
            self.build_components()
        self.assertFalse((self.builds / 'CreativeSuite/Zipped/CinterForgeWebApp-2026.zip').exists())

    def test_repo_contains_no_compiled_component_fallback(self):
        (self.vendor / 'CodeOSS.cflib').write_bytes(b'old')
        (self.vendor / 'Blockbench.cflib').write_bytes(b'old')
        self.assertTrue(self.build_components()['components'])
        # Old source inputs must never be copied into the packaged WebApp.
        self.assertFalse((self.site / 'Code/Libs/CinterForgeVendor').exists())



class LegacyVendorSourceMapContract(unittest.TestCase):
    def test_only_generated_legacy_dangling_maps_are_removed(self):
        from build_integrated_webapps import remove_missing_legacy_vendor_maps
        with tempfile.TemporaryDirectory() as tmp:
            site = Path(tmp)
            libs = site / 'Code/Libs'
            babylon = libs / 'Babylon'
            pinned = babylon / '9.26.1'
            pinned.mkdir(parents=True)
            old = b'run();\n//# sourceMappingURL=babylon.js.map\n'
            (babylon / 'babylon.js').write_bytes(old)
            (pinned / 'babylon.js').write_bytes(old)
            (babylon / 'other.js').write_bytes(b'run();\n//# sourceMappingURL=other.js.map')
            (babylon / 'other.js.map').write_bytes(b'{}')
            assert remove_missing_legacy_vendor_maps(site) == 1
            assert (babylon / 'babylon.js').read_bytes() == b'run();\n'
            assert (pinned / 'babylon.js').read_bytes() == old
            assert (babylon / 'other.js').read_bytes().endswith(b'other.js.map')
            assert remove_missing_legacy_vendor_maps(site) == 0


class StoreOverlayContract(unittest.TestCase):
    def test_catalog_and_shell_integration(self):
        repo = Path(__file__).resolve().parents[1]
        catalog = load_catalog()
        products = catalog['products']
        self.assertEqual(len(products), 12)
        self.assertEqual(set(catalog['order']), set(products))
        self.assertEqual(set(catalog['families']), {'developer', 'designer', 'collectors'})
        self.assertEqual(products['terminal']['price'], 0)
        self.assertGreater(products['studio']['price'], 0)
        store_template = (repo / 'layouts/partials/overlays/store_panel.html').read_text()
        self.assertIn('Apple App Store purchase', store_template)
        self.assertIn('transform.Unmarshal', store_template)
        # Hugo 0.172 removes .Site.Data; cover the global shell and every partial.
        for template in (repo / 'layouts').rglob('*.html'):
            with self.subTest(template=template.relative_to(repo)):
                self.assertNotRegex(template.read_text(), r'\b(?:site|Site)\.Data\b')
        for sku, product in products.items():
            self.assertTrue((repo / 'static' / product['image']).is_file(), sku)
            self.assertTrue(set(product.get('includes', [])) <= set(products), sku)
        shell = (repo / 'layouts/_default/index.html').read_text()
        self.assertEqual(shell.count('overlays/store_panel.html'), 1)
        self.assertIn('action: open-store-panel', (repo / 'data/components/dropdowns/profile_menu.yaml').read_text())
        self.assertIn('Components/StorePanel.js', (repo / 'layouts/partials/loaders/jsCodeFiles.html').read_text())
        self.assertIn("@forward './store_panel'", (repo / 'Assets/SASS/overlays/_index.sass').read_text())
        registry = json.loads((repo / 'static/Code/Workspaces/Workspaces.json').read_text())
        self.assertNotIn('Store', registry)
        self.assertFalse((repo / 'static/Code/Workspaces/Store').exists())

    def test_terminal_downloads_and_native_update_indicator(self):
        import html, shutil
        repo = Path(__file__).resolve().parents[1]
        template = (repo / 'layouts/partials/overlays/store_panel.html').read_text()
        self.assertLess(template.index('data-store-terminal>'), template.index('data-store-hero>'))
        self.assertIn('if not .Site.Params.publicproduction', template)
        self.assertIn('printf "%s/beta"', template)
        for file in ('CinterForgeTerminal-mac.dmg', 'CinterForgeTerminal-win-msi.zip', 'CinterForgeTerminal-linux.zip'):
            self.assertIn(file, template)
        for logo in ('Assets/svg/apple.svg', 'Assets/svg/microsoft.svg', 'static/Code/Libs/FileTree/images/linux.png'):
            self.assertTrue((repo / logo).is_file())
        executable = shutil.which('chromium') or shutil.which('chromium-browser')
        if not executable: self.skipTest('Chromium unavailable')
        try: from playwright.sync_api import sync_playwright
        except ImportError: self.skipTest('Playwright unavailable')
        catalog = html.escape(public_catalog_json(), quote=True)
        # Exercise the real component script in Chromium with a minimal shell
        # and a synthetic native distribution reply. Full Hugo and native
        # application acceptance remain separate lifecycle gates.
        markup = f'<dialog data-store-panel data-store-catalog="{catalog}">' + """
          <div data-store-surface><span data-store-status></span><span data-store-count></span>
          <span data-store-total></span><span data-store-mode></span>
          <button data-store-action="home"></button><button data-store-action="cart"></button>
          <button data-store-action="close"></button><div data-store-scroll>
          <section data-store-home><article data-store-terminal><small data-store-terminal-channel></small>
          <a data-store-terminal-platform="mac" href="#">macOS</a>
          <a data-store-terminal-platform="win" href="#">Windows</a>
          <a data-store-terminal-platform="linux" href="#">Linux</a>
          <p data-store-terminal-status hidden></p></article></section><section data-store-view hidden></section>
          </div></div></dialog>"""
        with sync_playwright() as engine:
            browser = engine.chromium.launch(executable_path=executable, args=['--no-sandbox'], timeout=10000)
            try:
                page = browser.new_page()
                page.set_content(markup)
                page.evaluate("""() => {
                    window.CINTERFORGE_DESKTOP_HOST = true;
                    window.distributionRequests = [];
                    window.fetch = async (path, options) => {
                        window.distributionRequests.push({path, method: options.method || 'GET'});
                        return {ok: true, json: async () => ({channel: 'release', platform: 'mac', update: 'available',
                            message: 'Installed 2026.11.23 · Published 2026.12.31 · Update available',
                            downloads: {mac: 'https://cinterforge.ucreg.io/CinterForgeTerminal/Distribution/CinterForgeTerminal-mac.dmg',
                                win: 'https://cinterforge.ucreg.io/CinterForgeTerminal/Distribution/CinterForgeTerminal-win-msi.zip',
                                linux: 'https://cinterforge.ucreg.io/CinterForgeTerminal/Distribution/CinterForgeTerminal-linux.zip'}})};
                    };
                }""")
                page.add_script_tag(path=str(repo / 'static/Code/Components/StorePanel.js'))
                page.evaluate('window.CinterStorePanel.open()')
                status = page.locator('[data-store-terminal-status]')
                status.wait_for(state='visible')
                page.wait_for_function("document.querySelector('[data-store-terminal-status]').dataset.update === 'available'")
                self.assertIn('Update available', status.inner_text())
                self.assertEqual(page.locator('[data-store-terminal-channel]').inner_text(), 'Production builds')
                mac = page.locator('[data-store-terminal-platform="mac"]')
                self.assertEqual(mac.get_attribute('data-installed'), 'true')
                mac.click()
                self.assertEqual(page.evaluate('window.distributionRequests.at(-1)'),
                                 {'path': '/api/terminal/distribution/download/mac', 'method': 'POST'})
            finally: browser.close()

    def test_staging_sandbox_checkout_uses_account_adapter(self):
        import html
        executable = shutil.which('chromium') or shutil.which('chromium-browser')
        if not executable: self.skipTest('Chromium unavailable')
        try: from playwright.sync_api import sync_playwright
        except ImportError: self.skipTest('Playwright unavailable')
        repo = Path(__file__).resolve().parents[1]
        catalog = html.escape(public_catalog_json(), quote=True)
        markup = f'<dialog data-store-panel data-store-catalog="{catalog}">' + """
          <div data-store-surface><span data-store-status></span><span data-store-count></span>
          <span data-store-total></span><span data-store-mode></span>
          <button data-store-action="home"></button><button data-store-action="cart">Cart</button>
          <button data-store-action="close"></button><div data-store-scroll>
          <section data-store-home><button data-store-product="designer">Designer</button>
          <button data-store-product="vault">Vault</button></section>
          <section data-store-view hidden><h2 id="store-view-title"></h2><div data-store-view-content></div></section>
          </div></div></dialog>"""
        with sync_playwright() as engine:
            browser = engine.chromium.launch(executable_path=executable,args=['--no-sandbox'],timeout=10000)
            try:
                page = browser.new_page()
                page.set_content(markup)
                page.evaluate("""() => {
                    window.CINTERFORGE_PRIVATE_STAGING = true;
                    window.requests = [];
                    window.Cinter = {Accounts: {
                        state: {status:'authenticated',account:{csrf_token:'fixture',owned_skus:[],stripe_sandbox_checkout:true,stripe_sandbox_pending:null}},
                        refresh: async () => {},
                        request: async (path,body,csrf) => {
                            window.requests.push({path,body,csrf});
                            if (!window.allowCheckout) throw new Error('fixture unavailable');
                            return {url:'https://evil.example/c/pay/cs_test_fixture'};
                        }
                    }};
                }""")
                page.add_script_tag(path=str(repo/'static/Code/Components/StorePanel.js'))
                page.evaluate('window.CinterStorePanel.open()')
                self.assertIn('Stripe sandbox',page.locator('[data-store-mode]').inner_text())
                page.locator('[data-store-product="designer"]').click()
                page.locator('[data-store-add="designer"]').click()
                page.locator('[data-store-action="checkout"]').click()
                page.wait_for_function('window.requests.length === 1')
                self.assertEqual(page.evaluate('window.requests[0]'),{'path':'/api/v1/commerce/checkout','body':{'sku':'designer'},'csrf':'fixture'})
                self.assertIn('fixture unavailable',page.locator('[data-store-status]').inner_text())
                self.assertEqual(page.evaluate('Cinter.Accounts.state.account.owned_skus'),[])
                page.locator('[data-store-action="home"]').first.click()
                page.locator('[data-store-product="vault"]').click()
                page.locator('[data-store-add="vault"]').click()
                self.assertTrue(page.locator('[data-store-action="checkout"]').is_disabled())
                page.locator('[data-store-remove="vault"]').click()
                page.evaluate('window.allowCheckout = true')
                page.locator('[data-store-action="checkout"]').click()
                page.wait_for_function("document.querySelector('[data-store-status]').textContent.includes('Invalid Stripe checkout URL')")
                self.assertEqual(page.evaluate('Cinter.Accounts.state.account.owned_skus'),[])
                page.evaluate("Cinter.Accounts.state.account.stripe_sandbox_checkout = false; window.dispatchEvent(new Event('cinterforge-account-changed'));")
                self.assertTrue(page.locator('[data-store-action=\"checkout\"]').is_disabled())
                # A missing hosted marker must not turn a real cart into demo checkout.
                page.evaluate("window.CINTERFORGE_PRIVATE_STAGING = false; window.dispatchEvent(new Event('cinterforge-account-changed'));")
                self.assertEqual(page.locator('[data-store-action="checkout"]').inner_text(), 'Checkout unavailable')
                self.assertTrue(page.locator('[data-store-action="checkout"]').is_disabled())
                self.assertEqual(page.locator('[data-store-count]').inner_text(), '(1)')
                self.assertEqual(page.evaluate('window.requests.length'), 2)
            finally: browser.close()

    def test_cart_bundle_deduplication_and_global_command(self):
        import subprocess
        repo = Path(__file__).resolve().parents[1]
        # Execute the real Store cart and the existing global application router.
        # Node is a WebApp development dependency.
        subprocess.run(['node', '-e', r"""
            const assert = require('node:assert/strict');
            const fs = require('node:fs');
            const vm = require('node:vm');
            const catalog = JSON.parse(fs.readFileSync(process.argv[1], 'utf8')); 
            const {createCart} = require('./static/Code/Components/StorePanel.js');
            const cart = createCart(catalog);
            cart.add('code'); cart.add('publisher');
            assert.equal(cart.total(),catalog.products.code.price+catalog.products.publisher.price);
            cart.add('developer');
            assert.deepEqual(cart.items(),['developer']);
            assert.equal(cart.total(),catalog.products.developer.price);
            assert.equal(cart.add('code').containing,'developer');
            assert.throws(()=>cart.add('companion'),/Not a purchasable/); cart.add('vault'); cart.add('studio');
            assert.deepEqual(cart.items(),['studio']);
            assert.equal(cart.total(),catalog.products.studio.price);
            assert.equal(cart.add('designer').containing,'studio');
            assert.throws(()=>cart.add('terminal'),/Not a purchasable/);
            assert.throws(()=>cart.add('__proto__'),/Not a purchasable/);
            cart.remove('studio'); assert.equal(cart.total(),0);
            cart.clear(); assert.equal(cart.total(),0);
            const source = fs.readFileSync('./static/Code/CinterForge.js','utf8');
            const start = source.indexOf('Cinter.HandleCommand = function');
            const end = source.indexOf('Cinter.UpdateCurrentWorkspace = function',start);
            assert(start >= 0 && end > start);
            let opened = 0;
            const c = {Cinter:{gCurrentWorkspace:'Forge',gWorkspaces:{}},
                window:{CinterStorePanel:{open(trigger){opened++;assert.equal(trigger.dataset.action,'open-store-panel');return true;}}},console};
            vm.runInNewContext(source.slice(start,end),c);
            assert.equal(c.Cinter.HandleCommand({dataset:{action:'open-store-panel'}}),true);
            assert.equal(c.Cinter.gCurrentWorkspace,'Forge');
            assert.equal(opened,1);
        """, str(catalog_path())], cwd=repo, check=True)


if __name__ == '__main__':
    unittest.main()
