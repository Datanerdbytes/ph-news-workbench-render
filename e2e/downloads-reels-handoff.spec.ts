import { expect, test } from "@playwright/test";
import {
  clearSeededDownloadJobs,
  seedDownloadJob,
} from "./helpers/db";

/**
 * QUA-22 regression: the "Use as reel" button on the Downloads page must load
 * the downloaded video into the Reels composer. The seeded job's blob_url
 * points at this app so /api/downloads/[id]/file takes the same redirect path
 * it takes against the Blob CDN in production:
 *
 * - public/e2e/smoke-clip.mp4 — a tiny real MP4, so the happy path hands the
 *   composer a playable file (also exercises /api/reels/prepare or the
 *   in-browser pass-through behind it).
 * - public/e2e/missing.mp4 — deliberately absent, reproducing the wiped-store
 *   404 that used to abort the handoff with a misleading "not ready" toast.
 */

const CLIP_URL = "/e2e/smoke-clip.mp4";
const MISSING_URL = "/e2e/missing.mp4";

function absolute(url: string): string {
  return new URL(url, test.info().project.use.baseURL ?? "http://localhost:3000").toString();
}

test.describe("Downloads → Reels handoff", () => {
  test.afterEach(async () => {
    await clearSeededDownloadJobs();
  });

  test("loads a finished download into the Reels composer", async ({ page }) => {
    const jobId = await seedDownloadJob("e2e-handoff-clip.mp4", absolute(CLIP_URL));

    await page.goto("/downloads");
    const link = page.getByLabel("Use e2e-handoff-clip.mp4 as a reel").first();
    await expect(link).toBeVisible();
    await link.click();

    await expect(page).toHaveURL(new RegExp(`/reels\\?video=${jobId}`));
    // The composer holds the handed-off video: the file card shows the
    // download's file name and publishing unlocks.
    await expect(page.getByText("e2e-handoff-clip.mp4").first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.getByRole("button", { name: /Publish reel/ })
    ).toBeEnabled();
  });

  test("says the stored video is gone when the blob 404s", async ({ page }) => {
    await seedDownloadJob("e2e-handoff-gone.mp4", absolute(MISSING_URL));

    await page.goto("/downloads");
    const link = page.getByLabel("Use e2e-handoff-gone.mp4 as a reel").first();
    await expect(link).toBeVisible();
    await link.click();

    await expect(page).toHaveURL(/\/reels\?video=e2e-download-/);
    await expect(
      page.getByText("no longer in the cloud library", { exact: false })
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("button", { name: /Publish reel/ })
    ).toBeDisabled();
  });
});
