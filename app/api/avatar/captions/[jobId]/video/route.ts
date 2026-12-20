import { getAvatarCaptionJob } from "@/lib/avatar/caption-queue";
import { requireWorkspace, unauthorized } from "@/lib/session";
import { openStagedBlob } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_CAPTION_WEBM_BYTES = 1024 * 1024 * 1024;
/** ProRes 4444 MOVs run ~150 Mbps at 1080p30 (no bitrate control exists). */
const MAX_CAPTION_MOV_BYTES = 12 * 1024 * 1024 * 1024;

type Context = { params: Promise<{ jobId: string }> };

export async function GET(request: Request, context: Context) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const { jobId } = await context.params;
  const job = await getAvatarCaptionJob(jobId, access.workspace.id);
  if (!job || job.status !== "completed" || !job.blob_url) {
    return Response.json(
      { error: "Captioned video not found." },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  try {
    const upstream = await openStagedBlob(job.blob_url);
    if (!upstream.body) throw new Error("The captioned video is empty.");
    const lengthHeader = upstream.headers.get("content-length");
    const contentLength = lengthHeader === null ? NaN : Number(lengthHeader);
    // Renders before the VP9 switch are ProRes .mov; serve either by the
    // stored blob's extension (staged keys append a random suffix after
    // the extension, so match ".mov"/".webm" in the final segment).
    const finalSegment = job.blob_url.split(/[?#]/)[0].split("/").pop() ?? "";
    const isMov = /\.mov($|[-.])/i.test(finalSegment);
    const maxBytes = isMov ? MAX_CAPTION_MOV_BYTES : MAX_CAPTION_WEBM_BYTES;
    const storedSize = Number(job.file_size);
    if (
      (Number.isFinite(contentLength) && contentLength > maxBytes) ||
      (Number.isFinite(storedSize) && storedSize > maxBytes)
    ) {
      await upstream.body?.cancel().catch(() => {});
      return Response.json(
        { error: "The captioned video is too large." },
        { status: 413, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const headers = new Headers({
      "Content-Type": isMov ? "video/quicktime" : "video/webm",
      "Content-Disposition":
        `attachment; filename="avatar-${job.avatar_job_id}-subtitles.${isMov ? "mov" : "webm"}"`,
      // Completed renders are immutable at this job-scoped URL; cache
      // hard so repeat downloads/seeks don't re-read Blob egress.
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
    if (Number.isFinite(contentLength) && contentLength >= 0) {
      headers.set("Content-Length", String(contentLength));
    }
    return new Response(upstream.body, { status: 200, headers });
  } catch (error) {
    const missing =
      error instanceof Error && /does not exist/i.test(error.message);
    console.error("avatar caption media route failed", { id: jobId, error });
    return Response.json(
      {
        error: missing
          ? "The captioned video file is no longer available. Render it again."
          : "The captioned video could not be loaded.",
      },
      {
        status: missing ? 404 : 502,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }
}
