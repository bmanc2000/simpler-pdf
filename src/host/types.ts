import type { AiBridge } from "../shared/ai/types";
import type { Disposable } from "../core/disposable";

export interface OpenedFile {
  name: string;
  /** Absolute path on disk, when the host knows it. */
  path?: string;
  data: Uint8Array;
  /** The file's state on disk when it was read (opaque); Save hands it back to detect changes made elsewhere since. */
  stamp?: string;
}

/** Everything needed to recreate a tab elsewhere (another group or window). */
export interface TabPayload extends OpenedFile {
  password?: string;
  /** The bytes hold changes (e.g. new comments) that aren't saved to disk yet. */
  modified?: boolean;
  page?: number;
  /** A ZoomValue: a preset name such as "page-width", or a numeric scale. */
  zoom?: string | number;
}

/** Where a tab dragged out of a window should land, in screen coordinates. */
export interface ScreenPoint {
  x: number;
  y: number;
}

export interface PrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
}

export interface PrintJobOptions {
  /** Printer name; omitted for the system default. */
  deviceName?: string;
  copies: number;
  collate: boolean;
  duplexMode: "simplex" | "longEdge" | "shortEdge";
  color: boolean;
  landscape: boolean;
  /** Paper size name; lets Windows select the standard paper (needed for two-sided printing on many drivers). */
  paper: "letter" | "legal" | "tabloid" | "a3" | "a4" | "a5";
  /** Open the system print dialog, pre-filled with these settings, instead of printing directly. */
  showSystemDialog?: boolean;
  /** Paper size in microns (1/1000 mm), as Chromium expects. */
  pageSize: { width: number; height: number };
}

/** An annotation reference as pdf.js reports it ("12R" is { num: 12, gen: 0 }). */
export interface PdfRef {
  num: number;
  gen: number;
}

export type CommentKind = "highlight" | "rectangle" | "freehand" | "reply";

/** A change to a document's comments; coordinates are PDF user space of the page. */
export type CommentEdit =
  | {
      op: "add";
      /** 1-based. */
      page: number;
      kind: CommentKind;
      contents: string;
      author: string;
      /** A PDF date string, e.g. "D:20261127120000+01'00'". */
      date: string;
      /** A unique name for the annotation (/NM). */
      id: string;
      /** RGB, 0..1. */
      color: [number, number, number];
      /** highlight: per line x1 y1 x2 y2 x3 y3 x4 y4 = top left, top right, bottom left, bottom right. */
      quads?: number[][];
      /** rectangle: the area; reply: the answered comment's rectangle. [x1, y1, x2, y2]. */
      rect?: number[];
      /** freehand: the outline, [x, y] per point. */
      path?: number[][];
      /** reply: the comment it answers. */
      inReplyTo?: PdfRef;
    }
  | { op: "delete"; page: number; refs: PdfRef[] };

export interface SavedFile {
  name: string;
  path: string;
  stamp?: string;
}

/**
 * Everything the app needs from the environment it runs in. The Tauri host
 * talks to the Rust backend; the web host uses plain browser APIs. Adding a new
 * host (e.g. a browser extension) means implementing this interface.
 */
export interface Host {
  readonly kind: "tauri" | "web";
  readonly isMac: boolean;
  /** Whether tabs can be moved into separate windows. */
  readonly supportsWindows: boolean;
  openFileDialog(): Promise<OpenedFile[]>;
  /** Printers the user can choose from; empty when the host can't list them. */
  getPrinters(): Promise<PrinterInfo[]>;
  /**
   * Print the current page contents. With `options` the job goes straight to the
   * printer with those settings; without, the platform print dialog is shown.
   */
  print(options?: PrintJobOptions): Promise<void>;
  setTitle(title: string): void;
  /** Files pushed by the environment: OS "Open with", command line, menus. */
  onFileOpened(callback: (file: OpenedFile) => void): Disposable;
  /** Commands triggered outside the page, e.g. the native application menu. */
  onCommand(callback: (commandId: string) => void): Disposable;
  /** Called once the app is ready to receive files and commands. */
  ready(): void;

