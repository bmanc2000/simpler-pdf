import { describe, expect, it } from "vitest";
import { buildThreads, formatPdfDate, parsePdfDate, parseRef, repliesTo, type DocumentComment } from "../../src/plugins/comments";
import { freehandOutline, lineBoxes, smoothClosedPath, thinOut } from "../../src/plugins/comments/geometry";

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

  it("reads back what formatPdfDate writes", () => {
    const now = new Date(2026, 10, 27, 15, 4, 5);
    const text = formatPdfDate(now);
    expect(text).toMatch(/^D:20261127150405[+-]\d{2}'\d{2}'$/);
    expect(parsePdfDate(text)?.getTime()).toBe(now.getTime());
  });
});

describe("parseRef", () => {
  it("reads pdf.js annotation ids", () => {
    expect(parseRef("12R")).toEqual({ num: 12, gen: 0 });
    expect(parseRef("12R3")).toEqual({ num: 12, gen: 3 });
    expect(parseRef("pdfjs_internal_id_4")).toBeNull();
  });
});

describe("buildThreads", () => {
  const comment = (id: string, extra: Partial<DocumentComment> = {}): DocumentComment => ({
    id, ref: parseRef(id), page: 1, subtype: "Square", author: "A", contents: id, rect: [0, 0, 10, 10], replies: [], ...extra,
  });

  it("puts replies (and replies to replies) under their comment, oldest first", () => {
    const threads = buildThreads([
      comment("1R", { rect: [0, 0, 10, 100] }),
      comment("3R", { subtype: "Text", inReplyTo: "2R", modified: new Date(3000) }),
      comment("2R", { subtype: "Text", inReplyTo: "1R", modified: new Date(2000) }),
      comment("4R", { subtype: "Text", inReplyTo: "1R", modified: new Date(1000) }),
      comment("5R", { rect: [0, 0, 10, 200] }),
    ]);
    expect(threads.map((t) => t.id)).toEqual(["5R", "1R"]); // top of the page first
    expect(threads[1].replies.map((r) => r.id)).toEqual(["4R", "2R", "3R"]);
  });

  it("keeps markup that only has replies, drops empty markup, survives reply loops", () => {
    const threads = buildThreads([
      comment("1R", { contents: "" }),
      comment("2R", { subtype: "Text", inReplyTo: "1R" }),
      comment("3R", { contents: "" }),
      comment("4R", { inReplyTo: "5R" }),
      comment("5R", { inReplyTo: "4R" }),
    ]);
    expect(threads.map((t) => t.id)).toContain("1R");
    expect(threads.map((t) => t.id)).not.toContain("3R");
    expect(threads.flatMap((t) => [t.id, ...t.replies.map((r) => r.id)]).sort()).toEqual(["1R", "2R", "4R", "5R"]);
  });
});

describe("repliesTo", () => {
  it("finds a reply's own answers, however deep, but not its siblings", () => {
    const c = (id: string, inReplyTo?: string): DocumentComment => ({ id, ref: parseRef(id), page: 1, subtype: "Text", author: "", contents: id, rect: [0, 0, 1, 1], replies: [], inReplyTo });
    const [thread] = buildThreads([c("1R"), c("2R", "1R"), c("3R", "2R"), c("4R", "3R"), c("5R", "1R")]);
    const reply = thread.replies.find((r) => r.id === "2R")!;
    expect(repliesTo(reply, thread).map((r) => r.id).sort()).toEqual(["3R", "4R"]);
    expect(repliesTo(thread, thread)).toHaveLength(4);
  });
});

describe("comment geometry", () => {
  it("merges a selection's rectangles into one box per line", () => {
    const lines = lineBoxes([
      { left: 50, top: 30, right: 90, bottom: 42 },
      { left: 10, top: 10, right: 40, bottom: 22 },
      { left: 40, top: 11, right: 80, bottom: 21 },
    ]);
    expect(lines).toEqual([
      { left: 10, top: 10, right: 80, bottom: 22 },
      { left: 50, top: 30, right: 90, bottom: 42 },
    ]);
  });

  it("smooths a drawn outline into a closed curve through its points", () => {
    const square: [number, number][] = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const path = smoothClosedPath(square, 4);
    expect(path).toHaveLength(17);
    expect(path[0]).toEqual(path[16]);
    expect(path[4]).toEqual([100, 0]);
    expect(thinOut([[0, 0], [1, 1], [10, 0]], 4)).toEqual([[0, 0], [10, 0]]);
  });

  it("limits a long freehand stroke", () => {
    const circle = Array.from({ length: 2000 }, (_, i): [number, number] => [Math.cos(i / 318) * 200, Math.sin(i / 318) * 200]);
    const outline = freehandOutline(circle, 60);
    expect(outline.length).toBeLessThanOrEqual(60 * 6 + 1);
    expect(outline[0]).toEqual(outline[outline.length - 1]);
  });
});
