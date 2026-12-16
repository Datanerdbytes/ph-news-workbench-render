import { describe, expect, it } from "vitest";
import { databaseKind, evaluatePreflight, parseEnvText, preflightExitCode } from "./check-local.mjs";

describe("parseEnvText", () => {
  it("parses unquoted, quoted, and =-containing values, skipping comments", () => {
    expect(
      parseEnvText(
        ["# comment", "A=1", 'B="two words"', "C=a=b=c", "", "  D = spaced  "].join("\n"),
      ),
    ).toEqual({ A: "1", B: "two words", C: "a=b=c", D: "spaced" });
  });

  it("handles export prefixes and inline comments on unquoted values", () => {
    expect(
      parseEnvText("export A=1 # note\nB=value#kept\nC=\"quoted # kept\""),
    ).toEqual({ A: "1", B: "value#kept", C: "quoted # kept" });
  });
});

describe("databaseKind", () => {
  it("classifies missing, invalid, local-docker, and remote urls", () => {
    expect(databaseKind(undefined)).toBe("missing");
    expect(databaseKind("")).toBe("missing");
    expect(databaseKind("not a url")).toBe("invalid");
    expect(databaseKind("postgresql://user:pass@postgres:5432/db")).toBe("local-docker");
    expect(databaseKind("postgresql://user:pass@localhost:5432/db")).toBe("local-docker");
    expect(databaseKind("postgresql://user:pass@ep-cool-123.aws.neon.tech/db")).toBe("remote");
  });
});

const passingInput = {
  nodeMajor: 24,
  databaseUrl: "postgresql://user:pass@ep-cool-123.aws.neon.tech/db",
  databaseReachable: true,
  docker: { available: true, pgRunning: true, wsproxyListening: true },
  ffmpeg: true,
  ffprobe: true,
  chromium: { envPath: null, chromeApp: true, playwrightCache: false },
  portFree: true,
  envLocalExists: true,
  hasAuthSecret: true,
};

describe("evaluatePreflight", () => {
  it("passes a fully local-ready remote-database setup and skips Docker", () => {
    const checks = evaluatePreflight(passingInput);
    expect(preflightExitCode(checks)).toBe(0);
    expect(checks.find((c) => c.id === "docker")?.status).toBe("skip");
    expect(checks.find((c) => c.id === "node")?.status).toBe("pass");
    expect(checks.find((c) => c.id === "database")?.status).toBe("pass");
  });

  it("fails on an old Node and a missing auth secret", () => {
    const checks = evaluatePreflight({
      ...passingInput,
      nodeMajor: 20,
      hasAuthSecret: false,
    });
    expect(checks.find((c) => c.id === "node")?.status).toBe("fail");
    expect(checks.find((c) => c.id === "auth-secret")?.status).toBe("fail");
    expect(preflightExitCode(checks)).toBe(1);
  });

  it("requires the Docker stack only for a local-docker database", () => {
    const down = evaluatePreflight({
      ...passingInput,
      databaseUrl: "postgresql://user:pass@postgres:5432/db",
      databaseReachable: false,
      docker: { available: true, pgRunning: false, wsproxyListening: false },
    });
    expect(down.find((c) => c.id === "docker")?.status).toBe("fail");
    expect(down.find((c) => c.id === "database-reachable")?.status).toBe("fail");
    expect(
      down.find((c) => c.id === "docker")?.hint,
    ).toMatch(/docker start phnews-pg phnews-wsproxy/);

    const up = evaluatePreflight({
      ...passingInput,
      databaseUrl: "postgresql://user:pass@postgres:5432/db",
      databaseReachable: true,
    });
    expect(up.find((c) => c.id === "docker")?.status).toBe("pass");
  });

  it("warns on missing ffmpeg, chromium, env file, and a busy port", () => {
    const checks = evaluatePreflight({
      ...passingInput,
      ffmpeg: false,
      ffprobe: false,
      chromium: { envPath: null, chromeApp: false, playwrightCache: false },
      portFree: false,
      envLocalExists: false,
    });
    expect(checks.find((c) => c.id === "ffmpeg")?.status).toBe("fail");
    expect(checks.find((c) => c.id === "chromium")?.status).toBe("warn");
    expect(checks.find((c) => c.id === "env-file")?.status).toBe("warn");
    expect(checks.find((c) => c.id === "port")?.status).toBe("warn");
    // Warnings alone do not block startup.
    expect(preflightExitCode(checks)).toBe(1); // ffmpeg is a hard fail
  });
});
