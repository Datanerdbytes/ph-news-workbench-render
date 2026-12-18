// Preload for local development — routes the neon serverless driver at the
// local docker Postgres (phnews-pg) instead of Neon's cloud:
//   NODE_OPTIONS="--import ./scripts/neon-local.mjs" node --env-file=.env.local <script>
//   NODE_OPTIONS="--import ./scripts/neon-local.mjs" npm run dev
//
// Activates for local DATABASE_URL and LOCAL_DATABASE_URL hosts. Production
// connections are untouched, so the download worker can use both in one process.
//
// Nothing in here may throw: a preload failure aborts Node before any
// application code runs, so a config typo would become a boot crash with no
// usable message instead of a database error the app can report.
//
// `neon()` (and drizzle's neon-http driver on top of it) speaks Neon's HTTP
// /sql protocol, which a vanilla Postgres has no endpoint for. fetchFunction
// checks the request's connection string and routes local queries through a
// WebSocket Pool tunneled by the phnews-wsproxy container. It answers in the
// same JSON shape as Neon's API (raw-text rows, re-parsed by the driver exactly
// as in prod).
//
// The package ships separate ESM and CJS builds with independent
// neonConfig statics, so both instances get the same configuration —
// repo scripts use require() while the app imports it as ESM.
import { neonConfig, Pool } from "@neondatabase/serverless";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";

