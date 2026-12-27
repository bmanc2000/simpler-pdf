import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Disposable } from "../../core/disposable";
import type { Plugin } from "../../core/plugin";
import type { CommentEdit, CommentKind } from "../../host/types";
import { h, svg } from "../../ui/dom";
import { icons } from "../../ui/icons";
import { addDocumentPreparer, type DocumentViewer } from "../../viewer/document-viewer";
import type { Tab } from "../../workspace/workspace";
import { adjacentThread, formatPdfDate, isReply, MARKUP_SUBTYPES, repliesTo, SUBTYPE_LABELS, threadsFrom, type DocumentComment, type RawAnnotation } from "./model";
import { commentShape, darker, DEFAULT_COLOR, normalizeColor, PRESET_COLORS } from "./overlay";
import { drawShape, selectedText, type DrawKind, type DrawnShape } from "./tools";

export { adjacentThread, buildThreads, collectComments, formatPdfDate, parsePdfDate, parseRef, repliesTo, threadsFrom, type DocumentComment } from "./model";
export { commentShape, darker, normalizeColor } from "./overlay";

const AUTHOR_KEY = "simpler-pdf.comments.author";
/** App settings (this computer only; never written into documents). */
const COLOR_KEY = "simpler-pdf.comments.color";
const VISIBLE_KEY = "simpler-pdf.comments.visible";
const SVG_NS = "http://www.w3.org/2000/svg";
/** How long a document waits for its comments to be found before its pages are shown anyway. */
const PREPARE_BUDGET_MS = 1000;

/** What the plugin knows about one open PDF. */
interface DocState {
  /** Each page's annotations (index 0 is page 1), once read. */
  pages: (RawAnnotation[] | undefined)[];
  /** Every page's annotations. */
  ready: Promise<RawAnnotation[][]>;
  /** Annotations pdf.js leaves out when it draws pages. */
  suppressed: Set<string>;
  suppressedKey: string;
  /** Distinguishes this document's overlays from older ones. */
  serial: number;
}

