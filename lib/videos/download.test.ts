// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadVideoFile } from "./download";

describe("downloadVideoFile", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    URL.createObjectURL = vi.fn(() => "blob:download-url");
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("clicks a temporary anchor named after the file, then revokes its URL", () => {
    const clicks: { href: string; download: string }[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        clicks.push({ href: this.href, download: this.download });
      },
    );

    downloadVideoFile(new File(["bytes"], "avatar-1.webm", { type: "video/webm" }));

    expect(clicks).toEqual([{ href: "blob:download-url", download: "avatar-1.webm" }]);
    expect(document.querySelector("a[download]")).toBeNull();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    // Pin the delay: Safari needs time past the initial task to consume the
    // blob, so a regression back to 0ms (or any shorter timer) must fail here.
    vi.advanceTimersByTime(0);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(999);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:download-url");
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it("keeps large file URLs alive proportionally longer", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    // 11 MB crosses the first 10 MB step, so revocation waits 2s not 1s.
    downloadVideoFile(
      new File([new Uint8Array(11_000_000)], "avatar-1-subtitles.mov", {
        type: "video/quicktime",
      }),
    );
    vi.advanceTimersByTime(1_000);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(999);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:download-url");
    click.mockRestore();
  });
});
