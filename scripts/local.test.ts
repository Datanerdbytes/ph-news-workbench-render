import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildLocalEnv,
  findUntrackedWorkers,
  isPidAlive,
  parseProcessTable,
  parseWorkerProcesses,
  pidFilePath,
  readPidFile,
  serviceDefinitions,
  stopService,
  storageDataUsage,
  writePidFile,
} from "./local.mjs";

const scratchDirs: string[] = [];
afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "local-supervisor-"));
  scratchDirs.push(dir);
  return dir;
}

describe("buildLocalEnv", () => {
  const rootDir = "/repo";

  it("forces the local storage driver and a localhost auth surface", () => {
    const env = buildLocalEnv({
      rootDir,
      port: 3100,
      processEnv: {},
      fileEnv: { BETTER_AUTH_SECRET: "s3cr3t" },
    });
    expect(env.STORAGE_DRIVER).toBe("local");
    expect(env.NEXT_PUBLIC_STORAGE_DRIVER).toBe("local");
    expect(env.LOCAL_STORAGE_DIR).toBe(join(rootDir, "storage-data"));
    expect(env.BETTER_AUTH_URL).toBe("http://localhost:3100");
    expect(env.BETTER_AUTH_TRUSTED_ORIGINS).toBe("http://localhost:3100");
    expect(env.BETTER_AUTH_SECRET).toBe("s3cr3t");
  });

  it("keeps existing trusted origins, appends localhost once, and honors explicit overrides", () => {
    const env = buildLocalEnv({
      rootDir,
      port: 3100,
      processEnv: { LOCAL_STORAGE_DIR: "/custom/data" },
      fileEnv: {
        BETTER_AUTH_TRUSTED_ORIGINS: "https://app.example.com, http://localhost:3100",
        LOCAL_STORAGE_DIR: "/from-file",
      },
    });
    expect(env.LOCAL_STORAGE_DIR).toBe("/custom/data");
    expect(env.BETTER_AUTH_TRUSTED_ORIGINS).toBe(
      "https://app.example.com,http://localhost:3100",
    );
  });

  it("prefers process env over the env file", () => {
    const env = buildLocalEnv({
      rootDir,
      port: 3101,
      processEnv: { BETTER_AUTH_SECRET: "from-process" },
      fileEnv: { BETTER_AUTH_SECRET: "from-file", DATABASE_URL: "postgres://file" },
    });
    expect(env.BETTER_AUTH_SECRET).toBe("from-process");
    expect(env.DATABASE_URL).toBe("postgres://file");
    expect(env.BETTER_AUTH_URL).toBe("http://localhost:3101");
  });
});

describe("serviceDefinitions", () => {
  it("defines web, avatar, and download services in the repo root", () => {
    const env = buildLocalEnv({ rootDir: "/repo", port: 3100, processEnv: {}, fileEnv: {} });
    const services = serviceDefinitions("/repo", env);
    expect(services.map((s) => s.name)).toEqual(["web", "avatar", "download"]);
    for (const service of services) {
      expect(service.cwd).toBe("/repo");
      expect(service.env.STORAGE_DRIVER).toBe("local");
    }
    const web = services.find((s) => s.name === "web")!;
    expect(web.args.join(" ")).toContain("next");
    expect(web.args.join(" ")).toContain("3100");
    const avatar = services.find((s) => s.name === "avatar")!;
    expect(avatar.args.join(" ")).toContain("avatar-worker.ts");
    // Workers run under the restart-on-code-change wrapper.
    expect(avatar.args[0]).toContain("worker-supervise.mjs");
    const download = services.find((s) => s.name === "download")!;
    expect(download.args[0]).toContain("worker-supervise.mjs");
    expect(download.args.join(" ")).toContain("download-worker.ts");
  });

  it("detects untracked worker processes from ps output", () => {
    const psOutput = [
      "  100     1 node /repo/avatar-worker.ts",
      "  300     1 node /repo/download-worker.ts",
      "  400     1 /usr/bin/python3 -m yt_dlp",
      "  500     1 node /repo/scripts/worker-supervise.mjs -- tsx /repo/avatar-worker.ts",
      "  501   500 node /repo/node_modules/.bin/tsx /repo/avatar-worker.ts",
      "  502   501 node --import tsx /repo/avatar-worker.ts",
    ].join("\n");
    const processes = parseWorkerProcesses(psOutput);
    expect(processes.map((p) => [p.pid, p.kind])).toEqual([
      [100, "avatar"],
      [300, "download"],
      [500, "avatar"],
      [501, "avatar"],
      [502, "avatar"],
    ]);
    // Tracked supervisor 500 owns descendants 501 and 502 (tsx shim chain);
    // the two launchd-style workers (ppid 1) are untracked.
    const parentByPid = new Map(
      parseProcessTable(psOutput).map((row) => [row.pid, row.ppid]),
    );
    expect(findUntrackedWorkers(processes, [500], parentByPid).map((p: { pid: number }) => p.pid)).toEqual([
      100, 300,
    ]);
    expect(findUntrackedWorkers(processes, [100, 300, 500], parentByPid)).toEqual([]);
  });
});

describe("pid files and stopService", () => {
  it("round-trips a pid file and reports dead pids", async () => {
    const root = scratch();
    writePidFile(root, "web", 4242);
    expect(pidFilePath(root, "web")).toBe(join(root, "storage-data", "pids", "web.pid"));
    expect(readPidFile(root, "web")).toBe(4242);
    expect(readPidFile(root, "missing")).toBeNull();
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(999_999_999)).toBe(false);
  });

  it("stopService terminates a spawned service process group", async () => {
    const root = scratch();
    const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    child.unref();
    writePidFile(root, "web", child.pid!);
    expect(isPidAlive(child.pid!)).toBe(true);

    await stopService(root, "web", "sleep");

    expect(isPidAlive(child.pid!)).toBe(false);
    expect(readPidFile(root, "web")).toBeNull();
  });

  it("stopService refuses to kill a recycled pid that is not the service", async () => {
    const root = scratch();
    const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    child.unref();
    writePidFile(root, "web", child.pid!);

    await stopService(root, "web", "definitely-not-the-sleep-command");

    expect(isPidAlive(child.pid!)).toBe(true);
    expect(readPidFile(root, "web")).toBeNull();
    process.kill(child.pid!, "SIGKILL");
  });
});

describe("storageDataUsage", () => {
  it("sums file sizes by area under storage-data", () => {
    const root = scratch();
    mkdirSync(join(root, "storage-data", "compose"), { recursive: true });
    mkdirSync(join(root, "storage-data", "avatars", "job-1"), { recursive: true });
    mkdirSync(join(root, "storage-data", "logs"), { recursive: true });
    writeFileSync(join(root, "storage-data", "compose", "a.mp4"), Buffer.alloc(100));
    writeFileSync(join(root, "storage-data", "avatars", "job-1", "b.webm"), Buffer.alloc(50));
    writeFileSync(join(root, "storage-data", "logs", "web.log"), Buffer.alloc(10));

    expect(storageDataUsage(root)).toEqual({
      totalBytes: 160,
      areas: { avatars: 50, compose: 100, logs: 10 },
    });
  });

  it("reports zeros when storage-data does not exist yet", () => {
    expect(storageDataUsage(scratch())).toEqual({ totalBytes: 0, areas: {} });
  });
});
