# CinterForge WebApp

The **CinterForgeWebApp** repository owns the single integrated Hugo WebApp,
portable Python mini-server, embedded Code/Voxel/Converter browser components,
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

- `Builds/websites/dev` — integrated WebApp, Code, Voxel and Converter.
- `Builds/websites/site` — corporate Hugo site and CFOS technology pages.
- `Builds/WebApps/CinterForgeWebApp/2026` — standalone integrated distribution.
- `Builds/CreativeSuite/Zipped/CinterForgeWebApp-2026.zip` — versioned release.

`CinterForgeConverter/CC build web` owns the authored Converter frontend and
portable Python bridge. Website-only developers do not need its source checkout:
`static/Code/Libs/CinterForgeVendor/Converter-Web.cflib` contains a checksum-pinned
built component of that repository. When a sibling Converter source checkout is
present, its live `CC build web` output is used instead. Refresh the pinned
bundle after building an approved Converter Web release.

`CinterForgeOS` owns the published versioned CFOS documentation package.
`cinterforge_website` owns the combined lifecycle entry point and VS Code
workspace; the WebApp repository does not carry another root `Cinter` command.

For a static preview without the mini-server (WebApp launch disabled):

```bash
hugo server --source ../cinterforge_website --port 1313
```

The product-page launch guard only enables when a valid compatible API
responds **on the same origin**; raw Hugo serves no API and stays disabled.
