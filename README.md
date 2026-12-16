# CinterForge WebApp

**Plan checkpoint: December 16, 2026 (Drop 83 delivered; Drop 84 unfinished).** The target contracts below supersede conflicting older design text. They are not release certification. Current native evidence: Terminal compiled on macOS; Stories published; Plugins built, staged and tested before R2 publication failed; Assets sync conflict, UCReg separation, end-to-end Plugins publication and installed Terminal launch remain open. Do not publish or expose unfinished features as available.

### Integrated WebApp and Converter (target and current gap)

`cinterforge_website` owns the combined Hugo lifecycle (`./Cinter setup/build/stage/test/all web` as separate commands), consuming CinterForgeWebApp. Converter owns Conversion Queue and Asset Search; the current frontend producer is `./CC build web` from Converter. The standard `./Cinter` Converter lifecycle and automatic WebApp consumption are planned, not delivered: current tests explicitly exclude the Converter vendor artifact and sibling build. Plugins invokes only Converter `setup-databases`, `databases`, `test-databases`; it does not build the frontend or native engine. Restore integration and acceptance before exposing the workspace. Target loopback Converter service: 20340, shared RuntimeEnv, native job/progress/cancel/error plumbing. Voxel owns Assets Report, Blockify, Assets commands and Terrain Atelier. Reuse local pinned Babylon, not CDN copies. Converter must consume independently installed provider indexes rather than bundle a unified search DB. Legacy CreativeSuite output paths and native packaging still need migration. No installed app writes into developer Builds.

### Product ownership and packaging (current plan)

Free CinterForge Terminal includes IF/retro games, Computer Museum, Collection, Cinter (built-in Pleias) and baseline Forge. Permanent Desktop workspaces: Terminal (default), Collection, Forge, Cinter and Registry where configured; dynamic native sessions remain. Registry discovery is distinct from Identifire recognition. Paid workspaces require installation and entitlement; paid unentitled commands hidden, entitled uninstalled and free uninstalled commands visible disabled, installed authorized commands enabled. Catalog lists every product, including Coming Soon. No fabricated purchases or entitlements. Commercial Installer Cards enable bundled software without a second payload Card.

| SKU ID | Scope |
|---|---|
| `CinterForgeCode` | IDE with embedded Terminal |
| `CinterForgeConverter` | Conversion Queue (landing), Asset Search, shared native conversion engine |
| `CinterForgePublisher` | CraftMaster and CraftMaster commands |
| `CinterForgeVoxel` | Assets Report (landing), Voxel editor, Blockify, all Assets commands, Terrain Atelier |
| `CinterForgeDesignerBundle` | Named bundle; exact grants pending approval |
| `CinterForgeDeveloperBundle` | Named bundle; exact grants pending approval |
| `CinterForgeUltimate` | Named bundle; exact grants pending approval |

Prices, bundle membership and release dates are not approved; the earlier $10 assumptions are financial-model placeholders only. Content Packs and paid Companion are separate. Stable CinterForge IDs, not Steam App IDs, determine product identity. Account/commerce comes after free Terminal acceptance. General-purpose conversion expansion follows Terminal and Companion.

The **CinterForgeWebApp** repository owns the single integrated Hugo WebApp,
portable Python mini-server, embedded Code/Voxel browser components (Converter integration outstanding),
and release package builder. The **`cinterforge_website`** repository owns the
root command that builds and launches **both Hugo sites together**.

From the sibling workspace:

```bash
cd cinterforge_website
./Cinter setup web
./Cinter build web
./Cinter stage web
./Cinter test web
```

`./Cinter test web` launches the staged mini-server, verifies same-origin
`/api/health`, and opens `/products/cinterforge-desktop/`. Ctrl-C stops it.
For automated acceptance use `./Cinter test web --smoke --no-browser`.
Generated content stays under sibling `Builds`, including:

- `Builds/websites/dev` — integrated WebApp, Code and Voxel; Converter pending.
- `Builds/websites/site` — corporate Hugo site and CFOS technology pages.
- `Builds/WebApps/CinterForgeWebApp/2026` — standalone integrated distribution.
- `Builds/CreativeSuite/Zipped/CinterForgeWebApp-2026.zip` — versioned release.

`CinterForgeConverter/CC build web` owns the authored Converter frontend and
portable Python bridge. The current Website lifecycle does not consume that output. Restore and verify the real component integration before documenting it as shipped.

`CinterForgeOS` owns the published versioned CFOS documentation package.
`cinterforge_website` owns the combined lifecycle entry point and VS Code
workspace; the WebApp repository does not carry another root `Cinter` command.

For a static preview without the mini-server (WebApp launch disabled):

```bash
hugo server --source ../cinterforge_website --port 1313
```

The product-page launch guard only enables when a valid compatible API
responds **on the same origin**; raw Hugo serves no API and stays disabled.
