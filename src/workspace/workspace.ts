import { EventBus } from "../core/event-bus";
import { PendingWork } from "../core/pending-work";
import type { ScreenPoint, TabPayload } from "../host/types";
import { h, svg } from "../ui/dom";
import { icons } from "../ui/icons";
import { DocumentViewer, type DocumentSource, type PasswordPrompt, type ZoomValue } from "../viewer/document-viewer";

/** MIME type carried by tab drags, so other windows of the app can accept them. */
export const TAB_DRAG_TYPE = "application/x-simple-pdf-tab";

export interface TabDragData {
  windowId: number;
  tabId: string;
}

/** Where a dragged tab was dropped inside a group: its tab strip, or a zone of its body. */
export type DropTarget = { group: Group; index: number; split?: "left" | "right" };

export interface WorkspaceEvents {
  /** The tab shown in the focused group changed (null when no tabs are open). */
  "active:changed": { tab: Tab | null };
  /** Tabs were opened, closed or moved. */
  "tabs:changed": Record<string, never>;
  /** A tab from another window was dropped here; the app fetches it from that window. */
  "tab:foreign-drop": { data: TabDragData; target: DropTarget };
  /** A tab was dragged out of the window and dropped outside any app window. */
  "tab:dragged-out": { tab: Tab; at: ScreenPoint };
  /** A tab asked for its context menu. */
  "tab:context-menu": { tab: Tab; x: number; y: number };
}

export interface OpenOptions {
  group?: Group;
  /** Position in the group's tab strip; defaults to right after the active tab. */
  index?: number;
  page?: number;
  zoom?: ZoomValue;
  /** The bytes hold unsaved changes (a tab moved from another window). */
  modified?: boolean;
}

let nextId = 1;

/** One open document: its viewer, the DOM it renders into, and its tab-strip button. */
export class Tab {
  readonly id = `tab-${nextId++}`;
  readonly viewer: DocumentViewer;
  readonly element: HTMLDivElement;
  readonly button: HTMLDivElement;
  name: string;
  path?: string;

  constructor(
    public group: Group,
    source: DocumentSource,
    promptPassword: PasswordPrompt,
  ) {
    this.name = source.name;
    this.path = source.path;
    this.element = h("div", { class: "viewer-container", tabindex: 0, "data-tab": this.id }, h("div", { class: "pdfViewer" }));
    this.element.hidden = true;
    this.viewer = new DocumentViewer(this.element, promptPassword);

    const close = h("button", { type: "button", class: "tab-close", title: "Close", "aria-label": `Close ${source.name}`, tabindex: -1 });
    close.append(svg(icons.close));
    this.button = h(
      "div",
      { class: "tab", role: "tab", draggable: "true", title: source.path ?? source.name, "data-tab": this.id, "aria-selected": "false" },
      h("span", { class: "tab-label" }, source.name),
      close,
    );
  }

  get title(): string {
    return this.viewer.document?.title ?? this.name;
  }

  /** After Save As: the tab's document now lives at another path. */
  setFile(name: string, path: string, stamp?: string): void {
    this.name = name;
    this.path = path;
    this.viewer.setFile(name, path, stamp);
    this.button.title = path;
    this.button.querySelector(".tab-label")!.textContent = name;
  }
}

/** A column of the workspace: a tab strip plus the area showing its active tab. */
export class Group {
  readonly id = `group-${nextId++}`;
  readonly element: HTMLElement;
  readonly strip: HTMLElement;
  readonly body: HTMLElement;
  /** Floating UI (e.g. the find bar) for this group. */
  readonly overlay: HTMLElement;
  readonly dropZone: HTMLElement;
  tabs: Tab[] = [];
  active: Tab | null = null;
  /** Relative width when groups are side by side. */
  weight = 1;

  constructor() {
    this.strip = h("div", { class: "tab-strip", role: "tablist" });
    this.dropZone = h("div", { class: "drop-zone", hidden: true });
    this.overlay = h("div", { class: "viewer-overlay" });
    this.body = h("div", { class: "group-body" }, this.overlay, this.dropZone);
    this.element = h("section", { class: "group", "data-group": this.id }, this.strip, this.body);
  }
}

/**
 * The document area of a window: one or more side-by-side groups of tabs.
 * Owns tab lifecycle, focus and drag-and-drop; knows nothing about plugins.
 */
