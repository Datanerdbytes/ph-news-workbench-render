#!/usr/bin/env node
/**
 * One-off Vercel Blob cleanup for the staging store (QUA-23).
 *
 * The blob driver in lib/storage.ts uses the store purely for transient
 * staging: browser uploads, download jobs and avatar renders. Files that were
 * staged before post-publish cleanup existed can still sit there and eat the
 * hobby-plan 1GB quota. This script lists them (with sizes) and, with
 * --delete, removes them.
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

const totalBytes = blobs.reduce((sum, blob) => sum + blob.size, 0);
for (const blob of blobs) {
  console.log(`${formatBytes(blob.size).padStart(10)}  ${blob.pathname}`);
}
console.log(`\n${blobs.length} blob(s), ${formatBytes(totalBytes)} total${prefix ? ` under "${prefix}"` : ''}.`);

if (!doDelete) {
  console.log('Dry run — nothing deleted. Re-run with --delete to remove them.');
  process.exit(0);
}

// del() accepts at most 1000 urls per call.
for (let i = 0; i < blobs.length; i += 1000) {
  await del(blobs.slice(i, i + 1000).map((blob) => blob.url));
}
console.log(`Deleted ${blobs.length} blob(s), ${formatBytes(totalBytes)} reclaimed.`);