/** A short, stable key for a set of ids (pdf.js caches page drawings by it). */
function keyOf(ids: Set<string>): string {
  let hash = 5381;
  for (const id of [...ids].sort()) for (let i = 0; i < id.length; i++) hash = (hash * 33 + id.charCodeAt(i)) | 0;
  return ids.size ? `spdf${ids.size}_${(hash >>> 0).toString(36)}` : "";
}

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
    let color = normalizeColor(localStorage.getItem(COLOR_KEY)) ?? DEFAULT_COLOR;
    let visible = localStorage.getItem(VISIBLE_KEY) !== "0";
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
      return workspace.pendingWork.track(next);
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
          if (await apply(tab, [{ ...newComment(page, kind, contents.trim(), name), ...geometry } as CommentEdit])) {
            setVisible(true);
            break;
          }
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
    subscriptions.add(commands.register({ id: "comments.toggleVisible", title: "Show or Hide Comments", run: () => setVisible(!visible) }));
    subscriptions.add(commands.register({ id: "comments.color", title: "Comment Color…", run: () => openColorMenu() }));
    const canNavigate = () => visible && !!viewer.document;
    subscriptions.add(
      commands.register({ id: "comments.previous", title: "Previous Comment", keybindings: ["Ctrl+ArrowUp"], allowInInput: false, isEnabled: canNavigate, run: () => navigate(-1) }),
    );
    subscriptions.add(
      commands.register({ id: "comments.next", title: "Next Comment", keybindings: ["Ctrl+ArrowDown"], allowInInput: false, isEnabled: canNavigate, run: () => navigate(1) }),
    );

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
    const toggleButton = toolbar.createButton({ icon: "eye", command: "comments.toggleVisible" });
    const colorButton = toolbar.createButton({ icon: "swatch", command: "comments.color" });
    colorButton.classList.add("spdf-color-button");
    function renderColorButton() {
      colorButton.style.setProperty("--swatch", color);
    }
    const group = h("div", { class: "toolbar-group spdf-comment-tools", role: "group", "aria-label": "Comments" });
    if (host.annotate) group.append(toolbar.createButton({ icon: "highlight", command: "comments.commentSelection" }), toolButtons.rectangle, toolButtons.freehand);
    group.append(
      colorButton,
      toggleButton,
      toolbar.createButton({ icon: "chevronUp", command: "comments.previous" }),
      toolbar.createButton({ icon: "chevronDown", command: "comments.next" }),
    );
    subscriptions.add(toolbar.add({ id: "comment-tools", section: "end", order: 2, element: group }));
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

    // ---- Showing comments on the page ----
    //
    // pdf.js is told to leave the comments the app can draw (highlights, rectangles,
    // ellipses, polygons, freehand) out of the page images; an SVG layer on each page
    // draws them instead, in the color chosen in the app, and hides them on request.
    // Replies are never drawn: they belong in the panel.

    const docs = new WeakMap<PDFDocumentProxy, DocState>();
    const selected = new WeakMap<DocumentViewer, string>();
    let serial = 0;

    /** Works out what pdf.js should leave out; true if that changed. */
    const updateSuppressed = (state: DocState): boolean => {
      const ids = new Set<string>();
      for (const annotations of state.pages) {
        for (const a of annotations ?? []) {
          if (!MARKUP_SUBTYPES.has(a.subtype) || isReply(a)) continue;
          if (!visible || commentShape(a)) ids.add(a.id);
        }
      }
      const key = keyOf(ids);
      if (key === state.suppressedKey) return false;
      state.suppressed = ids;
      state.suppressedKey = key;
      return true;
    };

    subscriptions.add(
      addDocumentPreparer(async (pdf, tabViewer) => {
        const state: DocState = { pages: [], ready: Promise.resolve([]), suppressed: new Set(), suppressedKey: "", serial: ++serial };
        docs.set(pdf, state);
        // pdf.js leaves out of page drawings the annotations listed here (it's how it hides
        // annotations being edited); this document has no annotation editors to list.
        Object.defineProperty(pdf.annotationStorage, "modifiedIds", { configurable: true, get: () => ({ ids: state.suppressed, hash: state.suppressedKey }) });
        state.ready = Promise.all(
          Array.from({ length: pdf.numPages }, async (_, index) => {
            const annotations = (await (await pdf.getPage(index + 1)).getAnnotations({ intent: "display" })) as RawAnnotation[];
            state.pages[index] = annotations;
            return annotations;
          }),
        );
        state.ready.catch(() => {});
        let timer = 0;
        const inTime = await Promise.race([state.ready.then(() => true, () => true), new Promise<false>((resolve) => (timer = window.setTimeout(() => resolve(false), PREPARE_BUDGET_MS)))]);
        clearTimeout(timer);
        updateSuppressed(state);
        if (!inTime) {
          // A long document: its pages are shown already; draw them again once all comments are known.
          void state.ready.then(() => {
            if (updateSuppressed(state) && tabViewer.document?.pdf === pdf) tabViewer.redrawPages();
            for (const page of tabViewer.container.querySelectorAll<HTMLElement>(".page[data-page-number]")) drawOverlay(tabViewer, Number(page.dataset.pageNumber));
          }, () => {});
        }
      }),
    );

    const applyColor = () => {
      const root = document.documentElement.style;
      root.setProperty("--spdf-comment-color", color);
      root.setProperty("--spdf-comment-outline", darker(color));
    };
    const setColor = (value: string) => {
      const next = normalizeColor(value);
      if (!next) return;
      color = next;
      localStorage.setItem(COLOR_KEY, next);
      applyColor();
      renderColorButton();
    };
    const applyVisibility = () => {
      document.documentElement.classList.toggle("spdf-comments-hidden", !visible);
      for (const tab of workspace.tabs) {
        const state = tab.viewer.document && docs.get(tab.viewer.document.pdf);
        if (state && updateSuppressed(state)) tab.viewer.redrawPages();
      }
      toggleButton.setAttribute("aria-pressed", String(!visible));
      const label = visible ? "Hide Comments" : "Show Comments";
      toggleButton.title = label;
      toggleButton.setAttribute("aria-label", label);
      toggleButton.replaceChildren(svg(visible ? icons.eye : icons.eyeOff));
      toolbar.refresh();
    };
    const setVisible = (value: boolean) => {
      if (value === visible) return;
      visible = value;
      localStorage.setItem(VISIBLE_KEY, value ? "1" : "0");
      applyVisibility();
    };
    // Other windows of the app share these settings.
    const onStorage = (event: StorageEvent) => {
      if (event.key === COLOR_KEY) {
        color = normalizeColor(event.newValue) ?? DEFAULT_COLOR;
        applyColor();
        renderColorButton();
      } else if (event.key === VISIBLE_KEY && (event.newValue !== "0") !== visible) {
        visible = event.newValue !== "0";
        applyVisibility();
      }
    };
    window.addEventListener("storage", onStorage);
    subscriptions.add({ dispose: () => window.removeEventListener("storage", onStorage) });

    /** Draws the comments of one page into an SVG layer over its canvas. */
    function drawOverlay(tabViewer: DocumentViewer, pageNumber: number) {
      const pdf = tabViewer.document?.pdf;
      const state = pdf && docs.get(pdf);
      const view = tabViewer.pdfViewer.getPageView(pageNumber - 1) as { div: HTMLElement; viewport: { clone(o: { scale: number }): { width: number; height: number; transform: number[] } } } | undefined;
      const wrapper = view?.div.querySelector<HTMLElement>(".canvasWrapper");
      if (!state || !view || !wrapper) return;
      const annotations = state.pages[pageNumber - 1];
      if (!annotations) {
        void state.ready.then(() => drawOverlay(tabViewer, pageNumber), () => {});
        return;
      }
      const key = String(state.serial);
      const existing = wrapper.querySelector<SVGSVGElement>(":scope > .spdf-comment-overlay");
      if (existing?.dataset.key === key) return;
      const viewport = view.viewport.clone({ scale: 1 });
      const layer = document.createElementNS(SVG_NS, "svg");
      layer.setAttribute("class", "spdf-comment-overlay");
      layer.setAttribute("viewBox", `0 0 ${viewport.width} ${viewport.height}`);
      layer.setAttribute("preserveAspectRatio", "none");
      layer.setAttribute("aria-hidden", "true");
      layer.dataset.key = key;
      const group = document.createElementNS(SVG_NS, "g");
      group.setAttribute("transform", `matrix(${viewport.transform.join(" ")})`);
      const current = selected.get(tabViewer);
      for (const annotation of annotations) {
        if (!MARKUP_SUBTYPES.has(annotation.subtype) || isReply(annotation)) continue;
        const shape = commentShape(annotation);
        if (!shape) continue;
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", shape.d);
        path.setAttribute("class", `spdf-shape spdf-shape-${shape.mode}${shape.id === current ? " spdf-shape-selected" : ""}`);
        path.setAttribute("vector-effect", "non-scaling-stroke");
        path.dataset.id = shape.id;
        group.append(path);
      }
      layer.append(group);
      if (existing) existing.replaceWith(layer);
      else wrapper.append(layer);
    }

    /** Marks comments in pdf.js's annotation layer (so they hide with the rest), hides replies, and lets a click select a comment. */
    const decorateLayer = (tabViewer: DocumentViewer, pageNumber: number, layer: HTMLElement) => {
      const pdf = tabViewer.document?.pdf;
      const state = pdf && docs.get(pdf);
      const annotations = state?.pages[pageNumber - 1];
      if (!state || !annotations) {
        void state?.ready.then(() => decorateLayer(tabViewer, pageNumber, layer), () => {});
        return;
      }
      for (const annotation of annotations) {
        if (!MARKUP_SUBTYPES.has(annotation.subtype)) continue;
        const section = layer.querySelector<HTMLElement>(`[data-annotation-id="${CSS.escape(annotation.id)}"]`);
        if (!section) continue;
        if (isReply(annotation)) {
          section.hidden = true;
          continue;
        }
        section.classList.add("spdf-markup");
        if (section.dataset.spdfSelect) continue;
        section.dataset.spdfSelect = "1";
        section.addEventListener("click", () => {
          if (!visible || tabViewer !== viewer.current) return;
          void threadsOf(pdf).then((threads) => {
            const thread = threads.find((t) => t.id === annotation.id || t.replies.some((r) => r.id === annotation.id));
            if (thread) select(tabViewer, thread, { scroll: false });
          });
        });
      }
    };

    const hooked = new WeakSet<DocumentViewer>();
    const hookViewer = (tabViewer: DocumentViewer) => {
      if (hooked.has(tabViewer)) return;
      hooked.add(tabViewer);
      tabViewer.pdfEventBus.on("pagerendered", ({ pageNumber }: { pageNumber: number }) => drawOverlay(tabViewer, pageNumber));
      tabViewer.pdfEventBus.on("annotationlayerrendered", ({ pageNumber, source }: { pageNumber: number; source: { div: HTMLElement } }) =>
        decorateLayer(tabViewer, pageNumber, source.div),
      );
    };
    const hookTabs = () => workspace.tabs.forEach((tab) => hookViewer(tab.viewer));
    subscriptions.add(workspace.events.on("tabs:changed", hookTabs));
    hookTabs();

    const threadsOf = async (pdf: PDFDocumentProxy): Promise<DocumentComment[]> => {
      const state = docs.get(pdf);
      return state ? threadsFrom(await state.ready) : [];
    };

    /** Selects a comment: marks it on the page and in the panel, and optionally scrolls to it. */
    const select = (tabViewer: DocumentViewer, thread: DocumentComment, { scroll }: { scroll: boolean }) => {
      selected.set(tabViewer, thread.id);
      for (const path of tabViewer.container.querySelectorAll<SVGElement>(".spdf-comment-overlay .spdf-shape")) {
        path.classList.toggle("spdf-shape-selected", path.dataset.id === thread.id);
      }
      markSelectedCard();
      if (scroll) tabViewer.revealArea(thread.page, thread.rect);
    };
    const markSelectedCard = () => {
      const id = viewer.current && selected.get(viewer.current);
      let card: HTMLElement | null = null;
      for (const element of list.querySelectorAll<HTMLElement>(".comment-card")) {
        const on = element.dataset.annotation === id;
        element.classList.toggle("spdf-card-selected", on);
        if (on) card = element;
      }
      card?.scrollIntoView({ block: "nearest" });
    };

    const navigate = async (direction: 1 | -1) => {
      const tabViewer = viewer.current;
      const pdf = tabViewer?.document?.pdf;
      if (!tabViewer || !pdf) return;
      const threads = await threadsOf(pdf);
      if (tabViewer.document?.pdf !== pdf) return;
      const next = adjacentThread(threads, selected.get(tabViewer) ?? null, tabViewer.currentPage, direction);
      if (!next) {
        overlays.toast("This document has no comments.");
        return;
      }
      if (sidebar.activePanel !== "comments" || !sidebar.isOpen) sidebar.open("comments");
      select(tabViewer, next, { scroll: true });
    };

    // ---- Color menu ----

    let colorMenu: HTMLElement | null = null;
    const closeColorMenu = () => {
      colorMenu?.remove();
      colorMenu = null;
      window.removeEventListener("pointerdown", onOutsideColorMenu, true);
      window.removeEventListener("keydown", onColorMenuKey, true);
    };
    const onOutsideColorMenu = (event: Event) => {
      if (colorMenu && !colorMenu.contains(event.target as Node) && !colorButton.contains(event.target as Node)) closeColorMenu();
    };
    const onColorMenuKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeColorMenu();
      colorButton.focus();
    };
    const openColorMenu = () => {
      if (colorMenu) return closeColorMenu();
      const swatches = PRESET_COLORS.map(({ name, value }) => {
        const swatch = h("button", { type: "button", class: "spdf-swatch", title: name, "aria-label": name, "aria-pressed": String(value === color) });
        swatch.style.setProperty("--swatch", value);
        swatch.addEventListener("click", () => {
          setColor(value);
          closeColorMenu();
        });
        return swatch;
      });
      const custom = h("input", { type: "color", class: "spdf-color-input", value: color, "aria-label": "Custom color" });
      custom.addEventListener("input", () => setColor(custom.value));
      colorMenu = h(
        "div",
        { class: "spdf-color-menu", role: "dialog", "aria-label": "Comment color" },
        h("div", { class: "spdf-color-title" }, "Comment color"),
        h("div", { class: "spdf-swatches" }, ...swatches),
        h("label", { class: "spdf-color-custom" }, custom, h("span", {}, "Custom…")),
        h("p", { class: "spdf-color-note" }, "Used on this computer only; documents keep their own colors for other apps."),
      );
      document.body.append(colorMenu);
      const anchor = colorButton.getBoundingClientRect();
      const width = colorMenu.offsetWidth;
      colorMenu.style.left = `${Math.max(8, Math.min(anchor.left + anchor.width / 2 - width / 2, window.innerWidth - width - 8))}px`;
      colorMenu.style.top = `${anchor.bottom + 6}px`;
      window.addEventListener("pointerdown", onOutsideColorMenu, true);
      window.addEventListener("keydown", onColorMenuKey, true);
      (colorMenu.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? swatches[0]).focus();
    };
    subscriptions.add({ dispose: closeColorMenu });

    applyColor();
    renderColorButton();
    applyVisibility();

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
          if (viewer.current) select(viewer.current, thread, { scroll: true });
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
      if (!list.childElementCount) list.replaceChildren(h("p", { class: "panel-empty" }, "Loading comments…"));
      const threads = await threadsOf(pdf).catch(() => []);
      if (controller.signal.aborted || !container || viewer.document?.pdf !== pdf) return;
      list.replaceChildren(renderList(threads));
      container.scrollTop = scroll;
      markSelectedCard();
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
    subscriptions.add(
      workspace.pendingWork.addDraftCheck(() =>
        [...(container?.querySelectorAll<HTMLTextAreaElement>(".spdf-reply-input") ?? [])].some((input) => input.value.trim())
          ? "A reply to a comment isn’t finished. Send or cancel it, then try again."
          : null,
      ),
    );
  },
};
