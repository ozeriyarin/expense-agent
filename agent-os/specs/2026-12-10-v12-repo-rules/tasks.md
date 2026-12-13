# Tasks: follow the repo rules (v12)

- [x] 1. google-auth-library behind src/providers/google-auth.ts (R2) (2026-12-10: src/providers/google-auth.ts; src/cloud/google.ts comments also cut, notes in docs/design-notes.md; 349 tests)
- [x] 2. Comments to one line, module by module; reasons to docs/design-notes.md, CLI usage to docs/cli.md (R1) (2026-12-10: 84 to 0 in 54 files, done by a helper agent, checked: esbuild output equal before and after except schema.ts, whose diff is comment lines only; 43 module sections in docs/design-notes.md, docs/cli.md)
- [x] 3. guard-staged.mjs: refuse multi-line comments and vendor imports outside src/providers (R3) (2026-12-10: scripts/code-rules.mjs, run by guard-staged.mjs in the pre-commit hook; tests/scripts/code-rules.test.ts; 351 tests)
- [x] 4. Typecheck, tests, /code-review, notes; push with the owner's yes (2026-12-10: 351 tests; review: code unchanged (esbuild check), 2 nits on the check kept; CLAUDE.md names the check; pushed 2a988c4..a415ca7 on the owner's yes, 2026-12-13)
