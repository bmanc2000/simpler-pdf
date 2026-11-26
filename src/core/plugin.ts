import type { CommandRegistry } from "./commands";
import { DisposableStore, type Disposable } from "./disposable";
import type { EventBus } from "./event-bus";
import type { Host } from "../host/types";
import type { Overlays } from "../ui/overlays";
import type { Sidebar } from "../ui/sidebar";
import type { Toolbar } from "../ui/toolbar";
import type { DocumentViewer, ViewerEvents } from "../viewer/document-viewer";
import type { ActiveViewer } from "../workspace/active-viewer";
import type { Workspace } from "../workspace/workspace";

/**
 * Events available to plugins. Viewer events (document:*, page:changed,
 * zoom:changed) are forwarded from the active tab only.
 */
export interface AppEvents extends ViewerEvents {
  "sidebar:toggled": { open: boolean };
  /** The active tab changed: refresh anything derived from the current document. */
  "viewer:changed": { viewer: DocumentViewer | null };
}

/** The API surface a plugin receives on activation. */
export interface PluginContext {
  readonly host: Host;
  /** The active tab's viewer (a stable facade; `viewer.current` is the underlying DocumentViewer). */
  readonly viewer: ActiveViewer;
  /** All tabs and side-by-side groups in this window. */
  readonly workspace: Workspace;
  readonly commands: CommandRegistry;
  readonly events: EventBus<AppEvents>;
  readonly toolbar: Toolbar;
  readonly sidebar: Sidebar;
  readonly overlays: Overlays;
  /**
   * Anything added here is disposed automatically when the plugin is deactivated.
   * `register*`/`add*` calls return disposables meant to go straight in here.
   */
  readonly subscriptions: DisposableStore;
}

export interface Plugin {
  /** Unique, stable identifier, e.g. "simple-pdf.outline" or "acme.redaction". */
  id: string;
  name?: string;
  /** Plugins that must be activated first. */
  dependsOn?: string[];
  activate(context: PluginContext): void | Promise<void>;
  /** Optional extra cleanup; subscriptions are disposed automatically. */
  deactivate?(): void | Promise<void>;
}

type ContextFactory = (plugin: Plugin, subscriptions: DisposableStore) => PluginContext;

interface PluginState {
  plugin: Plugin;
  active: boolean;
  subscriptions?: DisposableStore;
}

export class PluginManager implements Disposable {
  private readonly plugins = new Map<string, PluginState>();

  constructor(private readonly createContext: ContextFactory) {}

  register(plugin: Plugin): void {
    if (this.plugins.has(plugin.id)) throw new Error(`Plugin "${plugin.id}" is already registered`);
    this.plugins.set(plugin.id, { plugin, active: false });
  }

  isActive(id: string): boolean {
    return this.plugins.get(id)?.active ?? false;
  }

  list(): Plugin[] {
    return [...this.plugins.values()].map((state) => state.plugin);
  }

  /** Activates every registered plugin, dependencies first. A failing plugin doesn't stop the others. */
  async activateAll(): Promise<void> {
    for (const id of this.plugins.keys()) {
      try {
        await this.activate(id);
      } catch (error) {
        console.error(`Failed to activate plugin "${id}"`, error);
      }
    }
  }

  async activate(id: string, chain: string[] = []): Promise<void> {
    const state = this.plugins.get(id);
    if (!state) throw new Error(`Unknown plugin "${id}"`);
    if (state.active) return;
    if (chain.includes(id)) throw new Error(`Circular plugin dependency: ${[...chain, id].join(" -> ")}`);
    for (const dependency of state.plugin.dependsOn ?? []) {
      await this.activate(dependency, [...chain, id]);
    }
    const subscriptions = new DisposableStore();
    try {
      await state.plugin.activate(this.createContext(state.plugin, subscriptions));
    } catch (error) {
      subscriptions.dispose();
      throw error;
    }
    state.subscriptions = subscriptions;
    state.active = true;
  }

  async deactivate(id: string): Promise<void> {
    const state = this.plugins.get(id);
    if (!state?.active) return;
    // Dependents go first so nothing is left pointing at a dead plugin.
    for (const other of this.plugins.values()) {
      if (other.active && other.plugin.dependsOn?.includes(id)) await this.deactivate(other.plugin.id);
    }
    state.active = false;
    try {
      await state.plugin.deactivate?.();
    } finally {
      state.subscriptions?.dispose();
      state.subscriptions = undefined;
    }
  }

  dispose(): void {
    for (const id of [...this.plugins.keys()].reverse()) void this.deactivate(id);
  }
}
