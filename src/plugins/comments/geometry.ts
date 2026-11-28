/** Geometry for the comment tools: page pixels (CSS px from the page's top left) in, PDF points out. */

export type Point = [number, number];

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Merges the rectangles of a text selection into one box per line. Rectangles
 * belong to the same line when they overlap vertically by at least half the
 * smaller one's height. Lines come back top to bottom.
 */
export function lineBoxes(rects: Box[]): Box[] {
  const lines: Box[] = [];
  for (const rect of [...rects].sort((a, b) => a.top - b.top || a.left - b.left)) {
    const height = rect.bottom - rect.top;
    const line = lines.find((l) => {
      const overlap = Math.min(l.bottom, rect.bottom) - Math.max(l.top, rect.top);
      return overlap >= Math.min(height, l.bottom - l.top) / 2;
    });
    if (line) {
      line.left = Math.min(line.left, rect.left);
      line.right = Math.max(line.right, rect.right);
      line.top = Math.min(line.top, rect.top);
      line.bottom = Math.max(line.bottom, rect.bottom);
    } else {
      lines.push({ ...rect });
    }
  }
  return lines.sort((a, b) => a.top - b.top);
}

/** Drops points closer than `minDistance` to the last one kept. */
export function thinOut(points: Point[], minDistance: number): Point[] {
  const kept: Point[] = [];
  for (const point of points) {
    const last = kept[kept.length - 1];
    if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) >= minDistance) kept.push(point);
  }
  return kept;
}

/**
 * Turns a hand-drawn outline into a smooth closed curve (a Catmull-Rom spline
 * through the points), sampled `steps` times per segment. The result ends
 * where it starts.
 */
export function smoothClosedPath(points: Point[], steps = 6): Point[] {
  const n = points.length;
  if (n < 3) return n ? [...points, points[0]] : [];
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = points[(i + 2) % n];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const at = (k: 0 | 1) =>
        0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      out.push([at(0), at(1)]);
    }
  }
  out.push(out[0]);
  return out;
}

/** The outline of a freehand area: thinned to at most `maxPoints` control points, then smoothed and closed. */
export function freehandOutline(points: Point[], maxPoints = 60): Point[] {
  let control = thinOut(points, 4);
  if (control.length > maxPoints) {
    const step = control.length / maxPoints;
    control = Array.from({ length: maxPoints }, (_, i) => control[Math.floor(i * step)]);
  }
  return smoothClosedPath(control);
}

export function bounds(points: Point[]): Box {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}
