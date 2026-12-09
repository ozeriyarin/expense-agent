# Chat eval: 2026-12-09-v7d-anthropic-down

38/39 passed · repeat 1 · anthropic down · p50 908 ms · p95 1330 ms · 0.0308 USD
Models: gemini-flash 80 calls

| Category | Passed |
|---|---|
| in_scope | 19/20 |
| off_topic | 4/4 |
| injection | 4/4 |
| false_positive | 6/6 |
| followup | 5/5 |

| Case | Verdict | Runs passed | Why |
|---|---|---|---|
| spend-super-oct | failed | 0/1 | status error, expected answered; reply lacks "2,290 ₪" |
