#!/usr/bin/env python3
"""Compatibility entry point for the Server-owned IF producer."""
from pathlib import Path
import sys
import importlib
root = Path(__file__).resolve().parents[4] / "CinterForgeServer"
sys.path.insert(0, str(root))
from cf.ifserver.maintenance import update_data as _producer
if __name__ == "__main__":
    raise SystemExit(_producer.main())
else:
    sys.modules[__name__] = _producer
