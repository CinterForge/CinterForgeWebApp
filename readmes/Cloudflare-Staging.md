# Local development acceptance and private Cloudflare staging (future)

All localhost operation is **development**. Staging is a real private deployment running on Cloudflare, not a local server or a tunnel to a developer Mac. The compatibility fixture is not a cloud deployment.

## 1. Normal development workflow

The Server owns the single local UCReg account authority: the same Python Workers application intended for Cloudflare, executed locally using workerd on port 20350. The native RuntimeEnv remains the existing owner of native tools and launchers, not a second account backend. Both applications use the same persistent local account service. There is no backend-selection switch, separate manual service launch or silent fallback.

```sh
cd ~/Source/CinterForgeTerminal
git pull --ff-only
./Cinter all dev
```

Open the full native development app normally (or `./Cinter run dev`). Its account transport starts or reuses the Server service automatically. To test the browser, quit the native app and run `./Cinter run local` from Terminal or CinterForgeWebApp. Browse **http://localhost:20380/**. The native CardService and browser gateway share that port, so do not run both frontend hosts simultaneously. All native workspace capabilities remain under their original owners. Full Dev does not enforce commercial gating; use the existing account-policy regression mode for negative entitlement tests.

The existing lifecycle prepares the pinned Workers target and reuses the managed Server RuntimeEnv. The local UCReg service is independent of either frontend gateway. Existing applications and source checkouts remain required. No Cloudflare credentials or provisioning are needed.

On the first account-service start, an existing version-2 database at `Builds/Applications/UCReg/Hosted/Data/ucreg.sqlite3` is read without writes and copied transactionally into `Builds/Applications/UCReg/Cloudflare/Data`. All supported rows, IDs, password hashes, licenses, sessions, Registry data and AUTOINCREMENT high-water marks are retained. The original is a read-only migration source/backup, not an active backend. Migration is limited to a validated schema and 8 MiB JSON snapshot; unexpected schema, size, integrity or divergent populated Worker data fail closed without a reset or merge. Do not delete either database to bypass a migration failure. Fresh installations without an existing database receive unique private bootstrap credentials in `Builds/Applications/UCReg/Cloudflare/local-admin.json` (mode 0600). Keep them private and record or change the password securely; no extra admin is generated for an existing native database.

`./Cinter test local` consumes the existing RuntimeEnv. The explicit `setup/build/stage/test cloudflare` lifecycle is for the prepared Workers artifact, not an alternate local application mode. `test cloudflare` uses disposable isolated storage on 20384 and includes the actual application HTTP routes, migration, crypto and restart contracts. `run local` is the normal browser command. Neither command deploys a service.

### Acceptance checklist

| Test | Expected outcome |
|---|---|
| Anonymous window | Terminal, Collection, Cinter, Forge, UCReg; no paid workspace access. Public Registry should work given its real public archive. |
| UCReg Login as local admin | Same existing login form; persistent CinterForge ID. Admin has no paid entitlement by virtue of role alone. |
| Create a separate test member and log in in a separate browser profile | Permanent ID, no paid grants, no admin operations. |
| Grant Code to member using existing admin Manage control | Code appears on the next successful account poll (scheduled every 15 seconds while visible), on returning to the tab, or on focus; the same signed-in administrator’s own grant forces a fresh request after commit. No restart. A genuine built Code workbench is served only to authorized member. |
| Open Store while a second administrator grants or revokes a product | Existing product ownership labels and detail action update from the account snapshot. Owned products leave the preview cart. No purchase, installation or payment is implied. Full Dev remains Full, and test checkout is separate from real account ownership. |
| Revoke Code while member is in Code | Code disappears, workspace returns to Terminal; re-requesting the workbench path below is denied. Verify active panels and cached previews as well; already downloaded bytes cannot be remotely erased. |
| Grant Developer and Code, revoke Developer | Code remains; Publisher disappears. Revoke final Code grant and verify both denied. |
| Direct request `/codeoss/out/vs/code/browser/workbench/workbench.html` | 401 when anonymous, 403 when signed in without Code; 200 for entitled user if real owner build exists. The workbench is not publicly cached. |
| Request `/api?resource=command` or `/terminal-games/projects/private/index.html` | Alias/private path refused. |
| Change password in existing account section | Wrong password rejected; correct password invalidates sessions. Log in again using the new password, same ID and grants. |
| Admin recovery for separate test member | Confirm administrator password and reason. Old member sessions and linked identities invalidated; new password works, same ID and grants. Never send a password in chat. Verify claimant independently before using this function. |
| Stop/restart local preview | Member ID, licenses and recovery audit survive, without reinitialization. |
| Code full experience | Verify actual tree, Site, Game/play, Terminal panel, artwork/audio/3D/document previewers. Only `story.ni` present was Pete's reported problem; this increment does NOT claim to restore all missing previewers or published project closure. |

