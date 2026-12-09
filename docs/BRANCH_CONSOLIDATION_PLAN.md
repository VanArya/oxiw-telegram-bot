# Catalog Core branch consolidation plan

## Objective

Move the live Catalog Core implementation from `feature/catalog-admin-panel` into a maintainable release line based on `main`, without regressing the newer Telegram bot runtime currently on `main`.

This is a migration plan, not authorization to change the Render production branch.

## Verified baseline (2026-12-09)

- Telegram Bot Render service uses `main`.
- Catalog Core Render service currently uses `feature/catalog-admin-panel`.
- `main` and `feature/catalog-admin-panel` are diverged: the feature line is 82 commits ahead and 32 behind `main`.
- The two lines contain distinct, valuable work. The feature line has the newer Catalog Core admin/API, taxonomy migration, episode management, reconciliation, rate limiting, and admin payment workflows. The main line has newer Telegram runtime work, including early HTTP listener binding, private-chat restrictions, bounded/expiring user state, and modular download-token handling.
- Therefore, merging the entire feature branch into `main` is unsafe. In particular, do not replace `index.js` or Telegram-specific modules with the older feature-branch versions.
- The currently live Catalog Core service must remain on its present branch until the replacement passes staging and parity checks.

## Ownership boundaries for selective integration

### Preserve from `main` unless a reviewed dependency requires otherwise

- Telegram bot entrypoint and webhook/runtime behavior (`index.js`, `security.js`).
- Telegram-specific state, chat-scope, download-token, and payment configuration modules.
- Existing main-branch tests for bot privacy, readiness, download tokens, and Telegram catalog client behavior.
- Main-branch operational and product-baseline documentation.

### Port selectively from `feature/catalog-admin-panel`

- Catalog Core public/admin API and runtime composition.
- Admin web application and its authentication/session coordination.
- Firestore catalog metadata, writable metadata, role, audit, and migration adapters.
- Google Sheets catalog mapping/provider improvements.
- Country/genre taxonomy and migration tooling.
- Episode identity, registration, and integrity modules.
- Catalog-specific rate limiting, caching, reconciliation, and their tests.
- Catalog-specific operational documentation and ADR updates.

### Files requiring explicit merge, not blind overwrite

- `package.json` and `package-lock.json`: combine scripts/dependencies, then regenerate the lockfile with the pinned Node/npm toolchain.
- `.env.example`: preserve both bot and Catalog Core variable contracts without including secret values.
- `src/catalog-admin-api.js`, `src/catalog-admin-content-reader.js`, `src/catalog-operational-runtime-factory.js`, `src/catalog-runtime-factory.js`, `src/google-sheets-catalog-provider.js`, and Firestore adapters: compare behavior and tests before selecting or combining implementations.
- `admin-web/*`: preserve the newer Catalog Core admin implementation, while verifying it remains compatible with the main-branch runtime and same-origin configuration endpoint.
- Shared tests: retain both suites and resolve fixtures/contracts deliberately.

## Execution sequence

1. Freeze feature-branch changes during the integration window and record the exact Render deploy SHA.
2. Create a short-lived integration branch from the latest `main`; never rebase or force-push the live feature branch.
3. Port Catalog Core-owned modules and tests in small logical groups, preserving main-owned Telegram runtime files.
4. Reconcile package scripts, dependencies, environment examples, documentation, and ADRs.
5. Run the full test suite and static checks; add regression tests for any changed cross-boundary contracts.
6. Deploy the integration branch to a separate non-production Catalog Core service using non-production credentials and data.
7. Verify public API compatibility, admin authentication/roles, audit writes/reads, taxonomy, episode management, rate limits/cache, payment administration, and Firestore readiness.
8. Compare representative API responses and data reconciliation results against the current production Catalog Core.
9. Switch the existing Render Catalog Core service to the integration branch only after all checks pass and a rollback deploy is recorded.
10. Keep `feature/catalog-admin-panel` intact for rollback until the new release has remained healthy through an agreed observation window; archive it only afterward.

## Rollback

- Keep the current Render branch and last known-good deploy SHA recorded.
- If readiness, API parity, admin authorization, or data integrity checks fail, switch the Catalog Core service back to `feature/catalog-admin-panel` and redeploy its last known-good SHA.
- Do not run destructive migrations as part of branch cutover. Data migrations require a separate backup, dry-run, verification, and rollback plan.

## Completion criteria

- Telegram Bot and Catalog Core use the intended release branch without sharing accidental runtime regressions.
- Full CI passes on the integration branch.
- Staging parity and security checks pass.
- Production Render deploy reports live and readiness endpoints pass.
- Branch protection and PR review rules are active on `main`.
- The old feature branch remains available until rollback is no longer required.
