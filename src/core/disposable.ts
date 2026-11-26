export interface Disposable {
  dispose(): void;
}

export function toDisposable(fn: () => void): Disposable {
  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      fn();
    },
  };
}

/** Collects disposables and releases them together, in reverse order. */
export class DisposableStore implements Disposable {
  private items: Disposable[] = [];

  add<T extends Disposable>(item: T): T {
    this.items.push(item);
    return item;
  }

  dispose(): void {
    const items = this.items.splice(0).reverse();
    for (const item of items) {
      try {
        item.dispose();
      } catch (error) {
        console.error("Error while disposing", error);
      }
    }
  }
}
