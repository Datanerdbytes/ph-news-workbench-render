import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Sql,
  attemptStillOwnsJob,
  bootstrapYtdlp,
  canRunYtdlp,
  claimNextJob,
  blobFileName,
  buildYtdlpArgs,
  contentTypeFor,
  downloadRoot,
  idlePollDelayMs,
  isLocalDatabaseUrl,
  logLine,
  parseOutputLine,
  pythonExecutable,
  QUALITY_FORMATS,
  shouldHoldSleepGuard,
  sleepGuardArgs,
  SLEEP_GUARD_LEASE_SECONDS,
} from "./download-worker";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("pythonExecutable", () => {
  it("honors YTDLP_PYTHON", () => {
    vi.stubEnv("YTDLP_PYTHON", "/custom/python");
    expect(pythonExecutable()).toBe("/custom/python");
  });

  it("falls back to the YT_DLP venv", () => {
    vi.stubEnv("YTDLP_PYTHON", "");
    expect(pythonExecutable()).toContain(path.join("YT_DLP", "my_venv"));
  });
});

describe("downloadRoot", () => {
  it("honors VIDEO_DOWNLOADER_ROOT", () => {
    vi.stubEnv("VIDEO_DOWNLOADER_ROOT", "/tmp/videos");
    expect(downloadRoot()).toBe("/tmp/videos");
  });

  it("defaults to ~/Downloads/VideoDownloader", () => {
    vi.stubEnv("VIDEO_DOWNLOADER_ROOT", "");
    expect(downloadRoot()).toBe(path.join(process.env.HOME ?? "", "Downloads", "VideoDownloader"));
  });
});

describe("idlePollDelayMs", () => {
  it("uses the fast schedule only for local database hosts", () => {
    expect(isLocalDatabaseUrl("postgresql://postgres:5432/phnews")).toBe(true);
    expect(isLocalDatabaseUrl("postgresql://localhost:5432/phnews")).toBe(true);
    expect(isLocalDatabaseUrl("postgresql://ep-example.neon.tech/phnews")).toBe(false);
  });

  it("polls local databases quickly without keeping remote databases awake", () => {
    expect(idlePollDelayMs(0, true)).toBe(10_000);
    expect(idlePollDelayMs(1, true)).toBe(30_000);
    expect(idlePollDelayMs(100, true)).toBe(30_000);

    expect(idlePollDelayMs(0, false)).toBe(10_000);
    expect(idlePollDelayMs(1, false)).toBe(30_000);
    expect(idlePollDelayMs(2, false)).toBe(120_000);
    expect(idlePollDelayMs(100, false)).toBe(300_000);
  });
});

describe("logLine", () => {
  it("prefixes every line with an ISO timestamp so outages can be dated", () => {
    const writes: string[] = [];
    const original = console.log;
    console.log = (line: string) => writes.push(line);
    try {
      logLine("info", "hello");
    } finally {
      console.log = original;
    }
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z hello$/);
  });
});

describe("bootstrapYtdlp", () => {
  it("never touches a custom interpreter chosen via YTDLP_PYTHON", async () => {
    vi.stubEnv("YTDLP_PYTHON", "/custom/python");
    await expect(bootstrapYtdlp()).resolves.toBe(false);
  });
});

describe("shouldHoldSleepGuard", () => {
  it("holds the Mac awake while downloads are active or pending", () => {
    expect(
      shouldHoldSleepGuard({ activeJobs: 1, claimedThisLoop: false, ytdlpReady: true, hasQueuedJobs: false })
    ).toBe(true);
    expect(
      shouldHoldSleepGuard({ activeJobs: 0, claimedThisLoop: true, ytdlpReady: true, hasQueuedJobs: false })
    ).toBe(true);
    expect(
      shouldHoldSleepGuard({ activeJobs: 0, claimedThisLoop: false, ytdlpReady: false, hasQueuedJobs: true })
    ).toBe(true);
  });

  it("releases the Mac when there is no pending or active work", () => {
    expect(
      shouldHoldSleepGuard({ activeJobs: 0, claimedThisLoop: false, ytdlpReady: true, hasQueuedJobs: false })
    ).toBe(false);
    // An outage holds the Mac only when it is actually holding work back.
    expect(
      shouldHoldSleepGuard({ activeJobs: 0, claimedThisLoop: false, ytdlpReady: false, hasQueuedJobs: false })
    ).toBe(false);
  });
});

describe("sleepGuardArgs", () => {
  it("prevents idle sleep for a bounded lease", () => {
    expect(sleepGuardArgs(SLEEP_GUARD_LEASE_SECONDS)).toEqual([
      "-i",
      "-t",
      String(SLEEP_GUARD_LEASE_SECONDS),
    ]);
    expect(SLEEP_GUARD_LEASE_SECONDS).toBeGreaterThan(0);
  });
});

describe("canRunYtdlp", () => {
  it("is true when the python can run yt_dlp", async () => {
    expect(await canRunYtdlp("/usr/bin/true")).toBe(true);
  });

  it("is false when yt_dlp exits nonzero", async () => {
    expect(await canRunYtdlp("/usr/bin/false")).toBe(false);
  });

  it("is false when the python cannot start", async () => {
    expect(await canRunYtdlp("/nonexistent/python-for-tests")).toBe(false);
  });
});

