# Spec: deploy (milestone 8)

Status: approved by the owner 2026-12-06 (all items D1-D14 as written). No real values in this file.

## Goal
The bot runs in the cloud with the PC off: Telegram chat, the reminder on the 1st, export uploads, the monthly run,
the review copy and the approval all work end to end, and December 2026 is closed from the cloud on 2027-01-01.

Decided by the owner (2026-11-10, 2026-12-03, 2026-12-06): Cloud Run (scale to zero) with a Telegram webhook, Turso,
Cloud Scheduler for the reminder, the workbook in OneDrive through Microsoft Graph with the app-folder permission only,
review copy first and the original replaced only on ✓, the hardening list of 2026-12-03. Not re-decided here.

## What breaks on Cloud Run today
Cloud Run keeps no disk between instances and stops an idle instance after minutes, so:
1. Files under `EXPENSE_DATA_DIR`: `exports/<month>/` (uploads, read by import and again by the gate), `eval/*.jsonl`
   (examples, past-months lookup, eval), `seed/label-aliases.csv`, `backups/`, `traces/`.
2. Workbooks: `WORKBOOK_PATH` (read for months and taxonomy, written by review and ✓) and the earlier years in
   `TAXONOMY_WORKBOOKS`.
3. Memory: the API budget (`Budget` counts from 0 on every start), the ➕ labels (lost on restart), the 30-minute
   reminder timer, the long-polling loop.
4. Long work: the monthly run takes tens of seconds; Cloud Run gives CPU only while a request is open.

## Items (each needs the owner's yes)

**D1. Storage port.** One small interface `Store` (`read`, `write`, `list(prefix)`, `copy`, `exists`) with three
implementations: local folder (today's behaviour, used by the CLI and tests), GCS bucket, OneDrive app folder. Code in
`src/month`, `src/cli` and `src/eval` takes a `Store` instead of calling `node:fs`. Tests use an in-memory store.
Recommended: yes; it is the only way to keep one code path for PC and cloud.

**D2. Where each file lives in the cloud.**
| Today | Cloud | Why |
|---|---|---|
| `exports/<month>/*.xlsx` | private GCS bucket, same prefixes, lifecycle delete after 400 days | the gate re-reads the files and late rows re-run a month; raw files must outlive the import |
| `eval/*.jsonl` | DB table `eval_rows (month, row_json)`, latest 12 months | rows, not files; one query; no bucket call on cold start |
| `seed/label-aliases.csv` | DB table `label_aliases`, seeded once from the CSV | same |
| `seed/merchant-map.csv` | stays local; the `rules` table is already the truth | only `npm run rules` reads it |
| workbooks (every year) | OneDrive app folder `Apps/expense-agent/` | decision 2026-12-03 |
| `backups/` | `Apps/expense-agent/backups/` by Graph server-side copy, plus OneDrive version history | the backup sits next to the file it protects |
| review copy | `Apps/expense-agent/<name> - <month> לבדיקה.xlsx` | the owner opens it in Excel as today |
| `traces/` | stdout (Cloud Logging), same redaction | no disk; logs kept 30 days free |

**D3. Telegram webhook.** `POST /telegram` checks the `X-Telegram-Bot-Api-Secret-Token` header (secret from Secret
Manager) and answers 401 otherwise. Each `update_id` is stored in a table `tg_updates` first; a repeat is answered 200
and dropped (Telegram re-sends when an answer is slow). Chat messages are handled inside the request (1.5-4 s today).
`npm run bot` stays for local runs; it calls `deleteWebhook` first and refuses to start while the cloud webhook is
set unless `--take-over` is given, so two bots never answer the same chat.

**D4. Long work: Cloud Tasks.** ▶ (run the month) and ✓ (approve) answer "רץ..." at once and put a task on a Cloud
Tasks queue that calls `POST /tasks/month` (request timeout 15 min, one task at a time). Alternative: run inside the
webhook request and rely on D3's dedup; simpler, but Telegram re-sends and holds the chat while it waits.
Recommended: Cloud Tasks (free tier covers it).

**D5. Reminder.** Cloud Scheduler job, `0 9 1 * *` Asia/Jerusalem, calls `POST /tasks/remind`. `reminderDue` and
`markReminded` already make it once per month; a missed or repeated call is harmless. The 30-minute timer stays only
in `npm run bot`.

**D6. Who may call `/tasks/*`.** Scheduler and Tasks send a Google OIDC token for a dedicated service account; the
app checks issuer, audience and that account's email. Alternative: a shared secret header. Recommended: OIDC (no
secret to rotate; one dependency, `google-auth-library`).

