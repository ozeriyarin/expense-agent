import { describe, expect, it } from "vitest";
import { MemorySecrets, type Fetch } from "../../src/cloud/google.js";
import { GRAPH_SCOPE, GraphError, GraphStore, deviceLogin, graphAuth, type GraphAuth } from "../../src/cloud/graph.js";

const enc = new TextEncoder();
const dec = new TextDecoder();
const DAY = 86_400_000;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const formOf = (init?: RequestInit) => Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));

/** Microsoft's token endpoint: every refresh returns a new refresh value r<n>; `refuse` makes it say invalid_grant. */
function fakeLogin() {
  const state = { n: 0, refuse: false, seen: [] as Record<string, string>[] };
  const fetch: Fetch = async (url, init) => {
    expect(url).toBe("https://login.microsoftonline.com/consumers/oauth2/v2.0/token");
    const f = formOf(init);
    state.seen.push(f);
    if (state.refuse) return json({ error: "invalid_grant", error_description: "expired" }, 400);
    state.n++;
    return json({ access_token: `a${state.n}`, expires_in: 3600, refresh_token: `r${state.n}` });
  };
  return { state, fetch };
}

async function setup(createdDaysAgo: number, now = { t: 100 * DAY }) {
  const secrets = new MemorySecrets("p", () => now.t - createdDaysAgo * DAY);
  await secrets.add("graph-refresh", "r0");
  const login = fakeLogin();
  const alerts: string[] = [];
  const auth = graphAuth({ clientId: "cid", secrets, secretName: "graph-refresh", fetch: login.fetch, now: () => now.t, onFailure: async (m) => { alerts.push(m); } });
  return { secrets, login, alerts, auth, now };
}

describe("graphAuth (D7, amended 2026-12-06: weekly save, destroy the old version)", () => {
  it("refreshes with the stored value, the app-folder scope and the consumers tenant, and caches the access", async () => {
    const { auth, login } = await setup(1);
    expect(await auth.access()).toBe("a1");
    expect(login.state.seen[0]).toEqual({ client_id: "cid", grant_type: "refresh_token", refresh_token: "r0", scope: GRAPH_SCOPE });
    expect(await auth.access()).toBe("a1");
    expect(login.state.n).toBe(1);
  });

  it("keeps a new refresh value in memory only while the stored one is younger than a week", async () => {
    const { auth, login, secrets, now } = await setup(2);
    await auth.access();
    now.t += 3600_000;
    await auth.access();
    expect(login.state.seen[1]!.refresh_token).toBe("r1");
    expect(secrets.live("graph-refresh")).toBe(1);
    expect((await secrets.latest("graph-refresh")).value).toBe("r0");
  });

  it("saves the newest as a new version and destroys the old one once the stored one is a week old", async () => {
    const { auth, secrets, now } = await setup(8);
    await auth.access();
    expect((await secrets.latest("graph-refresh")).value).toBe("r1");
    expect(secrets.live("graph-refresh")).toBe(1);
    // The fresh version is young, so the next refresh does not save again.
    now.t += 3600_000;
    await auth.access();
    expect((await secrets.latest("graph-refresh")).value).toBe("r1");
    expect(secrets.versions.get("graph-refresh")).toHaveLength(2);
  });

  it("keeps working when saving the new version fails", async () => {
    const { auth, secrets, now, login } = await setup(8);
    secrets.add = async () => { throw new Error("quota"); };
    expect(await auth.access()).toBe("a1");
    now.t += 3600_000;
    await auth.access();
    expect(login.state.seen[1]!.refresh_token).toBe("r1");
    expect((await secrets.latest("graph-refresh")).value).toBe("r0");
  });

  it("alerts once per failure streak and throws GRAPH_AUTH", async () => {
    const { auth, login, alerts } = await setup(1);
    login.state.refuse = true;
    await expect(auth.access()).rejects.toMatchObject({ code: "GRAPH_AUTH" });
    await expect(auth.access()).rejects.toMatchObject({ code: "GRAPH_AUTH" });
    expect(alerts).toEqual(["expired"]);
  });

  it("runs one refresh for parallel callers", async () => {
    const { auth, login } = await setup(1);
    expect(await Promise.all([auth.access(), auth.access(), auth.access()])).toEqual(["a1", "a1", "a1"]);
    expect(login.state.n).toBe(1);
  });
});