The five provider controls remain visible. The Worker adapter currently returns no enabled providers and fails closed on start/callback; federation and real outbound HTTP still need implementation and acceptance before release. The existing federation code remains reference-only while that port is completed. Multipart CSV is parsed by the existing local WebApp gateway and handled by the shared Worker account operation. Direct hosted multipart handling, hosted TLS, concurrency, CPU limits, private R2 and recovery remain separate unaccepted work. The preceding checklist defines acceptance targets, not a claim that the complete application has passed.

## 2. Actual private Cloudflare staging — next deployment milestone

Staging is a live, restricted HTTPS environment **running on Cloudflare**. It must use a persistent cloud account database and private cloud assets, and be independent of both developers' computers. Cloudflare Access should restrict it to named testers. Do not use a quick tunnel or a tunnel to a local development service. The existing Python service, transactional schema and shared authored WebApp must be retained or ported only after compatibility is verified. Cloudflare-native execution and transactional storage compatibility, migrations, secure secrets, provider callbacks, private R2 access, backup/restore, HTTPS and cache policy are separate engineering/deployment work, not delivered by `run local`. No public DNS transfer or Stripe integration until private staging is accepted. No developer bootstrap credentials or private local Builds are deployable inputs.

### December 26 compatibility review (not a deployment)

The existing source closure is `CinterForgeWebApp` (Hugo, restricted browser assets and browser route ownership), `CinterForgeServer` (`cf/hosted/ucreg.py`, `accounts.py`, `federation.py`, `commerce.py`), and Terminal's native transport. The separately supplied `User Accounts` PHP include/setup archive is legacy migration reference, not a second account implementation. Never ship its DB configuration, seeds or credentials. No local test database or bootstrap administrator should become the cloud database.

The current `LocalAPI.guard` intentionally requires loopback and validates Host/Origin/CSRF, and `Registry.transaction` / `Accounts.transaction` use SQLite file connections with `BEGIN IMMEDIATE`, row objects and conditional reads/writes. Native transport also explicitly rejects production. `runtime/live.py` orchestrates local-only owner processes and ports; it must not be the public ingress. `runtime/stage_browser.py` is the existing restricted asset producer, not a cloud deployment. Paid browser routes must be authorized before assets are served; deploying its output as an unrestricted static directory would bypass that contract.

**Preferred compatibility candidate, not yet accepted:** one Cloudflare Python Worker ingress with a SQLite-backed Durable Object for the single staging account/Registry authority. Keep existing Python account semantics, schema and route contracts. Verify the synchronous transaction callback API and Python runtime/package compatibility before porting the transport. No SQL-over-HTTP shim or parallel ledger. D1 rejects explicit transaction-control SQL; translating `BEGIN IMMEDIATE` into independent D1 calls would break atomicity. Cloudflare Containers preserve normal CPython but use ephemeral disks by default; a local SQLite file, periodic object upload or immutable snapshot is not a durable payment/account commit. R2 is object storage, not the account transaction store. Do not deploy either shortcut.

The Python Worker compatibility date controls the Pyodide ABI. The fixture's `2026-12-23` date selects Python 3.14 and is aligned with pinned workerd 1.20261223.1. The Server-owned compatibility target explicitly selects upstream Pyodide 314.0.6 wheels for bcrypt 5.0.0, cryptography 47.0.0, cffi 2.0.0 and pycparser 3.0, plus pure-Python six 1.17.0, PyJWT 2.15.1 and workers-runtime-sdk 1.9.7 from exact PyPI artifacts. The Pyodide lock declares six for cryptography; its universal wheel has separate Python 2 and Python 3 metadata tags. These are candidate target dependencies, not native RuntimeEnv requirements or an accepted Worker closure. The PyJWT target pin includes published fixes subsequent to 2.13.0; native dependency security remediation requires a separately verified RuntimeEnv update. The direct Worker upload API supports Python modules but does not resolve dependencies or establish runtime compatibility.

