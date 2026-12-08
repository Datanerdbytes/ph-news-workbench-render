import { describe, expect, it, vi } from "vitest";
import type { NeonQueryFunction } from "@neondatabase/serverless";
import {
  missingTables,
  missingColumns,
  verifySchema,
  REQUIRED_TABLES,
  REQUIRED_COLUMNS,
} from "./verify-production-schema.mjs";

/**
 * Wrap vi.fn() as a NeonQueryFunction. The extra properties on the real
 * client (query, unsafe, transaction) are never called by verifySchema.
 */
function makeSql(
  ...results: Array<Array<{ table_name: string; column_name?: string }>>
): NeonQueryFunction<false, false> {
  const fn = vi.fn();
  for (const rows of results) fn.mockResolvedValueOnce(rows);
  return fn as unknown as NeonQueryFunction<false, false>;
}

describe("missingTables", () => {
  it("returns empty when all required tables are present", () => {
    const rows = REQUIRED_TABLES.map((t) => ({ table_name: t }));
    expect(missingTables(rows)).toEqual([]);
  });

  it("returns missing table names", () => {
    const rows = REQUIRED_TABLES.filter((t) => t !== "workspaces").map((t) => ({
      table_name: t,
    }));
    expect(missingTables(rows)).toContain("workspaces");
  });

  it("returns all tables when none are present", () => {
    expect(missingTables([])).toEqual(REQUIRED_TABLES);
  });
});

describe("missingColumns", () => {
  it("returns empty when all required columns are present", () => {
    const rows = REQUIRED_COLUMNS.map(([t, c]) => ({
      table_name: t,
      column_name: c,
    }));
    expect(missingColumns(rows)).toEqual([]);
  });

  it("returns missing column paths", () => {
    const rows = REQUIRED_COLUMNS.filter(
      ([t, c]) => !(t === "youtube_transcripts" && c === "segments"),
    ).map(([t, c]) => ({ table_name: t, column_name: c }));
    expect(missingColumns(rows)).toContain("youtube_transcripts.segments");
  });
});

describe("verifySchema", () => {
  it("resolves when schema is complete", async () => {
    const sql = makeSql(
      REQUIRED_TABLES.map((t) => ({ table_name: t })),
      REQUIRED_COLUMNS.map(([t, c]) => ({ table_name: t, column_name: c })),
    );
    await expect(verifySchema(sql)).resolves.toBeUndefined();
  });

  it("throws on missing table", async () => {
    const sql = makeSql(
      REQUIRED_TABLES.filter((t) => t !== "download_jobs").map((t) => ({
        table_name: t,
      })),
    );
    await expect(verifySchema(sql)).rejects.toThrow("download_jobs");
  });

  it("throws on missing column", async () => {
    const sql = makeSql(
      REQUIRED_TABLES.map((t) => ({ table_name: t })),
      REQUIRED_COLUMNS.filter(
        ([t, c]) => !(t === "live_streams" && c === "pump_status"),
      ).map(([t, c]) => ({ table_name: t, column_name: c })),
    );
    await expect(verifySchema(sql)).rejects.toThrow("live_streams.pump_status");
  });
});
