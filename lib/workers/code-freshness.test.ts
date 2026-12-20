import { mkdtemp, mkdir, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CODE_CHANGE_EXIT_CODE,
  collectWatchedSourceFiles,
  findFilesChangedSince,
} from "./code-freshness";

async function scratchRepo(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "code-freshness-"));
  await mkdir(path.join(root, "lib/avatar"), { recursive: true });
  await mkdir(path.join(root, "lib/tts"), { recursive: true });
  await writeFile(path.join(root, "avatar-worker.ts"), "export {};");
  await writeFile(path.join(root, "lib/avatar/caption-worker.ts"), "export {};");
  await writeFile(path.join(root, "lib/avatar/caption-worker.test.ts"), "export {};");
  await writeFile(path.join(root, "lib/storage.ts"), "export {};");
  return root;
}

describe("collectWatchedSourceFiles", () => {
  it("includes worker entrypoints and library sources, excluding tests", async () => {
    const root = await scratchRepo();
    const files = await collectWatchedSourceFiles(root);
    const rel = files.map((f) => path.relative(root, f));
    expect(rel).toContain("avatar-worker.ts");
    expect(rel).toContain("lib/avatar/caption-worker.ts");
    expect(rel).toContain("lib/storage.ts");
    expect(rel).not.toContain("lib/avatar/caption-worker.test.ts");
  });
});

describe("findFilesChangedSince", () => {
  it("reports only files modified after the given time", async () => {
    const root = await scratchRepo();
    const files = await collectWatchedSourceFiles(root);
    const startedAt = Date.now();
    // Pin every file to before the baseline (fs timestamp rounding can
    // otherwise land a just-written file a hair after Date.now()).
    const past = new Date(startedAt - 60_000);
    for (const file of files) {
      await utimes(file, past, past).catch(() => {});
    }
    expect(await findFilesChangedSince(files, startedAt)).toEqual([]);

    const target = path.join(root, "lib/avatar/caption-worker.ts");
    const future = new Date(startedAt + 10_000);
    await utimes(target, future, future);
    expect(await findFilesChangedSince(files, startedAt)).toEqual([target]);
  });

  it("uses exit code 75 for code-change restarts", () => {
    expect(CODE_CHANGE_EXIT_CODE).toBe(75);
  });
});
