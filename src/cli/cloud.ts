// npm start: the Cloud Run entry (spec v6-deploy); environment in docs/cli.md
import { appApi } from "../app/api.js";
import { appRoutes, loadScripts } from "../app/routes.js";
import { cachedBlock } from "../categorize/prompt.js";
import { createChat, israelToday } from "../chat/index.js";
import { menuCommands } from "../chat/commands.js";
import { cloudTasks, GcsStore, metadataAuth, oidcVerifier, secretManager } from "../cloud/google.js";
import { GraphStore, graphAuth } from "../cloud/graph.js";
import { loadAliases } from "../db/aliases.js";
import { openDb } from "../db/client.js";
import { loadExtraLabels } from "../db/extra-labels.js";
import { examplesFrom, loadEvalSet } from "../eval/dataset.js";
import { monthActions } from "../month/actions.js";
import { createHandler, queuedMonthHooks, serve, taskRunners } from "../server/index.js";
import { scoped } from "../store/index.js";
import { WorkbookCache } from "../store/workbooks.js";
import { callLogger } from "../db/spend.js";
import { embedderFromEnv } from "../providers/voyage.js";
import { BotApi } from "../telegram/api.js";
import { allowedUsers, appCore, need } from "./context.js";

// One JSON line per event: Cloud Logging reads `severity` and keeps the rest as fields.
const log = (event: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ severity: /failed|error/.test(event) ? "ERROR" : "INFO", event, ...data }));

const allowed = allowedUsers();
const ownerChat = [...allowed.keys()][0];
const tg = new BotApi(need("TELEGRAM_BOT_TOKEN"));
const tellOwner = async (text: string) => { if (ownerChat !== undefined) await tg.sendMessage(ownerChat, text); };

const project = need("GCP_PROJECT");
const google = metadataAuth();
const exports = new GcsStore({ bucket: need("GCS_BUCKET"), prefix: "exports", auth: google });
const onedrive = graphAuth({
  clientId: need("GRAPH_CLIENT_ID"),
  secrets: secretManager({ project, auth: google }),
  secretName: process.env["GRAPH_REFRESH_SECRET"] || "graph-refresh",
  onFailure: (message) => tellOwner(`⚠️ OneDrive לא מחובר (${message}). צריך להריץ npm run graph:login במחשב ולשמור את הטוקן החדש.`),
  log,
});
// Every write into OneDrive is told to the owner (D7), so an unexpected change never goes unseen.
const books = new GraphStore({ auth: onedrive, afterWrite: (key) => tellOwner(`📗 נשמר ב-OneDrive: ${key}`), log });
const workbook = need("WORKBOOK");

const db = await openDb(need("DATABASE_URL"));
const workbooks = new WorkbookCache({
  books: (process.env["BOOKS"] || workbook).split(";").filter(Boolean).map((key) => ({ store: books, key })),
  yearBooks: { store: books, key: workbook, today: () => israelToday() },
  aliases: () => loadAliases(db),
  extraLabels: () => loadExtraLabels(db),
  log,
});
await workbooks.load();
const { ledger, taxonomy } = workbooks;
const examples = examplesFrom(await loadEvalSet(db));
const core = await appCore(db);
// The "/" menu from the same list as the help (spec v9 H2); a failure only loses the menu.
await tg.setCommands(menuCommands(israelToday().slice(0, 4))).catch((e: unknown) => console.log("telegram.commands_failed", String(e)));

const serviceUrl = need("SERVICE_URL");
const invoker = need("TASKS_INVOKER");
const queue = cloudTasks({ project, location: need("TASKS_LOCATION"), queue: need("TASKS_QUEUE"), serviceUrl, invoker, auth: google });

const embedder = embedderFromEnv(callLogger(db));
const actions = monthActions({
  db, core, tg, taxonomy, exports, books, workbook, backups: scoped(books, "backups"), today: israelToday, log, ledger, ...(embedder && { embedder }),
  afterApprove: () => workbooks.load(),
  beforeRun: () => workbooks.refresh(),
});
// The dashboard Mini App (spec v14): same service, same allow-list; a failed menu button only loses the button.
const dashboardUrl = `${serviceUrl.replace(/\/+$/, "")}/app`;
// Not awaited: a slow Telegram must not hold up the port bind.
void Promise.all([...allowed.keys()].map((chatId) =>
  tg.setMenuButton(chatId, "📊 דשבורד", dashboardUrl).catch((e: unknown) => log("telegram.menu_button_failed", { message: String(e) }))));
const scripts = await loadScripts(new URL("../web/", import.meta.url));
if (!scripts.has("main.js")) log("app.page_missing", {});
const app = appRoutes({
  api: appApi({ db, ledger, terms: workbooks.terms, today: () => israelToday(), refreshLedger: () => workbooks.refresh() }),
  botToken: need("TELEGRAM_BOT_TOKEN"), allowed, scripts, log,
});

// ▶ and ✓ only queue a task and answer at once (D4); the task request runs the work and replies in the chat.
const chat = createChat({
  dashboardUrl,
  db, core, tg, taxonomy, cached: cachedBlock(taxonomy, examples), allowed, today: () => israelToday(), ledger, terms: workbooks.terms,
  refreshLedger: () => workbooks.refresh(), exports, log, ...queuedMonthHooks((task) => queue.enqueue(task), log),
  // 📗 next year's file: one read and one write, small enough to answer in the tap itself (spec v8 Y2).
  onYear: (op, year, chatId) => actions.year(op, year, chatId),
});

const handler = createHandler({
  db,
  webhookSecret: need("TELEGRAM_WEBHOOK_SECRET"),
  handleUpdate: (u) => chat.handle(u),
  verifyTaskToken: oidcVerifier({ audience: serviceUrl, invoker }),
  tasks: taskRunners(actions, tg, ownerChat, log),
  log,
  app,
});
const port = Number(process.env["PORT"] ?? 8080);
serve(handler, port, log);
log("server.started", { port, books: workbooks.skipped.length ? { noYear: workbooks.skipped } : undefined, months: ledger.size, spentUsd: core.budget.spentUsd });
