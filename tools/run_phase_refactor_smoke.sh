#!/usr/bin/env bash
set -euo pipefail

# Phase 8 guardrail:
# One-command parity smoke check for ongoing naming/refactor work.
# Runs:
# 1) naming contract verification
# 2) sass compile
# 3) hugo build

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

SASS_INPUT="${ROOT}/Assets/SASS/main.sass"
SASS_OUTPUT="${TMPDIR:-/tmp}/cinter-main-phase-smoke.css"
HUGO_DEST="${TMPDIR:-/tmp}/cinter-hugo-phase-smoke"

RUN_NAMING=1
RUN_SASS=1
RUN_HUGO=1

usage() {
  cat <<'EOF'
Usage:
  run_phase_refactor_smoke.sh [options]

Options:
  --naming-only    Run naming contract check only.
  --build-only     Run sass + hugo only (skip naming contract).
  --no-naming      Skip naming contract check.
  --no-sass        Skip sass compile.
  --no-hugo        Skip hugo build.
  -h, --help       Show this help.

Examples:
  run_phase_refactor_smoke.sh
  run_phase_refactor_smoke.sh --naming-only
  run_phase_refactor_smoke.sh --build-only
  run_phase_refactor_smoke.sh --no-hugo
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --naming-only)
      RUN_NAMING=1
      RUN_SASS=0
      RUN_HUGO=0
      shift
      ;;
    --build-only)
      RUN_NAMING=0
      RUN_SASS=1
      RUN_HUGO=1
      shift
      ;;
    --no-naming)
      RUN_NAMING=0
      shift
      ;;
    --no-sass)
      RUN_SASS=0
      shift
      ;;
    --no-hugo)
      RUN_HUGO=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[run_phase_refactor_smoke] ERROR: unknown option '$1'"
      usage
      exit 1
      ;;
  esac
done

echo "[run_phase_refactor_smoke] Root: ${ROOT}"

if [[ "${RUN_SASS}" -eq 1 ]] && ! command -v sass >/dev/null 2>&1; then
  echo "[run_phase_refactor_smoke] ERROR: 'sass' is not installed or not on PATH"
  exit 1
fi

if [[ "${RUN_HUGO}" -eq 1 ]] && ! command -v hugo >/dev/null 2>&1; then
  echo "[run_phase_refactor_smoke] ERROR: 'hugo' is not installed or not on PATH"
  exit 1
fi

if [[ "${RUN_NAMING}" -eq 1 ]]; then
  echo "[run_phase_refactor_smoke] Step: naming contract"
  "${ROOT}/tools/verify_naming_contract.sh"
else
  echo "[run_phase_refactor_smoke] Step: naming contract (skipped)"
fi

if [[ "${RUN_SASS}" -eq 1 ]]; then
  echo "[run_phase_refactor_smoke] Step: sass compile"
  sass "${SASS_INPUT}" "${SASS_OUTPUT}"
  echo "[run_phase_refactor_smoke] Sass output: ${SASS_OUTPUT}"
else
  echo "[run_phase_refactor_smoke] Step: sass compile (skipped)"
fi

if [[ "${RUN_HUGO}" -eq 1 ]]; then
  echo "[run_phase_refactor_smoke] Step: hugo build"
  store_catalog="$(cd "${ROOT}/../CinterForgeServer" && python3 -B -m cf.hosted.store_catalog)"
  HUGO_PARAMS_STORECATALOG="$store_catalog" hugo --source "${ROOT}" --destination "${HUGO_DEST}"
  echo "[run_phase_refactor_smoke] Hugo output: ${HUGO_DEST}"
else
  echo "[run_phase_refactor_smoke] Step: hugo build (skipped)"
fi

echo "[run_phase_refactor_smoke] PASSED"
