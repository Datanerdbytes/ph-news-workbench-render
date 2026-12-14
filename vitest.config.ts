import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    // Vitest's default spec-glob would swallow the Playwright suite (e2e/).
    // .next/standalone holds a full copy of the tree from `next build` —
    // running those stale duplicates fails on missing env and double-counts.
    // Nested worktree copies of the repo (ph-news-workbench-hf/*) are separate
    // checkouts with their own suites; running them from here fails on missing
    // env and mixes their failures into this repo's gate. Same exclusion as
    // tsconfig.json so both gates agree on what "this repo" contains.
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "e2e/**",
      "test-results/**",
      "playwright-report/**",
      "**/*.db.test.ts",
      "ph-news-workbench-hf/**",
      // lint-staged backs the tree up to .orca-preparing/<id>/ while running
      // its tasks; the pre-commit `npm run test` then globs those stale copies
      // and fails on modules that cannot resolve outside the real tree.
      "**/.orca-preparing/**",
    ],
  },
});
