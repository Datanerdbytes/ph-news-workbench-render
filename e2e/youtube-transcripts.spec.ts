import { expect, test } from "@playwright/test";

const VIDEO_ID = "dQw4w9WgXcQ";
const transcript = {
  id: "transcript-e2e",
  kind: "transcript",
  videoId: VIDEO_ID,
  sourceUrl: `https://www.youtube.com/watch?v=${VIDEO_ID}`,
  title: "E2E captioned video",
  language: "en",
  status: "done",
  durationSeconds: 125,
  lengthText: "2:05",
  segmentCount: 2,
  segments: [
    { text: "Hello from the newsroom", start: 0, duration: 1.5 },
    { text: "Unang balita", start: 2.25, duration: 1 },
  ],
  plainText: "Hello from the newsroom\nUnang balita\n",
  providerCacheStatus: null,
  errorCode: null,
  error: null,
  mayHaveChargedCredit: true,
  createdAt: Date.parse("2026-11-30T00:00:00.000Z"),
};

const summary = {
  id: transcript.id,
  kind: "transcript",
  videoId: transcript.videoId,
  title: transcript.title,
  language: transcript.language,
  status: transcript.status,
  durationSeconds: transcript.durationSeconds,
  segmentCount: transcript.segmentCount,
  errorCode: null,
  error: null,
  mayHaveChargedCredit: true,
  createdAt: transcript.createdAt,
};

test("shows a mocked timestamped transcript and all download formats", async ({ page }) => {
  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      json: { youtubeTranscriptsEnabled: true, transcriptApiKeyConfigured: true },
    }),
  );
  await page.route("**/api/downloads", (route) =>
    route.fulfill({ json: { jobs: [summary] } }),
  );
  await page.route("**/api/youtube-transcripts**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/file")) {
      const format = url.searchParams.get("format") ?? "txt";
      const content =
        format === "srt"
          ? "1\n00:00:00,000 --> 00:00:01,500\nHello from the newsroom\n"
          : format === "vtt"
            ? "WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello from the newsroom\n"
            : transcript.plainText;
      await route.fulfill({
        status: 200,
        contentType: format === "srt" ? "application/x-subrip" : format === "vtt" ? "text/vtt" : "text/plain",
        headers: {
          "content-disposition": `attachment; filename="e2e-transcript.${format}"`,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        },
        body: content,
      });
      return;
    }
    if (route.request().method() === "POST") {
      await route.fulfill({ json: { transcript, cached: false } });
      return;
    }
    await route.fulfill({ json: { transcript } });
  });

  await page.goto("/downloads");
  await page.getByRole("tab", { name: "YouTube Transcript" }).click();

  await expect(
    page.getByRole("heading", { name: "E2E captioned video" }),
  ).toBeVisible();
  await expect(page.getByText("00:00:00")).toBeVisible();
  await expect(page.getByText("00:00:02")).toBeVisible();
  await expect(page.getByText("Unang balita")).toBeVisible();
  await expect(page.getByRole("link", { name: "TXT" })).toHaveAttribute(
    "href",
    "/api/youtube-transcripts/transcript-e2e/file?format=txt",
  );
  await expect(page.getByRole("link", { name: "SRT" })).toHaveAttribute(
    "href",
    "/api/youtube-transcripts/transcript-e2e/file?format=srt",
  );
  await expect(page.getByRole("link", { name: "VTT" })).toHaveAttribute(
    "href",
    "/api/youtube-transcripts/transcript-e2e/file?format=vtt",
  );
});
