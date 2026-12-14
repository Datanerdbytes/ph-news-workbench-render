import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A real 1-second MP4 so the preview element loads metadata (Chromium fires
// onError for invalid bytes, which hides the Edit video button).
const CLIP_BYTES = readFileSync(join(__dirname, "fixtures", "clip.mp4"));

// Phase 4 E2E: the Compose → full-screen editor flow. Runs in the
// `authenticated` project: the app reads its session server-side in the root
// layout, so a real session (the seeded owner from auth.setup) is required —
// route stubs alone cannot fake it. Data APIs are stubbed; staging goes
// through the hf storage driver (`NEXT_PUBLIC_STORAGE_DRIVER=hf npm run dev`)
// so /api/stage resolves to a same-origin URL this spec serves itself, and a
// real 1-second MP4 fixture makes the preview element load its metadata
// (invalid bytes would fire onError and hide the Edit video button).

const story = {
  id: 201,
  title: "Video editor E2E story",
  summary: "A local story used to open the compose video editor.",
  link: "https://example.com/story",
  status: "drafted",
  draft_id: 601,
  feed_title: "Philippine Daily News",
};

async function stubApis(page: import("@playwright/test").Page) {
  // Stub the session cookie so the proxy middleware lets us through without
  // the seeded auth fixture.
  await page.context().addCookies([
    {
      name: "better-auth.session_token",
      value: "test-session-token",
      domain: "localhost",
      path: "/",
    },
  ]);

  // Serve a valid video response for the staged blob URL so the preview
  // element's metadata loads (otherwise the Edit video button stays hidden).
  await page.route("**/staged/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "video/mp4",
      body: CLIP_BYTES,
    });
  });

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    // Let the real blob staging route through: the client upload protocol is
    // a signed two-phase handshake we cannot fake, and the local environment
    // stages to the configured Blob store like any other compose spec.
    if (path === "/api/blob") {
      await route.continue();
      return;
    }
    let body: unknown = {};
    if (path === "/api/auth/get-session") {
      body = {
        user: { id: "u", name: "Owner", email: "owner@example.com" },
        session: { id: "s", userId: "u" },
      };
    } else if (path === "/api/items") {
      body = {
        rows: [story],
        counts: { total: 1, pending: 0, drafted: 1, published: 0 },
        feedCounts: [],
      };
    } else if (path === "/api/drafts/601") {
      body = { text: "MANILA — A draft that opens the video editor." };
    } else if (path === "/api/facebook/status") {
      body = {
        configured: true,
        connected: true,
        page: { id: "page-1", name: "Philippine Daily News" },
        scopes: ["pages_manage_posts"],
      };
    } else if (path === "/api/facebook/pages") {
      body = { pages: [{ id: "page-1", name: "Philippine Daily News", primary: true }] };
    } else if (path === "/api/workspace") {
      body = { name: "Philippine Desk", role: "owner", memberCount: 1 };
    } else if (path === "/api/notifications") {
      body = { rows: [], unread: 0, hasMore: false };
    } else if (path === "/api/stage") {
      // A same-origin URL the staged-media route below can serve as a real
      // video response, so the preview element loads metadata successfully.
      body = { url: "/staged/clip.mp4" };
    } else if (path.endsWith("/status")) {
      body = { configured: false, connected: false };
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
}

test("compose opens the full-screen editor with aspect presets and tracks", async ({ page }) => {
  await stubApis(page);
  await page.goto("/compose");
  await expect(page.getByRole("textbox", { name: "Draft", exact: true })).toHaveValue(/MANILA/);

  // Attach a tiny video through the real file picker input.
  const videoInput = page.locator("#compose-video");
  await videoInput.setInputFiles({
    name: "clip.mp4",
    mimeType: "video/mp4",
    buffer: CLIP_BYTES,
  });
  await expect(page.getByRole("switch", { name: "Mute audio" })).toBeVisible({ timeout: 15_000 });

  // The Edit video action opens the full-screen editor.
  await page.getByRole("button", { name: /Edit video/ }).click();
  const dialog = page.getByRole("dialog", { name: "Video editor" });
  await expect(dialog).toBeVisible();

  // Aspect presets and fit controls are present.
  await expect(page.getByRole("button", { name: "9:16", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "1:1", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "16:9", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "4:5", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Fit", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Fill", exact: true })).toBeVisible();

  // Switch to portrait and confirm the selection is reflected.
  await page.getByRole("button", { name: "9:16", exact: true }).click();
  await expect(page.getByRole("button", { name: "9:16", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Timeline tracks render (the sidebar headings duplicate the lane labels,
  // so scope to the timeline lane).
  const lane = page.getByTestId("timeline-lane");
  await expect(lane.getByText("A-roll", { exact: true })).toBeVisible();
  await expect(lane.getByText("B-roll", { exact: true })).toBeVisible();
  await expect(lane.getByText("Text", { exact: true })).toBeVisible();

  // Back to Compose returns to the workflow.
  await page.getByRole("button", { name: "Back to Compose" }).click();
  await expect(dialog).not.toBeVisible();
});
