import { FindState } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { Plugin } from "../../core/plugin";
import type { DocumentViewer } from "../../viewer/document-viewer";
import { h, svg } from "../../ui/dom";
import { icons } from "../../ui/icons";

/**
 * Ctrl/⌘+F find bar backed by the pdf.js find controller (highlights all matches).
 * It searches the active tab and moves into whichever side-by-side group is focused.
 */
export const findPlugin: Plugin = {
  id: "simple-pdf.find",
  name: "Find",
  activate({ viewer, workspace, commands, toolbar, events, subscriptions }) {
    const input = h("input", { type: "search", class: "find-input", placeholder: "Find in document", "aria-label": "Find in document" });
    const status = h("span", { class: "find-status", "aria-live": "polite" });
    const matchCase = h("input", { type: "checkbox" });
    const wholeWord = h("input", { type: "checkbox" });
    const iconButton = (icon: string, label: string) => {
      const button = h("button", { type: "button", class: "toolbar-button", title: label, "aria-label": label });
      button.append(svg(icon));
      return button;
    };
    const prev = iconButton(icons.chevronUp, "Previous match");
    const next = iconButton(icons.chevronDown, "Next match");
    const close = iconButton(icons.close, "Close find bar");
    const bar = h(
      "div",
      { class: "find-bar", role: "search", hidden: true },
      input,
      status,
      prev,
      next,
      h("label", { class: "find-option" }, matchCase, "Match case"),
      h("label", { class: "find-option" }, wholeWord, "Whole words"),
      close,
    );
    workspace.activeGroup.overlay.append(bar);
    subscriptions.add({ dispose: () => bar.remove() });

    /** The tab viewer the bar is currently searching. */
    let bound: DocumentViewer | null = null;

    const dispatch = (type: "" | "again" | "casesensitivitychange" | "entirewordchange", findPrevious = false) => {
      bound?.pdfEventBus.dispatch("find", {
        source: bar,
        type,
        query: input.value,
        caseSensitive: matchCase.checked,
        entireWord: wholeWord.checked,
        highlightAll: true,
        findPrevious,
        matchDiacritics: false,
      });
    };

    const open = () => {
      bar.hidden = false;
      const selection = window.getSelection()?.toString().trim();
      if (selection && selection.length < 200 && !selection.includes("\n")) input.value = selection;
      input.focus();
      input.select();
      if (input.value) dispatch("");
    };
    const hide = () => {
      if (bar.hidden) return;
      bar.hidden = true;
      status.textContent = "";
      bound?.pdfEventBus.dispatch("findbarclose", { source: bar });
      viewer.focus();
    };

    input.addEventListener("input", () => dispatch(""));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        dispatch("again", event.shiftKey);
      }
    });
    prev.addEventListener("click", () => dispatch("again", true));
    next.addEventListener("click", () => dispatch("again", false));
    matchCase.addEventListener("change", () => dispatch("casesensitivitychange"));
    wholeWord.addEventListener("change", () => dispatch("entirewordchange"));
    close.addEventListener("click", hide);

    const showCount = ({ current, total }: { current: number; total: number }) => {
      status.textContent = total ? `${current} of ${total}` : "";
    };
    const onCount = ({ matchesCount }: { matchesCount: { current: number; total: number } }) => showCount(matchesCount);
    const onState = ({ state, matchesCount }: { state: number; matchesCount: { current: number; total: number } }) => {
      bar.classList.toggle("not-found", state === FindState.NOT_FOUND);
      if (state === FindState.NOT_FOUND) status.textContent = input.value ? "No matches" : "";
      else if (state !== FindState.PENDING) showCount(matchesCount);
    };
    const bind = (next: DocumentViewer | null) => {
      if (bound === next) return;
      if (bound) {
        // Leave the previous tab without highlights, as if its find bar had closed.
        bound.pdfEventBus.dispatch("findbarclose", { source: bar });
        bound.pdfEventBus.off("updatefindmatchescount", onCount);
        bound.pdfEventBus.off("updatefindcontrolstate", onState);
      }
      bound = next;
      status.textContent = "";
      bar.classList.remove("not-found");
      if (!next) return;
      next.pdfEventBus.on("updatefindmatchescount", onCount);
      next.pdfEventBus.on("updatefindcontrolstate", onState);
      workspace.activeGroup.overlay.append(bar);
      if (!bar.hidden && input.value) dispatch("");
    };
    bind(viewer.current);
    subscriptions.add(events.on("viewer:changed", ({ viewer: next }) => (next ? bind(next) : (hide(), bind(null)))));
    subscriptions.add({ dispose: () => bind(null) });

    const hasDoc = () => !!viewer.document;
    subscriptions.add(commands.register({ id: "find.open", title: "Find", keybindings: ["Mod+F"], isEnabled: hasDoc, run: open }));
    subscriptions.add(commands.register({ id: "find.next", title: "Find Next", keybindings: ["F3", "Mod+G"], isEnabled: () => hasDoc() && !!input.value, run: () => dispatch("again") }));
    subscriptions.add(commands.register({ id: "find.previous", title: "Find Previous", keybindings: ["Shift+F3", "Shift+Mod+G"], isEnabled: () => hasDoc() && !!input.value, run: () => dispatch("again", true) }));
    subscriptions.add(commands.register({ id: "find.close", title: "Close Find Bar", keybindings: ["Escape"], allowInInput: true, isEnabled: () => !bar.hidden, run: hide }));
    subscriptions.add(toolbar.addButton({ id: "find", section: "end", order: 10, icon: "search", command: "find.open" }));
    subscriptions.add(events.on("document:closed", hide));
  },
};
