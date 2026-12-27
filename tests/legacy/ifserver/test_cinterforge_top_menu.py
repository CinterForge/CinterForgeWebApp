from pathlib import Path
from cf.ifserver.maintenance.extension_bundle import authored_extension
EXTENSION = authored_extension()
ROOT=Path(__file__).resolve().parents[3]

def test_cinterforge_menu_is_activity_logo_not_native_menubar_peer():
    ui=(EXTENSION/'workbench_ui.js').read_text(encoding='utf-8')
    assert "button.id = 'cinterforge-activity-menu'" in ui
    assert "cinterforge-top-menu" not in ui
    assert "openCinterForgeMenu(button)" in ui
