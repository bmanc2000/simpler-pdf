import type { PageSize } from "./layout";

const mm = (width: number, height: number) => ({ microns: { width: width * 1000, height: height * 1000 }, width: (width / 25.4) * 72, height: (height / 25.4) * 72 });
const inches = (width: number, height: number) => ({ microns: { width: width * 25400, height: height * 25400 }, width: width * 72, height: height * 72 });

/** Paper sizes, portrait: `width`/`height` in PDF points (1/72 in); `microns` exact, for the printer. */
export const PAPER_SIZES = {
  letter: { label: "Letter (8.5 × 11 in)", ...inches(8.5, 11) },
  legal: { label: "Legal (8.5 × 14 in)", ...inches(8.5, 14) },
  tabloid: { label: "Tabloid (11 × 17 in)", ...inches(11, 17) },
  a3: { label: "A3 (297 × 420 mm)", ...mm(297, 420) },
  a4: { label: "A4 (210 × 297 mm)", ...mm(210, 297) },
  a5: { label: "A5 (148 × 210 mm)", ...mm(148, 210) },
} as const;

export type PaperId = keyof typeof PAPER_SIZES;
export type Sizing = "fit" | "actual" | "shrink" | "custom" | "multiple";
export type Orientation = "auto" | "portrait" | "landscape";
export const PAGES_PER_SHEET = [2, 4, 6, 9, 16] as const;

export interface LayoutSettings {
  paper: PaperId;
  sizing: Sizing;
  /** Percent, for sizing "custom". */
  customScale: number;
  /** For sizing "multiple". */
  pagesPerSheet: (typeof PAGES_PER_SHEET)[number];
  orientation: Orientation;
}

/** One page placed on a sheet. Coordinates in points from the sheet's top-left. */
export interface Placement {
  /** 1-based page number. */
  page: number;
  x: number;
  y: number;
  /** Size of the placed page on paper, after rotation. */
  width: number;
  height: number;
  /** Clockwise rotation applied to the page so it suits the paper (auto-rotate). */
  rotate: 0 | 90;
  /** Scale from page points to paper points. */
  scale: number;
}

export interface SheetLayout {
  /** Sheet size in points, already oriented (width > height when landscape). */
  paper: { width: number; height: number };
  landscape: boolean;
  sheets: Placement[][];
}

/** Unprintable border most printers need; applied when scaling to fit. */
export const PRINT_MARGIN = 12;
const GAP = 6;

function orient(paper: { width: number; height: number }, landscape: boolean) {
  const [short, long] = [Math.min(paper.width, paper.height), Math.max(paper.width, paper.height)];
  return landscape ? { width: long, height: short } : { width: short, height: long };
}

function fitScale(box: { width: number; height: number }, page: PageSize) {
  return Math.min(box.width / page.width, box.height / page.height);
}

/** Lays out one page per sheet. */
function singleLayout(sizes: PageSize[], pages: number[], settings: LayoutSettings): SheetLayout {
  const firstPage = sizes[pages[0] - 1];
  const landscape = settings.orientation === "landscape" || (settings.orientation === "auto" && firstPage.width > firstPage.height);
  const paper = orient(PAPER_SIZES[settings.paper], landscape);
  const printable = { width: paper.width - 2 * PRINT_MARGIN, height: paper.height - 2 * PRINT_MARGIN };

  const sheets = pages.map((page): Placement[] => {
    const size = sizes[page - 1];
    // Auto: turn pages whose orientation differs from the paper's, so they fill it.
    const rotate = settings.orientation === "auto" && size.width > size.height !== paper.width > paper.height ? 90 : 0;
    const placed = rotate ? { width: size.height, height: size.width } : size;
    let scale: number;
    switch (settings.sizing) {
      case "fit":
        scale = fitScale(printable, placed);
        break;
      case "shrink":
        scale = Math.min(1, fitScale(printable, placed));
        break;
      case "custom":
        scale = Math.max(1, settings.customScale) / 100;
        break;
      default:
        scale = 1;
    }
    const width = placed.width * scale;
    const height = placed.height * scale;
    return [{ page, x: (paper.width - width) / 2, y: (paper.height - height) / 2, width, height, rotate, scale }];
  });
  return { paper, landscape, sheets };
}

