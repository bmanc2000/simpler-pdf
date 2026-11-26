import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PageText } from "../../shared/ai/document";

interface TextItem {
  str?: string;
  hasEOL?: boolean;
}

/** The text of every page, for services that get text instead of the PDF. */
export async function extractPages(pdf: PDFDocumentProxy): Promise<PageText[]> {
  const pages: PageText[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    let text = "";
    for (const item of content.items as TextItem[]) {
      if (typeof item.str !== "string") continue;
      text += item.str + (item.hasEOL ? "\n" : "");
    }
    pages.push({ page: number, text: text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() });
  }
  return pages;
}
