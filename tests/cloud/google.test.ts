import { describe, expect, it } from "vitest";
import {
  FakeTasks, GcsStore, GoogleError, MemorySecrets, cloudTasks, metadataAuth, oidcVerifier, secretManager,
  type Fetch, type IdTokenChecker,
} from "../../src/cloud/google.js";

const AUTH = async () => "test-access";
const enc = new TextEncoder();
const dec = new TextDecoder();

type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown };

/** Records calls and answers from a route function; nothing reaches the network. */
function fakeFetch(route: (c: Call) => Response | Promise<Response>): { fetch: Fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: Fetch = async (url, init = {}) => {
    const c: Call = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body };
    calls.push(c);
    return route(c);
  };
  return { fetch, calls };
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

/** A tiny GCS JSON API over a Map: media read, upload, list with paging, rewrite, metadata. */
function fakeGcs(pageSize = 1000) {
  const objects = new Map<string, Uint8Array>();
  const md5 = (b: Uint8Array) => `md5-${b.length}-${b.reduce((a, x) => (a * 31 + x) % 1_000_003, 7)}`;
  const f = fakeFetch(async (c) => {
    const u = new URL(c.url);
    if (c.headers.authorization !== "Bearer test-access") return new Response("", { status: 401 });
    const m = /^\/storage\/v1\/b\/([^/]+)\/o(?:\/([^/]+))?(?:\/rewriteTo\/b\/[^/]+\/o\/([^/]+))?$/.exec(u.pathname);
    if (u.pathname.startsWith("/upload/storage/v1/b/bkt/o") && c.method === "POST") {
      objects.set(u.searchParams.get("name")!, new Uint8Array(c.body as Uint8Array));
      return json({});
    }
    if (!m || m[1] !== "bkt") return new Response("", { status: 400 });
    const name = m[2] ? decodeURIComponent(m[2]) : undefined;
    if (m[3] && c.method === "POST") {
      const src = objects.get(name!);
      if (!src) return json({}, 404);
      // Done in two rounds to exercise the loop.
      if (!u.searchParams.get("rewriteToken")) return json({ done: false, rewriteToken: "r1" });
      objects.set(decodeURIComponent(m[3]), src);
      return json({ done: true });
    }
    if (name) {
      const b = objects.get(name);
      if (!b) return json({ error: "nope" }, 404);
      return u.searchParams.get("alt") === "media" ? new Response(b) : json({ name, md5Hash: md5(b) });
    }
    const prefix = u.searchParams.get("prefix") ?? "";
    const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = Number(u.searchParams.get("pageToken") ?? 0);
    const items = all.slice(start, start + pageSize).map((n) => ({ name: n }));
    return json({ items, ...(start + pageSize < all.length ? { nextPageToken: String(start + pageSize) } : {}) });
  });
  return { objects, ...f };
}

describe("metadataAuth", () => {
  it("asks the metadata server with its header and caches until a minute before expiry", async () => {
    let t = 0;
    const f = fakeFetch(() => json({ access_token: "a1", expires_in: 3600 }));
    const auth = metadataAuth(f.fetch, () => t);
    expect(await auth()).toBe("a1");
    expect(f.calls[0]!.headers["Metadata-Flavor"]).toBe("Google");
    t = 3539_000;
    await auth();
    expect(f.calls).toHaveLength(1);
    t = 3541_000;
    await auth();
    expect(f.calls).toHaveLength(2);
  });

  it("fails loudly when the server says no", async () => {
    const f = fakeFetch(() => new Response("down", { status: 503 }));
    await expect(metadataAuth(f.fetch)()).rejects.toThrow(/503/);
  });
});

