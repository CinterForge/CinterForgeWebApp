# Local development acceptance and private Cloudflare staging (future)

All localhost operation is **development**. Staging is a real private deployment running on Cloudflare, not a local server or a tunnel to a developer Mac. No cloud deployment has been implemented or verified by this increment.

## 1. Kevin and Pete — normal development workflow

From the existing Terminal checkout, pull and run the single development lifecycle:

```sh
cd ~/Source/CinterForgeTerminal
git pull --ff-only
./Cinter all dev
```

This pulls clean sibling checkouts, synchronizes content, prepares owner artifacts, builds/stages the native development app and prepares the existing shared local UCReg account service, including its pinned Python environment. Existing databases, IDs, passwords and licenses are preserved. A fresh developer machine receives a unique randomly generated local admin credential in `~/Source/Builds/Applications/UCReg/Hosted/Data/local-admin.json` (mode 0600). Read it locally, use the credentials to sign in, and remove the file after recording or changing the password securely. It is never logged or published. If a database already exists no credential file or extra administrator is generated. The account DB remains `Builds/Applications/UCReg/Hosted/Data/ucreg.sqlite3`. Do not reset it. If you ran the earlier mislabeled staging commands, `Builds/Applications/UCReg/Staging` is left untouched as obsolete local test data; it is not an active staging environment or an account authority. No automatic merge or deletion.

After the build, open the native development app (or `./Cinter run dev`), or stop the app and run `./Cinter run local` from Terminal. The latter delegates to the existing WebApp owner; the same command also works directly in `CinterForgeWebApp`. Browse **http://localhost:20380/**. These are alternative local hosts, not two applications. No separate setup, database initialization, build or service startup is required. Missing owner checkouts, explicit EULA/toolchain consent and actual dependency failures remain ordinary preflight requirements. No Cloudflare credentials needed.

**Use the ordinary development commands above.** UCReg → Login exposes Steam automatically on the normal live browser origin. For other providers, register the actual CinterForge OAuth application once; place its developer credentials in the existing private `~/dev/config.json` (or `~/cfdev/config.json`, whichever is already in use), in `providers.ucreg_auth.env`, using the credential field names in section 3. Never add credentials to source, a Hugo configuration, a ZIP, or a command line. No configuration is needed for Steam. Apple remains disabled on HTTP localhost. No new config file or account environment is introduced. Missing or incomplete optional local credentials leave only that provider unavailable, rather than aborting startup.

Native Dev retains `entitlements account` / `entitlements full` for existing entitlement tests. The native transport supports password login against the same database; native external-provider browser handoff remains outstanding. Automated tests run via the WebApp owner's `./Cinter test local`. Ordinary `run local` is Full, so license-denial checks below apply to the existing account-policy test gateway/automated tests, not unrestricted engineering Dev. The previous `--account-policy` and `--restricted` invocations remain compatible for explicit regression testing, not the ordinary workflow and not a federation prerequisite. No `initialize/build/run staging` local commands.

### Acceptance checklist

| Test | Expected outcome |
|---|---|
| Anonymous window | Terminal, Collection, Cinter, Forge, UCReg; no paid workspace access. Public Registry should work given its real public archive. |
| UCReg Login as local admin | Same existing login form; persistent CinterForge ID. Admin has no paid entitlement by virtue of role alone. |
| Create a separate test member and log in in a separate browser profile | Permanent ID, no paid grants, no admin operations. |
| Grant Code to member using existing admin Manage control | Code appears after refresh/focus (or within 15 seconds while visible). A genuine built Code workbench is served only to authorized member. |
| Revoke Code while member is in Code | Code disappears, workspace returns to Terminal; re-requesting the workbench path below is denied. Verify active panels and cached previews as well; already downloaded bytes cannot be remotely erased. |
| Grant Developer and Code, revoke Developer | Code remains; Publisher disappears. Revoke final Code grant and verify both denied. |
| Direct request `/codeoss/out/vs/code/browser/workbench/workbench.html` | 401 when anonymous, 403 when signed in without Code; 200 for entitled user if real owner build exists. The workbench is not publicly cached. |
| Request `/api?resource=command` or `/terminal-games/projects/private/index.html` | Alias/private path refused. |
| Change password in existing account section | Wrong password rejected; correct password invalidates sessions. Log in again using the new password, same ID and grants. |
| Admin recovery for separate test member | Confirm administrator password and reason. Old member sessions and linked identities invalidated; new password works, same ID and grants. Never send a password in chat. Verify claimant independently before using this function. |
| Stop/restart local preview | Member ID, licenses and recovery audit survive, without reinitialization. |
| Code full experience | Verify actual tree, Site, Game/play, Terminal panel, artwork/audio/3D/document previewers. Only `story.ni` present was Pete's reported problem; this increment does NOT claim to restore all missing previewers or published project closure. |

All five provider controls (Microsoft, Steam, Apple, Google and Discord) remain visible in UCReg → Login. Signed-out controls say Sign in with; signed-in controls say Connect and show connected identities. Unconfigured providers are disabled and marked Not configured; failed discovery leaves all options disabled with a visible status. Steam is automatically available in ordinary browser Dev. Link it to your existing account and verify the return to UCReg, then sign out and sign in with the linked identity. Do not configure fake provider credentials to enable buttons. Apple requires the named HTTPS staging environment. No real third-party credentials or callbacks were available for automated verification.

## 2. Actual private Cloudflare staging — next deployment milestone

Staging is a live, restricted HTTPS environment **running on Cloudflare**. It must use a persistent cloud account database and private cloud assets, and be independent of both developers' computers. Cloudflare Access should restrict it to named testers. Do not use a quick tunnel or a tunnel to a local development service. The existing Python service, transactional schema and shared authored WebApp must be retained or ported only after compatibility is verified. Cloudflare-native execution and transactional storage compatibility, migrations, secure secrets, provider callbacks, private R2 access, backup/restore, HTTPS and cache policy are separate engineering/deployment work, not delivered by `run local`. No public DNS transfer or Stripe integration until private staging is accepted. No developer bootstrap credentials or private local Builds are deployable inputs.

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
