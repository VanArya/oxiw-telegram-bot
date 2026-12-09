# Branch protection requirements

Apply these settings to the default branch (`main`) in GitHub repository Settings → Rules → Rulesets (or Branches → Branch protection rules):

- Target branch: `main`.
- Require a pull request before merging.
- Require at least 1 approval for ordinary changes.
- Require approval of the most recent reviewable push where available.
- Require conversation resolution.
- Require status checks: the repository's CI workflow must pass (site: typecheck/build/audit; bot: test).
- Require branches to be up to date before merging, if CI remains reliable with this setting.
- Block force pushes and branch deletion.
- Do not allow bypass for routine contributors. Keep owner emergency bypass limited and auditable.
- Do not require signed commits until signing is configured for all maintainers.

## Rollout

1. Confirm the CI check names shown by GitHub for the current default branch.
2. Create the ruleset for `main` and enable enforcement.
3. Verify a direct push is blocked and a PR with failing checks cannot merge.
4. Record the ruleset URL and date in the project operations log.

**Important:** this document is the desired configuration, not proof that GitHub has enforced it. Verify the ruleset in repository settings after applying it.
