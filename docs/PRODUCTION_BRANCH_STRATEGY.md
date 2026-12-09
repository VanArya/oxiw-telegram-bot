# OXIW production branch strategy

- Decision date: 2026-12-09
- Status: Accepted as the temporary production topology; reassess after selective integration and cutover tests.
- Scope: `VanArya/oxiw-telegram-bot`, `VanArya/oxiw-download-bot`, and `VanArya/Oxiw`.

## Decision: production is service-specific, not one universal branch

| Service | Repository | Production branch | Reason |
|---|---|---|---|
| Telegram Bot | `VanArya/oxiw-telegram-bot` | `main` | Contains the currently deployed Telegram runtime. |
| Download Bot | `VanArya/oxiw-download-bot` | `main` | The deployed Download Bot tracks its repository's main branch. |
| Catalog Core | `VanArya/oxiw-telegram-bot` | `feature/catalog-admin-panel` | Render currently deploys Catalog Core from this branch; it contains the Catalog Core/admin implementation not yet safely integrated into main. |
| Public website | `VanArya/Oxiw` | `main` | The existing public wrapper remains on main until the independent Next.js site passes acceptance and an explicit cutover. |

This is an intentional transitional topology. A branch named `feature/` is still a production branch when a live service deploys from it. Catalog Core's branch must receive production-grade protection.

## Divergence decision

The divergence between `main` and `feature/catalog-admin-panel` in the Bot repository is accepted as intentional for now; neither branch is to be merged wholesale into the other.

- Keep Telegram Bot runtime changes on `main`.
- Keep Catalog Core/admin changes on `feature/catalog-admin-panel` until reviewed selective integration is complete.
- Do not merge the full feature branch into main: it contains Catalog Core/admin work and other changes that must not replace or regress the active Telegram Bot runtime.
- Do not merge main wholesale into the Catalog Core production branch: classify commits and dependencies, then port only required shared fixes through reviewed PRs.
- Every cross-branch change must be a focused PR with tests and an explicit deployment impact assessment.
- Preserve the Render service-to-branch mapping until a replacement branch is tested, deployed, and verified healthy.

The current comparison is materially divergent (main is 38 commits ahead of feature; feature is 82 commits ahead of main at the time of this decision). Counts will change; this document records the policy, not immutable counts.

## Website branch decision

The Next.js branch remains a parallel replacement, not the current public production source. Keep `main` as the public wrapper until Next.js deployment, catalog integration, SEO, domain, and acceptance checks are complete. Do not merge the feature branch wholesale or change the public domain as part of this branch-governance task.

## Required controls

1. Protect every production branch, including `feature/catalog-admin-panel`, with pull-request-only changes, required CI, conversation resolution, and blocked force-push/deletion.
2. Do not require a second approval where only one authorized maintainer exists; retain CI and PR reviewability, and record the single-owner governance limitation.
3. Check Render branch mapping before merging or renaming a production branch.
4. Retire a branch only after no production service deploys from it and all required commits have been selectively integrated.
5. Update this document whenever a Render service changes its production branch.

## Acceptance criteria for consolidating branches

Consolidation is complete only when all required Catalog Core commits have been selectively integrated into the chosen canonical branch; Telegram Bot and Catalog Core test suites pass from that branch; the Render Catalog Core service is deliberately switched; readiness checks pass after deployment; and the previous branch remains available for rollback until acceptance.

Until then, the service-specific production mapping above is the official source of truth.
