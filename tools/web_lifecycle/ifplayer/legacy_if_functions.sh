#!/usr/bin/env bash
# Relocated original implementation; not yet repaired for new lifecycle paths.

ensure_interactive_fiction_maintainer_compilers() {
  # Source compilation is required only for the full --update-data maintainer
  # workflow. Shipping IFPlayer uses JavaScript Z-machine + Graphviz WASM and
  # must not force ordinary developers/users to install native build tools.
  if [[ "$UPDATE_DATA" != "1" ]]; then
    return 0
  fi
  if [[ "$LINUX_UPDATE_DATA" == "1" ]]; then
    echo "[setup] Linux update-data acceptance slice: skipping story compiler bootstrap."
    return 0
  fi

  echo "[setup] Ensuring Interactive Fiction source compilers for --update-data."

  local tool_root="${BUILDS_ROOT}/InteractiveFiction/Tools"
  local tool_bin="${tool_root}/bin"
  mkdir -p "$tool_bin"
  export CINTERFORGE_IF_TOOL_BIN="$tool_bin"
  export PATH="$tool_bin:$PATH"

  # Inform 6. Prefer an explicitly configured compiler, then an existing host
  # installation. On macOS Homebrew has a maintained inform6 formula; on the
  # Debian/Ubuntu Linux families used by CinterForge the package is named
  # inform6-compiler. Export the resolved path so the Python preflight sees the
  # exact compiler even when setup modified PATH only for this process.
  local inform6="${CINTERFORGE_INFORM6:-}"
  if [[ -z "$inform6" || ! -x "$inform6" ]]; then
    inform6="$(command -v inform6 2>/dev/null || command -v inform 2>/dev/null || true)"
  fi
  if [[ -z "$inform6" ]]; then
    if [[ "$(uname -s)" == "Darwin" ]]; then
      if ! command_exists brew; then
        echo "[setup] ERROR: Inform 6 is required by --update-data and Homebrew was not found." >&2
        return 1
      fi
      echo "[setup] Installing Inform 6 for Interactive Fiction source builds..."
      brew_install_unattended inform6
      inform6="$(command -v inform6 2>/dev/null || command -v inform 2>/dev/null || true)"
    elif [[ "$(uname -s)" == "Linux" ]]; then
      echo "[setup] Installing Inform 6 for Interactive Fiction source builds on Linux..."
      linux_install_packages inform6-compiler
      inform6="$(command -v inform6 2>/dev/null || command -v inform 2>/dev/null || true)"
    fi
  fi
  if [[ -z "$inform6" || ! -x "$inform6" ]]; then
    echo "[setup] ERROR: Inform 6 installation completed but no inform6/inform executable was found." >&2
    return 1
  fi
  export CINTERFORGE_INFORM6="$inform6"
  echo "[setup] Inform 6 ready: $CINTERFORGE_INFORM6"

  # ZILF currently targets .NET 10. Keep the SDK and compiler source under
  # Builds/Tools so setup does not require a machine-global .NET installation.
  # If the host already has a .NET 10 SDK, use it; otherwise stage Microsoft's
  # SDK repo-locally with the official dotnet-install script.
  local zilf="${CINTERFORGE_ZILF:-}"
  if [[ -z "$zilf" || ! -x "$zilf" ]]; then
    zilf="$(command -v zilf 2>/dev/null || true)"
    # `command -v` may report a stale/non-executable file that remains on PATH
    # after an interrupted staging pass. Never let that suppress a rebuild.
    if [[ -n "$zilf" && ! -x "$zilf" ]]; then
      zilf=""
    fi
  fi
  local staged_zilf="$tool_bin/zilf"
  if [[ -z "$zilf" && -x "$staged_zilf" ]]; then
    zilf="$staged_zilf"
  fi

  if [[ -z "$zilf" ]]; then
    local dotnet_exe="$(command -v dotnet 2>/dev/null || true)"
    local have_dotnet10=0
    if [[ -n "$dotnet_exe" ]] && "$dotnet_exe" --list-sdks 2>/dev/null | grep -Eq '^10\.'; then
      have_dotnet10=1
    fi

    if [[ "$have_dotnet10" != "1" ]]; then
      local dotnet_root="$tool_root/dotnet"
      dotnet_exe="$dotnet_root/dotnet"
      if [[ ! -x "$dotnet_exe" ]] || ! "$dotnet_exe" --list-sdks 2>/dev/null | grep -Eq '^10\.'; then
        if ! command_exists curl; then
          echo "[setup] ERROR: curl is required to stage the repo-local .NET 10 SDK for ZILF." >&2
          return 1
        fi
        mkdir -p "$dotnet_root"
        local dotnet_install="$tool_root/dotnet-install.sh"
        echo "[setup] Staging repo-local .NET 10 SDK for ZILF..."
        curl -fL --retry 3 --retry-delay 2 https://dot.net/v1/dotnet-install.sh -o "$dotnet_install"
        chmod 0755 "$dotnet_install"
        "$dotnet_install" --channel 10.0 --install-dir "$dotnet_root" --no-path
      fi
      export DOTNET_ROOT="$dotnet_root"
      export PATH="$dotnet_root:$PATH"
    fi

    if [[ -z "$dotnet_exe" || ! -x "$dotnet_exe" ]]; then
      echo "[setup] ERROR: .NET 10 SDK is required to build ZILF and could not be staged." >&2
      return 1
    fi
    if ! "$dotnet_exe" --list-sdks 2>/dev/null | grep -Eq '^10\.'; then
      echo "[setup] ERROR: ZILF requires a .NET 10 SDK; none is available after setup." >&2
      return 1
    fi
    if ! command_exists git; then
      echo "[setup] ERROR: git is required to stage ZILF." >&2
      return 1
    fi

    local zilf_source="$tool_root/zilf-src"
    if [[ ! -d "$zilf_source/.git" ]]; then
      echo "[setup] Cloning ZILF maintainer compiler..."
      rm -rf "$zilf_source"
      git clone --depth 1 https://github.com/taradinoc/zilf.git "$zilf_source"
    fi
    if [[ ! -f "$zilf_source/Zilf.sln" ]]; then
      echo "[setup] ERROR: ZILF source tree does not contain Zilf.sln: $zilf_source" >&2
      return 1
    fi

    echo "[setup] Building ZILF..."
    "$dotnet_exe" build "$zilf_source/Zilf.sln" -c Release --nologo

    # Modern ZILF builds a native apphost named `zilf` beside its runtimeconfig,
    # assemblies, ZAPF, and zillib support files.  Run that apphost in-place rather
    # than copying/guessing an assembly name (the assembly is currently lowercase
    # `zilf.dll`, and moving only it would strand required sibling files).
    local built_zilf=""
    built_zilf="$(find "$zilf_source" -type f -name zilf -path '*/bin/Release/*' -perm -111 -print -quit 2>/dev/null || true)"
    if [[ -z "$built_zilf" || ! -x "$built_zilf" ]]; then
      echo "[setup] ERROR: ZILF build completed but the zilf executable was not found under $zilf_source/bin/Release." >&2
      return 1
    fi

    # The ZILF apphost is already self-contained with respect to locating the
    # host SDK/runtime used to build it. Do not bake an optional DOTNET_ROOT
    # into this wrapper: under `set -u`, a perfectly valid host `dotnet` with
    # no DOTNET_ROOT environment variable used to abort setup here.
    cat > "$staged_zilf" <<EOF
#!/usr/bin/env bash
exec "$built_zilf" "\$@"
EOF
    chmod 0755 "$staged_zilf"
    zilf="$staged_zilf"
  fi

  if [[ -z "$zilf" || ! -x "$zilf" ]]; then
    echo "[setup] ERROR: ZILF staging completed but no zilf executable was found." >&2
    return 1
  fi
  export CINTERFORGE_ZILF="$zilf"
  echo "[setup] ZILF ready: $CINTERFORGE_ZILF"
  echo "[setup] Interactive Fiction source compiler toolchain ready: Inform 6 + ZILF."
}