**D7. Microsoft Graph.** Azure app registration (owner creates it): personal accounts, public client, delegated
`Files.ReadWrite.AppFolder` + `offline_access`, nothing else. A local `npm run graph:login` (device code) prints the
first refresh token once, the owner stores it in Secret Manager. The service keeps the newest refresh token in memory
and saves it as a new secret version only when the stored one is 7 or more days old, then destroys the old version
(amended 2026-12-06: disabled versions are still billed, destroyed ones are not; saving on every hourly refresh would
pile them up). A refresh failure sends a Telegram alert "OneDrive לא מחובר" (once per failure streak) and the run stops
before any write. Checked in the Graph docs 2026-12-06: the app folder is `/me/drive/special/approot`, created on first
use at `Apps/<Entra app name>` (so the app is named `expense-agent`); a simple `PUT .../content` takes files up to
250 MB, so no upload session is needed; a locked file answers `423 Locked`, which the bot turns into "close it in
Excel". Checked in the identity-platform docs 2026-12-06: refresh tokens of non-SPA apps live 90 days, every refresh
returns a new one and old ones are not revoked; lifetime policies are not available for personal accounts. Backups
are copied as read + write (files are small; Graph's own copy is asynchronous).

**D8. Workbooks in memory.** On cold start the service downloads every year's workbook from the app folder and keeps
the parsed months and labels in memory with each file's `eTag`; before a monthly run or an answer about a past month it
checks the `eTag` (one small Graph call) and reloads on change. Cold start grows by about 1-2 s (to measure).

**D9. Budget across restarts.** The budget's starting spend is this month's sum of `call_log.cost_usd`. (Corrected
in task 3: the table existed but nothing wrote it; now every model call of the bot, the monthly run and the eval writes
one row, and the bot re-reads the month's total before each call.) Soft 2 / hard 3 USD per calendar month as today. Without this every cold start resets the
cap to 0.

**D10. ➕ labels.** Stored in a table `extra_labels (block, label, month, created_by)` and loaded into the menus;
cleared when the month is approved and the label is in the sheet. Answers the open question from 2026-12-06: on Cloud
Run memory is lost every few minutes, so storing them is required.

**D11. Turso.** One database in the region nearest `europe-west1`, created by the owner. The local DB file is uploaded
once with `turso db import <file>` on a copy switched to WAL journal mode (checked in the Turso docs 2026-12-06). From then on the local CLI uses the
Turso URL too (one truth); the local file stays as a backup, read-only. `DATABASE_AUTH_TOKEN` in Secret Manager.

**D12. Service shape.** One Cloud Run service `expense-agent`, region `europe-west1` (as zchut and pantry), min 0,
max 1 instance (no two runs on one month), 0.5 GiB memory, request-based billing. Public ingress (Telegram must reach it);
every route but `/telegram` and `/tasks/*` answers 404. Dockerfile: Node 22 slim, `tsc` build, no dev deps, non-root.
Secrets from Secret Manager as env: Anthropic, Gemini, Telegram token, webhook secret, Turso token, Graph client id and
refresh token. `TELEGRAM_ALLOWED_USERS` as a plain env var.

**D13. Web UI and Google sign-in.** The 2026-11-10 plan had a web page behind Google sign-in. Everything now happens
in Telegram, so v6 has no web UI and no Google sign-in; the allow-list is the Telegram user ids. Recommended: drop it
from v6 (a status page can come later behind IAP).

**D14. Deploy and pause.** `scripts/deploy.ps1` with steps `build`, `deploy`, `webhook`, `scheduler`, run by the owner
(the guard blocks deploys from Claude). Pause = remove the `allUsers` invoker + pause the Scheduler job + `deleteWebhook`;
resume = the reverse. Added to `C:\second-brain\scripts\pause-all.ps1` / `resume-all.ps1` and the Hosting and costs note.

## Cost per month (estimate, check the billing page after the first month)
| Item | Expected |
|---|---|
| Cloud Run (a few hundred requests, seconds each) | 0, inside the free tier |
| Cloud Tasks, Cloud Scheduler (one job) | 0, inside the free tier |
| Secret Manager (about 8 secrets) | about 0.1-0.5 USD (a few versions above the free count) |
| GCS bucket (a few MB in europe-west1) | under 0.01 USD |
| Artifact Registry (images, keep the last 2) | 0-0.05 USD |
| Turso free tier, Microsoft Graph | 0 |
| Models (unchanged) | 0.1-0.5 USD a month at today's rate; caps 2 soft / 3 hard |
GCP project spend cap stays as set for the portfolio.

## Acceptance criteria
1. With the PC off: a chat row, a spending question and a rule change from the phone work; latency logged.
2. A request to `/telegram` without the secret header gets 401; the same `update_id` twice is handled once (tests).
3. `/tasks/*` without a valid OIDC token gets 401 (test); any other path gets 404 (test).
4. A cold start after a spend of X this month reports X, not 0 (test with a fake `call_log`).
5. A ➕ label survives a restart (test).
6. Uploads go to the bucket; ▶ runs the month from the bucket's files; the review copy appears in the OneDrive app
   folder; ✓ backs up and writes only that month's cells; a Telegram alert follows every workbook write.
7. The reminder arrives on the 1st from Cloud Scheduler, once.
8. The local CLI against Turso and the local store still passes all offline tests (168 today plus the new ones).
9. Pause and resume scripts work and are in the vault note.
10. December 2026 closed from the cloud on or after 2027-01-01.

## Not in this milestone
The 2027 workbook and year rollover (separate spec, before 2027-01-31), a web status page, Voyage merchant cache,
weekly reports.
