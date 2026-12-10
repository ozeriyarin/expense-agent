# Spec: follow the repo rules (v12)

Status: approved by the owner 2026-12-10. Roadmap item 9 (flagged by the 2026-12-07 review; owner:
"follow the rules, they are written for a reason"). No behaviour change, 0 USD.

## R1 Comments: one line
CLAUDE.md: "Comments: one line, only when intent is not obvious. Design rationale lives in `agent-os/` and `docs/`."
Counted 2026-12-10: 88 multi-line comments in 54 files under src (block comments over one line, or two or more `//`
lines in a row), including code written this week.
- Each becomes one line (or goes, when the code says it already). The reasons, decisions and dates it carried move to
  `docs/design-notes.md`, one section per module, each note naming its file and function, so nothing learned is lost.
- The CLI usage headers (src/cli/*.ts, "npm run x -- …") move to `docs/cli.md`; each CLI keeps a one-line pointer.

## R2 No vendor SDK outside src/providers
CLAUDE.md: "No vendor SDK import outside src/providers/". The one left is `google-auth-library` (OAuth2Client, the
OIDC check of Cloud Tasks calls) in src/cloud/google.ts. It moves to `src/providers/google-auth.ts`; src/cloud keeps
the check's logic and gets the client from there. `@google/genai` and the Anthropic SDK are already there.

## R3 Kept by a check, not by memory
`scripts/guard-staged.mjs` (run by the pre-commit hook) fails a commit whose staged src/*.ts adds a multi-line comment
or imports a vendor SDK outside src/providers (the package list in the script), with the rule's text in the message.

## Acceptance
1. The count script gives 0 multi-line comments in src; `docs/design-notes.md` and `docs/cli.md` hold what was moved.
2. `grep` finds `google-auth-library` only under src/providers; the OIDC tests pass unchanged.
3. A staged file with a two-line comment, or a vendor import outside src/providers, is refused by the pre-commit hook
   (tested on a sample, not committed).
4. Typecheck and all tests green; /code-review on the diff (behaviour must not change).
