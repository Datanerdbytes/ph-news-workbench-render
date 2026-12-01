import { describe, expect, it } from "vitest";
import {
  REQUIRED_ENV_VARS,
  listEnvVarKeys,
  missingEnvVars,
} from "./verify-render-env.mjs";

type Item = { cursor?: string; envVar?: { key?: string } };

function stubFetch(pages: Item[][]) {
  const calls: string[] = [];
  const impl = (async (url: string | URL) => {
    calls.push(String(url));
    const page = pages.shift();
    if (!page) throw new Error("the test did not queue a page for this call");
    return new Response(JSON.stringify(page), { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("missingEnvVars", () => {
  it("reports nothing when the service has every required key", () => {
    expect(missingEnvVars(REQUIRED_ENV_VARS)).toEqual([]);
  });

  it("names the missing keys and ignores extras", () => {
    const present = ["DATABASE_URL", "SOMETHING_ELSE"];
    const missing = missingEnvVars(present, ["DATABASE_URL", "CRON_SECRET"]);

    expect(missing).toEqual(["CRON_SECRET"]);
  });

  it("keeps the required list sorted", () => {
    expect([...REQUIRED_ENV_VARS].sort()).toEqual(REQUIRED_ENV_VARS);
  });
});

describe("listEnvVarKeys", () => {
  it("collects keys from one page", async () => {
    const { impl, calls } = stubFetch([
      [
        { envVar: { key: "DATABASE_URL" } },
        { envVar: { key: "PORT" } },
      ],
    ]);

    const keys = await listEnvVarKeys({
      apiKey: "key",
      serviceId: "srv-1",
      fetchImpl: impl,
    });

    expect(keys).toEqual(["DATABASE_URL", "PORT"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("/services/srv-1/env-vars?limit=100");
  });

  it("follows the cursor when Render returns a full page", async () => {
    const fullPage = Array.from({ length: 100 }, (_, i) => ({
      cursor: `cursor-${i}`,
      envVar: { key: `KEY_${i}` },
    }));
    const { impl, calls } = stubFetch([
      fullPage,
      [{ envVar: { key: "LAST_KEY" } }],
    ]);

    const keys = await listEnvVarKeys({
      apiKey: "key",
      serviceId: "srv-1",
      fetchImpl: impl,
    });

    expect(keys).toHaveLength(101);
    expect(keys[100]).toBe("LAST_KEY");
    expect(calls[1]).toContain("cursor=cursor-99");
  });

  it("surfaces auth and lookup failures with a hint", async () => {
    const impl = (async () =>
      new Response("unauthorized", { status: 401 })) as unknown as typeof fetch;

    await expect(
      listEnvVarKeys({ apiKey: "bad", serviceId: "srv-1", fetchImpl: impl })
    ).rejects.toThrow(/401/);
  });
});
