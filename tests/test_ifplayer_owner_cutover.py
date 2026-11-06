"""No IF maintainer source is produced by Server global maintenance."""
from pathlib import Path
import importlib.util
import unittest

ROOT = Path(__file__).resolve().parents[1]


class IFPlayerCutoverTest(unittest.TestCase):
    def test_source_graph_all_phases(self):
        p = ROOT/'tools/web_lifecycle/ifplayer/lifecycle.py'
        spec = importlib.util.spec_from_file_location('cutover_ifplayer', p)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        for phase in ('setup','build','stage','test'):
            tasks = mod.plan(phase, ROOT.parent/'Builds')
            self.assertTrue(tasks, phase)
            self.assertTrue(all(t['exists'] for t in tasks), phase)
            self.assertEqual(len(tasks),len({t['source'] for t in tasks}))
    def test_server_producer_was_relocated(self):
        self.assertFalse((ROOT.parent/'CinterForgeServer/cf/ifserver/maintenance/update_data.py').exists())
        self.assertTrue((ROOT/'tools/web_lifecycle/ifplayer/update_data.py').exists())

if __name__=='__main__': unittest.main()