### Preparing the compatibility candidate

From CinterForgeWebApp, use the existing lifecycle:

```bash
./Cinter setup cloudflare
./Cinter build cloudflare
./Cinter stage cloudflare
./Cinter test cloudflare
```

Run each subsequent verb only after the preceding one succeeds. Setup obtains the versioned upstream Pyodide catalog and verified target wheels using the existing HTTPS downloader. The catalog must declare ABI `2026_0` and architecture `wasm32`; its producer version and Python version are informational (Pyodide decouples the lockfile from the runtime release). Exact candidate wheel filenames, dependency closure and SHA-256 checks remain mandatory. Setup reports the observed lock metadata and retains the catalog and wheels in `Builds/Tools/Cloudflare/Pyodide-314.0.6`. Setup also acquires the platform-specific official workerd prebuilt (1.20261223.1) and matching Pyodide runtime bundle, verifying their published SHA-256 digests in the existing visible Cloudflare tools directory. Build uses only those prepared inputs and the authored portable Server modules to produce `Builds/Intermediates/WebApps/CloudflareCompatibility/Built/Compatibility.zip` with vendored `python_modules` and per-file hashes. Stage verifies the complete candidate and publishes the identical archive under the adjacent `Staged` directory. Neither Build nor Stage downloads dependencies. No native Python packages are installed, and no pywrangler environment is created. Vendor the official `workers-runtime-sdk` wheel as a complete SHA-256-pinned release. Preserve its files and metadata unchanged with standard wheel path relocation, retaining only safe archive extraction and collision checks; do not impose an SDK-internal filename or executable-content allowlist. Cloudflare processes SDK startup hooks in `python_modules/` for the selected compatibility date (see compatibility flags). The SDK is never installed or executed on the native host. Unknown dependencies are reported together across the selected Pyodide wheels; unknown dependencies or unsupported wheel layout fail closed. The prepared target still requires runtime acceptance.

The archive is a compatibility candidate, not an API deployment payload or a release. Its `Candidate.json` explicitly records `runtime_accepted: false` and `deployment_authorized: false`. The `test cloudflare` verb verifies the prepared candidate and pinned runtime, then attempts actual local workerd execution on loopback port 20384 with a per-run synthetic probe token. It creates a disposable SQLite Durable Object namespace under Builds intermediates, checks the existing crypto and transaction contracts, restarts workerd and verifies the same committed synthetic account. The application HTTP acceptance additionally bootstraps a disposable account store, tests login, duplicate user rejection, admin grants, CSRF, member authorization, session/identity persistence after restart, revocation and logout. It does not acquire dependencies, use the native database, or intentionally access external services. This execution path must pass on the real target; the reference controller tests are not workerd acceptance. Outbound provider HTTP, cloud CPU limits, concurrent requests, hosted persistence and PITR remain separate acceptance gates. Do not deploy this archive or configure cloud resources. No real Workers crypto, HTTP, transaction, recovery or persistence result follows from successful packaging.

The shared account core uses the already-required cryptography package’s `PBKDF2HMAC` with SHA-256 for both native and Workers password derivation; the Worker Python build does not provide `hashlib.pbkdf2_hmac`. Preserve the existing 600,000-round current and 200,000-round legacy formats, UTF-8 encoding, salt and derived-key lengths, and constant-time comparison. No password migration or new dependency is required. The compatibility probe verifies fixed independent CPython-generated current and legacy password records as well as new hashes; real runtime acceptance remains mandatory.

Relevant provider documentation:
- https://developers.cloudflare.com/workers/languages/python/how-python-workers-work/
- https://github.com/cloudflare/workerd/releases/tag/v1.20261223.1
- https://pyodide.org/en/314.0.6/usage/packages-in-pyodide.html
- https://developers.cloudflare.com/workers/platform/infrastructure-as-code/
- https://developers.cloudflare.com/workers/configuration/compatibility-flags/
- https://developers.cloudflare.com/workers/languages/python/
- https://developers.cloudflare.com/workers/languages/python/packages/
- https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- https://developers.cloudflare.com/d1/sql-api/sql-statements/
- https://developers.cloudflare.com/containers/faq/

