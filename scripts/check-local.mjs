// Local-mode preflight: verifies this machine can run the workbench fully
// locally (Phase 2 of docs/local-full-local-plan.md) and prints actionable
// fixes for anything missing. Exits non-zero only on hard blockers;
// warnings (busy port, no Chromium, missing .env.local) do not block.
//
// Usage: node scripts/check-local.mjs   (or: npm run local:check)
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Parse .env text into a plain object (quotes stripped, comments skipped). */
export function parseEnvText(text) {
  const out = {};
  for (const rawLine of text.split("\n")) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice("export ".length).trimStart();
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      // Inline comments on unquoted values: "KEY=value # note".
      value = value.replace(/\s+#.*$/, "").trim();
    }
    out[key] = value;
  }
  return out;
}

/** Classify a DATABASE_URL: local docker Postgres, remote (Neon prod), or unusable. */
export function databaseKind(url) {
  if (!url) return "missing";
  let hostname;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return "invalid";
  }
  if (hostname === "postgres" || hostname === "localhost" || hostname === "127.0.0.1") {
    return "local-docker";
  }
  return "remote";
}

export function evaluatePreflight(input) {
  const port = input.port ?? 3100;
  const kind = databaseKind(input.databaseUrl);
  const checks = [];
  const add = (id, label, status, hint) =>
    checks.push({ id, label, status, ...(hint ? { hint } : {}) });

  add(
    "node",
    `Node ${input.nodeMajor} (22+ required)`,
    input.nodeMajor >= 22 ? "pass" : "fail",
    input.nodeMajor >= 22 ? undefined : "Upgrade to Node 22 or newer (nvm install 22).",
  );
  add(
    "env-file",
    ".env.local present",
    input.envLocalExists ? "pass" : "warn",
    input.envLocalExists
      ? undefined
      : "cp .env.local.example .env.local and fill in the secrets.",
  );
  add(
    "auth-secret",
    "BETTER_AUTH_SECRET set",
    input.hasAuthSecret ? "pass" : "fail",
    input.hasAuthSecret
      ? undefined
      : "Set BETTER_AUTH_SECRET in .env.local. If DATABASE_URL is the production Neon DB it must be the production secret, or stored platform tokens cannot be decrypted.",
  );
  add(
    "database",
    `DATABASE_URL configured (${kind})`,
    kind === "missing" || kind === "invalid" ? "fail" : "pass",
    kind === "missing"
      ? "Set DATABASE_URL (production Neon URL for Phase 2, or the local Docker Postgres URL)."
      : kind === "invalid"
        ? "DATABASE_URL is not a valid URL."
        : undefined,
  );
  add(
    "database-reachable",
    "Database reachable",
    input.databaseReachable === true
      ? "pass"
      : input.databaseReachable === false
        ? "fail"
        : "warn",
    input.databaseReachable === true
      ? undefined
      : input.databaseReachable === false
        ? kind === "local-docker"
          ? "Start the local stack: docker start phnews-pg phnews-wsproxy (or point DATABASE_URL at Neon)."
          : "Check DATABASE_URL and network reachability to Neon."
        : "Could not verify database reachability.",
  );
  if (kind !== "local-docker") {
    add("docker", "Docker Postgres stack", "skip", "Not required with a remote DATABASE_URL.");
  } else {
    const dockerOk =
      input.docker.available && input.docker.pgRunning && input.docker.wsproxyListening;
    add(
      "docker",
      "Docker Postgres stack (phnews-pg + wsproxy)",
      dockerOk ? "pass" : "fail",
      dockerOk
        ? undefined
        : "Run: docker start phnews-pg phnews-wsproxy (or point DATABASE_URL at Neon).",
    );
  }
  add(
    "ffmpeg",
    "ffmpeg + ffprobe on PATH",
    input.ffmpeg && input.ffprobe ? "pass" : "fail",
    input.ffmpeg && input.ffprobe
      ? undefined
      : "Install ffmpeg (brew install ffmpeg) — caption renders and reels need it.",
  );
  const chromiumFound =
    input.chromium.envPath || input.chromium.chromeApp || input.chromium.playwrightCache;
  add(
    "chromium",
    "Chromium for caption renders",
    chromiumFound ? "pass" : "warn",
    chromiumFound
      ? undefined
      : "Install Google Chrome or set CAPTION_CHROME_PATH (server-side captioned MOV renders need a browser).",
  );
  add(
    "port",
    `Port ${port} free`,
    input.portFree ? "pass" : "warn",
    input.portFree
      ? undefined
      : `Port ${port} is already in use — a local server may already be running (npm run local:status).`,
  );
  return checks;
}

