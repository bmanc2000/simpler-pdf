import type { PrepareAnswer, PrepareRequest } from "../host/types";

export interface PrepareSteps extends PrepareRequest {
  /** Stops all input to the window, so nothing can change after the questions below. */
  freeze(): void;
  /** Takes input again. */
  release(): void;
  /** Resolves once edits, saves and tab moves under way have finished. */
  settled(): Promise<void>;
  /** What is under way, as in "Simpler PDF is still …"; null if nothing. */
  busy(): string | null;
  /** What only the user can finish (an open dialog, a draft), worded for them; null if nothing. */
  unfinished(): string | null;
  hasUnsavedChanges(): boolean;
  /** The question asked before a window closes: Save / Don't Save / Cancel. Closes on `signal`. */
  confirmClose(): Promise<boolean>;
  /** The files open in the window. */
  paths(): string[];
}

const POLL_MS = 50;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Gets a window ready for the app to exit without the usual close events, to install an
 * update. When it answers "ready" it stays frozen, until the app exits or the backend calls
 * the update off; otherwise it is as it was before. Resolves to null when the update is
 * called off in the meantime; whoever noticed has released the window by then.
 */
export async function prepareForUpdate(steps: PrepareSteps, timeoutMs = 30_000): Promise<PrepareAnswer | null> {
  const { signal } = steps;
  const decline = (reason: string | null): PrepareAnswer => {
    steps.release();
    return { ready: false, reason };
  };
  try {
    steps.freeze();
    if (!(await steps.started(false))) return null;
    // Work can end up waiting for the user (a password, a comment to write again), who can't
    // answer now: look for that all along instead of only waiting.
    const until = Date.now() + timeoutMs;
    let settled = false;
    while (!settled) {
      if (signal.aborted) return null;
      const reason = steps.unfinished();
      if (reason) return decline(reason);
      if (Date.now() > until) return decline(`Simpler PDF is still ${steps.busy() ?? "opening a document"}. Try again when it’s done.`);
      settled = await Promise.race([steps.settled().then(() => true), wait(POLL_MS).then(() => false)]);
    }
    // Whatever the finished work leads to (such as a dialog) comes a moment later.
    await wait(0);
    const reason = steps.unfinished();
    if (reason) return decline(reason);
    if (steps.hasUnsavedChanges() && !(await steps.started(true))) return null;
    if (signal.aborted) return null;
    const agreed = await steps.confirmClose();
    if (signal.aborted) return null;
    return agreed ? { ready: true, paths: steps.paths() } : decline(null);
  } catch (error) {
    if (signal.aborted) return null;
    console.error("Could not prepare for the update", error);
    return decline("One of Simpler PDF’s windows couldn’t get ready for it.");
  }
}