/** The app folder as a map of paths; `locked` answers 423 on write; `expireOnce` answers one 401. */
function fakeDrive() {
  const files = new Map<string, Uint8Array>();
  const state = { locked: new Set<string>(), expireOnce: false, pageSize: 100, calls: [] as string[] };
  const ROOT = "https://graph.microsoft.com/v1.0/me/drive/special/approot";
  const fetch: Fetch = async (url, init = {}) => {
    state.calls.push(`${init.method ?? "GET"} ${url}`);
    if (state.expireOnce) { state.expireOnce = false; return new Response("", { status: 401 }); }
    const u = new URL(url);
    const full = decodeURIComponent(u.origin + u.pathname);
    const children = (folder: string) => {
      const pre = folder ? `${folder}/` : "";
      const names = new Map<string, boolean>();
      for (const k of files.keys()) if (k.startsWith(pre)) { const rest = k.slice(pre.length); const [head, ...tail] = rest.split("/"); names.set(head!, tail.length > 0); }
      return [...names].sort().map(([name, isFolder]) => (isFolder ? { name, folder: {} } : { name, file: {} }));
    };
    const page = (items: unknown[]) => {
      const skip = Number(u.searchParams.get("skip") ?? 0);
      const next = skip + state.pageSize < items.length ? `${url.split("&skip=")[0]}&skip=${skip + state.pageSize}` : undefined;
      return json({ value: items.slice(skip, skip + state.pageSize), ...(next ? { "@odata.nextLink": next } : {}) });
    };
    if (full === `${ROOT}/children`) return page(children(""));
    const m = /^.*\/approot:\/(.+):(\/content|\/children)?$/.exec(full);
    if (!m) return new Response("", { status: 400 });
    const [, path, tail] = m;
    if (tail === "/children") return files.has(path!) || !children(path!).length ? json({}, 404) : page(children(path!));
    if (tail === "/content" && init.method === "PUT") {
      if (state.locked.has(path!)) return json({ error: { code: "resourceLocked" } }, 423);
      files.set(path!, new Uint8Array(init.body as Uint8Array));
      return json({ name: path });
    }
    const b = files.get(path!);
    if (!b) return json({ error: { code: "itemNotFound" } }, 404);
    if (tail === "/content") return new Response(b);
    return json({ name: path, file: {}, cTag: `c-${b.length}-${b[0] ?? 0}`, eTag: "e" });
  };
  return { files, state, fetch };
}

function fakeAuth(): GraphAuth & { invalidated: number } {
  let n = 0;
  return { invalidated: 0, async access() { return `a${n}`; }, invalidate() { this.invalidated++; n++; } };
}

