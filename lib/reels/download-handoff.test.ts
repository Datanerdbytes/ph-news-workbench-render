import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchDownloadedVideo } from "./import-download";
import { openDownloadedVideoForReel } from "./download-handoff";

vi.mock("./import-download", () => ({
  fetchDownloadedVideo: vi.fn(),
}));

const fetchDownloadedVideoMock = fetchDownloadedVideo as unknown as ReturnType<
  typeof vi.fn
>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("openDownloadedVideoForReel", () => {
  it("applies a valid download only after fetch and validation succeed", async () => {
    const file = new File(["video"], "clip.mp4", { type: "video/mp4" });
    fetchDownloadedVideoMock.mockResolvedValue({
      file,
      fileName: "clip.mp4",
      platform: "youtube",
    });
    const onReady = vi.fn();

    await openDownloadedVideoForReel(
      "job-1",
      () => null,
      onReady,
    );

    expect(onReady).toHaveBeenCalledWith(file);
  });

  it("does not mutate composer state when the download fails", async () => {
    fetchDownloadedVideoMock.mockRejectedValue(new Error("Download unavailable"));
    const onReady = vi.fn();

    await expect(
      openDownloadedVideoForReel(
        "job-1",
        () => null,
        onReady,
      ),
    ).rejects.toThrow("Download unavailable");
    expect(onReady).not.toHaveBeenCalled();
  });

  it("does not mutate composer state when the downloaded file is invalid", async () => {
    fetchDownloadedVideoMock.mockResolvedValue({
      file: new File(["photo"], "photo.heic", { type: "image/heic" }),
      fileName: "photo.heic",
      platform: "youtube",
    });
    const onReady = vi.fn();

    await expect(
      openDownloadedVideoForReel(
        "job-1",
        () => "Choose an MP4 or MOV file.",
        onReady,
      ),
    ).rejects.toThrow("Choose an MP4 or MOV file.");
    expect(onReady).not.toHaveBeenCalled();
  });
});
