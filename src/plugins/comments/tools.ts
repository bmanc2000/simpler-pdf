import type { Disposable } from "../../core/disposable";
import { toDisposable } from "../../core/disposable";
import type { DocumentViewer } from "../../viewer/document-viewer";
import { freehandOutline, lineBoxes, type Box, type Point } from "./geometry";

const SVG_NS = "http://www.w3.org/2000/svg";

/** What the comment tools need from a pdf.js page view. */
interface PageView {
  div: HTMLElement;
  viewport: { convertToPdfPoint(x: number, y: number): number[] };
}

function pageView(viewer: DocumentViewer, page: number): PageView | null {
  return (viewer.pdfViewer.getPageView(page - 1) as PageView | undefined) ?? null;
}

/** Where page pixels start, in client coordinates (inside the page's border). */
function pageOrigin(page: HTMLElement): Point {
  const rect = page.getBoundingClientRect();
  return [rect.left + page.clientLeft, rect.top + page.clientTop];
}

function toPdf(view: PageView, [x, y]: Point): number[] {
  const [px, py] = view.viewport.convertToPdfPoint(x, y);
  return [round(px), round(py)];
}

const round = (v: number) => Math.round(v * 100) / 100;

export type DrawKind = "rectangle" | "freehand";

export interface DrawnShape {
  page: number;
  kind: DrawKind;
  /** rectangle: [x1, y1, x2, y2] in PDF space. */
  rect?: number[];
  /** freehand: the smoothed, closed outline in PDF space. */
  path?: number[][];
  /** The outline drawn on the page; remove it once the comment is added or cancelled. */
  preview: Element;
}

/**
 * Lets the user draw one rectangle or freehand area on a page of `viewer`.
 * `done` gets the shape, or null if drawing was cancelled (Escape, or a shape
 * too small to mean anything). Dispose to stop waiting.
 */
export function drawShape(viewer: DocumentViewer, kind: DrawKind, done: (shape: DrawnShape | null) => void): Disposable {
  const container = viewer.container;
  container.classList.add("spdf-drawing");
  let finished = false;
  const stop = () => {
    container.classList.remove("spdf-drawing");
    container.removeEventListener("pointerdown", onDown, true);
    window.removeEventListener("keydown", onKey, true);
  };
  const finish = (shape: DrawnShape | null) => {
    if (finished) return;
    finished = true;
    stop();
    done(shape);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finish(null);
  };

  const onDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const pageElement = (event.target as Element).closest<HTMLElement>(".page[data-page-number]");
    if (!pageElement || !container.contains(pageElement)) return;
    event.preventDefault();
    event.stopPropagation();
    container.removeEventListener("pointerdown", onDown, true);
    const page = Number(pageElement.dataset.pageNumber);
    const at = (e: PointerEvent): Point => {
      const [ox, oy] = pageOrigin(pageElement);
      const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);
      return [clamp(e.clientX - ox, pageElement.clientWidth), clamp(e.clientY - oy, pageElement.clientHeight)];
    };

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.classList.add("spdf-shape-preview");
    const outline = document.createElementNS(SVG_NS, kind === "rectangle" ? "rect" : "path");
    svg.append(outline);
    pageElement.append(svg);
    const start = at(event);
    const points: Point[] = [start];
    const draw = () => {
      if (kind === "rectangle") {
        const [x, y] = points[points.length - 1];
        outline.setAttribute("x", String(Math.min(x, start[0])));
        outline.setAttribute("y", String(Math.min(y, start[1])));
        outline.setAttribute("width", String(Math.abs(x - start[0])));
        outline.setAttribute("height", String(Math.abs(y - start[1])));
      } else {
        outline.setAttribute("d", "M" + points.map((p) => p.join(" ")).join(" L"));
      }
    };
    draw();

    try {
      container.setPointerCapture(event.pointerId);
    } catch {
      // Not a live pointer (e.g. a synthetic event): moves still reach the container.
    }
    const onMove = (e: PointerEvent) => {
      const point = at(e);
      if (kind === "rectangle") points[1] = point;
      else points.push(point);
      draw();
    };
    const onUp = (e: PointerEvent) => {
      container.removeEventListener("pointermove", onMove);
      container.removeEventListener("pointerup", onUp);
      container.removeEventListener("pointercancel", onUp);
      if (container.hasPointerCapture(e.pointerId)) container.releasePointerCapture(e.pointerId);
      onMove(e);
      const view = pageView(viewer, page);
      const xs = points.map((p) => p[0]);
      const ys = points.map((p) => p[1]);
      const tiny = Math.max(...xs) - Math.min(...xs) < 6 || Math.max(...ys) - Math.min(...ys) < 6;
      if (!view || tiny || e.type === "pointercancel") {
        svg.remove();
        finish(null);
        return;
      }
      if (kind === "rectangle") {
        const [a, b] = [toPdf(view, start), toPdf(view, points[1])];
        finish({ page, kind, rect: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], preview: svg });
      } else {
        const smooth = freehandOutline(points);
        outline.setAttribute("d", "M" + smooth.map((p) => p.join(" ")).join(" L") + " Z");
        finish({ page, kind, path: smooth.map((p) => toPdf(view, p)), preview: svg });
      }
    };
    container.addEventListener("pointermove", onMove);
    container.addEventListener("pointerup", onUp);
    container.addEventListener("pointercancel", onUp);
  };

  container.addEventListener("pointerdown", onDown, true);
  window.addEventListener("keydown", onKey, true);
  return toDisposable(() => {
    finished = true;
    stop();
  });
}

export interface TextSelection {
  page: number;
  /** One quadrilateral per line: top left, top right, bottom left, bottom right (x, y each) in PDF space. */
  quads: number[][];
  text: string;
  /** The selection's last line on screen, for placing a button next to it. */
  lastLine: DOMRect;
}

/**
 * The text selected in `viewer`, on the page where the selection starts
 * (a selection running onto other pages is cut at the end of that page).
 */
export function selectedText(viewer: DocumentViewer): TextSelection | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const pageElement = start?.closest<HTMLElement>(".page[data-page-number]");
  if (!pageElement || !viewer.container.contains(pageElement)) return null;
  const layer = pageElement.querySelector(".textLayer")?.getBoundingClientRect();
  const page = Number(pageElement.dataset.pageNumber);
  const view = pageView(viewer, page);
  if (!layer || !view) return null;

  const inside = (r: DOMRect) =>
    r.width > 0.5 && r.height > 0.5 && r.height < layer.height * 0.2 && r.left >= layer.left - 1 && r.right <= layer.right + 1 && r.top >= layer.top - 1 && r.bottom <= layer.bottom + 1;
  const rects = [...range.getClientRects()].filter(inside);
  if (!rects.length) return null;
  const [ox, oy] = pageOrigin(pageElement);
  const lines = lineBoxes(rects.map((r): Box => ({ left: r.left - ox, top: r.top - oy, right: r.right - ox, bottom: r.bottom - oy })));
  const quads = lines.map((l) => [...toPdf(view, [l.left, l.top]), ...toPdf(view, [l.right, l.top]), ...toPdf(view, [l.left, l.bottom]), ...toPdf(view, [l.right, l.bottom])]);
  const last = lines[lines.length - 1];
  return {
    page,
    quads,
    text: selection.toString().trim(),
    lastLine: new DOMRect(last.left + ox, last.top + oy, last.right - last.left, last.bottom - last.top),
  };
}
