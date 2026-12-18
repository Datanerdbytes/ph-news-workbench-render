import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { del, head, list, put } from '@vercel/blob';
import { deleteFiles, uploadFile } from '@huggingface/hub';
import { toStorageStageError } from './storage-stage-error.ts';

import {
  LOCAL_SCHEME,
  isLocalStagedUrl,
  listLocalStagedFiles,
  localKeyFromUrl,
  localStorageUsage,
  openLocalStagedBlob,
  resolveLocalPath,
  stagedFileExtension,
  stagedFileSize,
  stageLocalFile,
  stageLocalPath,
  stagedKey,
  writeLocalStream,
} from './storage-local.ts';

export {
  isLocalStagedUrl,
  listLocalStagedFiles,
  stagedFileExtension,
  stagedFileSize,
  stageLocalFile,
  stageLocalPath,
};

/**
 * Server-side staging storage behind one small driver interface.
 *
 * The workbench stages media straight from the browser so publish routes can
 * fetch it without a request-body cap. On Vercel that store is Vercel Blob
 * (driver "blob"). Self-hosted copies can point staging at any S3-compatible
 * bucket (driver "s3" — Cloudflare R2, Backblaze B2, Wasabi, MinIO…), a
 * private Hugging Face dataset repo (driver "hf"), or a plain folder on
 * local disk (driver "local" — `local-staged://<key>` URLs under
 * `LOCAL_STORAGE_DIR`, default `<repo>/storage-data/`).
 *
 * STORAGE_DRIVER picks the driver at runtime; every driver implements the
 * same four verbs so publish routes never care which one is active:
 *   - isManagedStagedUrl: cheap shape check — reject URLs we did not stage
 *   - assertStagedBlob: authenticated check before fetching or deleting
 *   - stagedFileToBuffer: read a staged file into memory
 *   - stagedFileToTempFile: stream a staged file to a temp file on disk
 *   - deleteStagedBlobs: best-effort cleanup
 *
 * Driver credentials are read from the environment on every call, so switching
 * drivers on a running container only takes a restart.
 */

export type StorageDriver = 'blob' | 's3' | 'hf' | 'local';

const BLOB_HOST = '.public.blob.vercel-storage.com';
const HF_RESOLVE_PREFIX = 'https://huggingface.co/datasets/';
const MAX_STAGED_REDIRECTS = 5;
/**
 * A staged download that dies mid-stream (a dropped socket, a hot-spot
 * hiccup) used to fail the whole publish. Retry it, resuming from the bytes
 * already on disk, before giving up.
 */
const MAX_STAGED_DOWNLOAD_ATTEMPTS = 3;
const STAGED_DOWNLOAD_RETRY_DELAY_MS = 250;

export function getStorageDriver(): StorageDriver {
  // STORAGE_DRIVER wins at runtime; NEXT_PUBLIC_STORAGE_DRIVER is the
  // build-time value baked into the client bundle. Both must agree — the
  // client stages and the server reads/deletes, so a split-brain config
  // would stage into one store and verify against another. Falling back to
  // the public value when the runtime one is unset keeps a single source of
  // truth on hosts that cannot inject build env (HF Spaces).
  const raw = (
    process.env.STORAGE_DRIVER?.trim() ||
    process.env.NEXT_PUBLIC_STORAGE_DRIVER?.trim() ||
    'blob'
  ).toLowerCase();
  if (raw === 'blob') return 'blob';
  if (raw === 's3' || raw === 'hf' || raw === 'local') return raw;
  throw new Error(
    `STORAGE_DRIVER must be "blob", "s3", "hf" or "local" (got "${raw}").`,
  );
}

function blobRoot(): string {
  return process.env.NEXT_PUBLIC_BLOB_ROOT?.trim() ?? '';
}

function s3PublicBase(): string {
  return (process.env.S3_PUBLIC_BASE ?? '').trim().replace(/\/+$/, '');
}

