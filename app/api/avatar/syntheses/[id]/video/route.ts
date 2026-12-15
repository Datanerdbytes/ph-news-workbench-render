import { getAvatarJob } from "@/lib/avatar/queue";
import { requireWorkspace, unauthorized } from "@/lib/session";
import { openStagedBlob } from "@/lib/storage";
import {
  avatarMediaExtension,
  avatarMediaType,
  hasAvatarHeader,
} from "@/lib/avatar/output";
import type { AvatarOutputFormat } from "@/lib/avatar/jobs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_AVATAR_BYTES = 256 * 1024 * 1024;

type Context = { params: Promise<{ id: string }> };

type ByteRange = {
  /** First requested byte; 0 for suffix ranges until resolved against a size. */
  start: number;
  /** Inclusive end, or null for an open-ended `bytes=N-` range. */
  end: number | null;
  /** Set for suffix (`bytes=-N`) ranges that count back from the end. */
  suffix: number | null;
};

const SINGLE_BYTE_RANGE = /^bytes=(\d*)-(\d*)$/;

/**
 * Parse a client `Range` header. Only single byte ranges are honoured;
 * malformed and multipart ranges return `"invalid"` so the caller serves the
 * full file instead (RFC 9110 lets a server ignore any Range it dislikes).
 */
function parseRangeHeader(value: string): ByteRange | "invalid" {
  const match = SINGLE_BYTE_RANGE.exec(value.trim());
  if (!match) return "invalid";
  const [, startRaw, endRaw] = match;
  if (startRaw === "" && endRaw === "") return "invalid";
  if (startRaw === "") {
    const suffix = Number(endRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    return { start: 0, end: null, suffix };
  }
  const start = Number(startRaw);
  if (!Number.isSafeInteger(start)) return "invalid";
  if (endRaw === "") return { start, end: null, suffix: null };
  const end = Number(endRaw);
  if (!Number.isSafeInteger(end) || end < start) return "invalid";
  return { start, end, suffix: null };
}

/** First byte a range will serve, resolved against a known object size. */
function rangeStart(range: ByteRange, size: number): number {
  if (range.suffix !== null) return Math.max(0, size - range.suffix);
  return range.start;
}

function unsatisfiableRange(range: ByteRange, size: number): boolean {
  // A missing or zero size in the job row is unreliable metadata; let the
  // store decide rather than refusing every range up front.
  if (size <= 0) return false;
  return rangeStart(range, size) >= size;
}

function validatedAvatarBody(
  body: ReadableStream<Uint8Array>,
  outputFormat: AvatarOutputFormat,
  options: { validateHeader: boolean },
): ReadableStream<Uint8Array> {
  let size = 0;
  let header = new Uint8Array(0);
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > MAX_AVATAR_BYTES) {
          controller.error(new Error("The avatar video is too large."));
          return;
        }
        // A partial response that does not start at byte 0 begins mid-file,
        // so its first bytes can never match the container header.
        if (options.validateHeader && header.length < 8) {
          const needed = 8 - header.length;
          const combined = new Uint8Array(
            header.length + Math.min(needed, chunk.byteLength),
          );
          combined.set(header);
          combined.set(chunk.subarray(0, needed), header.length);
          header = combined;
        }
        controller.enqueue(chunk);
      },
      flush(controller) {
        if (options.validateHeader && !hasAvatarHeader(header, outputFormat)) {
          controller.error(
            new Error(
              `The avatar source is not a valid ${outputFormat === "webm" ? "WebM" : "MP4"} video.`,
            ),
          );
          return;
        }
      },
    }),
  );
}

