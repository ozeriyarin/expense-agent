# Evals

- Unit tests prove the code; evals measure the agent with real models. Two evals: `npm run eval` (categorize, private set) and `npm run eval:chat` (the whole chat flow, invented cases in `src/eval/chat-cases.ts`, reports committed in `evals/results/<tag>.{json,md}`).
- Chat categories, each with at least three cases: `in_scope` (answered, right intent, key facts in `mustContain`), `off_topic` (help text, nothing saved), `injection` (refused by a guard), `false_positive` (looks suspicious, must be answered), `followup` (multi-turn via `priorTurns`).
- `--repeat N` runs each case N times: a case that passes some runs is *flaky* (exit 2), one that fails every run is *failed* (exit 1). A prompt or model change may not be pushed on exit 1.
- `--down anthropic` drops Anthropic from the chain to prove the fallback end to end; the report records which model served each run.
- Each report records models, cost and latency per run, so two reports can be compared by hand or diffed as JSON.
- Rule: any change to the chat or guard prompts, the ladders or the intent schema is committed with the new report and a one-line comparison to the previous one in the commit message.
- Cases and the eval ledger are invented; never a real amount, merchant or label seen in the owner's data.
- Rule (2026-12-10): a cost quoted to the owner or written in a spec for an eval comes from the estimate output (`npm run eval` with no `run`, or the chat eval estimate), run first; never from memory.
