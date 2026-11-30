import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const VIDEO_ID = "dQw4w9WgXcQ";

describe.skipIf(!process.env.DATABASE_URL)("YouTube transcript store", () => {
  let sql: typeof import("@/lib/db").sql;
  let claimYouTubeTranscript: typeof import("./store").claimYouTubeTranscript;
  let completeYouTubeTranscript: typeof import("./store").completeYouTubeTranscript;
  let failYouTubeTranscript: typeof import("./store").failYouTubeTranscript;
  let getYouTubeTranscript: typeof import("./store").getYouTubeTranscript;
  let deleteYouTubeTranscript: typeof import("./store").deleteYouTubeTranscript;
  let listYouTubeTranscripts: typeof import("./store").listYouTubeTranscripts;
  let userId: string;
  let workspaceId: string;
  let otherWorkspaceId: string;

  beforeAll(async () => {
    ({ sql } = await import("@/lib/db"));
    ({
      claimYouTubeTranscript,
      completeYouTubeTranscript,
      failYouTubeTranscript,
      getYouTubeTranscript,
      deleteYouTubeTranscript,
      listYouTubeTranscripts,
    } = await import("./store"));
  });

  beforeEach(async () => {
    vi.stubEnv("YOUTUBE_TRANSCRIPT_DAILY_CREDITS", "20");
    userId = randomUUID();
    workspaceId = randomUUID();
    otherWorkspaceId = randomUUID();
    await sql`
      INSERT INTO "user" (id, name, email)
      VALUES (${userId}, ${`Transcript ${userId}`}, ${`${userId}@example.test`})`;
    await sql`
      INSERT INTO workspaces (id, name, owner_id)
      VALUES
        (${workspaceId}, 'Transcript workspace', ${userId}),
        (${otherWorkspaceId}, 'Other transcript workspace', ${userId})`;
  });

  afterEach(async () => {
    await sql`DELETE FROM workspaces WHERE id IN (${workspaceId}, ${otherWorkspaceId})`;
    await sql`DELETE FROM "user" WHERE id = ${userId}`;
    vi.unstubAllEnvs();
  });

  function claim(videoId = VIDEO_ID, workspace = workspaceId) {
    return claimYouTubeTranscript({
      workspaceId: workspace,
      userId,
      videoId,
      sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
    });
  }

  function result(videoId = VIDEO_ID) {
    return {
      videoId,
      language: "en",
      metadata: {
        title: "A captioned video",
        authorName: null,
        authorUrl: null,
        thumbnailUrl: null,
      },
      segments: [{ text: "Hello", start: 0, duration: 1 }],
      durationSeconds: 1,
      lengthText: "0:01",
      providerCacheStatus: null,
    };
  }

  async function usage(workspace = workspaceId) {
    const rows = await sql`
      SELECT credits_reserved
      FROM youtube_transcript_usage_daily
      WHERE workspace_id = ${workspace}
        AND day = (now() AT TIME ZONE 'utc')::date`;
    return Number(rows[0]?.credits_reserved ?? 0);
  }

  it("returns a cached transcript without reserving another credit", async () => {
    const first = await claim();
    expect(first.kind).toBe("claimed");
    if (first.kind !== "claimed") throw new Error("expected a claim");
    await completeYouTubeTranscript({
      id: first.row.id,
      workspaceId,
      claimToken: first.claimToken,
      result: result(),
    });

    const second = await claim();

    expect(second.kind).toBe("cached");
    expect(await usage()).toBe(1);
    const rows = await sql`
      SELECT id FROM youtube_transcripts
      WHERE workspace_id = ${workspaceId} AND video_id = ${VIDEO_ID}`;
    expect(rows).toHaveLength(1);
  });

  it("allows only one of two concurrent duplicate submissions", async () => {
    const results = await Promise.all([claim(), claim()]);

    expect(results.map((item) => item.kind).sort()).toEqual(["claimed", "in_progress"]);
    expect(await usage()).toBe(1);
    const rows = await sql`
      SELECT id, attempts FROM youtube_transcripts
      WHERE workspace_id = ${workspaceId} AND video_id = ${VIDEO_ID}`;
    expect(rows).toHaveLength(1);
    expect(rows[0].attempts).toBe(1);
  });

  it("fences stale claim tokens when a stale extraction is retried", async () => {
    const first = await claim();
    if (first.kind !== "claimed") throw new Error("expected a claim");
    await sql`
      UPDATE youtube_transcripts
      SET updated_at = now() - interval '3 minutes'
      WHERE id = ${first.row.id}`;

    const second = await claim();
    expect(second.kind).toBe("claimed");
    if (second.kind !== "claimed") throw new Error("expected a retry claim");
    expect(second.row.attempts).toBe(2);

    await expect(
      completeYouTubeTranscript({
        id: first.row.id,
        workspaceId,
        claimToken: first.claimToken,
        result: result(),
      }),
    ).resolves.toBeNull();
    await expect(
      completeYouTubeTranscript({
        id: second.row.id,
        workspaceId,
        claimToken: second.claimToken,
        result: result(),
      }),
    ).resolves.toMatchObject({ id: first.row.id, status: "done" });
    expect(await usage()).toBe(2);
  });

  it("isolates the same video and transcript ids by workspace", async () => {
    const first = await claim();
    const second = await claim(VIDEO_ID, otherWorkspaceId);
    expect(first.kind).toBe("claimed");
    expect(second.kind).toBe("claimed");
    if (first.kind !== "claimed" || second.kind !== "claimed") {
      throw new Error("expected two claims");
    }

    await expect(getYouTubeTranscript(first.row.id, otherWorkspaceId)).resolves.toBeNull();
    await expect(getYouTubeTranscript(second.row.id, workspaceId)).resolves.toBeNull();
    expect(await usage(workspaceId)).toBe(1);
    expect(await usage(otherWorkspaceId)).toBe(1);
  });

  it("enforces the daily credit cap atomically", async () => {
    vi.stubEnv("YOUTUBE_TRANSCRIPT_DAILY_CREDITS", "1");

    expect((await claim()).kind).toBe("claimed");
    expect(await claim("abcdefghijk")).toEqual({ kind: "quota_exceeded" });
    expect(await usage()).toBe(1);
  });

  it("reports quota exhaustion instead of in-progress for a stale claim", async () => {
    vi.stubEnv("YOUTUBE_TRANSCRIPT_DAILY_CREDITS", "1");
    const first = await claim();
    if (first.kind !== "claimed") throw new Error("expected a claim");
    await sql`
      UPDATE youtube_transcripts
      SET updated_at = now() - interval '3 minutes'
      WHERE id = ${first.row.id}`;

    expect(await claim()).toEqual({ kind: "quota_exceeded" });
    expect(await usage()).toBe(1);
  });

  it("releases definite no-credit failures and permits an explicit retry", async () => {
    const first = await claim();
    if (first.kind !== "claimed") throw new Error("expected a claim");
    await failYouTubeTranscript({
      id: first.row.id,
      workspaceId,
      claimToken: first.claimToken,
      code: "no_captions",
      message: "No captions.",
      mayHaveChargedCredit: false,
    });
    expect(await usage()).toBe(0);

    const retry = await claim();
    expect(retry.kind).toBe("claimed");
    if (retry.kind === "claimed") expect(retry.row.attempts).toBe(2);
    expect(await usage()).toBe(1);
  });

  it("retains ambiguous provider failures against the daily cap", async () => {
    const first = await claim();
    if (first.kind !== "claimed") throw new Error("expected a claim");
    await failYouTubeTranscript({
      id: first.row.id,
      workspaceId,
      claimToken: first.claimToken,
      code: "provider_error",
      message: "Provider unavailable.",
      mayHaveChargedCredit: true,
    });

    expect(await usage()).toBe(1);
    expect((await claim()).kind).toBe("claimed");
    expect(await usage()).toBe(2);
  });

  it("rejects deleting in-flight transcripts and returns summary-only history", async () => {
    const first = await claim();
    if (first.kind !== "claimed") throw new Error("expected a claim");
    await expect(deleteYouTubeTranscript(first.row.id, workspaceId)).resolves.toBe(false);
    await completeYouTubeTranscript({
      id: first.row.id,
      workspaceId,
      claimToken: first.claimToken,
      result: result(),
    });

    const history = await listYouTubeTranscripts(workspaceId);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ id: first.row.id, kind: "transcript", status: "done" });
    expect(typeof history[0].createdAt).toBe("number");
    expect(history[0]).not.toHaveProperty("segments");
    expect(history[0]).not.toHaveProperty("plainText");
    await expect(deleteYouTubeTranscript(first.row.id, workspaceId)).resolves.toBe(true);
    await expect(getYouTubeTranscript(first.row.id, workspaceId)).resolves.toBeNull();
  });
});