export function getManagedStoragePublicOrigin(): string | null {
  if (getStorageDriver() !== 's3') return null;
  const base = s3PublicBase();
  if (!base) return null;
  try {
    const url = new URL(base);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== 'https:' && url.protocol !== 'http:')
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function s3Bucket(): string {
  return process.env.S3_BUCKET?.trim() ?? '';
}

function hfRepo(): string {
  return process.env.HF_STAGING_REPO?.trim() ?? '';
}

/**
 * Storage token for the hf driver. HF_TOKEN is the standard name; HF_API_KEY
 * is accepted as a fallback because the AI features already provision it —
 * same account, same token kinds.
 */
function hfToken(): string {
  return process.env.HF_TOKEN?.trim() || process.env.HF_API_KEY?.trim() || '';
}

function requireS3Config(): void {
  const missing = [
    'S3_BUCKET',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'S3_PUBLIC_BASE',
  ].filter((name) => !process.env[name]?.trim());
  if (missing.length) {
    throw new Error(
      `The s3 storage driver is missing ${missing.join(', ')}.`
    );
  }
}

function requireHfConfig(): string {
  const token = hfToken();
  if (!token) throw new Error('The hf storage driver needs HF_TOKEN (or HF_API_KEY).');
  const repo = hfRepo();
  if (!repo) throw new Error('The hf storage driver needs HF_STAGING_REPO (e.g. "username/workbench-staging").');
  return token;
}

let s3Client: S3Client | undefined;

function s3(): S3Client {
  if (!s3Client) {
    s3Client = new S3Client({
      region: process.env.S3_REGION?.trim() || 'auto',
      endpoint: process.env.S3_ENDPOINT?.trim() || undefined,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID?.trim() ?? '',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY?.trim() ?? '',
      },
    });
  }
  return s3Client;
}

function s3KeyFromUrl(url: string): string | null {
  const base = s3PublicBase();
  if (!base) return null;
  try {
    const source = new URL(url);
    const root = new URL(base);
    if (
      source.username ||
      source.password ||
      source.search ||
      source.hash ||
      root.username ||
      root.password ||
      root.search ||
      root.hash ||
      source.origin !== root.origin ||
      (source.protocol !== 'https:' && source.protocol !== 'http:')
    ) {
      return null;
    }
    const prefix = root.pathname.replace(/\/+$/, '');
    if (!source.pathname.startsWith(`${prefix}/`)) return null;
    const key = decodeURIComponent(source.pathname.slice(prefix.length + 1));
    return key || null;
  } catch {
    return null;
  }
}

function hfPathFromUrl(url: string): string | null {
  const repo = hfRepo();
  const prefix = `${HF_RESOLVE_PREFIX}${repo}/resolve/main/`;
  if (repo === '' || !url.startsWith(prefix)) return null;
  return url.slice(prefix.length);
}

/**
 * True when a URL was staged by this app under the active driver. Publish
 * routes hand URLs to Meta/YouTube from here, so foreign URLs must never
 * pass — this shape check is the cheap first gate; `assertStagedBlob` is the
 * authenticated one.
 */
export function isManagedStagedUrl(url: string): boolean {
  switch (getStorageDriver()) {
    case 'blob': {
      const root = blobRoot();
      return (root === '' || url.startsWith(root)) && url.includes(BLOB_HOST);
    }
    case 's3':
      return s3KeyFromUrl(url) !== null;
    case 'hf': {
      const repo = hfRepo();
      return (
        repo !== '' &&
        url.startsWith(`${HF_RESOLVE_PREFIX}${repo}/resolve/main/`)
      );
    }
    case 'local':
      return localKeyFromUrl(url) !== null;
  }
}

/**
 * Verify a staged URL belongs to our store before fetching or deleting it.
 * `head()` authenticates against the store, so a fabricated or foreign URL is
 * refused here and never trusted from the client alone.
 */
