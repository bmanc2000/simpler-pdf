import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Disposable } from "../../core/disposable";
import type { Plugin } from "../../core/plugin";
import type { CommentEdit, CommentKind } from "../../host/types";
import { h, svg } from "../../ui/dom";
import { icons } from "../../ui/icons";
import type { DocumentViewer } from "../../viewer/document-viewer";
import type { Tab } from "../../workspace/workspace";
import { collectComments, formatPdfDate, isReply, repliesTo, SUBTYPE_LABELS, type DocumentComment, type RawAnnotation } from "./model";
import { drawShape, selectedText, type DrawKind, type DrawnShape } from "./tools";

export { buildThreads, collectComments, formatPdfDate, parsePdfDate, parseRef, repliesTo, type DocumentComment } from "./model";

const AUTHOR_KEY = "simpler-pdf.comments.author";

/** A random UUID; randomUUID needs a secure context, getRandomValues doesn't. */
function uniqueId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const HIGHLIGHT_COLOR: [number, number, number] = [1, 0.84, 0.2];
const SHAPE_COLOR: [number, number, number] = [0.86, 0.16, 0.16];
const KIND_LABELS: Record<CommentKind, string> = { highlight: "Comment on text", rectangle: "Comment on a rectangle", freehand: "Comment on a freehand area", reply: "Reply" };

/**
 * Comments: the "Comments" sidebar panel lists the document's comments as
 * threads, and the toolbar's tools add new ones on selected text, a rectangle
 * or a freehand area. Replies, deletions and new comments are written into the
 * PDF as standard annotations (by the host, see src-tauri/src/annotate.rs), so
 * they survive saving and sending the file back and forth, and other PDF apps
 * show them too.
 */
