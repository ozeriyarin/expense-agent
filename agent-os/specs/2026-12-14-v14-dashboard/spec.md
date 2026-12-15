# Spec: dashboard as a Telegram Mini App (v14)

Status: done 2026-12-15 (deployed, phone check passed); approved 2026-12-14 with Q1–Q3 as recommended (own SVG; menu button and `/dashboard`; the whole allow-list).
Change 2026-12-15 (Yarin, after the phone check): chart time axes run left to right, January at the left; the page text stays right to left.
Roadmap item 4, after item 10 (v13).
Owner's choices 2026-12-14: a Telegram Mini App (changes D13, "no web UI in v6"), and the first version shows all
four views: year by month, blocks → labels → rows, budget vs actual, label trends.

## Why
The chat answers one question at a time. A page shows the whole year at once, lets the owner tap from a block down to
its charges, and puts budget and actual side by side. With v13 every 2026 month has labelled rows, so the views have
real data from January.

## D1 Where it runs
The same Cloud Run service that takes the Telegram webhook. New routes, all GET:
- `/app`: the page (one HTML file, its script and style), no data in it.
- `/api/year?year=2026`, `/api/month?month=2026-03`, `/api/detail?month=…&category=…&label=…`,
  `/api/trend?category=…&label=…&from=…&to=…`: JSON for the views.
No new service, no new domain, no CDN: every file comes from the service itself (Content-Security-Policy
`default-src 'self'` plus Telegram's script, the one outside file, `telegram.org/js/telegram-web-app.js`).

## D2 Who can open it
Every `/api/*` call carries `Telegram.WebApp.initData` in a header. The server checks it the way Telegram documents:
data-check-string = every field except `hash`, sorted, `key=value` joined by line feeds; secret key =
HMAC-SHA256 of the bot token with the key `WebAppData`; the hex HMAC-SHA256 of the data-check-string with that secret
must equal `hash` (compared in constant time). Then `auth_date` must be under 1 hour old and `user.id` must be in
`TELEGRAM_ALLOWED_USERS`, the chat's allow-list. Any failure is 401 with no body and a log line without the data.
`/app` itself holds no data, so it is served to anyone; outside Telegram it shows "open from the bot".

## D3 How it opens
A menu button in the bot chat ("📊 דשבורד") set with `setChatMenuButton` for the allowed users only, plus a
`/dashboard` command that answers with an inline web_app button. (Open question Q2.)

## D4 Where the numbers come from
The same functions the chat answers use, so the page and the chat never disagree:
- totals per month: `periodTotals` (src/chat/ledger.ts): past months from the owner's sheet, the current month from
  the DB; a month in neither is shown as missing, not 0.
- rows under a label: `monthDetail` (src/insights/detail.ts, the פירוט of v9): charge names and amounts, or 📄 sheet
  amounts where no row matches.
- budget vs actual: `budgetsFor` + `compareMonth` (src/insights/compare.ts).
Read only: the page never writes the DB or the workbook. No model call, so no API cost.

## D5 The four views (Hebrew, right to left, Telegram's light/dark theme colors)
1. **Year by month**: one bar per month for expenses, with income and savings as two more series; under it the
   balance per month. Tap a month → view 2 for that month.
2. **Blocks → labels → rows**: a month's blocks with their totals; tap a block → its labels; tap a label → its rows
   (date, merchant, amount). A month picker at the top.
3. **Budget vs actual**: for the chosen month, each budgeted block and label: budget, actual, what is left, a bar
   that turns red over budget. Months before the first budget show "no budget yet".
4. **Label trends**: pick a block or a label; a line over the year's months, with the same month last year as a
   second line where the 2025 workbook has it.

## D6 How it is built
Server: the routes in `src/server/index.ts` beside `/telegram`, the API in a new `src/app/api.ts`, the initData
check in `src/app/auth.ts`. Page: plain TypeScript compiled by the existing `tsc` with its own `tsconfig.app.json`
(DOM lib) into `dist/app/`, charts drawn as inline SVG by our own code. No framework, no new runtime dependency.
(Open question Q1.)

Built 2026-12-14 with three small changes: the page script builds into `dist/web/` (so it never mixes with the
server's `dist/app/`); `/api/trend` takes `year=` instead of `from`/`to` (the view is always one year against the one
before); the CSP allows inline styles (`style-src 'self' 'unsafe-inline'`) in case Telegram's script sets any; the
page itself writes none, and every text goes in with textContent.

## D7 What stays out of v1
Editing labels, budgets or rules from the page (the chat does that); export; any page outside Telegram; more than
the two workbook years (2025, 2026).

## Cost
No model calls. Cloud Run serves a few requests a day inside the free tier. The month's API spend stays at about
1.47 USD of the 2 USD soft cap; this spec adds nothing to it.

## Questions (answered 2026-12-14: all three as recommended)
- **Q1 Charts.** Recommended: our own SVG (bars and lines only, no dependency, full control of right-to-left).
  Alternative: Chart.js (one dependency, about 200 KB, nicer tooltips, harder to make right to left).
- **Q2 How it opens.** Recommended: both the menu button and `/dashboard`. Alternative: only `/dashboard`.
- **Q3 Who sees it.** Recommended: everyone on `TELEGRAM_ALLOWED_USERS`, same as the chat. Alternative: the owner only.

## Acceptance
1. Unit tests: initData check accepts a correctly signed payload, refuses a wrong hash, an old `auth_date` and a
   user off the list; each API route returns the shapes the views need from a synthetic DB and ledger; the year
   totals equal what `periodTotals` gives the chat for the same months.
2. Typecheck, tests, /code-review; deploy by the owner.
3. Owner's check on the phone: opens from the bot; the four views show 2026; tapping a block and a label reaches
   its charges; the March total matches the chat's answer for March.