export async function assertStagedBlob(url: string): Promise<void> {
  switch (getStorageDriver()) {
    case 'blob':
      await head(url);
      return;
    case 's3': {
      requireS3Config();
      const key = s3KeyFromUrl(url);
      if (!key) throw new Error('The staged URL does not belong to this app.');
      await s3().send(new HeadObjectCommand({ Bucket: s3Bucket(), Key: key }));
      return;
    }
    case 'hf': {
      const token = requireHfConfig();
      const path = hfPathFromUrl(url);
      if (!path) throw new Error('The staged URL does not belong to this app.');
      // Private repos answer a token'd HEAD with a redirect to the CDN — any
      // of 2xx/3xx proves the file exists and the token may read it.
      const response = await fetch(url, {
        method: 'HEAD',
        headers: { Authorization: `Bearer ${token}` },
        redirect: 'manual',
        cache: 'no-store',
      });
      if (response.status >= 400) {
        throw new Error('The staged file could not be verified.');
      }
      return;
    }
    case 'local': {
      const key = localKeyFromUrl(url);
      const target = key ? resolveLocalPath(key) : null;
      if (!target) {
        throw new Error('The staged URL does not belong to this app.');
      }
      const info = await stat(target).catch(() => null);
      if (!info?.isFile()) {
        throw new Error('The staged file does not exist.');
      }
      return;
    }
  }
}

function allowedStagedRedirect(
  target: URL,
  initial: URL,
  driver: StorageDriver,
): boolean {
  if (target.username || target.password) return false;
  if (driver === 'hf') {
    if (target.protocol !== 'https:' || (target.port && target.port !== '443')) {
      return false;
    }
    const host = target.hostname.toLowerCase();
    return (
      host === 'huggingface.co' ||
      host.endsWith('.huggingface.co') ||
      host.endsWith('.xethub.hf.co')
    );
  }
  return (
    (target.protocol === 'https:' || target.protocol === 'http:') &&
    target.origin === initial.origin
  );
}

/** True for the transient network errors a retry can plausibly recover from. */
function isRetryableStagedDownloadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code ?? '';
  if (
    [
      'ECONNRESET',
      'ECONNREFUSED',
      'ECONNABORTED',
      'ETIMEDOUT',
      'EPIPE',
      'ENOTFOUND',
      'EAI_AGAIN',
      'UND_ERR_SOCKET',
      'UND_ERR_CONNECT_TIMEOUT',
    ].includes(code)
  ) {
    return true;
  }
  // Node's fetch reports a cut stream as `TypeError: terminated`; other
  // runtimes phrase it as "aborted" / "premature close" / "socket hang up".
  return /terminated|aborted|premature|socket hang up|other side closed|fetch failed|network error/i.test(
    `${error.name} ${error.message}`,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Open a verified staged object without allowing the storage provider to
 * redirect the server to an arbitrary host. The caller owns the response body.
 *
 * `range` (e.g. `bytes=1024-`) asks the store to resume a partial download.
 * The header is forwarded across redirects too, so the resumed request keeps
 * asking for the same byte offset.
 */
export async function openStagedBlob(
  url: string,
  options: { range?: string } = {},
): Promise<Response> {
  const driver = getStorageDriver();
  let initial: URL;
  try {
    initial = new URL(url);
  } catch {
    throw new Error('The staged URL does not belong to this app.');
  }
  const belongs =
    isManagedStagedUrl(url) &&
    (driver === 'hf'
      ? hfPathFromUrl(url) !== null
      : driver === 's3'
        ? s3KeyFromUrl(url) !== null
        : driver === 'local'
          ? localKeyFromUrl(url) !== null
          : initial.hostname.endsWith(BLOB_HOST));
  if (!belongs || initial.username || initial.password) {
    throw new Error('The staged URL does not belong to this app.');
  }

  await assertStagedBlob(url);
  if (driver === 'local') {
    return openLocalStagedBlob(url, options.range);
  }
  const token = driver === 'hf' ? requireHfConfig() : null;
  let current = initial;
  for (let redirects = 0; redirects <= MAX_STAGED_REDIRECTS; redirects += 1) {
    const headers: Record<string, string> = {};
    if (token && current.origin === initial.origin) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (options.range) headers.Range = options.range;
    const response = await fetch(current.href, {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'manual',
      headers,
    });
    if (response.type === 'opaqueredirect') {
      throw new Error('The staged file redirect could not be verified.');
    }
    if (response.status < 300 || response.status >= 400) {
      if (response.url) {
        const finalUrl = new URL(response.url);
        if (!allowedStagedRedirect(finalUrl, initial, driver)) {
          await response.body?.cancel().catch(() => {});
          throw new Error('The staged file response came from an unapproved source.');
        }
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new Error('The staged file could not be read.');
      }
      return response;
    }
    const location = response.headers.get('location');
    if (!location) {
      await response.body?.cancel().catch(() => {});
      throw new Error('The staged file redirect is invalid.');
    }
    await response.body?.cancel().catch(() => {});
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new Error('The staged file redirect is invalid.');
    }
    if (!allowedStagedRedirect(next, initial, driver)) {
      throw new Error('The staged file redirect is not allowed.');
    }
    if (redirects === MAX_STAGED_REDIRECTS) {
      throw new Error('The staged file redirected too many times.');
    }
    current = next;
  }
  throw new Error('The staged file redirected too many times.');
}

