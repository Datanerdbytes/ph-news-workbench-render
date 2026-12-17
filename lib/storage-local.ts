import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

/**
 * The local storage driver: staged files as plain files under
 * `LOCAL_STORAGE_DIR` (default `<repo>/storage-data/`), addressed by
 * `local-staged://<key>` URLs. Extracted from lib/storage.ts so the driver
 * seam stays navigable; lib/storage.ts re-exports the public surface.
 * Node-direct compatible (erasable TS syntax only): the download worker
 * imports this graph through lib/storage.ts under Node's strip-only mode.
 */

/**
 * Staged keys get a short random suffix for the same reason the blob driver
 * sets addRandomSuffix — two tabs uploading `photos/<ts>-me.png` in the same
 * millisecond must not collide.
 */
export function stagedKey(pathname: string): string {
  return `${pathname.replace(/^\/+/, '')}-${randomUUID().slice(0, 8)}`;
}

/**
 * The local driver's on-disk root. `LOCAL_STORAGE_DIR` wins; the default is
 * `<repo>/storage-data/` (gitignored), so a clone runs locally with no other
 * configuration. Read on every call so a corrected env applies without a
 * rebuild, matching the other drivers' runtime credential reads.
 */
export function localStorageRoot(): string {
  const configured = process.env.LOCAL_STORAGE_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'storage-data',
  );
}

export const LOCAL_SCHEME = 'local-staged://';

/** A local key is a relative, forward-slash path with no traversal segments. */
function isValidLocalKey(key: string): boolean {
  if (
    !key ||
    key.startsWith('/') ||
    key.includes('\\') ||
    key.includes('//') ||
    /[\0-\x1f\x7f]/.test(key) ||
    /^[A-Za-z]:/.test(key)
  ) {
    return false;
  }
  return key
    .split('/')
    .every(
      (segment) =>
        segment !== '' &&
        segment !== '.' &&
        segment !== '..' &&
        // Win32 normalizes trailing dots/spaces and treats ':' as an ADS
        // separator; reject those shapes on every platform (defense in depth).
        !segment.endsWith('.') &&
        !segment.endsWith(' ') &&
        !segment.includes(':'),
    );
}

/**
 * The storage key a local-staged URL points at, or null when the URL is not
 * a well-formed local staged URL. Percent-decoding happens before the
 * segment checks so encoded traversal (`%2e%2e`) cannot slip through.
 * Note the decode is intentionally once-only from the stored URL's point of
 * view: a legitimately staged filename containing a literal `%20` resolves
 * to a different path and misses (fails closed, never escapes the root).
 */
export function localKeyFromUrl(url: string): string | null {
  if (!url.startsWith(LOCAL_SCHEME)) return null;
  let key: string;
  try {
    key = decodeURIComponent(url.slice(LOCAL_SCHEME.length));
  } catch {
    return null;
  }
  return isValidLocalKey(key) ? key : null;
}

/** True for a well-formed `local-staged://` URL, whatever the active driver. */
export function isLocalStagedUrl(url: string): boolean {
  return localKeyFromUrl(url) !== null;
}

/**
 * Resolve a local key inside the storage root, or null when the resolved
 * path would escape it. The prefix check is the traversal backstop behind
 * `isValidLocalKey` (symlinks inside the root are the operator's own files).
 */
export function resolveLocalPath(key: string): string | null {
  if (!isValidLocalKey(key)) return null;
  const root = localStorageRoot();
  const resolved = path.resolve(root, key);
  return resolved.startsWith(root + path.sep) ? resolved : null;
}

const LOCAL_CONTENT_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
};

/**
 * The extension of a staged file, lowercased.
 *
 * stagedKey() appends "-<uuid8>" AFTER the pathname, so a staged ".mov"
 * reads as ".mov-a1b2c3d4" and every extension check downstream silently
 * failed. The blob driver keeps the suffix before the extension, so the
 * strip only ever applies to the s3 and hf keys.
 */
