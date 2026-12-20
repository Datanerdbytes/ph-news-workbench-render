// Fully-local stack supervisor (Phase 2 of docs/local-full-local-plan.md).
//
//   node scripts/local.mjs check            preflight (see check-local.mjs)
//   node scripts/local.mjs dev              web dev server only (foreground)
//   node scripts/local.mjs worker:avatar    avatar + caption worker (foreground)
//   node scripts/local.mjs worker:download  download worker (foreground)
//   node scripts/local.mjs start            all three, detached, pidfiles + logs
//   node scripts/local.mjs stop             stop the pidfile services
//   node scripts/local.mjs status           pidfiles + web HTTP probe + untracked-worker warning
//
// Workers exit 75 when their source files change under them and are
// restarted in place (worker-supervise wrapper here; launchd KeepAlive
// for the plist services), so a long-lived worker can never silently
// keep serving stale code after a deploy. Running BOTH this supervisor
// and the launchd workers at once still works (shared queues) but is
// redundant — `status` warns about the untracked duplicates.
//
// Local mode forces the local storage driver (STORAGE_DRIVER=local) and a
// localhost auth surface; DATABASE_URL comes from .env.local / the shell env
// (production Neon for Phase 2, or the local Docker Postgres). The web
// server's in-process scheduler fires due posts while it runs — scheduled
// publishing needs no separate cron locally.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnvText, runCheck } from "./check-local.mjs";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * On-disk usage of the local storage root, summed per top-level area
 * (avatars/, compose/, logs/, …). Staged uploads accumulate a fresh copy
 * per attach, so this is the number that silently grows — surfacing it in
 * `status` keeps it from being forgotten (and unbacked-up).
 */
