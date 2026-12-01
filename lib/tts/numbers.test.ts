import { describe, expect, it } from "vitest";
import { verbalizeFilipinoNumbers } from "./numbers";

describe("verbalizeFilipinoNumbers", () => {
  it.each([
    ["May 1, 2026", "May one, two thousand twenty-six"],
    ["1,234", "one thousand two hundred thirty-four"],
    ["1,000,000", "one million"],
    ["3.5", "three point five"],
    [".5", "zero point five"],
    ["0.05%", "zero point zero five percent"],
    ["25%", "twenty-five percent"],
    ["10:30", "ten thirty"],
    ["10:05 a.m.", "ten oh five A M"],
    ["13:00", "thirteen hundred"],
    ["12:00 p.m.", "noon"],
    ["1st", "first"],
    ["22nd", "twenty-second"],
    ["103rd", "one hundred third"],
    ["₱1,234.50", "one thousand two hundred thirty-four pesos and fifty centavos"],
    ["₱0.75", "seventy-five centavos"],
    ["$2", "two dollars"],
    ["3.5M", "three point five million"],
    ["3k", "three thousand"],
    ["2b", "two billion"],
    ["10km", "ten kilometers"],
    ["1m", "one meter"],
    ["1mph", "one mile per hour"],
    ["2026-05-12", "May twelfth, two thousand twenty-six"],
    ["5/12/2026", "May twelfth, two thousand twenty-six"],
    ["13/5/2026", "May thirteenth, two thousand twenty-six"],
    ["1/2", "one half"],
    ["3/4", "three quarters"],
    ["10-20", "ten to twenty"],
    ["-5", "minus five"],
  ])("verbalizes %s in English", (input, expected) => {
    expect(verbalizeFilipinoNumbers(input)).toBe(expected);
  });

  it("is idempotent for already verbalized numbers", () => {
    const once = verbalizeFilipinoNumbers(
      "Noong Mayo 12, 2026, bandang 10:30 ng gabi, may 3.5 milyong pasahero at 25% dagdag.",
    );

    expect(verbalizeFilipinoNumbers(once)).toBe(once);
  });

  it("preserves surrounding Tagalog prose and punctuation", () => {
    expect(
      verbalizeFilipinoNumbers(
        "Nagsalita ang MMDA: may 12 pasahero, at 5% lamang ang dumalo.",
      ),
    ).toBe(
      "Nagsalita ang MMDA: may twelve pasahero, at five percent lamang ang dumalo.",
    );
  });
});
