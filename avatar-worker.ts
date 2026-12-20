import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { avatarEndpoint } from "./lib/avatar/azure";
import {
  CODE_CHANGE_EXIT_CODE,
  collectWatchedSourceFiles,
  findFilesChangedSince,
} from "./lib/workers/code-freshness.ts";
import {
  claimNextAvatarCaptionJob,
  recoverStaleAvatarCaptionJobs,
} from "./lib/avatar/caption-queue";
import { processAvatarCaptionJob } from "./lib/avatar/caption-worker";
import {
  claimNextAvatarJob,
  recoverStaleAvatarJobs,
} from "./lib/avatar/queue";
import { processAvatarJob } from "./lib/avatar/worker";

const workerId = randomUUID();
// Code loaded after this instant counts as "changed under us": a worker
// started before a deploy must not keep serving the old code (see
// lib/workers/code-freshness.ts). Supervisors restart us on exit 75.
const processStartedAt = Date.now();
const rootDir = path.dirname(fileURLToPath(import.meta.url));
let stopping = false;
const active = new Set<Promise<void>>();
const activeCaptions = new Set<Promise<void>>();

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  avatarEndpoint();
  const watchedFiles = await collectWatchedSourceFiles(rootDir);
  console.log(`Avatar worker ready (${workerId}, pid ${process.pid}).`);

  const stop = () => {
    stopping = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  let codeChanged = false;
  while (!stopping) {
    const changed = await findFilesChangedSince(watchedFiles, processStartedAt);
    if (changed.length > 0) {
      codeChanged = true;
      console.error(
        JSON.stringify({
          event: "worker_code_changed",
          files: changed.map((file) => path.relative(rootDir, file)),
        }),
      );
      break;
    }
    try {
      await recoverStaleAvatarJobs();
      await recoverStaleAvatarCaptionJobs();
      // Caption renders are CPU-heavy (frame rendering + encode): run at
      // most one at a time alongside avatar generation.
      while (!stopping && activeCaptions.size < 1) {
        const captionJob = await claimNextAvatarCaptionJob(workerId);
        if (!captionJob) break;
        const captionTask = processAvatarCaptionJob(captionJob)
          .catch((error) => {
            console.error(
              JSON.stringify({
                event: "avatar_caption_job_failed",
                captionJobId: captionJob.id,
                error:
                  error instanceof Error ? error.message : "The caption job could not be processed.",
                stack: error instanceof Error ? error.stack : undefined,
              }),
            );
          })
          .finally(() => activeCaptions.delete(captionTask));
        activeCaptions.add(captionTask);
      }
      while (!stopping && active.size < 2) {
        const job = await claimNextAvatarJob(workerId);
        if (!job) break;
        const task = processAvatarJob(job)
          .catch((error) => {
            console.error(
              JSON.stringify({
                event: "avatar_job_failed",
                jobId: job.id,
                error:
                  error instanceof Error ? error.message : "The avatar job could not be processed.",
                stack: error instanceof Error ? error.stack : undefined,
              }),
            );
          })
          .finally(() => active.delete(task));
        active.add(task);
      }
    } catch {
      console.error(
        JSON.stringify({
          event: "avatar_queue_poll_failed",
          error: "The avatar queue could not be reached.",
        }),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  await Promise.allSettled([...active, ...activeCaptions]);
  if (codeChanged) process.exitCode = CODE_CHANGE_EXIT_CODE;
}

main().catch(() => {
  console.error(
    JSON.stringify({
      event: "avatar_worker_failed",
      error: "The avatar worker could not start.",
    }),
  );
  process.exitCode = 1;
});
