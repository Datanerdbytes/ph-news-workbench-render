import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => ({ id: "u1" })),
  unauthorized: vi.fn(() => new Response(null, { status: 401 })),
}));

import { POST } from "./route";

function request(body: unknown, raw = false) {
  return new Request("http://localhost/api/image-edit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ? String(body) : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/image-edit", () => {
  it("returns 400, not 500, on malformed JSON", async () => {
    const response = await POST(request("{not json", true));
    expect(response.status).toBe(400);
  });

  it("rejects an oversized base64 image with 413 before decoding", async () => {
    // ~40 MB decoded: well past any reasonable edit payload. The route must
    // refuse it up front instead of decoding into a huge Buffer (OOM risk).
    const huge = "A".repeat(60 * 1024 * 1024);
    const response = await POST(request({ prompt: "edit", imageBase64: huge }));
    expect(response.status).toBe(413);
  });

  it("still prompts for an image when the body has none", async () => {
    const response = await POST(request({ prompt: "edit" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Attach an image before editing.",
    });
  });
});
