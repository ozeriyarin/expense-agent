# Spec: chat path (milestone 4)

Status: built 2026-12-03 on fakes (src/chat, src/telegram, rules table, `npm run bot`, `npm run rules`). First live
run 2026-12-03 on a copy of the DB: adding rows and label changes worked; it showed three gaps, fixed the same day
(see "Live test 2026-12-03"). Left in this milestone: the chat Bit/PayBox row merging with the later bank row at
import, and a chat eval (synthetic lines) with measured latency against the 1.5 s target. No real values in this file.

## Goal
The owner and his wife talk to the agent from their phones. One Telegram bot handles four things:
1. **Add a row** they paid outside the cards: cash, Bit, PayBox ("קפה 18", "דלק 320 אתמול"). Expenses and income.
2. **Answer open questions** the agent created (unsure rows, transfers to people), with buttons.
3. **Corrections that become rules** ("the voucher of X is supermarket"), with the scope asked every time.
4. **Questions about spending** ("כמה הוצאנו על מסעדות בנובמבר?"). The model only reads the question; the numbers
   come from SQL, never from the model.

Decided by the owner on 2026-12-03: Telegram first; all four in v1; a row is written only after a confirm tap.

## Flow of one message
```
Telegram update
  -> allow-list (owner and wife by Telegram user id; anyone else is ignored and logged)   free
  -> rules guard (length, no long digit runs that look like card/account numbers, rate limit) free
  -> in parallel (core/speculative):
       LLM guard, Haiku 5.5: is this a message for an expense agent? (injection, off-topic)
       main call, Haiku 5.5: intent + fields, structured output
     a rejecting guard aborts the main call; nothing is written
  -> intent handler (deterministic code)
  -> reply with buttons; side effects only after the confirm tap
```
Button taps (callback queries) never reach a model: they carry an id of a pending action stored in the DB.

## Intents (zod, one structured output)
- `add_row`: date (resolved from "היום/אתמול/שלשום/12.11"), amount, direction (out|in), description, method
  (cash|bit|paybox|other), category, subcategory, confidence.
- `fix`: a change to the amount or date of a row added in chat lately ("הקפה זה 22"): rowId from the recent rows
  the user block lists, and the new amount or date.
- `correction`: what it refers to (amount, merchant words, date if given), new category and subcategory.
- `spending_query`: from, to, and optional category, subcategory, merchant words. No period means the current month
  to today; a short follow-up ("ובדצמבר?") repeats the previous question and changes only what it names.
- `other`: anything else; replied with a short help text, no further call.

## Handlers
- **add_row:** reply "קפה 18 -> פנאי ובילויים / בתי קפה, היום" with ✓ / שנה / ✗. "שנה" shows the 12 blocks, then
  that block's labels (taxonomy, aliases applied). ✓ writes a `transactions` row with source `chat`.
  A chat Bit/PayBox row and the later bank row of the same amount within a few days are one transaction
  (decision 2026-11-10): the import keeps the bank row and copies the chat row's category to it.
- **Questions:** when a run leaves open questions, the bot sends each one with its options as buttons; a tap calls
  `answerQuestion`. "שאלות" lists the open ones again.
- **Saved rows:** the saved message keeps two buttons, ✏️ amount and 🗑 remove (by transaction id, no model call,
  chat rows only). ✏️ waits 10 minutes for a bare number. 🗑 marks the row excluded, it is never deleted.
- **fix:** shows "קפה: 18 ₪ → 22 ₪, לעדכן?" and writes only on ✓. Money in stays negative.
- **Chat memory:** table `chat_state` holds, per chat, the last spending question (30 minutes) and the awaited amount.
  The user block carries today's date, the person's last 5 chat rows (14 days) and the previous question; the cached
  prefix is unchanged.
- **correction:** find the rows it can mean (amount and words, last 60 days); more than one -> buttons to pick.
  Then the scope buttons: this row only / this merchant / this merchant at this amount. The choice writes a rule
  (bound to the transaction, pattern, or pattern + amount) and updates the row. Every correction is a rule
  (decision 2026-12-03).
- **spending_query, balance_query, savings_query:** past months come from the owner's workbook (label totals per
  month read from the item cells, never from the sheet's summary formulas, whose cached values can be stale); the
  current month, and a past month the workbook lacks, from categorized DB rows. A month in neither is named as
  missing, never counted as zero. Merchant words need single rows, so they use the DB only.
  Balance = income - savings - expenses (the sheet's own balance cell). Savings = the השקעות וחסכונות block.
  A year ("לאורך 2026") sums the months; per-month lines when the period spans more than one month.

## Latency and cost
- Target from the 2026-11-10 decision: under 1.5 s from message to reply for `add_row`. Guard and main call run in
  parallel, so the reply waits for the slower of two Haiku calls, not their sum. Measured in the trace.
- Prompt caching: the stable prefix (instructions, 120 labels, examples) is cached; one message is a short user block.
- Cost: two Haiku calls a message, about 0.0003 USD; 200 messages a month is under 0.1 USD.
- Haiku first here (not Sonnet as in the monthly categorizer) because of the latency target and because a chat
  line carries a description ("קפה"), which is easier than a bank merchant name. The confirm tap catches misses.
  A chat eval (synthetic lines in the repo, real ones private) decides; Sonnet is the fallback rung.

## Live test 2026-12-03
On a copy of the DB, owner's phone, 8 model calls, no errors, under 0.01 USD.
- Worked: add row with ✓ and with "שנה" to another label, ✗ cancels, "שאלות" with none open, spending answers from SQL.
- Gaps found, fixed the same day: "הקפה זה 22" added a second row (no way to change an amount; double count);
  follow-ups lost the topic ("ולגבי נובמבר?" answered for everything); a question with no month used last month.
- Latency: 1.4 to 3.9 s from message to parsed intent, median about 2.4 s; 1 of 8 under 1.5 s. The log now splits
  guard, parse and reply time (`chat.parsed`, `chat.replied`) and times every tap (`chat.tap`); measure before
  changing anything (owner's choice).
- Retest after the fixes: ✏️ and follow-ups worked; latency split guard 1.4-2.2 s, parse 1.3-2.2 s (one 5.3 s
  outlier), reply 0.1-0.3 s, so the slower Haiku call sets the time. New bug: "קפה נאמן 18" (a new expense) was
  read as a fix of the recent "קפה 18" row and lost. The fix intent must need a change word, and a no-op fix
  offers "➕ זו הוצאה חדשה"; this message joins the chat eval set.
- Not testable yet: corrections on bank rows (the newest imported bank row is older than the 60-day window) and
  spending on bank rows (no categorize run on the DB yet).

## Security
- Allow-list by Telegram user id; the bot token and the ids live in the env file locally and in Secret Manager in
  the cloud.
- The model never gets a write tool: it returns fields, code decides and writes after a tap.
- Card and account numbers are blocked by the rules guard before any call; traces are redacted (core).
- Local run uses long polling (no open port); the cloud uses a webhook with Telegram's secret header.

## Out of scope
Reports and the 1st-of-month reminder (milestone 6, same bot), voice messages, photos of receipts.

## Open decisions (owner)
1. ~~Where rules live~~ decided 2026-12-03: a `rules` table in the DB; the private CSV is imported once as the
   seed (backup kept).
2. ~~Who can correct~~ decided 2026-12-03: the owner and his wife; every rule records who made it.
3. ~~Telegram library~~ decided 2026-12-03: the plain Bot API over fetch (no dependency), the same thin-adapter
   style as the model providers, with a fake Telegram for tests.
