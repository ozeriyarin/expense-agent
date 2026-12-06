// Usage: npm run graph:login   (GRAPH_CLIENT_ID from the env file or the environment)
// One-time OneDrive sign-in for the cloud service (spec v6-deploy D7): device code, personal account, app folder only.
// Prints the refresh token once; store it as the first version of the Secret Manager secret, then clear the terminal.
import { deviceLogin } from "../cloud/graph.js";
import { need } from "./context.js";

const refresh = await deviceLogin({ clientId: need("GRAPH_CLIENT_ID"), print: (m) => console.log(m) });
console.log("\nSigned in. Refresh token (shown once, valid about 90 days unused):\n");
console.log(refresh);
console.log("\nStore it:  gcloud secrets versions add graph-refresh --data-file=<file holding only the token>");
console.log("Then delete that file and clear this terminal (Clear-Host).");