/** The grid (columns × rows) for n pages per sheet that makes `page` largest on `paper`. */
export function bestGrid(n: number, paper: { width: number; height: number }, page: PageSize): { cols: number; rows: number; scale: number } {
  let best = { cols: n, rows: 1, scale: 0 };
  for (let cols = 1; cols <= n; cols++) {
    if (n % cols) continue;
    const rows = n / cols;
    const cell = {
      width: (paper.width - 2 * PRINT_MARGIN - (cols - 1) * GAP) / cols,
      height: (paper.height - 2 * PRINT_MARGIN - (rows - 1) * GAP) / rows,
    };
    const scale = fitScale(cell, page);
    if (scale > best.scale) best = { cols, rows, scale };
  }
  return best;
}

/** Lays out several pages per sheet, left to right, top to bottom. */
function multipleLayout(sizes: PageSize[], pages: number[], settings: LayoutSettings): SheetLayout {
  const n = settings.pagesPerSheet;
  const reference = sizes[pages[0] - 1];
  const candidates = settings.orientation === "auto" ? [false, true] : [settings.orientation === "landscape"];
  const choice = candidates
    .map((landscape) => {
      const paper = orient(PAPER_SIZES[settings.paper], landscape);
      return { landscape, paper, grid: bestGrid(n, paper, reference) };
    })
    .reduce((a, b) => (b.grid.scale > a.grid.scale ? b : a));

  const { paper, grid } = choice;
  const cellWidth = (paper.width - 2 * PRINT_MARGIN - (grid.cols - 1) * GAP) / grid.cols;
  const cellHeight = (paper.height - 2 * PRINT_MARGIN - (grid.rows - 1) * GAP) / grid.rows;
  const sheets: Placement[][] = [];
  pages.forEach((page, i) => {
    if (i % n === 0) sheets.push([]);
    const slot = i % n;
    const col = slot % grid.cols;
    const row = Math.floor(slot / grid.cols);
    const size = sizes[page - 1];
    const scale = fitScale({ width: cellWidth, height: cellHeight }, size);
    const width = size.width * scale;
    const height = size.height * scale;
    sheets.at(-1)!.push({
      page,
      x: PRINT_MARGIN + col * (cellWidth + GAP) + (cellWidth - width) / 2,
      y: PRINT_MARGIN + row * (cellHeight + GAP) + (cellHeight - height) / 2,
      width,
      height,
      rotate: 0,
      scale,
    });
  });
  return { paper, landscape: choice.landscape, sheets };
}

/**
 * Computes where each selected page goes on each sheet of paper. Shared by the
 * print preview and the actual print, so what you preview is what prints.
 * `sizes` holds every page's size (index = page - 1); `pages` the pages to print, in order.
 */
export function layoutSheets(sizes: PageSize[], pages: number[], settings: LayoutSettings): SheetLayout {
  if (!pages.length) {
    const paper = orient(PAPER_SIZES[settings.paper], settings.orientation === "landscape");
    return { paper, landscape: settings.orientation === "landscape", sheets: [] };
  }
  return settings.sizing === "multiple" ? multipleLayout(sizes, pages, settings) : singleLayout(sizes, pages, settings);
}

/** A sensible default paper size for the user's locale. */
export function defaultPaper(locale = navigator.language): PaperId {
  const region = locale.split(/[-_]/)[1]?.toUpperCase();
  return region && ["US", "CA", "MX", "PH", "CL", "CO", "VE", "GT", "CR", "PR"].includes(region) ? "letter" : "a4";
}
