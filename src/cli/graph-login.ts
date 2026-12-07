// Usage: npm run graph:login   (GRAPH_CLIENT_ID and EXPENSE_DATA_DIR from the env file or the environment)
// One-time OneDrive sign-in for the cloud service (spec v6-deploy D7): device code, personal account, app folder only.
// Creates the app folder and saves the refresh token to a file in EXPENSE_DATA_DIR; the token never goes to the screen.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MemorySecrets } from "../cloud/google.js";
import { GraphStore, deviceLogin, graphAuth } from "../cloud/graph.js";
import { need } from "./context.js";

const clientId = need("GRAPH_CLIENT_ID");
const refresh = await deviceLogin({ clientId, print: (m) => console.log(m) });

// The first Graph call creates Apps/<app name>/ in OneDrive; the workbooks move in there next.
const secrets = new MemorySecrets("local");
await secrets.add("graph-refresh", refresh);
const folder = await new GraphStore({ auth: graphAuth({ clientId, secrets, secretName: "graph-refresh" }) }).appFolder();

const file = join(need("EXPENSE_DATA_DIR"), "graph-refresh.txt");
writeFileSync(file, refresh, { mode: 0o600 });
console.log(`\nSigned in. OneDrive app folder: ${folder.name}${folder.webUrl ? `\n  ${folder.webUrl}` : ""}`);
console.log(`Refresh token saved to ${file} (valid about 90 days unused).`);
console.log("Store it, then delete the file:");
console.log(`  gcloud secrets create graph-refresh --project=<GCP_PROJECT> --replication-policy=automatic --data-file="${file}"`);
console.log(`  Remove-Item "${file}"`);
