import { describe, expect, it } from "vitest";
import { parseYouTubeVideoUrl } from "./youtube-url";

const ID = "dQw4w9WgXcQ";

describe("parseYouTubeVideoUrl", () => {
  it.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `http://youtube.com/watch?v=${ID}&feature=shared`,
    `https://youtu.be/${ID}?si=tracking`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://youtube.com/live/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `  https://m.youtube.com/watch?v=${ID}  `,
  ])("normalizes supported URL %s", (input) => {
    expect(parseYouTubeVideoUrl(input)).toEqual({
      videoId: ID,
      canonicalUrl: `https://www.youtube.com/watch?v=${ID}`,
    });
  });

  it.each([
    "",
    "not a url",
    `https://example.com/watch?v=${ID}`,
    `https://youtube.com.evil.test/watch?v=${ID}`,
    `https://evil.test/youtube.com/watch?v=${ID}`,
    `https://user:pass@youtube.com/watch?v=${ID}`,
    `https://youtube.com:444/watch?v=${ID}`,
    `ftp://youtube.com/watch?v=${ID}`,
    `https://youtube.com/playlist?list=PL123`,
    `https://youtube.com/@channel`,
    `https://youtube.com/results?search_query=news`,
    `https://youtu.be/short`,
    `https://youtu.be/${ID}/extra`,
    `https://youtube.com/watch`,
    `https://youtube.com/watch?v=`,
    `https://youtube.com/watch?v=${ID}%00`,
    `https://youtube.com/watch?v=${ID}\n`,
    `https://youtube.com/watch?v=${ID}${"x".repeat(2048)}`,
    null,
    42,
    {},
  ])("rejects unsupported URL %j", (input) => {
    expect(parseYouTubeVideoUrl(input)).toBeNull();
  });
});
