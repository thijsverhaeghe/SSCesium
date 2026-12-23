// A folder of private files on the server (never import this from browser code).
//
// On Vercel: Blob storage. The site's private data (EU SST data and reports,
// fragmentation histories) goes to a private store when one is connected with
// the variable prefix PRIVATE_BLOB (see "Deploying on Vercel" in the README):
// <prefix>private/<name>. Without one it goes to the project's default store:
// as a private blob if that store is private, else (a public store) under an
// unguessable name, <prefix>public/<name>/<random>, never linked to. Either way
// the files are only served through API routes behind the site password.
// Locally: data/<dir>/<name> (git-ignored).

import crypto from "crypto";
import fs from "fs";
import path from "path";

export type StoreKind = "vercel-blob-private" | "vercel-blob-public" | "local-file" | "none";

export const onVercel = () => process.env.VERCEL === "1";
const env = (k: string) => process.env[k]?.trim() || undefined;

/**
 * The project's default Blob store (the catalogue's; public on this site). Older
 * connections set BLOB_READ_WRITE_TOKEN; newer ones only BLOB_STORE_ID, and
 * @vercel/blob then signs in with the deployment's OIDC token. Either works.
 */
export const blobConfigured = () => !!(env("BLOB_READ_WRITE_TOKEN") || env("BLOB_STORE_ID"));
/** A separate private store, connected with the environment variable prefix PRIVATE_BLOB. */
export const privateStoreConnected = () => !!(env("PRIVATE_BLOB_READ_WRITE_TOKEN") || env("PRIVATE_BLOB_STORE_ID"));
/** Somewhere to keep private data on Vercel: the private store, else the default store. */
export const privateBlobConfigured = () => privateStoreConnected() || blobConfigured();
/** Where this server keeps what it downloads: Vercel Blob on Vercel, data/ locally, nowhere on Vercel without Blob. */
export const storageAvailable = () => (onVercel() ? privateBlobConfigured() : true);

export type BlobAuth = { token?: string; storeId?: string };
/**
 * Credentials for the default store. An explicit token always wins in @vercel/blob,
 * so another store's BLOB_STORE_ID can never send these calls elsewhere.
 */
export function publicBlobAuth(): BlobAuth {
  const token = env("BLOB_READ_WRITE_TOKEN");
  return token ? { token } : {};
}
/** Credentials for the site's private data: the private store if connected, else the default store. */
export function privateBlobAuth(): BlobAuth {
  const token = env("PRIVATE_BLOB_READ_WRITE_TOKEN");
  if (token) return { token };
  const storeId = env("PRIVATE_BLOB_STORE_ID");
  if (storeId) return { storeId };
  return publicBlobAuth();
}

/** The answer of a download route when there is nowhere to keep the download: it then asks nothing of the data source. */
export const NO_STORAGE_MESSAGE =
  "This server has no storage connected, so a download could not be kept: in Vercel, connect a Blob store to the project (Storage tab) and redeploy. Nothing was requested from the data source.";

/** An unguessable last path segment for a file in a public store. */
export const randomSegment = () => crypto.randomBytes(16).toString("hex");

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,120}$/;

/**
 * The name of a file stored as public/<name>/<random> in a public store. Copies stored
 * before this site chose its own random segment carry Vercel's random suffix, which can
 * sit inside the name ("x.json-<suffix>.gz/data"): it is taken out.
 */
export function publicFileName(rest: string): string | null {
  const m = /^public\/(.+)\/[^/]+$/.exec(rest);
  if (!m) return null;
  const name = m[1].replace(/-[A-Za-z0-9]{20,40}(?=(?:\.[A-Za-z0-9]+)*$)/, "");
  return SAFE_NAME.test(name) ? name : null;
}

/** Long random runs in a pathname replaced, for the logs. */
export const maskPathname = (p: string) => p.replace(/[A-Za-z0-9]{16,}/g, "<random>");

export interface StoredFile {
  name: string;
  uploadedMs: number;
  size: number;
}

interface BlobEntry extends StoredFile {
  url: string;
  isPrivate: boolean;
}

export class PrivateFolder {
  constructor(
    private readonly prefix: string,
    private readonly dir: string
  ) {}

  private get localDir() {
    return path.join(process.cwd(), "data", this.dir);
  }

