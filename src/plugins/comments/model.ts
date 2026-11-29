import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PdfRef } from "../../host/types";

/** Annotation subtypes that represent reviewer markup rather than links or form fields. */
export const MARKUP_SUBTYPES = new Set([
  "Text", "FreeText", "Highlight", "Underline", "StrikeOut", "Squiggly", "Caret",
  "Square", "Circle", "Line", "Polygon", "PolyLine", "Ink", "Stamp", "FileAttachment",
]);

export const SUBTYPE_LABELS: Record<string, string> = {
  Text: "Note", FreeText: "Text box", StrikeOut: "Strikethrough", PolyLine: "Polyline", FileAttachment: "Attachment",
  Square: "Rectangle", Circle: "Ellipse", Ink: "Freehand",
};

export interface DocumentComment {
  /** pdf.js's annotation id: "12R" for object 12, or an internal id for annotations that aren't objects. */
  id: string;
  /** The annotation's object, when it has one (needed to reply to it or delete it). */
  ref: PdfRef | null;
  page: number;
  subtype: string;
  author: string;
  contents: string;
  modified?: Date;
  /** [x1, y1, x2, y2] in PDF user space. */
  rect: number[];
  /** The text under a highlight, when pdf.js could extract it. */
  quote?: string;
  /** The id of the comment this one answers. */
  inReplyTo?: string;
  /** Answers, oldest first (only on top-level comments). */
  replies: DocumentComment[];
}

export interface RawAnnotation {
  id: string;
  subtype: string;
  rect: number[];
  /** Highlights: 8 numbers (4 corners) per marked line. */
  quadPoints?: ArrayLike<number> | null;
  /** Ink: one flat [x0, y0, x1, y1, …] list per stroke. */
  inkLists?: ArrayLike<number>[] | null;
  /** Polygons: a flat [x0, y0, x1, y1, …] list. */
  vertices?: ArrayLike<number> | null;
  borderStyle?: { width?: number } | null;
  contentsObj?: { str?: string };
  titleObj?: { str?: string };
  modificationDate?: string | null;
  creationDate?: string | null;
  inReplyTo?: string | null;
  replyType?: string;
  overlaidText?: string;
}

/** "12R" -> { num: 12, gen: 0 }; "12R3" -> { num: 12, gen: 3 }; null for pdf.js internal ids. */
export function parseRef(id: string): PdfRef | null {
  const match = /^(\d+)R(\d*)$/.exec(id);
  return match ? { num: Number(match[1]), gen: match[2] ? Number(match[2]) : 0 } : null;
}

/** Parses a PDF date string ("D:20240131120000+01'00'"). */
export function parsePdfDate(value: string | null | undefined): Date | undefined {
  const match = value?.match(/^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Z+-])?(\d{2})?'?(\d{2})?/);
  if (!match) return undefined;
  const [, y, mo = "01", d = "01", hh = "00", mm = "00", ss = "00", tz, tzh = "00", tzm = "00"] = match;
  let utc = Date.UTC(+y, +mo - 1, +d, +hh, +mm, +ss);
  if (tz === "+" || tz === "-") utc -= (tz === "+" ? 1 : -1) * (+tzh * 60 + +tzm) * 60_000;
  return new Date(utc);
}

/** A PDF date string for `date` in local time, e.g. "D:20261127150405+01'00'". */
export function formatPdfDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return `D:${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}'${pad(abs % 60)}'`;
}

/** A reply in the PDF sense: an annotation with /IRT and a reply type of R (not a Group member). */
export function isReply(annotation: RawAnnotation): boolean {
  return !!annotation.inReplyTo && (annotation.replyType ?? "R") === "R";
}

