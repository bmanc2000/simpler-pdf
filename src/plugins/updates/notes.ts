/** One line of release notes. */
export interface NotesLine {
  type: "heading" | "item" | "text";
  text: string;
}

/** Enough for a few releases' sections of CHANGELOG.md; anything longer is on the Releases page. */
const MAX_LINES = 40;
const MAX_LINE_LENGTH = 400;

/** A released version's numbers; what follows them ("-beta.1") doesn't matter here. */
const numbers = (version: string) => version.split(/[-+]/)[0].split(".").map(Number);

function isNewer(version: string, than: string): boolean {
  const [a, b] = [numbers(version), numbers(than)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * The part of an update's notes that is new to someone who has version `current`. The notes
 * hold the latest versions' sections of CHANGELOG.md, each under "## <version> (date)".
 */
export function notesSince(source: string, current: string): string {
  const sections = source.replace(/\r\n?/g, "\n").split(/^(?=## \d+\.\d+\.\d)/m);
  const missed = sections.filter((section, i) => {
    const version = section.match(/^## (\S+)/)?.[1];
    // The first one is the update itself (perhaps the release of a test version).
    return !version || i === 0 || isNewer(version, current);
  });
  // The dialog's title already names a single version.
  return missed.length === 1 ? missed[0].replace(/^## .*\n?/, "") : missed.join("");
}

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