describe("GraphStore", () => {
  it("writes, reads, copies and lists keys with Hebrew names and sub-folders", async () => {
    const drive = fakeDrive();
    const written: string[] = [];
    const store = new GraphStore({ auth: fakeAuth(), fetch: drive.fetch, afterWrite: async (k) => { written.push(k); } });
    await store.write("ספר 2026.xlsx", enc.encode("book"));
    await store.copy("ספר 2026.xlsx", "backups/ספר-גיבוי.xlsx");
    expect(dec.decode(await store.read("backups/ספר-גיבוי.xlsx"))).toBe("book");
    expect(await store.list()).toEqual(["backups/ספר-גיבוי.xlsx", "ספר 2026.xlsx"]);
    expect(await store.list("backups")).toEqual(["backups/ספר-גיבוי.xlsx"]);
    expect(await store.list("missing")).toEqual([]);
    expect(written).toEqual(["ספר 2026.xlsx", "backups/ספר-גיבוי.xlsx"]);
    expect(store.where("x.xlsx")).toBe("OneDrive/Apps/expense-agent/x.xlsx");
  });

  it("follows list pages", async () => {
    const drive = fakeDrive();
    drive.state.pageSize = 2;
    const store = new GraphStore({ auth: fakeAuth(), fetch: drive.fetch });
    for (const n of ["a", "b", "c", "d", "e"]) drive.files.set(`f/${n}`, enc.encode(n));
    expect(await store.list("f")).toEqual(["f/a", "f/b", "f/c", "f/d", "f/e"]);
  });

  it("maps 423 Locked to EBUSY (the bot says close it in Excel) and 404 to ENOENT", async () => {
    const drive = fakeDrive();
    drive.state.locked.add("book.xlsx");
    const store = new GraphStore({ auth: fakeAuth(), fetch: drive.fetch });
    await expect(store.write("book.xlsx", enc.encode("x"))).rejects.toMatchObject({ code: "EBUSY", status: 423 });
    await expect(store.read("none.xlsx")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(store.read("../x")).rejects.toThrow(/bad store key/);
  });

  it("gives an eTag that follows the content, null and false for a missing file", async () => {
    const drive = fakeDrive();
    const store = new GraphStore({ auth: fakeAuth(), fetch: drive.fetch });
    await store.write("k.xlsx", enc.encode("one"));
    const first = await store.eTag("k.xlsx");
    await store.write("k.xlsx", enc.encode("three"));
    expect(await store.eTag("k.xlsx")).not.toBe(first);
    expect(await store.eTag("none.xlsx")).toBeNull();
    expect(await store.exists("k.xlsx")).toBe(true);
    expect(await store.exists("none.xlsx")).toBe(false);
  });

  it("refreshes once after a 401 and retries", async () => {
    const drive = fakeDrive();
    drive.files.set("k.xlsx", enc.encode("v"));
    const auth = fakeAuth();
    const store = new GraphStore({ auth, fetch: drive.fetch });
    drive.state.expireOnce = true;
    expect(dec.decode(await store.read("k.xlsx"))).toBe("v");
    expect(auth.invalidated).toBe(1);
  });

  it("a failing alert does not fail the write", async () => {
    const drive = fakeDrive();
    const store = new GraphStore({ auth: fakeAuth(), fetch: drive.fetch, afterWrite: async () => { throw new Error("telegram down"); } });
    await store.write("k.xlsx", enc.encode("v"));
    expect(drive.files.has("k.xlsx")).toBe(true);
  });

  it("errors are GraphError", async () => {
    const drive = fakeDrive();
    const store = new GraphStore({ auth: fakeAuth(), fetch: drive.fetch });
    await expect(store.read("nope")).rejects.toBeInstanceOf(GraphError);
  });
});

describe("GraphStore.appFolder", () => {
  it("opens the app folder with the access token, which makes Microsoft create it", async () => {
    const seen: { url: string; auth?: string }[] = [];
    const fetch: Fetch = async (url, init) => {
      seen.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.authorization });
      return json({ name: "expense-agent", webUrl: "https://onedrive.example/apps/expense-agent", folder: {} });
    };
    const auth: GraphAuth = { access: async () => "tok", invalidate: () => {} };
    expect(await new GraphStore({ auth, fetch }).appFolder()).toMatchObject({ name: "expense-agent" });
    expect(seen).toEqual([{ url: "https://graph.microsoft.com/v1.0/me/drive/special/approot", auth: "Bearer tok" }]);
  });
});

describe("deviceLogin", () => {
  function fakeDevice(answers: Response[]) {
    const seen: { url: string; form: Record<string, string> }[] = [];
    const fetch: Fetch = async (url, init) => {
      seen.push({ url, form: formOf(init) });
      if (url.endsWith("/devicecode")) return json({ device_code: "dc", user_code: "UC", message: "Go and enter UC", interval: 1, expires_in: 60 });
      return answers.shift()!;
    };
    return { seen, fetch };
  }

  it("prints Microsoft's message, waits through pending and slow_down, and returns the refresh value", async () => {
    const f = fakeDevice([json({ error: "authorization_pending" }, 400), json({ error: "slow_down" }, 400), json({ access_token: "a", refresh_token: "rt" })]);
    const printed: string[] = [];
    const waits: number[] = [];
    let t = 0;
    const out = await deviceLogin({ clientId: "cid", print: (m) => printed.push(m), fetch: f.fetch, sleep: async (ms) => { waits.push(ms); t += ms; }, now: () => t });
    expect(out).toBe("rt");
    expect(printed).toEqual(["Go and enter UC"]);
    expect(waits).toEqual([1000, 1000, 6000]);
    expect(f.seen[0]!.form).toEqual({ client_id: "cid", scope: GRAPH_SCOPE });
    expect(f.seen[1]!.form).toEqual({ client_id: "cid", grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: "dc" });
  });

  it("stops on a declined sign-in and on timeout", async () => {
    const declined = fakeDevice([json({ error: "authorization_declined", error_description: "no" }, 400)]);
    await expect(deviceLogin({ clientId: "c", print: () => {}, fetch: declined.fetch, sleep: async () => {} })).rejects.toThrow(/sign-in stopped: no/);
    let t = 0;
    const pending = fakeDevice(Array.from({ length: 100 }, () => json({ error: "authorization_pending" }, 400)));
    await expect(deviceLogin({ clientId: "c", print: () => {}, fetch: pending.fetch, sleep: async (ms) => { t += ms; }, now: () => t })).rejects.toThrow(/timed out/);
  });
});
