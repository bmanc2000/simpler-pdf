import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Plugin } from "../../core/plugin";
import { h, svg } from "../../ui/dom";
import { icons } from "../../ui/icons";

type OutlineNode = Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>[number];

/** "Bookmarks" sidebar panel built from the document outline. */
export const outlinePlugin: Plugin = {
  id: "simple-pdf.outline",
  name: "Bookmarks",
  activate({ viewer, sidebar, events, subscriptions }) {
    let container: HTMLElement | null = null;
    let generation = 0;

    const navigate = (node: OutlineNode) => {
      if (node.dest) void viewer.goToDestination(node.dest);
      else if (node.url) window.open(node.url, "_blank", "noopener");
    };

    const renderNodes = (nodes: OutlineNode[], depth: number): HTMLElement => {
      const list = h("ul", { class: "outline-list", role: depth === 0 ? "tree" : "group" });
      for (const node of nodes) {
        const hasChildren = node.items.length > 0;
        const item = h("li", { class: "outline-item", role: "treeitem", "aria-expanded": hasChildren ? "false" : undefined });
        const toggle = h("button", { type: "button", class: "outline-toggle", "aria-label": "Expand", tabindex: -1, hidden: !hasChildren });
        toggle.append(svg(icons.chevronRight));
        const link = h("button", { type: "button", class: "outline-link", title: node.title }, node.title || "(untitled)");
        if (node.bold) link.style.fontWeight = "600";
        if (node.italic) link.style.fontStyle = "italic";
        link.addEventListener("click", () => navigate(node));
        const row = h("div", { class: "outline-row" }, toggle, link);
        row.style.paddingInlineStart = `${depth * 14 + 4}px`;
        item.append(row);
        if (hasChildren) {
          const children = renderNodes(node.items, depth + 1);
          children.hidden = true;
          item.append(children);
          const setExpanded = (expanded: boolean) => {
            children.hidden = !expanded;
            item.setAttribute("aria-expanded", String(expanded));
            item.classList.toggle("expanded", expanded);
          };
          toggle.addEventListener("click", () => setExpanded(!item.classList.contains("expanded")));
          // PDFs mark outline entries that should start expanded with a positive count.
          if ((node.count ?? 0) > 0) setExpanded(true);
        }
        list.append(item);
      }
      return list;
    };

    const refresh = async () => {
      if (!container) return;
      const run = ++generation;
      const pdf = viewer.document?.pdf;
      if (!pdf) {
        container.replaceChildren(h("p", { class: "panel-empty" }, "No document open."));
        return;
      }
      const outline = await pdf.getOutline().catch(() => null);
      if (run !== generation || !container) return;
      container.replaceChildren(outline?.length ? renderNodes(outline, 0) : h("p", { class: "panel-empty" }, "This document has no bookmarks."));
    };

    subscriptions.add(
      sidebar.addPanel({
        id: "outline",
        title: "Bookmarks",
        icon: "bookmark",
        order: 10,
        render(element) {
          container = element;
          element.classList.add("outline-panel");
          void refresh();
          return { dispose: () => (container = null) };
        },
      }),
    );
    subscriptions.add(events.on("document:loaded", () => void refresh()));
    subscriptions.add(events.on("document:closed", () => void refresh()));
    subscriptions.add(events.on("viewer:changed", () => void refresh()));
  },
};
