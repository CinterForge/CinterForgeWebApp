#!/usr/bin/env python3
"""Offline regression for the one-WebApp / three-component release contract."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import unittest
import zipfile
from unittest.mock import patch
from types import SimpleNamespace

from build_integrated_webapps import build as build_components
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'runtime'))
from package import build as build_webapp


class WebAppReleaseContract(unittest.TestCase):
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

    def test_webapp_packages_code_voxel_without_converter(self):
        built = build_components(self.repo, self.builds)
        self.assertEqual(set(built['components']), {'CodeOSS', 'Blockbench'})
        packaged = build_webapp(self.repo, self.builds)
        release = json.loads((packaged / 'manifest.json').read_text())
        self.assertEqual(release['embedded'], ['CodeOSS', 'Voxel/Blockbench'])
        self.assertEqual(release['launchable_webapps'], ['CinterForgeWebApp'])
        self.assertFalse((packaged / 'runtime/cfconverter').exists())
        for component in ('codeoss/out/vs/code/browser/workbench/workbench.html',
                          'blockbench/index.html'):
            self.assertTrue((packaged / 'websites/dev' / component).is_file())
        self.assertFalse((packaged / 'websites/dev/creative-suite/media-encoder').exists())
        self.assertTrue((packaged / 'websites/dev/Code/IFPlayer/Runtime/Engine/Asset/Blockify/CIFBlockify.js').is_file())
        self.assertEqual(len(list((self.builds / 'WebApps/Components').glob('*.zip'))), 2)

    def test_no_model_faq_is_built_and_packaged(self):
        built = build_components(self.repo, self.builds)
        self.assertEqual(built['faq']['entries'], 12)
        faq = json.loads((self.site / 'cinter/faq.json').read_text())
        self.assertEqual(faq['schema'], 'cinterforge.faq.browser.v1')
        self.assertTrue(any(item['id'] == 'games' for item in faq['entries']))
        packaged = build_webapp(self.repo, self.builds)
        self.assertTrue((packaged / 'websites/dev/cinter/faq.json').is_file())

    def test_no_model_faq_rejects_unsafe_links_and_duplicate_ids(self):
        csv_path = self.repo / 'tools/faq/cinter_faq.csv'
        source = csv_path.read_text()
        csv_path.write_text(source.replace('/products/cinterforge-desktop/', '//unsafe.example/', 1))
        with self.assertRaisesRegex(RuntimeError, 'Invalid browser FAQ'):
            build_components(self.repo, self.builds)
        csv_path.write_text(source)

    def test_approved_if_sources_and_stories_are_packaged(self):
        project = self.builds / 'InteractiveFiction/Projects/STORY-Test/Source'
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
        build_components(self.repo, self.builds)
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
            build_components(self.repo, self.builds)

    def test_finder_metadata_is_excluded_and_archive_hashes_match(self):
        # macOS Finder can rewrite these while Hugo mounts the WebApp output.
        # The release must not hash or archive host-local Finder metadata.
        build_components(self.repo, self.builds)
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

    def test_even_if_converter_checkout_exists_website_does_not_build_it(self):
        converter = self.root / 'CinterForgeConverter'
        converter.mkdir()
        (converter / 'CC').write_text('# must not invoke')
        with patch('subprocess.run', side_effect=AssertionError('Converter must not be launched')):
            result = build_components(self.repo, self.builds)
        self.assertEqual(set(result['components']), {'CodeOSS', 'Blockbench'})
        self.assertFalse((self.builds / 'CreativeSuite/Built/cfconverter').exists())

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
        build_components(self.repo, self.builds)
        self.assertFalse(candidate.exists())
        self.assertFalse(old_route.exists())

    def test_web_setup_detects_component_outputs_in_builds(self):
        from web_setup import _valid_web
        self.assertTrue(_valid_web(self.builds, 'CodeOSS'))
        self.assertTrue(_valid_web(self.builds, 'Blockbench'))
        (self.builds / 'InteractiveFiction/Blockbench/Web/dist/bundle.js').unlink()
        self.assertFalse(_valid_web(self.builds, 'Blockbench'))

    def test_web_setup_reuses_existing_sibling_checkout(self):
        from web_setup import ensure_checkout
        checkout = self.root / 'CinterForgePlugins'
        checkout.mkdir()
        with patch('subprocess.run', side_effect=AssertionError('Unexpected git clone')):
            self.assertEqual(ensure_checkout(self.root, self.builds, 'CinterForgePlugins',
                                             'PLUGINS', 'https://example.invalid/git'), checkout)

    def test_missing_source_build_fails_closed(self):
        source = self.builds / 'InteractiveFiction/CodeOSS/Web/out/nls.messages.js'
        source.unlink()
        with self.assertRaisesRegex(RuntimeError, 'source build is missing assets'):
            build_components(self.repo, self.builds)
        self.assertFalse((self.builds / 'CreativeSuite/Zipped/CinterForgeWebApp-2026.zip').exists())

    def test_repo_contains_no_compiled_component_fallback(self):
        (self.vendor / 'CodeOSS.cflib').write_bytes(b'old')
        (self.vendor / 'Blockbench.cflib').write_bytes(b'old')
        self.assertTrue(build_components(self.repo, self.builds)['components'])
        # Old source inputs must never be copied into the packaged WebApp.
        self.assertFalse((self.site / 'Code/Libs/CinterForgeVendor').exists())


if __name__ == '__main__':
    unittest.main()
