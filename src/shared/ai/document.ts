import { PROVIDER_LABELS, type ProviderId } from "./types";

/**
 * Deciding how a document reaches each model: the PDF itself (models then see
 * the pages, scans and charts included) or only its extracted text (for local
 * models, encrypted PDFs, and PDFs beyond a service's limits).
 */

export interface PageText {
  page: number;
  text: string;
}

interface Limits {
  /** Most pages one request may carry as a PDF; undefined when the service publishes none. */
  maxPages?: number;
  /** Most PDF bytes (before base64, which adds a third) one request may carry. */
  maxBytes?: number;
  /** Most characters of extracted text to send when falling back to text. */
  maxChars: number;
}

const MB = 1024 * 1024;

/** 200K-token-context Claude models, which take at most 100 PDF pages per request. */
const SMALL_CONTEXT_CLAUDE = /haiku-4-5|claude-3|claude-(opus|sonnet)-4-(0|1|5)\b|claude-(opus|sonnet)-4-20/;

/**
 * Published limits, checked November 2026:
 * - Claude: 32 MB per request; 600 pages (100 on 200K-context models).
 * - Gemini: 1000 pages; 50 MB inline.
 * - OpenAI: 50 MB per file and per request; no page limit published.
 */
export function providerLimits(provider: ProviderId, model = "", localMaxChars = 40_000): Limits {
  switch (provider) {
    case "anthropic":
      return SMALL_CONTEXT_CLAUDE.test(model)
        ? { maxPages: 100, maxBytes: 23 * MB, maxChars: 400_000 }
        : { maxPages: 600, maxBytes: 23 * MB, maxChars: 1_200_000 };
    case "gemini":
      return { maxPages: 1000, maxBytes: 36 * MB, maxChars: 1_200_000 };
    case "openai":
      return { maxBytes: 36 * MB, maxChars: 600_000 };
    case "claudeCode":
      // Claude Code reads the file itself, a few pages at a time, so any length works.
      return { maxChars: 2_000_000 };
    case "local":
      return { maxChars: localMaxChars };
  }
}

export type TextReason = "local" | "encrypted" | "too-many-pages" | "too-large";

export interface DocumentPlan {
  mode: "pdf" | "text";
  /** Why text is sent instead of the PDF. */
  reason?: TextReason;
  maxChars: number;
  maxPages?: number;
}

export interface DocumentInfo {
  pageCount: number;
  byteLength: number;
  /** Opened with a password: the services can't read the encrypted file, so they get its text. */
  encrypted: boolean;
}

export function planDocument(provider: ProviderId, info: DocumentInfo, model = "", localMaxChars?: number): DocumentPlan {
  const limits = providerLimits(provider, model, localMaxChars);
  const text = (reason: TextReason): DocumentPlan => ({ mode: "text", reason, maxChars: limits.maxChars, maxPages: limits.maxPages });
  if (provider === "local") return text("local");
  if (info.encrypted) return text("encrypted");
  if (limits.maxPages !== undefined && info.pageCount > limits.maxPages) return text("too-many-pages");
  if (limits.maxBytes !== undefined && info.byteLength > limits.maxBytes) return text("too-large");
  return { mode: "pdf", maxChars: limits.maxChars, maxPages: limits.maxPages };
}

/**
 * A page "has text" when it carries a few words; scanned pages usually have
 * none, or only stray OCR-less marks.
 */
export function looksScanned(pages: PageText[]): boolean {
  if (!pages.length) return true;
  const withText = pages.filter((p) => p.text.replace(/\s+/g, "").length >= 20).length;
  return withText / pages.length < 0.2;
}

export interface FormattedText {
  text: string;
  /** Pages included in full, from the first. */
  includedPages: number;
  truncated: boolean;
}

/** Joins page texts with page markers, keeping whole pages up to maxChars. */
export function formatPages(pages: PageText[], maxChars: number): FormattedText {
  const parts: string[] = [];
  let length = 0;
  let includedPages = 0;
  for (const { page, text } of pages) {
    const part = `--- Page ${page} ---\n${text.trim()}\n`;
    if (length + part.length > maxChars) {
      // Always send something: a first page longer than the budget is cut, not dropped.
      if (!parts.length) {
        parts.push(part.slice(0, maxChars));
        includedPages = 1;
      }
      return { text: parts.join("\n"), includedPages, truncated: true };
    }
    parts.push(part);
    length += part.length + 1;
    includedPages++;
  }
  return { text: parts.join("\n"), includedPages, truncated: false };
}

/** A one-line note shown above an answer when the model got less than the whole PDF. */
export function textNotice(provider: ProviderId, plan: DocumentPlan, formatted: FormattedText, pageCount: number): string | undefined {
  const label = PROVIDER_LABELS[provider];
  const coverage = formatted.truncated
    ? `the text of pages 1–${formatted.includedPages} of ${pageCount}, as much as fits`
    : "the document's text";
  switch (plan.reason) {
    case "local":
      return formatted.truncated ? `The local model got ${coverage}. Raise the text limit in settings if your model has a bigger context window.` : undefined;
    case "encrypted":
      return `This PDF is password-protected, so ${label} got ${coverage} instead of the file.`;
    case "too-many-pages":
      return `This PDF has ${pageCount} pages, more than ${label} reads at once (${plan.maxPages}), so it got ${coverage}.`;
    case "too-large":
      return `This PDF is too large for ${label} to read as a file, so it got ${coverage}.`;
    default:
      return undefined;
  }
}

/** Why a scanned PDF can't be answered from its text, or undefined when it can. */
export function scannedProblem(provider: ProviderId, plan: DocumentPlan): string | undefined {
  const label = PROVIDER_LABELS[provider];
  switch (plan.reason) {
    case "local":
      return "This PDF looks scanned (its pages are images with no text), and local models only get text. Ask Claude, ChatGPT, Gemini or Claude Code, which read the page images.";
    case "encrypted":
      return `This PDF is password-protected and looks scanned, so there's no text to send to ${label}. A copy saved without the password can be sent as a file.`;
    case "too-many-pages":
    case "too-large":
      return `This scanned PDF is longer than ${label} can read at once, and it has no text to send instead. Claude Code reads long PDFs a few pages at a time.`;
    default:
      return undefined;
  }
}
