import { h } from "./dom";
import { UPDATE_LAYER } from "./freeze";

export interface MenuItem {
  label: string;
  run(): void;
  disabled?: boolean;
}

/** Modal and transient UI shared by the app and plugins. */
export class Overlays {
  private readonly toasts: HTMLElement;

  constructor(private readonly root: HTMLElement) {
    this.toasts = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
    root.append(this.toasts);
  }

  toast(message: string, kind: "info" | "error" = "info", timeoutMs = 4000): void {
    const toast = h("div", { class: `toast toast-${kind}` }, message);
    this.toasts.append(toast);
    setTimeout(() => toast.remove(), timeoutMs);
  }

  /** Whether a dialog waits for the user, other than the update dialog itself and About. */
  dialogOpen(): boolean {
    return !!this.root.querySelector(`.modal-backdrop:not(.${UPDATE_LAYER}, .about-backdrop)`);
  }

  /** Resolves with the entered text, or null if the dialog was cancelled. */
  prompt(options: {
    title: string;
    message?: string;
    type?: "text" | "password";
    confirmLabel?: string;
    /** A multi-line text box; Ctrl/Cmd+Enter confirms. */
    multiline?: boolean;
    value?: string;
    placeholder?: string;
    /** Keep the confirm button disabled while the text is blank. */
    required?: boolean;
  }): Promise<string | null> {
    return new Promise((resolve) => {
      const input: HTMLInputElement | HTMLTextAreaElement = options.multiline
        ? h("textarea", { class: "modal-input modal-textarea", rows: 5 })
        : h("input", { type: options.type ?? "text", class: "modal-input", autocomplete: "off" });
      input.value = options.value ?? "";
      if (options.placeholder) input.placeholder = options.placeholder;
      const cancel = h("button", { type: "button", class: "button" }, "Cancel");
      const confirm = h("button", { type: "submit", class: "button button-primary" }, options.confirmLabel ?? "OK");
      const form = h(
        "form",
        { class: "modal", method: "dialog" },
        h("h2", { class: "modal-title" }, options.title),
        options.message ? h("p", { class: "modal-message" }, options.message) : null,
        input,
        h("div", { class: "modal-actions" }, cancel, confirm),
      );
      const backdrop = h("div", { class: "modal-backdrop" }, form);
      const finish = (value: string | null) => {
        backdrop.remove();
        resolve(value);
      };
      const blank = () => !!options.required && !input.value.trim();
      confirm.disabled = blank();
      input.addEventListener("input", () => (confirm.disabled = blank()));
      (input as HTMLElement).addEventListener("keydown", (event) => {
        if (options.multiline && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          form.requestSubmit();
        }
      });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!blank()) finish(input.value);
      });
      cancel.addEventListener("click", () => finish(null));
      backdrop.addEventListener("keydown", (event) => {
        if (event.key === "Escape") finish(null);
      });
      this.root.append(backdrop);
      input.focus();
    });
  }

  /**
   * A modal question with buttons; resolves to the chosen button's id, or
   * `cancelId` when dismissed with Escape or by `signal`. The first primary choice has focus.
   */
  choose(options: { title: string; message?: string; choices: { id: string; label: string; primary?: boolean; danger?: boolean }[]; cancelId: string; signal?: AbortSignal }): Promise<string> {
    return new Promise((resolve) => {
      const buttons = options.choices.map((choice) => {
        const kind = choice.danger ? " button-danger" : choice.primary ? " button-primary" : "";
        const button = h("button", { type: "button", class: `button${kind}`, "data-choice": choice.id }, choice.label);
        button.addEventListener("click", () => finish(choice.id));
        return button;
      });
      const dialog = h(
        "div",
        { class: "modal", role: "alertdialog", "aria-modal": "true" },
        h("h2", { class: "modal-title" }, options.title),
        options.message ? h("p", { class: "modal-message" }, options.message) : null,
        h("div", { class: "modal-actions" }, ...buttons),
      );
      const backdrop = h("div", { class: "modal-backdrop" }, dialog);
      const cancel = () => finish(options.cancelId);
      options.signal?.addEventListener("abort", cancel, { once: true });
      const finish = (id: string) => {
        options.signal?.removeEventListener("abort", cancel);
        backdrop.remove();
        resolve(id);
      };
      backdrop.addEventListener("keydown", (event) => {
        if (event.key === "Escape") finish(options.cancelId);
      });
      this.root.append(backdrop);
      (buttons[options.choices.findIndex((c) => c.primary)] ?? buttons[0])?.focus();
    });
  }

  /** A modal progress indicator with an optional cancel button. */
  progress(title: string, onCancel?: () => void): { update(fraction: number, label?: string): void; close(): void } {
    const bar = h("div", { class: "progress-bar" });
    const label = h("div", { class: "progress-label" });
    const cancel = onCancel ? h("button", { type: "button", class: "button" }, "Cancel") : null;
    const dialog = h(
      "div",
      { class: "modal", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100 },
      h("h2", { class: "modal-title" }, title),
      h("div", { class: "progress-track" }, bar),
      label,
      cancel ? h("div", { class: "modal-actions" }, cancel) : null,
    );
    const backdrop = h("div", { class: "modal-backdrop" }, dialog);
    cancel?.addEventListener("click", () => onCancel?.());
    this.root.append(backdrop);
    return {
      update(fraction, text) {
        const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
        bar.style.width = `${percent}%`;
        dialog.setAttribute("aria-valuenow", String(percent));
        if (text !== undefined) label.textContent = text;
      },
      close() {
        backdrop.remove();
      },
    };
  }

  /** A small popup menu at client coordinates; closes on choice, Escape, or clicking elsewhere. */
  contextMenu(x: number, y: number, items: (MenuItem | "separator")[]): void {
    this.root.querySelector(".context-menu")?.remove();
    const menu = h("div", { class: "context-menu", role: "menu" });
    const close = () => {
      menu.remove();
      window.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
    };
    const onOutside = (event: Event) => {
      if (!menu.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    for (const item of items) {
      if (item === "separator") {
        menu.append(h("div", { class: "context-menu-separator", role: "separator" }));
        continue;
      }
      const button = h("button", { type: "button", class: "context-menu-item", role: "menuitem", disabled: item.disabled }, item.label);
      button.addEventListener("click", () => {
        close();
        item.run();
      });
      menu.append(button);
    }
    this.root.append(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(x, window.innerWidth - rect.width - 4)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - rect.height - 4)}px`;
    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }
}
