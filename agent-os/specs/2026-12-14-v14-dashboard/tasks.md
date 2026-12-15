# Tasks: dashboard as a Telegram Mini App (v14)

- [x] 1. initData check (D2) in src/app/auth.ts, unit tests with a synthetic token
- [x] 2. API routes (D1, D4) in src/app/api.ts and src/server/index.ts, tests on a synthetic DB and ledger
- [x] 3. Page shell (D6): tsconfig.app.json, /app served with CSP, theme colors, month picker, "open from the bot" outside Telegram
- [x] 4. Views 1 and 2: year by month, blocks → labels → rows (D5)
- [x] 5. Views 3 and 4: budget vs actual, label trends (D5)
- [x] 6. Menu button and /dashboard (D3); docs (design-notes routes, cli/help text)
- [x] 7. Typecheck, tests, /code-review; push with the owner's yes; deploy by the owner; owner's phone check (acceptance 3). Done 2026-12-15: Yarin deployed and all four phone checks passed (March total = the chat)

Tasks 1-6 done 2026-12-14: 381 tests; the page was looked at on a phone-sized screen with synthetic data (all four
views, a tap from block to label to charges); three display fixes from that look.
