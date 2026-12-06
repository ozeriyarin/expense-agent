import { OAuth2Client } from "google-auth-library";
import type { Task } from "../server/index.js";
import { checkKey, type Store } from "../store/index.js";

/**
 * Thin Google Cloud adapters over `fetch` (spec v6-deploy, plan step 6): GCS store, Cloud Tasks enqueue,
 * Secret Manager, and the OIDC check for /tasks/*. Every adapter takes its `fetch` so tests never touch the network.
 */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** Returns a bearer access value for Google APIs. */
export type GoogleAuth = () => Promise<string>;

const METADATA_SERVER = "http://metadata.google.internal";
const SA_PATH = "/computeMetadata/v1/instance/service-accounts/default/";
const GCS = "https://storage.googleapis.com";
const TASKS_API = "https://cloudtasks.googleapis.com/v2";
const SM_API = "https://secretmanager.googleapis.com/v1";

/** A failed Google call; `code` is ENOENT on 404 so callers treat it like a missing local file. */
export class GoogleError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) {
    super(message);
  }
}

async function check(res: Response, what: string): Promise<Response> {
  if (res.ok) return res;
  const text = (await res.text().catch(() => "")).slice(0, 300);
  throw new GoogleError(res.status, res.status === 404 ? "ENOENT" : undefined, `${what}: HTTP ${res.status} ${text}`);
}

/** The service account's access from the Cloud Run metadata server, cached until a minute before expiry. */
export function metadataAuth(fetchFn: Fetch = fetch, now: () => number = Date.now): GoogleAuth {
  let cached: { value: string; until: number } | null = null;
  return async () => {
    if (cached && now() < cached.until) return cached.value;
    const res = await check(await fetchFn(`${METADATA_SERVER}${SA_PATH}token`, { headers: { "Metadata-Flavor": "Google" } }), "metadata server");
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error("metadata server: no access value in the answer");
    cached = { value: body.access_token, until: now() + Math.max(0, (body.expires_in ?? 0) - 60) * 1000 };
    return cached.value;
  };
}

