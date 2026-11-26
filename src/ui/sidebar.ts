import { DisposableStore, toDisposable, type Disposable } from "../core/disposable";
import { EventBus } from "../core/event-bus";
import { h, svg } from "./dom";
import { icons, type IconName } from "./icons";

export interface SidebarPanel {
  id: string;
  title: string;
  icon: IconName | string;
  /** Lower numbers come first. Built-ins use multiples of 10. */
  order?: number;
  /**
   * Builds the panel's content. Called lazily the first time the panel is shown,
   * so expensive work (thumbnails, scanning annotations) costs nothing until needed.
   */
  render(container: HTMLElement): void | Disposable;
  onShow?(): void;
  onHide?(): void;
}

export interface SidebarEvents {
  toggled: { open: boolean };
  "panel:changed": { id: string | null };
}

interface PanelEntry {
  panel: SidebarPanel;
  order: number;
  tab: HTMLButtonElement;
  body: HTMLElement;
  rendered: boolean;
  disposables: DisposableStore;
}

const MIN_WIDTH = 180;
const MAX_WIDTH = 600;

/** The left navigation pane. Collapsed by default; hosts panels contributed by plugins. */
export class Sidebar {
  readonly events = new EventBus<SidebarEvents>();
  private readonly panels = new Map<string, PanelEntry>();
  private readonly tabs: HTMLElement;
  private readonly title: HTMLElement;
  private readonly content: HTMLElement;
  private activeId: string | null = null;
  private opened = false;

  constructor(readonly element: HTMLElement) {
    this.tabs = h("div", { class: "sidebar-tabs", role: "tablist", "aria-orientation": "horizontal" });
    this.title = h("div", { class: "sidebar-title" });
    this.content = h("div", { class: "sidebar-content" });
    const resizer = h("div", { class: "sidebar-resizer", role: "separator", "aria-orientation": "vertical", title: "Drag to resize" });
    element.append(this.tabs, this.title, this.content, resizer);
    element.setAttribute("aria-hidden", "true");
    element.inert = true;
    this.enableResize(resizer);
  }

  get isOpen(): boolean {
    return this.opened;
  }

  get activePanel(): string | null {
    return this.activeId;
  }

  addPanel(panel: SidebarPanel): Disposable {
    if (this.panels.has(panel.id)) throw new Error(`Sidebar panel "${panel.id}" already exists`);
    const markup = panel.icon in icons ? icons[panel.icon as IconName] : panel.icon;
    const tab = h("button", { type: "button", class: "sidebar-tab", role: "tab", title: panel.title, "aria-label": panel.title, "data-panel": panel.id });
    tab.append(svg(markup));
    tab.addEventListener("click", () => this.show(panel.id));
    const body = h("div", { class: "sidebar-panel", role: "tabpanel", "data-panel": panel.id, hidden: true });
    const entry: PanelEntry = { panel, order: panel.order ?? 100, tab, body, rendered: false, disposables: new DisposableStore() };
    this.panels.set(panel.id, entry);
    this.content.append(body);
    this.layoutTabs();
    if (this.opened && !this.activeId) this.show(panel.id);

    return toDisposable(() => {
      entry.disposables.dispose();
      tab.remove();
      body.remove();
      this.panels.delete(panel.id);
      if (this.activeId === panel.id) {
        this.activeId = null;
        const next = this.sortedPanels()[0];
        if (next && this.opened) this.show(next.panel.id);
        else this.close();
      }
    });
  }

  /** Opens the sidebar on the given panel (or the last/first one). */
  open(panelId?: string): void {
    const id = panelId ?? this.activeId ?? this.sortedPanels()[0]?.panel.id;
    if (!this.opened) {
      this.opened = true;
      this.element.classList.add("open");
      this.element.removeAttribute("aria-hidden");
      this.element.inert = false;
      this.events.emit("toggled", { open: true });
    }
    if (id) this.show(id);
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.element.classList.remove("open");
    this.element.setAttribute("aria-hidden", "true");
    this.element.inert = true;
    if (this.activeId) this.panels.get(this.activeId)?.panel.onHide?.();
    this.events.emit("toggled", { open: false });
  }

  toggle(panelId?: string): void {
    if (this.opened && (!panelId || panelId === this.activeId)) this.close();
    else this.open(panelId);
  }

  private show(id: string): void {
    const entry = this.panels.get(id);
    if (!entry) return;
    if (!this.opened) {
      this.open(id);
      return;
    }
    if (this.activeId && this.activeId !== id) {
      const previous = this.panels.get(this.activeId);
      if (previous) {
        previous.body.hidden = true;
        previous.tab.classList.remove("active");
        previous.tab.setAttribute("aria-selected", "false");
        previous.panel.onHide?.();
      }
    }
    const changed = this.activeId !== id;
    this.activeId = id;
    entry.body.hidden = false;
    entry.tab.classList.add("active");
    entry.tab.setAttribute("aria-selected", "true");
    this.title.textContent = entry.panel.title;
    if (!entry.rendered) {
      entry.rendered = true;
      const result = entry.panel.render(entry.body);
      if (result) entry.disposables.add(result);
    }
    entry.panel.onShow?.();
    if (changed) this.events.emit("panel:changed", { id });
  }

  private sortedPanels(): PanelEntry[] {
    return [...this.panels.values()].sort((a, b) => a.order - b.order);
  }

  private layoutTabs(): void {
    this.tabs.replaceChildren(...this.sortedPanels().map((entry) => entry.tab));
  }

  private enableResize(handle: HTMLElement): void {
    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const startX = event.clientX;
      const startWidth = this.element.getBoundingClientRect().width;
      const move = (e: PointerEvent) => {
        const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + e.clientX - startX));
        this.element.style.setProperty("--sidebar-width", `${width}px`);
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        this.element.classList.remove("sidebar-resizing");
      };
      this.element.classList.add("sidebar-resizing");
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    });
  }
}