export function toComment(annotation: RawAnnotation, page: number): DocumentComment {
  return {
    id: annotation.id,
    ref: parseRef(annotation.id),
    page,
    subtype: annotation.subtype,
    author: annotation.titleObj?.str?.trim() ?? "",
    contents: annotation.contentsObj?.str?.trim() ?? "",
    modified: parsePdfDate(annotation.modificationDate ?? annotation.creationDate),
    rect: annotation.rect,
    quote: annotation.overlaidText?.trim() || undefined,
    inReplyTo: annotation.inReplyTo ?? undefined,
    replies: [],
  };
}

/**
 * Threads comments: replies (also replies to replies) go under the top-level
 * comment they answer, oldest first. Top-level comments are ordered by page,
 * then top to bottom, then left to right. Markup without text or replies is
 * left out, except notes and text boxes.
 */
export function buildThreads(comments: DocumentComment[]): DocumentComment[] {
  const byId = new Map(comments.map((c) => [c.id, c]));
  const rootOf = (comment: DocumentComment): DocumentComment => {
    const seen = new Set<string>();
    let current = comment;
    while (current.inReplyTo && byId.has(current.inReplyTo) && !seen.has(current.id)) {
      seen.add(current.id);
      current = byId.get(current.inReplyTo)!;
    }
    return current;
  };
  const roots: DocumentComment[] = [];
  for (const comment of comments) {
    const root = comment.inReplyTo ? rootOf(comment) : comment;
    if (root === comment) roots.push(comment);
    else root.replies.push(comment);
  }
  const time = (c: DocumentComment) => c.modified?.getTime() ?? 0;
  for (const root of roots) root.replies.sort((a, b) => time(a) - time(b));
  return roots
    .filter((c) => c.contents || c.replies.length || c.subtype === "Text" || c.subtype === "FreeText")
    .sort((a, b) => a.page - b.page || b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0]);
}

/**
 * Everything that answers `comment` in its thread, directly or through other
 * replies (threads list every reply flat under the top-level comment).
 */
export function repliesTo(comment: DocumentComment, thread: DocumentComment): DocumentComment[] {
  if (comment === thread) return thread.replies;
  const found: DocumentComment[] = [];
  const ids = new Set([comment.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const reply of thread.replies) {
      if (reply.inReplyTo && ids.has(reply.inReplyTo) && !ids.has(reply.id)) {
        ids.add(reply.id);
        found.push(reply);
        grew = true;
      }
    }
  }
  return found;
}

/** Threads the markup annotations of each page (pages[0] is page 1). */
export function threadsFrom(pages: RawAnnotation[][]): DocumentComment[] {
  const comments: DocumentComment[] = [];
  pages.forEach((annotations, index) => {
    for (const annotation of annotations) {
      if (!MARKUP_SUBTYPES.has(annotation.subtype)) continue;
      // Group members are drawn as part of their parent and have no text of their own.
      if (annotation.inReplyTo && annotation.replyType === "Group") continue;
      comments.push(toComment(annotation, index + 1));
    }
  });
  return buildThreads(comments);
}

export async function collectComments(pdf: PDFDocumentProxy, onProgress?: (done: number) => void, signal?: AbortSignal): Promise<DocumentComment[]> {
  const pages: RawAnnotation[][] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    if (signal?.aborted) break;
    const page = await pdf.getPage(pageNumber);
    pages.push((await page.getAnnotations({ intent: "display" })) as RawAnnotation[]);
    onProgress?.(pageNumber);
  }
  return threadsFrom(pages);
}

/**
 * The comment after (or before) the selected one, wrapping around. With none
 * selected it's the first comment on or after the current page (or the last on
 * or before it, going back).
 */
export function adjacentThread(threads: DocumentComment[], selectedId: string | null, currentPage: number, direction: 1 | -1): DocumentComment | null {
  if (!threads.length) return null;
  const index = selectedId ? threads.findIndex((t) => t.id === selectedId) : -1;
  if (index >= 0) return threads[(index + direction + threads.length) % threads.length];
  if (direction === 1) return threads.find((t) => t.page >= currentPage) ?? threads[0];
  return [...threads].reverse().find((t) => t.page <= currentPage) ?? threads[threads.length - 1];
}
