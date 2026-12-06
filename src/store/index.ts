import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

/**
 * Where files live (spec v6-deploy D1): a local folder on the PC, a GCS bucket or the OneDrive app folder in the cloud.
 * Keys are relative, `/`-separated paths such as `2026-11/card.xlsx`; a key never leaves its store.
 */
export interface Store {
  read(key: string): Promise<Uint8Array>;
  write(key: string, bytes: Uint8Array): Promise<void>;
  /** Every key under `prefix` (recursive), sorted. */
  list(prefix?: string): Promise<string[]>;
  copy(from: string, to: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Changes whenever the content changes; null when the key is missing. */
  eTag(key: string): Promise<string | null>;
  /** Human-readable location for logs and messages. */
  where(key: string): string;
}

/** Rejects keys that are empty, absolute or climb out of the store. */
export function checkKey(key: string): string {
  const parts = key.split("/");
  if (!key || key.startsWith("/") || /^[a-z]:/i.test(key) || key.includes("\\") || parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new Error(`bad store key: ${JSON.stringify(key)}`);
  }
  return key;
}

const md5 = (bytes: Uint8Array) => createHash("md5").update(bytes).digest("hex");

/** A folder on disk; errors keep their `code` (EBUSY when Excel holds the file open). */
export class LocalStore implements Store {
  readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    const p = resolve(this.root, ...checkKey(key).split("/"));
    if (!p.startsWith(this.root + sep)) throw new Error(`bad store key: ${JSON.stringify(key)}`);
    return p;
  }

  async read(key: string): Promise<Uint8Array> {
    return readFile(this.path(key));
  }

  async write(key: string, bytes: Uint8Array): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, bytes);
  }

  async list(prefix = ""): Promise<string[]> {
    const start = prefix ? this.path(prefix.replace(/\/$/, "")) : this.root;
    const walk = async (dir: string, rel: string): Promise<string[]> => {
      let names: string[];
      try { names = await readdir(dir); } catch (error) { if ((error as { code?: string }).code === "ENOENT" || (error as { code?: string }).code === "ENOTDIR") return []; throw error; }
      const out: string[] = [];
      for (const name of names) {
        const key = rel ? `${rel}/${name}` : name;
        if ((await stat(join(dir, name))).isDirectory()) out.push(...(await walk(join(dir, name), key)));
        else out.push(key);
      }
      return out;
    };
    return (await walk(start, prefix.replace(/\/$/, ""))).sort();
  }

  async copy(from: string, to: string): Promise<void> {
    const target = this.path(to);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(this.path(from), target);
  }

  async exists(key: string): Promise<boolean> {
    try { return (await stat(this.path(key))).isFile(); } catch { return false; }
  }

  async eTag(key: string): Promise<string | null> {
    return (await this.exists(key)) ? md5(await this.read(key)) : null;
  }

  where(key: string): string {
    return this.path(key);
  }
}

/** In memory, for tests. */
export class MemoryStore implements Store {
  readonly files = new Map<string, Uint8Array>();

  async read(key: string): Promise<Uint8Array> {
    const bytes = this.files.get(checkKey(key));
    if (!bytes) throw Object.assign(new Error(`not found: ${key}`), { code: "ENOENT" });
    return bytes;
  }

  async write(key: string, bytes: Uint8Array): Promise<void> {
    this.files.set(checkKey(key), new Uint8Array(bytes));
  }

  async list(prefix = ""): Promise<string[]> {
    const p = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
    return [...this.files.keys()].filter((k) => k.startsWith(p)).sort();
  }

  async copy(from: string, to: string): Promise<void> {
    await this.write(to, await this.read(from));
  }

  async exists(key: string): Promise<boolean> {
    return this.files.has(checkKey(key));
  }

  async eTag(key: string): Promise<string | null> {
    const bytes = this.files.get(checkKey(key));
    return bytes ? md5(bytes) : null;
  }

  where(key: string): string {
    return `memory:${key}`;
  }
}

/** The same store seen from a sub-folder: `scoped(books, "backups")` writes under `backups/`. */
export function scoped(store: Store, prefix: string): Store {
  const base = checkKey(prefix.replace(/\/$/, ""));
  const full = (key: string) => `${base}/${checkKey(key)}`;
  return {
    read: async (key) => store.read(full(key)),
    write: async (key, bytes) => store.write(full(key), bytes),
    list: async (p = "") => (await store.list(p ? full(p) : base)).map((k) => k.slice(base.length + 1)),
    copy: async (from, to) => store.copy(full(from), full(to)),
    exists: async (key) => store.exists(full(key)),
    eTag: async (key) => store.eTag(full(key)),
    where: (key) => store.where(full(key)),
  };
}

/** A store for one file's folder plus that file's key: `C:/x/book.xlsx` becomes LocalStore("C:/x") and "book.xlsx". */
export function localFile(path: string): { store: LocalStore; key: string } {
  const abs = resolve(path);
  return { store: new LocalStore(dirname(abs)), key: abs.slice(dirname(abs).length + 1) };
}
