# Relocated PowerShell producer functions; phase integration pending.

function Ensure-InteractiveFictionMaintainerGraphviz {
  Write-Host "[setup] Ensuring native Graphviz for Interactive Fiction --update-data."
  $MaintainerRoot = Join-Path $BuildsRoot "InteractiveFiction\MaintainerTools\InteractiveFiction"
  $DownloadRoot = Join-Path $MaintainerRoot "Downloads"
  $GraphvizDot = $null
  $GraphvizNeato = $null
  $ExistingDot = Get-Command dot.exe -ErrorAction SilentlyContinue
  if ($ExistingDot) {
    $Candidate = $ExistingDot.Source
    $CandidateNeato = Join-Path (Split-Path -Parent $Candidate) "neato.exe"
    if (Test-Path -LiteralPath $CandidateNeato -PathType Leaf) {
      $GraphvizDot = Get-Item -LiteralPath $Candidate
      $GraphvizNeato = $CandidateNeato
      Write-Host "[setup] Using existing developer Graphviz installation: $Candidate"
    }
  }

  if ($null -eq $GraphvizDot) {
    $Winget = Get-Command winget.exe -ErrorAction SilentlyContinue
    if ($Winget) {
      Write-Host "[setup] Installing Graphviz developer dependency with winget (Graphviz.Graphviz)..."
      # Keep native-process stdout out of PowerShell's success-output stream so
      # Graphviz installation diagnostics do not become setup pipeline output.
      $WingetOutput = & $Winget.Source install --id Graphviz.Graphviz -e --accept-package-agreements --accept-source-agreements --silent --disable-interactivity 2>&1
      $WingetExit = $LASTEXITCODE
      foreach ($Line in @($WingetOutput)) {
        if ($null -ne $Line -and ([string]$Line).Trim().Length -gt 0) {
          Write-Host ("[winget] " + [string]$Line)
        }
      }
      if ($WingetExit -ne 0) {
        Write-Host "[setup] winget Graphviz install returned exit code $WingetExit; checking whether Graphviz is already present."
      }

      # A just-installed package is not guaranteed to update this PowerShell
      # process' PATH. Locate dot.exe from the standard per-machine/per-user roots.
      $SearchRoots = @(
        $env:ProgramFiles,
        ${env:ProgramFiles(x86)},
        (Join-Path $env:LOCALAPPDATA "Programs")
      ) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) }
      foreach ($SearchRoot in $SearchRoots) {
        $DotFile = Get-ChildItem -LiteralPath $SearchRoot -Filter "dot.exe" -File -Recurse -ErrorAction SilentlyContinue |
          Where-Object { $_.FullName -match "Graphviz.*\\bin\\dot\.exe$" } |
          Select-Object -First 1
        if ($DotFile) {
          $CandidateNeato = Join-Path $DotFile.Directory.FullName "neato.exe"
          if (Test-Path -LiteralPath $CandidateNeato -PathType Leaf) {
            $GraphvizDot = $DotFile
            $GraphvizNeato = $CandidateNeato
            break
          }
        }
      }
    } else {
      Write-Host "[setup] winget is not available; falling back to Graphviz's official portable archive."
    }
  }

  # Robust fallback for maintainer images where winget is absent/disabled or the
  # package install cannot be discovered. The portable archive stays repo-local.
  if ($null -eq $GraphvizDot) {
    try {
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch { }
    $GraphvizRoot = Join-Path $MaintainerRoot "Graphviz-15.1.1"
    $GraphvizZip = Join-Path $DownloadRoot "windows_10_cmake_Release_Graphviz-15.1.1-win64.zip"
    $GraphvizSha = "$GraphvizZip.sha256"
    $GraphvizUrl = "https://gitlab.com/api/v4/projects/4207231/packages/generic/graphviz-releases/15.1.1/windows_10_cmake_Release_Graphviz-15.1.1-win64.zip"
    $GraphvizShaUrl = "$GraphvizUrl.sha256"
    if (-not (Test-Path -LiteralPath $GraphvizZip -PathType Leaf)) {
      Write-Host "[setup] Downloading official portable Graphviz 15.1.1 Windows x64 archive..."
      Invoke-WebRequest -UseBasicParsing -Uri $GraphvizUrl -OutFile $GraphvizZip
    }
    if (-not (Test-Path -LiteralPath $GraphvizSha -PathType Leaf)) {
      Invoke-WebRequest -UseBasicParsing -Uri $GraphvizShaUrl -OutFile $GraphvizSha
    }
    $ExpectedGraphvizHash = ((Get-Content -Raw -LiteralPath $GraphvizSha).Trim() -split '\s+')[0].ToLowerInvariant()
    $ActualGraphvizHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $GraphvizZip).Hash.ToLowerInvariant()
    if (-not $ExpectedGraphvizHash -or $ExpectedGraphvizHash -notmatch '^[0-9a-f]{64}$') {
      throw "[setup] Graphviz release SHA-256 sidecar is invalid: $GraphvizSha"
    }
    if ($ActualGraphvizHash -ne $ExpectedGraphvizHash) {
      throw "[setup] Graphviz archive SHA-256 mismatch. expected=$ExpectedGraphvizHash actual=$ActualGraphvizHash"
    }
    $GraphvizDot = Get-ChildItem -LiteralPath $GraphvizRoot -Filter "dot.exe" -File -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Directory.Name -eq "bin" } | Select-Object -First 1
    if ($null -eq $GraphvizDot) {
      Remove-Item -LiteralPath $GraphvizRoot -Recurse -Force -ErrorAction SilentlyContinue
      New-Item -ItemType Directory -Force -Path $GraphvizRoot | Out-Null
      Expand-Archive -LiteralPath $GraphvizZip -DestinationPath $GraphvizRoot -Force
      $GraphvizDot = Get-ChildItem -LiteralPath $GraphvizRoot -Filter "dot.exe" -File -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Directory.Name -eq "bin" } | Select-Object -First 1
    }
    if ($null -eq $GraphvizDot) { throw "[setup] portable Graphviz archive did not contain bin\dot.exe under $GraphvizRoot." }
    $GraphvizNeato = Join-Path $GraphvizDot.Directory.FullName "neato.exe"
  }
  if ($null -eq $GraphvizDot -or -not (Test-Path -LiteralPath $GraphvizNeato -PathType Leaf)) {
    throw "[setup] Graphviz dot.exe/neato.exe could not be acquired for Interactive Fiction --update-data."
  }

  $env:CINTERFORGE_GRAPHVIZ_DOT = $GraphvizDot.FullName
  $env:CINTERFORGE_GRAPHVIZ_NEATO = $GraphvizNeato

  & $GraphvizDot.FullName -V *> $null
  if ($LASTEXITCODE -ne 0) { throw "[setup] acquired Graphviz dot.exe failed its version probe." }
  & $GraphvizNeato -V *> $null
  if ($LASTEXITCODE -ne 0) { throw "[setup] acquired Graphviz neato.exe failed its version probe." }

  Write-Host "[setup] Interactive Fiction maintainer Graphviz ready: $($GraphvizDot.FullName)"

}

