// A folder of private files on the server (never import this from browser code).
//
// On Vercel: Blob storage, <prefix>private/<name> (private blobs). A store that
// refuses private blobs gets <prefix>public/<name>/data-<random> instead: an
// unguessable name, never linked to. Either way the files are only served
// through API routes behind the site password. Locally: data/<dir>/<name>
// (git-ignored).

import fs from "fs";
import path from "path";

export type StoreKind = "vercel-blob-private" | "vercel-blob-public" | "local-file" | "none";

export const onVercel = () => process.env.VERCEL === "1";
/**
 * A Vercel Blob store is connected to the project. Older connections set
 * BLOB_READ_WRITE_TOKEN; newer ones set only BLOB_STORE_ID, and @vercel/blob
 * then signs in with the deployment's OIDC token (VERCEL_OIDC_TOKEN). Either works.
 */
export const blobConfigured = () => !!process.env.BLOB_READ_WRITE_TOKEN?.trim() || !!process.env.BLOB_STORE_ID?.trim();
const hasBlob = blobConfigured;
/** Where this server keeps what it downloads: Vercel Blob on Vercel, data/ locally, nowhere on Vercel without Blob. */
export const storageAvailable = () => (onVercel() ? blobConfigured() : true);
/** The answer of a download route when there is nowhere to keep the download: it then asks nothing of the data source. */
export const NO_STORAGE_MESSAGE =
  "This server has no storage connected, so a download could not be kept: in Vercel, connect a Blob store to the project (Storage tab) and redeploy. Nothing was requested from the data source.";

export interface StoredFile {
  name: string;
  uploadedMs: number;
  size: number;
}

interface BlobEntry extends StoredFile {
  url: string;
  isPrivate: boolean;
}

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,120}$/;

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
      const res = await list({ prefix: this.prefix, limit: 1000, cursor });
      for (const b of res.blobs) {
        const rest = b.pathname.slice(this.prefix.length);
        const priv = /^private\/([^/]+)$/.exec(rest);
        const pub = /^public\/([^/]+)\//.exec(rest);
        const name = priv?.[1] ?? pub?.[1];
        if (name) out.push({ name, uploadedMs: new Date(b.uploadedAt).getTime(), size: b.size, url: b.url, isPrivate: !!priv });
      }
      if (!res.hasMore || !res.cursor) break;
      cursor = res.cursor;
    }
    return out;
  }

  /** Stored files, newest copy of each name. */
  async list(): Promise<StoredFile[]> {
    if (onVercel() && hasBlob()) {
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
    if (onVercel() && hasBlob()) {
      const { put, del } = await import("@vercel/blob");
      const older = (await this.blobs()).filter((b) => b.name === name).map((b) => b.url);
      let kind: StoreKind;
      try {
        await put(`${this.prefix}private/${name}`, body, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType });
        kind = "vercel-blob-private";
      } catch (e) {
        console.warn("Private blob refused, storing with a random public name:", e instanceof Error ? e.message : e);
        await put(`${this.prefix}public/${name}/data`, body, { access: "public", addRandomSuffix: true, contentType });
        kind = "vercel-blob-public";
      }
      // Earlier copies under another name form (the private one was overwritten in place).
      const stale = older.filter((u) => !u.includes(`/${this.prefix}private/`));
      if (stale.length) await del(stale).catch(() => undefined);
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
    if (onVercel() && hasBlob()) {
      const copies = (await this.blobs()).filter((b) => b.name === name).sort((a, b) => b.uploadedMs - a.uploadedMs);
      const blob = copies[0];
      if (!blob) return null;
      if (blob.isPrivate) {
        const { get } = await import("@vercel/blob");
        const r = await get(blob.url, { access: "private", useCache: false });
        if (!r || r.statusCode !== 200) return null;
        return Buffer.from(await new Response(r.stream).arrayBuffer());
      }
      const res = await fetch(blob.url, { cache: "no-store" });
      return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    }
    const file = path.join(this.localDir, name);
    return !onVercel() && fs.existsSync(file) ? fs.readFileSync(file) : null;
  }
}