export class Workspace {
  readonly events = new EventBus<WorkspaceEvents>();
  readonly groups: Group[] = [];
  /** Changes to documents under way in this window; an update waits for them before restarting the app. */
  readonly pendingWork = new PendingWork();
  /** Set once the host reports it; tags tab drags so other windows can claim them. */
  windowId = 0;
  private focused: Group;
  private draggedTab: Tab | null = null;
  /** Asked before the user closes tabs (e.g. to save changes); resolve false to keep them. */
  closeGuard: ((tabs: Tab[]) => Promise<boolean>) | null = null;

  constructor(
    readonly element: HTMLElement,
    private readonly promptPassword: PasswordPrompt,
  ) {
    this.focused = this.addGroup(0);
  }

  get activeGroup(): Group {
    return this.focused;
  }

  get activeTab(): Tab | null {
    return this.focused.active;
  }

  get tabs(): Tab[] {
    return this.groups.flatMap((group) => group.tabs);
  }

  findTab(predicate: (tab: Tab) => boolean): Tab | undefined {
    return this.tabs.find(predicate);
  }

  /** The tab whose viewer contains `element`, e.g. the target of a wheel event. */
  tabFromElement(element: EventTarget | null): Tab | undefined {
    if (!(element instanceof Element)) return undefined;
    const id = element.closest<HTMLElement>(".viewer-container[data-tab]")?.dataset.tab;
    return id ? this.findTab((tab) => tab.id === id) : undefined;
  }

  /** Opens a document in a new tab and activates it. Rejects (and removes the tab) if loading fails or is cancelled. */
  async open(source: DocumentSource, options: OpenOptions = {}): Promise<Tab> {
    const group = options.group ?? this.focused;
    const tab = new Tab(group, source, this.promptPassword);
    const index = options.index ?? (group.active ? group.tabs.indexOf(group.active) + 1 : group.tabs.length);
    this.insert(tab, group, index);
    this.wireTab(tab);
    this.activate(tab);
    this.events.emit("tabs:changed", {});
    try {
      await tab.viewer.open(source, { page: options.page, zoom: options.zoom, modified: options.modified });
      this.updateLabel(tab);
      return tab;
    } catch (error) {
      this.close(tab);
      throw error;
    }
  }

  activate(tab: Tab): void {
    const group = tab.group;
    if (group.active && group.active !== tab) {
      group.active.element.hidden = true;
      group.active.button.classList.remove("active");
      group.active.button.setAttribute("aria-selected", "false");
    }
    group.active = tab;
    tab.element.hidden = false;
    tab.button.classList.add("active");
    tab.button.setAttribute("aria-selected", "true");
    tab.button.scrollIntoView({ block: "nearest", inline: "nearest" });
    this.focusGroup(group, true);
  }

  close(tab: Tab): void {
    const group = tab.group;
    const index = group.tabs.indexOf(tab);
    if (index === -1) return;
    group.tabs.splice(index, 1);
    tab.button.remove();
    tab.element.remove();
    tab.viewer.dispose();
    if (group.active === tab) {
      group.active = null;
      const next = group.tabs[Math.min(index, group.tabs.length - 1)];
      if (next) this.activate(next);
    }
    this.removeGroupIfEmpty(group);
    this.emitActive();
    this.events.emit("tabs:changed", {});
  }

  /** Closes tabs the way the user does: the close guard may keep them open. Resolves to whether they closed. */
  async requestClose(...tabs: Tab[]): Promise<boolean> {
    if (!tabs.length) return true;
    if (this.closeGuard && !(await this.closeGuard(tabs))) return false;
    for (const tab of tabs) this.close(tab);
    return true;
  }

  /** Moves a tab to another position or group; the live viewer moves with it (no reload). */
  move(tab: Tab, target: Group, index: number): void {
    const source = tab.group;
    const oldIndex = source.tabs.indexOf(tab);
    if (source === target && (index === oldIndex || index === oldIndex + 1)) {
      this.activate(tab);
      return;
    }
    source.tabs.splice(oldIndex, 1);
    if (source === target && index > oldIndex) index--;
    if (source.active === tab) {
      source.active = null;
      const next = source.tabs[Math.min(oldIndex, source.tabs.length - 1)];
      if (next) this.activate(next);
    }
    tab.group = target;
    tab.element.hidden = true;
    tab.button.classList.remove("active");
    this.insert(tab, target, index);
    this.activate(tab);
    this.removeGroupIfEmpty(source);
    this.events.emit("tabs:changed", {});
  }