function Ensure-InteractiveFictionStoryPacks {
  $StarterRoot = Join-Path $BuildsRoot "InteractiveFiction\Intermediates\Interactive Fiction Starter Pack"
  $PacksRoot = Join-Path $BuildsRoot "InteractiveFiction\Projects"
  $CacheRoot = Join-Path $BuildsRoot "InteractiveFiction\ToolBundles\InteractiveFictionStoryPacksDownload"
  $Installer = Join-Path $ScriptDir "interactiveFiction/build_if_story_pack_bundle.py"
  $CloudflareSync = Join-Path $ScriptDir "publishing/cloudflare_r2_sync.py"
  $BaseUrl = if ($env:CINTERFORGE_IF_STARTER_BUNDLE_BASE_URL) { $env:CINTERFORGE_IF_STARTER_BUNDLE_BASE_URL.TrimEnd('/') } else { "https://cdndev.ucreg.io/interactive-fiction" }
  if (-not (Test-Path -LiteralPath $Installer -PathType Leaf)) { throw "[setup] Interactive Fiction story Pack installer unavailable: $Installer" }
  Write-Host "[setup] Synchronizing independently published Interactive Fiction story Packs."
  $IfConfig = if ($env:CINTERFORGE_CONFIG_JSON) { $env:CINTERFORGE_CONFIG_JSON } elseif ($env:CINTERFORGE_CLOUDFLARE_CONFIG) { $env:CINTERFORGE_CLOUDFLARE_CONFIG } else { Join-Path $HOME "dev\config.json" }
  $IfFallbackConfig = Join-Path $HOME "cfdev\config.json"
  if (-not (Test-Path -LiteralPath $IfConfig -PathType Leaf) -and (Test-Path -LiteralPath $IfFallbackConfig -PathType Leaf)) { $IfConfig = $IfFallbackConfig }
  if ((Test-Path -LiteralPath $IfConfig -PathType Leaf) -and (Test-Path -LiteralPath $CloudflareSync -PathType Leaf)) {
    $IfProvider = if ($env:CINTERFORGE_IF_PUBLISH_PROVIDER) { $env:CINTERFORGE_IF_PUBLISH_PROVIDER } else { "cloudflare_r2_usdz" }
    $IfStoryPrefix = if ($env:CINTERFORGE_IF_STORY_PACK_PREFIX) { $env:CINTERFORGE_IF_STORY_PACK_PREFIX.Trim('/') } else { "interactive-fiction/story-packs" }
    Write-Host "[setup] Using authenticated product R2 manifest for Interactive Fiction story Packs."
    & $VenvPython -u $Installer install-r2 --config $IfConfig --provider $IfProvider --prefix $IfStoryPrefix --cache-root $CacheRoot --root $PacksRoot --starter-root $StarterRoot
    if ($LASTEXITCODE -ne 0) { throw "[setup] Interactive Fiction story Pack R2 synchronization failed with exit code $LASTEXITCODE." }
  } else {
    & $VenvPython -u $Installer install-remote --base-url "$BaseUrl/story-packs" --cache-root $CacheRoot --root $PacksRoot --starter-root $StarterRoot
  }
  if ($LASTEXITCODE -ne 0) { throw "[setup] Interactive Fiction story Pack synchronization failed with exit code $LASTEXITCODE." }
}