export const commentsPlugin: Plugin = {
  id: "simple-pdf.comments",
  name: "Comments",
  activate({ host, viewer, workspace, sidebar, events, commands, toolbar, overlays, subscriptions }) {
    let container: HTMLElement | null = null;
    let abort: AbortController | null = null;
    /** Edits run one after another per tab, each on the bytes the previous one produced. */
    const queues = new WeakMap<DocumentViewer, Promise<unknown>>();
    let drawing: { kind: DrawKind; stop: Disposable } | null = null;
    const encrypted = new WeakMap<PDFDocumentProxy, Promise<boolean>>();

    const canAnnotate = () => !!host.annotate && !!viewer.document;
    const isEncrypted = (pdf: PDFDocumentProxy) => {
      let known = encrypted.get(pdf);
      if (!known) {
        known = pdf.getMetadata().then((m) => !!(m.info as { EncryptFilterName?: string | null }).EncryptFilterName, () => false);
        encrypted.set(pdf, known);
      }
      return known;
    };

    /** Checks the active document can take comments; says why not if it can't. */
    const ensureWritable = async (): Promise<boolean> => {
      const pdf = viewer.document?.pdf;
      if (!host.annotate || !pdf) {
        overlays.toast("Comments can be added in the desktop app.");
        return false;
      }
      if (await isEncrypted(pdf)) {
        overlays.toast("This PDF is encrypted (password-protected), so comments can’t be added to it.", "error", 6000);
        return false;
      }
      return true;
    };

    const author = async (): Promise<string | null> => {
      const saved = localStorage.getItem(AUTHOR_KEY)?.trim();
      if (saved) return saved;
      return changeAuthor();
    };
    const changeAuthor = async (): Promise<string | null> => {
      const name = await overlays.prompt({
        title: "Your name",
        message: "It’s shown with your comments, so others know who wrote them.",
        value: localStorage.getItem(AUTHOR_KEY) ?? "",
        confirmLabel: "OK",
        required: true,
      });
      if (!name?.trim()) return null;
      localStorage.setItem(AUTHOR_KEY, name.trim());
      renderHeader();
      return name.trim();
    };

    /** Writes edits into the tab's document and shows the result (after any edits still in progress). */
    const apply = (tab: Tab, edits: CommentEdit[]): Promise<boolean> => {
      const previous = queues.get(tab.viewer) ?? Promise.resolve();
      const next = previous.then(() => applyNow(tab, edits));
      queues.set(tab.viewer, next.catch(() => {}));
      return next;
    };
    const applyNow = async (tab: Tab, edits: CommentEdit[]): Promise<boolean> => {
      const doc = tab.viewer.document;
      if (!doc || !host.annotate) {
        overlays.toast("The document closed before the comment could be added.", "error", 6000);
        return false;
      }
      try {
        // Filled-in form fields are kept.
        const base = doc.pdf.annotationStorage.size > 0 ? await doc.pdf.saveDocument() : doc.data;
        const updated = await host.annotate(base, edits);
        if (tab.viewer.document !== doc) return false;
        await tab.viewer.replaceData(updated, base);
        return true;
      } catch (error) {
        console.error(error);
        overlays.toast(`Couldn’t change the comments: ${error instanceof Error ? error.message : String(error)}`, "error", 8000);
        return false;
      }
    };

    const newComment = (page: number, kind: CommentKind, contents: string, name: string): Extract<CommentEdit, { op: "add" }> => ({
      op: "add",
      page,
      kind,
      contents,
      author: name,
      date: formatPdfDate(new Date()),
      id: uniqueId(),
      color: kind === "highlight" || kind === "reply" ? HIGHLIGHT_COLOR : SHAPE_COLOR,
    });

    /** Asks for the comment's text, then adds it. */
    const addComment = async (kind: CommentKind, page: number, geometry: Partial<CommentEdit>, preview?: Element, quote?: string) => {
      const tab = workspace.activeTab;
      try {
        const name = tab && (await author());
        if (!tab || !name) return;
        let contents: string | null = "";
        for (;;) {
          contents = await overlays.prompt({
            title: KIND_LABELS[kind],
            value: contents,
            message: quote ? `Page ${page}: “${quote.length > 120 ? quote.slice(0, 120) + "…" : quote}”` : `Page ${page}`,
            multiline: true,
            required: true,
            placeholder: "Write a comment… (Ctrl+Enter to add it)",
            confirmLabel: "Comment",
          });
          if (!contents?.trim()) return;
          if (await apply(tab, [{ ...newComment(page, kind, contents.trim(), name), ...geometry } as CommentEdit])) break;
          // It failed (the reason is shown): offer the text again rather than lose it.
          if (!tab.viewer.document || !workspace.tabs.includes(tab)) return;
        }
        sidebar.open("comments");
      } finally {
        preview?.remove();
      }
    };

    const commentOnSelection = async () => {
      const current = viewer.current;
      const selection = current && selectedText(current);
      if (!selection) {
        overlays.toast("Select some text on the page first.");
        return;
      }
      if (!(await ensureWritable())) return;
      hideSelectionButton();
      document.getSelection()?.removeAllRanges();
      await addComment("highlight", selection.page, { quads: selection.quads }, undefined, selection.text);
    };

    const stopDrawing = () => {
      drawing?.stop.dispose();
      drawing = null;
      updateToolButtons();
    };
    const startDrawing = async (kind: DrawKind) => {
      if (drawing?.kind === kind) return stopDrawing();
      stopDrawing();
      const current = viewer.current;
      if (!current || !(await ensureWritable())) return;
      overlays.toast(kind === "rectangle" ? "Drag on the page to draw a rectangle. Esc cancels." : "Draw around an area on the page. Esc cancels.");
      const stop = drawShape(current, kind, (shape: DrawnShape | null) => {
        drawing = null;
        updateToolButtons();
        if (shape) void addComment(kind, shape.page, kind === "rectangle" ? { rect: shape.rect } : { path: shape.path }, shape.preview);
      });
      drawing = { kind, stop };
      updateToolButtons();
    };

    const reply = async (thread: DocumentComment, text: string): Promise<boolean> => {
      const tab = workspace.activeTab;
      const name = await author();
      if (!tab || !name || !thread.ref || !(await ensureWritable())) return false;
      return apply(tab, [{ ...newComment(thread.page, "reply", text, name), rect: thread.rect, inReplyTo: thread.ref }]);
    };

    const remove = async (comment: DocumentComment, thread: DocumentComment) => {
      const tab = workspace.activeTab;
      if (!tab || !(await ensureWritable())) return;
      const answers = repliesTo(comment, thread);
      const all = [comment, ...answers].filter((c) => c.ref);
      const replies = answers.length;
      const choice = await overlays.choose({
        title: comment.inReplyTo ? "Delete this reply?" : "Delete this comment?",
        message: replies ? `Its ${replies === 1 ? "reply goes" : `${replies} replies go`} too.` : undefined,
        choices: [
          { id: "cancel", label: "Cancel" },
          { id: "delete", label: "Delete", danger: true },
        ],
        cancelId: "cancel",
      });
      if (choice !== "delete") return;
      const pages = new Map<number, CommentEdit & { op: "delete" }>();
      for (const c of all) {
        const edit = pages.get(c.page) ?? { op: "delete", page: c.page, refs: [] };
        edit.refs.push(c.ref!);
        pages.set(c.page, edit);
      }
      await apply(tab, [...pages.values()]);
    };

    // ---- Toolbar ----

    subscriptions.add(
      commands.register({ id: "comments.commentSelection", title: "Comment on Selected Text", keybindings: ["Shift+Mod+H"], isEnabled: canAnnotate, run: commentOnSelection }),
    );
    subscriptions.add(commands.register({ id: "comments.rectangle", title: "Comment on a Rectangle", isEnabled: canAnnotate, run: () => startDrawing("rectangle") }));
    subscriptions.add(commands.register({ id: "comments.freehand", title: "Comment on a Freehand Area", isEnabled: canAnnotate, run: () => startDrawing("freehand") }));

    const toolButtons = {
      rectangle: toolbar.createButton({ icon: "rectangle", command: "comments.rectangle" }),
      freehand: toolbar.createButton({ icon: "freehand", command: "comments.freehand" }),
    };
    const updateToolButtons = () => {
      for (const [kind, button] of Object.entries(toolButtons)) {
        button.classList.toggle("active", drawing?.kind === kind);
        button.setAttribute("aria-pressed", String(drawing?.kind === kind));
      }
    };
    if (host.annotate) {
      const group = h("div", { class: "toolbar-group spdf-comment-tools", role: "group", "aria-label": "Comment tools" });
      group.append(toolbar.createButton({ icon: "highlight", command: "comments.commentSelection" }), toolButtons.rectangle, toolButtons.freehand);
      subscriptions.add(toolbar.add({ id: "comment-tools", section: "end", order: 2, element: group }));
    }
    subscriptions.add({ dispose: stopDrawing });

    // ---- "Comment" button next to selected text ----

    const selectionButton = h("button", { type: "button", class: "spdf-selection-comment", hidden: true, title: "Comment on selected text" });
    selectionButton.append(svg(icons.comment), h("span", {}, "Comment"));
    // Keep the selection: a mousedown on a button would clear it.
    selectionButton.addEventListener("pointerdown", (event) => event.preventDefault());
    selectionButton.addEventListener("click", () => void commentOnSelection());
    document.body.append(selectionButton);
    subscriptions.add({ dispose: () => selectionButton.remove() });
    const hideSelectionButton = () => (selectionButton.hidden = true);
    let frame = 0;
    const placeSelectionButton = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const current = viewer.current;
        const selection = host.annotate && current && !drawing ? selectedText(current) : null;
        if (!selection) return hideSelectionButton();
        selectionButton.hidden = false;
        const { right, bottom } = selection.lastLine;
        const width = selectionButton.offsetWidth;
        selectionButton.style.left = `${Math.min(right - width / 2, window.innerWidth - width - 8)}px`;
        selectionButton.style.top = `${Math.min(bottom + 6, window.innerHeight - 40)}px`;
      });
    };
    document.addEventListener("selectionchange", placeSelectionButton);
    document.addEventListener("scroll", placeSelectionButton, true);
    subscriptions.add({
      dispose: () => {
        document.removeEventListener("selectionchange", placeSelectionButton);
        document.removeEventListener("scroll", placeSelectionButton, true);
      },
    });

    // ---- Replies aren't drawn on the page: they belong in the panel ----

    const hooked = new WeakSet<DocumentViewer>();
    const hideReplyIcons = (tabViewer: DocumentViewer) => {
      if (hooked.has(tabViewer)) return;
      hooked.add(tabViewer);
      tabViewer.pdfEventBus.on("annotationlayerrendered", async ({ pageNumber, source }: { pageNumber: number; source: { div: HTMLElement } }) => {
        const pdf = tabViewer.document?.pdf;
        if (!pdf) return;
        const annotations = (await (await pdf.getPage(pageNumber)).getAnnotations({ intent: "display" })) as RawAnnotation[];
        for (const annotation of annotations) {
          if (!isReply(annotation)) continue;
          const section = source.div.querySelector<HTMLElement>(`.annotationLayer [data-annotation-id="${CSS.escape(annotation.id)}"]`);
          if (section) section.hidden = true;
        }
      });
    };
    const hookTabs = () => workspace.tabs.forEach((tab) => hideReplyIcons(tab.viewer));
    subscriptions.add(workspace.events.on("tabs:changed", hookTabs));
    hookTabs();

    // ---- The panel ----

    const header = h("div", { class: "spdf-comments-header" });
    const list = h("div", { class: "spdf-comments-list" });

    function renderHeader() {
      const name = localStorage.getItem(AUTHOR_KEY);
      const rows: HTMLElement[] = [];
      if (host.annotate && viewer.document) {
        const change = h("button", { type: "button", class: "spdf-link" }, name ? "Change" : "Set your name");
        change.addEventListener("click", () => void changeAuthor());
        rows.push(h("div", { class: "spdf-comments-author" }, name ? h("span", {}, "Commenting as ", h("strong", {}, name)) : null, " ", change));
      }
      if (viewer.current?.modified) {
        const save = h("button", { type: "button", class: "button button-primary" }, "Save");
        save.addEventListener("click", () => void commands.execute("file.save"));
        rows.push(h("div", { class: "spdf-unsaved", role: "status" }, h("span", {}, "Comments not saved yet"), save));
      }
      header.replaceChildren(...rows);
    }

    const meta = (comment: DocumentComment) =>
      [comment.inReplyTo ? "" : SUBTYPE_LABELS[comment.subtype] ?? comment.subtype, comment.author, comment.modified?.toLocaleString()].filter(Boolean).join(" · ");

    const actions = (comment: DocumentComment, thread: DocumentComment, card: HTMLElement) => {
      if (!host.annotate || !comment.ref) return null;
      const row = h("div", { class: "spdf-comment-actions" });
      if (comment === thread) {
        const replyButton = h("button", { type: "button", class: "spdf-link", "data-action": "reply" }, "Reply");
        replyButton.addEventListener("click", (event) => {
          event.stopPropagation();
          openReplyForm(thread, card);
        });
        row.append(replyButton);
      }
      const deleteButton = h("button", { type: "button", class: "spdf-link spdf-link-danger", "data-action": "delete" }, "Delete");
      deleteButton.addEventListener("click", (event) => {
        event.stopPropagation();
        void remove(comment, thread);
      });
      row.append(deleteButton);
      return row;
    };

    const openReplyForm = (thread: DocumentComment, card: HTMLElement) => {
      if (card.querySelector(".spdf-reply-form")) return card.querySelector<HTMLTextAreaElement>(".spdf-reply-form textarea")?.focus();
      const input = h("textarea", { class: "modal-input spdf-reply-input", rows: 3, placeholder: "Write a reply…" });
      const cancel = h("button", { type: "button", class: "button" }, "Cancel");
      const send = h("button", { type: "submit", class: "button button-primary", disabled: true }, "Reply");
      const form = h("form", { class: "spdf-reply-form" }, input, h("div", { class: "modal-actions" }, cancel, send));
      for (const type of ["click", "keydown", "pointerdown"]) form.addEventListener(type, (event) => event.stopPropagation());
      input.addEventListener("input", () => (send.disabled = !input.value.trim()));
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) form.requestSubmit();
        if (event.key === "Escape") form.remove();
      });
      cancel.addEventListener("click", () => form.remove());
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        send.disabled = true;
        if (!(await reply(thread, text))) send.disabled = false;
      });
      card.append(form);
      input.focus();
    };

    const renderList = (threads: DocumentComment[]) => {
      if (!threads.length) {
        return h(
          "p",
          { class: "panel-empty" },
          host.annotate ? "No comments yet. Select text, or use the rectangle or freehand tool in the toolbar, to add one." : "This document has no comments.",
        );
      }
      const out = h("div", { class: "comment-list" });
      let lastPage = 0;
      for (const thread of threads) {
        if (thread.page !== lastPage) {
          lastPage = thread.page;
          out.append(h("div", { class: "comment-page" }, `Page ${thread.page}`));
        }
        const card = h(
          "div",
          { class: "comment-card", role: "button", tabindex: 0, "data-annotation": thread.id },
          h("div", { class: "comment-meta" }, meta(thread)),
          thread.quote ? h("blockquote", { class: "spdf-comment-quote" }, thread.quote) : null,
          thread.contents ? h("div", { class: "comment-text" }, thread.contents) : null,
        );
        if (thread.replies.length) {
          card.append(
            h(
              "div",
              { class: "spdf-replies" },
              ...thread.replies.map((r) =>
                h(
                  "div",
                  { class: "spdf-reply", "data-annotation": r.id },
                  h("div", { class: "comment-meta" }, meta(r)),
                  h("div", { class: "comment-reply-text" }, r.contents),
                  actions(r, thread, card),
                ),
              ),
            ),
          );
        }
        const row = actions(thread, thread, card);
        if (row) card.append(row);
        const go = () => {
          const [x1, , , y2] = thread.rect;
          viewer.scrollToPoint(thread.page, x1, y2 + 24);
        };
        card.addEventListener("click", go);
        card.addEventListener("keydown", (event) => {
          if (event.target === card && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            go();
          }
        });
        out.append(card);
      }
      return out;
    };

    const refresh = async () => {
      abort?.abort();
      if (!container) return;
      renderHeader();
      const pdf = viewer.document?.pdf;
      if (!pdf) {
        list.replaceChildren(h("p", { class: "panel-empty" }, "No document open."));
        return;
      }
      const controller = new AbortController();
      abort = controller;
      const scroll = container.scrollTop;
      const status = h("p", { class: "panel-empty" }, "Loading comments…");
      if (!list.childElementCount) list.replaceChildren(status);
      const threads = await collectComments(pdf, (done) => (status.textContent = `Loading comments… ${done} / ${pdf.numPages}`), controller.signal).catch(() => []);
      if (controller.signal.aborted || !container || viewer.document?.pdf !== pdf) return;
      list.replaceChildren(renderList(threads));
      container.scrollTop = scroll;
    };

    subscriptions.add(
      sidebar.addPanel({
        id: "comments",
        title: "Comments",
        icon: "comment",
        order: 30,
        render(element) {
          container = element;
          element.replaceChildren(header, list);
          void refresh();
          return { dispose: () => (container = null) };
        },
      }),
    );
    subscriptions.add(events.on("document:loaded", () => (void refresh(), toolbar.refresh())));
    subscriptions.add(events.on("document:modified", () => renderHeader()));
    subscriptions.add(
      events.on("viewer:changed", () => {
        stopDrawing();
        hideSelectionButton();
        void refresh();
      }),
    );
    subscriptions.add({ dispose: () => abort?.abort() });
  },
};