ensure_interactive_fiction_toolchain() {
  # Ordinary setup installs the complete finished developer runtime later via
  # product_asset_sync (Graphviz + Inform + CraftMaster). Never reconstruct it here.
  if [[ "$UPDATE_DATA" != "1" ]]; then
    echo "[setup] Interactive Fiction developer tools will be installed from the published developer-runtime artifact."
    return 0
  fi
  echo "[setup] Ensuring Interactive Fiction maintainer runtime tools for --update-data."

  local platform_key="$(if_runtime_platform_key)"
  local runtime_root="${BUILDS_ROOT}/InteractiveFiction/Tools"
  local bundle_name="CinterForge-InteractiveFictionRuntime-v2-${platform_key}.tar.gz"
  local bundle_cache="${BUILDS_ROOT}/InteractiveFiction/ToolBundles/${bundle_name}"
  local checked_in_bundle="${SCRIPT_DIR}/runtime_bundles/${bundle_name}"
  local explicit_bundle="${CINTERFORGE_IF_RUNTIME_BUNDLE_ARCHIVE:-}"
  local bundle_url="${CINTERFORGE_IF_RUNTIME_BUNDLE_URL:-}"
  local bundle_base_url="${CINTERFORGE_IF_RUNTIME_BUNDLE_BASE_URL:-https://cdndev.ucreg.io/interactive-fiction/tools}"

  if validate_interactive_fiction_runtime_bundle "$runtime_root"; then
    activate_interactive_fiction_runtime_bundle "$runtime_root"
    return 0
  fi

  local archive=""
  for archive in "$explicit_bundle" "$bundle_cache" "$checked_in_bundle"; do
    if [[ -n "$archive" && -f "$archive" ]]; then
      echo "[setup] Installing Interactive Fiction runtime bundle: $archive"
      install_interactive_fiction_runtime_archive "$archive" "$runtime_root"
      activate_interactive_fiction_runtime_bundle "$runtime_root"
      return 0
    fi
  done

  if [[ "$(uname -s)" == "Darwin" ]]; then
    # Ordinary Mac setup is a consumer operation: consume the exact archive
    # publish produced before considering any developer-tool bootstrap.
    local runtime_prefix="${CINTERFORGE_IF_RUNTIME_PUBLISH_PREFIX:-interactive-fiction/tools}"
    local distribution_config=""
    distribution_config="$(if_distribution_config 2>/dev/null || true)"
    local configured_public_base=""
    if [[ -z "$bundle_url" && -n "$distribution_config" ]]; then
      configured_public_base="$(if_distribution_public_base_url "$distribution_config" "$(if_distribution_provider)" 2>/dev/null || true)"
      if [[ -n "$configured_public_base" ]]; then
        bundle_url="${configured_public_base%/}/${runtime_prefix#/}/${bundle_name}"
      fi
    fi
    # The historical cdndev URL remains the public consumer default only when
    # there is no internal provider config.  An internal machine with a valid
    # provider but no public_base_url should go straight to authenticated R2
    # rather than knowingly probing an unrelated custom domain.
    if [[ -z "$bundle_url" && -z "$distribution_config" ]]; then
      bundle_url="${bundle_base_url%/}/${bundle_name}"
    fi

    mkdir -p "$(dirname "$bundle_cache")"
    local downloaded_runtime=0
    if [[ -n "$bundle_url" ]] && command_exists curl; then
      echo "[setup] Downloading Interactive Fiction runtime bundle: $bundle_url"
      if curl -fL --retry 2 --retry-delay 2 "$bundle_url" -o "${bundle_cache}.tmp"; then
        mv "${bundle_cache}.tmp" "$bundle_cache"
        downloaded_runtime=1
      else
        rm -f "${bundle_cache}.tmp"
      fi
    fi

    # Internal developer machines can retrieve the exact published object
    # directly from the already-configured R2 bucket when its public custom
    # domain is unavailable/misconfigured. This is still product consumption,
    # not host-tool reconstruction.
    if [[ "$downloaded_runtime" != "1" ]]; then
      echo "[setup] Public IF runtime download unavailable; trying configured product R2 provider."
      if if_download_distribution_archive_from_r2 "$runtime_prefix" "$bundle_name" "$bundle_cache"; then
        downloaded_runtime=1
      fi
    fi

    if [[ "$downloaded_runtime" == "1" ]]; then
      install_interactive_fiction_runtime_archive "$bundle_cache" "$runtime_root"
      activate_interactive_fiction_runtime_bundle "$runtime_root"
      return 0
    fi

    # The earlier private host-tool bootstrap referenced a non-existent
    # Creative Suite script. IF runtime generation belongs to its maintained
    # product lifecycle; do not fabricate it here or silently use host tools.

    echo "[setup] ERROR: self-contained IF runtime bundle is unavailable for ${platform_key}." >&2
    echo "[setup] Ordinary setup will not rebuild it from host tools. Publish ${bundle_name} or set CINTERFORGE_IF_RUNTIME_BUNDLE_URL/ARCHIVE." >&2
    return 1
  fi

  # Linux remains a development/test host for now. Preserve its existing local
  # package-manager bootstrap until the Linux product bundle is explicitly
  # promoted; Mac and Windows are the current shipping targets.
  if [[ "$(uname -s)" == "Linux" ]]; then
    local host_dot="$(command -v dot 2>/dev/null || true)"
    if [[ -z "$host_dot" ]]; then
      linux_install_packages graphviz
      host_dot="$(command -v dot 2>/dev/null || true)"
    fi
    [[ -n "$host_dot" ]] || {
      echo "[setup] ERROR: Linux Interactive Fiction developer runtime could not be prepared." >&2
      return 1
    }
    export CINTERFORGE_GRAPHVIZ_DOT="$host_dot"
    echo "[setup] Linux IF developer runtime ready (product bundle work deferred)."
    return 0
  fi

  echo "[setup] ERROR: self-contained Interactive Fiction runtime is not yet implemented for $(uname -s)." >&2
  return 1
}

