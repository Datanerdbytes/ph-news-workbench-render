import { describe, expect, it } from "vitest";
import { bearerMatches } from "./safe-compare";

describe("bearerMatches", () => {
  it("accepts the exact bearer token", () => {
    expect(bearerMatches("Bearer secret-token", "secret-token")).toBe(true);
  });

  it("rejects a wrong token of the same length", () => {
    expect(bearerMatches("Bearer secret-tokex", "secret-token")).toBe(false);
  });

  it("rejects a token that differs only in the first character", () => {
    expect(bearerMatches("Bearer xecret-token", "secret-token")).toBe(false);
  });

  it("rejects a shorter token without throwing on length mismatch", () => {
    expect(bearerMatches("Bearer short", "secret-token")).toBe(false);
  });

  it("rejects a longer token without throwing on length mismatch", () => {
    expect(bearerMatches("Bearer secret-token-extra", "secret-token")).toBe(false);
  });

  it("rejects a missing/undefined header", () => {
    expect(bearerMatches(undefined, "secret-token")).toBe(false);
  });

  it("rejects a header without the Bearer prefix", () => {
    expect(bearerMatches("secret-token", "secret-token")).toBe(false);
    expect(bearerMatches("Basic secret-token", "secret-token")).toBe(false);
  });

  it("rejects an empty presented token", () => {
    expect(bearerMatches("Bearer ", "secret-token")).toBe(false);
  });

  it("never throws on any input shape", () => {
    for (const value of [undefined, "", "Bearer", "Bearer  ", "Bearer 💥", "Bearer a".repeat(10000)]) {
      expect(() => bearerMatches(value, "secret-token")).not.toThrow();
    }
  });
});