/**
 * Download a staged file into memory. Used by publishing routes: the browser
 * stages the file to storage directly (client → storage, no function in
 * between) and the route reads it from there.
 */
export async function stagedFileToBuffer(url: string): Promise<Buffer> {
  const response = await openStagedBlob(url);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Streaming twin of stagedFileToBuffer: download a staged file to a temp dir
 * instead of the heap, so publishing a staged 1 GB video never OOMs a small
 * instance. Caller removes the returned workDir (rm -rf) when done.
 *
 * A dropped connection used to surface as a raw `terminated` error and fail
 * the publish. Each retry resumes from the bytes already written (HTTP Range),
 * so a slow or flaky link only has to re-send the missing tail.
 */
export async function stagedFileToTempFile(
  url: string,
  options: { onProgress?: (info: { bytes: number; total: number | null }) => void } = {},
): Promise<{ workDir: string; path: string; size: number }> {
  const workDir = await mkdtemp(path.join(tmpdir(), 'ph-staged-'));
  const suffix = stagedFileExtension(url);
  const filePath = path.join(
    workDir,
    ['.mp4', '.mov', '.webm'].includes(suffix) ? `video${suffix}` : 'video'
  );

  try {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= MAX_STAGED_DOWNLOAD_ATTEMPTS; attempt += 1) {
      const existing = await stat(filePath).catch(() => null);
      const offset = existing?.size ?? 0;
      try {
        const response = await openStagedBlob(
          url,
          offset > 0 ? { range: `bytes=${offset}-` } : undefined,
        );
        // A store that ignores Range answers 200 with the whole file, so only
        // append when it actually honoured the resume.
        const resuming = offset > 0 && response.status === 206;
        // Total size for progress reporting.
        let total: number | null = null;
        const cl = response.headers.get('content-length');
        const cr = response.headers.get('content-range');
        if (cl) total = Number(cl) + (resuming ? offset : 0);
        else if (cr) {
          const m = cr.match(/\/(\d+)\s*$/);
          if (m) total = Number(m[1]);
        }
        if (total !== null && !Number.isFinite(total)) total = null;

        let downloaded = resuming ? offset : 0;
        let lastEmit = 0;
        let lastPct = 0;
        const emitProgress = () => {
          const now = Date.now();
          const pct = total ? downloaded / total : 0;
          if (
            now - lastEmit >= 250 ||
            Math.abs(pct - lastPct) >= 0.02 ||
            (total !== null && downloaded >= total)
          ) {
            lastEmit = now;
            lastPct = pct;
            options.onProgress?.({ bytes: downloaded, total });
          }
        };
        const counter = new Transform({
          transform(chunk, _enc, cb) {
            downloaded += (chunk as Buffer).byteLength;
            emitProgress();
            cb(null, chunk);
          },
        });
        await pipeline(
          Readable.fromWeb(
            response.body as unknown as import('node:stream/web').ReadableStream
          ),
          counter,
          createWriteStream(filePath, { flags: resuming ? 'a' : 'w' })
        );
        // Final progress tick.
        if (total !== null) downloaded = total;
        options.onProgress?.({ bytes: downloaded, total });
        const { size } = await stat(filePath);
        return { workDir, path: filePath, size };
      } catch (error) {
        lastError = error;
        if (
          attempt >= MAX_STAGED_DOWNLOAD_ATTEMPTS ||
          !isRetryableStagedDownloadError(error)
        ) {
          break;
        }
        // Keep the partial file so the next attempt resumes from `offset`.
        await sleep(STAGED_DOWNLOAD_RETRY_DELAY_MS);
      }
    }
    if (isRetryableStagedDownloadError(lastError)) {
      throw new Error('The staged file download was interrupted. Please retry.');
    }
    throw lastError;
  } catch (error) {
    await rm(workDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Best-effort cleanup — staging copies are transient (the platform either has
 * the file or the user re-stages it), so a failed delete never breaks the
 * response.
 */
export async function deleteStagedBlobs(urls: string[]): Promise<void> {
  if (!urls.length) return;
  try {
    switch (getStorageDriver()) {
      case 'blob':
        await del(urls);
        return;
      case 's3': {
        requireS3Config();
        await Promise.all(
          urls.map((url) => {
            const key = s3KeyFromUrl(url);
            if (!key) return Promise.resolve();
            return s3().send(
              new DeleteObjectCommand({ Bucket: s3Bucket(), Key: key })
            );
          })
        );
        return;
      }
      case 'hf': {
        const token = requireHfConfig();
        const paths = urls
          .map((url) => hfPathFromUrl(url))
          .filter((path): path is string => path !== null);
        if (!paths.length) return;
        // One commit for the whole batch — HF bills a commit per call.
        await deleteFiles({
          repo: { type: 'dataset', name: hfRepo() },
          paths,
          credentials: { accessToken: token },
        });
        return;
      }
      case 'local': {
        const targets = urls
          .map((url) => {
            const key = localKeyFromUrl(url);
            return key ? resolveLocalPath(key) : null;
          })
          .filter((target): target is string => target !== null);
        const results = await Promise.allSettled(
          targets.map((target) => rm(target, { force: true })),
        );
        const rejected = results.filter(
          (result) => result.status === 'rejected',
        );
        if (rejected.length) {
          const first = rejected[0];
          console.error(
            JSON.stringify({
              route: 'storage',
              event: 'delete_failed',
              count: rejected.length,
              error:
                first.status === 'rejected'
                  ? first.reason instanceof Error
                    ? first.reason.message
                    : String(first.reason)
                  : 'unknown',
            }),
          );
        }
      }
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        route: 'storage',
        event: 'delete_failed',
        count: urls.length,
        error: error instanceof Error ? error.message : String(error),
      })
    );
  }
}

/**
 * The pathname a blob url points at, without the leading slash.
 */
function blobPathname(url: string): string | null {
  try {
    return decodeURIComponent(new URL(url).pathname).replace(/^\/+/, '');
  } catch {
    return null;
  }
}

/**
 * Every blob url in a folder of the store.
 */
async function listBlobUrls(prefix: string): Promise<string[]> {
  const urls: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, limit: 100, cursor });
    for (const blob of page.blobs) urls.push(blob.url);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return urls;
}

