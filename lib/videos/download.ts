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
  // Large files (ProRes MOVs run to hundreds of MB) need proportionally
  // longer: revoking at 1s cancelled a 169 MB download outright in the
  // embedded Chromium (0 bytes saved), while small files are unaffected.
  const revokeDelayMs = Math.min(
    60_000,
    Math.max(1_000, Math.ceil(file.size / 10_000_000) * 1_000),
  );
  setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
}
