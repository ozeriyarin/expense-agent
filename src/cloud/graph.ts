import { checkKey, type Store } from "../store/index.js";
import type { Fetch, Secrets } from "./google.js";

/**
 * OneDrive app folder through Microsoft Graph (spec v6-deploy D7, D8). Personal accounts, public client, delegated
 * `Files.ReadWrite.AppFolder` + `offline_access`. Refresh tokens live 90 days and each refresh returns a new one; old
 * ones stay valid (identity-platform docs, checked 2026-12-06), so the newest is saved to Secret Manager only when the
 * stored one is a week old, and the old version is destroyed (disabled versions are still billed).
 */
export const GRAPH_SCOPE = "Files.ReadWrite.AppFolder offline_access";
const LOGIN = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const APPROOT = "https://graph.microsoft.com/v1.0/me/drive/special/approot";
const DAY_MS = 86_400_000;

/** A failed Graph call. 404 → ENOENT, 423 Locked (open in Excel) → EBUSY, like the local store; sign-in → GRAPH_AUTH. */
export class GraphError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) {
    super(message);
  }
}

const codeFor = (status: number) => (status === 404 ? "ENOENT" : status === 423 ? "EBUSY" : undefined);
const form = (fields: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});

type LoginAnswer = { access_token?: string; expires_in?: number; refresh_token?: string; error?: string; error_description?: string };

export interface GraphAuth {
  access(): Promise<string>;
  /** Drops the cached access so the next call refreshes (after a 401). */
  invalidate(): void;
}

export interface GraphAuthOptions {
  clientId: string;
  secrets: Secrets;
  /** The Secret Manager secret holding the refresh token. */
  secretName: string;
  fetch?: Fetch;
  now?: () => number;
  rotateAfterDays?: number;
  /** Told once per failure streak, e.g. a Telegram alert "OneDrive לא מחובר". */
  onFailure?: (message: string) => Promise<void>;
  log?: (event: string, data: Record<string, unknown>) => void;
}

export function graphAuth(o: GraphAuthOptions): GraphAuth {
  const f = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const log = o.log ?? (() => {});
  const rotateMs = (o.rotateAfterDays ?? 7) * DAY_MS;
  let access: { value: string; until: number } | null = null;
  let stored: { value: string; version: string; created: Date } | null = null;
  let inflight: Promise<string> | null = null;
  let alerted = false;

  async function fail(message: string): Promise<never> {
    log("graph.auth_failed", { message });
    if (!alerted) {
      alerted = true;
      await o.onFailure?.(message).catch((e: unknown) => log("graph.alert_failed", { message: String(e) }));
    }
    throw new GraphError(401, "GRAPH_AUTH", `OneDrive sign-in failed: ${message}`);
  }

  async function refresh(): Promise<string> {
    if (!stored) stored = await o.secrets.latest(o.secretName);
    const res = await f(`${LOGIN}/token`, form({ client_id: o.clientId, grant_type: "refresh_token", refresh_token: stored.value, scope: GRAPH_SCOPE }));
    const body = (await res.json().catch(() => ({}))) as LoginAnswer;
    if (!res.ok || !body.access_token) return fail(body.error_description ?? body.error ?? `HTTP ${res.status}`);
    alerted = false;
    access = { value: body.access_token, until: now() + Math.max(0, (body.expires_in ?? 0) - 60) * 1000 };
    if (body.refresh_token && body.refresh_token !== stored.value) {
      if (now() - stored.created.getTime() >= rotateMs) await rotate(body.refresh_token);
      // Younger than a week: use the new one in memory; the stored one stays valid for its 90 days.
      else stored = { ...stored, value: body.refresh_token };
    }
    return access.value;
  }

  async function rotate(next: string): Promise<void> {
    const old = stored!;
    try {
      const version = await o.secrets.add(o.secretName, next);
      stored = { value: next, version, created: new Date(now()) };
      log("graph.rotated", { version });
    } catch (e) {
      // Keep working on the new token in memory; the stored one is still valid and the next refresh tries again.
      stored = { ...old, value: next };
      log("graph.rotate_failed", { message: e instanceof Error ? e.message : String(e) });
      return;
    }
    await o.secrets.destroy(old.version).catch((e: unknown) => log("graph.destroy_failed", { version: old.version, message: String(e) }));
  }

  return {
    async access() {
      if (access && now() < access.until) return access.value;
      // One refresh at a time: two parallel refreshes would race on the rotation.
      inflight ??= refresh().finally(() => { inflight = null; });
      return inflight;
    },
    invalidate() { access = null; },
  };
}

type Item = { name: string; folder?: unknown; file?: unknown; cTag?: string; eTag?: string };

/** The OneDrive app folder (`Apps/expense-agent/`) as a Store. `afterWrite` runs after every write (the D7 alert). */
export class GraphStore implements Store {
  constructor(private readonly o: { auth: GraphAuth; fetch?: Fetch; afterWrite?: (key: string) => Promise<void>; log?: (event: string, data: Record<string, unknown>) => void }) {}