async function call(fetchFn: Fetch, auth: GoogleAuth, url: string, what: string, init: RequestInit = {}): Promise<Response> {
  const headers = { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${await auth()}` };
  return check(await fetchFn(url, { ...init, headers }), what);
}

const b64 = (s: string | Uint8Array) => Buffer.from(s).toString("base64");

/** A private GCS bucket as a Store (JSON API). `prefix` puts every key under one folder of the bucket. */
export class GcsStore implements Store {
  private readonly base: string;
  constructor(private readonly opts: { bucket: string; prefix?: string; auth: GoogleAuth; fetch?: Fetch }) {
    this.base = opts.prefix ? `${checkKey(opts.prefix.replace(/\/$/, ""))}/` : "";
  }

  private get fetch(): Fetch { return this.opts.fetch ?? fetch; }
  private name(key: string): string { return this.base + checkKey(key); }
  private object(key: string): string {
    return `${GCS}/storage/v1/b/${encodeURIComponent(this.opts.bucket)}/o/${encodeURIComponent(this.name(key))}`;
  }

  async read(key: string): Promise<Uint8Array> {
    const res = await call(this.fetch, this.opts.auth, `${this.object(key)}?alt=media`, `gcs read ${key}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async write(key: string, bytes: Uint8Array): Promise<void> {
    const url = `${GCS}/upload/storage/v1/b/${encodeURIComponent(this.opts.bucket)}/o?uploadType=media&name=${encodeURIComponent(this.name(key))}`;
    await call(this.fetch, this.opts.auth, url, `gcs write ${key}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
  }

  async list(prefix = ""): Promise<string[]> {
    const p = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
    const keys: string[] = [];
    let page: string | undefined;
    do {
      const q = new URLSearchParams({ prefix: this.base + p, fields: "items(name),nextPageToken" });
      if (page) q.set("pageToken", page);
      const res = await call(this.fetch, this.opts.auth, `${GCS}/storage/v1/b/${encodeURIComponent(this.opts.bucket)}/o?${q}`, `gcs list ${prefix}`);
      const body = (await res.json()) as { items?: { name: string }[]; nextPageToken?: string };
      // Folder placeholders made in the console end with "/" and are not files.
      for (const item of body.items ?? []) if (!item.name.endsWith("/")) keys.push(item.name.slice(this.base.length));
      page = body.nextPageToken;
    } while (page);
    return keys.sort();
  }

  async copy(from: string, to: string): Promise<void> {
    const target = `rewriteTo/b/${encodeURIComponent(this.opts.bucket)}/o/${encodeURIComponent(this.name(to))}`;
    let rewrite: string | undefined;
    // Rewrite may need several rounds for big objects; each answer says whether it is done.
    for (;;) {
      const url = `${this.object(from)}/${target}${rewrite ? `?rewriteToken=${encodeURIComponent(rewrite)}` : ""}`;
      const res = await call(this.fetch, this.opts.auth, url, `gcs copy ${from}`, { method: "POST" });
      const body = (await res.json()) as { done?: boolean; rewriteToken?: string };
      if (body.done !== false) return;
      rewrite = body.rewriteToken;
    }
  }

  private async meta(key: string): Promise<{ md5Hash?: string; etag?: string } | null> {
    try {
      return (await (await call(this.fetch, this.opts.auth, this.object(key), `gcs stat ${key}`)).json()) as { md5Hash?: string; etag?: string };
    } catch (error) {
      if (error instanceof GoogleError && error.status === 404) return null;
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    return (await this.meta(key)) !== null;
  }

  async eTag(key: string): Promise<string | null> {
    const m = await this.meta(key);
    return m ? (m.md5Hash ?? m.etag ?? null) : null;
  }

  where(key: string): string {
    return `gs://${this.opts.bucket}/${this.name(key)}`;
  }
}

export interface TasksQueue { enqueue(task: Task): Promise<void> }

/**
 * Cloud Tasks (D4): each task POSTs `/tasks/<kind>` on our service with an OIDC token for the invoker account.
 * `serviceUrl` is the Cloud Run URL and also the token's audience, which the verifier checks.
 */
export function cloudTasks(opts: { project: string; location: string; queue: string; serviceUrl: string; invoker: string; auth: GoogleAuth; fetch?: Fetch }): TasksQueue {
  const parent = `projects/${opts.project}/locations/${opts.location}/queues/${opts.queue}`;
  const base = opts.serviceUrl.replace(/\/$/, "");
  return {
    async enqueue(task) {
      const { kind, ...payload } = task;
      const httpRequest = {
        httpMethod: "POST",
        url: `${base}/tasks/${kind}`,
        headers: { "Content-Type": "application/json" },
        body: b64(JSON.stringify(payload)),
        oidcToken: { serviceAccountEmail: opts.invoker, audience: base },
      };
      // A month run can take minutes; 15 min is the request timeout of the service (D4).
      const body = JSON.stringify({ task: { httpRequest, dispatchDeadline: "900s" } });
      await call(opts.fetch ?? fetch, opts.auth, `${TASKS_API}/${parent}/tasks`, `cloud tasks ${kind}`, { method: "POST", headers: { "content-type": "application/json" }, body });
    },
  };
}

/** Tests and the PC: keeps what was queued. */
export class FakeTasks implements TasksQueue {
  readonly queued: Task[] = [];
  async enqueue(task: Task): Promise<void> { this.queued.push(task); }
}

/**
 * Secret Manager, the parts the Graph refresh rotation needs (D7, amended 2026-12-06): read the newest with its
 * creation time, add one, destroy an old one. Disabled versions are still billed; destroyed ones are not.
 */
export interface Secrets {
  /** Value, full version name (`projects/.../secrets/<name>/versions/<n>`) and creation time of the newest version. */
  latest(name: string): Promise<{ value: string; version: string; created: Date }>;
  /** Adds a version and returns its full name. */
  add(name: string, value: string): Promise<string>;
  destroy(version: string): Promise<void>;
}

const VERSION_NAME = /^projects\/[^/]+\/secrets\/([^/]+)\/versions\/(\d+)$/;

export function secretManager(opts: { project: string; auth: GoogleAuth; fetch?: Fetch }): Secrets {
  const f = opts.fetch ?? fetch;
  const path = (name: string) => `projects/${opts.project}/secrets/${encodeURIComponent(name)}`;
  const versionName = (v: string) => {
    if (!VERSION_NAME.test(v)) throw new Error(`bad version name: ${v}`);
    return v;
  };
  const post = (url: string, what: string, body: unknown) =>
    call(f, opts.auth, url, what, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return {
    async latest(name) {
      // The metadata call pins the version, so value and creation time belong to the same one.
      const meta = (await (await call(f, opts.auth, `${SM_API}/${path(name)}/versions/latest`, `secret ${name}`)).json()) as { name: string; createTime: string };
      const res = await call(f, opts.auth, `${SM_API}/${versionName(meta.name)}:access`, `secret ${name}`);
      const body = (await res.json()) as { payload?: { data?: string } };
      return { value: Buffer.from(body.payload?.data ?? "", "base64").toString("utf8"), version: meta.name, created: new Date(meta.createTime) };
    },
    async add(name, value) {
      const res = await post(`${SM_API}/${path(name)}:addVersion`, `secret ${name} add`, { payload: { data: b64(value) } });
      return ((await res.json()) as { name: string }).name;
    },
    async destroy(version) {
      await post(`${SM_API}/${versionName(version)}:destroy`, "secret destroy", {});
    },
  };
}

/** Tests: versions per name, newest live one wins. */
export class MemorySecrets implements Secrets {
  readonly versions = new Map<string, { value: string; created: Date; destroyed: boolean }[]>();
  constructor(private readonly project = "test", private readonly now: () => number = Date.now) {}

  async latest(name: string) {
    const list = this.versions.get(name) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const v = list[i]!;
      if (!v.destroyed) return { value: v.value, version: `projects/${this.project}/secrets/${name}/versions/${i + 1}`, created: v.created };
    }
    throw new GoogleError(404, "ENOENT", `secret ${name}: no live version`);
  }

  async add(name: string, value: string) {
    const list = this.versions.get(name) ?? [];
    list.push({ value, created: new Date(this.now()), destroyed: false });
    this.versions.set(name, list);
    return `projects/${this.project}/secrets/${name}/versions/${list.length}`;
  }

  async destroy(version: string) {
    const m = VERSION_NAME.exec(version);
    const entry = m ? this.versions.get(m[1]!)?.[Number(m[2]) - 1] : undefined;
    if (!entry) throw new GoogleError(404, "ENOENT", `secret version ${version} not found`);
    entry.destroyed = true;
  }

  /** Live (billed) versions of a secret. */
  live(name: string): number {
    return (this.versions.get(name) ?? []).filter((v) => !v.destroyed).length;
  }
}

/** What the verifier needs from google-auth-library; tests pass a fake. */
export interface IdTokenChecker {
  verifyIdToken(o: { idToken: string; audience: string }): Promise<{ getPayload(): { iss?: string; email?: string; email_verified?: boolean } | undefined }>;
}

const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

/**
 * D6: a /tasks call is ours only when Google signed the token for our audience, and it names our invoker
 * service account with a verified email. Any error means no.
 */
export function oidcVerifier(opts: { audience: string; invoker: string; checker?: IdTokenChecker }): (bearer: string) => Promise<boolean> {
  const checker = opts.checker ?? new OAuth2Client();
  const audience = opts.audience.replace(/\/$/, "");
  return async (bearer) => {
    try {
      const p = (await checker.verifyIdToken({ idToken: bearer, audience })).getPayload();
      return !!p && GOOGLE_ISSUERS.has(p.iss ?? "") && p.email === opts.invoker && p.email_verified === true;
    } catch {
      return false;
    }
  };
}
