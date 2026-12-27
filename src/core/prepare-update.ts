import type { PrepareAnswer } from "../host/types";

export interface PrepareSteps {
  /** Stops all input to the window, so nothing can change after the questions below. */
  freeze(): void;
  /** Takes input again. */
  release(): void;
  /** Resolves once edits, saves and tab moves under way have finished. */
  settled(): Promise<void>;
  /** What only the user can finish (an open dialog, a draft), worded for them; null if nothing. */
  unfinished(): string | null;
  hasUnsavedChanges(): boolean;
  /** The question asked before a window closes: Save / Don't Save / Cancel. */
  confirmClose(): Promise<boolean>;
  /** Tells the backend the window is on it; `unsaved` when it is about to ask the user. */
  started(unsaved: boolean): void;
}

const POLL_MS = 50;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Gets a window ready for the app to exit without the usual close events, to install an
 * update. When it answers "ready" it stays frozen, until the app exits or the backend calls
 * the update off; otherwise it is as it was before.
 */
export async function prepareForUpdate(steps: PrepareSteps, timeoutMs = 30_000): Promise<PrepareAnswer> {
  const decline = (reason: string | null): PrepareAnswer => {
    steps.release();
    return { ready: false, reason };
  };
  try {
    steps.freeze();
    steps.started(false);
    // Work can end up waiting for the user (a password, a comment to write again), who can't
    // answer now: look for that all along instead of only waiting.
    const until = Date.now() + timeoutMs;
    let settled = false;
    while (!settled) {
      const reason = steps.unfinished();
      if (reason) return decline(reason);
      if (Date.now() > until) return decline("Simpler PDF is still busy with a document. Try again when it’s done.");
      settled = await Promise.race([steps.settled().then(() => true), wait(POLL_MS).then(() => false)]);
    }
    // Whatever the finished work leads to (such as a dialog) comes a moment later.
    await wait(0);
    const reason = steps.unfinished();
    if (reason) return decline(reason);
    if (steps.hasUnsavedChanges()) steps.started(true);
    if (!(await steps.confirmClose())) return decline(null);
    return { ready: true };
  } catch (error) {
    console.error("Could not prepare for the update", error);
    return decline("One of Simpler PDF’s windows couldn’t get ready for it.");
  }
}