  private item(key: string): string {
    return `${APPROOT}:/${checkKey(key).split("/").map(encodeURIComponent).join("/")}:`;
  }

  private async request(url: string, what: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const headers = { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${await this.o.auth.access()}` };
    const res = await (this.o.fetch ?? fetch)(url, { ...init, headers });
    if (res.ok) return res;
    if (res.status === 401 && !retried) {
      this.o.auth.invalidate();
      return this.request(url, what, init, true);
    }
    const text = (await res.text().catch(() => "")).slice(0, 300);
    throw new GraphError(res.status, codeFor(res.status), `${what}: HTTP ${res.status} ${text}`);
  }

  async read(key: string): Promise<Uint8Array> {
    // Graph answers 302 to a pre-signed download URL; fetch follows it.
    const res = await this.request(`${this.item(key)}/content`, `onedrive read ${key}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async write(key: string, bytes: Uint8Array): Promise<void> {
    await this.request(`${this.item(key)}/content`, `onedrive write ${key}`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: bytes });
    await this.o.afterWrite?.(key).catch((e: unknown) => this.o.log?.("onedrive.alert_failed", { key, message: String(e) }));
  }

  async list(prefix = ""): Promise<string[]> {
    const base = prefix.replace(/\/$/, "");
    const walk = async (folder: string): Promise<string[]> => {
      let url: string | undefined = `${folder ? `${this.item(folder)}/children` : `${APPROOT}/children`}?$select=name,folder,file`;
      const out: string[] = [];
      while (url) {
        let res: Response;
        try { res = await this.request(url, `onedrive list ${folder}`); }
        catch (e) { if (e instanceof GraphError && e.status === 404) return []; throw e; }
        const body = (await res.json()) as { value?: Item[]; "@odata.nextLink"?: string };
        for (const it of body.value ?? []) {
          const key = folder ? `${folder}/${it.name}` : it.name;
          if (it.folder) out.push(...(await walk(key)));
          else out.push(key);
        }
        url = body["@odata.nextLink"];
      }
      return out;
    };
    return (await walk(base)).sort();
  }

  /** The app folder itself; Microsoft creates `Apps/<app name>/` on this first request (graph:login makes it once). */
  async appFolder(): Promise<{ name: string; webUrl?: string }> {
    return (await (await this.request(APPROOT, "onedrive app folder")).json()) as { name: string; webUrl?: string };
  }

  /** Read then write: the workbooks are a few hundred KB, and Graph's own copy is asynchronous (202 + polling). */
  async copy(from: string, to: string): Promise<void> {
    await this.write(to, await this.read(from));
  }

  private async meta(key: string): Promise<Item | null> {
    try { return (await (await this.request(this.item(key), `onedrive stat ${key}`)).json()) as Item; }
    catch (e) { if (e instanceof GraphError && e.status === 404) return null; throw e; }
  }

  async exists(key: string): Promise<boolean> {
    return !!(await this.meta(key))?.file;
  }

  /** cTag changes only with the content; eTag also changes with metadata. */
  async eTag(key: string): Promise<string | null> {
    const m = await this.meta(key);
    return m?.file ? (m.cTag ?? m.eTag ?? null) : null;
  }

  where(key: string): string {
    return `OneDrive/Apps/expense-agent/${key}`;
  }
}

/**
 * `npm run graph:login`: the device-code sign-in, run once on the PC. Prints Microsoft's "go to … and enter code …"
 * message and returns the refresh token once the owner has signed in.
 */
export async function deviceLogin(o: { clientId: string; print: (message: string) => void; fetch?: Fetch; sleep?: (ms: number) => Promise<void>; now?: () => number }): Promise<string> {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const start = await f(`${LOGIN}/devicecode`, form({ client_id: o.clientId, scope: GRAPH_SCOPE }));
  const code = (await start.json()) as { device_code?: string; message?: string; expires_in?: number; interval?: number; error_description?: string };
  if (!start.ok || !code.device_code) throw new Error(`device code request failed: ${code.error_description ?? start.status}`);
  o.print(code.message ?? "Sign in with the code shown by Microsoft.");
  let interval = (code.interval ?? 5) * 1000;
  const deadline = now() + (code.expires_in ?? 900) * 1000;
  while (now() < deadline) {
    await sleep(interval);
    const res = await f(`${LOGIN}/token`, form({ client_id: o.clientId, grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: code.device_code }));
    const body = (await res.json()) as LoginAnswer;
    if (res.ok) {
      if (!body.refresh_token) throw new Error("signed in, but no refresh token came back (offline_access missing?)");
      return body.refresh_token;
    }
    if (body.error === "authorization_pending") continue;
    if (body.error === "slow_down") { interval += 5000; continue; }
    throw new Error(`sign-in stopped: ${body.error_description ?? body.error ?? res.status}`);
  }
  throw new Error("sign-in timed out; run graph:login again");
}
