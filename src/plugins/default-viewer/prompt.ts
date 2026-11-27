import type { DefaultViewerStatus } from "../../host/types";

/** localStorage key for "Don't ask again". */
export const DONT_ASK_KEY = "simpler-pdf.defaultViewer.dontAsk";

export interface PromptConditions {
  /** The user chose "Don't ask again" earlier. */
  dontAsk: boolean;
  /** Only the launch's first window asks, so detached tabs don't ask again. */
  firstWindow: boolean;
}

/** Whether to show the "not your default PDF viewer" bar. */
export function shouldOffer(status: DefaultViewerStatus | null, { dontAsk, firstWindow }: PromptConditions): boolean {
  // Unknown (null) or unchangeable (e.g. a dev build that isn't installed) isn't worth nagging about.
  return !!status && status.isDefault === false && status.canChange && !dontAsk && firstWindow;
}

/** What to tell the user after asking to become the default. */
export function outcomeMessage(after: DefaultViewerStatus): { text: string; kind: "info" | "error" } {
  if (after.isDefault) return { text: "Simpler PDF is now your default PDF viewer.", kind: "info" };
  if (!after.canChange) return { text: after.how || "Simpler PDF can't be made the default viewer here.", kind: "error" };
  // Windows doesn't let apps set this themselves: Settings is open and the user finishes there.
  return { text: "In Settings, choose Simpler PDF as the default app for .pdf files.", kind: "info" };
}
