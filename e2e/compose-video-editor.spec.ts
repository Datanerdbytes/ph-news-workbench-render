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
    if (path === "/api/avatar/syntheses/avatar-e2e/video") {
      await route.fulfill({ status: 200, contentType: "video/mp4", body: CLIP_BYTES });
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

async function stubAvatar(page: import("@playwright/test").Page) {
  await page.route("**/api/avatar/syntheses", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{
        id: "avatar-e2e", avatarId: "meg-formal", voiceId: "en-PH-RosaNeural", speed: 1,
        text: "MANILA — A draft that opens the video editor.", status: "completed", statusMessage: "",
        progress: 1, videoUrl: "/api/avatar/syntheses/avatar-e2e/video", outputFormat: "mp4",
        hasAlpha: false, durationSeconds: 1, error: null, publishState: "ready",
        createdAt: "2026-12-15T00:00:00.000Z", updatedAt: "2026-12-15T00:00:00.000Z",
      }]),
    });
  });
}

test("avatar keeps its proportions, moves, resizes, stacks, and exports", async ({ page }) => {
  await stubApis(page);
  await stubAvatar(page);
  await page.goto("/compose");
  await page.getByLabel("Attach a video — optional").setInputFiles({
    name: "clip.mp4", mimeType: "video/mp4", buffer: CLIP_BYTES,
  });
  await expect(page.getByRole("button", { name: /Edit video/ })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole("button", { name: "Talking avatar" }).click();
  await page.getByRole("button", { name: /Edit video/ }).click();
  await page.getByRole("button", { name: "9:16", exact: true }).click();
  const avatar = page.locator('[data-video-layer="avatar"]');
  await expect(avatar).toBeVisible();
  const portrait = await avatar.boundingBox();
  if (!portrait) throw new Error("Avatar layer has no portrait bounds");
  // The normalized width-based placement derives its height from the actual
  // 1080×1920 frame and the fixture's native 1:1 source, never from 16:9 CSS.
  const sourceAspect = await page.getByLabel("Talking avatar preview", { exact: true }).evaluate(
    (video: HTMLVideoElement) => video.videoWidth / video.videoHeight,
  );
  const frame = await page.getByTestId("editor-preview").boundingBox();
  if (!frame) throw new Error("Preview frame has no bounds");
  const placement = await avatar.evaluate((element) => ({
    width: parseFloat((element as HTMLElement).style.width) / 100,
    height: parseFloat((element as HTMLElement).style.height) / 100,
  }));
  expect(placement.width * frame.width / (placement.height * frame.height)).toBeCloseTo(sourceAspect, 3);
  const resize = page.getByRole("button", { name: "Resize avatar", exact: true });
  const handle = await resize.boundingBox();
  if (!handle) throw new Error("Avatar resize handle has no bounds");
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 20, handle.y + 20, { steps: 4 });
  await page.mouse.up();
  expect((await avatar.boundingBox())?.width).toBeGreaterThan(portrait.width);
  const resizedPortrait = await avatar.boundingBox();
  if (!resizedPortrait) throw new Error("Resized avatar has no bounds");
  await page.getByRole("button", { name: "Add B-roll" }).click();
  await page.getByLabel("Choose B-roll video").setInputFiles({
    name: "b-roll.mp4", mimeType: "video/mp4", buffer: CLIP_BYTES,
  });
  await page.getByRole("button", { name: "Stack avatar over B-roll" }).click();
  const stacked = await avatar.boundingBox();
  const bRoll = await page.locator('[data-video-layer="B-roll"]').boundingBox();
  if (!stacked || !bRoll) throw new Error("Stacked layers have no bounds");
  expect(stacked.y).toBeLessThan(bRoll.y);
  expect(stacked.y + stacked.height).toBeLessThanOrEqual(bRoll.y + 1);
  expect(stacked.width / stacked.height).toBeCloseTo(bRoll.width / bRoll.height, 3);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect((await avatar.boundingBox())?.y).toBeCloseTo(resizedPortrait.y, 0);
  expect((await page.locator('[data-video-layer="B-roll"]').boundingBox())?.y).not.toBeCloseTo(bRoll.y, 0);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  expect((await avatar.boundingBox())?.y).toBeCloseTo(stacked.y, 0);
  expect((await page.locator('[data-video-layer="B-roll"]').boundingBox())?.y).toBeCloseTo(bRoll.y, 0);
  await page.screenshot({ path: "test-results/avatar-vertical-stack.png", fullPage: true });
  const download = page.waitForEvent("download", { timeout: 30_000 });
  await page.getByRole("button", { name: "Export MP4" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.(mp4|webm)$/);
});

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

  // Move A-roll before adding the B-roll overlay that will cover it.
  const aRollLayer = page.locator('[data-video-layer="A-roll"]');
  const aRollControl = page.getByRole("button", { name: /^A-roll layer\. Drag to move;/ });
  const beforeMove = await aRollLayer.boundingBox();
  await aRollControl.focus();
  await page.keyboard.press("ArrowLeft");
  const afterMove = await aRollLayer.boundingBox();
  expect(afterMove?.x).toBeLessThan(beforeMove?.x ?? 0);
  await aRollControl.focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect((await aRollLayer.boundingBox())?.x).toBeCloseTo(beforeMove?.x ?? 0, 0);

  // Add a real B-roll fixture and resize it using its accessible handle.
  await page.getByRole("button", { name: "Add B-roll" }).click();
  await page.getByLabel("Choose B-roll video").setInputFiles({
    name: "b-roll.mp4",
    mimeType: "video/mp4",
    buffer: CLIP_BYTES,
  });
  const bRollLayer = page.locator('[data-video-layer="B-roll"]');
  await expect(bRollLayer).toBeVisible();
  const beforeResize = await bRollLayer.boundingBox();
  const resize = page.getByRole("button", { name: "Resize B-roll" });
  const handle = await resize.boundingBox();
  if (!handle) throw new Error("B-roll resize handle has no bounds");
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 90, handle.y + 90, { steps: 5 });
  await page.mouse.up();
  // A second drag on the B-roll is a separate undo gesture, not A-roll's.
  // Anchored to the placement layer's full label: the timeline lane header
  // buttons ("Reorder/Move B-roll layer …") also match a bare /B-roll layer/.
  const bRollControl = page.getByRole("button", { name: /^B-roll layer\. Drag to move;/ });
  const beforeBRollMove = await bRollLayer.boundingBox();
  if (!beforeBRollMove) throw new Error("B-roll layer has no bounds");
  await bRollControl.focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect((await bRollLayer.boundingBox())?.x).toBeCloseTo(beforeBRollMove.x, 0);
  const afterResize = await bRollLayer.boundingBox();
  expect(afterResize?.width).toBeGreaterThan(beforeResize?.width ?? 0);

  // A plain portrait export is a valid render, not an animation-preset error.
  const exportDownload = page.waitForEvent("download", { timeout: 30_000 });
  await page.getByRole("button", { name: "Export MP4" }).click();
  const downloaded = await exportDownload;
  expect(downloaded.suggestedFilename()).toMatch(/\.(mp4|webm)$/);
  await expect(page.getByText("Unknown animation preset.")).toHaveCount(0);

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
