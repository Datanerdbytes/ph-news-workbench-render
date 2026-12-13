import { describe, expect, it } from "vitest";
import { exportFormatLabel } from "./export-format";

describe("exportFormatLabel", () => {
  it("labels MP4 containers", () => {
    expect(exportFormatLabel("video/mp4")).toBe("MP4");
    expect(exportFormatLabel("video/mp4;codecs=avc1.42E01E,mp4a.40.2")).toBe("MP4");
  });

  it("labels WebM containers", () => {
    expect(exportFormatLabel("video/webm")).toBe("WebM");
    expect(exportFormatLabel("video/webm;codecs=vp9,opus")).toBe("WebM");
  });

  it("is case-insensitive", () => {
    expect(exportFormatLabel("VIDEO/MP4")).toBe("MP4");
  });

  it("falls back to Video for unknown or empty types", () => {
    expect(exportFormatLabel("")).toBe("Video");
    expect(exportFormatLabel("application/octet-stream")).toBe("Video");
  });
});
