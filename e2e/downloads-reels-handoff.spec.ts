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

  test("streams the preview while importing a finished download", async ({ page }) => {
    const jobId = await seedDownloadJob("e2e-handoff-clip.mp4", absolute(CLIP_URL));

    await page.goto("/downloads");
    let resumeFileFetch = () => {};
    let fileFetchGate = Promise.resolve();
    await page.route(`**/api/downloads/${jobId}/file`, async (route) => {
      if (route.request().resourceType() === "fetch") {
        await fileFetchGate;
      }
      await route.continue();
    });

    for (let linkIndex = 0; linkIndex < 2; linkIndex++) {
      if (linkIndex > 0) await page.goto("/downloads");
      const links = page.locator(`a[href="/reels?video=${jobId}"]`);
      await expect(links).toHaveCount(2);
      fileFetchGate = new Promise<void>((resolve) => {
        resumeFileFetch = resolve;
      });
      const fileFetchStarted = page.waitForRequest(
        (request) =>
          request.url().endsWith(`/api/downloads/${jobId}/file`) &&
          request.resourceType() === "fetch",
      );
      await links.nth(linkIndex).click();

      await expect(page).toHaveURL(new RegExp(`/reels\\?video=${jobId}`));
      await fileFetchStarted;

      // The user should see the playable source while the full File is still
      // downloading for normalization and publishing.
      const preview = page.getByLabel("Reel preview");
      try {
        await expect(preview).toBeVisible();
        await expect
          .poll(() =>
            preview.evaluate((video: HTMLVideoElement) => video.readyState)
          )
          .toBeGreaterThanOrEqual(1);
        await expect(
          page.getByRole("button", { name: /Publish reel/ })
        ).toBeDisabled();
      } finally {
        resumeFileFetch();
      }

      await expect(page.getByText("e2e-handoff-clip.mp4").first()).toBeVisible({
        timeout: 30_000,
      });
      await expect(
        page.getByRole("button", { name: /Publish reel/ })
      ).toBeEnabled();
    }
  });

  test("says the stored video is gone when the blob 404s", async ({ page }) => {
    await seedDownloadJob("e2e-handoff-gone.mp4", absolute(MISSING_URL));

    await page.goto("/downloads");
    const link = page.getByLabel("Use e2e-handoff-gone.mp4 as a reel").first();
    await expect(link).toBeVisible();
    await link.click();

    await expect(page).toHaveURL(/\/reels\?video=e2e-download-/);
    await expect(
      page.getByText("no longer available", { exact: false })
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("button", { name: /Publish reel/ })
    ).toBeDisabled();
  });
});
