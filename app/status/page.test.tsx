// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StatusPage from "./page";

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));

vi.mock("@/components/app-frame", () => ({
  AppFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const fetchMock = vi.fn();

function draft(id: number, newsItemId: number, status: string) {
  return {
    id,
    news_item_id: newsItemId,
    status,
    error_message: status === "failed" ? "The AI could not write the draft." : null,
    correlation_id: `c-${id}`,
    created_at: "2026-11-29T00:00:00Z",
    news_title: `Story ${id}`,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/drafts") {
      return {
        ok: true,
        json: async () => ({
          drafts: [draft(9, 42, "failed"), draft(8, 41, "drafted")],
          nextCursor: null,
          hasMore: false,
        }),
      };
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("StatusPage continue action", () => {
  it("offers Continue in Compose on failed draft rows only", async () => {
    render(<StatusPage />);

    const buttons = await screen.findAllByRole("button", {
      name: /Continue in Compose/,
    });
    expect(buttons).toHaveLength(1);

    fireEvent.click(buttons[0]);
    expect(pushMock).toHaveBeenCalledWith("/compose?item=42");

    // Both rows still open the draft detail page.
    expect(screen.getByRole("link", { name: /Story 9/ })).toHaveAttribute(
      "href",
      "/drafts/9",
    );
    expect(screen.getByRole("link", { name: /Story 8/ })).toHaveAttribute(
      "href",
      "/drafts/8",
    );
  });
});
