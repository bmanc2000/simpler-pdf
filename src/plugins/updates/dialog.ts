import { h } from "../../ui/dom";
import { UPDATE_LAYER } from "../../ui/freeze";
import type { ActionId, DialogView } from "./model";
import { parseNotes } from "./notes";

export interface UpdateDialogOptions {
  onAction(action: ActionId): void;
  onOpenRelease(url: string): void;
  checkAtStartup(): boolean;
  setCheckAtStartup(on: boolean): void;
}

/** The update dialog's DOM. `render` shows a view, or nothing for null. */
export class UpdateDialog {
  private backdrop: HTMLElement | null = null;
  private shown = "";
  private previousFocus: HTMLElement | null = null;
  private bar: HTMLElement | null = null;
  private label: HTMLElement | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly options: UpdateDialogOptions,
  ) {}

  render(view: DialogView | null): void {
    if (!view) {
      if (!this.backdrop) return;
      this.backdrop.remove();
      this.backdrop = null;
      this.shown = "";
      this.previousFocus?.focus();
      return;
    }
    // Progress arrives many times a second: only the bar changes then, so focus stays put.
    const key = JSON.stringify({ ...view, progress: !!view.progress });
    if (key !== this.shown) this.build(view);
    this.shown = key;
    if (view.progress) this.updateProgress(view.progress);
  }

  private updateProgress({ fraction, label }: NonNullable<DialogView["progress"]>): void {
    const percent = fraction === null ? null : Math.round(fraction * 100);
    const track = this.bar?.parentElement;
    if (percent === null) track?.removeAttribute("aria-valuenow");
    else track?.setAttribute("aria-valuenow", String(percent));
    if (this.bar) this.bar.style.width = `${percent ?? 0}%`;
    if (this.label) this.label.textContent = label;
  }

  private build(view: DialogView): void {
    if (!this.backdrop) {
      this.previousFocus = document.activeElement as HTMLElement | null;
      this.backdrop = h("div", { class: `modal-backdrop ${UPDATE_LAYER}` });
      this.root.append(this.backdrop);
    }
    const buttons = view.actions.map((action) => {
      const button = h("button", { type: "button", class: `button${action.primary ? " button-primary" : ""}`, "data-action": action.id }, action.label);
      button.addEventListener("click", () => this.options.onAction(action.id));
      return button;
    });
    this.bar = view.progress ? h("div", { class: "progress-bar" }) : null;
    this.label = view.progress ? h("div", { class: "progress-label" }) : null;
    const dialog = h(
      "div",
      { class: "modal update-dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": "updateTitle", tabindex: -1 },
      h("h2", { id: "updateTitle", class: "modal-title" }, view.title),
      view.versions ? h("p", { class: "modal-message update-versions" }, `You have version ${view.versions.current}.`) : null,
      view.message ? h("p", { class: "modal-message" }, view.message) : null,
      view.notes !== undefined ? this.notes(view.notes) : null,
      view.releaseUrl ? this.releaseLink(view.releaseUrl) : null,
      this.bar ? h("div", { class: "progress-track", role: "progressbar", "aria-label": view.title, "aria-valuemin": 0, "aria-valuemax": 100 }, this.bar) : null,
      this.label,
      view.notice ? h("p", { class: "update-notice", role: "status" }, view.notice) : null,
      view.error ? h("p", { class: "update-error", role: "alert" }, view.error) : null,
      view.showStartupSetting ? this.startupSetting() : null,
      buttons.length ? h("div", { class: "modal-actions" }, ...buttons) : null,
    );
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (view.closable) this.options.onAction("close");
    });
    this.backdrop.replaceChildren(dialog);
    (buttons[view.actions.findIndex((action) => action.primary)] ?? buttons[0] ?? dialog).focus();
  }

  private notes(source: string | null): HTMLElement {
    const section = h("section", { class: "update-notes", tabindex: 0, "aria-label": "What’s new" }, h("h3", {}, "What’s new"));
    let list: HTMLElement | null = null;
    for (const line of parseNotes(source ?? "")) {
      if (line.type === "item") {
        if (!list) section.append((list = h("ul")));
        list.append(h("li", {}, line.text));
        continue;
      }
      list = null;
      section.append(h(line.type === "heading" ? "h4" : "p", {}, line.text));
    }
    if (section.childElementCount === 1) section.append(h("p", {}, "This release has no notes."));
    return section;
  }

  private releaseLink(url: string): HTMLElement {
    const link = h("button", { type: "button", class: "about-link update-release-link" }, "Full release notes");
    link.addEventListener("click", () => this.options.onOpenRelease(url));
    return link;
  }

  private startupSetting(): HTMLElement {
    const box = h("input", { type: "checkbox", checked: this.options.checkAtStartup() });
    box.addEventListener("change", () => this.options.setCheckAtStartup(box.checked));
    return h("label", { class: "update-setting" }, box, "Check for updates on startup");
  }
}
