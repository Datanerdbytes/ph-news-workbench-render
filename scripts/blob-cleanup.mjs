#!/usr/bin/env node
/**
 * One-off Vercel Blob cleanup for the staging store (QUA-23).
 *
 * The blob driver in lib/storage.ts uses the store mostly for transient
 * staging: browser uploads and avatar renders. Files that were staged before
 * post-publish cleanup existed can still sit there and eat the hobby-plan
 * 1GB quota. This script lists them (with sizes) and, with --delete, removes
 * them.
 *
 * `downloads/` is NOT transient: each blob there backs a `download_jobs` row
 * (the "Use as reel" handoff and the Download button 404 without it), so a
 * bare --delete run skips that folder with a notice. Deleting it is a
 * deliberate act — pass `--prefix downloads/`.
 *
 * Dry run is the default — it only reads. Pass --delete to actually delete:
 *
 *   node --env-file=.env.local scripts/blob-cleanup.mjs
 *   node --env-file=.env.local scripts/blob-cleanup.mjs --delete
 *   node --env-file=.env.local scripts/blob-cleanup.mjs --prefix downloads/ --delete
 *
 * Requires BLOB_READ_WRITE_TOKEN in the environment (the same token the app
 * uses; it must be the production store's token to clean production).
 *
 * Caveat: avatar media is sometimes kept on purpose after a publish whose
 * local record failed ("kept for recovery"). Deleting everything removes that
 * recovery material too — use --prefix avatars/ to review those separately.
 */

import { del, list } from '@vercel/blob';

const args = process.argv.slice(2);
const doDelete = args.includes('--delete');
const prefixIndex = args.indexOf('--prefix');
const prefix = prefixIndex >= 0 ? args[prefixIndex + 1] : undefined;

// Download-job blobs are referenced by database rows, so they only go when
// the run explicitly targets them.
const PROTECTED_PREFIX = 'downloads/';

if (!process.env.BLOB_READ_WRITE_TOKEN) {
  console.error('BLOB_READ_WRITE_TOKEN is not set. Pass it via --env-file or the environment.');
  process.exit(1);
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

const blobs = [];
let cursor;
do {
  const page = await list({ prefix, limit: 1000, cursor });
  blobs.push(...page.blobs);
  cursor = page.hasMore ? page.cursor : undefined;
} while (cursor);

if (blobs.length === 0) {
  console.log(prefix ? `No blobs under "${prefix}".` : 'The blob store is empty. Nothing to clean.');
  process.exit(0);
}

// A bare --delete run must not wipe the download library the DB still points
// at; only an explicit --prefix downloads/ run may touch that folder.
const protectedBlobs = prefix ? [] : blobs.filter((b) => b.pathname.startsWith(PROTECTED_PREFIX));
const targets = blobs.filter((b) => !protectedBlobs.includes(b));

if (protectedBlobs.length > 0) {
  console.log(
    `Skipping ${protectedBlobs.length} blob(s), ${formatBytes(
      protectedBlobs.reduce((sum, blob) => sum + blob.size, 0)
    )} total, under "${PROTECTED_PREFIX}" — download jobs still reference them. ` +
      `Pass --prefix ${PROTECTED_PREFIX} to review or delete them explicitly.`
  );
}

if (targets.length === 0) {
  console.log('Nothing to clean outside the protected folder.');
  process.exit(0);
}

const totalBytes = targets.reduce((sum, blob) => sum + blob.size, 0);
for (const blob of targets) {
  console.log(`${formatBytes(blob.size).padStart(10)}  ${blob.pathname}`);
}
console.log(`\n${targets.length} blob(s), ${formatBytes(totalBytes)} total${prefix ? ` under "${prefix}"` : ''}.`);

if (!doDelete) {
  console.log('Dry run — nothing deleted. Re-run with --delete to remove them.');
  process.exit(0);
}

// del() accepts at most 1000 urls per call.
for (let i = 0; i < targets.length; i += 1000) {
  await del(targets.slice(i, i + 1000).map((blob) => blob.url));
}
console.log(`Deleted ${targets.length} blob(s), ${formatBytes(totalBytes)} reclaimed.`);
