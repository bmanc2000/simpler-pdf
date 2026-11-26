import { describe, expect, it } from "vitest";
import { parsePageRange, selectPages } from "../../src/plugins/print/page-ranges";
import { bestGrid, defaultPaper, layoutSheets, PAPER_SIZES, PRINT_MARGIN, type LayoutSettings } from "../../src/plugins/print/sheet-layout";

const letter = { width: 612, height: 792 };
const landscapeA4 = { width: 841.89, height: 595.28 };
const base: LayoutSettings = { paper: "letter", sizing: "fit", customScale: 100, pagesPerSheet: 2, orientation: "auto" };

describe("parsePageRange", () => {
  it("parses pages, ranges and open-ended ranges in order", () => {
    expect(parsePageRange("1-3, 5", 10)).toEqual([1, 2, 3, 5]);
    expect(parsePageRange("8-", 10)).toEqual([8, 9, 10]);
    expect(parsePageRange("-2; 4", 10)).toEqual([1, 2, 4]);
    expect(parsePageRange(" 7 ", 10)).toEqual([7]);
  });

  it("rejects bad input with a readable message", () => {
    expect(() => parsePageRange("", 10)).toThrow(/Enter the pages/);
    expect(() => parsePageRange("0", 10)).toThrow(/between 1 and 10/);
    expect(() => parsePageRange("3-11", 10)).toThrow(/between 1 and 10/);
    expect(() => parsePageRange("5-2", 10)).toThrow(/backwards/);
    expect(() => parsePageRange("abc", 10)).toThrow(/isn’t a page/);
  });
});

describe("selectPages", () => {
  const choice = { selection: "all" as const, range: "", subset: "all" as const, reverse: false };
  it("handles current page, odd/even page numbers and reverse order", () => {
    expect(selectPages({ ...choice, selection: "current" }, 5, 3)).toEqual([3]);
    expect(selectPages({ ...choice, subset: "odd" }, 5, 1)).toEqual([1, 3, 5]);
    expect(selectPages({ ...choice, selection: "range", range: "2-6", subset: "even", reverse: true }, 6, 1)).toEqual([6, 4, 2]);
  });
});

describe("layoutSheets", () => {
  it("fit scales the page into the printable area and centres it", () => {
    const { sheets, paper } = layoutSheets([letter], [1], base);
    const [p] = sheets[0];
    expect(paper).toEqual({ width: 612, height: 792 });
    // Width is the limiting side for Letter on Letter.
    expect(p.scale).toBeCloseTo((612 - 2 * PRINT_MARGIN) / 612);
    expect(p.x).toBeCloseTo(PRINT_MARGIN);
    expect(p.y + p.height / 2).toBeCloseTo(396);
  });

  it("actual size keeps 100%; shrink only shrinks; custom uses the percentage", () => {
    const small = { width: 300, height: 400 };
    expect(layoutSheets([small], [1], { ...base, sizing: "actual" }).sheets[0][0].scale).toBe(1);
    expect(layoutSheets([small], [1], { ...base, sizing: "shrink" }).sheets[0][0].scale).toBe(1);
    expect(layoutSheets([{ width: 1224, height: 1584 }], [1], { ...base, sizing: "shrink" }).sheets[0][0].scale).toBeLessThan(0.5);
    expect(layoutSheets([letter], [1], { ...base, sizing: "custom", customScale: 50 }).sheets[0][0]).toMatchObject({ scale: 0.5, width: 306 });
  });

  it("auto orientation follows the first page and rotates pages that differ", () => {
    const layout = layoutSheets([letter, landscapeA4], [1, 2], base);
    expect(layout.landscape).toBe(false);
    expect(layout.sheets[0][0].rotate).toBe(0);
    expect(layout.sheets[1][0].rotate).toBe(90);
    expect(layout.sheets[1][0].height).toBeGreaterThan(layout.sheets[1][0].width);
    expect(layoutSheets([landscapeA4], [1], base).landscape).toBe(true);
  });

  it("explicit orientation never rotates pages", () => {
    const layout = layoutSheets([letter, landscapeA4], [1, 2], { ...base, orientation: "portrait" });
    expect(layout.sheets.every((s) => s[0].rotate === 0)).toBe(true);
    expect(layoutSheets([letter], [1], { ...base, orientation: "landscape" }).paper).toEqual({ width: 792, height: 612 });
  });

  it("multiple pages per sheet picks the grid and orientation that make pages largest", () => {
    const pages = [1, 2, 3, 4, 5];
    const two = layoutSheets(Array(5).fill(letter), pages, { ...base, sizing: "multiple", pagesPerSheet: 2 });
    expect(two.landscape).toBe(true); // two portrait pages side by side
    expect(two.sheets.map((s) => s.map((p) => p.page))).toEqual([[1, 2], [3, 4], [5]]);
    expect(two.sheets[0][0].x).toBeLessThan(two.sheets[0][1].x);
    const four = layoutSheets(Array(5).fill(letter), pages, { ...base, sizing: "multiple", pagesPerSheet: 4 });
    expect(four.landscape).toBe(false);
    expect(bestGrid(4, PAPER_SIZES.letter, letter)).toMatchObject({ cols: 2, rows: 2 });
    for (const p of four.sheets[0]) expect(p.x + p.width).toBeLessThanOrEqual(612 - PRINT_MARGIN + 0.01);
  });
});

describe("defaultPaper", () => {
  it("uses Letter in North America and A4 elsewhere", () => {
    expect(defaultPaper("en-US")).toBe("letter");
    expect(defaultPaper("en-IN")).toBe("a4");
    expect(defaultPaper("de")).toBe("a4");
  });
});
