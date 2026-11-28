import { toDisposable } from "../core/disposable";
import type { Host, OpenedFile, PrinterInfo, SavedFile, TabPayload } from "./types";

/** Runs the viewer in a regular browser (used for development and tests). */
export class WebHost implements Host {
  readonly kind = "web";
  readonly isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  readonly supportsWindows = false;
  private fileListeners = new Set<(file: OpenedFile) => void>();

  openFileDialog(): Promise<OpenedFile[]> {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "application/pdf,.pdf";
      input.multiple = true;
      input.addEventListener("change", async () => {
        const files = [...(input.files ?? [])];
        resolve(await Promise.all(files.map(async (file) => ({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) }))));
      });
      input.addEventListener("cancel", () => resolve([]));
      input.click();
    });
  }

  async getPrinters(): Promise<PrinterInfo[]> {
    return [];
  }

  /** Browsers can't take print settings from the page, so this always shows the browser's dialog. */
  async print() {
    window.print();
  }

  setTitle(title: string) {
    document.title = title;
  }

  onFileOpened(callback: (file: OpenedFile) => void) {
    this.fileListeners.add(callback);
    return toDisposable(() => this.fileListeners.delete(callback));
  }

  onCommand() {
    return toDisposable(() => {});
  }

  ready() {
    // Support ?file=<url> (repeatable) for quick manual testing and automated tests.
    for (const url of new URLSearchParams(location.search).getAll("file")) {
      void fetch(url)
        .then((response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.arrayBuffer();
        })
        .then((buffer) => {
          const name = decodeURIComponent(new URL(url, location.href).pathname.split("/").pop() || "document.pdf");
          for (const listener of this.fileListeners) listener({ name, data: new Uint8Array(buffer) });
        })
        .catch((error) => console.error(`Could not load ${url}`, error));
    }
  }

  async windowId() {
    return 1;
  }

  async detachTab(): Promise<void> {
    throw new Error("Separate windows are only available in the desktop app");
  }

  async requestTab(): Promise<TabPayload | null> {
    return null;
  }

  onTabRequested() {
    return toDisposable(() => {});
  }

  onTabAdopted() {
    return toDisposable(() => {});
  }

  closeWindow() {
    window.close();
  }

  /** Browsers can't write files: this downloads a copy. */
  async saveFileAs(name: string, data: Uint8Array): Promise<SavedFile | null> {
    const url = URL.createObjectURL(new Blob([data.slice()], { type: "application/pdf" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return null;
  }
}
