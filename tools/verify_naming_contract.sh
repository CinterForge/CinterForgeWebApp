#!/usr/bin/env bash
set -euo pipefail

# Phase 8 guardrail:
# Verify panel->drawer and accordion->panel migration contract remains intact
# for in-scope app surfaces. Plugin workspace is intentionally excluded.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "[verify_naming_contract] Root: ${ROOT}"

fail=0

check_no_match() {
  local label="$1"
  local pattern="$2"
  shift 2
  local paths=("$@")

  if rg -n "${pattern}" "${paths[@]}" \
    --glob '!**/plugin/**' \
    --glob '!**/Plugin/**' \
    --glob '!**/workspace/plugin.html' \
    --glob '!**/workspaces/_plugin.sass' \
    --glob '!**/API/**' \
    --glob '!**/Libs/**' >/tmp/verify_naming_contract.out; then
    echo "[FAIL] ${label}"
    cat /tmp/verify_naming_contract.out
    fail=1
  else
    echo "[PASS] ${label}"
  fi
}

check_no_match \
  "No legacy runtime panel helper symbols in workspaces" \
  "bindPanelToggles|syncPanelAriaFromClasses|setPanelOpenState|panelIdForSide|panelSelectorForSide|getPanelElement|togglePanelBySide|panelClassForSide" \
  "${ROOT}/static/Code/Workspaces"

check_no_match \
  "No legacy panel-left/panel-right shell identifiers in in-scope app code" \
  "panel-left|panel-right|#panel-left|#panel-right|data-panel-left|data-panel-right" \
  "${ROOT}/layouts/workspace" \
  "${ROOT}/layouts/partials/workspace" \
  "${ROOT}/layouts/partials/components" \
  "${ROOT}/Assets/SASS/workspaces" \
  "${ROOT}/static/Code/Workspaces"

check_no_match \
  "No legacy accordion hooks/classes in in-scope app code" \
  "data-accordion|accordion__|\\baccordion\\b" \
  "${ROOT}/layouts/workspace" \
  "${ROOT}/layouts/partials/workspace" \
  "${ROOT}/layouts/partials/components" \
  "${ROOT}/Assets/SASS/workspaces" \
  "${ROOT}/static/Code/Workspaces"

if [[ "$fail" -ne 0 ]]; then
  echo "[verify_naming_contract] FAILED"
  exit 1
fi

echo "[verify_naming_contract] PASSED"
