# Branch protection requirements

The GitHub rulesets below are the intended enforcement configuration. A production branch is any branch currently selected by a live Render service.

## Current enforcement verified on 2026-12-09

| Repository | Branch | GitHub status |
|---|---|---|
| `VanArya/Oxiw` | `main` | Protected; active ruleset ID `29092300` |
| `VanArya/oxiw-telegram-bot` | `main` | Protected; active ruleset ID `29092393` |
| `VanArya/oxiw-telegram-bot` | `feature/catalog-admin-panel` | **Not protected**; branch API reports `protected=false` |
| `VanArya/oxiw-download-bot` | `main` | **Not protected**; branch API reports `protected=false` |

## Required configuration for every production branch

Apply in GitHub Settings → Rules → Rulesets:

- Target the exact production branch (for Catalog Core: `refs/heads/feature/catalog-admin-panel`).
- Require a pull request before merging.
- Require the repository CI status check (`test (24)` for the Bot repository; verify the exact check label shown by GitHub before saving).
- Require conversation resolution.
- Block force pushes and branch deletion.
- Do not allow routine bypass.
- Do not require a second approval where only one authorized maintainer exists; the single-owner limitation is documented in ADR-0003.
- Do not require signed commits until signing is configured for all maintainers.

## Verification and blockers

A ruleset being present in a repository is not proof that it targets the intended branch. Confirm the target condition and enforcement state in GitHub. After enabling a ruleset, verify the branch is covered and that direct pushes are blocked.

The available GitHub integration can read rulesets but cannot create or edit them. A ruleset for `feature/catalog-admin-panel` must therefore be created manually by a repository administrator.

For `VanArya/oxiw-download-bot`, GitHub's ruleset API returned HTTP 403 with the message that private-repository rulesets require GitHub Pro or a public repository. Keep the repository private; do not make source code public merely to obtain branch protection. Upgrade the plan or use another supported private-repository governance option before claiming this branch is protected.

Do not mark either currently unprotected production branch as protected until GitHub confirms the active enforcement.