  /** Moves a tab into a new group beside its current one (or beside `beside`). */
  split(tab: Tab, side: "left" | "right" = "right", beside: Group = tab.group): Group {
    const position = this.groups.indexOf(beside) + (side === "right" ? 1 : 0);
    const group = this.addGroup(position);
    this.move(tab, group, 0);
    return group;
  }

  /** Moves every tab into the first group. */
  joinGroups(): void {
    const [first, ...rest] = this.groups;
    for (const group of rest) for (const tab of [...group.tabs]) this.move(tab, first, first.tabs.length);
  }

  /** Everything needed to reopen the tab elsewhere, including filled-in form fields. */
  async snapshot(tab: Tab): Promise<TabPayload> {
    const doc = tab.viewer.document;
    if (!doc) throw new Error("The document is still loading");
    const edited = doc.pdf.annotationStorage.size > 0;
    const data = edited ? await doc.pdf.saveDocument() : doc.data;
    return { name: doc.name, path: doc.path, data, password: doc.password, page: tab.viewer.currentPage, zoom: tab.viewer.zoom, modified: tab.viewer.modified, stamp: doc.stamp };
  }

  /** Creates a group at `index` and lays the groups out again. */
  addGroup(index: number): Group {
    const group = new Group();
    this.groups.splice(index, 0, group);
    this.wireGroup(group);
    this.layout();
    return group;
  }

  private insert(tab: Tab, group: Group, index: number): void {
    const clamped = Math.max(0, Math.min(index, group.tabs.length));
    group.tabs.splice(clamped, 0, tab);
    group.strip.insertBefore(tab.button, group.strip.children[clamped] ?? null);
    group.body.insertBefore(tab.element, group.overlay);
  }

  private removeGroupIfEmpty(group: Group): void {
    if (group.tabs.length || this.groups.length === 1) return;
    const index = this.groups.indexOf(group);
    this.groups.splice(index, 1);
    group.element.remove();
    if (this.focused === group) this.focusGroup(this.groups[Math.max(0, index - 1)], false);
    this.layout();
  }

  private focusGroup(group: Group, force: boolean): void {
    const changed = this.focused !== group;
    for (const g of this.groups) g.element.classList.toggle("group-focused", g === group && this.groups.length > 1);
    this.focused = group;
    if (changed || force) this.emitActive();
  }

  private lastActive: Tab | null = null;
  private emitActive(): void {
    const tab = this.focused.active;
    if (tab === this.lastActive) return;
    this.lastActive = tab;
    this.events.emit("active:changed", { tab });
  }

  private updateLabel(tab: Tab): void {
    const doc = tab.viewer.document;
    if (doc?.title && doc.title !== tab.name) tab.button.title = `${doc.title}\n${tab.path ?? tab.name}`;
  }

  /** Re-renders the column order with drag handles between groups. */
  private layout(): void {
    const children: HTMLElement[] = [];
    this.groups.forEach((group, i) => {
      if (i > 0) children.push(this.createResizer(this.groups[i - 1], group));
      group.element.style.flex = `${group.weight} 1 0`;
      children.push(group.element);
    });
    this.element.replaceChildren(...children);
    for (const g of this.groups) g.element.classList.toggle("group-focused", g === this.focused && this.groups.length > 1);
  }

