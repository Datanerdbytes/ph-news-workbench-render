// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DraftPage from "./page";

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

function draftRow(overrides: Record<string, unknown>) {
  return {
    id: 7,
    news_item_id: 42,
    text: "",
    model: "google/gemma-4-31b-it:free",
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost: 0,
    status: "failed",
    correlation_id: "c1-1-1-1-1",
    error_message: "The AI could not write the draft with any available model.",
    created_at: "2026-11-29T00:00:00Z",
    ...overrides,
  };
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/drafts/7") {
      return { ok: true, json: async () => draftRow({}) };
    }
    if (url === "/api/drafts/8") {
      return {
        ok: true,
        json: async () =>
          draftRow({
            id: 8,
            news_item_id: 43,
            text: "A usable draft.",
            status: "drafted",
            error_message: null,
            input_tokens: 100,
            output_tokens: 50,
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

describe("DraftPage continue action", () => {
  it("offers Continue in Compose on a failed draft", async () => {
    render(<DraftPage params={Promise.resolve({ id: "7" })} />);

    const button = await screen.findByRole("button", {
      name: /Continue in Compose/,
    });
    fireEvent.click(button);
    expect(pushMock).toHaveBeenCalledWith("/compose?item=42");
    expect(screen.getByText(/any available model/)).toBeInTheDocument();
  });

  it("does not offer the action on a drafted draft", async () => {
    render(<DraftPage params={Promise.resolve({ id: "8" })} />);

    await waitFor(() =>
      expect(screen.getByText("A usable draft.")).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("button", { name: /Continue in Compose/ }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: /Copy text/ })).toBeEnabled();
  });
});