function Ensure-InteractiveFictionStarterPack {
  # Expanded generic Starter Pack plus independently versioned story deltas.
  # The historical monolithic Starter Pack bootstrap is not a setup input.
  # Maintainer update-data publishes the canonical generated Starter Pack under
  # Intermediates; do not validate the retired Packs location after that build.
  $Root = Join-Path $BuildsRoot "InteractiveFiction\Intermediates\Interactive Fiction Starter Pack"
  $BaseUrl = if ($env:CINTERFORGE_IF_STARTER_BUNDLE_BASE_URL) { $env:CINTERFORGE_IF_STARTER_BUNDLE_BASE_URL.TrimEnd('/') } else { "https://cdndev.ucreg.io/interactive-fiction" }
  $ResourceSync = Join-Path $ScriptDir "interactiveFiction/if_starter_resource_sync.py"
  $ResourceBase = "$BaseUrl/resources"
  $ResourceManifest = "$ResourceBase/resource_manifest.json"
  $Builder = Join-Path $ScriptDir "interactiveFiction/build_if_product_bundle.py"
  if (-not (Test-Path -LiteralPath $Builder -PathType Leaf) -or -not (Test-Path -LiteralPath $ResourceSync -PathType Leaf)) {
    throw "[setup] Interactive Fiction expanded-resource tools are unavailable."
  }

  if ($UpdateAssets) {
    Write-Host "[setup] Restaging packaged Graphviz WASM runtime into Interactive Fiction Starter Pack."
    & $VenvPython $Builder --root $Root --stage-shared-runtime --write-manifest *> $null
    if ($LASTEXITCODE -ne 0) { throw "[setup] Failed to restage packaged Graphviz WASM runtime into Interactive Fiction Starter Pack." }
  }
  if ($UpdateData -or $UpdateAssets) {
    if (Test-InteractiveFictionStarterPack $Root) { Write-Host "[setup] Interactive Fiction Starter Pack ready."; return }
    throw "[setup] maintainer update did not produce a complete Interactive Fiction Starter Pack."
  }

  Write-Host "[setup] Synchronizing expanded Interactive Fiction Starter Pack resources."
  $IfConfig = if ($env:CINTERFORGE_CONFIG_JSON) { $env:CINTERFORGE_CONFIG_JSON } elseif ($env:CINTERFORGE_CLOUDFLARE_CONFIG) { $env:CINTERFORGE_CLOUDFLARE_CONFIG } else { Join-Path $HOME "dev\config.json" }
  $IfFallbackConfig = Join-Path $HOME "cfdev\config.json"
  if (-not (Test-Path -LiteralPath $IfConfig -PathType Leaf) -and (Test-Path -LiteralPath $IfFallbackConfig -PathType Leaf)) { $IfConfig = $IfFallbackConfig }
  $IfProvider = if ($env:CINTERFORGE_IF_PUBLISH_PROVIDER) { $env:CINTERFORGE_IF_PUBLISH_PROVIDER } else { "cloudflare_r2_usdz" }
  $IfResourcePrefix = if ($env:CINTERFORGE_IF_STARTER_RESOURCE_PREFIX) { $env:CINTERFORGE_IF_STARTER_RESOURCE_PREFIX.Trim('/') } else { "interactive-fiction/resources" }
  if (Test-Path -LiteralPath $IfConfig -PathType Leaf) {
    & $VenvPython $ResourceSync install --root $Root --manifest $ResourceManifest --base-url $ResourceBase --r2-config $IfConfig --r2-provider $IfProvider --r2-prefix $IfResourcePrefix
  } else {
    & $VenvPython $ResourceSync install --root $Root --manifest $ResourceManifest --base-url $ResourceBase
  }
  if ($LASTEXITCODE -eq 0 -and (Test-InteractiveFictionStarterPack $Root)) { Write-Host "[setup] Interactive Fiction Starter Pack resources synchronized."; Ensure-InteractiveFictionStoryPacks; return }
  if (Test-InteractiveFictionStarterPack $Root) { Write-Warning "IF resource sync was unavailable; preserving already-valid local Starter Pack."; Ensure-InteractiveFictionStoryPacks; return }
  throw "[setup] expanded Interactive Fiction resources are unavailable or incomplete; no monolithic bundle fallback exists."
}