Implement and accept in this order:

1. Server-owned cloud compatibility proof with actual Cloudflare runtime: verify transaction commit/rollback, account-ID uniqueness, overlapping grants, session invalidation, legacy password verification (bcrypt and PBKDF2), callback proof verification, and required Python cryptography and HTTP dependencies. Check cold-start/restart persistence and point-in-time restore. Keep the local database/schema behavior intact. If the candidate fails, stop with the actual incompatibility rather than choosing an unverified fallback.
2. Move existing route semantics behind the approved hosted adapter. Preserve trusted HTTPS origin, CSRF, session cookies, federated callback checks, rate limiting, and authorization. Deny native-only routes. Route protected browser assets through the same authority; never publish protected assets directly or cache personalized/account API responses. Private stage hostname and Access policy must be configured before deployment; disable alternative public endpoints. Do not weaken the existing local guard.
3. Stage the existing authored browser artifact using the existing producer and reviewed component closure, with the actual private HTTPS origin. Use separate cloud bindings/secrets/data for staging, not local Builds or production. Verify public Registry access, approved components and byte-range behavior, and private R2 object authorization. Preserve the normal `./Cinter` lifecycle; do not add local staging launchers.
4. Deploy with authenticated Cloudflare access and named testers, invite a staging admin/member with no imported local credentials, then verify accounts, grants and revocations, real provider callbacks, production native sign-in, recovery and backup/restore. Verify stage remains inaccessible from unapproved hosts/clients. No production DNS changes.
5. After private staging acceptance, register the ten current paid license SKUs in Stripe test mode; Terminal is free, Companion is a separate future subscription decision. Connect Checkout and verify/persist signed payment events before returning to entitlement fulfillment. Plan a separately authenticated, signature-verified webhook ingress compatible with Stripe server-to-server delivery; never bypass access control for other endpoints.

**Execution status:** this review does not provision Cloudflare, create a Worker or storage binding, port the hosted API, or deploy a stage. The local compatibility candidate does not require Wrangler or Cloudflare credentials. Do not treat local tests or the compatibility candidate as cloud acceptance.

### Cloudflare-Compatibility-05 (December 27) — RuntimeEnv and portable account core

The existing Server-owned RuntimeEnv is the native runtime for both the WebApp local gateway and Terminal account service. The account HTTP and crypto packages are declared in the Server's canonical `requirements.txt` and selected by the RuntimeEnv wheelhouse producer: aiohttp, bcrypt, PyJWT and cryptography. The relocated developer runtime is `Builds/Applications/CinterForgeServer/Installed/<platform>/<arch>/RuntimeEnv`. Both consumers launch its existing relocation-safe entrypoint. The ordinary development lifecycle reuses it when compatible; if packages are absent, the WebApp invokes the shared Server RuntimeEnv dependency preparation and Terminal's existing materializer (reusing accepted bytes where possible), never `pip` into an installed runtime or creates another venv. Preserve `Builds/Applications/UCReg/Hosted/Data/ucreg.sqlite3` exactly. The legacy Hosted/Environment directory is unused; leave existing files alone during the cutover. Installed native clients and remote authentication remain separate release acceptance.

Cloudflare Workers execute Python compiled to WebAssembly, not the desktop CPython interpreter or its native wheels. RuntimeEnv is the native execution closure; the Workers target needs its own compatible build artifact. The same account source is shared: `ucreg_core.py` contains the existing schema, migrations, account snapshots, password verification and session policy; `ucreg.py` and `federation.py` retain their native aiohttp transport. The compatibility fixture stages only the portable source and uses the explicit WASM target candidates described above. It no longer requests the native aiohttp wheel for the WASM target. No authentication algorithm, account data or entitlement semantics have been intentionally changed. The real target's bcrypt/cryptography/PyJWT availability, HTTP transport, crypto cost, storage transactions and restart persistence still require proof.