  private createResizer(left: Group, right: Group): HTMLElement {
    const handle = h("div", { class: "group-resizer", role: "separator", "aria-orientation": "vertical" });
    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const total = left.weight + right.weight;
      const leftRect = left.element.getBoundingClientRect();
      const width = leftRect.width + right.element.getBoundingClientRect().width;
      const move = (e: PointerEvent) => {
        const fraction = Math.min(0.85, Math.max(0.15, (e.clientX - leftRect.left) / width));
        left.weight = total * fraction;
        right.weight = total - left.weight;
        left.element.style.flex = `${left.weight} 1 0`;
        right.element.style.flex = `${right.weight} 1 0`;
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    });
    return handle;
  }

  private wireTab(tab: Tab): void {
    const { button } = tab;
    tab.viewer.events.on("document:modified", ({ modified }) => button.classList.toggle("tab-modified", modified));
    button.addEventListener("mousedown", (event) => {
      if (event.button === 1) event.preventDefault(); // no autoscroll on middle click
    });
    button.addEventListener("click", (event) => {
      if ((event.target as Element).closest(".tab-close")) void this.requestClose(tab);
      else this.activate(tab);
    });
    button.addEventListener("auxclick", (event) => {
      if (event.button === 1) void this.requestClose(tab);
    });
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.activate(tab);
      this.events.emit("tab:context-menu", { tab, x: event.clientX, y: event.clientY });
    });
    button.addEventListener("dragstart", (event) => {
      if (!event.dataTransfer) return;
      this.draggedTab = tab;
      const data: TabDragData = { windowId: this.windowId, tabId: tab.id };
      event.dataTransfer.setData(TAB_DRAG_TYPE, JSON.stringify(data));
      event.dataTransfer.effectAllowed = "move";
      button.classList.add("tab-dragging");
    });
    button.addEventListener("dragend", (event) => {
      button.classList.remove("tab-dragging");
      this.draggedTab = null;
      this.clearDropFeedback();
      // Dropped where nothing accepted it: if that's outside the window, tear the tab off.
      if (event.dataTransfer?.dropEffect !== "none") return;
      const { screenX: x, screenY: y } = event;
      const outside = x < window.screenX || y < window.screenY || x > window.screenX + window.outerWidth || y > window.screenY + window.outerHeight;
      if (outside && (x !== 0 || y !== 0)) this.events.emit("tab:dragged-out", { tab, at: { x, y } });
    });
  }

  private wireGroup(group: Group): void {
    // Any interaction inside a group focuses it.
    group.element.addEventListener("pointerdown", () => {
      if (group.active) this.activate(group.active);
      else this.focusGroup(group, false);
    });

    const isTabDrag = (event: DragEvent) => !!event.dataTransfer?.types.includes(TAB_DRAG_TYPE);

    group.strip.addEventListener("dragover", (event) => {
      if (!isTabDrag(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "move";
      const index = this.stripIndex(group, event.clientX);
      this.clearDropFeedback();
      group.strip.classList.add("drop-target");
      const marker = group.tabs[index]?.button;
      if (marker) marker.classList.add("drop-before");
      else group.tabs.at(-1)?.button.classList.add("drop-after");
    });
    group.strip.addEventListener("dragleave", (event) => {
      if (!group.strip.contains(event.relatedTarget as Node)) this.clearDropFeedback();
    });
    group.strip.addEventListener("drop", (event) => {
      if (!isTabDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      this.handleDrop(event, { group, index: this.stripIndex(group, event.clientX) });
    });

    group.body.addEventListener("dragover", (event) => {
      if (!isTabDrag(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "move";
      const zone = this.bodyZone(group, event.clientX);
      this.clearDropFeedback();
      group.dropZone.hidden = false;
      group.dropZone.dataset.zone = zone;
    });
    group.body.addEventListener("dragleave", (event) => {
      if (!group.body.contains(event.relatedTarget as Node)) this.clearDropFeedback();
    });
    group.body.addEventListener("drop", (event) => {
      if (!isTabDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const zone = this.bodyZone(group, event.clientX);
      this.handleDrop(event, { group, index: group.tabs.length, split: zone === "center" ? undefined : zone });
    });
  }

  private handleDrop(event: DragEvent, target: DropTarget): void {
    this.clearDropFeedback();
    let data: TabDragData;
    try {
      data = JSON.parse(event.dataTransfer?.getData(TAB_DRAG_TYPE) || "");
    } catch {
      return;
    }
    if (data.windowId !== this.windowId) {
      this.events.emit("tab:foreign-drop", { data, target });
      return;
    }
    const tab = this.findTab((t) => t.id === data.tabId) ?? this.draggedTab;
    if (!tab) return;
    if (target.split) {
      // Splitting a group's only tab off itself would leave it empty: nothing to do.
      if (tab.group === target.group && target.group.tabs.length === 1) return;
      this.split(tab, target.split, target.group);
    } else {
      this.move(tab, target.group, target.index);
    }
  }

  private stripIndex(group: Group, clientX: number): number {
    const index = group.tabs.findIndex((tab) => {
      const rect = tab.button.getBoundingClientRect();
      return clientX < rect.left + rect.width / 2;
    });
    return index === -1 ? group.tabs.length : index;
  }

  private bodyZone(group: Group, clientX: number): "left" | "center" | "right" {
    const rect = group.body.getBoundingClientRect();
    const x = (clientX - rect.left) / rect.width;
    return x < 0.25 ? "left" : x > 0.75 ? "right" : "center";
  }

  private clearDropFeedback(): void {
    for (const group of this.groups) {
      group.dropZone.hidden = true;
      group.strip.classList.remove("drop-target");
      for (const tab of group.tabs) tab.button.classList.remove("drop-before", "drop-after");
    }
  }
}
