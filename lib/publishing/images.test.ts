// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvePublishImages } from "./images";

describe("resolvePublishImages", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "ph-publish-images-"));
    vi.stubEnv("STORAGE_DRIVER", "local");
    vi.stubEnv("LOCAL_STORAGE_DIR", root);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  async function writeStaged(key: string, contents: string | Uint8Array) {
    const target = path.join(root, key);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }

  it("passes https and data-url images through in order", async () => {
    const dataUrl = `data:image/png;base64,${Buffer.from("png").toString("base64")}`;

    const images = await resolvePublishImages([
      "https://cdn.example/a.jpg",
      dataUrl,
      "not-an-image.txt",
      42,
      null,
    ]);

    expect(images).toEqual([
      { url: "https://cdn.example/a.jpg" },
      { base64: Buffer.from("png").toString("base64"), type: "image/png", filename: "post.png" },
    ]);
  });

  it("reads local-staged photos from disk as base64 uploads", async () => {
    await writeStaged("photos/photo.jpg-1234abcd", "jpeg-bytes");
    await writeStaged("photos/photo.png-5678efab", "png-bytes");

    const images = await resolvePublishImages([
      "local-staged://photos/photo.jpg-1234abcd",
      "https://cdn.example/b.jpg",
      "local-staged://photos/photo.png-5678efab",
    ]);

    expect(images).toEqual([
      {
        base64: Buffer.from("jpeg-bytes").toString("base64"),
        type: "image/jpeg",
        filename: "post.jpg",
      },
      { url: "https://cdn.example/b.jpg" },
      {
        base64: Buffer.from("png-bytes").toString("base64"),
        type: "image/png",
        filename: "post.png",
      },
    ]);
  });

  it("reads server-staged local photos (suffix before extension)", async () => {
    await writeStaged("avatars/ws-1/photo-ab12cd34.webp", "webp-bytes");

    const images = await resolvePublishImages([
      "local-staged://avatars/ws-1/photo-ab12cd34.webp",
    ]);

    expect(images).toEqual([
      {
        base64: Buffer.from("webp-bytes").toString("base64"),
        type: "image/webp",
        filename: "post.webp",
      },
    ]);
  });

  it("rejects local photos over the stage size cap before reading them", async () => {
    await writeStaged(
      "photos/huge.jpg-1234abcd",
      Buffer.alloc(10 * 1024 * 1024 + 1, 7),
    );

    await expect(
      resolvePublishImages(["local-staged://photos/huge.jpg-1234abcd"]),
    ).rejects.toThrow(/too large/i);
  });

  it("rejects local-staged entries that are not images instead of dropping them", async () => {
    await writeStaged("reels/clip.mp4-1234abcd", "video-bytes");

    await expect(
      resolvePublishImages(["local-staged://reels/clip.mp4-1234abcd"]),
    ).rejects.toThrow(/unsupported/i);
  });

  it("fails loudly when a local photo is missing instead of dropping it", async () => {
    await expect(
      resolvePublishImages(["local-staged://photos/gone.jpg-1234abcd"]),
    ).rejects.toThrow(/could not be read/);
  });
});
