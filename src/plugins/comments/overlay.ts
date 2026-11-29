import type { RawAnnotation } from "./model";

/**
 * Comments on the page are drawn by the app, not from the appearance stored in
 * the PDF, so they take the color chosen in the app and can be hidden. These
 * are the kinds the app draws itself; pdf.js still draws other markup (notes,
 * stamps, text boxes…) from the file.
 */
export const DRAWN_SUBTYPES = new Set(["Highlight", "Square", "Circle", "Polygon", "Ink"]);

/** "text": marked lines of text; "area": a filled, outlined region; "line": an open stroke. */
export type ShapeMode = "text" | "area" | "line";

export interface CommentShape {
  id: string;
  mode: ShapeMode;
  /** SVG path data in PDF user space. */
  d: string;
}

const n = (v: number) => String(Math.round(v * 100) / 100);
const box = (x1: number, y1: number, x2: number, y2: number) =>
  `M${n(Math.min(x1, x2))} ${n(Math.min(y1, y2))}H${n(Math.max(x1, x2))}V${n(Math.max(y1, y2))}H${n(Math.min(x1, x2))}Z`;
const polyline = (points: ArrayLike<number>, close: boolean) => {
  let d = "";
  for (let i = 0; i + 1 < points.length; i += 2) d += `${i ? "L" : "M"}${n(points[i])} ${n(points[i + 1])}`;
  return close && d ? d + "Z" : d;
};

/** How the app draws one annotation, or null for kinds it leaves to pdf.js. */
export function commentShape(annotation: RawAnnotation): CommentShape | null {
  const { id, subtype, rect } = annotation;
  if (!DRAWN_SUBTYPES.has(subtype) || !rect || rect.length < 4) return null;
  const [x1, y1, x2, y2] = rect;
  // The rectangle includes the border; draw the outline along its middle, as viewers do.
  const inset = Math.min((annotation.borderStyle?.width ?? 1) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2);
  const [left, bottom, right, top] = [Math.min(x1, x2) + inset, Math.min(y1, y2) + inset, Math.max(x1, x2) - inset, Math.max(y1, y2) - inset];
  switch (subtype) {
    case "Highlight": {
      const q = annotation.quadPoints;
      if (!q || q.length < 8) return { id, mode: "text", d: box(x1, y1, x2, y2) };
      let d = "";
      for (let i = 0; i + 7 < q.length; i += 8) {
        const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]];
        const ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]];
        d += box(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
      }
      return { id, mode: "text", d };
    }
    case "Square":
      return { id, mode: "area", d: box(left, bottom, right, top) };
    case "Circle": {
      const [cx, cy, rx, ry] = [(left + right) / 2, (bottom + top) / 2, (right - left) / 2, (top - bottom) / 2];
      return { id, mode: "area", d: `M${n(cx - rx)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 0 ${n(cx + rx)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 0 ${n(cx - rx)} ${n(cy)}Z` };
    }
    case "Polygon":
      return annotation.vertices && annotation.vertices.length >= 6 ? { id, mode: "area", d: polyline(annotation.vertices, true) } : null;
    case "Ink": {
      const strokes = (annotation.inkLists ?? []).filter((s) => s.length >= 4);
      if (!strokes.length) return null;
      // A single stroke that ends where it began outlines an area (as the freehand tool draws);
      // anything else (handwriting, a signature, arrows) stays a line.
      const s = strokes[0];
      const gap = Math.hypot(s[0] - s[s.length - 2], s[1] - s[s.length - 1]);
      const closed = strokes.length === 1 && s.length >= 8 && gap <= Math.max(3, 0.05 * Math.hypot(right - left, top - bottom));
      return { id, mode: closed ? "area" : "line", d: strokes.map((stroke) => polyline(stroke, closed)).join("") };
    }
  }
  return null;
}

// ---- Colors ----

export const DEFAULT_COLOR = "#ffd43b";
/** Offered in the color menu; any other color can be picked too. */
export const PRESET_COLORS: { name: string; value: string }[] = [
  { name: "Yellow", value: DEFAULT_COLOR },
  { name: "Green", value: "#69db7c" },
  { name: "Blue", value: "#4dabf7" },
  { name: "Pink", value: "#f783ac" },
  { name: "Orange", value: "#ffa94d" },
  { name: "Purple", value: "#b197fc" },
];

/** "#rrggbb" in lower case, or null if `value` isn't a color in that form. */
export function normalizeColor(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim().toLowerCase() : null;
}

/** The same hue, darker: for outlines. */
export function darker(color: string, factor = 0.55): string {
  const hex = normalizeColor(color) ?? DEFAULT_COLOR;
  const channel = (i: number) => Math.round(parseInt(hex.slice(i, i + 2), 16) * factor).toString(16).padStart(2, "0");
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}
