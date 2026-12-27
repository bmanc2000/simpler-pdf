import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { AiBridge } from "../shared/ai/types";
import type { Disposable } from "../core/disposable";
import { toDisposable } from "../core/disposable";
import { PendingWork } from "../core/pending-work";
import { createTauriAiBridge } from "./tauri-ai";
import { invokeRaw } from "./tauri-ipc";
import { createTauriUpdateBridge } from "./tauri-updates";
import type { CommentEdit, DefaultViewerStatus, Host, OpenedFile, PrinterInfo, PrintJobOptions, SavedFile, ScreenPoint, TabPayload, UpdateBridge } from "./types";

/** A file whose bytes wait in the backend's staging store (see src-tauri/src/files.rs). */
interface StagedFile {
  stageId: number;
  name: string;
  path?: string;
}

type StagedTab = StagedFile & Omit<TabPayload, "data" | "name" | "path">;

async function takeStaged(stageId: number): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer>("take_staged", { id: stageId });
  return new Uint8Array(buffer);
}

async function unstage<T extends StagedFile>(staged: T): Promise<Omit<T, "stageId"> & { data: Uint8Array }> {
  const { stageId, ...rest } = staged;
  return { ...rest, data: await takeStaged(stageId) };
}

function splitTab(payload: TabPayload): { meta: Omit<TabPayload, "data">; data: Uint8Array } {
  const { data, ...meta } = payload;
  return { meta, data };
}

export function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

/** The desktop app: talks to the Rust backend in src-tauri. */
export class TauriHost implements Host {
  readonly kind = "tauri";
  readonly isMac = /Mac/.test(navigator.platform);
  readonly supportsWindows = true;
  readonly ai: AiBridge = createTauriAiBridge();
  private readonly current = getCurrentWebviewWindow();
  /** Files and tabs whose bytes are still being fetched. */
  private readonly arrivals = new PendingWork();
  readonly updates: UpdateBridge = createTauriUpdateBridge((event, handler) => this.listen(event, handler), this.arrivals);

  private listen<T>(event: string, handler: (payload: T) => void): Disposable {
    const unlisten = this.current.listen<T>(event, (e) => handler(e.payload));
    return toDisposable(() => void unlisten.then((stop) => stop()));
  }

  async openFileDialog(): Promise<OpenedFile[]> {
    const staged = await invoke<StagedFile[]>("open_file_dialog");
    return Promise.all(staged.map(unstage));
  }

  getPrinters(): Promise<PrinterInfo[]> {
    return invoke<PrinterInfo[]>("get_printers");
  }

  async print(options?: PrintJobOptions): Promise<void> {
    await invoke("print", { options: options ?? null });
  }

  setTitle(title: string): void {
    document.title = title;
    void invoke("set_title", { title });
  }

  onFileOpened(callback: (file: OpenedFile) => void): Disposable {
    return this.listen<StagedFile>("file-opened", (staged) => void this.arrivals.track(unstage(staged).then(callback, (error) => console.error(error))));
  }

  onCommand(callback: (commandId: string) => void): Disposable {
    return this.listen<string>("app-command", callback);
  }

  ready(): void {
    void invoke("renderer_ready");
  }

  windowId(): Promise<number> {
    return invoke<number>("window_id");
  }

  async detachTab(payload: TabPayload, at?: ScreenPoint): Promise<void> {
    const { meta, data } = splitTab(payload);
    await invokeRaw("detach_tab", { payload: meta, at: at ?? null }, data);
  }

  async requestTab(sourceWindowId: number, tabId: string): Promise<TabPayload | null> {
    const staged = await invoke<StagedTab | null>("request_tab", { sourceWindowId, tabId });
    return staged ? unstage(staged) : null;
  }

  onTabRequested(callback: (tabId: string) => Promise<TabPayload | null>): Disposable {
    return this.listen<{ requestId: number; tabId: string }>("tab-requested", async ({ requestId, tabId }) => {
      let payload: TabPayload | null = null;
      try {
        payload = await callback(tabId);
      } catch (error) {
        console.error(error);
      }
      if (payload) {
        const { meta, data } = splitTab(payload);
        await invokeRaw("tab_handed_over", { requestId, payload: meta }, data);
      } else {
        await invokeRaw("tab_handed_over", { requestId, payload: null });
      }
    });
  }

  onTabAdopted(callback: (payload: TabPayload) => void): Disposable {
    return this.listen<StagedTab>("tab-adopted", (staged) => void this.arrivals.track(unstage(staged).then(callback, (error) => console.error(error))));
  }

  closeWindow(): void {
    void invoke("close_window");
  }

  openExternal(url: string): Promise<void> {
    return invoke("open_external_url", { url });
  }

  defaultViewerStatus(): Promise<DefaultViewerStatus> {
    return invoke<DefaultViewerStatus>("default_viewer_status");
  }

  makeDefaultViewer(): Promise<DefaultViewerStatus> {
    return invoke<DefaultViewerStatus>("make_default_viewer");
  }

  async annotate(data: Uint8Array, edits: CommentEdit[]): Promise<Uint8Array> {
    return new Uint8Array(await invokeRaw<ArrayBuffer>("annotate_pdf", { edits }, data));
  }

  async saveFile(path: string, data: Uint8Array, stamp?: string): Promise<string | undefined> {
    return (await invokeRaw<string | null>("save_pdf", { path, stamp: stamp ?? null }, data)) ?? undefined;
  }

  saveFileAs(name: string, data: Uint8Array, path?: string): Promise<SavedFile | null> {
    return invokeRaw<SavedFile | null>("save_pdf_as", { name, path: path ?? null }, data);
  }

  onCloseRequested(guard: () => Promise<boolean>): Disposable {
    const unlisten = this.current.onCloseRequested(async (event) => {
      if (!(await guard())) event.preventDefault();
    });
    return toDisposable(() => void unlisten.then((stop) => stop()));
  }

  appVersion(): Promise<string> {
    return getVersion();
  }
}
