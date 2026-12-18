/**
 * A staging upload that failed, classified for the caller: `retryable`
 * distinguishes a transient network/service hiccup (worth an immediate
 * retry) from a store that will still be broken seconds later — suspended,
 * out of quota, or with rejected/missing credentials. The message is safe
 * to show to the user: it names the operator action (check quota/billing or
 * storage configuration) instead of leaking SDK internals, and never
 * contains credentials.
 */
export class StorageStageError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "StorageStageError";
    this.retryable = retryable;
  }
}

const SUSPENDED_MESSAGE =
  "The file could not be saved to storage because the storage store is suspended. Check the storage quota/billing in the provider dashboard, free up space if needed, then try again.";
const CONFIGURATION_MESSAGE =
  "The file could not be saved to storage because the storage credentials were rejected or the store is unavailable. Check the storage configuration, then try again.";
const LIMIT_MESSAGE =
  "The file could not be saved to storage because it exceeds the storage limits (file size or store quota). Free up storage space, then try again.";
const TRANSIENT_MESSAGE =
  "The file could not be saved to storage. Please try again.";

const TRANSIENT_NETWORK =
  /fetch failed|terminated|aborted|premature|socket|timed? ?out|econnreset|econnrefused|econnaborted|etimedout|epipe|enotfound|eai_again|und_err/i;

/**
 * Classify a driver failure from `stageServerFile` into a StorageStageError.
 * Matching is by SDK error class name first (Vercel Blob errors carry stable
 * names) with message patterns as a fallback for the S3/HF drivers and for
 * errors reshaped by bundling.
 */
export function toStorageStageError(error: unknown): StorageStageError {
  if (error instanceof StorageStageError) return error;
  const message = error instanceof Error ? error.message : "";
  // SDK error subclasses (e.g. Vercel Blob's) leave `name` as plain "Error";
  // the distinguishing class name lives on the constructor.
  const ctorName =
    error && typeof error === "object"
      ? ((error as { constructor?: { name?: string } }).constructor?.name ?? "")
      : "";
  const name =
    error instanceof Error && error.name !== "Error" ? error.name : ctorName;
  const text = `${name} ${message}`;

  if (name === "BlobStoreSuspendedError" || /suspended/i.test(text)) {
    return new StorageStageError(SUSPENDED_MESSAGE, false);
  }
  if (
    name === "BlobAccessError" ||
    name === "BlobStoreNotFoundError" ||
    /access denied|store does not exist|invalid token|no blob credentials|oidc is enabled|client token|pathname mismatch|content type mismatch/i.test(
      text,
    )
  ) {
    return new StorageStageError(CONFIGURATION_MESSAGE, false);
  }
  // Missing-driver-configuration errors are written as operator-facing
  // messages at the throw site (they name the missing variable and carry no
  // secret value), so surface them verbatim.
  if (
    /storage driver is missing|storage driver needs|STORAGE_DRIVER must be/i.test(
      message,
    )
  ) {
    return new StorageStageError(message, false);
  }
  if (
    name === "BlobFileTooLargeError" ||
    /file is too large|file length cannot be greater|entity too large|payload too large|quota/i.test(
      text,
    )
  ) {
    return new StorageStageError(LIMIT_MESSAGE, false);
  }
  if (
    name === "BlobServiceNotAvailable" ||
    name === "BlobServiceRateLimited" ||
    /service is currently not available|too many requests/i.test(text) ||
    TRANSIENT_NETWORK.test(text)
  ) {
    return new StorageStageError(TRANSIENT_MESSAGE, true);
  }
  return new StorageStageError(TRANSIENT_MESSAGE, true);
}