/**
 * Delete every staged file that sits in the same store folder as the given
 * urls.
 *
 * One download job can own more than one file: a retried upload lands under a
 * different name (the video title carries the live view count), and a
 * converted video leaves the source next to its Safari rendition. Removing
 * the job must take all of them, not just the single url the row recorded.
 */
export async function deleteStagedBlobsInFolder(urls: string[]): Promise<void> {
  if (!urls.length) return;
  try {
    if (getStorageDriver() === 'blob') {
      const doomed = new Set(urls);
      const prefixes = new Set<string>();
      for (const url of urls) {
        const pathname = blobPathname(url);
        if (!pathname) continue;
        const slash = pathname.lastIndexOf('/');
        if (slash < 0) continue;
        const folder = pathname.slice(0, slash + 1);
        // Attempt folders are nested beneath the download job folder.
        prefixes.add(folder.replace(/^(downloads\/[^/]+\/[^/]+\/)attempt-\d+\/$/, '$1'));
      }
      for (const prefix of prefixes) {
        for (const listed of await listBlobUrls(prefix)) doomed.add(listed);
      }
      await del([...doomed]);
      return;
    }
    if (getStorageDriver() === 'local') {
      const doomed = new Set(urls);
      const prefixes = new Set<string>();
      for (const url of urls) {
        const key = localKeyFromUrl(url);
        if (!key) continue;
        const slash = key.lastIndexOf('/');
        if (slash < 0) continue;
        const folder = key.slice(0, slash + 1);
        // Attempt folders are nested beneath the download job folder.
        prefixes.add(folder.replace(/^(downloads\/[^/]+\/[^/]+\/)attempt-\d+\/$/, '$1'));
      }
      for (const prefix of prefixes) {
        for (const listed of await listLocalStagedFiles(prefix)) {
          doomed.add(listed.url);
        }
      }
      await deleteStagedBlobs([...doomed]);
      return;
    }
    // The s3/hf drivers cannot list a folder; they keep the recorded-file
    // cleanup they had before.
    await deleteStagedBlobs(urls);
  } catch (error) {
    console.error(
      JSON.stringify({
        route: 'storage',
        event: 'delete_folder_failed',
        count: urls.length,
        error: error instanceof Error ? error.message : String(error),
      })
    );
    // The recorded files still go, even when the folder cannot be listed.
    await deleteStagedBlobs(urls);
  }
}

