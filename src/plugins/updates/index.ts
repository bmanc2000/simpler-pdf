import type { Disposable } from "../../core/disposable";
import type { Plugin } from "../../core/plugin";
import { UpdateDialog } from "./dialog";
import { CHECK_AT_STARTUP_KEY, dialogView, RELEASES_URL, UpdateController } from "./model";

/** The check at startup waits this long, so it never competes with showing the window and its first document. */
const STARTUP_DELAY_MS = 2000;

function checkAtStartup(): boolean {
  try {
    return localStorage.getItem(CHECK_AT_STARTUP_KEY) !== "0";
  } catch {
    return true;
  }
}

function setCheckAtStartup(on: boolean): void {
  try {
    if (on) localStorage.removeItem(CHECK_AT_STARTUP_KEY);
    else localStorage.setItem(CHECK_AT_STARTUP_KEY, "0");
  } catch {
    // Storage unavailable: it stays on.
  }
}

/**
 * In-app updates: a toolbar button that appears once a newer version was found, and the
 * dialog behind it and Help > Check for Updates…. The host does the work (host.updates);
 * without it (in a browser) the command points to the Releases page.
 */
export const updatesPlugin: Plugin = {
  id: "simple-pdf.updates",
  name: "Updates",
  activate({ host, commands, toolbar, overlays, subscriptions }) {
    const openReleases = (url = RELEASES_URL) => void host.openExternal?.(url).catch((error) => overlays.toast(`Couldn’t open the page: ${error}`, "error", 6000));
    const bridge = host.updates;
    if (!bridge) {
      subscriptions.add(
        commands.register({
          id: "app.checkForUpdates",
          title: "Check for Updates…",
          run: async () => {
            const choice = await overlays.choose({
              title: "Simpler PDF",
              message: "New versions are published on the Releases page.",
              choices: [
                { id: "close", label: "Close" },
                { id: "open", label: "Open Releases Page", primary: true },
              ],
              cancelId: "close",
            });
            if (choice === "open") openReleases();
          },
        }),
      );
      return;
    }

    let pill: { button: HTMLButtonElement; added: Disposable } | null = null;
    const render = () => {
      if (controller.update) {
        const title = `Update available: Simpler PDF ${controller.update.version}`;
        if (!pill) {
          const button = toolbar.createButton({ icon: "download", command: "updates.show", title, label: "Update available" });
          // At the default window size the end section has no room left for a labeled button.
          pill = { button, added: toolbar.add({ id: "update", section: "start", order: 100, element: button }) };
        } else if (pill.button.title !== title) {
          // A later check found a newer one still.
          pill.button.title = title;
          pill.button.setAttribute("aria-label", title);
        }
      } else if (pill) {
        pill.added.dispose();
        pill = null;
      }
      dialog.render(controller.dialog && dialogView(controller.dialog, controller.progress));
    };
    const controller = new UpdateController(bridge, render);
    const dialog = new UpdateDialog(document.body, {
      onAction: (action) => {
        if (action === "install") void controller.install();
        else if (action === "cancel") controller.cancel();
        else if (action === "releases") openReleases();
        else controller.close();
      },
      onOpenRelease: openReleases,
      checkAtStartup,
      setCheckAtStartup,
    });

    subscriptions.add(commands.register({ id: "app.checkForUpdates", title: "Check for Updates…", run: () => controller.check() }));
    subscriptions.add(commands.register({ id: "updates.show", title: "Show Available Update", run: () => controller.show() }));
    subscriptions.add(bridge.onFound((update) => controller.onFound(update)));
    subscriptions.add(bridge.onProgress((progress) => controller.onProgress(progress)));
    // A window that opens later shows what is known already.
    void controller.load().catch((error) => console.warn("Could not get the update status", error));
    const timer = setTimeout(() => {
      if (checkAtStartup()) void controller.checkAtStartup();
    }, STARTUP_DELAY_MS);
    subscriptions.add({
      dispose: () => {
        clearTimeout(timer);
        pill?.added.dispose();
        dialog.render(null);
      },
    });
  },
};
