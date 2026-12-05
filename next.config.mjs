import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Origins that may reach the dev server, e.g. the Mac's LAN address when the
 * app is opened from a phone. Shared with Better Auth via
 * BETTER_AUTH_TRUSTED_ORIGINS so both dev guards stay in sync.
 *
 * @type {import('next').NextConfig}
 */
const extraOrigins = (process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

const allowedDevOrigins = extraOrigins.flatMap((value) => {
  try {
    return [new URL(value).hostname];
  } catch {
    return [];
  }
});

// Pin Turbopack's workspace root to this repo. A stray package-lock.json in
// the home directory otherwise makes root autodetection print a warning on
// every dev-server start.
const turbopackRoot = path.dirname(fileURLToPath(import.meta.url));

const nextConfig = {
  turbopack: {
    root: turbopackRoot,
  },
  // Self-contained server bundle (.next/standalone + server.js) for the
  // Hugging Face Space Docker image — no node_modules needed at runtime.
  output: "standalone",
  // Require the neon driver at runtime instead of bundling it: its config
  // lives on module-level statics (neonConfig), which local development
  // overrides via scripts/neon-local.mjs — bundling would create a second,
  // unreachable instance.
  serverExternalPackages: [
    "@neondatabase/serverless",
    "microsoft-cognitiveservices-speech-sdk",
  ],
  allowedDevOrigins,
  // Marks this upgrade as driven by a published security advisory
  // (next upgrade --agent=security).
  experimental: {
    agentUpgrade: "security",
  },
};

export default nextConfig;