/**
 * Record a staged upload URL so the orphan sweep can delete it if the session
 * ends before the file is published. Called server-side immediately after the
 * file lands in storage.
 *
 * Failures are swallowed — a missing row means the file won't be swept, but
 * that is better than failing the upload itself.
 */
export async function trackStagedUpload(url: string, userId: string): Promise<void> {
  try {
    const { sql } = await import('@/lib/db');
    await sql`
      INSERT INTO staged_uploads (url, user_id)
      VALUES (${url}, ${userId})
      ON CONFLICT (url) DO NOTHING
    `;
  } catch {
    // Best-effort: a failed insert means the row is missing, not that
    // the upload failed. The upload already succeeded at this point.
  }
}

/**
 * Delete staged upload blobs that are older than ttlMs and whose URL is not
 * referenced by any scheduled post, avatar job, download job, or voiceover.
 *
 * Runs in the schedule worker on every cron tick so orphaned files from
 * abandoned sessions are reclaimed automatically.
 */
/**
 * URLs of tracked staged uploads older than the TTL that no live row
 * references. The reference set is the safety core of the sweep — keep it
 * in sync across scheduled posts (single + JSON array media), avatar jobs,
 * avatar caption jobs, download jobs, and voiceovers.
 *
 * NOT EXISTS, not NOT IN: jsonb_array_elements_text yields SQL NULL for a
 * JSON null entry, and a single NULL in a NOT IN subquery makes every
 * comparison UNKNOWN — the sweep would silently delete nothing forever.
 */
