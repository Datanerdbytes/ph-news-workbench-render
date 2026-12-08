import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  createMultipartUploader: vi.fn(),
  del: vi.fn(),
  list: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("@vercel/blob", () => ({
  createMultipartUploader: mocks.createMultipartUploader,
  del: mocks.del,
  list: mocks.list,
}));

import {
  createWorkerDatabases,
  pollWorkerDatabase,
  requeueWorkerDatabase,
  workerDatabaseUrls,
  type Sql,
  type WorkerDatabase,
} from "./download-worker";

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn(() => true);
}

function database(name: string, sql: Sql): WorkerDatabase {
  return {
    name,
    sql,
    isLocal: name === "local",
    workerId: `worker-${name}`,
    active: new Map(),
    idleStep: 0,
    errorStep: 0,
    lastError: null,
    announcedYtdlpOutage: false,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("worker database configuration", () => {
  it("keeps production as the primary queue and adds an optional local queue", () => {
    vi.stubEnv("DATABASE_URL", "postgresql://ep-example.neon.tech/neondb");
    vi.stubEnv("LOCAL_DATABASE_URL", "postgresql://postgres:5432/phnews?sslmode=disable");
    const databases = createWorkerDatabases();
    expect(databases.map((entry) => entry.name)).toEqual(["primary", "local"]);
    expect(databases.map((entry) => entry.isLocal)).toEqual([false, true]);
    expect(databases[0].workerId).not.toBe(databases[1].workerId);
    expect(databases[0].active).not.toBe(databases[1].active);
  });

  it("does not create a duplicate queue for identical URLs", () => {
    vi.stubEnv("DATABASE_URL", " postgresql://localhost/phnews ");
    vi.stubEnv("LOCAL_DATABASE_URL", "postgresql://localhost/phnews");
    expect(workerDatabaseUrls()).toEqual(["postgresql://localhost/phnews"]);
  });

  it("rejects a remote URL configured as the local queue", () => {
    vi.stubEnv("DATABASE_URL", "postgresql://ep-example.neon.tech/neondb");
    vi.stubEnv("LOCAL_DATABASE_URL", "postgresql://other.example.net/neondb");
    expect(() => createWorkerDatabases()).toThrow("LOCAL_DATABASE_URL must use");
  });
});

describe("independent polling", () => {

  it("claims from the primary database while the local database is unavailable", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://ep-example.neon.tech/neondb");
    vi.stubEnv("LOCAL_DATABASE_URL", "postgresql://postgres/phnews");
    const databases = createWorkerDatabases();
    const local = vi.fn(() => Promise.reject(new Error("Docker is stopped"))) as unknown as Sql;
    let claimed = false;
    const primary = vi.fn((strings: TemplateStringsArray) => {
      if (strings.join("?").includes("FOR UPDATE SKIP LOCKED")) {
        if (claimed) return Promise.resolve([]);
        claimed = true;
        return Promise.resolve([{
          id: "prod-job",
          workspace_id: "ws-prod",
          platform: "YouTube",
          url: "https://example.com/video",
          quality: "best",
          attemptNumber: 1,
        }]);
      }
      return Promise.resolve([]);
    }) as unknown as Sql;
    databases[0].sql = primary;
    databases[1].sql = local;
    mocks.spawn.mockReturnValue(new FakeChild());
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const [prodResult, localResult] = await Promise.all([
        pollWorkerDatabase(databases[0], () => false),
        pollWorkerDatabase(databases[1], () => false),
      ]);
      expect(primary).toHaveBeenCalled();
      expect(databases[0].active.has("prod-job")).toBe(true);
      expect(databases[1].active.size).toBe(0);
      expect(prodResult.delay).toBe(3000);
      expect(localResult.delay).toBe(60_000);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining("[local] Queue poll failed"));
      await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalled());
      expect(mocks.spawn).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining(["https://example.com/video"]),
        expect.any(Object),
      );
    } finally {
      errors.mockRestore();
      databases[0].active.clear();
    }
  });

  it("keeps independent idle schedules", async () => {
    const sql = (() => Promise.resolve([])) as unknown as Sql;
    const primary = database("primary", sql);
    const local = database("local", sql);
    expect((await pollWorkerDatabase(primary, () => false)).delay).toBe(30_000);
    expect((await pollWorkerDatabase(local, () => false)).delay).toBe(10_000);
    expect((await pollWorkerDatabase(primary, () => false)).delay).toBe(120_000);
    expect((await pollWorkerDatabase(local, () => false)).delay).toBe(30_000);
  });

  it("checks cancellation against the database that owns the job", async () => {
    const localQueries: string[] = [];
    const primaryQueries: string[] = [];
    const localSql = ((strings: TemplateStringsArray) => {
      const query = strings.join("?");
      localQueries.push(query);
      if (query.includes("SELECT status FROM download_jobs")) {
        return Promise.resolve([{ status: "cancelled" }]);
      }
      return Promise.resolve([]);
    }) as unknown as Sql;
    const primarySql = ((strings: TemplateStringsArray) => {
      primaryQueries.push(strings.join("?"));
      return Promise.resolve([]);
    }) as unknown as Sql;
    const local = database("local", localSql);
    const primary = database("primary", primarySql);
    const child = new FakeChild();
    local.active.set("same-id", {
      attemptNumber: 1,
      child: child as unknown as import("node:child_process").ChildProcess,
      uploadController: null,
      cancelled: false,
      heartbeat: setInterval(() => {}, 60_000),
    });

    await pollWorkerDatabase(primary, () => false);
    expect(child.kill).not.toHaveBeenCalled();
    await pollWorkerDatabase(local, () => false);
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(primaryQueries.some((query) => query.includes("SELECT status FROM download_jobs"))).toBe(false);
    expect(localQueries.some((query) => query.includes("SELECT status FROM download_jobs"))).toBe(true);
  });

  it("requeues each database with its own worker id and tolerates an offline peer", async () => {
    const primarySql = vi.fn(() => Promise.resolve([])) as unknown as Sql;
    const localSql = vi.fn(() => Promise.reject(new Error("offline"))) as unknown as Sql;
    const primary = database("primary", primarySql);
    const local = database("local", localSql);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await Promise.all([requeueWorkerDatabase(primary), requeueWorkerDatabase(local)]);
      expect(primarySql).toHaveBeenCalledWith(expect.anything(), "worker-primary");
      expect(localSql).toHaveBeenCalledWith(expect.anything(), "worker-local");
      expect(errors).toHaveBeenCalledWith(expect.stringContaining("[local] Could not requeue active jobs"));
    } finally {
      errors.mockRestore();
    }
  });
});
