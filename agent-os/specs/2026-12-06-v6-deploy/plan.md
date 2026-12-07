# Plan: deploy (milestone 8)

Spec: `spec.md` in this folder, approved 2026-12-06. Order: everything that runs offline first (fakes, 0 USD), then
the owner's cloud setup, then the deploy and the acceptance run. Each phase ends green: typecheck + tests + guard.

## Phase A: offline code (Claude)
1. **Store port (D1).** `src/store/` with `Store` (`read`, `write`, `list`, `copy`, `exists`, `eTag`), `LocalStore`
   (today's folders) and `MemoryStore` (tests). `runMonth`, `approveMonth`, `saveUpload`, `listExports`, backups and
   the review copy take stores instead of paths: `exports` (local or GCS) and `books` (local or OneDrive). Behaviour on
   the PC is unchanged; existing tests keep passing with `LocalStore` on a temp folder.
2. **DB tables (D2, D3, D10).** `eval_rows`, `label_aliases`, `extra_labels`, `tg_updates`. `readEvalSet`,
   `writeEvalMonth` and `loadAliases` read the DB. One-off CLI `npm run migrate:data` copies `eval/*.jsonl` and
   `seed/label-aliases.csv` into the DB (idempotent; run by the owner against Turso).
3. **Budget from `call_log` (D9).** `createCore` gets the month's spend at start; a cold start after spend X reports X.
4. **➕ labels stored (D10).** Menus read `extra_labels`; ✓ on a month clears that month's labels once in the sheet.
5. **HTTP server (D3, D4, D5, D6, D12).** `src/server/` on `node:http`, no framework: `POST /telegram` (secret header,
   `update_id` dedup, chat handled in the request; ▶ and ✓ enqueue a task and answer "רץ..."), `POST /tasks/month`,
   `POST /tasks/approve`, `POST /tasks/remind` (OIDC check through an injected verifier), everything else 404.
   `npm run bot` stays as the local long-polling entry and calls `deleteWebhook` only with `--take-over`.
6. **Cloud adapters, thin, over `fetch`.** GCS store (JSON API, token from the metadata server), Cloud Tasks enqueue,
   Secret Manager add-version, OIDC verifier (`google-auth-library`, the one new dependency). Fakes for each; no network
   in tests.
7. **Graph store (D7, D8).** Token refresh with rotation into Secret Manager, `special/approot` paths, simple `PUT`
   upload, server-side copy for backups, `eTag` checks, `423` mapped to the "close it in Excel" reply, a Telegram alert
   after every workbook write. `npm run graph:login` (device code) prints the first refresh token once. Check the
   refresh-token lifetime for personal accounts in the identity-platform docs here.
8. **Workbook cache (D8).** Ledger and taxonomy loaded from the books store on cold start, reloaded when the `eTag`
   changes or after ✓.
9. **Tracing to stdout (D2)** when `TRACE_SINK=stdout`, same redaction.

## Phase B: packaging (Claude writes, owner runs)
10. `Dockerfile` (Node 22 slim, build stage with `tsc`, runtime without dev deps, non-root), `.dockerignore`.
11. `scripts/deploy.ps1 -Step build|deploy|webhook|scheduler|tasks`; vault `pause-all.ps1` / `resume-all.ps1` entries
    and the Hosting and costs row.

## Phase C: owner setup (Yarin, with exact commands from Claude)
12. Turso: create the DB near `europe-west1`, `turso db import` of a WAL copy of the local DB, token.
13. GCP (own new project, Yarin 2026-12-07): bucket with lifecycle 400 days, service account for Scheduler/Tasks, queue, secrets.
14. Azure: app registration named `expense-agent` (personal accounts, public client, `Files.ReadWrite.AppFolder` +
    `offline_access`), `npm run graph:login`, store the token; move the workbooks into `Apps/expense-agent/`.
15. Local `.env` points at Turso; `npm run migrate:data`; local bot stopped.

## Phase D: deploy and acceptance
16. Owner runs the deploy steps; Claude checks logs and runs the acceptance list in `spec.md` (criteria 1-9).
17. December 2026 closed from the cloud on or after 2027-01-01 (criterion 10).

## Cost
Phases A-B: 0 USD (offline, fakes). Phase D smoke tests: a few cents of model calls. Running cost: spec table.
