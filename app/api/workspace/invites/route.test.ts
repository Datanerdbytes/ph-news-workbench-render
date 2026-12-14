import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/lib/db", () => ({ sql: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireWorkspace: vi.fn(),
  unauthorized: vi.fn(() => new Response(null, { status: 401 })),
}));

import { sql } from "@/lib/db";
import { requireWorkspace } from "@/lib/session";
import { GET } from "./route";

const sqlMock = sql as unknown as Mock;
const sessionMock = requireWorkspace as unknown as Mock;

function access(role: string) {
  return {
    user: { id: "u1" },
    workspace: { id: "ws1", role },
  };
}

const pendingInvite = {
  id: "join-token-secret",
  role: "editor",
  created_at: "2026-12-01T00:00:00.000Z",
  expires_at: "2026-12-15T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  sqlMock.mockResolvedValue([pendingInvite]);
});

describe("GET /api/workspace/invites", () => {
  it("returns the join token to the workspace owner", async () => {
    sessionMock.mockResolvedValue(access("owner"));

    const response = await GET(new Request("http://localhost/api/workspace/invites"));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.invites[0].id).toBe("join-token-secret");
    expect(data.role).toBe("owner");
  });

  it("never exposes the join token to a non-owner member", async () => {
    sessionMock.mockResolvedValue(access("editor"));

    const response = await GET(new Request("http://localhost/api/workspace/invites"));
    expect(response.status).toBe(200);
    const data = await response.json();
    // The invite row stays visible for the team page, but its id IS the
    // join token: any member holding it can invite outsiders, bypassing
    // the owner-only POST/DELETE gates.
    expect(data.invites[0].id).toBeNull();
    expect(data.invites[0].role).toBe("editor");
    expect(data.invites[0].expires_at).toBe(pendingInvite.expires_at);
    expect(data.role).toBe("editor");
  });
});