  /** This window's id, used to address tabs across windows. */
  windowId(): Promise<number>;
  /** Open the tab in a new window (optionally at a screen position). */
  detachTab(payload: TabPayload, at?: ScreenPoint): Promise<void>;
  /** Ask another window to hand over one of its tabs; resolves to null if it's gone. */
  requestTab(sourceWindowId: number, tabId: string): Promise<TabPayload | null>;
  /** Another window asks for one of this window's tabs (which this window then closes). */
  onTabRequested(callback: (tabId: string) => Promise<TabPayload | null>): Disposable;
  /** A tab handed to this window, e.g. right after it was created by detachTab. */
  onTabAdopted(callback: (payload: TabPayload) => void): Disposable;
  closeWindow(): void;
  /** Chat with AI services about the open document; only the desktop app has it (the main process makes the requests). */
  readonly ai?: AiBridge;
  /** Open a web or mail link in the user's browser / mail app. */
  openExternal?(url: string): Promise<void>;
  /** Whether this app is the OS's default PDF viewer; only the desktop app knows. */
  defaultViewerStatus?(): Promise<DefaultViewerStatus>;
  /** Make it the default (or open the OS page where the user can); resolves to the new status. */
  makeDefaultViewer?(): Promise<DefaultViewerStatus>;
  /** Applies comment edits to a PDF and resolves to the updated bytes; only the desktop app can. */
  annotate?(data: Uint8Array, edits: CommentEdit[]): Promise<Uint8Array>;
  /**
   * Overwrites a file this app opened (or saved) at `path`, unless it changed on disk since
   * `stamp` (the document's OpenedFile/SavedFile stamp). Resolves to the new stamp.
   */
  saveFile?(path: string, data: Uint8Array, stamp?: string): Promise<string | undefined>;
  /** Asks where to save, then saves; null if the user cancelled. */
  saveFileAs?(name: string, data: Uint8Array, path?: string): Promise<SavedFile | null>;
  /** Asked before the window closes; resolve false to keep it open. */
  onCloseRequested?(guard: () => Promise<boolean>): Disposable;
  /** The installed app's version, e.g. "1.1.0". */
  appVersion?(): Promise<string>;
  /** Finding and installing new versions; only the desktop app can. */
  readonly updates?: UpdateBridge;
}

/** A newer version of the app. */
export interface UpdateInfo {
  currentVersion: string;
  version: string;
  /** What's new, in a few lines. Comes from the network: only ever show it as text. */
  notes: string | null;
  /** The release's web page. */
  releaseUrl: string;
}

/** How far an update the user started (in any window) has come. */
export type UpdateProgress =
  | { phase: "idle" }
  | { phase: "downloading"; downloaded: number; total: number | null }
  /** Windows are asking to save changes. */
  | { phase: "preparing" }
  | { phase: "installing" };

export type UpdateCheck =
  | { status: "available"; update: UpdateInfo }
  | { status: "current"; currentVersion: string }
  /** This copy can't update itself; `reason` says why. */
  | { status: "unavailable"; currentVersion: string; reason: string };

/**
 * Whether a window is ready for the app to exit. `paths`: the files open in it, to open again
 * after the restart; `reason` (for the user) is null when they canceled.
 */
export type PrepareAnswer = { ready: true; paths: string[] } | { ready: false; reason: string | null };

/** A request to get a window ready for an update. */
export interface PrepareRequest {
  /** Aborted when the update was called off: stop, and close any question that is still open. */
  readonly signal: AbortSignal;
  /**
   * Call at once, and again with true before asking the user something. Resolves to whether
   * the update still waits for this window (it may have been called off while the window was busy).
   */
  started(unsaved: boolean): Promise<boolean>;
}

export interface UpdateBridge {
  /** What is known so far, for a window that opens later. */
  status(): Promise<{ update: UpdateInfo | null; progress: UpdateProgress }>;
  /** Checks at most once per launch, whichever window asks first; the result comes through onFound. */
  checkAtStartup(): Promise<void>;
  /** Checks now. */
  check(): Promise<UpdateCheck>;
  /**
   * Downloads, verifies and installs `version` (the one last found), after every window
   * agreed. The app restarts; this resolves only if it was called off, and rejects if it failed.
   */
  install(version: string): Promise<{ reason: string | null }>;
  /** Stops the download. */
  cancel(): void;
  /** A check in any window finished: the newer version, or null if there is none. */
  onFound(callback: (update: UpdateInfo | null) => void): Disposable;
  onProgress(callback: (progress: UpdateProgress) => void): Disposable;
  /**
   * Asked before the app exits to install an update. The window saves what it must and stays
   * frozen once it answered "ready", until onRelease. Resolve to null once the request is dead.
   */
  onPrepare(handler: (request: PrepareRequest) => Promise<PrepareAnswer | null>): Disposable;
  /** The update was called off or failed (also when this window only finds out later): carry on as before. */
  onRelease(callback: () => void): Disposable;
  /** Resolves once files and tabs on their way into this window have been handed to its callbacks. */
  arrivals(): Promise<void>;
}

export interface DefaultViewerStatus {
  /** null when the platform can't tell. */
  isDefault: boolean | null;
  /** Whether makeDefaultViewer can do anything here (e.g. false for an uninstalled dev build). */
  canChange: boolean;
  /** What makeDefaultViewer does, worded for the UI, e.g. "Opens Windows Settings". */
  how: string;
}
