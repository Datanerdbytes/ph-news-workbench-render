// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareReelPhoto, reelPhotoFileError } from "./photos";

class FakeFileReader {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  abort = vi.fn();
  readAsDataURL() {
    this.result = "data:image/jpeg;base64,test";
    queueMicrotask(() => this.onload?.());
  }
}

class FakeImage {
  naturalWidth = 1920;
  naturalHeight = 1080;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

beforeEach(() => {
  vi.stubGlobal("FileReader", FakeFileReader);
  vi.stubGlobal("crypto", { randomUUID: () => "photo-id" });
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:compressed-photo"),
    revokeObjectURL: vi.fn(),
  });
  vi.stubGlobal("Image", FakeImage);
  const context = {
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  };
  vi.stubGlobal("document", {
    createElement: vi.fn(() => ({
      width: 0,
      height: 0,
      getContext: () => context,
      toBlob: (callback: (blob: Blob) => void) =>
        callback(new Blob(["jpeg"], { type: "image/jpeg" })),
    })),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reelPhotoFileError", () => {
  it("accepts supported MIME types and extension fallbacks", () => {
    expect(
      reelPhotoFileError(new File(["x"], "photo.jpg", { type: "image/jpeg" })),
    ).toBeNull();
    expect(
      reelPhotoFileError(new File(["x"], "photo.webp", { type: "" })),
    ).toBeNull();
  });

  it("rejects unsupported formats with conversion guidance", () => {
    expect(
      reelPhotoFileError(new File(["x"], "photo.heic", { type: "image/heic" })),
    ).toContain("Convert HEIC");
  });

  it("rejects files over 20 MB", () => {
    const file = new File(["x"], "large.jpg", { type: "image/jpeg" });
    Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 + 1 });
    expect(reelPhotoFileError(file)).toContain("20 MB");
  });
});

describe("prepareReelPhoto", () => {
  it("compresses to a 1920px JPEG and creates an owned object URL", async () => {
    const photo = await prepareReelPhoto(
      new File(["x"], "photo.png", { type: "image/png" }),
    );

    expect(photo).toMatchObject({
      id: "photo-id",
      name: "photo.png",
      url: "blob:compressed-photo",
      width: 1920,
      height: 1080,
    });
    expect(photo.file.type).toBe("image/jpeg");
    expect(photo.file.name).toBe("photo.jpg");
    expect(URL.createObjectURL).toHaveBeenCalledWith(photo.file);
  });

  it("scales the longest edge down while preserving aspect ratio", async () => {
    vi.stubGlobal(
      "Image",
      class extends FakeImage {
        naturalWidth = 4000;
        naturalHeight = 3000;
      },
    );
    const photo = await prepareReelPhoto(
      new File(["x"], "wide.jpg", { type: "image/jpeg" }),
    );
    expect({ width: photo.width, height: photo.height }).toEqual({
      width: 1920,
      height: 1440,
    });
  });
});
