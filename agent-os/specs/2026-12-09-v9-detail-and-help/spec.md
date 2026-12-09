# Spec: "פירוט" charges list and a full help (v9)

Status: approved by the owner 2026-12-09 ("Go"). Asked by the owner 2026-12-09: "When I say פירוט
<label/block> <month> cite what was the billing for this along the month; without month, all relevant", and "a help
command that will show me or any user what he can do". Choices below are the owner's answers of 2026-12-09.
Roadmap: right after item 6 (year rollover), before 7.

## Problem
Answers give totals only ("מסעדות · נובמבר: 1,240 ₪"); there is no way to see which charges make up a number. The
help text ("עזרה", /help, /start) predates the budget, year and month commands, and Telegram's "/" menu is empty.

Data today (cloud DB, 2026-12-09): itemized, labelled charges exist for May-September 2026 and for chat rows. April,
October and November rows are stored but never labelled; January-March rows are missing. For every month the workbook
holds each label's amount as a sum formula ("=120+45+300"), without store names. The owner will send all 2026 files
and every 2026 month will be labelled later (roadmap item 10); until then the workbook amounts stand in.

## Decisions
- P1 **Command.** "פירוט <label or block> [<month>]", matched before the model like "תקציב <month>": "פירוט מסעדות
  נובמבר", "פירוט רכב ותחבורה", "פירוט דלק אוקטובר 2026". The name is a sheet label or block (aliases and a unique
  part of a name are accepted, as in "תקציב"); an unknown or ambiguous name answers with the closest choices as
  buttons. Fixed text, no model call. A free question ("על מה הוצאנו במסעדות בנובמבר?") may also reach it through
  the model's intent, only if the eval stays green.
- P2 **With a month.** One line per charge, by date: "12.11 · ארומה · 48 ₪", then the month's total from the
  workbook (or the DB when the month is not closed yet). A block lists its labels, each with its charges and subtotal.
  Money in (refunds, credits) shows with a minus. Excluded rows are not listed.
- P3 **Without a month** (owner's choice): every month of the current year so far, newest first, each with its total
  and charges; the year total at the end.
- P4 **Months without labelled rows** (owner's choice): the amounts from the workbook's sum formula for that label,
  each as its own line ("חיוב · 120 ₪"), marked "📄 מהגיליון, בלי שמות"; once the month is labelled (item 10) the
  same command shows names with no code change. If the labelled rows and the sheet disagree, the sheet's total is
  shown with a "⚠️ הפירוט לא מסתכם" line.
- P5 **Long answers.** One message up to Telegram's size; the rest behind "📋 עוד" (next part per tap).
- H1 **Help** (owner's choice: full help + Telegram menu). "עזרה", "?", "מה אפשר", /help and /start show one grouped
  message: הוצאות והכנסות · שאלות ופירוט · תקציב · חודש וקבצים (uploads, ▶, ✓) · שנה (השוואה, שנה חדשה) · חוקים ושאלות
  פתוחות, one example each. Any allowed user sees the same help.
- H2 **Telegram "/" menu.** The service registers its commands once at startup (setMyCommands, Hebrew descriptions):
  /help, /budget, /budgets, /detail, /questions, /rules, /compare. Each maps to the same handler as its Hebrew word.
- H3 **Help stays complete.** One list of commands feeds the help text, the "/" menu and the matcher; a test fails
  when a matched command has no help line.

## Out of scope
Labelling April-November and January-March 2026 (roadmap item 10, after the owner sends the files); editing a charge
from the list.

## Acceptance
1. Synthetic book and DB: "פירוט <label> <month>" lists the month's charges by date with the sheet total; a block
   groups by label; no month lists the year by month; a month with no labelled rows shows the formula amounts marked
   📄; a mismatch shows ⚠️; an unknown name offers choices; no model call in all of these.
2. A list longer than one message splits behind 📋 עוד.
3. Every help trigger shows the grouped help; the "/" commands call the same handlers; the completeness test exists.
4. Tests and typecheck green; chat eval green if the prompt changes (one "פירוט" intent case, about 0.02 USD);
   /code-review; owner's check on the phone with the batch deploy.

Cost: about 0 USD; about 0.02 USD if an eval run is needed.
