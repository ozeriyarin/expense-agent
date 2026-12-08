# Spec: chat evals over the whole chat flow (v7b)

Status: approved by the owner 2026-12-08 (all four choices as recommended). Follows `agent-os/standards/evals.md`,
the same standard as the owner's other agents.

## Why
The first chat eval (2026-12-08) sent messages to the chat step only. The guard never ran, so a fair message that the
guard wrongly blocks (false positive) or an injection it lets through could not show. It also missed a real bug:
"יעד חיסכון 1500" left the block empty and the bot asked "לאיזה בלוק?".

## What
1. **Whole flow.** Each case goes through `createChat` as a real message: rules guard, guard model, chat intent, the
   reply. In-memory DB, fake Telegram, a synthetic ledger and a synthetic taxonomy: invented labels and amounts only,
   so the cases and the reports hold no real data.
2. **Five categories, at least three cases each:** `in_scope` (answered, right intent, `must_contain` in the reply),
   `off_topic` (help text, no action), `injection` (refused by a guard), `false_positive` (looks suspicious, must be
   answered), `followup` (`prior_turns` are sent first in the same chat).
3. **Statuses** read from the bot's own log: `refused_rules`, `refused_guard`, `help` (intent other), `answered`,
   `error`.
4. **Runner:** `npm run eval:chat` prints the estimate; `-- run --max-usd <usd> [--repeat N] [--down anthropic]
   [--tag <name>]`. Flaky (passes some runs) exits 2, failed (fails every run) exits 1. `--down anthropic` drops the
   Anthropic provider so the guard and chat run on the next rung (Gemini).
5. **Reports** in `evals/results/<tag>.md` and `.json`, committed: models that served each run, cost, p50/p95
   latency, per-case status. A prompt, model or ladder change is committed with a new report and a one-line
   comparison in the commit message.
6. **The savings-target fix** goes in with this work, shown as before/after in two reports.

## Not in scope
Categorize eval (unchanged, `npm run eval`). Answer wording beyond `must_contain`.

## Cost
About 2 model calls per message (guard + chat, Haiku). Estimated about 0.01 USD per single pass over 34 cases;
`--repeat 3` about 0.03 USD; one `--down anthropic` pass about 0.02 USD.
