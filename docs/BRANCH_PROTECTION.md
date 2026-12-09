# Branch protection requirements

The GitHub rulesets below are the intended enforcement configuration. A production branch is any branch currently selected by a live Render service.

## Current enforcement verified on 2026-12-09

| Repository | Branch | Ruleset | State |
|---|---|---|---|
| `VanArya/Oxiw` | `main` | `Production Main Protection` (ID `29092300`) | Active |
| `VanArya/oxiw-telegram-bot` | `main` | `Production Main Protection` (ID `29092393`) | Active |
| `VanArya/oxiw-telegram-bot` | `feature/catalog-admin-panel` | Required | Not yet enforced; manual GitHub Settings action remains |
| `VanArya/oxiw-download-bot` | `main` | Not verified in this rollout | Must be checked before claiming protected |

## Required configuration for every production branch

Apply in GitHub Settings → Rules → Rulesets:

- Target the exact production branch (for Catalog Core: `refs/heads/feature/catalog-admin-panel`).
- Require a pull request before merging.
- Require the repository CI status check (`test (24)` for the Bot repository; verify the exact check label shown by GitHub before saving).
- Require conversation resolution.
- Block force pushes and branch deletion.
- Do not allow routine bypass.
- Do not require a second approval where the repository has only one authorized maintainer; the single-owner limitation is documented in ADR-0003.
- Do not require signed commits until signing is configured for all maintainers.

## Verification

A ruleset being present in a repository is not proof that it targets the intended branch. Confirm the target condition and enforcement state in GitHub. After enabling a ruleset, verify the branch is covered and that direct pushes are blocked.

## Operational note

The GitHub integration available to this workflow can read rulesets but cannot create or edit them. Therefore, a ruleset for `feature/catalog-admin-panel` (and verification for Download Bot `main`) must be completed in GitHub Settings by a repository administrator. Do not mark those branches protected until the active ruleset is independently verified.