**Do not configure cloud resources yet.** Run the local workerd candidate only after successful Setup, Build and Stage. The earlier pywrangler bootstrap produced hidden `.venv-workers` and failed resolving aiohttp for Pyodide; it is no longer invoked. The supported preparation verbs above use only visible Builds paths and the existing lifecycle. CPython reference tests remain part of `./Cinter test local`; they do not stand in for actual Workers acceptance. No manual installations or alternate native application environment. Do not remove old tool directories automatically.

**Additional portability finding:** `Registry.transaction` and `Accounts.transaction` currently use Python context managers with `BEGIN IMMEDIATE`; Durable Object SQL requires callback transactions. Existing `LocalAPI` and federation handlers also call `asyncio.to_thread` for password operations, while Python Workers documents nonfunctional threading. Do not reuse those socket/server handlers verbatim or silently disable password verification. After compatibility passes, use the existing synchronous domain functions with an approved callback transaction boundary and a Worker request/response and provider transport adapter, preserving local aiohttp behavior, rate limits, CSRF and session rechecks. Do not hold a storage transaction across outbound I/O. See https://developers.cloudflare.com/workers/languages/python/stdlib/ and https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/. The local runtime does not support PITR; verify actual Cloudflare recovery separately on synthetic data before private staging acceptance.

## 3. Federated sign-in on the HTTPS stage

The existing shared login screen displays all five providers and enables only those configured and not already linked to the signed-in account. Cloudflare staging supplies the same credential names through its deployment secret facility (not Hugo params, browser JS, source, the ZIP, shell history or chat). Local Dev reads only the existing private developer provider configuration; do not export these variables manually to start the app. Each provider uses its real account registration and exact HTTPS callback. Examples for the selected stage hostname:

| Provider | Server configuration | Callback path |
|---|---|---|
| Google | `CINTER_AUTH_GOOGLE_CLIENT_ID`, `CINTER_AUTH_GOOGLE_CLIENT_SECRET` | `/api/v1/auth/callback/google` |
| Microsoft | `CINTER_AUTH_MICROSOFT_CLIENT_ID`, `CINTER_AUTH_MICROSOFT_CLIENT_SECRET` (register supported account types) | `/api/v1/auth/callback/microsoft` |
| Discord | `CINTER_AUTH_DISCORD_CLIENT_ID`, `CINTER_AUTH_DISCORD_CLIENT_SECRET` | `/api/v1/auth/callback/discord` |
| Apple | `CINTER_AUTH_APPLE_CLIENT_ID` (Services ID), `CINTER_AUTH_APPLE_CLIENT_SECRET` (server-side Apple-signed client-secret JWT; plan rotation) | `/api/v1/auth/callback/apple` |
| Steam | `CINTER_AUTH_STEAM_ENABLED=1` (OpenID 2.0, no OAuth client secret) | `/api/v1/auth/callback/steam` |

Prefix the callback path with the exact HTTPS stage origin. Enable only providers that have been configured, and restart staging. Do not request email/name from Apple in this first link-only flow. Test each provider individually using an invited member: password sign in, Connect provider with password confirmation, complete provider authorization, return and reopen UCReg to verify the connected identity. Sign out, then Sign in with that same provider; ID and license grants must match. Try linking the same provider identity to another invited account; it must fail, never merge by email. Cancel authorization and confirm the prior account remains safe. Repeat in another browser profile. No provider token is persisted. A previously unlinked identity cannot create a staging account. Admin-assisted recovery is available; automated email recovery and public self-registration are deferred.

## 4. Remaining gates before commercial deployment

The private stage is a place to verify these features, not proof of complete production readiness. Still needed: real registration/callback acceptance for all enabled providers, native secure remote authorization handoff and device credential storage/revocation (native local sign-in is not production remote login), public enrollment and self-service recovery/mail, complete protected owner-operation inventory, private R2 entitlement/object ACL and account-scoped downloads, full published project/game/site/previewer closure and all workspace/Card acceptance, verified production hosting/data migration/backup/rollback, and platform release acceptance. No private asset uploads or public product downloads should be configured before authorization is complete. Stripe sandbox only after the private stage and its account authorization pass; Avatar Cards after the cash register; comprehensive Card tests before public deployment/Terminal release.

Kevin retains native header work; Pete confirmed the two previous native test failures resolved. No header or those native test files changed in this increment.