describe("GcsStore", () => {
  it("writes, reads, copies, lists and stats under its prefix", async () => {
    const gcs = fakeGcs();
    const store = new GcsStore({ bucket: "bkt", prefix: "data", auth: AUTH, fetch: gcs.fetch });
    await store.write("exports/2026-11/a b.xlsx", enc.encode("one"));
    await store.write("exports/2026-12/c.xlsx", enc.encode("two"));
    gcs.objects.set("data/exports/", new Uint8Array());
    gcs.objects.set("other/x.xlsx", enc.encode("not ours"));
    expect([...gcs.objects.keys()]).toContain("data/exports/2026-11/a b.xlsx");
    expect(dec.decode(await store.read("exports/2026-11/a b.xlsx"))).toBe("one");
    await store.copy("exports/2026-11/a b.xlsx", "backups/a.xlsx");
    expect(dec.decode(await store.read("backups/a.xlsx"))).toBe("one");
    expect(await store.list("exports")).toEqual(["exports/2026-11/a b.xlsx", "exports/2026-12/c.xlsx"]);
    expect(await store.list()).toEqual(["backups/a.xlsx", "exports/2026-11/a b.xlsx", "exports/2026-12/c.xlsx"]);
    expect(await store.exists("backups/a.xlsx")).toBe(true);
    expect(await store.exists("missing.xlsx")).toBe(false);
    expect(store.where("x.xlsx")).toBe("gs://bkt/data/x.xlsx");
  });

  it("changes the eTag with the content and gives null for a missing key", async () => {
    const gcs = fakeGcs();
    const store = new GcsStore({ bucket: "bkt", auth: AUTH, fetch: gcs.fetch });
    await store.write("k.xlsx", enc.encode("v1"));
    const first = await store.eTag("k.xlsx");
    await store.write("k.xlsx", enc.encode("v2 longer"));
    expect(await store.eTag("k.xlsx")).not.toBe(first);
    expect(await store.eTag("none.xlsx")).toBeNull();
  });

  it("follows list pages", async () => {
    const gcs = fakeGcs(2);
    const store = new GcsStore({ bucket: "bkt", auth: AUTH, fetch: gcs.fetch });
    for (const n of ["a", "b", "c", "d", "e"]) await store.write(`f/${n}`, enc.encode(n));
    expect(await store.list("f")).toEqual(["f/a", "f/b", "f/c", "f/d", "f/e"]);
  });

  it("reports a missing file as ENOENT and refuses keys that climb out", async () => {
    const store = new GcsStore({ bucket: "bkt", auth: AUTH, fetch: fakeGcs().fetch });
    await expect(store.read("nope.xlsx")).rejects.toMatchObject({ code: "ENOENT", status: 404 });
    await expect(store.read("../x")).rejects.toThrow(/bad store key/);
  });

  it("does not swallow errors other than 404 in exists", async () => {
    const f = fakeFetch(() => new Response("", { status: 403 }));
    const store = new GcsStore({ bucket: "bkt", auth: AUTH, fetch: f.fetch });
    await expect(store.exists("k")).rejects.toBeInstanceOf(GoogleError);
  });
});

describe("cloudTasks", () => {
  it("queues a POST to /tasks/<kind> with the JSON body and an OIDC token for the invoker", async () => {
    const f = fakeFetch(() => json({ name: "t1" }));
    const q = cloudTasks({ project: "p", location: "europe-west1", queue: "months", serviceUrl: "https://svc.example/", invoker: "inv@p.iam.example", auth: AUTH, fetch: f.fetch });
    await q.enqueue({ kind: "month", month: "2026-12", chatId: 42 });
    const c = f.calls[0]!;
    expect(c.url).toBe("https://cloudtasks.googleapis.com/v2/projects/p/locations/europe-west1/queues/months/tasks");
    expect(c.method).toBe("POST");
    expect(c.headers.authorization).toBe("Bearer test-access");
    const { task } = JSON.parse(c.body as string);
    expect(task.dispatchDeadline).toBe("900s");
    expect(task.httpRequest.url).toBe("https://svc.example/tasks/month");
    expect(task.httpRequest.oidcToken).toEqual({ serviceAccountEmail: "inv@p.iam.example", audience: "https://svc.example" });
    expect(JSON.parse(Buffer.from(task.httpRequest.body, "base64").toString())).toEqual({ month: "2026-12", chatId: 42 });
  });

  it("throws when the queue refuses, and the fake just records", async () => {
    const f = fakeFetch(() => new Response("", { status: 403 }));
    const q = cloudTasks({ project: "p", location: "l", queue: "q", serviceUrl: "https://s", invoker: "i", auth: AUTH, fetch: f.fetch });
    await expect(q.enqueue({ kind: "remind" })).rejects.toThrow(/403/);
    const fake = new FakeTasks();
    await fake.enqueue({ kind: "approve", month: "2026-11", chatId: 1 });
    expect(fake.queued).toEqual([{ kind: "approve", month: "2026-11", chatId: 1 }]);
  });
});

