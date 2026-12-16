import { spawn } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const node = process.execPath;

function runShim(args: string[], env: Record<string, string | undefined> = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(node, [
      "--import",
      "./scripts/neon-local.mjs",
      "--input-type=module",
      "-e",
      ...args,
    ], {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.on("exit", () => child.kill());
  });
}

describe("neon-local connection routing", () => {
  it("keeps a production DATABASE_URL on HTTPS when a local queue is configured", async () => {
    const result = await runShim([`
      import { neon, neonConfig } from "@neondatabase/serverless";
      const local = neon(process.env.LOCAL_DATABASE_URL);
      const primary = neon(process.env.DATABASE_URL);
      const requests = [];
      neonConfig.fetchFunction = async (url, options) => {
        requests.push(options.headers["Neon-Connection-String"]);
        return new Response(JSON.stringify({ fields: [{ name: "ok", dataTypeID: 23 }], rows: [[1]] }), { status: 200 });
      };
      await local\`SELECT 1 AS ok\`;
      await primary\`SELECT 1 AS ok\`;
      console.log(JSON.stringify(requests));
    `], {
      DATABASE_URL: "postgresql://user:pass@primary.example.test/neondb?sslmode=require",
      LOCAL_DATABASE_URL: "postgresql://user:pass@postgres:5432/phnews?sslmode=disable",
    });
    expect(result.stderr).toMatch(/no local Postgres proxy|$/);
    expect(result.code).toBe(0);
    const requests = JSON.parse(result.stdout) as string[];
    expect(new URL(requests[0]).hostname).toBe("postgres");
    expect(new URL(requests[1]).hostname).toBe("primary.example.test");
  });

  it("does not invent a LOCAL_DATABASE_URL when only DATABASE_URL is configured", async () => {
    const result = await runShim([
      `console.log(process.env.LOCAL_DATABASE_URL ?? 'absent')`,
    ], {
      DATABASE_URL: "postgresql://user:pass@primary.example.test/neondb?sslmode=require",
    });
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("absent");
  });

  it("preserves an explicitly configured local queue when DATABASE_URL is remote", async () => {
    const result = await runShim([
      `console.log(JSON.stringify({ local: process.env.LOCAL_DATABASE_URL, primary: process.env.DATABASE_URL }))`,
    ], {
      DATABASE_URL: "postgresql://user:pass@primary.example.test/neondb?sslmode=require",
      LOCAL_DATABASE_URL: "postgresql://user:pass@postgres:5432/phnews?sslmode=disable",
    });
    expect(result.code).toBe(0);
    const values = JSON.parse(result.stdout);
    expect(values.primary).toContain("primary.example.test");
    expect(values.local).toContain("postgres:5432/phnews");
  });
});

describe("neon-local real database routing", () => {
  it.runIf(Boolean(process.env.TEST_PROD_DATABASE_URL && process.env.TEST_LOCAL_DATABASE_URL))(
    "queries production and local Docker concurrently through one preload",
    async () => {
      const result = await runShim([`
        import { neon } from "@neondatabase/serverless";
        const [local, primary] = await Promise.all([
          neon(process.env.TEST_LOCAL_DATABASE_URL)\`SELECT current_database() AS db\`,
          neon(process.env.TEST_PROD_DATABASE_URL)\`SELECT current_database() AS db\`,
        ]);
        console.log(JSON.stringify({ local, primary }));
        // Integration probes own short-lived subprocesses; close them after
        // printing rather than retaining an idle local WebSocket pool.
        process.exit(0);
      `]);
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      const values = JSON.parse(result.stdout);
      expect(values.local[0].db).not.toBe(values.primary[0].db);
      expect(values.primary[0].db).toBe("neondb");
    },
    30_000,
  );
});
