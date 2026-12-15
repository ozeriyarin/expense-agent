# Design notes

The reasons behind the code, moved out of multi-line comments (spec v12 R1: comments in src are one line). One
section per module; each note names its file and function.

## categorize (src/categorize/index.ts)
- `alwaysAsk`: money moved to a person (Bit, PayBox, a cheque, a bank transfer) says nothing about what it paid for,
  so it is always asked unless a merchant-map rule covers it (decision 2026-12-03). The model's guess is still offered
  first.
- `categorize`: deterministic first, model last (spec 2026-12-03-v3-categorizer): rules -> one Haiku call per 20
  unique (merchant, amount) pairs, 4 in parallel -> Sonnet for the unsure ones -> a question for the owner for
  whatever is still unsure. Zero-amount rows stay DB only.
- `categorize`, steps 4-5: optional second pass on the escalate ladder; still unsure -> a question with the best
  guess. A failed escalation stays pending. Rows that always ask skip the second pass: no model can know them.

## categorize/prompt (src/categorize/prompt.ts)
- `SYSTEM`: stable instructions. Nothing volatile (dates, run ids, counts) is allowed here or in the cached block, so
  the prefix is byte-identical across batches and months and prompt caching can reuse it.
- `SYSTEM_WITH_HINTS`: instructions when rows carry "similar" hints (spec v10 E3a). Hints are off in month runs since
  the 2026-12-10 eval (Haiku label 61.9% without, about 59% with), so the usual prompt stays byte-identical to before
  v10.

## categorize/rules (src/categorize/rules.ts)
- `Rule`: one merchant-map line (private seed, `EXPENSE_DATA_DIR/seed/merchant-map.csv`). Scope, most specific
  first: `txnHash` (one transaction), pattern + `amount`, pattern only. An empty category means "not an expense
  line" (the row stays in the DB only).
- `patternMatches`: the pattern appears in the merchant name (spaces and punctuation ignored, as before), and a short
  pattern must also end where a word ends (decision 2026-12-06): "מכבי" matches "בית מרקחת מכבי" and "במכבי" but not
  "מודיעין-מכבים", and "שיק" no longer matches "השיקמה" or "שיקים".
- `matchRule`: a merchant rule without an amount covers one direction only (decision 2026-12-03): income rules take
  money in, every other rule takes money out. Money in from an expense merchant (a refund, a reimbursement) goes to
  the model.

## categorize/taxonomy (src/categorize/taxonomy.ts)
- `Aliases`: old label -> the owner's current name, per category (private seed `label-aliases.csv`:
  category,from,to). Used when a row was renamed between months, so the model and the eval see one name.
- `taxonomyFromSheets`: reads the labels the owner actually used: a label counts when its amount cell holds a non-zero
  value. Template placeholders ("רשמו ... בלחיצה") never count. Labels are merged across all given month sheets.

## chat/commands (src/chat/commands.ts)
- Module (`Command` list): the bot's fixed commands in one place (spec v9 H1-H3): the grouped help text, Telegram's
  "/" menu and the slash aliases all come from here, and a test sends every example to the bot to prove it answers
  with no model call.

## chat/ledger (src/chat/ledger.ts)
- `sheetTotals`: one month sheet's totals, read from the item cells, never from the sheet's summary formulas: their
  cached values can be stale after the agent writes a cell (the November balance cell was, on 2026-12-03). (The
  comment sat above `cellTerms` before v12; it belongs to `sheetTotals`.)
