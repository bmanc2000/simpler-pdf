import { DEFAULT_ZOOM, type DocumentViewer, type LoadedDocument, type ZoomValue } from "../viewer/document-viewer";
import type { Workspace } from "./workspace";

/**
 * The viewer of whichever tab is active, as one stable object. Plugins hold on
 * to this instead of a specific DocumentViewer, so toolbar buttons, shortcuts
 * and sidebar panels always act on the tab the user is looking at.
 * `current` gives the underlying DocumentViewer (null when no tab is open).
 */
export class ActiveViewer {
  constructor(private readonly workspace: Workspace) {}

  get current(): DocumentViewer | null {
    return this.workspace.activeTab?.viewer ?? null;
  }

  get document(): LoadedDocument | null {
    return this.current?.document ?? null;
  }

  get pageCount(): number {
    return this.current?.pageCount ?? 0;
  }

  get currentPage(): number {
    return this.current?.currentPage ?? 0;
  }

  get scale(): number {
    return this.current?.scale ?? 1;
  }

  get zoom(): ZoomValue {
    return this.current?.zoom ?? DEFAULT_ZOOM;
  }

  focus(): void {
    this.current?.focus();
  }

  goToPage(page: number): void {
    this.current?.goToPage(page);
  }

  nextPage(): void {
    this.current?.nextPage();
  }

  previousPage(): void {
    this.current?.previousPage();
  }

  goToDestination(dest: string | unknown[]): Promise<void> {
    return this.current?.goToDestination(dest) ?? Promise.resolve();
  }

  scrollToPoint(page: number, x: number, y: number): void {
    this.current?.scrollToPoint(page, x, y);
  }

  setZoom(value: ZoomValue): void {
    this.current?.setZoom(value);
  }

  zoomIn(): void {
    this.current?.zoomIn();
  }

  zoomOut(): void {
    this.current?.zoomOut();
  }

  zoomBy(factor: number, origin?: [number, number]): void {
    this.current?.zoomBy(factor, origin);
  }
}
