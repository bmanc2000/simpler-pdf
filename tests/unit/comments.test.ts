import { describe, expect, it } from "vitest";
import { parsePdfDate } from "../../src/plugins/comments";

describe("parsePdfDate", () => {
  it("parses full dates with time zones", () => {
    expect(parsePdfDate("D:20240131120000+01'00'")?.toISOString()).toBe("2024-01-31T11:00:00.000Z");
    expect(parsePdfDate("D:20240131120000Z")?.toISOString()).toBe("2024-01-31T12:00:00.000Z");
  });

  it("parses partial dates and rejects garbage", () => {
    expect(parsePdfDate("D:2023")?.toISOString()).toBe("2023-01-01T00:00:00.000Z");
    expect(parsePdfDate("yesterday")).toBeUndefined();
    expect(parsePdfDate(null)).toBeUndefined();
  });
});
