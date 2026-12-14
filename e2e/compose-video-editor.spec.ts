import { expect, test } from "@playwright/test";

// Phase 4 E2E: the Compose → full-screen editor flow. The video editor is a
// browser-side workspace (canvas + HTML5 video); no server rendering is
// involved, so a tiny generated MP4 is enough to open the editor without
// staging anything. All API calls are stubbed.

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
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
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
    buffer: Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]),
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

  // Timeline tracks render.
  await expect(page.getByText("A-roll", { exact: true })).toBeVisible();
  await expect(page.getByText("B-roll", { exact: true })).toBeVisible();
  await expect(page.getByText("Text", { exact: true })).toBeVisible();

  // Back to Compose returns to the workflow.
  await page.getByRole("button", { name: "Back to Compose" }).click();
  await expect(dialog).not.toBeVisible();
});