- `periodTotals`: past months come from the workbook (the owner's source of truth); the current month, and a past
  month the workbook does not have, from the categorized DB rows. A month in neither is reported as missing, never as
  zero.

## chat/prompt (src/chat/prompt.ts)
- `intentSchema`: one flat structured output for every intent: nullable fields instead of a union, which structured
  outputs handle reliably. Code checks the fields each intent needs.

## chat/questions (src/chat/questions.ts)
- `questionMessages`: one Telegram message per open question: the row, a short question, and its options as buttons
  (`q:<id>:<option>`). Used by the chat ("שאלות") and by the monthly run, which sends only its month's rows.

## chat/rules-menu (src/chat/rules-menu.ts)
- Module: "חוקים" in the chat (decision 2026-12-06): list the merchant rules, switch one off or back on, and add a new
  one (merchant name, then block and label). Callback data starts with "R:"; rules are never deleted, only switched
  off.

## chat/store (src/chat/store.ts)
- `CASH_INFO`: cash in chat is kept for the owner's information only: the ATM withdrawal in the files is the expense
  (decision 2026-12-03), so a cash row is stored excluded with this reason and never reaches a total or the sheet.
- `correctionStart`: where a correction looks back from (spec v11 S3, owner's option a): the start of the oldest month
  with rows that is not closed (✓), and never less than `days` days.

## cli/context (src/cli/context.ts)
- `appCore`: the model core for the bot and the cloud service. The cap is per calendar month (spec v6 D9): every call
  is logged in call_log and the month's total is read back before each call, so a restart or another process cannot
  reset it.

## cli entry points (src/cli/*.ts)
- Usage lines, env variables and flags of every CLI moved to docs/cli.md (spec v12 R1); each file keeps a one-line
  pointer.

## cloud/google (src/cloud/google.ts)
- Module: thin Google Cloud adapters over `fetch` (spec v6-deploy, plan step 6): GCS store, Cloud Tasks enqueue,
  Secret Manager, and the OIDC check for /tasks/*. Every adapter takes its `fetch` so tests never touch the network.
- `cloudTasks`: each task POSTs `/tasks/<kind>` on the service with an OIDC token for the invoker account.
  `serviceUrl` is the Cloud Run URL and also the token's audience, which `oidcVerifier` checks.
- `secretManager`: only what the Graph refresh rotation needs (D7, amended 2026-12-06): read the newest version with
  its creation time, add one, destroy an old one. Old versions are destroyed, not disabled: disabled versions are
  still billed, destroyed ones are not.
- `oidcVerifier` (D6): a /tasks call is ours only when Google signed the token for our audience and it names our
  invoker service account with a verified email. Any error means no. The google-auth-library client comes from
  src/providers/google-auth.ts (spec v12 R2).

## cloud/graph (src/cloud/graph.ts)
- Module: OneDrive app folder through Microsoft Graph (spec v6-deploy D7, D8). Personal accounts, public client,
  delegated `Files.ReadWrite.AppFolder` + `offline_access` (`GRAPH_SCOPE`). Refresh tokens live 90 days and each
  refresh returns a new one; old ones stay valid (identity-platform docs, checked 2026-12-06), so the newest is saved to
  Secret Manager only when the stored one is a week old, and the old version is destroyed (disabled versions are still
  billed).
- `deviceLogin`: `npm run graph:login`, the device-code sign-in, run once on the PC. Prints Microsoft's "go to … and
  enter code …" message and returns the refresh token once the owner has signed in.

## core/concurrency (src/core/concurrency.ts)
- `warmup` option of `runBatches`: run the first batch alone, then the rest in parallel. With prompt caching, parallel
  first calls each write the cache (the eval measured 35% hits cold); one warm-up call lets every later call read it.

## core/speculative (src/core/speculative.ts)
- `speculate`: speculative guard: start the guard and the main call together. A rejecting guard aborts the main call
  and throws GuardRejectedError; nothing is committed. A passing guard returns the main result after `commit`.

## core/tracing (src/core/tracing.ts)
- `tracerFromEnv`: the tracer the CLIs use. TRACE_SINK: `stdout` (cloud), `jsonl` (files under `<dataDir>/traces`),
  `none`. Unset: jsonl when a data folder is known, else none (decision 2026-11-10: traces exported locally,
  redacted).

## db/extra-labels (src/db/extra-labels.ts)
- `ExtraLabel`: labels made with ➕ שורה חדשה before their month closes (spec v6-deploy D10). Stored so a restart keeps
  them in the menus; ✓ on the month clears them, because from then on the sheet has the row and the taxonomy reads it
  there.

## db/import (src/db/import.ts)
- `importFiles`: parses the files (paths on disk, or files read from a store), dedups across all of them, and inserts
  what is new. Re-running on the same files inserts nothing.

## db/merchant-vectors (src/db/merchant-vectors.ts)
- `syncMerchantVectors`: adds the merchants that have no vector yet (one embed call per 128 names) and refreshes the
  label of the others with no call. Returns how many were added and updated.
- `similarHints`: up to k "name -> block / label" hints per merchant (one embed call for all names), keyed by
  `hintKey`. Merchants with no neighbour at `min` or more get none. `except` leaves known merchants out (the eval's
  test merchants).
- `nearestMerchants`: the k nearest known merchants of one direction, closest first. `except` leaves a merchant out
  (the study asks each month against the others). An exact scan, not `vector_top_k`: the index returns the nearest of
  both directions, so the few income merchants could get no neighbour at all; a few hundred vectors scan in
  milliseconds.

## db/questions (src/db/questions.ts)
- `PER_ROW_KINDS`: kinds whose rows go somewhere different each time (a Bit transfer to a friend, a cheque): asked per
  row and never turned into a merchant rule. Every other kind is asked once per merchant (decision 2026-12-03).
- `ruleNameOf`: the name a learned rule and a question group use (decision 2026-12-06): foreign charges read
  "TOWN ~OPERATOR" ("ELEFSINA ~OLYMPIA ODOS SA"), so the part after "~" is the merchant and every town of it matches;
  other names stay whole.
- `fileGroup`: the owner's label for a category question: every row of the group gets it, every question of the group
  closes, and a merchant rule is saved so the merchant is not asked again (decision 2026-12-03: every correction
  becomes a rule). Per-row kinds get no rule; neither does a direction the rule could not cover (a refund labelled as
  an expense).
- `undoAnswer`: undo of a category answer (decision 2026-12-03): the question and the questions it closed for the same
  merchant open again, their rows lose the owner's label, and the merchant rule the answer saved is switched off (kept,
  never deleted). Refused once any of those rows belongs to a closed month, whose sheet already holds the label.
  Settlement and same-payment answers go to `undoSaved` (spec v11 S2).
- `mergeChatInto`: a chat payment and the file's row for it are one transaction (decision 2026-11-10): the file row
  stays (exact date, the bank's wording) and takes the chat row's label unless the owner already labelled it; the chat
  row stops counting.

## db/schema (src/db/schema.ts)
- `rules` table: merchant rules (decision 2026-12-03): seeded once from the private CSV, then written by chat
  corrections. Rules are never deleted; undo sets active = 0.
- `eval_rows` table: owner-approved rows (spec v6-deploy D2): the eval set, the past-months lookup and the model's
  examples. One JSON row each; the latest 12 months are live, older months stay with archived = 1, never deleted.
- `merchant_vectors` table: one vector per owner-confirmed merchant and direction (spec v10 E2); `labels` > 1 means the
  merchant took several labels (by amount), so a close match only hints and never files.

## dedup (src/dedup/index.ts)
- `dedup` (decisions 2026-11-10): card settlements in the bank export are transfers; pending rows that match a posted
  row are dropped (the rest stay, provisional); same-day same-amount duplicates are kept and flagged, never dropped
  silently. A settlement-looking debit that matches no statement total stays excluded and raises a question for Yarin.
- `dedup`, `firstFileOf`: exports follow the billing date (מועד חיוב), so neighbouring files share statements: the same
  line in a second file is one transaction (decision 2026-12-03). Repeats inside one file are real and stay, flagged.

## eval/dataset (src/eval/dataset.ts)
- `saveEvalMonth`: replaces one month of the eval set in the DB (spec v6-deploy D2) and archives every month older than
  the latest 12. Returns the months that moved to the archive by this call.
- `splitByMerchant`: split by merchant (spec): a merchant is either an example or a test row, never both, so the score
  measures merchants the model has not been shown.

## eval/run (src/eval/run.ts)
- `estimateEval`: what a full matrix run costs, before any call. Up to `concurrency` first calls write the cache, the
  rest read it; output is taken at 60 tokens a row and everything gets a 1.5x margin for thinking and tokenizer error.

## eval/similar-study (src/eval/similar-study.ts)
- Module (`StudyCase`, `studyCases`): threshold study for merchant vectors (spec v10 E4). Leave one month out: each
  month's merchants that no other month has (the ones the exact lookup cannot file) are matched against the merchants
  of the other months only.

## eval/truth (src/eval/truth.ts)
- `matchTruth`: matches each formula component to one transaction of the month with the same sheet value. A component
  is taken only when all its candidates share one merchant, or exactly one of them is already matched to the same
  line; repeated until nothing changes, so the truth never rests on a guess.

## export/month-sheet (src/export/month-sheet.ts)
- `SlotNeed`: a line that found no row: its block is full. The owner chooses (decision 2026-12-06): `replace:<label>`
  gives up a row with no money this month, `merge:<label>` adds the amounts to another row of the block.
- `planMonth`: chooses a row for every line of one month (decisions 2026-11-10 and 2026-12-01): 1. a row whose label
  already matches; 2. the row where the reference month (October) had that label, if that row is unused here; 3. the
  first free "רשמו ... בלחיצה" or empty slot; 4. the owner's choice for a full block (a row to give up, or a row to add
  the amounts to); without one the line is returned as a need and nothing is written. Rows with a value are never
  touched. Returns the cell edits and a report of every placement and rename.

## export/new-year (src/export/new-year.ts)
- `newYearBook`: next year's workbook from this year's (spec v8 Y2-Y4): every month sheet gets December's row names and
  empty (0) amounts in the block grids; totals formulas, "סיכום שנתי", "המאזן שלי" and the other sheets stay as they are.

## export/xlsx-cells (src/export/xlsx-cells.ts)
- `editWorkbookCells`: edits cells of one sheet inside an xlsx package and leaves every other part (charts, drawings,
  comments, other sheets, styles, shared strings) unchanged in content. Chosen over exceljs, which drops charts on save.

## gate (src/gate/index.ts)
- Module: the completeness gate (decision 2026-12-03). Nothing is written to the workbook until every check passes or
  its failure is marked explained by the owner. Pure code, no model calls. Details name source, account and row
  numbers; they are shown to the owner and never logged.
- Statement-total check: the bank card's "previous charges" total covers every row of the file, off-cycle ones
  included (July 2026: a tax-free refund billed on the 10th sits inside the 2 August total); the other exports total
  one billing date.

## insights/detail (src/insights/detail.ts)
- `monthDetail`: a block or one label in a month. A closed month (in the ledger) trusts the sheet: its rows are listed
  when they add up to the sheet, listed with the sheet's total when they do not, and the sheet's cell amounts stand in
  when none are stored. A month not closed yet lists the stored rows only.

## insights/latency (src/insights/latency.ts)
- `repliedSamples`: whole chat answers from log lines: the cloud's JSON lines (`{"event":"chat.replied","totalMs":…}`)
  and the PC bot's `<time> chat.replied {json}` lines. Other lines are skipped.

## month/actions (src/month/actions.ts)
- `MonthActionDeps`: ▶ run, ✓ approve and the reminder on the 1st are shared by the PC bot (called in place) and the
  cloud server (called from a Cloud Tasks / Scheduler request), so both run the same code (spec v6-deploy D4, D5).

## month (src/month/index.ts)
- `monthOf`: the month a row closes in is its date, except an installment of an earlier purchase, which belongs to the
  month before its billing date (the statement that charges it closes that month), as in the November run.
- `mergeChatRows`: chat rows against the month's bank and card files (decision 2026-12-03, "exact = merge, near =
  ask"): one file row with the same amount within 5 days merges by itself (the file row stays and takes the chat
  label); a near amount, or more than one exact match, becomes a "same payment?" question; no file row at all becomes
  a "keep or remove" question (paid by the partner or from an account we do not import). Cash rows are info only and
  never reach here.
- `fileFromHistory`: months the owner already filed answer a merchant before any model or question (decision
  2026-12-03): the exact merchant name with one label in the filled months, or the same merchant and amount when he
  used several labels. Rows with an open category question are filed too and their question closes as answered by
  history.
- `fileFromHistory`, same direction only (decision 2026-12-06): money in takes an income label, money out an expense
  label. August 2026's 19,000 loan from a fund otherwise took the fund's monthly-charge label as a negative expense.
- Review summary (filled vs renamed slots): filling an empty "רשמו ... בלחיצה" slot changes nothing of the owner's, so
  it is only counted; replacing a real label is the one thing to check, so each one is listed (Yarin 2026-12-06: the
  long list hid the one rename).
- `truthOf`: an approved month's file rows with their final labels. The owner checked them, so they join the set that
  feeds the past-months lookup, the model's examples and the eval (decision 2026-12-03; the latest 12 months, older
  archived). Chat rows are left out: their text is the owner's, not a merchant name the files will show again.
- `approveMonth`: ✓ in Telegram backs up the original, writes this month's sheet into it, and adds the month to the
  eval set in the DB. Refuses unless the run is at review.
- `approveMonth`, review copy check: runs reviewed before the store kept an absolute path have a key the store refuses
  ("bad store key"); that refusal alone counts as missing. OneDrive or disk errors go up so the reply names the real
  problem.
- `approveMonth`, write: only this month's cells go into the workbook as it is now, so months approved in any order
  keep each other (decision 2026-12-06). A run reviewed before the edits were kept falls back to the whole review copy.

## month/reminder (src/month/reminder.ts)
- Module: milestone 6 (decision 2026-12-03): on the 1st the bot reminds the owner to send the exports of the month
  that just ended; files sent to the bot land in the exports folder, and one tap runs the month.
- `saveUpload`: saves an export sent in the chat under exports/<month>/. Only .xlsx up to 5 MB; an existing name gets
  a number. Returns the saved name and how many files that month's folder now holds, or a refusal in Hebrew.

## month/slots (src/month/slots.ts)
- Module: a full block in the month sheet becomes a question to the owner (decision 2026-12-06): no label is replaced
  without him. Each option gives up one row that has no money this month, or adds the amounts to the block's שונות
  row.

## parsers/cal (src/parsers/cal.ts)
- Row amount (charges export): a deal amount with an empty charge cell (waived card fee, club cashback) charges
  nothing this statement. A pending purchase ("עסקה בקליטה") can also lack a charge; it must stay a warning, never
  become a silent zero.

## parsers/hapoalim-card (src/parsers/hapoalim-card.ts)
- Statement total (summary blocks): header "שם כרטיס | חיוב קודם or חיוב קרוב | חיוב לתאריך [| מטבע]", the next rows
  hold what the bank settled. There is one block for purchases in Israel and one for purchases abroad charged in
  shekels; the statement total is their sum (June 2026: 10,028.36 + 172.14). Blocks in another currency are not part
  of the shekel total.
- Row amount (discount): a discount is taken off what the card charges. An empty charge cell (a card fee waived 100%)
  means purchase minus discount, and a filled one still shows the amount before the discount (June 2026: three club
  discounts, 48.73, which the statement total had already taken off).

## server (src/server/index.ts)
- Module: the cloud entry (spec v6-deploy D3-D6, D12): one Cloud Run service, no framework.
  - `POST /telegram`: Telegram webhook; secret header checked, each update_id handled once, chat handled in the request.
  - `POST /tasks/month`: Cloud Tasks, run the month for a chat (▶).
  - `POST /tasks/approve`: Cloud Tasks, approve the month (✓).
  - `POST /tasks/remind`: Cloud Scheduler, the reminder on the 1st.
  - Every /tasks call needs a Google OIDC token.
  - `GET /app`, `/app/style.css`, `/app/<name>.js`: the dashboard page (spec v14), no data in it, served with a CSP.
  - `GET /api/year|month|detail|trend`: the dashboard's read-only JSON; each call needs a valid Telegram initData
    in the `x-telegram-init-data` header from a user on TELEGRAM_ALLOWED_USERS, else 401 with no body.
  - Anything else is 404.

## app (src/app/, web/)
- Module: the dashboard Mini App (spec v14). `auth.ts` checks initData: secret = HMAC-SHA256 of the bot token with
  the key "WebAppData"; hash = hex HMAC-SHA256 of the data-check-string (every field but `hash`, sorted, `key=value`
  joined by line feeds) with that secret, compared in constant time; newer clients add a `signature` field, so the
  string with it is tried first, then without it; then `auth_date` under an hour old and `user.id` on the allow-list; `api.ts` answers from the same functions as the chat (periodTotals, monthDetail, budgetsFor +
  compareMonth), never writes; `routes.ts` serves the page and the API; `page.ts` holds the HTML and CSS.
- The page script lives in `web/` (DOM types), built by `tsconfig.app.json` into `dist/web/`; charts are our own SVG
  (`web/charts.ts`, months left to right since 2026-12-15 (Yarin), the page text stays right to left; pure geometry with tests). `/dashboard` and the menu button open it.

## store (src/store/index.ts)
- `Store`: where files live (spec v6-deploy D1): a local folder on the PC, a GCS bucket or the OneDrive app folder in
  the cloud. Keys are relative, `/`-separated paths such as `2026-11/card.xlsx`; a key never leaves its store.

## store/workbooks (src/store/workbooks.ts)
- Module: the workbooks in memory (spec v6-deploy D8). Every year's book is read once, its labels and month totals
  kept with the file's eTag; `refresh()` asks each store for the eTag (one small call per book) and re-reads only on a
  change, e.g. after the owner edited the sheet in Excel. Same code on the PC (local files) and in the cloud
  (OneDrive). `ledger` and `taxonomy` are updated in place, so the chat and the month actions keep the same objects.

## telegram (src/telegram/api.ts)
- Module: thin adapter over the Telegram Bot API (decision 2026-12-03: plain fetch, no bot library). Only the calls the
  chat path needs. The token never appears in errors or logs.
