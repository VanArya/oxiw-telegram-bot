# Contributing to OXIW

## Branch model

- `main` is the canonical integration branch and the intended release branch for this repository.
- Work on short-lived branches: `feat/<topic>`, `fix/<topic>`, `docs/<topic>`, `chore/<topic>`, or `refactor/<topic>`.
- Never push directly to `main`; submit a Pull Request.
- Do not merge a PR while it is a draft, has failing required checks, unresolved blocking review comments, or an unreviewed production-impacting change.
- Production deployment is a separate release decision. A successful merge or CI run alone is not proof of a production deployment.

### Temporary OXIW deployment exception

The current OXIW topology is not yet aligned with this target model: the public web wrapper and Telegram/download bots currently use `main`, while the live Catalog Core Render service has been observed using `feature/catalog-admin-panel`. Treat that Catalog Core branch as the current deployed source, not as the approved long-term production branch. Do not rename, rebase, merge, or change the Render branch until the divergence review and a tested cutover plan are complete.

## Pull Request and review policy

1. Keep each PR focused and explain the problem, implementation, risk, and rollback.
2. Link the relevant issue or checklist item where available.
3. Include tests and manual verification evidence; list anything not tested.
4. Require CI to pass before merge.
5. Review the diff for security, data integrity, backward compatibility, secrets, migrations, and operational impact.
6. Prefer one independent approval for normal changes. Production, authentication, payment, database migration, and destructive data changes require explicit owner review.
7. Resolve all blocking comments and re-run checks after the final change.
8. Use squash merge for routine work unless preserving a multi-commit history is important.
9. After merge, verify the intended deployment separately and record its deploy/commit identifier.

Until GitHub branch rules are enabled, these are repository policy, not technically enforced protections. The repository owner must enable the rules described in `docs/BRANCH_PROTECTION.md`.

## Commit convention

Use Conventional Commits:

```
<type>(<optional-scope>): <imperative summary>
```

Allowed common types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.

Examples:
- `feat(catalog): add country filtering`
- `fix(webhook): validate Telegram secret`
- `docs(api): clarify pagination contract`
- `chore(deps): update runtime dependencies`

Use lowercase type/scope, imperative concise subject, no trailing period. Mark breaking changes with `!` and explain them in the body/footer, e.g. `feat(api)!: remove legacy response field`.

## Changelog

Update `CHANGELOG.md` for user-visible changes. Group entries under Added, Changed, Fixed, Deprecated, Removed, Security. Keep unreleased work under `[Unreleased]`; add a dated version section when a release is cut. Internal refactors with no user/operational effect need not be listed.

## Architecture decisions

Record durable cross-cutting decisions in `docs/adr/` using the next sequential number and the template in `docs/adr/README.md`. ADRs are immutable after acceptance; supersede them with a new ADR rather than silently rewriting history.
