# CinterWebApp Refactor Tools

## Scripts

- `verify_naming_contract.sh`
  - Verifies no in-scope regressions for legacy panel/accordion naming.
  - Plugin naming (`plugin-accordion*`) is intentionally excluded.

- `run_phase_refactor_smoke.sh`
  - Runs parity smoke checks in one command:
    1. naming contract
    2. sass compile
    3. hugo build

## Quick Commands

```bash
# Full smoke run
./tools/run_phase_refactor_smoke.sh

# Naming checks only
./tools/run_phase_refactor_smoke.sh --naming-only

# Build checks only
./tools/run_phase_refactor_smoke.sh --build-only
```