describe("secretManager", () => {
  it("reads the newest version pinned by its metadata, adds one and destroys by full version name", async () => {
    const f = fakeFetch((c) => {
      if (c.url.endsWith("/secrets/graph/versions/latest")) return json({ name: "projects/p/secrets/graph/versions/3", createTime: "2026-12-01T10:00:00Z" });
      if (c.url.endsWith("/versions/3:access")) return json({ payload: { data: Buffer.from("old value").toString("base64") } });
      if (c.url.endsWith(":addVersion")) return json({ name: "projects/p/secrets/graph/versions/4" });
      if (c.url.endsWith(":destroy")) return json({});
      return new Response("", { status: 400 });
    });
    const sm = secretManager({ project: "p", auth: AUTH, fetch: f.fetch });
    expect(await sm.latest("graph")).toEqual({ value: "old value", version: "projects/p/secrets/graph/versions/3", created: new Date("2026-12-01T10:00:00Z") });
    expect(await sm.add("graph", "new value")).toBe("projects/p/secrets/graph/versions/4");
    expect(JSON.parse(f.calls[2]!.body as string).payload.data).toBe(Buffer.from("new value").toString("base64"));
    await sm.destroy("projects/p/secrets/graph/versions/3");
    expect(f.calls[3]!.url).toBe("https://secretmanager.googleapis.com/v1/projects/p/secrets/graph/versions/3:destroy");
    await expect(sm.destroy("projects/p/secrets/graph/versions/latest")).rejects.toThrow(/bad version name/);
  });

  it("MemorySecrets: newest live version wins after a destroy, and only live ones count", async () => {
    const sm = new MemorySecrets("p");
    const v1 = await sm.add("graph", "one");
    const v2 = await sm.add("graph", "two");
    expect((await sm.latest("graph")).value).toBe("two");
    await sm.destroy(v2);
    expect(await sm.latest("graph")).toMatchObject({ value: "one", version: v1 });
    expect(sm.live("graph")).toBe(1);
    await sm.destroy(v1);
    await expect(sm.latest("graph")).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("oidcVerifier (spec v6 D6)", () => {
  const INVOKER = "tasks@p.iam.example";
  const checker = (payload: Record<string, unknown> | Error, seen: string[] = []): IdTokenChecker => ({
    verifyIdToken: async ({ audience }) => {
      seen.push(audience);
      if (payload instanceof Error) throw payload;
      return { getPayload: () => payload };
    },
  });
  const good = { iss: "https://accounts.google.com", email: INVOKER, email_verified: true };

  it("accepts our invoker and passes the audience without a trailing slash", async () => {
    const seen: string[] = [];
    const verify = oidcVerifier({ audience: "https://svc.example/", invoker: INVOKER, checker: checker(good, seen) });
    expect(await verify("t")).toBe(true);
    expect(seen).toEqual(["https://svc.example"]);
  });

  it.each([
    ["another account", { ...good, email: "other@p.iam.example" }],
    ["an unverified email", { ...good, email_verified: false }],
    ["a foreign issuer", { ...good, iss: "https://issuer.example" }],
    ["no payload", undefined],
  ])("refuses %s", async (_, payload) => {
    const c: IdTokenChecker = { verifyIdToken: async () => ({ getPayload: () => payload as never }) };
    expect(await oidcVerifier({ audience: "a", invoker: INVOKER, checker: c })("t")).toBe(false);
  });

  it("refuses when the library rejects the signature or audience", async () => {
    const verify = oidcVerifier({ audience: "a", invoker: INVOKER, checker: checker(new Error("Wrong recipient")) });
    expect(await verify("t")).toBe(false);
  });
});
