import { describe, expect, it } from "vitest";
import { exportFormatLabel, formatExportElapsed } from "./export-format";

describe("formatExportElapsed", () => {
  it("formats seconds under a minute", () => {
    expect(formatExportElapsed(5)).toBe("0:05");
    expect(formatExportElapsed(59)).toBe("0:59");
  });

  it("formats minutes", () => {
    expect(formatExportElapsed(60)).toBe("1:00");
    expect(formatExportElapsed(125)).toBe("2:05");
  });

  it("floors partial seconds", () => {
    expect(formatExportElapsed(61.9)).toBe("1:01");
  });

  it("handles zero and invalid input", () => {
    expect(formatExportElapsed(0)).toBe("0:00");
    expect(formatExportElapsed(-3)).toBe("0:00");
    expect(formatExportElapsed(Number.NaN)).toBe("0:00");
  });
});
