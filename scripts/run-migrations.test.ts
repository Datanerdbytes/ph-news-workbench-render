import { describe, expect, it } from "vitest";
import {
  discoverMigrations,
  pendingMigrations,
} from "./run-migrations.mjs";

describe("discoverMigrations", () => {
  it("finds every migrate-*.mjs, sorted, and tracks legacy .js separately", () => {
    const entries = [
      "migrate-workspaces.mjs",
      "migrate-auth2.js",
      "migrate-ai-model.mjs",
      "migrate-auth.js",
      "not-a-migration.mjs",
      "migrate-youtube-transcripts.mjs",
      "run-migrations.mjs",
    ];

    const { runnable, legacy } = discoverMigrations(entries);

    expect(runnable).toEqual([
      "migrate-ai-model.mjs",
      "migrate-workspaces.mjs",
      "migrate-youtube-transcripts.mjs",
    ]);
    expect(legacy).toEqual(["migrate-auth.js", "migrate-auth2.js"]);
  });

  it("returns empty lists for a directory without migrations", () => {
    expect(discoverMigrations(["README.md", "run-migrations.mjs"])).toEqual({
      runnable: [],
      legacy: [],
    });
  });
});

describe("pendingMigrations", () => {
  it("keeps run order and skips everything already applied", () => {
    const discovered = ["a.mjs", "b.mjs", "c.mjs"];

    expect(pendingMigrations(discovered, ["b.mjs"])).toEqual(["a.mjs", "c.mjs"]);
  });

  it("returns nothing when the tracking table already covers every file", () => {
    const discovered = ["a.mjs", "b.mjs"];

    expect(pendingMigrations(discovered, ["a.mjs", "b.mjs"])).toEqual([]);
  });

  it("ignores tracked names that no longer have a file", () => {
    expect(pendingMigrations(["a.mjs"], ["a.mjs", "deleted.mjs"])).toEqual([]);
  });
});
