import { BlobAccessError, BlobStoreSuspendedError } from "@vercel/blob";
import { describe, expect, it } from "vitest";
import { StorageStageError, toStorageStageError } from "./storage-stage-error";

function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

describe("toStorageStageError", () => {
  it("treats a suspended store as non-retryable and actionable", () => {
    const result = toStorageStageError(
      namedError("BlobStoreSuspendedError", "This store has been suspended."),
    );
    expect(result).toBeInstanceOf(StorageStageError);
    expect(result.retryable).toBe(false);
    expect(result.message).toMatch(/suspended/i);
    expect(result.message).toMatch(/quota|billing|dashboard/i);
  });

  it("recognizes suspension from the message alone", () => {
    const result = toStorageStageError(
      new Error("This store has been suspended."),
    );
    expect(result.retryable).toBe(false);
    expect(result.message).toMatch(/suspended/i);
  });

  it("treats rejected credentials and missing stores as non-retryable", () => {
    for (const error of [
      namedError(
        "BlobAccessError",
        "Access denied, please provide a valid token for this resource.",
      ),
      namedError("BlobStoreNotFoundError", "This store does not exist."),
      new Error("No blob credentials found. Pass a `token` option."),
    ]) {
      const result = toStorageStageError(error);
      expect(result.retryable).toBe(false);
      expect(result.message).toMatch(/storage/i);
    }
  });

  it("preserves missing-driver-configuration messages as non-retryable", () => {
    const result = toStorageStageError(
      new Error("The s3 storage driver is missing S3_BUCKET."),
    );
    expect(result.retryable).toBe(false);
    expect(result.message).toBe("The s3 storage driver is missing S3_BUCKET.");
  });

  it("treats oversized files and quota exhaustion as non-retryable", () => {
    for (const error of [
      namedError("BlobFileTooLargeError", "File is too large, max 5TB."),
      new Error("You have exceeded your storage quota."),
    ]) {
      const result = toStorageStageError(error);
      expect(result.retryable).toBe(false);
      expect(result.message).toMatch(/storage/i);
    }
  });

  it("treats transient service and network failures as retryable", () => {
    for (const error of [
      namedError(
        "BlobServiceNotAvailable",
        "The blob service is currently not available. Please try again.",
      ),
      namedError(
        "BlobServiceRateLimited",
        "Too many requests please lower the number of concurrent requests",
      ),
      new Error("fetch failed"),
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    ]) {
      const result = toStorageStageError(error);
      expect(result.retryable).toBe(true);
      expect(result.message).toMatch(/could not be saved to storage/i);
    }
  });

  it("defaults unknown staging failures to retryable storage errors", () => {
    const result = toStorageStageError(new Error("something odd happened"));
    expect(result.retryable).toBe(true);
    expect(result.message).not.toContain("something odd");
  });

  it("classifies the real SDK error classes (name stays plain Error)", () => {
    // Guard against SDK classes whose instances report name === "Error":
    // classification must still work via constructor name / message.
    expect(toStorageStageError(new BlobStoreSuspendedError())).toMatchObject({
      retryable: false,
    });
    expect(toStorageStageError(new BlobStoreSuspendedError()).message).toMatch(
      /suspended/i,
    );
    expect(toStorageStageError(new BlobAccessError()).retryable).toBe(false);
  });

  it("passes an existing StorageStageError through unchanged", () => {
    const original = new StorageStageError("already classified", false);
    expect(toStorageStageError(original)).toBe(original);
  });
});
