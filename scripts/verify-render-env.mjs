#!/usr/bin/env node

/**
 * Verify the Render service has every required environment variable BEFORE
 * the deploy is triggered.
 *
 * Render keeps serving the old process (with its old environment) until the
 * next deploy restarts it, so a deleted or renamed env var can sit undetected
 * for weeks — the feature keeps "working" from memory and dies silently on
 * the next restart. This preflight turns that into a red pipeline naming the
 * exact missing key (the Dec 2026 incident: YOUTUBE_TRANSCRIPTS_ENABLED
 * disappeared, and the YouTube transcript banner only appeared after PR #59's
 * restart).
 *
 * Only vars whose absence silently kills a feature belong here. Vars the app
 * can derive or degrade around (FACEBOOK_REDIRECT_URI, GOOGLE_REDIRECT_URI,
 * TIKTOK_REDIRECT_URI, NIM_*, AZURE_BILLING_*) are deliberately excluded.
 * Add a key when its absence would disable something users actively rely on.
 *
 * Required env: RENDER_API_KEY, RENDER_SERVICE_ID.
 */

const API_BASE = "https://api.render.com/v1";

/**
 * Environment variables the production service must have.
 *
 * @type {string[]}
 */
export const REQUIRED_ENV_VARS = [
  // Core app
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "CRON_SECRET",
  // AI drafts
  "OPENROUTER_API_KEY",
  // Facebook connect
  "FACEBOOK_APP_ID",
  "FACEBOOK_APP_SECRET",
  // Google / YouTube connect
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  // YouTube transcript extraction (fail-closed feature flag)
  "YOUTUBE_TRANSCRIPTS_ENABLED",
  // Text-to-speech
  "AZURE_SPEECH_KEY",
  "AZURE_SPEECH_REGION",
  // Reels media runner
  "MEDIA_RUNNER_URL",
  "MEDIA_RUNNER_TOKEN",
].sort();

/**
 * @param {string[]} present Keys found on the service.
 * @param {string[]} [required] Defaults to REQUIRED_ENV_VARS.
 * @returns {string[]} Required keys not present, sorted.
 */
export function missingEnvVars(present, required = REQUIRED_ENV_VARS) {
  const found = new Set(present);
  return required.filter((key) => !found.has(key));
}

/**
 * List every env var key on the service, following Render's cursor pagination.
 *
 * @param {{ apiKey: string, serviceId: string, fetchImpl?: typeof fetch }} args
 * @returns {Promise<string[]>}
 */
export async function listEnvVarKeys({ apiKey, serviceId, fetchImpl = fetch }) {
  const keys = [];
  let cursor = null;

  while (true) {
    const url =
      `${API_BASE}/services/${serviceId}/env-vars?limit=100` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
    const response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (!response.ok) {
      throw new Error(
        `Render API GET env-vars failed with ${response.status}` +
          (response.status === 401
            ? " — the API key is wrong or was regenerated."
            : response.status === 404
              ? " — the service id is wrong."
              : "")
      );
    }

    const items = /** @type {Array<{cursor?: string, envVar?: {key?: string}}>} */ (
      await response.json()
    );
    for (const item of items) {
      if (item.envVar?.key) keys.push(item.envVar.key);
    }
    // Render returns a cursor on every item; a full page means more pages
    // may follow.
    if (items.length < 100) break;
    cursor = items[items.length - 1]?.cursor ?? null;
    if (!cursor) break;
  }

  return keys;
}

async function main() {
  const apiKey = process.env.RENDER_API_KEY;
  const serviceId = process.env.RENDER_SERVICE_ID;

  if (!apiKey?.trim()) {
    throw new Error("RENDER_API_KEY is required.");
  }
  if (!serviceId?.trim()) {
    throw new Error("RENDER_SERVICE_ID is required.");
  }

  const present = await listEnvVarKeys({ apiKey, serviceId });
  const missing = missingEnvVars(present);

  if (missing.length) {
    throw new Error(
      `the service is missing ${missing.length} required environment ` +
        `variable(s): ${missing.join(", ")}. Deploy aborted — the previous ` +
        "version keeps serving. Add them in Render → the service → " +
        "Environment (or via the API), then rerun the deploy."
    );
  }

  console.log(
    `all ${REQUIRED_ENV_VARS.length} required env vars present ` +
      `(${present.length} total on the service)`
  );
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
