// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantChat } from "./assistant-chat";

let resolveChat: ((value: unknown) => void) | null = null;
let rejectChat: ((reason: unknown) => void) | null = null;
const chatFetch = vi.fn(
  () =>
    new Promise((resolve, reject) => {
      resolveChat = resolve;
      rejectChat = reject;
    })
);

function respond(payload: unknown) {
  act(() => {
    resolveChat?.({ ok: true, json: async () => payload });
  });
  return act(async () => {});
}

async function openPanel() {
  fireEvent.click(screen.getByRole("button"));
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", chatFetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AssistantChat", () => {
  it("labels the send button for chat mode vs revision mode", async () => {
    const chat = render(<AssistantChat />);
    await openPanel();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    chat.unmount();

    render(<AssistantChat draft="Current draft text" onDraftChange={vi.fn()} />);
    await openPanel();
    expect(
      screen.getByRole("button", { name: "Send revision request" })
    ).toBeDisabled();
  });

  it("offers mode-appropriate suggestion chips", async () => {
    render(<AssistantChat />);
    await openPanel();
    expect(
      screen.getByRole("button", { name: "Give me story ideas" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Make it shorter" })
    ).toBeNull();
  });

  it("announces the busy bubble while waiting", async () => {
    const onDraftChange = vi.fn();
    render(<AssistantChat draft="A caption" onDraftChange={onDraftChange} />);
    await openPanel();

    fireEvent.change(
      screen.getByLabelText("Ask the assistant to write or revise"),
      { target: { value: "Punch it up" } }
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Send revision request" })
    );
    await act(async () => {});

    expect(screen.getByRole("status")).toHaveTextContent("Revising…");
    expect(
      screen.getByRole("button", { name: "Send revision request" })
    ).toBeDisabled();

    await respond({ text: "Punchier caption" });

    expect(
      screen.getByText("Draft updated. The revision is in the draft panel.")
    ).toBeInTheDocument();
    expect(onDraftChange).toHaveBeenCalledWith(
      "Punchier caption",
      "A caption"
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reports a revision the composer refused to apply", async () => {
    const onDraftChange = vi.fn(() => false);
    render(<AssistantChat draft="A caption" onDraftChange={onDraftChange} />);
    await openPanel();

    fireEvent.change(
      screen.getByLabelText("Ask the assistant to write or revise"),
      { target: { value: "Punch it up" } }
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Send revision request" })
    );
    await act(async () => {});

    await respond({ text: "Punchier caption" });

    expect(
      screen.getByText(/busy with another submit, so it was not applied/)
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Draft updated. The revision is in the draft panel.")
    ).toBeNull();
  });

  it("does not refill a draft that moved on while the revision ran", async () => {
    const onDraftChange = vi.fn();
    const chat = render(
      <AssistantChat draft="A caption" onDraftChange={onDraftChange} />
    );
    await openPanel();

    fireEvent.change(
      screen.getByLabelText("Ask the assistant to write or revise"),
      { target: { value: "Punch it up" } }
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Send revision request" })
    );
    await act(async () => {});

    // The submit cleared the field while the revision was still running.
    chat.rerender(<AssistantChat draft="" onDraftChange={onDraftChange} />);
    await respond({ text: "Punchier caption" });

    expect(onDraftChange).not.toHaveBeenCalled();
    expect(
      screen.getByText(/field changed while the revision ran/)
    ).toBeInTheDocument();
  });

  it("does not refill a draft cleared in the same commit as the reply", async () => {
    const onDraftChange = vi.fn();
    const chat = render(
      <AssistantChat draft="A caption" onDraftChange={onDraftChange} />
    );
    await openPanel();

    fireEvent.change(
      screen.getByLabelText("Ask the assistant to write or revise"),
      { target: { value: "Punch it up" } }
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Send revision request" })
    );
    await act(async () => {});

    // The draft is cleared (composer submit) before the reply lands. The
    // continuation decides whether to apply the reply by reading draftRef; a
    // passive-effect sync can run after that read, letting a stale draft match
    // baseDraft and refill the cleared field. draftRef must sync in a layout
    // effect so it is current by the time the continuation reads it.
    chat.rerender(<AssistantChat draft="" onDraftChange={onDraftChange} />);
    // Resolve WITHOUT awaiting act first: the continuation can read draftRef
    // before passive effects flush, so the sync must not be a passive effect.
    await act(async () => {
      resolveChat?.({ ok: true, json: async () => ({ text: "Punchier caption" }) });
      await Promise.resolve();
    });

    expect(onDraftChange).not.toHaveBeenCalled();
    expect(
      screen.getByText(/field changed while the revision ran/)
    ).toBeInTheDocument();
  });

  it("drops a reply whose composer was replaced", async () => {
    const onDraftChange = vi.fn();
    const chat = render(
      <AssistantChat
        draft=""
        revision={0}
        onDraftChange={onDraftChange}
      />
    );
    await openPanel();

    fireEvent.change(
      screen.getByLabelText("Ask the assistant to write or revise"),
      { target: { value: "Write a caption" } }
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Send revision request" })
    );
    await act(async () => {});

    // Publishing reset the composer to the same empty caption, so the draft
    // text alone cannot tell that the reply belongs to the previous post.
    chat.rerender(
      <AssistantChat
        draft=""
        revision={1}
        onDraftChange={onDraftChange}
      />
    );
    await respond({ text: "A caption for the old clip" });

    expect(onDraftChange).not.toHaveBeenCalled();
    expect(
      screen.getByText(/composer was reset while the revision ran/)
    ).toBeInTheDocument();
  });

  it("keeps Escape working after sending removes the focused suggestion", async () => {
    render(<AssistantChat />);
    await openPanel();

    const suggestion = screen.getByRole("button", {
      name: "Give me story ideas",
    });
    suggestion.focus();
    fireEvent.click(suggestion);
    await act(async () => {});

    expect(
      screen.queryByRole("button", { name: "Give me story ideas" })
    ).toBeNull();
    // Chromium clears focus with the removed button; the panel recovers it so
    // Escape still reaches the handler.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close assistant" })
    );

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await act(async () => {});

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the mode-aware busy label in chat mode", async () => {
    render(<AssistantChat />);
    await openPanel();

    fireEvent.change(screen.getByLabelText("Message the assistant"), {
      target: { value: "Story ideas?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await act(async () => {});

    expect(screen.getByRole("status")).toHaveTextContent("Thinking…");
    await respond({ text: "Try a local-angle hook." });
    expect(screen.getByText("Try a local-angle hook.")).toBeInTheDocument();
  });

  it("surfaces the assistant's error text in the thread", async () => {
    render(<AssistantChat />);
    await openPanel();

    fireEvent.change(screen.getByLabelText("Message the assistant"), {
      target: { value: "Hello" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await act(async () => {});

    act(() => {
      rejectChat?.(new Error("Assistant is asleep"));
    });
    await act(async () => {});

    expect(screen.getByText("Assistant is asleep")).toBeInTheDocument();
  });
});
