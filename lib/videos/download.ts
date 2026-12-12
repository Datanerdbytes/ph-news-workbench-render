export function downloadVideoFile(file: File): void {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoke on the next task so the browser has started the download first.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
