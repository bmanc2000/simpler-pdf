import { describe, expect, it } from "vitest";
import { adjacentThread, buildThreads, formatPdfDate, parsePdfDate, parseRef, repliesTo, threadsFrom, type DocumentComment, type RawAnnotation } from "../../src/plugins/comments/model";
import { commentShape, darker, normalizeColor } from "../../src/plugins/comments/overlay";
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

describe("adjacentThread", () => {
  const t = (id: string, page: number): DocumentComment => ({ id, ref: parseRef(id), page, subtype: "Square", author: "", contents: id, rect: [0, 0, 1, 1], replies: [] });
  const threads = [t("1R", 1), t("2R", 3), t("3R", 3), t("4R", 6)];

  it("steps from the selected comment and wraps around", () => {
    expect(adjacentThread(threads, "2R", 1, 1)?.id).toBe("3R");
    expect(adjacentThread(threads, "4R", 1, 1)?.id).toBe("1R");
    expect(adjacentThread(threads, "1R", 1, -1)?.id).toBe("4R");
  });

  it("starts from the current page when nothing is selected", () => {
    expect(adjacentThread(threads, null, 2, 1)?.id).toBe("2R");
    expect(adjacentThread(threads, null, 5, -1)?.id).toBe("3R");
    expect(adjacentThread(threads, null, 7, 1)?.id).toBe("1R");
    expect(adjacentThread(threads, "gone", 4, 1)?.id).toBe("4R");
    expect(adjacentThread([], null, 1, 1)).toBeNull();
  });
});

describe("threadsFrom", () => {
  it("threads markup from every page and skips links and group members", () => {
    const a = (id: string, subtype: string, extra: Partial<RawAnnotation> = {}): RawAnnotation => ({ id, subtype, rect: [0, 0, 10, 10], contentsObj: { str: id }, ...extra });
    const threads = threadsFrom([[a("1R", "Square"), a("2R", "Link")], [a("3R", "Text", { inReplyTo: "1R" }), a("4R", "Ink", { inReplyTo: "1R", replyType: "Group" })]]);
    expect(threads.map((t) => t.id)).toEqual(["1R"]);
    expect(threads[0].replies.map((r) => r.id)).toEqual(["3R"]);
  });
});

describe("commentShape", () => {
  const a = (subtype: string, extra: Partial<RawAnnotation> = {}): RawAnnotation => ({ id: "9R", subtype, rect: [10, 20, 110, 70], ...extra });

  it("draws one box per highlighted line", () => {
    const shape = commentShape(a("Highlight", { quadPoints: new Float32Array([10, 40, 50, 40, 10, 30, 50, 30, 10, 25, 30, 25, 10, 15, 30, 15]) }));
    expect(shape).toEqual({ id: "9R", mode: "text", d: "M10 30H50V40H10ZM10 15H30V25H10Z" });
  });

  it("outlines rectangles inside their border", () => {
    expect(commentShape(a("Square", { borderStyle: { width: 2 } }))).toEqual({ id: "9R", mode: "area", d: "M11 21H109V69H11Z" });
    expect(commentShape(a("Circle"))?.d).toMatch(/^M10\.5 45A49\.5 24\.5 /);
  });

  it("fills a closed freehand outline but not handwriting", () => {
    const loop = [10, 20, 110, 20, 110, 70, 10, 70, 10, 20];
    expect(commentShape(a("Ink", { inkLists: [loop] }))?.mode).toBe("area");
    expect(commentShape(a("Ink", { inkLists: [[10, 20, 60, 70, 110, 20]] }))?.mode).toBe("line");
    expect(commentShape(a("Ink", { inkLists: [loop, loop] }))?.mode).toBe("line");
  });

  it("leaves notes, stamps and broken annotations to pdf.js", () => {
    expect(commentShape(a("Text"))).toBeNull();
    expect(commentShape(a("Stamp"))).toBeNull();
    expect(commentShape(a("Ink", { inkLists: [] }))).toBeNull();
    expect(commentShape(a("Polygon", { vertices: [1, 2] }))).toBeNull();
  });
});

describe("comment colors", () => {
  it("accepts only #rrggbb and darkens for outlines", () => {
    expect(normalizeColor(" #FFD43B ")).toBe("#ffd43b");
    expect(normalizeColor("red")).toBeNull();
    expect(normalizeColor(42)).toBeNull();
    expect(darker("#ffd43b")).toBe("#8c7520");
    expect(darker("nonsense")).toBe(darker("#ffd43b"));
  });
});
