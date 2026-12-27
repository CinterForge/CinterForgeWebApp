from pathlib import Path
from cf.ifserver.maintenance.extension_bundle import authored_extension
EXTENSION = authored_extension()

ROOT=Path(__file__).resolve().parents[3]


def test_code_does_not_force_story_back_open_when_selecting_gltf():
    extension=(EXTENSION/'extension.js').read_text()
    assert "onDidChangeActiveTextEditor(editor=>{if(!editor)setTimeout(()=>void ensureStoryEditor(),0);})" not in extension
    assert "void ensureStoryEditor();" in extension
    assert "TestingGrounds/testing_grounds.gltf" in extension






def test_testinggrounds_asset_command_writes_build_authoring_source():
    command=(ROOT/'Server/assets/asset_command.py').read_text()
    start=command.index('if operation == "testing-grounds-gltf-save"')
    end=command.index('if operation == "cloudflare-blockify-load"', start)
    block=command[start:end]
    assert 'Builds" / "Assets"' in block
    assert 'os.replace(temporary, target)' in block
    assert 'glTF 2.0' in block