export function stagedFileExtension(url: string): string {
  // local-staged:// URLs have no authority: the URL parser would treat the
  // first key segment as a hostname and drop it (single-segment keys lose
  // their whole pathname), so rebuild the path from the key.
  const pathname = url.startsWith(LOCAL_SCHEME)
    ? `/${url.slice(LOCAL_SCHEME.length)}`
    : new URL(url).pathname;
  return path.extname(pathname.replace(/-[0-9a-f]{8}$/, '')).toLowerCase();
}

/**
 * Serve a local staged file straight from disk. Honours the same single
 * byte-range contract the fetch-backed drivers get from their stores:
 * closed (`bytes=2-4`), open-ended (`bytes=5-`), and suffix (`bytes=-3`)
 * ranges answer 206 with Content-Range; an unsatisfiable range is the same
 * generic read failure a store's 416 surfaces as through the fetch path;
 * a malformed range is ignored and the whole file served (RFC 9110 lets a
 * server ignore any Range it dislikes). The caller owns the response body.
 */
export async function openLocalStagedBlob(
  url: string,
  range?: string,
): Promise<Response> {
  const key = localKeyFromUrl(url);
  const target = key ? resolveLocalPath(key) : null;
  if (!target) {
    throw new Error('The staged URL does not belong to this app.');
  }
  const info = await stat(target).catch(() => null);
  if (!info?.isFile()) {
    throw new Error('The staged file does not exist.');
  }
  const size = info.size;

  let start = 0;
  let end = size - 1;
  let partial = false;
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (match && size > 0) {
    const [, startRaw, endRaw] = match;
    if (startRaw !== '' || endRaw !== '') {
      if (startRaw === '') {
        const suffix = Number(endRaw);
        if (Number.isSafeInteger(suffix) && suffix > 0) {
          start = Math.max(0, size - suffix);
          partial = true;
        }
      } else {
        const parsedStart = Number(startRaw);
        if (Number.isSafeInteger(parsedStart)) {
          if (parsedStart >= size) {
            throw new Error('The staged file could not be read.');
          }
          const parsedEnd = endRaw === '' ? size - 1 : Number(endRaw);
          if (Number.isSafeInteger(parsedEnd) && parsedEnd >= parsedStart) {
            start = parsedStart;
            end = Math.min(parsedEnd, size - 1);
            partial = true;
          }
        }
      }
    }
  }

  const stream = createReadStream(
    target,
    partial ? { start, end } : undefined,
  );
  const headers = new Headers({
    'Content-Type':
      LOCAL_CONTENT_TYPES[stagedFileExtension(url)] ??
      'application/octet-stream',
    'Content-Length': String(partial ? end - start + 1 : size),
    'Accept-Ranges': 'bytes',
  });
  if (partial) {
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  return new Response(
    Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>,
    { status: partial ? 206 : 200, headers },
  );
}

/**
 * Stream bytes to a local staged file atomically: write a temp sibling and
 * rename on success, remove the temp on failure. A failed/aborted write
 * therefore never leaves a partial file at the final key (which nothing
 * tracks for the orphan sweep), and readers never observe a half-written
 * file at a predictable key.
 */
export async function writeLocalStream(
  target: string,
  source: Readable,
  abortSignal?: AbortSignal,
): Promise<void> {
  const temp = `${target}.tmp-${randomUUID().slice(0, 8)}`;
  await mkdir(path.dirname(target), { recursive: true });
  try {
    await pipeline(
      source,
      createWriteStream(temp),
      abortSignal ? { signal: abortSignal } : {},
    );
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Size of a local staged file, for callers that must bound work before
 * reading it (publish image resolution). Throws the same not-belong /
 * does-not-exist errors as `assertStagedBlob` for the local driver.
 */
export async function stagedFileSize(url: string): Promise<number> {
  const key = localKeyFromUrl(url);
  const target = key ? resolveLocalPath(key) : null;
  if (!target) {
    throw new Error('The staged URL does not belong to this app.');
  }
  const info = await stat(target).catch(() => null);
  if (!info?.isFile()) {
    throw new Error('The staged file does not exist.');
  }
  return info.size;
}

/**
 * Stream a browser upload to the local storage root (local driver) and
 * return its `local-staged://` URL. Used by /api/stage for the local driver,
 * mirroring `stageFileToRepo` for hf: the bytes cross the app server (the
 * multipart body is already off the heap in a File-backed temp spool by the
 * time the route hands it over), then stream straight to disk.
 */
export async function stageLocalFile(
  pathname: string,
  file: File,
): Promise<string> {
  const key = stagedKey(pathname);
  const target = resolveLocalPath(key);
  if (!target) {
    throw new Error('The staged upload path is invalid.');
  }
  await writeLocalStream(
    target,
    Readable.fromWeb(
      file.stream() as unknown as import('node:stream/web').ReadableStream,
    ),
  );
  const info = await stat(target).catch(() => null);
  if (!info?.isFile() || info.size === 0) {
    await rm(target, { force: true }).catch(() => {});
    throw new Error('The staged upload has an invalid file size.');
  }
  return `${LOCAL_SCHEME}${key}`;
}

/**
 * Copy an existing server file to an exact local key (no random suffix) and
 * return its `local-staged://` URL. For the download worker, which uploads
 * into attempt-scoped folders and needs folder listing/deletion semantics
 * the suffix-staged paths don't have. The pathname is validated as a local
 * key, so traversal segments are refused before anything is written.
 */
export async function stageLocalPath(
  pathname: string,
  filePath: string,
  abortSignal?: AbortSignal,
): Promise<{ url: string; pathname: string }> {
  const target = resolveLocalPath(pathname);
  if (!target) {
    throw new Error('The staged upload path is invalid.');
  }
  await writeLocalStream(target, createReadStream(filePath), abortSignal);
  return { url: `${LOCAL_SCHEME}${pathname}`, pathname };
}

/**
 * Every local staged file under a folder prefix, sorted by pathname. A
 * missing folder lists as empty (best-effort cleanup callers rely on it).
 */
export async function listLocalStagedFiles(
  prefix: string,
): Promise<Array<{ url: string; pathname: string }>> {
  const dir = resolveLocalPath(prefix.replace(/\/+$/, ''));
  if (!dir) return [];
  const root = localStorageRoot();
  const found: Array<{ url: string; pathname: string }> = [];
  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const pathname = path
          .relative(root, full)
          .split(path.sep)
          .join('/');
        found.push({ url: `${LOCAL_SCHEME}${pathname}`, pathname });
      }
    }
  }
  await walk(dir);
  return found.sort((a, b) => a.pathname.localeCompare(b.pathname));
}

