import { h, svg } from "./dom";

/**
 * The app's "Page stack" mark in Jade teal: a back page and a front page with three
 * lines on a rounded tile. Same drawing as scripts/make-icon.py (the app icon).
 */
const MARK = `<svg viewBox="0 0 100 100" aria-hidden="true">
  <rect width="100" height="100" rx="22" fill="#0E7468"/>
  <rect x="36" y="15" width="40" height="54" rx="6" fill="#C8ECE6"/>
  <rect x="24" y="28" width="42" height="57" rx="6" fill="#FFFFFF"/>
  <rect x="32" y="44" width="26" height="5" rx="2.5" fill="#0E7468"/>
  <rect x="32" y="54" width="19" height="5" rx="2.5" fill="#0E7468" opacity="0.55"/>
  <rect x="32" y="64" width="12" height="5" rx="2.5" fill="#0B2523"/>
</svg>`;

export function brandMark(size: number, className = "brand-mark"): SVGElement {
  const mark = svg(MARK);
  mark.setAttribute("width", String(size));
  mark.setAttribute("height", String(size));
  mark.setAttribute("class", className);
  return mark;
}

/** "simpler pdf": the wordmark, ink then accent. Give its heading an aria-label ("Simpler PDF"). */
export function wordmark(): HTMLElement {
  return h("span", { class: "wordmark" }, h("span", { class: "wordmark-name" }, "simpler"), h("span", { class: "wordmark-pdf" }, "pdf"));
}
