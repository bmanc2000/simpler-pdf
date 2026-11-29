import "./pdfjs";
import { EventBus as PdfEventBus, LinkTarget, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { documentAssetOptions, imageResourcesPath, pdfjsLib } from "./pdfjs";
import { DisposableStore, toDisposable, type Disposable } from "../core/disposable";
import { EventBus } from "../core/event-bus";

/** Named zoom presets understood by pdf.js, plus numeric scales (1 = 100%). */
export type ZoomPreset = "page-width" | "page-fit" | "page-actual" | "auto";
export type ZoomValue = ZoomPreset | number;

export const DEFAULT_ZOOM: ZoomPreset = "page-width";
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 10;

/**
 * Runs for every document any viewer opens, after it loads and before its pages
 * are shown: e.g. to decide what pdf.js should leave out when drawing pages.
 * Keep it quick (the document waits for it); errors are logged and ignored.
 */
export type DocumentPreparer = (pdf: PDFDocumentProxy, viewer: DocumentViewer) => Promise<void> | void;
const preparers = new Set<DocumentPreparer>();

export function addDocumentPreparer(preparer: DocumentPreparer): Disposable {
  preparers.add(preparer);
  return toDisposable(() => preparers.delete(preparer));
}

export interface DocumentSource {
  name: string;
  path?: string;
  data: Uint8Array;
  /** Password to try first (e.g. when a protected document moves to another window). */
  password?: string;
  /** The file's state on disk when read or last saved (see OpenedFile.stamp). */
  stamp?: string;
}

export interface LoadedDocument {
  name: string;
  path?: string;
  pdf: PDFDocumentProxy;
  title?: string;
  /** The original bytes, kept so the document can be moved to another tab or window. */
  data: Uint8Array;
  /** The password that unlocked the document, if it needed one. */
  password?: string;
  /** The file's state on disk when read or last saved (see OpenedFile.stamp). */
  stamp?: string;
}

export interface ViewerEvents {
  "document:loading": { name: string };
  "document:loaded": LoadedDocument;
  "document:error": { name: string; error: Error };
  "document:closed": Record<string, never>;
  "page:changed": { page: number; total: number };
  "zoom:changed": { scale: number; value: ZoomValue };
  /** The document gained (or, once saved, lost) changes that aren't on disk. */
  "document:modified": { modified: boolean };
}

/** Thrown by `open()` when the user dismisses the password prompt. */
export class OpenCancelledError extends Error {
  constructor() {
    super("Opening the document was cancelled");
    this.name = "OpenCancelledError";
  }
}

export type PasswordPrompt = (reason: "required" | "incorrect", fileName: string) => Promise<string | null>;

/**
 * Wraps the pdf.js PDFViewer (the same engine as Firefox's viewer): continuous
 * scrolling, lazy high-DPI rendering, selectable text, links and form fields.
 * Plugins talk to this class rather than to pdf.js directly where possible;
 * `pdfViewer`, `pdfEventBus`, `linkService` and `findController` are exposed
 * for anything more advanced.
 */
export class DocumentViewer implements Disposable {
  readonly events = new EventBus<ViewerEvents>();
  readonly pdfEventBus = new PdfEventBus();
  readonly linkService: PDFLinkService;
  readonly findController: PDFFindController;
  readonly pdfViewer: PDFViewer;

  private current: LoadedDocument | null = null;
  private loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
  private readonly disposables = new DisposableStore();
  private zoomValue: ZoomValue = DEFAULT_ZOOM;
  private pendingPage = 0;
  /** Scroll position to restore once a reloaded document is laid out. */
  private pendingScroll: { top: number; left: number } | null = null;
  private modifiedFlag = false;

  constructor(
    readonly container: HTMLDivElement,
    private readonly promptPassword: PasswordPrompt,
  ) {
    const viewerElement = container.querySelector<HTMLDivElement>(".pdfViewer");
    if (!viewerElement) throw new Error("Viewer container must contain a .pdfViewer element");

    this.linkService = new PDFLinkService({
      eventBus: this.pdfEventBus,
      externalLinkTarget: LinkTarget.BLANK,
      // Bookmarks often carry a "fit page" zoom; keep the reader's chosen zoom instead.
      ignoreDestinationZoom: true,
    });
    this.findController = new PDFFindController({ eventBus: this.pdfEventBus, linkService: this.linkService });
    this.pdfViewer = new PDFViewer({
      container,
      viewer: viewerElement,
      eventBus: this.pdfEventBus,
      linkService: this.linkService,
      findController: this.findController,
      annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS,
      enableAutoLinking: true,
      imageResourcesPath,
      // Keep whole pages at full resolution up to maxCanvasPixels (32 MP). The default cap
      // (3x screen area) drops to a low-res page plus a delayed sharp overlay from ~150% zoom.
      capCanvasAreaFactor: -1,
    });
    this.linkService.setViewer(this.pdfViewer);

    this.pdfEventBus.on("pagesinit", () => {
      this.pdfViewer.currentScaleValue = String(this.zoomValue);
      if (this.pendingScroll) {
        this.container.scrollTop = this.pendingScroll.top;
        this.container.scrollLeft = this.pendingScroll.left;
      } else if (this.pendingPage > 1) {
        this.goToPage(this.pendingPage);
      }
      this.pendingPage = 0;
      this.pendingScroll = null;
    });
    this.pdfEventBus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      this.events.emit("page:changed", { page: pageNumber, total: this.pageCount });
    });
    this.pdfEventBus.on("scalechanging", ({ scale, presetValue }: { scale: number; presetValue?: string }) => {
      this.zoomValue = (presetValue as ZoomPreset | undefined) ?? scale;
      this.events.emit("zoom:changed", { scale, value: this.zoomValue });
    });

    // Fit modes depend on the container size, which changes when the window
    // is resized or the sidebar opens/closes.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      // Background tabs are display:none (0 px wide); fitting to that would wreck the
      // layout. Showing the tab again fires another resize, which fits it properly.
      if (!container.clientWidth) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (this.current && container.clientWidth && typeof this.zoomValue === "string") {
          this.pdfViewer.currentScaleValue = this.zoomValue;
        }
      });
    });
    observer.observe(container);
    this.disposables.add({ dispose: () => observer.disconnect() });
  }

  get document(): LoadedDocument | null {
    return this.current;
  }

  get pageCount(): number {
    return this.current?.pdf.numPages ?? 0;
  }

  get currentPage(): number {
    return this.pdfViewer.currentPageNumber;
  }

  get scale(): number {
    return this.pdfViewer.currentScale;
  }

  get zoom(): ZoomValue {
    return this.zoomValue;
  }

  /** Whether the document has changes (e.g. comments) that aren't saved to disk yet. */
  get modified(): boolean {
    return this.modifiedFlag;
  }

  setModified(modified: boolean): void {
    if (modified === this.modifiedFlag) return;
    this.modifiedFlag = modified;
    this.events.emit("document:modified", { modified });
  }

  /**
   * Shows new bytes for the open document (e.g. with a comment added), keeping the
   * page, zoom and scroll position. The document counts as modified afterwards.
   * If the new bytes don't load, `previous` (default: the current bytes, which
   * lack unsaved form input) is shown again and the error rethrown.
   */
  async replaceData(data: Uint8Array, previous?: Uint8Array): Promise<LoadedDocument> {
    const doc = this.current;
    if (!doc) throw new Error("No document is open");
    const view = { page: this.currentPage, zoom: this.zoomValue, scroll: { top: this.container.scrollTop, left: this.container.scrollLeft } };
    const wasModified = this.modified;
    const source = { name: doc.name, path: doc.path, password: doc.password, stamp: doc.stamp };
    try {
      return await this.open({ ...source, data }, { ...view, modified: true });
    } catch (error) {
      // Show the document as it was, with its unsaved changes, rather than an empty tab.
      await this.open({ ...source, data: previous ?? doc.data }, { ...view, modified: wasModified || (!!previous && previous !== doc.data) });
      throw error;
    }
  }

  /** After Save As: the document now lives at another path. */
  setFile(name: string, path: string, stamp?: string): void {
    if (!this.current) return;
    this.current.name = name;
    this.current.path = path;
    this.current.stamp = stamp;
  }

  /** Opens a document, optionally restoring a page and zoom (e.g. for a tab moved from another window). */
  async open(source: DocumentSource, initial: { page?: number; zoom?: ZoomValue; modified?: boolean; scroll?: { top: number; left: number } } = {}): Promise<LoadedDocument> {
    await this.close();
    this.events.emit("document:loading", { name: source.name });

    // pdf.js transfers the buffer to its worker; keep the caller's copy usable.
    const task = pdfjsLib.getDocument({ ...documentAssetOptions, data: source.data.slice(), password: source.password });
    this.loadingTask = task;
    let cancelled = false;
    let password = source.password;
    task.onPassword = (updatePassword: (password: string) => void, reason: number) => {
      const kind = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD ? "incorrect" : "required";
      void this.promptPassword(kind, source.name).then((entered) => {
        if (entered === null) {
          cancelled = true;
          void task.destroy();
        } else {
          password = entered;
          updatePassword(entered);
        }
      });
    };

    try {
      const pdf = await task.promise;
      if (this.loadingTask !== task) {
        throw new Error("Loading was superseded by another document");
      }
      await Promise.all(
        [...preparers].map((prepare) => Promise.resolve().then(() => prepare(pdf, this)).catch((error) => console.error("Preparing the document failed", error))),
      );
      if (this.loadingTask !== task) {
        throw new Error("Loading was superseded by another document");
      }
      const metadata = await pdf.getMetadata().catch(() => null);
      const info = metadata?.info as { Title?: string } | undefined;
      const loaded: LoadedDocument = {
        name: source.name,
        path: source.path,
        pdf,
        title: info?.Title?.trim() || undefined,
        data: source.data,
        password,
        stamp: source.stamp,
      };

      this.current = loaded;
      this.setModified(initial.modified ?? false);
      // Filled-in form fields are changes too.
      (pdf.annotationStorage as unknown as { onSetModified: (() => void) | null }).onSetModified = () => this.setModified(true);
      this.zoomValue = initial.zoom ?? DEFAULT_ZOOM;
      this.pendingPage = initial.page ?? 0;
      this.pendingScroll = initial.scroll ?? null;
      this.pdfViewer.setDocument(pdf);
      this.linkService.setDocument(pdf);
      this.events.emit("document:loaded", loaded);
      return loaded;
    } catch (error) {
      if (this.loadingTask === task) this.loadingTask = null;
      if (cancelled) throw new OpenCancelledError();
      const err = error instanceof Error ? error : new Error(String(error));
      this.events.emit("document:error", { name: source.name, error: err });
      throw err;
    }
  }

  async close(): Promise<void> {
    const task = this.loadingTask;
    const hadDocument = this.current !== null;
    this.loadingTask = null;
    this.current = null;
    if (hadDocument) {
      this.pdfViewer.setDocument(null);
      this.linkService.setDocument(null);
    }
    await task?.destroy();
    if (hadDocument) this.events.emit("document:closed", {});
  }

  focus(): void {
    this.container.focus({ preventScroll: true });
  }

  /** Draws every page again (e.g. after changing what pdf.js leaves out of them). */
  redrawPages(): void {
    if (this.current) this.pdfViewer.refresh();
  }

  goToPage(page: number): void {
    if (!this.current) return;
    this.linkService.goToPage(Math.min(Math.max(1, Math.round(page)), this.pageCount));
  }

  nextPage(): void {
    this.pdfViewer.nextPage();
  }

  previousPage(): void {
    this.pdfViewer.previousPage();
  }

  /** Navigate to a PDF destination (named string or explicit array), e.g. from the outline. */
  goToDestination(dest: string | unknown[]): Promise<void> {
    return this.linkService.goToDestination(dest as never);
  }

  /** Scroll so that the given point (PDF user-space coordinates) on a page is visible. */
  scrollToPoint(page: number, x: number, y: number): void {
    this.pdfViewer.scrollPageIntoView({ pageNumber: page, destArray: [null, { name: "XYZ" }, x, y, null] });
  }

  /**
   * Scrolls an area of a page ([x1, y1, x2, y2] in PDF space) to the top of the view,
   * moving sideways only if it isn't already in view horizontally.
   */
  revealArea(page: number, rect: number[]): void {
    const view = this.pdfViewer.getPageView(page - 1) as { div: HTMLElement; viewport: { convertToViewportPoint(x: number, y: number): number[] } } | undefined;
    if (!this.current || !view || rect.length < 4) return;
    const [x1, y1, x2, y2] = rect;
    const before = this.container.scrollLeft;
    this.scrollToPoint(page, Math.min(x1, x2), Math.max(y1, y2) + 24);
    const xs = [view.viewport.convertToViewportPoint(x1, y1)[0], view.viewport.convertToViewportPoint(x2, y2)[0]];
    const left = view.div.offsetLeft + Math.min(...xs);
    const right = view.div.offsetLeft + Math.max(...xs);
    if (left >= before && right <= before + this.container.clientWidth) this.container.scrollLeft = before;
  }

  setZoom(value: ZoomValue): void {
    if (!this.current) {
      this.zoomValue = value;
      return;
    }
    if (typeof value === "number") {
      this.pdfViewer.currentScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
    } else {
      this.pdfViewer.currentScaleValue = value;
    }
  }

  zoomIn(): void {
    this.pdfViewer.increaseScale();
  }

  zoomOut(): void {
    this.pdfViewer.decreaseScale();
  }

  /** Smooth zoom by a factor around a client-space origin (used for Ctrl+wheel / pinch). */
  zoomBy(factor: number, origin?: [number, number]): void {
    if (!this.current) return;
    this.pdfViewer.updateScale({ scaleFactor: factor, origin, drawingDelay: 300 });
  }

  dispose(): void {
    void this.close();
    this.disposables.dispose();
  }
}
