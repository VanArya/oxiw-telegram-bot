# Developer setup — OXIW Telegram Bot and Catalog Core

## Runtime and dependencies

- Node.js 24 (package engine: `>=24 <25`).
- npm with the committed `package-lock.json`.
- Install with `npm ci`; do not commit `node_modules`.

## First run

```bash
git clone https://github.com/VanArya/oxiw-telegram-bot.git
cd oxiw-telegram-bot
npm ci
```

Copy `.env.example` only as a reference. The application does not automatically load a local `.env`; supply environment variables through the shell or a secure local environment manager.

## Commands

```bash
npm test
npm start
npm run catalog:start
```

Use `npm test` as the safe default. Starting the bot or Catalog Core can contact Telegram, Google APIs, and Firestore; do not run against production credentials for routine development.

## Runtime configuration

The bot uses `PORT`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, and `GOOGLE_APPLICATION_CREDENTIALS`. Catalog Core additionally requires its documented `CATALOG_*` environment variables. Consult `.env.example`, `OXIW_ARCHITECTURE.md`, `CATALOG_API_V1.md`, and `CATALOG_DATA_DICTIONARY.md` for current names and contracts.

The Google service-account JSON must remain outside the repository. Never paste private keys, bot tokens, webhook secrets, or environment values into issues, PRs, logs, or chat. Report only whether a variable is present, not its value.

## Data safety

- Use the dedicated non-production Firestore project/database for local integration tests.
- Run migration scripts in dry-run/preview mode first; never execute a production migration without an approved backup and rollback plan.
- Do not seed, delete, or mutate production records during ordinary tests.
- Keep Firebase Authentication identity separate from application authorization; enforce server-side roles.

## Key architecture references

- `OXIW_ARCHITECTURE.md`
- `CATALOG_API_V1.md`
- `CATALOG_DATA_DICTIONARY.md`
- `docs/adr/`
- `docs/ADMIN_BOOTSTRAP_RUNBOOK.md`

## Branch and release workflow

Follow [CONTRIBUTING.md](../CONTRIBUTING.md). Use a short-lived branch and PR into `main`. At present the live Catalog Core Render service has been observed on `feature/catalog-admin-panel`; do not change its branch or merge the divergent feature branch until a reviewed migration/cutover plan is complete.