/**
 * Disk usage of the whole local storage root: total bytes, per-top-level-
 * area bytes (compose/, avatars/, logs/, …), and a per-file size map keyed
 * by `local-staged://` URL. Powers the Settings storage report; staged
 * uploads accumulate a fresh copy per attach, so this is the number that
 * silently grows when the orphan sweep has not run.
 */
export async function localStorageUsage(): Promise<{
  totalBytes: number;
  areas: Array<{ name: string; bytes: number }>;
  fileBytes: Map<string, number>;
}> {
  const root = localStorageRoot();
  const areaBytes = new Map<string, number>();
  const fileBytes = new Map<string, number>();
  let totalBytes = 0;
  async function walk(current: string, area: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full, area);
      } else if (entry.isFile()) {
        const size = await stat(full)
          .then((info) => info.size)
          .catch(() => 0);
        const pathname = path
          .relative(root, full)
          .split(path.sep)
          .join('/');
        fileBytes.set(`${LOCAL_SCHEME}${pathname}`, size);
        areaBytes.set(area, (areaBytes.get(area) ?? 0) + size);
        totalBytes += size;
      }
    }
  }
  const top = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of top) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      await walk(full, entry.name);
    } else if (entry.isFile()) {
      const size = await stat(full)
        .then((info) => info.size)
        .catch(() => 0);
      fileBytes.set(`${LOCAL_SCHEME}${entry.name}`, size);
      areaBytes.set(entry.name, (areaBytes.get(entry.name) ?? 0) + size);
      totalBytes += size;
    }
  }
  return {
    totalBytes,
    areas: Array.from(areaBytes, ([name, bytes]) => ({ name, bytes })).sort(
      (a, b) => b.bytes - a.bytes,
    ),
    fileBytes,
  };
}
