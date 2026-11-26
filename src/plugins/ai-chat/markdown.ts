/**
 * A small Markdown reader for AI answers. It builds DOM nodes, never HTML
 * strings, so nothing in an answer can run script or style the page. Covers
 * what chat answers use: paragraphs, headings, lists, quotes, code, tables,
 * bold/italic/code/links, plus page citations ("p. 4") that jump to the page.
 */

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; children: Inline[] }
  | { type: "page"; page: number; text: string };

export type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "list"; ordered: boolean; start: number; items: Inline[][] }
  | { type: "quote"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "table"; header: Inline[][]; rows: Inline[][][] }
  | { type: "rule" };

const PAGE_REF = /\b(?:pp?\.|pages?)\s*(\d{1,5})(?:\s*[–-]\s*\d{1,5})?/gi;

function textWithPages(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const match of text.matchAll(PAGE_REF)) {
    const index = match.index ?? 0;
    if (index > last) out.push({ type: "text", text: text.slice(last, index) });
    out.push({ type: "page", page: Number(match[1]), text: match[0] });
    last = index + match[0].length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

/** Only web and mail links; anything else (javascript:, file:) stays plain text. */
export function safeHref(href: string): string | undefined {
  const trimmed = href.trim();
  return /^(https?:\/\/|mailto:)/i.test(trimmed) ? trimmed : undefined;
}

export function parseInline(source: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push(...textWithPages(text));
    text = "";
  };
  let i = 0;
  while (i < source.length) {
    const rest = source.slice(i);
    let match: RegExpMatchArray | null;
    if ((match = rest.match(/^(`+)([\s\S]*?[^`])\1(?!`)/))) {
      flush();
      out.push({ type: "code", text: match[2].trim() });
      i += match[0].length;
    } else if ((match = rest.match(/^\[([^\]\n]+)\]\(([^)\s]+)\)/))) {
      flush();
      const href = safeHref(match[2]);
      const children = parseInline(match[1]);
      out.push(...(href ? [{ type: "link", href, children } as Inline] : children));
      i += match[0].length;
    } else if ((match = rest.match(/^(\*\*|__)(?=\S)([\s\S]*?\S)\1/))) {
      flush();
      out.push({ type: "strong", children: parseInline(match[2]) });
      i += match[0].length;
    } else if ((match = rest.match(/^\*(?=[^\s*])([^*\n]*?[^\s*])\*/)) || (match = rest.match(/^_(?=\S)([^_\n]*?\S)_(?!\w)/))) {
      // `_` only marks emphasis at word edges, so snake_case stays as written.
      if (match[0][0] === "_" && /\w/.test(source[i - 1] ?? "")) {
        text += source[i++];
        continue;
      }
      flush();
      out.push({ type: "em", children: parseInline(match[1]) });
      i += match[0].length;
    } else {
      text += source[i++];
    }
  }
  flush();
  return out;
}

const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

const isTableDivider = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const LIST_ITEM = /^\s*([-*+]|\d{1,3}[.)])\s+(.*)$/;

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length) blocks.push({ type: "paragraph", children: parseInline(paragraph.join("\n")) });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let match: RegExpMatchArray | null;

    if ((match = line.match(/^\s*(```|~~~)/))) {
      endParagraph();
      const fence = match[1];
      const code: string[] = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i]);
      blocks.push({ type: "code", text: code.join("\n") });
    } else if (!line.trim()) {
      endParagraph();
    } else if ((match = line.match(/^\s*(#{1,6})\s+(.*?)\s*#*\s*$/))) {
      endParagraph();
      blocks.push({ type: "heading", level: match[1].length, children: parseInline(match[2]) });
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      endParagraph();
      blocks.push({ type: "rule" });
    } else if (line.includes("|") && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      endParagraph();
      const header = splitRow(line).map(parseInline);
      const rows: Inline[][][] = [];
      i++;
      while (i + 1 < lines.length && lines[i + 1].includes("|") && lines[i + 1].trim()) rows.push(splitRow(lines[++i]).map(parseInline));
      blocks.push({ type: "table", header, rows });
    } else if ((match = line.match(LIST_ITEM))) {
      endParagraph();
      const ordered = /\d/.test(match[1]);
      const items: string[] = [match[2]];
      const start = ordered ? parseInt(match[1], 10) : 1;
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        const item = next.match(LIST_ITEM);
        if (item && /\d/.test(item[1]) === ordered && !/^\s{2,}/.test(next)) {
          items.push(item[2]);
        } else if (next.trim() && /^\s+/.test(next)) {
          // A continuation line, or a nested item: kept with its parent item.
          const nested = next.match(LIST_ITEM);
          items[items.length - 1] += nested ? `\n• ${nested[2]}` : ` ${next.trim()}`;
        } else {
          break;
        }
        i++;
      }
      blocks.push({ type: "list", ordered, start, items: items.map(parseInline) });
    } else if ((match = line.match(/^\s*>\s?(.*)$/))) {
      endParagraph();
      const quote = [match[1]];
      while (i + 1 < lines.length && (match = lines[i + 1].match(/^\s*>\s?(.*)$/))) {
        quote.push(match[1]);
        i++;
      }
      blocks.push({ type: "quote", children: parseInline(quote.join("\n")) });
    } else {
      paragraph.push(line.trim());
    }
  }
  endParagraph();
  return blocks;
}

