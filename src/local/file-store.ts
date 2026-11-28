import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

interface StoredMetadata {
  key: string;
  contentType?: string;
}

function objectPath(root: string, key: string): string {
  if (!key || key.includes("\0") || path.isAbsolute(key)) {
    throw new Error("Invalid local image key");
  }
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, key);
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error("Local image key escapes its tenant storage root");
  }
  return resolved;
}

function metadataPath(root: string, key: string): string {
  const digest = createHash("sha256").update(key).digest("hex");
  return path.join(path.resolve(root), ".metadata", `${digest}.json`);
}

async function toBuffer(value: unknown): Promise<Buffer> {
  if (typeof value === "string") return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof Blob || value instanceof ReadableStream) {
    return Buffer.from(await new Response(value).arrayBuffer());
  }
  throw new TypeError("Unsupported local image body");
}

async function writeAtomic(destination: string, content: string | Uint8Array): Promise<void> {
  await mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, destination);
}

async function readMetadata(root: string, key: string): Promise<StoredMetadata> {
  try {
    return JSON.parse(await readFile(metadataPath(root, key), "utf8")) as StoredMetadata;
  } catch {
    return { key };
  }
}

async function collectKeys(directory: string, root: string, keys: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name === ".metadata") continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectKeys(absolute, root, keys);
    } else if (entry.isFile() && !entry.name.endsWith(".tmp")) {
      keys.push(path.relative(root, absolute).split(path.sep).join("/"));
    }
  }
}

/**
 * A mind's image store: a folder on disk, with the object-store interface the rest of the code reads and writes
 * through (the shape of Cloudflare's R2Bucket: put, get, delete, list). Each object is a file under `root`,
 * its content type kept beside it in `.metadata`. A key that would leave the folder is refused.
 */
export function createFileStore(root: string): R2Bucket {
  const resolvedRoot = path.resolve(root);
  const bucket = {
    async put(key: string, value: unknown, options?: { httpMetadata?: { contentType?: string } }) {
      const target = objectPath(resolvedRoot, key);
      const body = await toBuffer(value);
      await writeAtomic(target, body);
      await writeAtomic(
        metadataPath(resolvedRoot, key),
        JSON.stringify({ key, contentType: options?.httpMetadata?.contentType } satisfies StoredMetadata),
      );
      return null;
    },

    async get(key: string) {
      const target = objectPath(resolvedRoot, key);
      let body: Buffer;
      try {
        body = await readFile(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      const metadata = await readMetadata(resolvedRoot, key);
      const bytes = Uint8Array.from(body);
      const blob = new Blob([bytes], { type: metadata.contentType });
      return {
        key,
        version: "local",
        size: body.byteLength,
        etag: createHash("sha256").update(body).digest("hex"),
        httpEtag: `"${createHash("sha256").update(body).digest("hex")}"`,
        uploaded: (await stat(target)).mtime,
        checksums: {},
        httpMetadata: metadata.contentType ? { contentType: metadata.contentType } : undefined,
        customMetadata: undefined,
        range: undefined,
        storageClass: "Standard",
        body: blob.stream(),
        bodyUsed: false,
        arrayBuffer: () => blob.arrayBuffer(),
        text: () => blob.text(),
        json: async <T>() => JSON.parse(await blob.text()) as T,
        blob: async () => blob,
        writeHttpMetadata(headers: Headers) {
          if (metadata.contentType) headers.set("Content-Type", metadata.contentType);
        },
      };
    },

    async delete(key: string) {
      await rm(objectPath(resolvedRoot, key), { force: true });
      await rm(metadataPath(resolvedRoot, key), { force: true });
    },

    async list(options: { prefix?: string; limit?: number } = {}) {
      const keys: string[] = [];
      await collectKeys(resolvedRoot, resolvedRoot, keys);
      const filtered = keys
        .filter((key) => !options.prefix || key.startsWith(options.prefix))
        .sort();
      const limit = Math.max(1, Math.min(options.limit ?? 1000, 1000));
      const selected = filtered.slice(0, limit);
      return {
        objects: selected.map((key) => ({ key })),
        truncated: filtered.length > selected.length,
        delimitedPrefixes: [],
      };
    },
  };
  return bucket as unknown as R2Bucket;
}