function Ensure-InteractiveFictionEditorCompiler {
  if ($UpdateData) { return }

  # Ordinary consumer Setup must use the developer runtime prepared and published
  # by the Mac maintainer. Do not download compiler/toolchain inputs independently.
  $ToolRoot = Join-Path $BuildsRoot "InteractiveFiction\Tools"
  $InformHome = Join-Path $ToolRoot "Inform7"
  $Inform7 = Get-ChildItem -LiteralPath $InformHome -Filter "inform7.exe" -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  $Inform6 = Get-ChildItem -LiteralPath $InformHome -Filter "inform6.exe" -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  $Dot = Get-ChildItem -LiteralPath $ToolRoot -Filter "dot.exe" -File -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Directory.Name -eq "bin" } | Select-Object -First 1
  $Neato = if ($Dot) { Join-Path $Dot.Directory.FullName "neato.exe" } else { $null }
  if ($null -eq $Inform7 -or $null -eq $Inform6) {
    throw "[setup] Published Windows developer runtime is missing Inform 6/7 under $InformHome. Run Publish on the Mac maintainer before consumer Setup."
  }
  if ($null -eq $Dot -or -not (Test-Path -LiteralPath $Neato -PathType Leaf)) {
    throw "[setup] Published Windows developer runtime is missing Graphviz dot.exe/neato.exe under $ToolRoot. Run Publish on the Mac maintainer before consumer Setup."
  }
  $env:CINTERFORGE_INFORM_HOME = $InformHome
  $env:CINTERFORGE_INFORM6 = $Inform6.FullName
  $env:CINTERFORGE_GRAPHVIZ_DOT = $Dot.FullName
  $env:CINTERFORGE_GRAPHVIZ_NEATO = $Neato
  Write-Host "[setup] Published Interactive Fiction Editor toolchain ready: $ToolRoot"
}