  private async blobs(): Promise<BlobEntry[]> {
    const { list } = await import("@vercel/blob");
    const out: BlobEntry[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await list({ prefix: this.prefix, limit: 1000, cursor, ...privateBlobAuth() });
      for (const b of res.blobs) {
        const rest = b.pathname.slice(this.prefix.length);
        const priv = /^private\/([^/]+)$/.exec(rest)?.[1];
        const name = priv && SAFE_NAME.test(priv) ? priv : publicFileName(rest);
        if (name) out.push({ name, uploadedMs: new Date(b.uploadedAt).getTime(), size: b.size, url: b.url, isPrivate: !!priv });
      }
      if (!res.hasMore || !res.cursor) break;
      cursor = res.cursor;
    }
    return out;
  }

  /** The pathnames in this folder, random parts masked (for the logs, when a file cannot be found). */
  async pathnamesForLog(max = 20): Promise<string[]> {
    if (!(onVercel() && privateBlobConfigured())) return [];
    const { list } = await import("@vercel/blob");
    const res = await list({ prefix: this.prefix, limit: max, ...privateBlobAuth() });
    return res.blobs.map((b) => maskPathname(b.pathname));
  }

  /** Stored files, newest copy of each name. */
  async list(): Promise<StoredFile[]> {
    if (onVercel() && privateBlobConfigured()) {
      const newest = new Map<string, BlobEntry>();
      for (const b of await this.blobs()) {
        const n = newest.get(b.name);
        if (!n || b.uploadedMs > n.uploadedMs) newest.set(b.name, b);
      }
      return Array.from(newest.values()).map(({ name, uploadedMs, size }) => ({ name, uploadedMs, size }));
    }
    if (!onVercel() && fs.existsSync(this.localDir)) {
      return fs
        .readdirSync(this.localDir)
        .filter((f) => SAFE_NAME.test(f))
        .map((f) => {
          const st = fs.statSync(path.join(this.localDir, f));
          return { name: f, uploadedMs: st.mtimeMs, size: st.size };
        });
    }
    return [];
  }

  /** Stores a file (replacing an earlier one of the same name). */
  async put(name: string, body: Buffer, contentType: string): Promise<StoreKind> {
    if (!SAFE_NAME.test(name)) throw new Error("Invalid file name");
    if (onVercel() && privateBlobConfigured()) {
      const { put, del } = await import("@vercel/blob");
      const auth = privateBlobAuth();
      const older = (await this.blobs()).filter((b) => b.name === name);
      let kind: StoreKind;
      try {
        await put(`${this.prefix}private/${name}`, body, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType, ...auth });
        kind = "vercel-blob-private";
      } catch (e) {
        // A connected private store must take it: never fall back to public there.
        if (privateStoreConnected()) throw e;
        console.warn("Private blob refused, storing under a random public name:", e instanceof Error ? e.message : e);
        // Our own random segment (not Vercel's suffix): the pathname is exactly the one read back.
        await put(`${this.prefix}public/${name}/${randomSegment()}`, body, { access: "public", addRandomSuffix: false, contentType, ...auth });
        kind = "vercel-blob-public";
      }
      // Earlier public copies (a private one was overwritten in place).
      const stale = older.filter((b) => !b.isPrivate).map((b) => b.url);
      if (stale.length) await del(stale, auth).catch(() => undefined);
      return kind;
    }
    if (!onVercel()) {
      fs.mkdirSync(this.localDir, { recursive: true });
      fs.writeFileSync(path.join(this.localDir, name), body);
      return "local-file";
    }
    return "none";
  }

  /** A stored file, or null. */
  async get(name: string): Promise<Buffer | null> {
    if (!SAFE_NAME.test(name)) return null;
    if (onVercel() && privateBlobConfigured()) {
      const { get } = await import("@vercel/blob");
      const auth = privateBlobAuth();
      if (privateStoreConnected()) {
        // By pathname: consistent right after a write, no listing needed.
        const r = await get(`${this.prefix}private/${name}`, { access: "private", useCache: false, ...auth });
        return r && r.statusCode === 200 ? Buffer.from(await new Response(r.stream).arrayBuffer()) : null;
      }
      const copies = (await this.blobs()).filter((b) => b.name === name).sort((a, b) => b.uploadedMs - a.uploadedMs);
      const blob = copies[0];
      if (!blob) return null;
      if (blob.isPrivate) {
        const r = await get(blob.url, { access: "private", useCache: false, ...auth });
        if (!r || r.statusCode !== 200) return null;
        return Buffer.from(await new Response(r.stream).arrayBuffer());
      }
      const res = await fetch(blob.url, { cache: "no-store" });
      if (!res.ok) throw new Error(`The stored file ${name} could not be read (HTTP ${res.status})`);
      return Buffer.from(await res.arrayBuffer());
    }
    const file = path.join(this.localDir, name);
    return !onVercel() && fs.existsSync(file) ? fs.readFileSync(file) : null;
  }
}
