# CLI usage

The command-line entry points under `src/cli/` (spec v12 R1 moved their usage headers here). Values come from the
repo's env file or the environment. In PowerShell, quote the separator: `npm run x '--' args`.

## npm run bot
```
npm run bot [-- --take-over]
```
Long polling; no open port. `--take-over` removes the cloud webhook first. Ctrl+C stops it.
Env: TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_USERS ("id:name,id:name"), EXPENSE_DATA_DIR, WORKBOOK_PATH
(+ TAXONOMY_WORKBOOKS), DATABASE_URL, ANTHROPIC_API_KEY.

## npm start (src/cli/cloud.ts)
The Cloud Run entry (spec v6-deploy): `node dist/cli/cloud.js`. Every value comes from the environment; secrets are
mounted from Secret Manager by the deploy script. Cloud Run sets PORT. At start it also sets the dashboard menu button
(`SERVICE_URL/app`) for every allowed user; `npm run build` builds the server and the page (`dist/web/`).
```
Telegram   TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, TELEGRAM_ALLOWED_USERS
Database   DATABASE_URL (Turso), DATABASE_AUTH_TOKEN
Models     ANTHROPIC_API_KEY (+ GEMINI_API_KEY), BUDGET_SOFT_USD, BUDGET_HARD_USD, TRACE_SINK=stdout
Google     GCP_PROJECT, GCS_BUCKET, TASKS_LOCATION, TASKS_QUEUE, SERVICE_URL, TASKS_INVOKER
OneDrive   GRAPH_CLIENT_ID, GRAPH_REFRESH_SECRET (secret name, default graph-refresh),
           WORKBOOK (this year's book in Apps/expense-agent/), BOOKS (every book, ';'-separated, default WORKBOOK)
```

## npm run embed
Merchant vectors (spec v10 E2). DATABASE_URL and VOYAGE_API_KEY from the env file or the environment.
```
npm run embed      embeds every owner-confirmed merchant that has no vector yet (about 0 USD: Voyage's free tier)
```

## npm run eval
EXPENSE_DATA_DIR and WORKBOOK_PATH from the env file or the environment.
```
npm run eval                                   estimate + prompt preview, no model call
npm run eval -- build <YYYY-MM> <exportsDir>   owner-confirmed rows of one month from the workbook + exports
npm run eval -- run --max-usd <usd>            the real matrix run (spends money; refused above the cap)
```

## npm run eval:chat
API keys from the env file; spend goes to call_log so the monthly cap counts it.
```
npm run eval:chat                                       estimate only, no model call
npm run eval:chat -- run --max-usd <usd> [--repeat N] [--down anthropic] [--tag <name>]
```
Writes evals/results/<tag>.md and .json; exit 0 all passed, 2 some flaky, 1 any failed.

## npm run graph:login
GRAPH_CLIENT_ID and EXPENSE_DATA_DIR from the env file or the environment.
```
npm run graph:login
```
One-time OneDrive sign-in for the cloud service (spec v6-deploy D7): device code, personal account, app folder only.
Creates the app folder and saves the refresh token to a file in EXPENSE_DATA_DIR; the token never goes to the screen.

## npm run import
DATABASE_URL from .env or the environment.
```
npm run import -- <file.xlsx|file.pdf ...>      (same as: npx tsx src/cli/import.ts <file ...>)
```
PDFs: Isracard monthly statements only (spec v13 L6); a statement whose rows do not add up to its printed totals is
reported under "problems".

## npm run label
Months the owner filled by hand, labelled from the sheet (spec v13). The sheet is only read, never written.
```
npm run label -- <YYYY-MM> --estimate          rows from the sheet, by rules, for the model, and the cost; no write, no call
npm run label -- <YYYY-MM> [--max-usd 0.3]     label (or continue): sheet, then the month steps up to questions
npm run label -- <YYYY-MM> --close             close the month even though some sheet lines differ (after review)
```
In PowerShell quote the separator (`npm run label '--' 2026-04 --estimate`): a bare `--` is dropped and npm takes the flags as its own, so `--estimate` runs the real label.
A month closes on its own when no question is open and every sheet line equals its labelled rows. Env as for
`npm run month`.

## npm run latency
Speed report (spec v11 S4). No API call.
```
npm run latency                       model calls per step from call_log, last 7 and 30 days
npm run latency -- --logs <file>      also whole chat answers from saved bot logs, e.g. from the cloud:
  gcloud logging read 'jsonPayload.event="chat.replied"' --freshness 30d --format json > replied.json
```

## npm run migrate:data
EXPENSE_DATA_DIR and DATABASE_URL from the env file or the environment.
```
npm run migrate:data
```
Copies the eval set (eval/*.jsonl, eval/archive/*.jsonl) and the label aliases (seed/label-aliases.csv) into the DB
(spec v6-deploy D2). Safe to run again: a month is replaced, an alias is overwritten. The files are left as they are.

## npm run month
```
npm run month -- <YYYY-MM> [--max-usd 0.5]     run (or continue) the month; stops where the owner is needed
npm run month -- explain <YYYY-MM> <check-id>   accept a failed gate check as a legitimate difference
npm run month -- status                         where every month stopped
```
Env: EXPENSE_DATA_DIR, WORKBOOK_PATH, DATABASE_URL, ANTHROPIC_API_KEY; TELEGRAM_BOT_TOKEN to send the questions and
the approval to Telegram, to TELEGRAM_CHAT_ID or else the first TELEGRAM_ALLOWED_USERS id (the running bot handles the
taps).

## npm run questions
```
npm run questions                            list open questions
npm run questions -- <id> <answer> [note]    answer one (options are listed with each question)
```

## npm run rules
```
npm run rules -- seed   (once: copies the private merchant-map CSV into the rules table)
npm run rules           (lists the active rules count by author)
```

## npm run study:similar
Threshold study for merchant vectors (spec v10 E4); no API call, reads the vectors `npm run embed` stored.
```
npm run study:similar     counts per threshold to evals/results/<date>-v10-similar-study.md (no merchant names);
                          the near and wrong pairs with names go to eval-private/ (git-ignored)
```
