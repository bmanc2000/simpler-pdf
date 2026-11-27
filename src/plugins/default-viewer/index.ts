import type { Plugin } from "../../core/plugin";
import type { DefaultViewerStatus } from "../../host/types";
import { h } from "../../ui/dom";
import { DONT_ASK_KEY, outcomeMessage, shouldOffer } from "./prompt";

function readDontAsk(): boolean {
  try {
    return localStorage.getItem(DONT_ASK_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Offers to make Simpler PDF the OS's default PDF viewer: a dismissible bar at
 * startup (at most once per launch) and the File → Make Default PDF Viewer… command.
 * Only hosts that implement defaultViewerStatus/makeDefaultViewer (the desktop app) take part.
 */
export const defaultViewerPlugin: Plugin = {
  id: "simple-pdf.default-viewer",
  name: "Default PDF viewer",
  activate({ host, commands, overlays, subscriptions }) {
    const { defaultViewerStatus, makeDefaultViewer } = host;
    if (!defaultViewerStatus || !makeDefaultViewer) return;
    const status = () => defaultViewerStatus.call(host);

    const makeDefault = h("button", { type: "button", class: "button button-primary info-bar-button" }, "Make default");
    const dontAsk = h("button", { type: "button", class: "button info-bar-button" }, "Don’t ask again");
    const close = h("button", { type: "button", class: "info-bar-close", title: "Dismiss", "aria-label": "Dismiss" }, "×");
    const bar = h(
      "div",
      { class: "info-bar", role: "status", hidden: true },
      h("span", { class: "info-bar-text" }, "Simpler PDF isn’t your default PDF viewer."),
      makeDefault,
      dontAsk,
      close,
    );
    const workspace = document.querySelector(".workspace");
    workspace?.before(bar);
    subscriptions.add({ dispose: () => bar.remove() });

    /** Set after sending the user to Settings: re-check when they come back. */
    let awaitingSettings = false;
    const hide = () => {
      bar.hidden = true;
      awaitingSettings = false;
    };

    const run = async () => {
      try {
        const before = await status();
        if (before.isDefault) {
          hide();
          overlays.toast("Simpler PDF is already your default PDF viewer.");
          return;
        }
        const after = before.canChange ? await makeDefaultViewer.call(host) : before;
        if (after.isDefault) hide();
        else awaitingSettings = after.canChange;
        const { text, kind } = outcomeMessage(after);
        overlays.toast(text, kind, 6000);
      } catch (error) {
        overlays.toast(`Couldn’t change the default PDF viewer: ${(error as Error).message ?? error}`, "error", 6000);
      }
    };

    makeDefault.addEventListener("click", () => void run());
    close.addEventListener("click", hide);
    dontAsk.addEventListener("click", () => {
      try {
        localStorage.setItem(DONT_ASK_KEY, "1");
      } catch {
        // Storage unavailable: just hide for this launch.
      }
      hide();
    });

    const onFocus = () => {
      if (!awaitingSettings) return;
      void status().then((s: DefaultViewerStatus) => {
        if (s.isDefault) {
          hide();
          overlays.toast("Simpler PDF is now your default PDF viewer.");
        }
      }, () => {});
    };
    window.addEventListener("focus", onFocus);
    subscriptions.add({ dispose: () => window.removeEventListener("focus", onFocus) });

    subscriptions.add(commands.register({ id: "app.makeDefaultViewer", title: "Make Default PDF Viewer…", run }));

    // Window ids start at 1 per launch (see src-tauri/src/windows.rs).
    void Promise.all([status(), host.windowId()]).then(
      ([current, windowId]) => {
        if (shouldOffer(current, { dontAsk: readDontAsk(), firstWindow: windowId === 1 })) bar.hidden = false;
      },
      (error) => console.warn("Default viewer check failed", error),
    );
  },
};
