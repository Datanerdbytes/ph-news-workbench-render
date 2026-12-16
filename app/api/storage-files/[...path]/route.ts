import { requireWorkspace, unauthorized } from "@/lib/session";
import { openStagedBlob } from "@/lib/storage";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ path: string[] }> };

/**
 * Browser-facing read path for local-driver staged files. The DB stores
 * `local-staged://<key>` URLs, which a browser cannot dereference, so
 * previews (`imageSrc`) map them to this route instead.
 *
 * Authorization is scoped, not just "any logged-in user": the file must be
 * owned by the requesting user (a tracked browser staging upload) or belong
 * to their workspace (avatar job, caption render, or download job output).
 * Unowned keys answer 404 so existence is not leaked across workspaces.
 * Range requests are forwarded to `openStagedBlob`, which owns key
 * validation, traversal guards, and 206 semantics for the local driver.
 */
export async function GET(request: Request, context: Context) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();

  const { path } = await context.params;
  const key = path.join("/");
  if (!key) {
    return Response.json(
      { error: "The file could not be loaded." },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const url = `local-staged://${key}`;

  let owned = false;
  try {
    const rows = (await sql`
      SELECT
        EXISTS(
          SELECT 1 FROM staged_uploads
          WHERE url = ${url} AND user_id = ${access.user.id}
        ) AS staged,
        EXISTS(
          SELECT 1 FROM avatar_jobs
          WHERE blob_url = ${url} AND workspace_id = ${access.workspace.id}
        ) AS avatar,
        EXISTS(
          SELECT 1 FROM avatar_caption_jobs c
          JOIN avatar_jobs j ON j.id = c.avatar_job_id
          WHERE c.blob_url = ${url} AND j.workspace_id = ${access.workspace.id}
        ) AS caption,
        EXISTS(
          SELECT 1 FROM download_jobs
          WHERE blob_url = ${url} AND workspace_id = ${access.workspace.id}
        ) AS download`) as unknown as Array<Record<string, boolean>>;
    const row = rows[0];
    owned = Boolean(row && (row.staged || row.avatar || row.caption || row.download));
  } catch {
    return Response.json(
      { error: "The file could not be loaded." },
      { status: 502, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (!owned) {
    return Response.json(
      { error: "The file is no longer available." },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  try {
    const range = request.headers.get("range");
    const upstream = await openStagedBlob(url, range ? { range } : {});
    const headers = new Headers(upstream.headers);
    headers.set("Cache-Control", "private, no-store");
    // User-staged bytes on the app origin: never let the browser sniff a
    // declared image/video type into active content.
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Content-Security-Policy", "sandbox");
    const filename = (key.split("/").pop() ?? "file").replace(/"/g, "");
    headers.set("Content-Disposition", `inline; filename="${filename}"`);
    return new Response(upstream.body, {
      status: upstream.status,
      headers,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const missing =
      /does not exist/i.test(message) || /does not belong/i.test(message);
    return Response.json(
      {
        error: missing
          ? "The file is no longer available."
          : "The file could not be loaded.",
      },
      {
        status: missing ? 404 : 502,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }
}