// Next's CLI has not loaded its env files yet. Use the same loader and mode
// before capturing connection strings for local pools.
const require = createRequire(import.meta.url);
const nextMode = process.env.NEON_LOCAL_NEXT_MODE;
if (nextMode === "development" || nextMode === "production") {
  try {
    const { loadEnvConfig } = createRequire(require.resolve("next/package.json"))("@next/env");
    loadEnvConfig(process.cwd(), nextMode === "development");
  } catch {
    // Let Next report any environment-loading failure itself.
  }
} else if (process.env.DATABASE_URL === undefined || process.env.LOCAL_DATABASE_URL === undefined) {
  // Standalone workers use Node's --env-file; retain the local fallback for
  // invocations that preload this module without that flag.
  try {
    const values = Object.fromEntries(
      readFileSync(new URL("../.env.local", import.meta.url), "utf8")
        .split("\n")
        .filter((line) => /^(DATABASE_URL|LOCAL_DATABASE_URL)=/.test(line))
        .map((line) => {
          const separator = line.indexOf("=");
          // dotenv tolerates quoted values — strip them so URL parsing works.
          return [line.slice(0, separator), line.slice(separator + 1).trim().replace(/^["']|["']$/g, "")];
        }),
    );
    // Match Node's --env-file precedence: never replace an explicit variable.
    // Guard each assignment: `process.env.X ??= undefined` coerces to the
    // literal string "undefined", which later URL parsing chokes on
    // (download-worker's isLocalDatabaseUrl hit exactly that).
    if (values.DATABASE_URL !== undefined) {
      process.env.DATABASE_URL ??= values.DATABASE_URL;
    }
    if (values.LOCAL_DATABASE_URL !== undefined) {
      process.env.LOCAL_DATABASE_URL ??= values.LOCAL_DATABASE_URL;
    }
  } catch {
    // No .env.local — leave the driver untouched below.
  }
}

function localHost(databaseUrl) {
  // A malformed URL must not abort the host process. Treat it as non-local;
  // the application's own database error is far more useful than a preload crash.
  try {
    const host = databaseUrl ? new URL(databaseUrl).hostname : "";
    return host === "postgres" || host === "localhost";
  } catch {
    return false;
  }
}

const localDatabaseUrls = [process.env.DATABASE_URL, process.env.LOCAL_DATABASE_URL].filter(localHost);
function databaseIdentity(databaseUrl) {
  // The driver appends application_name to the configured URL before each
  // request. Compare connection identity, not the entire mutable string.
  const url = new URL(databaseUrl);
  url.searchParams.delete("application_name");
  return url.href;
}
const localDatabaseIdentities = new Set(localDatabaseUrls.map(databaseIdentity));
if (process.env.DATABASE_URL || process.env.LOCAL_DATABASE_URL) {
  neonConfig.wsProxy = (h, port) => `localhost:5434/v1?address=${h}:${port}`;
  neonConfig.useSecureWebSocket = false;
  neonConfig.forceDisablePgSSL = true;
  // Vanilla Postgres negotiates SCRAM itself; no Neon-style pipelined auth.
  neonConfig.pipelineConnect = "";

  // Identity type parsers keep every value as Postgres TEXT; the neon HTTP
  // layer re-parses them with the real per-column parsers, so results match
  // production byte-for-byte. Key pools by connection string: primary and
  // local queues can share a host but still use different databases.
  const pools = new Map();
  function poolFor(connectionString) {
    let pool = pools.get(connectionString);
    if (!pool) {
      pool = new Pool({
        connectionString,
        max: 5,
        types: { getTypeParser: () => (v) => v },
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30_000,
        allowExitOnIdle: true,
      });
      // A dropped idle client must not become an uncaught process-level error.
      pool.on("error", () => {});
      pools.set(connectionString, pool);
    }
    return pool;
  }

  const runOne = async (executor, { query, params }) => {
    const res = await executor.query({
      text: query,
      values: params ?? [],
      rowMode: "array",
    });
    return {
      fields: res.fields.map((f) => ({ name: f.name, dataTypeID: f.dataTypeID })),
      rows: res.rows,
    };
  };

  const previousFetch = neonConfig.fetchFunction;
  const fetchFunction = async (url, options) => {
    // A fresh signal for every request is essential: sharing a signal after
    // one timeout makes all subsequent remote polls abort immediately.
    const signal = options?.signal ?? AbortSignal.timeout(20_000);
    options = { ...options, signal };
    const headers = options?.headers ?? {};
    const connectionString = headers["Neon-Connection-String"] ?? headers["neon-connection-string"];
    if (!connectionString || !localDatabaseIdentities.has(databaseIdentity(connectionString))) {
      return (previousFetch ?? fetch)(url, options);
    }
    const pool = poolFor(connectionString);
    const body = JSON.parse(options.body);
    try {
      if (Array.isArray(body.queries)) {
        // sql.transaction([...]) — one implicit transaction, like Neon's API.
        // Every statement runs on the transaction's own client: pool.query
        // would hand them to different connections and BEGIN/COMMIT would
        // wrap nothing.
        const client = await pool.connect();
        const results = [];
        try {
          await client.query("BEGIN");
          for (const q of body.queries) results.push(await runOne(client, q));
          await client.query("COMMIT");
        } catch (e) {
          await client.query("ROLLBACK").catch(() => {});
          throw e;
        } finally {
          client.release();
        }
        return new Response(JSON.stringify({ results }), { status: 200 });
      }
      return new Response(JSON.stringify(await runOne(pool, body)), {
        status: 200,
      });
    } catch (error) {
      return new Response(
        JSON.stringify({ message: error?.message ?? String(error) }),
        { status: 400 },
      );
    }
  };

  const cjs = require("@neondatabase/serverless");
  const cjsConfig = cjs.neonConfig;
  if (!previousFetch) {
    // With only remote URLs the preload is normally inert. Keep the timeout
    // wrapper active so a stalled network cannot silently stop future polls.
    cjsConfig.fetchFunction = fetchFunction;
    neonConfig.fetchFunction = fetchFunction;
  }
  cjsConfig.wsProxy = neonConfig.wsProxy;
  cjsConfig.useSecureWebSocket = false;
  cjsConfig.forceDisablePgSSL = true;
  cjsConfig.pipelineConnect = "";
  cjsConfig.fetchFunction = fetchFunction;
  neonConfig.fetchFunction = fetchFunction;

  // The driver reports a stopped Docker stack as a bare "fetch failed", which
  // names neither the cause nor the fix. Probe the proxy once and say so.
  // Warn only: a missing container must not abort the host process.
  if (localDatabaseUrls.length > 0) try {
    await new Promise((resolve, reject) => {
      const socket = connect({ host: "127.0.0.1", port: 5434 });
      socket.setTimeout(1000);
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("timeout", () => {
        socket.destroy();
        reject(new Error("timeout"));
      });
      socket.once("error", reject);
    });
  } catch {
    console.warn(
      "[neon-local] no local Postgres proxy on localhost:5434 — database " +
        "queries will fail. Start the containers with: " +
        "docker start phnews-pg phnews-wsproxy",
    );
  }
}
