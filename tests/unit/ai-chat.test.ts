import { describe, expect, it, vi } from "vitest";
import { defaultSettings } from "../../src/shared/ai/settings";
import type { AiSettingsView } from "../../src/shared/ai/types";
import { parseInline, parseMarkdown, safeHref } from "../../src/plugins/ai-chat/markdown";
import { prepareDocument, readyProviders, setupProblem } from "../../src/plugins/ai-chat/prepare";
import { ChatSession, documentKey } from "../../src/plugins/ai-chat/session";

describe("answer Markdown", () => {
  it("reads the blocks chat answers use", () => {
    const blocks = parseMarkdown("## Summary\n\nThe bill is **$40**.\n\n- Water: $10\n- Power: $30\n\n1. one\n2. two\n\n```\ncode\n```\n\n> quoted\n\n| Item | Cost |\n|---|---|\n| Water | $10 |");
    expect(blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "list", "list", "code", "quote", "table"]);
    expect(blocks[2]).toMatchObject({ type: "list", ordered: false, items: [[{ type: "text", text: "Water: $10" }], [{ type: "text", text: "Power: $30" }]] });
    expect(blocks[6]).toMatchObject({ type: "table", rows: [[[{ text: "Water" }], [{ text: "$10" }]]] });
  });

  it("reads inline marks and page citations", () => {
    expect(parseInline("See **p. 4** and `x_y` or *pages 2–3*.")).toEqual([
      { type: "text", text: "See " },
      { type: "strong", children: [{ type: "page", page: 4, text: "p. 4" }] },
      { type: "text", text: " and " },
      { type: "code", text: "x_y" },
      { type: "text", text: " or " },
      { type: "em", children: [{ type: "page", page: 2, text: "pages 2–3" }] },
      { type: "text", text: "." },
    ]);
    expect(parseInline("snake_case_name")).toEqual([{ type: "text", text: "snake_case_name" }]);
  });

  it("only links to web and mail addresses", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com");
    expect(safeHref("javascript:alert(1)")).toBeUndefined();
    expect(parseInline("[click](javascript:alert(1))")).toEqual([{ type: "text", text: "click" }, { type: "text", text: ")" }]);
    expect(parseInline("[site](https://example.com)")[0]).toMatchObject({ type: "link", href: "https://example.com" });
  });
});

const viewWith = (patch: Partial<AiSettingsView["hasKey"]> = {}, local = ""): AiSettingsView => {
  const settings = defaultSettings();
  settings.providers.local.model = local;
  settings.providers.local.enabled = !!local;
  return { settings, hasKey: { anthropic: false, openai: false, gemini: false, local: false, ...patch }, secureStorage: true };
};

describe("provider readiness", () => {
  it("asks for what's missing", () => {
    expect(setupProblem("anthropic", viewWith())).toMatch(/Claude API key/);
    expect(setupProblem("anthropic", viewWith({ anthropic: true }))).toBeUndefined();
    expect(setupProblem("local", viewWith())).toMatch(/local model/);
    expect(setupProblem("claudeCode", viewWith(), { found: false, error: "Not installed." })).toMatch(/Not installed/);
  });

  it("picks providers that can answer", () => {
    expect(readyProviders(viewWith({ gemini: true }), { found: true })).toEqual(["gemini", "claudeCode"]);
    expect(readyProviders(viewWith({}, "llama3.1"), { found: false })).toEqual(["local"]);
  });
});

describe("ChatSession", () => {
  it("gives each AI only its own earlier answers", () => {
    const session = new ChatSession("k");
    session.exchanges.push(
      { question: "Q1", answers: [{ provider: "anthropic", requestId: "a", text: "Claude says", status: "done" }, { provider: "gemini", requestId: "b", text: "", status: "error" }] },
      { question: "Q2", answers: [{ provider: "gemini", requestId: "c", text: "Gemini says", status: "done" }] },
    );
    expect(session.historyFor("anthropic")).toEqual([{ role: "user", text: "Q1" }, { role: "assistant", text: "Claude says" }]);
    expect(session.historyFor("gemini")).toEqual([{ role: "user", text: "Q2" }, { role: "assistant", text: "Gemini says" }]);
    expect(session.busy).toBe(false);
  });

  it("keys documents by content, not tab", () => {
    expect(documentKey("fp", "a.pdf", 10)).toBe(documentKey("fp", "a.pdf", 10));
    expect(documentKey("fp", "a.pdf", 10)).not.toBe(documentKey("fp2", "a.pdf", 10));
  });
});

describe("prepareDocument", () => {
  const facts = (pageCount: number, encrypted = false) => ({ key: "k", name: "x.pdf", pageCount, data: new Uint8Array(100), encrypted });
  const pages = [{ page: 1, text: "Plenty of readable words on the first page." }];

  it("sends the PDF without extracting text when it fits", async () => {
    const getPages = vi.fn(async () => pages);
    const prepared = await prepareDocument("anthropic", facts(5), defaultSettings(), getPages);
    expect(prepared).toMatchObject({ document: { mode: "pdf" } });
    expect(getPages).not.toHaveBeenCalled();
  });

  it("sends text with a notice for long PDFs", async () => {
    const prepared = await prepareDocument("anthropic", facts(700), defaultSettings(), async () => pages);
    expect(prepared).toMatchObject({ document: { mode: "text", text: expect.stringContaining("--- Page 1 ---") }, notice: expect.stringMatching(/700 pages/) });
  });

  it("explains instead of sending an empty scan", async () => {
    const prepared = await prepareDocument("local", facts(3), defaultSettings(), async () => [{ page: 1, text: "" }]);
    expect(prepared).toEqual({ error: expect.stringMatching(/scanned/) });
  });
});
