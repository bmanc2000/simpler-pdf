import { CommandRegistry, formatKeybinding, KeybindingService } from "./core/commands";
import { DisposableStore } from "./core/disposable";
import { EventBus } from "./core/event-bus";
import { PluginManager, type AppEvents, type Plugin, type PluginContext } from "./core/plugin";
import { prepareForUpdate } from "./core/prepare-update";
import { readyAfter } from "./core/startup";
import type { Host, OpenedFile, TabPayload, UpdateBridge } from "./host";
import { showAbout } from "./ui/about";
import { brandMark } from "./ui/brand";
import { WindowFreeze } from "./ui/freeze";
import { Overlays } from "./ui/overlays";
import { Sidebar } from "./ui/sidebar";
import { Toolbar } from "./ui/toolbar";
import { OpenCancelledError, type ViewerEvents, type ZoomValue } from "./viewer/document-viewer";
import { ActiveViewer } from "./workspace/active-viewer";
import { Workspace, type DropTarget, type Tab } from "./workspace/workspace";

const APP_NAME = "Simpler PDF";

function requireElement<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element ${selector}`);
  return element;
}

/**
 * Composition root. Owns the core services and hands them to plugins; every
 * user-facing feature beyond opening documents in tabs lives in a plugin.
 */
export class App {
  readonly commands = new CommandRegistry();
  readonly events = new EventBus<AppEvents>();
  readonly workspace: Workspace;
  readonly viewer: ActiveViewer;
  readonly toolbar: Toolbar;
  readonly sidebar: Sidebar;
  readonly overlays: Overlays;
  readonly plugins: PluginManager;
  private readonly disposables = new DisposableStore();
  private readonly activeViewerSubscriptions = new DisposableStore();
  private readonly welcome: HTMLElement;
  private readonly freeze = new WindowFreeze(this.commands);

  constructor(
    readonly host: Host,
    root: HTMLElement,
  ) {
    this.overlays = new Overlays(document.body);
    this.workspace = new Workspace(requireElement(root, "#groups"), (reason, fileName) =>
      this.overlays.prompt({
        title: reason === "incorrect" ? "Incorrect password" : "Password required",
        message:
          reason === "incorrect"
            ? `That password didn’t unlock “${fileName}”. Please try again.`
            : `“${fileName}” is protected. Enter its password to open it.`,
        type: "password",
        confirmLabel: "Open",
      }),
    );
    this.viewer = new ActiveViewer(this.workspace);
    this.toolbar = new Toolbar(requireElement(root, "#toolbar"), this.commands, host.isMac);
    this.sidebar = new Sidebar(requireElement(root, "#sidebar"));
    this.welcome = requireElement(root, "#welcome");

    this.plugins = new PluginManager(
      (_plugin, subscriptions): PluginContext => ({
        host,
        viewer: this.viewer,
        workspace: this.workspace,
        commands: this.commands,
        events: this.events,
        toolbar: this.toolbar,
        sidebar: this.sidebar,
        overlays: this.overlays,
        subscriptions,
      }),
    );

    this.wireWorkspace();
    this.registerCoreCommands();
    this.disposables.add(new KeybindingService(this.commands, host.isMac));
    this.disposables.add(host.onFileOpened((file) => void this.openFile(file)));
    this.disposables.add(host.onCommand((id) => void this.commands.execute(id)));
    this.disposables.add(host.onTabAdopted((payload) => void this.openFile(payload, payload)));
    this.disposables.add(host.onTabRequested((tabId) => this.handOver(tabId)));
    this.workspace.closeGuard = (tabs) => this.confirmClose(tabs);
    if (host.onCloseRequested) this.disposables.add(host.onCloseRequested(() => this.confirmClose(this.workspace.tabs)));
    if (host.updates) this.wireUpdates(host.updates);
    this.setupDragAndDrop(root);
    requireElement<HTMLButtonElement>(root, "#welcomeOpen").addEventListener("click", () => void this.commands.execute("file.open"));
    requireElement<HTMLButtonElement>(root, "#welcomeAbout").addEventListener("click", () => void this.commands.execute("app.about"));
    requireElement(root, "#welcomeMark").replaceWith(brandMark(88, "brand-mark welcome-mark"));
    requireElement(root, "#welcomeShortcut").textContent = formatKeybinding("Mod+O", host.isMac);
  }

  use(...plugins: Plugin[]): this {
    for (const plugin of plugins) this.plugins.register(plugin);
    return this;
  }

  async start(): Promise<void> {
    // Whatever goes wrong here, still tell the host we're ready: the desktop window
    // stays hidden until then, and files opened from the OS wait for it.
    await readyAfter(async () => {
      // Without its id the window still works (only dragging tabs between windows needs it).
      try {
        this.workspace.windowId = await this.host.windowId();
      } catch (error) {
        console.error("Could not get the window id", error);
      }
      // Reports each plugin that fails, and carries on with the others.
      await this.plugins.activateAll();
      this.toolbar.refresh();
      this.host.setTitle(APP_NAME);
    }, () => this.host.ready());
  }

  /**
   * Opens a file in a new tab, or switches to it if that file is already open.
   * `state` restores the page/zoom/password of a tab moved from elsewhere.
   */
  openFile(file: OpenedFile, state: Partial<TabPayload> = {}, target?: DropTarget): Promise<Tab | undefined> {
    return this.workspace.pendingWork.track(this.openNow(file, state, target));
  }

  private async openNow(file: OpenedFile, state: Partial<TabPayload>, target?: DropTarget): Promise<Tab | undefined> {
    const existing = file.path ? this.workspace.findTab((tab) => tab.path === file.path) : undefined;
    if (existing && !target) {
      this.workspace.activate(existing);
      return existing;
    }
    try {
      let group = target?.group;
      if (target?.split) group = this.workspace.addGroup(this.workspace.groups.indexOf(target.group) + (target.split === "right" ? 1 : 0));
      return await this.workspace.open(
        { name: file.name, path: file.path, data: file.data, password: state.password, stamp: file.stamp },
        { group, index: target?.split ? 0 : target?.index, page: state.page, zoom: state.zoom as ZoomValue | undefined, modified: state.modified },
      );
    } catch (error) {
      if (error instanceof OpenCancelledError) return undefined;
      console.error(error);
      this.overlays.toast(`Could not open “${file.name}”: ${(error as Error).message}`, "error", 6000);
      return undefined;
    }
  }

  /** Saves the tab's document to its file (or asks where, if it has none). Resolves to whether it was saved. */
  save(tab: Tab, as = false): Promise<boolean> {
    return this.workspace.pendingWork.track(this.saveNow(tab, as));
  }

  private async saveNow(tab: Tab, as: boolean): Promise<boolean> {
    const doc = tab.viewer.document;
    if (!doc) return false;
    try {
      // Filled-in form fields are kept too.
      const data = doc.pdf.annotationStorage.size > 0 ? await doc.pdf.saveDocument() : doc.data;
      if (!as && doc.path && this.host.saveFile) {
        doc.stamp = await this.host.saveFile(doc.path, data, doc.stamp);
      } else {
        const saved = await this.host.saveFileAs?.(doc.name, data, doc.path);
        if (!saved) return false;
        tab.setFile(saved.name, saved.path, saved.stamp);
        this.updateTitle();
      }
      // So the next form edit marks it modified again.
      doc.pdf.annotationStorage.resetModified();
      tab.viewer.setModified(false);
      this.overlays.toast(`Saved “${tab.name}”`);
      return true;
    } catch (error) {
      console.error(error);
      this.overlays.toast(`Could not save “${tab.name}”: ${error instanceof Error ? error.message : String(error)}`, "error", 8000);
      return false;
    }
  }

  /** An update exits the app without the usual close events, so it asks every window first. */
  private wireUpdates(updates: UpdateBridge): void {
    const { workspace, freeze } = this;
    const release = () => {
      freeze.release();
      this.toolbar.refresh();
    };
    this.disposables.add(
      updates.onPrepare((request) =>
        prepareForUpdate({
          signal: request.signal,
          started: (unsaved) => request.started(unsaved),
          freeze: () => freeze.freeze(),
          release,
          settled: async () => {
            await updates.arrivals();
            await workspace.pendingWork.settled();
          },
          unfinished: () =>
            this.overlays.dialogOpen() ? "A dialog is open in one of Simpler PDF’s windows. Finish or close it, then try again." : workspace.pendingWork.draft(),
          busy: () => workspace.pendingWork.busy(),
          hasUnsavedChanges: () => workspace.tabs.some((tab) => tab.viewer.modified),
          confirmClose: () => this.confirmClose(workspace.tabs, request.signal),
          paths: () => workspace.tabs.flatMap((tab) => tab.path ?? []),
        }),
      ),
    );
    this.disposables.add(updates.onRelease(release));
  }

  private closePrompt: Promise<boolean> | null = null;

  /**
   * Before tabs (or the window) close: offers to save documents with unsaved changes.
   * While that question is open, further close requests are turned down. `signal` cancels it.
   */
  private confirmClose(tabs: Tab[], signal?: AbortSignal): Promise<boolean> {
    if (!tabs.some((tab) => tab.viewer.modified)) return Promise.resolve(true);
    if (this.closePrompt) return Promise.resolve(false);
    this.closePrompt = this.askToSave(tabs, signal).finally(() => (this.closePrompt = null));
    return this.closePrompt;
  }

  private async askToSave(tabs: Tab[], signal?: AbortSignal): Promise<boolean> {
    const modified = tabs.filter((tab) => tab.viewer.modified);
    if (!modified.length) return true;
    const single = modified.length === 1;
    const choice = await this.overlays.choose({
      title: single ? `Save changes to “${modified[0].name}”?` : `Save changes to ${modified.length} documents?`,
      message: single ? "It has changes (such as comments) that aren’t saved yet." : modified.map((tab) => tab.name).join(", "),
      choices: [
        { id: "discard", label: "Don’t Save" },
        { id: "cancel", label: "Cancel" },
        { id: "save", label: "Save", primary: true },
      ],
      cancelId: "cancel",
      signal,
    });
    if (choice === "cancel") return false;
    if (choice === "save") {
      for (const tab of modified) {
        this.workspace.activate(tab);
        if (!(await this.save(tab))) return false;
      }
    }
    return true;
  }

  /** Gives one of this window's tabs to another window, then closes it here. */
  private async handOver(tabId: string): Promise<TabPayload | null> {
    const tab = this.workspace.findTab((t) => t.id === tabId);
    if (!tab?.viewer.document || this.freeze.active) return null;
    const payload = await this.workspace.snapshot(tab);
    this.workspace.close(tab);
    // A window emptied by dragging its last tab elsewhere goes away, like in a browser.
    // Deferred so the payload reply reaches the main process before the window closes.
    if (!this.workspace.tabs.length) setTimeout(() => this.host.closeWindow(), 250);
    return payload;
  }

  /** Moves a tab into a new window of its own. */
  async moveToNewWindow(tab: Tab, at?: { x: number; y: number }): Promise<void> {
    if (!tab.viewer.document) return;
    const move = async () => {
      const payload = await this.workspace.snapshot(tab);
      await this.host.detachTab(payload, at);
      this.workspace.close(tab);
      if (!this.workspace.tabs.length) this.host.closeWindow();
    };
    await this.workspace.pendingWork.track(move());
  }

  private wireWorkspace(): void {
    const forwarded: (keyof ViewerEvents)[] = ["document:loading", "document:loaded", "document:error", "document:closed", "page:changed", "zoom:changed"];

    this.disposables.add(
      this.workspace.events.on("active:changed", ({ tab }) => {
        this.activeViewerSubscriptions.dispose();
        if (tab) {
          for (const name of forwarded) {
            this.activeViewerSubscriptions.add(tab.viewer.events.on(name, (payload) => this.events.emit(name, payload as never)));
          }
          this.activeViewerSubscriptions.add(tab.viewer.events.on("document:loaded", () => this.updateTitle()));
          this.activeViewerSubscriptions.add(
            tab.viewer.events.on("document:modified", (payload) => {
              this.events.emit("document:modified", payload);
              this.updateTitle();
              this.toolbar.refresh();
            }),
          );
        }
        this.events.emit("viewer:changed", { viewer: tab?.viewer ?? null });
        this.updateTitle();
        this.toolbar.refresh();
      }),
    );
    this.disposables.add(
      this.workspace.events.on("tabs:changed", () => {
        const empty = this.workspace.tabs.length === 0;
        this.welcome.hidden = !empty;
        document.body.classList.toggle("has-tabs", !empty);
        document.body.classList.toggle("has-groups", this.workspace.groups.length > 1);
        this.toolbar.refresh();
      }),
    );
    this.disposables.add(this.sidebar.events.on("toggled", (payload) => this.events.emit("sidebar:toggled", payload)));

    this.disposables.add(
      this.workspace.events.on("tab:foreign-drop", ({ data, target }) => {
        const take = async () => {
          const payload = await this.host.requestTab(data.windowId, data.tabId);
          if (payload) await this.openFile(payload, payload, target);
        };
        void this.workspace.pendingWork.track(take());
      }),
    );
    this.disposables.add(this.workspace.events.on("tab:dragged-out", ({ tab, at }) => void this.moveToNewWindow(tab, at)));
    this.disposables.add(this.workspace.events.on("tab:context-menu", ({ tab, x, y }) => this.showTabMenu(tab, x, y)));
  }

  private updateTitle(): void {
    const tab = this.workspace.activeTab;
    this.host.setTitle(tab ? `${tab.viewer.modified ? "• " : ""}${tab.title} — ${APP_NAME}` : APP_NAME);
  }

  private showTabMenu(tab: Tab, x: number, y: number): void {
    const { workspace } = this;
    const others = workspace.tabs.filter((t) => t !== tab);
    const otherGroup = workspace.groups.find((g) => g !== tab.group);
    this.overlays.contextMenu(x, y, [
      { label: "Close", run: () => void workspace.requestClose(tab) },
      { label: "Close Others", disabled: !others.length, run: () => void workspace.requestClose(...others) },
      "separator",
      { label: "Split Right", disabled: tab.group.tabs.length < 2, run: () => workspace.split(tab, "right") },
      { label: "Move to Other Side", disabled: !otherGroup, run: () => otherGroup && workspace.move(tab, otherGroup, otherGroup.tabs.length) },
      ...(this.host.supportsWindows ? [{ label: "Move to New Window", run: () => void this.moveToNewWindow(tab) }] : []),
    ]);
  }

  private registerCoreCommands(): void {
    const { workspace } = this;
    const hasTab = () => !!workspace.activeTab;
    const cycle = (step: number) => {
      const tabs = workspace.tabs;
      const active = workspace.activeTab;
      if (!active || tabs.length < 2) return;
      workspace.activate(tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length]);
    };

    this.commands.register({
      id: "file.open",
      title: "Open…",
      keybindings: ["Mod+O"],
      run: async () => {
        for (const file of await this.host.openFileDialog()) await this.openFile(file);
      },
    });
    this.commands.register({ id: "file.close", title: "Close Tab", keybindings: ["Mod+W", "Mod+F4"], isEnabled: hasTab, run: () => void workspace.requestClose(workspace.activeTab!) });
    const canSave = () => !!workspace.activeTab?.viewer.document && !!this.host.saveFileAs;
    this.commands.register({
      id: "file.save",
      title: "Save",
      keybindings: ["Mod+S"],
      allowInInput: true,
      isEnabled: () => canSave() && !!workspace.activeTab?.viewer.modified,
      run: () => void this.save(workspace.activeTab!),
    });
    this.commands.register({ id: "file.saveAs", title: "Save As…", keybindings: ["Shift+Mod+S"], allowInInput: true, isEnabled: canSave, run: () => void this.save(workspace.activeTab!, true) });
    const about = async (licenses: boolean) =>
      showAbout(document.body, {
        version: (await this.host.appVersion?.().catch(() => null)) ?? null,
        openExternal: this.host.openExternal ? (url) => this.host.openExternal!(url) : undefined,
        licenses,
      });
    this.commands.register({ id: "app.about", title: "About Simpler PDF", run: () => about(false) });
    this.commands.register({ id: "app.licenses", title: "Third-Party Licenses", run: () => about(true) });
    this.commands.register({ id: "tab.next", title: "Next Tab", keybindings: ["Ctrl+Tab", "Ctrl+PageDown"], allowInInput: true, isEnabled: hasTab, run: () => cycle(1) });
    this.commands.register({ id: "tab.previous", title: "Previous Tab", keybindings: ["Shift+Ctrl+Tab", "Ctrl+PageUp"], allowInInput: true, isEnabled: hasTab, run: () => cycle(-1) });
    this.commands.register({
      id: "view.splitRight",
      title: "Split Right",
      keybindings: ["Mod+\\"],
      isEnabled: () => (workspace.activeTab?.group.tabs.length ?? 0) > 1,
      run: () => void workspace.split(workspace.activeTab!, "right"),
    });
    this.commands.register({ id: "view.joinGroups", title: "Join Side-by-Side Views", isEnabled: () => workspace.groups.length > 1, run: () => workspace.joinGroups() });
    this.commands.register({
      id: "tab.moveToNewWindow",
      title: "Move Tab to New Window",
      keybindings: ["Shift+Mod+M"],
      isEnabled: () => this.host.supportsWindows && hasTab(),
      run: () => this.moveToNewWindow(workspace.activeTab!),
    });
    this.commands.register({
      id: "view.toggleSidebar",
      title: "Toggle Sidebar",
      keybindings: ["F4"],
      allowInInput: true,
      run: () => this.sidebar.toggle(),
    });
  }

  private setupDragAndDrop(root: HTMLElement): void {
    let depth = 0;
    const isFileDrag = (event: DragEvent) => !!event.dataTransfer?.types.includes("Files");
    root.addEventListener("dragenter", (event) => {
      if (!isFileDrag(event)) return;
      depth++;
      root.classList.add("drag-over");
    });
    root.addEventListener("dragleave", (event) => {
      if (!isFileDrag(event)) return;
      if (--depth <= 0) {
        depth = 0;
        root.classList.remove("drag-over");
      }
    });
    root.addEventListener("dragover", (event) => {
      if (isFileDrag(event)) event.preventDefault();
    });
    root.addEventListener("drop", async (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth = 0;
      root.classList.remove("drag-over");
      const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
      for (const file of files) await this.openFile({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) });
    });
  }
}
