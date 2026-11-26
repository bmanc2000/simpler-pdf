export type PageSelection = "all" | "current" | "range";
export type PageSubset = "all" | "odd" | "even";

export interface PageChoice {
  selection: PageSelection;
  /** e.g. "1-3, 5, 8-" (used when selection is "range"). */
  range: string;
  subset: PageSubset;
  reverse: boolean;
}

/**
 * Parses a page range such as "1-3, 5, 8-" or "-4" into page numbers (1-based),
 * in the order written. Throws with a user-facing message on invalid input.
 */
export function parsePageRange(text: string, pageCount: number): number[] {
  const pages: number[] = [];
  const parts = text.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) throw new Error("Enter the pages to print, e.g. 1-3, 5");
  for (const part of parts) {
    const match = part.match(/^(\d*)\s*(?:[-–]\s*(\d*))?$/);
    if (!match || (match[1] === "" && match[2] === undefined)) throw new Error(`“${part}” isn’t a page or range`);
    const isRange = part.includes("-") || part.includes("–");
    const start = match[1] ? Number(match[1]) : 1;
    const end = isRange ? (match[2] ? Number(match[2]) : pageCount) : start;
    if (start < 1 || end < 1 || start > pageCount || end > pageCount) {
      throw new Error(`Pages must be between 1 and ${pageCount}`);
    }
    if (start > end) throw new Error(`“${part}” goes backwards`);
    for (let page = start; page <= end; page++) pages.push(page);
  }
  return pages;
}

/** The pages to print, in print order. */
export function selectPages(choice: PageChoice, pageCount: number, currentPage: number): number[] {
  let pages: number[];
  if (choice.selection === "current") pages = [Math.min(Math.max(1, currentPage), pageCount)];
  else if (choice.selection === "range") pages = parsePageRange(choice.range, pageCount);
  else pages = Array.from({ length: pageCount }, (_, i) => i + 1);

  // Odd/even page numbers, like Acrobat (handy for manual double-sided printing).
  if (choice.subset !== "all") pages = pages.filter((page) => (choice.subset === "odd" ? page % 2 === 1 : page % 2 === 0));
  if (choice.reverse) pages.reverse();
  return pages;
}
