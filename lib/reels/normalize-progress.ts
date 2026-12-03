/**
 * In-memory progress registry for in-flight reel normalizations. The prepare
 * route records how far its ffmpeg transcode has gotten, and the progress
 * endpoint lets the composer poll it while the normalization POST is still
 * in flight (the POST body itself is the raw video, so it cannot carry
 * progress events).
 *
 * Local runtime only — normalization never runs on serverless, so a single
 * Node process-scoped Map is enough.
 */

export type NormalizePhase = 'probing' | 'transcoding';

export type NormalizeJobState = {
  phase: NormalizePhase;
  /** 0–1, or null while the phase has no measurable progress. */
  pct: number | null;
};

type NormalizeJobEntry = NormalizeJobState & { updatedAt: number };

// A job outliving its client only wastes a Map entry; the route deletes the
// job in its cleanup, so this TTL only catches abandoned ones.
const JOB_TTL_MS = 10 * 60_000;

const jobs = new Map<string, NormalizeJobEntry>();

export const NORMALIZE_JOB_HEADER = 'x-reel-normalize-job';

export function isValidNormalizeJobId(job: string): boolean {
  return /^[a-zA-Z0-9-]{8,64}$/.test(job);
}

function pruneExpiredJobs(now: number) {
  for (const [id, entry] of jobs) {
    if (now - entry.updatedAt > JOB_TTL_MS) jobs.delete(id);
  }
}

export function setNormalizeJob(id: string, state: NormalizeJobState): void {
  const now = Date.now();
  pruneExpiredJobs(now);
  jobs.set(id, { ...state, updatedAt: now });
}

export function getNormalizeJob(id: string): NormalizeJobState | null {
  const entry = jobs.get(id);
  if (!entry) return null;
  if (Date.now() - entry.updatedAt > JOB_TTL_MS) {
    jobs.delete(id);
    return null;
  }
  return { phase: entry.phase, pct: entry.pct };
}

export function deleteNormalizeJob(id: string): void {
  jobs.delete(id);
}