describe("buildYtdlpArgs", () => {
  it("builds the mp4 merge command with a per-job output template", () => {
    const args = buildYtdlpArgs(QUALITY_FORMATS["720"], "/dl/YouTube/job-1", "https://youtu.be/abc");
    expect(args.slice(0, 2)).toEqual(["-m", "yt_dlp"]);
    expect(args).toContain("--no-playlist");
    expect(args).toContain("--progress");
    expect(args).toContain("--newline");
    expect(args[args.indexOf("--format") + 1]).toBe(QUALITY_FORMATS["720"]);
    expect(args[args.indexOf("--merge-output-format") + 1]).toBe("mp4");
    expect(args[args.indexOf("--output") + 1]).toBe(
      path.join("/dl/YouTube/job-1", "%(title).180B [%(id)s].%(ext)s")
    );
    expect(args[args.indexOf("--print") + 1]).toBe("after_move:filepath");
    expect(args.at(-1)).toBe("https://youtu.be/abc");
  });

  it("has a format for every supported quality", () => {
    expect(Object.keys(QUALITY_FORMATS).sort()).toEqual(["1080", "480", "720", "best"]);
  });
});

describe("contentTypeFor", () => {
  it("maps video extensions", () => {
    expect(contentTypeFor("clip.mp4")).toBe("video/mp4");
    expect(contentTypeFor("clip.WEBM")).toBe("video/webm");
    expect(contentTypeFor("clip.mkv")).toBe("video/x-matroska");
    expect(contentTypeFor("clip.mov")).toBe("video/quicktime");
    expect(contentTypeFor("clip.unknown")).toBe("video/mp4");
  });
});

describe("blobFileName", () => {
  it("strips characters Vercel Blob would percent-encode in the download name", () => {
    expect(blobFileName("Me at the zoo [jNQXAC9IVRw].mp4")).toBe(
      "Me_at_the_zoo_jNQXAC9IVRw.mp4"
    );
    expect(blobFileName("clip.mp4")).toBe("clip.mp4");
    expect(blobFileName("a  b??c.webm")).toBe("a_b_c.webm");
  });
});

describe("parseOutputLine", () => {
  const dir = path.resolve("/dl/YouTube/job-1");

  it("maps yt-dlp phases to status messages", () => {
    expect(parseOutputLine("[youtube] Extracting URL: https://youtu.be/abc", "YouTube", dir).statusMessage)
      .toBe("Opening video link…");
    expect(parseOutputLine("[youtube] Downloading webpage", "YouTube", dir).statusMessage)
      .toBe("Connecting to YouTube…");
    expect(parseOutputLine("[info] Downloading format JSON metadata", "YouTube", dir).statusMessage)
      .toBe("Checking video details…");
    expect(parseOutputLine("[info] Downloading m3u8 manifest", "YouTube", dir).statusMessage)
      .toBe("Preparing video streams…");
    expect(parseOutputLine("[download] Destination: /dl/YouTube/job-1/clip.mp4", "YouTube", dir))
      .toMatchObject({ status: "downloading", statusMessage: "Downloading video…" });
    expect(parseOutputLine("[Merger] Merging formats into clip.mp4", "YouTube", dir))
      .toMatchObject({ status: "finalizing", statusMessage: "Finishing video…" });
  });

  it("extracts and clamps progress", () => {
    expect(parseOutputLine("[download]  42.5% of 10MiB", "YouTube", dir)).toMatchObject({
      status: "downloading",
      progress: 42.5,
      statusMessage: "Downloading video…",
    });
    expect(parseOutputLine("[download] 150% done", "YouTube", dir).progress).toBe(100);
  });

  it("captures the final file path only inside the job directory", () => {
    const inside = path.join(dir, "clip.mp4");
    expect(parseOutputLine(inside, "YouTube", dir).filePath).toBe(inside);
    expect(parseOutputLine("/etc/passwd", "YouTube", dir).filePath).toBeUndefined();
    expect(parseOutputLine("relative/path.mp4", "YouTube", dir).filePath).toBeUndefined();
  });

  it("ignores empty lines", () => {
    expect(parseOutputLine("", "YouTube", dir)).toEqual({});
  });
});

describe("attemptStillOwnsJob", () => {
  it("confirms the attempt that still owns the job", async () => {
    const sql: Sql = ((_strings: TemplateStringsArray, ...values: unknown[]) => {
      expect(values).toEqual(["job-1"]);
      return Promise.resolve([{ attempts: 3 }]);
    }) as unknown as Sql;
    expect(await attemptStillOwnsJob(sql, "job-1", 3)).toBe(true);
    expect(await attemptStillOwnsJob(sql, "job-1", 2)).toBe(false);
  });

  it("treats an unknown job as not owned", async () => {
    const sql: Sql = (() => Promise.resolve([])) as unknown as Sql;
    expect(await attemptStillOwnsJob(sql, "job-missing", 1)).toBe(false);
  });

  it("propagates a query failure instead of treating it as lost ownership", async () => {
    const sql: Sql = (() => {
      throw new Error("down");
    }) as unknown as Sql;
    // A transient DB blip is NOT proof another attempt won. Returning false
    // here would send the caller down the "lost ownership" path, which
    // deletes the upload this attempt just completed. The failure must
    // surface so the caller's catch preserves the upload.
    await expect(attemptStillOwnsJob(sql, "job-1", 1)).rejects.toThrow("down");
  });
});

describe("claimNextJob", () => {
  it("returns the claimed attempt under the name used by ownership checks", async () => {
    const sql = ((strings: TemplateStringsArray) => {
      const query = strings.join("?");
      if (query.includes("RETURNING")) {
        // Model the column name returned by PostgreSQL, not the TypeScript assertion.
        const field = /attempts AS "([^"]+)"/.exec(query)?.[1] ?? "attempts";
        return Promise.resolve([{ id: "job-1", [field]: 2 }]);
      }
      return Promise.resolve([{ attempts: 2 }]);
    }) as unknown as Sql;
    const job = await claimNextJob(sql, "worker-1");
    expect(job?.attemptNumber).toBe(2);
    expect(await attemptStillOwnsJob(sql, job!.id, job!.attemptNumber)).toBe(true);
  });
});