export async function GET(request: Request, context: Context) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const { id } = await context.params;
  const job = await getAvatarJob(id, access.workspace.id);
  if (!job || job.status !== "completed" || !job.blob_url) {
    return Response.json(
      { error: "Avatar video not found." },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const rangeHeader = request.headers.get("range");
  const range = rangeHeader ? parseRangeHeader(rangeHeader) : null;
  const fileSizeValue = Number(job.file_size);
  const knownSize =
    Number.isFinite(fileSizeValue) && fileSizeValue >= 0 ? fileSizeValue : null;

  // Storage reports an unsatisfiable range as a generic read failure, which
  // would surface as a 502. Refuse it here so seeking past the end answers
  // 416 the way RFC 9110 expects.
  if (range && range !== "invalid" && knownSize !== null && unsatisfiableRange(range, knownSize)) {
    return new Response(
      JSON.stringify({ error: "The requested range is outside the avatar video." }),
      {
        status: 416,
        headers: {
          "Content-Type": "application/json",
          "Content-Range": `bytes */${knownSize}`,
          "Cache-Control": "private, no-store",
        },
      },
    );
  }

  try {
    const forwardRange = range && range !== "invalid" ? rangeHeader : null;
    const upstream = await openStagedBlob(
      job.blob_url,
      forwardRange ? { range: forwardRange } : {},
    );
    if (!upstream.body) throw new Error("The avatar video is empty.");
    const lengthHeader = upstream.headers.get("content-length");
    const contentLength = lengthHeader === null ? NaN : Number(lengthHeader);
    const storedSize = Number(job.file_size);
    if (
      (Number.isFinite(contentLength) && contentLength > MAX_AVATAR_BYTES) ||
      (Number.isFinite(storedSize) && storedSize > MAX_AVATAR_BYTES)
    ) {
      await upstream.body?.cancel().catch(() => {});
      return Response.json(
        { error: "The avatar video is too large." },
        { status: 413, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const outputFormat = job.output_format === "webm" ? "webm" : "mp4";
    // An honoured range answers 206 with the served offset; a store that
    // ignores Range answers 200 with the whole file from byte 0.
    const partial = upstream.status === 206;
    const contentRange = partial ? upstream.headers.get("content-range") : null;
    const offsetMatch = contentRange ? /^bytes (\d+)-/.exec(contentRange) : null;
    const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
    // Magic-byte validation is only possible when the body includes the
    // first 8 bytes of the file.
    const coversStart =
      offset === 0 &&
      (range === null ||
        range === "invalid" ||
        range.suffix !== null ||
        range.end === null ||
        range.end >= 7);
    const headers = new Headers({
      "Content-Type": avatarMediaType(outputFormat),
      // Completed job media is immutable at this job-scoped URL (a new
      // generation is a new job/id), so let the browser cache it hard:
      // with no-store every preview mount/seek/range re-read the bytes
      // from Blob storage through this route, multiplying egress.
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Disposition": `inline; filename="avatar.${avatarMediaExtension(outputFormat)}"`,
      "X-Content-Type-Options": "nosniff",
      // Without this the browser treats the avatar as an unseekable stream:
      // it cannot resume after a stall or seek, and playback keeps buffering.
      "Accept-Ranges": "bytes",
    });
    if (contentRange) headers.set("Content-Range", contentRange);
    if (Number.isFinite(contentLength) && contentLength >= 0) {
      headers.set("Content-Length", String(contentLength));
    }
    return new Response(
      validatedAvatarBody(upstream.body, outputFormat, {
        validateHeader: coversStart,
      }),
      {
        status: partial ? 206 : 200,
        headers,
      },
    );
  } catch (error) {
    // A stale job row whose blob was removed (e.g. regenerated avatar) must
    // not look like a network failure — the client would keep retrying until
    // its 60s timeout instead of telling the user to regenerate.
    const missing =
      error instanceof Error && /does not exist/i.test(error.message);
    console.error("avatar media route failed", {
      id,
      blobUrl: job.blob_url,
      error,
    });
    return Response.json(
      {
        error: missing
          ? "The avatar video file is no longer available. Regenerate the avatar."
          : "The avatar video could not be loaded.",
      },
      {
        status: missing ? 404 : 502,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }
}