ensure_interactive_fiction_story_packs() {
  local starter_root="${BUILDS_ROOT}/InteractiveFiction/Intermediates/Interactive Fiction Starter Pack"
  local packs_root="${CINTERFORGE_PROJECTS_ROOT:-${CINTERFORGE_ROOT:-${XDG_DATA_HOME:-$HOME/.local/share}/CinterForge}/Projects}"
  if [[ -z "${CINTERFORGE_PROJECTS_ROOT:-}" && -z "${CINTERFORGE_ROOT:-}" && "$(uname -s)" == Darwin ]]; then
    packs_root="$HOME/Library/Application Support/CinterForge/Projects"
  fi
  local cache_root="${BUILDS_ROOT}/InteractiveFiction/ToolBundles/InteractiveFictionStoryPacksDownload"
  local installer="${SCRIPT_DIR}/interactiveFiction/build_if_story_pack_bundle.py"
  local cloudflare_sync="${SCRIPT_DIR}/publishing/cloudflare_r2_sync.py"
  local bundle_base_url="${CINTERFORGE_IF_STARTER_BUNDLE_BASE_URL:-https://cdndev.ucreg.io/interactive-fiction}"
  [[ -f "$installer" ]] || { echo "[setup] ERROR: Interactive Fiction story Pack installer unavailable: $installer" >&2; return 1; }
  echo "[setup] Synchronizing independently published Interactive Fiction story Packs."
  local if_config=""
  if_config="$(if_distribution_config 2>/dev/null || true)"
  if [[ -n "$if_config" && -f "$cloudflare_sync" ]]; then
    local if_provider="$(if_distribution_provider)"
    local if_story_prefix="${CINTERFORGE_IF_STORY_PACK_PREFIX:-interactive-fiction/story-packs}"
    echo "[setup] Using authenticated product R2 manifest for Interactive Fiction story Packs."
    "$VENV_PYTHON" -u "$installer" install-r2 --config "$if_config" --provider "$if_provider" --prefix "$if_story_prefix" --cache-root "$cache_root" --root "$packs_root" --starter-root "$starter_root"
  else
    "$VENV_PYTHON" -u "$installer" install-remote \
      --base-url "${bundle_base_url%/}/story-packs" \
      --cache-root "$cache_root" --root "$packs_root" --starter-root "$starter_root"
  fi
}