export function storageDataUsage(rootDir) {
  const base = path.join(rootDir, "storage-data");
  const areas = {};
  let totalBytes = 0;
  let entries;
  try {
    entries = readdirSync(base, { withFileTypes: true });
  } catch {
    return { totalBytes: 0, areas };
  }
  for (const entry of entries) {
    const full = path.join(base, entry.name);
    let bytes = 0;
    if (entry.isDirectory()) {
      const stack = [full];
      while (stack.length > 0) {
        const current = stack.pop();
        let children = [];
        try {
          children = readdirSync(current, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const child of children) {
          const childPath = path.join(current, child.name);
          if (child.isDirectory()) {
            stack.push(childPath);
          } else if (child.isFile()) {
            try {
              bytes += statSync(childPath).size;
            } catch {
              // Vanished mid-walk (sweep deleting) — counts as gone.
            }
          }
        }
      }
    } else if (entry.isFile()) {
      try {
        bytes += statSync(full).size;
      } catch {
        // Vanished mid-walk — counts as gone.
      }
    }
    areas[entry.name] = bytes;
    totalBytes += bytes;
  }
  return { totalBytes, areas };
}

function formatBytes(bytes) {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${bytes} B`;
}

/**
 * @param {{ rootDir: string, port?: number, processEnv?: Record<string, string | undefined>, fileEnv?: Record<string, string | undefined> }} input
 * @returns {Record<string, string>}
 */
export function buildLocalEnv({ rootDir, port = 3100, processEnv = process.env, fileEnv = {} }) {
  const env = {};
  for (const [key, value] of Object.entries(fileEnv)) {
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(processEnv)) {
    if (value !== undefined) env[key] = value;
  }
  env.STORAGE_DRIVER = "local";
  env.NEXT_PUBLIC_STORAGE_DRIVER = "local";
  const configuredDir =
    processEnv.LOCAL_STORAGE_DIR || fileEnv.LOCAL_STORAGE_DIR || path.join(rootDir, "storage-data");
  env.LOCAL_STORAGE_DIR = path.isAbsolute(configuredDir)
    ? configuredDir
    : path.resolve(rootDir, configuredDir);
  const origin = `http://localhost:${port}`;
  env.BETTER_AUTH_URL = origin;
  const origins = (env.BETTER_AUTH_TRUSTED_ORIGINS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (!origins.includes(origin)) origins.push(origin);
  env.BETTER_AUTH_TRUSTED_ORIGINS = origins.join(",");
  return env;
}

export function serviceDefinitions(rootDir, env, port = 3100) {
  const preload = path.join(rootDir, "scripts/neon-local.mjs");
  const envFileArg = existsSync(path.join(rootDir, ".env.local"))
    ? [`--env-file=${path.join(rootDir, ".env.local")}`]
    : [];
  const workerEnv = { ...env, NODE_OPTIONS: `--import ${preload}` };
  // Workers exit 75 when their source changes under them (code-freshness);
  // the supervise wrapper restarts them on current code in place.
  const supervisePath = path.join(rootDir, "scripts/worker-supervise.mjs");
  const supervised = (command, args) => ({
    command: process.execPath,
    args: [supervisePath, "--", command, ...args],
  });
  return [
    {
      name: "web",
      marker: "next/dist/bin/next",
      command: process.execPath,
      args: [
        "--import",
        preload,
        path.join(rootDir, "node_modules/next/dist/bin/next"),
        "dev",
        "-p",
        String(port),
      ],
      cwd: rootDir,
      env: {
        ...env,
        NEON_LOCAL_NEXT_MODE: "development",
        NODE_OPTIONS: `--import ${preload}`,
      },
    },
    {
      name: "avatar",
      marker: "avatar-worker.ts",
      ...supervised(path.join(rootDir, "node_modules/.bin/tsx"), [
        ...envFileArg,
        "avatar-worker.ts",
      ]),
      cwd: rootDir,
      env: workerEnv,
    },
    {
      name: "download",
      marker: "download-worker.ts",
      ...supervised(process.execPath, [...envFileArg, "download-worker.ts"]),
      cwd: rootDir,
      env: workerEnv,
    },
  ];
}

export function pidFilePath(rootDir, name) {
  return path.join(rootDir, "storage-data", "pids", `${name}.pid`);
}

export function writePidFile(rootDir, name, pid) {
  const target = pidFilePath(rootDir, name);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${pid}\n`);
}

export function readPidFile(rootDir, name) {
  try {
    const pid = Number.parseInt(readFileSync(pidFilePath(rootDir, name), "utf8"), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === "EPERM";
  }
}

function killProcessGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

async function waitForDead(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !isPidAlive(pid);
}

/**
 * Confirm a pid still belongs to the expected service before signaling it:
 * pidfiles outlive crashes and pids get recycled, and killing an unrelated
 * process group on `stop` would be far worse than leaking a stale pidfile.
 */
export function pidMatchesMarker(pid, marker) {
  if (!marker) return true;
  try {
    const output = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
    });
    return output.includes(marker);
  } catch {
    return false;
  }
}

/**
 * Parse `ps -axo pid=,ppid=,command=` output into worker processes. Other
 * supervisors (launchd agents) can run the same worker entries against
 * the same queues; those are "untracked" here and at best duplicate work,
 * at worst run stale code until their freshness check restarts them.
 */
export function parseProcessTable(output) {
  const rows = [];
  for (const line of String(output).split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!match) continue;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] });
  }
  return rows;
}

export function parseWorkerProcesses(output) {
  const processes = [];
  for (const row of parseProcessTable(output)) {
    const kind = row.command.includes("avatar-worker.ts")
      ? "avatar"
      : row.command.includes("download-worker.ts")
        ? "download"
        : null;
    if (!kind) continue;
    processes.push({ ...row, kind });
  }
  return processes;
}

/**
 * Worker processes not owned by this supervisor: pid not tracked, and no
 * ancestor (via parentByPid, when given) is tracked either — supervised
 * workers run as grandchildren (wrapper → tsx shim → node loader), so a
 * one-level parent check would false-flag our own children.
 */
export function findUntrackedWorkers(processes, trackedPids, parentByPid) {
  const tracked = new Set(trackedPids);
  const isOwned = (pid, ppid) => {
    if (tracked.has(pid) || tracked.has(ppid)) return true;
    if (!parentByPid) return false;
    let cursor = ppid;
    for (let depth = 0; depth < 8 && cursor > 1; depth += 1) {
      if (tracked.has(cursor)) return true;
      cursor = parentByPid.get(cursor) ?? 0;
    }
    return false;
  };
  return processes.filter((p) => !isOwned(p.pid, p.ppid));
}

export async function stopService(rootDir, name, marker) {
  const pid = readPidFile(rootDir, name);
  if (!pid) return false;
  if (isPidAlive(pid) && !pidMatchesMarker(pid, marker)) {
    console.log(
      `[${name}] pid ${pid} does not look like this service; leaving it alone and clearing the stale pidfile`,
    );
    rmSync(pidFilePath(rootDir, name), { force: true });
    return true;
  }
  if (isPidAlive(pid)) {
    killProcessGroup(pid, "SIGTERM");
    if (!(await waitForDead(pid, 5000))) {
      killProcessGroup(pid, "SIGKILL");
      await waitForDead(pid, 2000);
    }
  }
  rmSync(pidFilePath(rootDir, name), { force: true });
  return true;
}

function loadFileEnv(rootDir) {
  const envPath = path.join(rootDir, ".env.local");
  return existsSync(envPath) ? parseEnvText(readFileSync(envPath, "utf8")) : {};
}

function runForeground(definition) {
  return new Promise((resolve) => {
    const child = spawn(definition.command, definition.args, {
      cwd: definition.cwd,
      env: definition.env,
      stdio: "inherit",
    });
    const forward = (signal) => {
      try {
        child.kill(signal);
      } catch {
        // Child already exited.
      }
    };
    process.on("SIGINT", forward);
    process.on("SIGTERM", forward);
    child.on("error", (error) => {
      console.error(`[${definition.name}] failed to start: ${error.message}`);
      resolve(1);
    });
    child.on("exit", (code, signal) => {
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}

async function main() {
  const command = process.argv[2] || "status";
  const rootDir = repoRoot;
  const port = Number.parseInt(process.env.LOCAL_PORT || "3100", 10) || 3100;
  const env = buildLocalEnv({
    rootDir,
    port,
    processEnv: process.env,
    fileEnv: loadFileEnv(rootDir),
  });
  const definitions = serviceDefinitions(rootDir, env, port);
  const byName = new Map(definitions.map((definition) => [definition.name, definition]));

  if (command === "check") {
    process.exitCode = await runCheck(rootDir, { port });
    return;
  }
  if (command === "dev" || command === "worker:avatar" || command === "worker:download") {
    const name = command === "dev" ? "web" : command.slice("worker:".length);
    process.exitCode = await runForeground(byName.get(name));
    return;
  }
  if (command === "start") {
    mkdirSync(path.join(rootDir, "storage-data", "logs"), { recursive: true });
    mkdirSync(path.join(rootDir, "storage-data", "pids"), { recursive: true });
    for (const definition of definitions) {
      const existing = readPidFile(rootDir, definition.name);
      if (existing && isPidAlive(existing)) {
        console.log(`[${definition.name}] already running (pid ${existing})`);
        continue;
      }
      const logPath = path.join(rootDir, "storage-data", "logs", `${definition.name}.log`);
      const fd = openSync(logPath, "a");
      const child = spawn(definition.command, definition.args, {
        cwd: definition.cwd,
        env: definition.env,
        detached: true,
        stdio: ["ignore", fd, fd],
      });
      child.on("error", (error) => {
        console.error(`[${definition.name}] failed to start: ${error.message}`);
        if (child.pid && readPidFile(rootDir, definition.name) === child.pid) {
          rmSync(pidFilePath(rootDir, definition.name), { force: true });
        }
      });
      if (!child.pid) {
        console.log(`[${definition.name}] could not be started (see log ${logPath})`);
        continue;
      }
      child.unref();
      writePidFile(rootDir, definition.name, child.pid);
      console.log(`[${definition.name}] started (pid ${child.pid}, log ${logPath})`);
    }
    console.log(`Web app: http://localhost:${port} — stop with: npm run local:stop`);
    return;
  }
  if (command === "stop") {
    for (const definition of definitions) {
      if (await stopService(rootDir, definition.name, definition.marker)) {
        console.log(`[${definition.name}] stopped`);
      } else {
        console.log(`[${definition.name}] not running`);
      }
    }
    return;
  }
  if (command === "status") {
    for (const definition of definitions) {
      const pid = readPidFile(rootDir, definition.name);
      const alive = pid !== null && isPidAlive(pid);
      console.log(
        `[${definition.name}] ${alive ? `running (pid ${pid})` : pid ? "stale pidfile" : "not running"}`,
      );
    }
    try {
      const psOutput = execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
        encoding: "utf8",
      });
      const trackedPids = definitions
        .map((definition) => readPidFile(rootDir, definition.name))
        .filter((pid) => pid !== null);
      const parentByPid = new Map(
        parseProcessTable(psOutput).map((row) => [row.pid, row.ppid]),
      );
      const foreign = findUntrackedWorkers(
        parseWorkerProcesses(psOutput),
        trackedPids,
        parentByPid,
      );
      if (foreign.length > 0) {
        console.log(
          `[workers] WARNING: ${foreign.length} untracked worker process(es) (${foreign
            .map((w) => `${w.kind} pid ${w.pid}`)
            .join(", ")}) share the same queues. They restart on code changes, ` +
            `but prefer running only one supervisor (this one or launchd), not both.`,
        );
      }
    } catch {
      // ps unavailable: status without the duplicate check.
    }
    try {
      const response = await fetch(`http://localhost:${port}/login`, {
        signal: AbortSignal.timeout(3000),
        redirect: "manual",
      });
      console.log(`[web] http://localhost:${port}/login -> ${response.status}`);
    } catch {
      console.log(`[web] http://localhost:${port} unreachable`);
    }
    const usage = storageDataUsage(rootDir);
    if (usage.totalBytes > 0) {
      const areas = Object.entries(usage.areas)
        .filter(([, bytes]) => bytes > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([name, bytes]) => `${name} ${formatBytes(bytes)}`)
        .join(", ");
      console.log(
        `[storage] ${formatBytes(usage.totalBytes)} total (${areas}) — storage-data/ is not in git; back it up with the database`,
      );
    }
    return;
  }
  console.error(
    `Unknown command "${command}". Use: check | dev | worker:avatar | worker:download | start | stop | status`,
  );
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
