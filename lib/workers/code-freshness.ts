import { readdir, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Workers are long-lived processes that load their code once at startup.
 * A worker left running across a deploy/commit silently keeps executing
 * the old code (this caused a Saturday-started worker to keep failing
 * caption jobs with a superseded encoder long after the fix landed).
 * Workers therefore watch their source files: when any watched file's
 * mtime moves past process start, the worker exits with
 * CODE_CHANGE_EXIT_CODE and its supervisor (launchd KeepAlive, or
 * scripts/worker-supervise.mjs under scripts/local.mjs) restarts it with
 * current code.
 */
export const CODE_CHANGE_EXIT_CODE = 75;

const WATCHED_DIRECTORIES = ["lib/avatar", "lib/tts", "lib/downloads"];
const WATCHED_FILES = [
  "avatar-worker.ts",
  "download-worker.ts",
  "lib/storage.ts",
  "lib/db.ts",
];

async function collectFromDirectory(dir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFromDirectory(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.includes(".test.")) {
      out.push(full);
    }
  }
}

/** Source files whose change should restart a worker, collected once at startup. */
export async function collectWatchedSourceFiles(rootDir: string): Promise<string[]> {
  const files: string[] = WATCHED_FILES.map((rel) => path.join(rootDir, rel));
  for (const rel of WATCHED_DIRECTORIES) {
    await collectFromDirectory(path.join(rootDir, rel), files);
  }
  return [...new Set(files)].sort();
}

/** Watched files modified after `sinceMs` (process start), as repo-relative-ish absolute paths. */
export async function findFilesChangedSince(
  files: readonly string[],
  sinceMs: number,
): Promise<string[]> {
  const changed: string[] = [];
  await Promise.all(
    files.map(async (file) => {
      try {
        const info = await stat(file);
        if (info.mtimeMs > sinceMs) changed.push(file);
      } catch {
        // Deleted/renamed mid-flight: imports already loaded in memory
        // keep working; a later import edit will trip the check.
      }
    }),
  );
  return changed.sort();
}
