import type { CommandRegistry } from "../core/commands";
import { h } from "./dom";

/** On the update dialog and the frozen window's cover: these stay usable (and visible) while a window is frozen. */
export const UPDATE_LAYER = "update-layer";

/**
 * Stops all input to the window while an update is about to be installed: everything on the
 * page becomes inert, and commands (shortcuts, the native menu) do nothing. Dialogs opened
 * afterwards, like the question whether to save, still work.
 */
export class WindowFreeze {
  private readonly inert: HTMLElement[] = [];
  private cover: HTMLElement | null = null;
  private frozen = false;

  constructor(private readonly commands: CommandRegistry) {}

  get active(): boolean {
    return this.frozen;
  }

  freeze(): void {
    if (this.frozen) return;
    this.frozen = true;
    this.commands.suspended = true;
    // Lets a field commit what was typed in it.
    (document.activeElement as HTMLElement | null)?.blur?.();
    for (const element of document.body.children) {
      if (!(element instanceof HTMLElement) || element.inert || element.matches(`.${UPDATE_LAYER}, .toasts`)) continue;
      element.inert = true;
      this.inert.push(element);
    }
    // A window that shows the update dialog already says what is going on.
    if (!document.querySelector(`.${UPDATE_LAYER}`)) {
      this.cover = h(
        "div",
        { class: `modal-backdrop ${UPDATE_LAYER}` },
        h("div", { class: "modal", role: "status" }, h("h2", { class: "modal-title" }, "Installing an update…"), h("p", { class: "modal-message" }, "Simpler PDF restarts by itself when it’s done.")),
      );
      document.body.append(this.cover);
    }
    window.addEventListener("keydown", blockReload, true);
    for (const type of BLOCKED) window.addEventListener(type, block, true);
  }

  release(): void {
    if (!this.frozen) return;
    this.frozen = false;
    this.commands.suspended = false;
    for (const element of this.inert.splice(0)) element.inert = false;
    this.cover?.remove();
    this.cover = null;
    window.removeEventListener("keydown", blockReload, true);
    for (const type of BLOCKED) window.removeEventListener(type, block, true);
  }
}

// The web view's own menu can reload the page; a dropped file would be opened by it.
const BLOCKED = ["contextmenu", "dragover", "drop"] as const;

function block(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

function blockReload(event: KeyboardEvent): void {
  if (event.key === "F5" || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r")) block(event);
}
