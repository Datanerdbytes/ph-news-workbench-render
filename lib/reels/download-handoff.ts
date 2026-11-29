import { fetchDownloadedVideo } from "./import-download";

export async function openDownloadedVideoForReel(
  jobId: string,
  validate: (file: File) => string | null,
  onReady: (file: File) => void | Promise<void>,
): Promise<void> {
  const { file } = await fetchDownloadedVideo(jobId);
  const error = validate(file);
  if (error) throw new Error(error);
  await onReady(file);
}
