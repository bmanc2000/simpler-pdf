import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Plugin } from "../../core/plugin";
import { h } from "../../ui/dom";

/** Annotation subtypes that represent reviewer markup rather than links or form fields. */
const MARKUP_SUBTYPES = new Set([
  "Text", "FreeText", "Highlight", "Underline", "StrikeOut", "Squiggly", "Caret",
  "Square", "Circle", "Line", "Polygon", "PolyLine", "Ink", "Stamp", "FileAttachment",
]);

const SUBTYPE_LABELS: Record<string, string> = {
  Text: "Note", FreeText: "Text box", StrikeOut: "Strikethrough", PolyLine: "Polyline", FileAttachment: "Attachment",
};

export interface DocumentComment {
  id: string;
  page: number;
  subtype: string;
  author: string;
  contents: string;
  modified?: Date;
  /** [x1, y1, x2, y2] in PDF user space. */
  rect: number[];
}

interface RawAnnotation {
  id: string;
  subtype: string;
  rect: number[];
  contentsObj?: { str?: string };
  titleObj?: { str?: string };
  modificationDate?: string | null;
  inReplyTo?: string;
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

export async function collectComments(pdf: PDFDocumentProxy, onProgress?: (done: number) => void, signal?: AbortSignal): Promise<DocumentComment[]> {
  const comments: DocumentComment[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    if (signal?.aborted) break;
    const page = await pdf.getPage(pageNumber);
    const annotations = (await page.getAnnotations({ intent: "display" })) as RawAnnotation[];
    for (const annotation of annotations) {
      if (!MARKUP_SUBTYPES.has(annotation.subtype)) continue;
      const contents = annotation.contentsObj?.str?.trim() ?? "";
      if (!contents && annotation.subtype !== "Text" && annotation.subtype !== "FreeText") continue;
      comments.push({
        id: annotation.id,
        page: pageNumber,
        subtype: annotation.subtype,
        author: annotation.titleObj?.str?.trim() ?? "",
        contents,
        modified: parsePdfDate(annotation.modificationDate),
        rect: annotation.rect,
      });
    }
    onProgress?.(pageNumber);
  }
  return comments;
}

/** "Comments" sidebar panel listing the document's annotations by page. */
export const commentsPlugin: Plugin = {
  id: "simple-pdf.comments",
  name: "Comments",
  activate({ viewer, sidebar, events, subscriptions }) {
    let container: HTMLElement | null = null;
    let abort: AbortController | null = null;

    const renderList = (comments: DocumentComment[]) => {
      if (!comments.length) return h("p", { class: "panel-empty" }, "This document has no comments.");
      const list = h("div", { class: "comment-list" });
      let lastPage = 0;
      for (const comment of comments) {
        if (comment.page !== lastPage) {
          lastPage = comment.page;
          list.append(h("div", { class: "comment-page" }, `Page ${comment.page}`));
        }
        const meta = [SUBTYPE_LABELS[comment.subtype] ?? comment.subtype, comment.author, comment.modified?.toLocaleString()].filter(Boolean).join(" · ");
        const card = h(
          "button",
          { type: "button", class: "comment-card", "data-annotation": comment.id },
          h("div", { class: "comment-meta" }, meta),
          comment.contents ? h("div", { class: "comment-text" }, comment.contents) : null,
        );
        card.addEventListener("click", () => {
          const [x1, , , y2] = comment.rect;
          viewer.scrollToPoint(comment.page, x1, y2);
        });
        list.append(card);
      }
      return list;
    };

    const refresh = async () => {
      abort?.abort();
      if (!container) return;
      const pdf = viewer.document?.pdf;
      if (!pdf) {
        container.replaceChildren(h("p", { class: "panel-empty" }, "No document open."));
        return;
      }
      const controller = new AbortController();
      abort = controller;
      const status = h("p", { class: "panel-empty" }, "Loading comments…");
      container.replaceChildren(status);
      const comments = await collectComments(pdf, (done) => (status.textContent = `Loading comments… ${done} / ${pdf.numPages}`), controller.signal).catch(() => []);
      if (controller.signal.aborted || !container) return;
      container.replaceChildren(renderList(comments));
    };

    subscriptions.add(
      sidebar.addPanel({
        id: "comments",
        title: "Comments",
        icon: "comment",
        order: 30,
        render(element) {
          container = element;
          void refresh();
          return { dispose: () => (container = null) };
        },
      }),
    );
    subscriptions.add(events.on("document:loaded", () => void refresh()));
    subscriptions.add(events.on("document:closed", () => void refresh()));
    subscriptions.add(events.on("viewer:changed", () => void refresh()));
    subscriptions.add({ dispose: () => abort?.abort() });
  },
};
