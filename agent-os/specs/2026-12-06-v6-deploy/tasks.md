# Tasks: deploy (milestone 8)

Numbers follow `plan.md`. A task is done when its tests pass, typecheck is clean and the guard is green.

## Phase A: offline code
- [x] 1. Store port: `Store`, `LocalStore`, `MemoryStore`; month run, approval, uploads, backups, review copy moved onto it (2026-12-06, 181 tests; also: the review copy is sent to Telegram as a file with the approval)
- [x] 2. Tables `eval_rows`, `label_aliases`, `extra_labels`, `tg_updates`; readers on the DB; `npm run migrate:data` (2026-12-06, 184 tests; the eval CLI reads and writes the DB too)
- [x] 3. Budget starts from this month's `call_log` (test: cold start after spend X reports X) (2026-12-06, 190 tests; call_log was never written before, now every call is logged)
- [x] 4. ➕ labels in `extra_labels` (test: survives a restart; cleared after ✓) (2026-12-06, 192 tests)
- [x] 5. HTTP server: `/telegram` (401 without secret, dedup by `update_id`), `/tasks/*` (401 without OIDC), 404 elsewhere; ▶ and ✓ enqueue (2026-12-06, 202 tests; src/server + src/month/actions shared with the PC bot; `npm run bot` refuses while a webhook is set unless `--take-over`. The cloud entry that wires real stores, OIDC and Cloud Tasks comes with tasks 6-7.)
- [x] 6. GCS store, Cloud Tasks, Secret Manager, OIDC verifier adapters with fakes (2026-12-06, 219 tests; `src/cloud/google.ts` over an injected `fetch`, access from the metadata server; fakes `FakeTasks`, `MemorySecrets`; `google-auth-library` 11.3.4 only for the ID-token check. REST shapes are tested against fakes only; the first real call is at deploy, task 16.)
- [x] 7. Graph store: refresh + rotation, approot, PUT upload, copy, eTag, 423, write alert; `npm run graph:login`; refresh-token lifetime checked (2026-12-06, 234 tests; `src/cloud/graph.ts`: `graphAuth` with weekly save + destroy (D7 amended), one refresh at a time, alert once per failure streak; `GraphStore` with 401 retry, 423 → EBUSY, cTag as eTag, copy as read + write, `afterWrite` hook for the alert; `deviceLogin` + `src/cli/graph-login.ts`. Against fakes only; first real call at task 14. Not verified: whether a path `PUT` creates a missing `backups/` folder.)
- [x] 8. Workbook cache with eTag reload (2026-12-06, 241 tests; `src/store/workbooks.ts` `WorkbookCache`, used by the PC bot too: refresh before a past-month answer and before ▶, full reload after ✓, a failed check keeps memory. With it the cloud entry `src/cli/cloud.ts`: GCS exports, OneDrive books + backups, Graph refresh alert, a Telegram note after every OneDrive write, Cloud Tasks for ▶/✓, OIDC on /tasks; shared `allowedUsers` and `appCore` in cli/context. Not run yet: no build script or start command until task 10.)
- [x] 9. `TRACE_SINK=stdout` (2026-12-07, 243 tests; `StdoutRedactingExporter` + `tracerFromEnv` (stdout / jsonl / none, jsonl by default when EXPENSE_DATA_DIR is set). Found: no CLI ever created a tracer, so no traces were written before; now the bot, the cloud service and `npm run month` trace every model call.)

## Phase B: packaging
- [x] 10. Dockerfile + .dockerignore (image builds locally) (2026-12-07: two-stage Node 22 slim, production deps only, user `node`, TRACE_SINK=stdout; `npm start`; image 546 MB builds locally; the container starts as `node` and stops with a clear message when a setting is missing)
- [x] 11. `scripts/deploy.ps1`; vault pause/resume scripts; Hosting and costs row (2026-12-07, 6f9bf52: steps all|queue|service|url|scheduler|webhook; non-secret settings in git-ignored `.env.deploy`, template `scripts/deploy.env.example`; queue runs one task at a time with no automatic re-run; a redeploy keeps the real SERVICE_URL. Parse-checked only; the first real run is task 16, by Yarin)

## Phase C: owner setup
- [x] 12. Turso DB + import + token (2026-12-07: WAL copy of the local DB imported as `expense-agent` from WSL; the token waits in a local file until task 13 stores it as the `turso-db` secret)
- [x] 13. GCP bucket, service account, queue, secrets (2026-12-07: own new project with billing; APIs on; run.builder for the build account; private bucket with the 400-day lifecycle; service accounts expense-run and expense-invoker with their roles; secrets anthropic-key, gemini-key, telegram-bot, telegram-webhook, turso-db; `.env.deploy` filled except the task 14 keys. The queue is created by deploy.ps1)
- [x] 14. Azure app, `graph:login`, workbooks moved to `Apps/expense-agent/` (2026-12-07: app `expense-agent` registered in the Azure portal (entra.microsoft.com refuses personal accounts), public client flows on; graph:login created the app folder, token stored as `graph-refresh`; both year books moved there; local `.env` and `.env.deploy` point at them, PC bot checked)
- [x] 15. Local `.env` on Turso, `migrate:data`, local bot stopped (2026-12-07: done right after 12; the PC bot now runs on Turso and answered November's total correctly. migrate:data was already in the imported copy. The bot stays on until the cloud deploy, task 16)

## Phase D: deploy and acceptance
- [ ] 16. Deploy; acceptance criteria 1-9
- [ ] 17. December 2026 closed from the cloud (criterion 10)
