import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => ({ id: "u1" })),
  unauthorized: vi.fn(() => new Response(null, { status: 401 })),
}));

import { POST } from "./route";

describe("POST /api/image", () => {
  it("returns 400, not 500, on malformed JSON", async () => {
    const response = await POST(
      new Request("http://localhost/api/image", {
        method: "POST",
        body: "{bad json",
      })
    );
    expect(response.status).toBe(400);
  });
});
