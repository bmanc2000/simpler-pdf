import { isTauri, TauriHost } from "./tauri";
import type { Host } from "./types";
import { WebHost } from "./web";

export function createHost(): Host {
  return isTauri() ? new TauriHost() : new WebHost();
}

export type { DefaultViewerStatus, Host, OpenedFile, PrinterInfo, PrintJobOptions, ScreenPoint, TabPayload, UpdateBridge, UpdateInfo, UpdateProgress } from "./types";
