import { toDisposable, type Disposable } from "./disposable";

type Listener<T> = (payload: T) => void;

/** A small strongly-typed event emitter. `Events` maps event names to payload types. */
export class EventBus<Events extends object> {
  private listeners = new Map<keyof Events, Set<Listener<never>>>();

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): Disposable {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<never>);
    return toDisposable(() => set.delete(listener as Listener<never>));
  }

  once<K extends keyof Events>(event: K, listener: Listener<Events[K]>): Disposable {
    const subscription = this.on(event, (payload) => {
      subscription.dispose();
      listener(payload);
    });
    return subscription;
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        (listener as Listener<Events[K]>)(payload);
      } catch (error) {
        console.error(`Error in "${String(event)}" listener`, error);
      }
    }
  }
}
