export function downloadVideoFile(file: File): void {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Safari can still be opening the blob after the click's first task. Give
  // the download navigation time to consume it before releasing the URL.
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
