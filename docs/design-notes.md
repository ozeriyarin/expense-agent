# Design notes

The reasons behind the code, moved out of multi-line comments (spec v12 R1: comments in src are one line). One
section per module; each note names its file and function.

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
