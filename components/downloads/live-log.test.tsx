// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LiveLog } from "./live-log";

afterEach(cleanup);

describe("LiveLog", () => {
  it("renders the placeholder when no output is available", () => {
    render(<LiveLog logs={[]} />);

    expect(screen.getByRole("log", { name: "Download log" })).toHaveTextContent(
      "Waiting for yt-dlp output…"
    );
  });

  it("renders each supplied log line", () => {
    render(<LiveLog logs={["a", "b"]} />);

    const log = screen.getByRole("log", { name: "Download log" });
    expect(log).toHaveTextContent("a");
    expect(log).toHaveTextContent("b");
    expect(log.textContent).toBe("a\nb");
  });
});