ensure_interactive_fiction_product_content() {
  # The generic IF Starter Pack is distributed as individually addressable files
  # under interactive-fiction/resources. Story-specific frozen runtime data stays
  # independently versioned as small story-pack deltas; setup installs those over
  # the generic runtime. The historical monolithic bootstrap remains retired.
  #
  # Maintainer update-data publishes the canonical generated Starter Pack under
  # Intermediates. Do not validate the retired Builds/InteractiveFiction/Packs
  # location after a maintainer build.
  local starter_root="${BUILDS_ROOT}/InteractiveFiction/Intermediates/Interactive Fiction Starter Pack"
  local bundle_base_url="${CINTERFORGE_IF_STARTER_BUNDLE_BASE_URL:-https://cdndev.ucreg.io/interactive-fiction}"
  local builder="${SCRIPT_DIR}/interactiveFiction/build_if_product_bundle.py"
  local resource_sync="${SCRIPT_DIR}/interactiveFiction/if_starter_resource_sync.py"
  local resource_base="${bundle_base_url}/resources"
  local resource_manifest="${resource_base}/resource_manifest.json"

  [[ -x "$VENV_PYTHON" ]] || { echo "[setup] ERROR: Python environment unavailable while validating Interactive Fiction Starter Pack." >&2; return 1; }
  [[ -f "$builder" && -f "$resource_sync" ]] || { echo "[setup] ERROR: Interactive Fiction expanded-resource tools are unavailable." >&2; return 1; }

  if [[ "$UPDATE_ASSETS" == "1" ]]; then
    echo "[setup] Restaging packaged Graphviz WASM runtime into Interactive Fiction Starter Pack."
    "$VENV_PYTHON" "$builder" --root "$starter_root" --stage-shared-runtime --write-manifest >/dev/null || return 1
  fi

  if [[ "$UPDATE_DATA" == "1" || "$UPDATE_ASSETS" == "1" ]]; then
    if "$VENV_PYTHON" "$builder" --root "$starter_root" --write-manifest >/dev/null 2>&1; then
      echo "[setup] Interactive Fiction Starter Pack product data ready."
      return 0
    fi
    echo "[setup] ERROR: maintainer update did not produce a complete Interactive Fiction Starter Pack." >&2
    "$VENV_PYTHON" "$builder" --root "$starter_root" --write-manifest || true
    return 1
  fi

  echo "[setup] Synchronizing expanded Interactive Fiction Starter Pack resources."
  local if_resource_config=""
  if_resource_config="$(if_distribution_config 2>/dev/null || true)"
  local if_resource_provider="$(if_distribution_provider)"
  local if_resource_prefix="${CINTERFORGE_IF_STARTER_RESOURCE_PREFIX:-interactive-fiction/resources}"
  local -a if_resource_args=(install --root "$starter_root" --manifest "$resource_manifest" --base-url "$resource_base")
  if [[ -n "$if_resource_config" ]]; then
    echo "[setup] Using authenticated product R2 for Interactive Fiction resources."
    if_resource_args+=(--r2-config "$if_resource_config" --r2-provider "$if_resource_provider" --r2-prefix "$if_resource_prefix")
  fi
  if "$VENV_PYTHON" "$resource_sync" "${if_resource_args[@]}" && "$VENV_PYTHON" "$builder" --root "$starter_root" --write-manifest >/dev/null 2>&1; then
    echo "[setup] Interactive Fiction Starter Pack resources synchronized."
    ensure_interactive_fiction_story_packs || return 1
    return 0
  fi
  if "$VENV_PYTHON" "$builder" --root "$starter_root" --write-manifest >/dev/null 2>&1; then
    echo "[setup] WARNING: IF resource sync was unavailable; preserving already-valid local Starter Pack." >&2
    ensure_interactive_fiction_story_packs || return 1
    return 0
  fi
  echo "[setup] ERROR: expanded Interactive Fiction resources are unavailable or incomplete; no monolithic bundle fallback exists." >&2
  return 1
}
