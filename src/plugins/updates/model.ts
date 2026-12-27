import type { UpdateBridge, UpdateInfo, UpdateProgress } from "../../host";
import { notesSince } from "./notes";

export const RELEASES_URL = "https://github.com/bmanc2000/simpler-pdf/releases";

/** localStorage key; "0" turns the check at startup off. */
export const CHECK_AT_STARTUP_KEY = "simpler-pdf.updates.checkAtStartup";

/** What the update dialog is about; null while it is closed. */
export type DialogState =
  | { kind: "checking" }
  | { kind: "current"; version: string }
  | { kind: "unavailable"; version: string; reason: string }
  | { kind: "checkFailed"; message: string }
  /** `error`: the last attempt to install it failed; `notice`: it was called off. */
  | { kind: "available"; update: UpdateInfo; error?: string; notice?: string };

export type ActionId = "install" | "cancel" | "close" | "releases";

/** Everything the dialog shows, as data. */
export interface DialogView {
  title: string;
  message?: string;
  versions?: { current: string; next: string };
  /** Release notes as received: text from the network. */
  notes?: string | null;
  notice?: string;
  error?: string;
  /** `fraction` is null when the size isn't known. */
  progress?: { fraction: number | null; label: string };
  actions: { id: ActionId; label: string; primary?: boolean }[];
  /** The full release's page. */
  releaseUrl?: string;
  showStartupSetting: boolean;
  /** Whether Escape closes it. */
  closable: boolean;
}

const close = (label = "Close") => ({ id: "close" as const, label });
const releases = (primary = false) => ({ id: "releases" as const, label: "Open Releases Page", primary });

export function dialogView(state: DialogState, progress: UpdateProgress): DialogView {
  switch (state.kind) {
    case "checking":
      return { title: "Checking for updates…", actions: [close("Cancel")], showStartupSetting: false, closable: true };
    case "current":
      return {
        title: "Simpler PDF is up to date",
        message: `Version ${state.version} is the latest version.`,
        actions: [{ ...close(), primary: true }],
        showStartupSetting: true,
        closable: true,
      };
    case "unavailable":
      return { title: `Simpler PDF ${state.version}`, message: state.reason, actions: [close(), releases(true)], showStartupSetting: false, closable: true };
    case "checkFailed":
      return { title: "Couldn’t check for updates", error: state.message, actions: [close(), releases(true)], showStartupSetting: true, closable: true };
    case "available": {
      const { update, error, notice } = state;
      const versions = { current: update.currentVersion, next: update.version };
      if (progress.phase !== "idle") {
        return {
          title: `Updating to Simpler PDF ${update.version}`,
          versions,
          progress: describeProgress(progress),
          actions: progress.phase === "downloading" ? [{ id: "cancel", label: "Cancel" }] : [],
          showStartupSetting: false,
          closable: false,
        };
      }
      return {
        title: `Simpler PDF ${update.version} is available`,
        versions,
        notes: update.notes && notesSince(update.notes, update.currentVersion),
        notice,
        error,
        actions: [close("Later"), ...(error ? [releases()] : []), { id: "install", label: error ? "Try Again" : "Update and Restart", primary: true }],
        releaseUrl: update.releaseUrl,
        showStartupSetting: true,
        closable: true,
      };
    }
  }
}

function describeProgress(progress: Exclude<UpdateProgress, { phase: "idle" }>): { fraction: number | null; label: string } {
  switch (progress.phase) {
    case "downloading": {
      const { downloaded, total } = progress;
      const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1);
      return total
        ? { fraction: Math.min(1, downloaded / total), label: `Downloading: ${megabytes(downloaded)} of ${megabytes(total)} MB` }
        : { fraction: null, label: `Downloading: ${megabytes(downloaded)} MB` };
    }
    case "preparing":
      return { fraction: 1, label: "Downloaded. Checking for unsaved changes…" };
    case "installing":
      return { fraction: 1, label: "Installing. Simpler PDF restarts by itself." };
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One window's view of updates: what is available, and what its dialog shows. No DOM here. */
export class UpdateController {
  /** The newer version, if one was found; the toolbar shows it. */
  update: UpdateInfo | null = null;
  progress: UpdateProgress = { phase: "idle" };
  dialog: DialogState | null = null;

  constructor(
    private readonly bridge: UpdateBridge,
    private readonly changed: () => void,
  ) {}

  /** What other windows already know. */
  async load(): Promise<void> {
    const status = await this.bridge.status();
    this.update ??= status.update;
    this.progress = status.progress;
    this.changed();
  }

  onFound(update: UpdateInfo | null): void {
    this.update = update;
    this.changed();
  }

  onProgress(progress: UpdateProgress): void {
    this.progress = progress;
    this.changed();
  }

  /** The check nobody asked for: a failure (offline, no update information) isn't worth mentioning. */
  async checkAtStartup(): Promise<void> {
    try {
      await this.bridge.checkAtStartup();
    } catch (error) {
      console.debug("Update check at startup failed:", messageOf(error));
    }
  }

  /** The toolbar's button: what was found. */
  show(): void {
    if (this.update) this.open({ kind: "available", update: this.update });
  }

  /** Help > Check for Updates: checks again, and reports whatever comes out. */
  async check(): Promise<void> {
    // An update on its way is what the user wants to see then.
    if (this.progress.phase !== "idle") return this.show();
    const checking = this.open({ kind: "checking" });
    let result: DialogState;
    try {
      const check = await this.bridge.check();
      result =
        check.status === "available"
          ? { kind: "available", update: check.update }
          : check.status === "current"
            ? { kind: "current", version: check.currentVersion }
            : { kind: "unavailable", version: check.currentVersion, reason: check.reason };
    } catch (error) {
      result = { kind: "checkFailed", message: messageOf(error) };
    }
    // Closed in the meantime.
    if (this.dialog === checking) this.open(result);
  }

  /** The user's click on "Update and Restart": the only thing that ever installs anything. */
  async install(): Promise<void> {
    if (this.dialog?.kind !== "available" || this.progress.phase !== "idle") return;
    const { update } = this.dialog;
    this.open({ kind: "available", update });
    this.onProgress({ phase: "downloading", downloaded: 0, total: null });
    let outcome: { error?: string; notice?: string };
    try {
      const { reason } = await this.bridge.install(update.version);
      outcome = { notice: `The update wasn’t installed. ${reason ?? "Nothing was changed."}` };
    } catch (error) {
      outcome = { error: messageOf(error) };
    }
    this.progress = { phase: "idle" };
    this.open({ kind: "available", update, ...outcome });
  }

  cancel(): void {
    this.bridge.cancel();
  }

  close(): void {
    this.dialog = null;
    this.changed();
  }

  private open(state: DialogState): DialogState {
    this.dialog = state;
    this.changed();
    return state;
  }
}