export async function listOrphanedStagedUploads(
  ttlMs = 2 * 60 * 60 * 1000,
): Promise<string[]> {
  const { sql } = await import('@/lib/db');
  const cutoff = new Date(Date.now() - ttlMs).toISOString();
  const rows = (await sql`
    SELECT url FROM staged_uploads
    WHERE created_at < ${cutoff}
      AND NOT EXISTS (
        SELECT 1 FROM scheduled_posts
        WHERE image_url = staged_uploads.url
          OR (
            image_urls IS NOT NULL
            AND staged_uploads.url IN (
              SELECT value
              FROM jsonb_array_elements_text(image_urls) AS value
              WHERE value IS NOT NULL
            )
          )
      )
      AND NOT EXISTS (SELECT 1 FROM avatar_jobs   WHERE blob_url = staged_uploads.url)
      AND NOT EXISTS (SELECT 1 FROM avatar_caption_jobs WHERE blob_url = staged_uploads.url)
      AND NOT EXISTS (SELECT 1 FROM download_jobs WHERE blob_url = staged_uploads.url)
      AND NOT EXISTS (SELECT 1 FROM voiceovers    WHERE blob_url = staged_uploads.url)
  `) as unknown as { url: string }[];
  return rows.map((r) => r.url);
}

export async function sweepOrphanedUploads(ttlMs = 2 * 60 * 60 * 1000): Promise<number> {
  try {
    const urls = await listOrphanedStagedUploads(ttlMs);
    if (urls.length === 0) return 0;

    // Files first, then tracking rows: if deletion fails, the rows survive
    // and a later sweep retries instead of orphaning the files forever.
    await deleteStagedBlobs(urls);
    const { sql } = await import('@/lib/db');
    await sql`
      DELETE FROM staged_uploads
      WHERE url = ANY(${urls}::text[])
    `;
    return urls.length;
  } catch (error) {
    // Never swallow this silently: a missing staged_uploads table made the
    // sweep fail invisibly on every tick while orphans grew without bound.
    console.error(
      JSON.stringify({
        route: "storage-sweep",
        event: "failed",
        reason: "orphan sweep failed; staged uploads will not be reclaimed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return 0;
  }
}

export type StagedStorageReport = {
  driver: StorageDriver;
  totalBytes: number | null;
  areas: Array<{ name: string; bytes: number }>;
  trackedUploads: number;
  reclaimable: { count: number; bytes: number | null };
};

/**
 * Storage usage + cleanup preview for Settings: tracked upload count and
 * how many unreferenced uploads (TTL 0) a manual cleanup would reclaim.
 * Byte totals are only known for the local driver (one `stat` per file);
 * cloud drivers report counts with null byte totals.
 */
export async function getStagedStorageReport(): Promise<StagedStorageReport> {
  const driver = getStorageDriver();
  const { sql } = await import('@/lib/db');
  const trackedRows = (await sql`
    SELECT count(*)::int AS count FROM staged_uploads
  `) as unknown as Array<{ count: number }>;
  const trackedUploads = trackedRows[0]?.count ?? 0;
  const orphanUrls = await listOrphanedStagedUploads(0);

  if (driver !== 'local') {
    return {
      driver,
      totalBytes: null,
      areas: [],
      trackedUploads,
      reclaimable: { count: orphanUrls.length, bytes: null },
    };
  }

  const usage = await localStorageUsage();
  const reclaimableBytes = orphanUrls.reduce(
    (sum, url) => sum + (usage.fileBytes.get(url) ?? 0),
    0,
  );
  return {
    driver,
    totalBytes: usage.totalBytes,
    areas: usage.areas,
    trackedUploads,
    reclaimable: { count: orphanUrls.length, bytes: reclaimableBytes },
  };
}

/**
 * Mint a short-lived direct-upload URL for the s3 driver — the browser PUTs
 * the file straight to the bucket, so multi-hundred-MB reels never cross the
 * app server.
 */
export async function presignStagedUpload(
  pathname: string,
  contentType: string
): Promise<{ uploadUrl: string; publicUrl: string }> {
  requireS3Config();
  const key = stagedKey(pathname);
  const command = new PutObjectCommand({
    Bucket: s3Bucket(),
    Key: key,
    ContentType: contentType,
  });
  const uploadUrl = await getSignedUrl(s3(), command, { expiresIn: 3600 });
  return { uploadUrl, publicUrl: `${s3PublicBase()}/${key}` };
}

export async function stageServerFile(
  pathname: string,
  filePath: string,
  contentType: string,
  maxBytes = 1024 * 1024 * 1024,
  abortSignal?: AbortSignal,
): Promise<{ url: string; pathname: string; contentType: string }> {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(pathname) ||
    pathname.includes('..') ||
    pathname.includes('//')
  ) {
    throw new Error('The staged upload path is invalid.');
  }
  const info = await stat(filePath);
  if (!info.isFile() || info.size === 0 || info.size > maxBytes) {
    throw new Error('The staged upload has an invalid file size.');
  }

  const extension = path.posix.extname(pathname);
  const base = extension ? pathname.slice(0, -extension.length) : pathname;
  const key = `${base}-${randomUUID().slice(0, 8)}${extension}`;

  // Classify driver failures at this seam so callers (the avatar/caption
  // workers) can tell a store that will still be broken on an immediate
  // retry — suspended, out of quota, bad credentials — from a transient
  // upload error, instead of hiding both behind a generic failure.
  try {
    const driver = getStorageDriver();
    if (driver === 'blob') {
      const blob = await put(key, createReadStream(filePath), {
        access: 'public',
        contentType,
        addRandomSuffix: false,
        multipart: true,
        abortSignal,
      });
      return { url: blob.url, pathname: blob.pathname, contentType };
    }
    if (driver === 's3') {
      requireS3Config();
      await s3().send(
        new PutObjectCommand({
          Bucket: s3Bucket(),
          Key: key,
          Body: createReadStream(filePath),
          ContentType: contentType,
          ContentLength: info.size,
        }),
        // The SDK only honors the signal from the handler options — inside the
        // command input it is ignored and a cancelled upload keeps streaming.
        abortSignal ? { abortSignal } : undefined,
      );
      return { url: `${s3PublicBase()}/${key}`, pathname: key, contentType };
    }
    if (driver === 'local') {
      const target = resolveLocalPath(key);
      if (!target) {
        throw new Error('The staged upload path is invalid.');
      }
      await writeLocalStream(target, createReadStream(filePath), abortSignal);
      return { url: `${LOCAL_SCHEME}${key}`, pathname: key, contentType };
    }

    const token = requireHfConfig();
    await uploadFile({
      repo: { type: 'dataset', name: hfRepo() },
      file: { path: key, content: pathToFileURL(filePath) },
      credentials: { accessToken: token },
      ...(abortSignal ? { abortSignal } : {}),
    });
    return {
      url: `${HF_RESOLVE_PREFIX}${hfRepo()}/resolve/main/${key}`,
      pathname: key,
      contentType,
    };
  } catch (error) {
    throw toStorageStageError(error);
  }
}

/**
 * Upload through the app server into the private HF dataset repo (hf driver).
 * HF offers no direct browser uploads, so the file crosses the app once —
 * fine for photos and clips; very large reels are better on the s3 driver.
 */
export async function stageFileToRepo(
  pathname: string,
  file: File
): Promise<string> {
  const token = requireHfConfig();
  const path = stagedKey(pathname);
  await uploadFile({
    repo: { type: 'dataset', name: hfRepo() },
    // v1 API: the destination path rides in `file` as {path, content}.
    file: { path, content: file },
    credentials: { accessToken: token },
  });
  return `${HF_RESOLVE_PREFIX}${hfRepo()}/resolve/main/${path}`;
}