export interface RenderOptions {
  /** Pages in the open document; citations outside 1..pageCount stay plain text. */
  pageCount: number;
  onPage(page: number): void;
}

function renderInline(nodes: Inline[], options: RenderOptions, parent: Node): void {
  for (const node of nodes) {
    switch (node.type) {
      case "text": {
        // Single newlines inside a paragraph are line breaks in chat answers.
        node.text.split("\n").forEach((part, index) => {
          if (index) parent.appendChild(document.createElement("br"));
          if (part) parent.appendChild(document.createTextNode(part));
        });
        break;
      }
      case "strong":
      case "em": {
        const el = document.createElement(node.type);
        renderInline(node.children, options, el);
        parent.appendChild(el);
        break;
      }
      case "code": {
        const el = document.createElement("code");
        el.textContent = node.text;
        parent.appendChild(el);
        break;
      }
      case "link": {
        const el = document.createElement("a");
        el.href = node.href;
        el.target = "_blank";
        el.rel = "noopener noreferrer";
        renderInline(node.children, options, el);
        parent.appendChild(el);
        break;
      }
      case "page": {
        if (node.page < 1 || node.page > options.pageCount) {
          parent.appendChild(document.createTextNode(node.text));
          break;
        }
        const el = document.createElement("button");
        el.type = "button";
        el.className = "ai-page-ref";
        el.title = `Go to page ${node.page}`;
        el.textContent = node.text;
        el.addEventListener("click", () => options.onPage(node.page));
        parent.appendChild(el);
        break;
      }
    }
  }
}

export function renderMarkdown(source: string, options: RenderOptions): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const block of parseMarkdown(source)) {
    let el: HTMLElement;
    switch (block.type) {
      case "paragraph":
        el = document.createElement("p");
        renderInline(block.children, options, el);
        break;
      case "heading":
        el = document.createElement(`h${Math.min(6, block.level + 2)}`);
        renderInline(block.children, options, el);
        break;
      case "list": {
        el = document.createElement(block.ordered ? "ol" : "ul");
        if (block.ordered && block.start !== 1) el.setAttribute("start", String(block.start));
        for (const item of block.items) {
          const li = document.createElement("li");
          renderInline(item, options, li);
          el.appendChild(li);
        }
        break;
      }
      case "quote":
        el = document.createElement("blockquote");
        renderInline(block.children, options, el);
        break;
      case "code": {
        el = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = block.text;
        el.appendChild(code);
        break;
      }
      case "table": {
        el = document.createElement("div");
        el.className = "ai-table";
        const table = document.createElement("table");
        const head = table.createTHead().insertRow();
        for (const cell of block.header) {
          const th = document.createElement("th");
          renderInline(cell, options, th);
          head.appendChild(th);
        }
        const body = table.createTBody();
        for (const row of block.rows) {
          const tr = body.insertRow();
          for (const cell of row) renderInline(cell, options, tr.insertCell());
        }
        el.appendChild(table);
        break;
      }
      case "rule":
        el = document.createElement("hr");
        break;
    }
    fragment.appendChild(el);
  }
  return fragment;
}
