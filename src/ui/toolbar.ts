import type { CommandRegistry } from "../core/commands";
import { formatKeybinding } from "../core/commands";
import { toDisposable, type Disposable } from "../core/disposable";
import { h, svg } from "./dom";
import { icons, type IconName } from "./icons";

export type ToolbarSection = "start" | "center" | "end";

export interface ToolbarItem {
  id: string;
  section: ToolbarSection;
  /** Lower numbers come first within a section. Built-ins use multiples of 10. */
  order?: number;
  element: HTMLElement;
}

export interface ToolbarButtonOptions {
  id: string;
  section: ToolbarSection;
  order?: number;
  icon: IconName | string;
  /** Command executed on click; its title and keybinding become the tooltip. */
  command: string;
  title?: string;
  /** Text shown next to the icon (a labelled pill button), e.g. "Ask AI". */
  label?: string;
}

export class Toolbar {
  private readonly sections: Record<ToolbarSection, HTMLElement>;
  private readonly items = new Map<string, Required<Pick<ToolbarItem, "order">> & ToolbarItem>();
  private readonly commandButtons = new Map<HTMLButtonElement, string>();

  constructor(
    readonly element: HTMLElement,
    private readonly commands: CommandRegistry,
    private readonly isMac: boolean,
  ) {
    this.sections = {
      start: h("div", { class: "toolbar-section toolbar-start" }),
      center: h("div", { class: "toolbar-section toolbar-center" }),
      end: h("div", { class: "toolbar-section toolbar-end" }),
    };
    element.append(this.sections.start, this.sections.center, this.sections.end);
  }

  add(item: ToolbarItem): Disposable {
    if (this.items.has(item.id)) throw new Error(`Toolbar item "${item.id}" already exists`);
    const entry = { ...item, order: item.order ?? 100 };
    this.items.set(item.id, entry);
    item.element.dataset.toolbarItem = item.id;
    this.layout(item.section);
    return toDisposable(() => {
      this.items.delete(item.id);
      item.element.remove();
      for (const button of item.element.querySelectorAll("button")) this.commandButtons.delete(button);
      if (item.element instanceof HTMLButtonElement) this.commandButtons.delete(item.element);
    });
  }

  /** Creates a button bound to a command and adds it to the toolbar. */
  addButton(options: ToolbarButtonOptions): Disposable {
    return this.add({ id: options.id, section: options.section, order: options.order, element: this.createButton(options) });
  }

  createButton(options: Pick<ToolbarButtonOptions, "icon" | "command" | "title" | "label">): HTMLButtonElement {
    const command = this.commands.get(options.command);
    const label = options.title ?? command?.title ?? options.command;
    const shortcut = command?.keybindings?.[0];
    const button = h("button", {
      type: "button",
      class: options.label ? "toolbar-button toolbar-button-labeled" : "toolbar-button",
      title: shortcut ? `${label} (${formatKeybinding(shortcut, this.isMac)})` : label,
      "aria-label": label,
    });
    const markup = options.icon in icons ? icons[options.icon as IconName] : options.icon;
    button.append(svg(markup));
    if (options.label) button.append(h("span", { class: "toolbar-button-label" }, options.label));
    button.addEventListener("click", () => void this.commands.execute(options.command));
    this.commandButtons.set(button, options.command);
    button.disabled = !this.commands.isEnabled(options.command);
    return button;
  }

  /** Re-evaluates enablement of command-bound buttons. Call after state changes. */
  refresh(): void {
    for (const [button, commandId] of this.commandButtons) {
      button.disabled = !this.commands.isEnabled(commandId);
    }
  }

  private layout(section: ToolbarSection): void {
    const sorted = [...this.items.values()].filter((item) => item.section === section).sort((a, b) => a.order - b.order);
    this.sections[section].replaceChildren(...sorted.map((item) => item.element));
  }
}

export function separator(): HTMLElement {
  return h("div", { class: "toolbar-separator", role: "separator" });
}
