import { toDisposable, type Disposable } from "./disposable";

/**
 * What a window has under way, so that nothing is cut short when an update restarts the
 * app: operations that finish by themselves, and drafts only the user can finish.
 */
export class PendingWork {
  private readonly running = new Map<Promise<unknown>, string>();
  private readonly drafts = new Set<() => string | null>();

  /**
   * Counts `work` as under way until it settles; returns it unchanged. `doing` completes
   * "Simpler PDF is still …", for when it takes too long to wait for.
   */
  track<T>(work: Promise<T>, doing = "busy with a document"): Promise<T> {
    this.running.set(work, doing);
    const done = () => this.running.delete(work);
    work.then(done, done);
    return work;
  }

  /** Resolves once nothing is under way, including work that other work started. */
  async settled(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running.keys()]);
  }

  /** What is under way (the `doing` of the oldest work), or null. */
  busy(): string | null {
    return this.running.values().next().value ?? null;
  }

  /** `check` returns what to tell the user while there is a draft (e.g. a half-written reply), else null. */
  addDraftCheck(check: () => string | null): Disposable {
    this.drafts.add(check);
    return toDisposable(() => this.drafts.delete(check));
  }

  draft(): string | null {
    for (const check of this.drafts) {
      const message = check();
      if (message) return message;
    }
    return null;
  }
}