function Ensure-InteractiveFictionToolchain {
  if (-not $UpdateData) { return }

  Write-Host "[setup] Ensuring Interactive Fiction maintainer toolchain for --update-data."
  $ToolRoot = Join-Path $BuildsRoot "InteractiveFiction\Tools"
  $ToolBin = Join-Path $ToolRoot "bin"
  New-Item -ItemType Directory -Force -Path $ToolBin | Out-Null
  $env:CINTERFORGE_IF_TOOL_BIN = $ToolBin
  $env:Path = "$ToolBin;$env:Path"

  # Official Inform for Windows, installed silently into a repo-local maintainer
  # directory. This package contains both the Inform 7 and Inform 6 compilers.
  $InformHome = Join-Path $ToolRoot "Inform7"
  $Inform7 = Get-ChildItem -LiteralPath $InformHome -Filter "inform7.exe" -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  $Inform6 = Get-ChildItem -LiteralPath $InformHome -Filter "inform6.exe" -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $Inform7 -or $null -eq $Inform6) {
    $InformZip = Join-Path $ToolRoot "Inform_10_1_2_Windows.zip"
    $InformExtract = Join-Path $ToolRoot "InformInstaller"
    if (-not (Test-Path -LiteralPath $InformZip -PathType Leaf)) {
      Write-Host "[setup] Downloading official Inform 10.1.2 Windows toolchain..."
      Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/ganelson/inform/releases/download/v10.1.2/Inform_10_1_2_Windows.zip" -OutFile $InformZip
    }
    Remove-Item -LiteralPath $InformExtract -Recurse -Force -ErrorAction SilentlyContinue
    Expand-Archive -LiteralPath $InformZip -DestinationPath $InformExtract -Force
    $Installer = Get-ChildItem -LiteralPath $InformExtract -Filter "Inform_10_1_2_Windows.exe" -File -Recurse | Select-Object -First 1
    if ($null -eq $Installer) { throw "[setup] Inform archive did not contain Inform_10_1_2_Windows.exe." }
    New-Item -ItemType Directory -Force -Path $InformHome | Out-Null
    Write-Host "[setup] Installing official Inform toolchain repo-locally (silent)..."
    # NSIS requires /D= to be the final argument.
    $proc = Start-Process -FilePath $Installer.FullName -ArgumentList @("/S", "/D=$InformHome") -Wait -PassThru
    if ($proc.ExitCode -ne 0) { throw "[setup] Inform installer failed with exit code $($proc.ExitCode)." }
    $Inform7 = Get-ChildItem -LiteralPath $InformHome -Filter "inform7.exe" -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    $Inform6 = Get-ChildItem -LiteralPath $InformHome -Filter "inform6.exe" -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  }
  if ($null -eq $Inform7 -or $null -eq $Inform6) { throw "[setup] Inform toolchain staging completed but inform7.exe/inform6.exe could not be found under $InformHome." }
  $env:CINTERFORGE_INFORM_HOME = $InformHome
  $env:CINTERFORGE_INFORM6 = $Inform6.FullName
  Write-Host "[setup] Inform 6/7 ready: $InformHome"

  # Native Graphviz is established only for this --update-data maintainer run.
  # Consumers never need or download this toolchain; IFPlayer uses Graphviz WASM.
  $DotPath = $env:CINTERFORGE_GRAPHVIZ_DOT
  $NeatoPath = $env:CINTERFORGE_GRAPHVIZ_NEATO
  foreach ($RequiredTool in @($DotPath, $NeatoPath)) {
    if (-not $RequiredTool -or -not (Test-Path -LiteralPath $RequiredTool -PathType Leaf)) {
      throw "[setup] Interactive Fiction runtime tool activation is incomplete before --update-data: $RequiredTool"
    }
  }
  & $DotPath -V *> $null
  if ($LASTEXITCODE -ne 0) { throw "[setup] activated Graphviz dot.exe failed validation." }
  & $NeatoPath -V *> $null
  if ($LASTEXITCODE -ne 0) { throw "[setup] activated Graphviz neato.exe failed validation." }
  Write-Host "[setup] Graphviz ready: $DotPath"

  # ZILF 1.8+ builds with the .NET 10 SDK. If dotnet is not already available,
  # stage the SDK under Builds rather than modifying the machine globally.
  $Dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
  if ($null -eq $Dotnet) {
    $DotnetRoot = Join-Path $ToolRoot "dotnet"
    $DotnetExe = Join-Path $DotnetRoot "dotnet.exe"
    if (-not (Test-Path -LiteralPath $DotnetExe -PathType Leaf)) {
      $DotnetInstall = Join-Path $ToolRoot "dotnet-install.ps1"
      Write-Host "[setup] Staging repo-local .NET 10 SDK for ZILF..."
      Invoke-WebRequest -UseBasicParsing -Uri "https://dot.net/v1/dotnet-install.ps1" -OutFile $DotnetInstall
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $DotnetInstall -Channel 10.0 -InstallDir $DotnetRoot -NoPath
      if ($LASTEXITCODE -ne 0) { throw "[setup] repo-local .NET SDK installation failed with exit code $LASTEXITCODE." }
    }
    $env:Path = "$DotnetRoot;$env:Path"
    $Dotnet = Get-Command $DotnetExe -ErrorAction SilentlyContinue
  }
  if ($null -eq $Dotnet) { throw "[setup] .NET SDK is required to build ZILF and could not be staged." }
  $DotnetExePath = $Dotnet.Source

  $ZilfCmd = Join-Path $ToolBin "zilf.cmd"
  if (-not (Test-Path -LiteralPath $ZilfCmd -PathType Leaf)) {
    $Git = Get-Command git -ErrorAction SilentlyContinue
    if ($null -eq $Git) { throw "[setup] git is required to stage ZILF." }
    $ZilfSource = Join-Path $ToolRoot "zilf-src"
    if (-not (Test-Path -LiteralPath (Join-Path $ZilfSource ".git") -PathType Container)) {
      Write-Host "[setup] Cloning ZILF maintainer compiler..."
      Remove-Item -LiteralPath $ZilfSource -Recurse -Force -ErrorAction SilentlyContinue
      & $Git.Source clone --depth 1 https://github.com/taradinoc/zilf.git $ZilfSource
      if ($LASTEXITCODE -ne 0) { throw "[setup] ZILF clone failed with exit code $LASTEXITCODE." }
    }
    Write-Host "[setup] Building ZILF..."
    & $DotnetExePath build (Join-Path $ZilfSource "Zilf.sln") -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw "[setup] ZILF build failed with exit code $LASTEXITCODE." }
    $ZilfDll = Get-ChildItem -LiteralPath $ZilfSource -Filter "Zilf.dll" -File -Recurse | Where-Object { $_.FullName -match "\\bin\\Release\\" } | Select-Object -First 1
    if ($null -eq $ZilfDll) { throw "[setup] ZILF build completed but Zilf.dll was not found under $ZilfSource." }
    $wrapper = "@echo off`r`n`"$DotnetExePath`" `"$($ZilfDll.FullName)`" %*`r`n"
    Set-Content -LiteralPath $ZilfCmd -Value $wrapper -Encoding ASCII
  }
  $env:CINTERFORGE_ZILF = $ZilfCmd
  Write-Host "[setup] ZILF ready: $ZilfCmd"
  Write-Host "[setup] Interactive Fiction maintainer toolchain ready: Inform 6 + Inform 7 + ZILF + native Graphviz."
}
