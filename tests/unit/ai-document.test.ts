import { describe, expect, it } from "vitest";
import { formatPages, looksScanned, planDocument, providerLimits, scannedProblem, textNotice } from "../../src/shared/ai/document";

const info = (pageCount: number, byteLength = 1_000_000, encrypted = false) => ({ pageCount, byteLength, encrypted });

describe("planDocument", () => {
  it("sends the PDF itself when it fits", () => {
    expect(planDocument("anthropic", info(40), "claude-opus-5-5").mode).toBe("pdf");
    expect(planDocument("openai", info(900)).mode).toBe("pdf");
    expect(planDocument("gemini", info(900)).mode).toBe("pdf");
    expect(planDocument("claudeCode", info(5000, 500_000_000)).mode).toBe("pdf");
  });

  it("falls back to text past Claude's page limit, which is lower on 200K-context models", () => {
    expect(planDocument("anthropic", info(601), "claude-opus-5-5")).toMatchObject({ mode: "text", reason: "too-many-pages", maxPages: 600 });
    expect(planDocument("anthropic", info(101), "claude-sonnet-4-5")).toMatchObject({ mode: "text", maxPages: 100 });
    expect(planDocument("anthropic", info(101), "claude-haiku-4-5").mode).toBe("text");
    expect(planDocument("anthropic", info(500), "claude-sonnet-5-5").mode).toBe("pdf");
    expect(planDocument("gemini", info(1001))).toMatchObject({ mode: "text", reason: "too-many-pages" });
  });

  it("falls back to text for files over the request size limit", () => {
    expect(planDocument("anthropic", info(10, 30 * 1024 * 1024))).toMatchObject({ mode: "text", reason: "too-large" });
    expect(planDocument("openai", info(10, 40 * 1024 * 1024))).toMatchObject({ mode: "text", reason: "too-large" });
  });

  it("sends text for password-protected PDFs and always for local models", () => {
    expect(planDocument("anthropic", info(3, 1000, true))).toMatchObject({ mode: "text", reason: "encrypted" });
    expect(planDocument("claudeCode", info(3, 1000, true))).toMatchObject({ mode: "text", reason: "encrypted" });
    expect(planDocument("local", info(3), "", 12_000)).toMatchObject({ mode: "text", reason: "local", maxChars: 12_000 });
  });

  it("keeps the local text budget it's given", () => {
    expect(providerLimits("local", "", 99_000).maxChars).toBe(99_000);
  });
});

describe("formatPages", () => {
  const pages = [
    { page: 1, text: "Invoice 123" },
    { page: 2, text: "Line items" },
    { page: 3, text: "Total $40" },
  ];

  it("marks each page", () => {
    const result = formatPages(pages, 10_000);
    expect(result.text).toContain("--- Page 1 ---\nInvoice 123");
    expect(result.text).toContain("--- Page 3 ---\nTotal $40");
    expect(result).toMatchObject({ includedPages: 3, truncated: false });
  });

  it("keeps whole pages within the budget", () => {
    const result = formatPages(pages, 60);
    expect(result).toMatchObject({ includedPages: 2, truncated: true });
    expect(result.text).not.toContain("Page 3");
    expect(result.text.length).toBeLessThanOrEqual(60);
  });

  it("cuts a first page that alone is over the budget instead of sending nothing", () => {
    const result = formatPages([{ page: 1, text: "x".repeat(500) }], 100);
    expect(result).toMatchObject({ includedPages: 1, truncated: true });
    expect(result.text.length).toBe(100);
  });
});

describe("scanned PDFs", () => {
  it("spots pages without text", () => {
    expect(looksScanned([])).toBe(true);
    expect(looksScanned([{ page: 1, text: "" }, { page: 2, text: " 3 " }])).toBe(true);
    expect(looksScanned([{ page: 1, text: "This page has plenty of real words on it." }])).toBe(false);
  });

  it("explains what to do when only text could be sent", () => {
    expect(scannedProblem("local", planDocument("local", info(3)))).toMatch(/scanned/);
    expect(scannedProblem("anthropic", planDocument("anthropic", info(700)))).toMatch(/Claude Code/);
    expect(scannedProblem("anthropic", planDocument("anthropic", info(7)))).toBeUndefined();
  });
});

describe("textNotice", () => {
  it("says when a long PDF went as text, and how much", () => {
    const plan = planDocument("anthropic", info(700), "claude-opus-5-5");
    const notice = textNotice("anthropic", plan, { text: "", includedPages: 450, truncated: true }, 700);
    expect(notice).toBe("This PDF has 700 pages, more than Claude reads at once (600), so it got the text of pages 1–450 of 700, as much as fits.");
  });

  it("says nothing for a local model that got the whole text", () => {
    expect(textNotice("local", planDocument("local", info(3)), { text: "", includedPages: 3, truncated: false }, 3)).toBeUndefined();
  });
});
