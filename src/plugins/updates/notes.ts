/** One line of release notes. */
export interface NotesLine {
  type: "heading" | "item" | "text";
  text: string;
}

/** Enough for a release's section of CHANGELOG.md; anything longer is on the release page. */
const MAX_LINES = 40;
const MAX_LINE_LENGTH = 400;

/**
 * Reads release notes (a small part of Markdown: headings, bullets, paragraphs) into plain
 * lines. The notes come from the network, so they are only ever shown as text: emphasis
 * marks are dropped, links keep their words, and HTML stays as it was typed.
 */
export function parseNotes(source: string): NotesLine[] {
  const lines: NotesLine[] = [];
  let open = false; // whether the last line can continue
  for (const raw of source.replace(/\r\n?/g, "\n").split("\n")) {
    const text = raw.trim();
    if (!text) {
      open = false;
      continue;
    }
    const heading = text.match(/^#{1,6}\s+(.*)$/);
    const item = text.match(/^[-*+]\s+(.*)$/);
    if (open && !heading && !item) {
      const last = lines[lines.length - 1];
      last.text = clip(`${last.text} ${plain(text)}`);
      continue;
    }
    if (lines.length === MAX_LINES) break;
    lines.push(heading ? { type: "heading", text: clip(plain(heading[1])) } : item ? { type: "item", text: clip(plain(item[1])) } : { type: "text", text: clip(plain(text)) });
    open = !heading;
  }
  return lines;
}

const plain = (text: string) =>
  text
    .replace(/\[([^\]]+)\]\([^)\s]*\)/g, "$1")
    .replace(/(\*\*|__)(?=\S)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])\*(?=\S)([^*]+)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1");

const clip = (text: string) => (text.length > MAX_LINE_LENGTH ? `${text.slice(0, MAX_LINE_LENGTH)}…` : text);
