#!/usr/bin/env python3
"""Compatibility entry point; the IF producer is owned by CinterForgeServer."""
from pathlib import Path
import sys
import importlib
import runpy
root = Path(__file__).resolve().parents[5] / "CinterForgeServer"
sys.path.insert(0, str(root))
if __name__ == "__main__":
    runpy.run_module('cf.build_cinterforge.interactiveFiction.update_interactive_fiction_solutions', run_name="__main__")
else:
    sys.modules[__name__] = importlib.import_module('cf.build_cinterforge.interactiveFiction.update_interactive_fiction_solutions')