export function preflightExitCode(checks) {
  return checks.some((check) => check.status === "fail") ? 1 : 0;
}

function commandWorks(command, args = ["--version"]) {
  try {
    return spawnSync(command, args, { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}

function tcpListening(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function portIsFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

async function probeDatabase(kind, url) {
  if (kind === "missing" || kind === "invalid") return null;
  if (kind === "local-docker") return tcpListening(5434, 1000);
  try {
    const { neon } = await import("@neondatabase/serverless");
    const sql = neon(url, {
      fetchOptions: { signal: AbortSignal.timeout(8000) },
    });
    await sql`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export async function runCheck(rootDir = repoRoot, { port = 3100 } = {}) {
  const envPath = path.join(rootDir, ".env.local");
  const envLocalExists = existsSync(envPath);
  const fileEnv = envLocalExists
    ? parseEnvText(readFileSync(envPath, "utf8"))
    : {};
  const merged = { ...fileEnv, ...process.env };
  const databaseUrl = merged.DATABASE_URL;
  const kind = databaseKind(databaseUrl);

  const dockerAvailable = commandWorks("docker");
  let pgRunning = false;
  if (dockerAvailable) {
    const ps = spawnSync("docker", ["ps", "--format", "{{.Names}}"], {
      encoding: "utf8",
    });
    pgRunning = typeof ps.stdout === "string" && ps.stdout.includes("phnews-pg");
  }
  const chromeEnvPath = merged.CAPTION_CHROME_PATH || null;
  const playwrightCache = [
    path.join(homedir(), "Library/Caches/ms-playwright"),
    path.join(homedir(), ".cache/ms-playwright"),
  ].some((dir) => {
    try {
      return readdirSync(dir).some((entry) => entry.startsWith("chromium"));
    } catch {
      return false;
    }
  });

  const checks = evaluatePreflight({
    port,
    nodeMajor: Number.parseInt(process.versions.node.split(".")[0], 10),
    databaseUrl,
    databaseReachable: await probeDatabase(kind, databaseUrl),
    docker: {
      available: dockerAvailable,
      pgRunning,
      wsproxyListening: await tcpListening(5434, 800),
    },
    ffmpeg: commandWorks("ffmpeg", ["-version"]),
    ffprobe: commandWorks("ffprobe", ["-version"]),
    chromium: {
      envPath: chromeEnvPath && existsSync(chromeEnvPath) ? chromeEnvPath : null,
      chromeApp: existsSync("/Applications/Google Chrome.app"),
      playwrightCache,
    },
    portFree: await portIsFree(port),
    envLocalExists,
    hasAuthSecret: Boolean(merged.BETTER_AUTH_SECRET),
  });

  for (const check of checks) {
    const hint = check.hint ? ` — ${check.hint}` : "";
    console.log(`[${check.status}] ${check.label}${hint}`);
  }
  const failures = checks.filter((c) => c.status === "fail").length;
  const warnings = checks.filter((c) => c.status === "warn").length;
  console.log(
    failures
      ? `\n${failures} blocker(s), ${warnings} warning(s) — fix the blockers above before starting.`
      : `\nReady to start locally (${warnings} warning(s)). Next: npm run local:start`,
  );
  return preflightExitCode(checks);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number.parseInt(process.env.LOCAL_PORT || "3100", 10) || 3100;
  process.exitCode = await runCheck(repoRoot, { port });
}
