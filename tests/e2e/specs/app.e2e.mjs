import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { browser } from "@wdio/globals";
import { command, fixture, launch, root, waitFor, waitForRender } from "../helpers/index.mjs";

describe("app", () => {
  it("doesn't offer to become the default PDF viewer when it isn't installed", async function () {
    await launch(fixture("sample.pdf"));
    await waitForRender();
    const status = await browser.execute(() => window.simplePdfApp.host.defaultViewerStatus());
    // An installed copy may offer it, rightly; that isn't what this checks.
    if (status.canChange) this.skip();
    // The bar is decided once both the status and the window id are known; give that a moment.
    await browser.pause(1000);
    assert.equal(await browser.execute(() => document.querySelector(".info-bar").hidden), true);
    // The menu command explains why instead.
    await command("app.makeDefaultViewer");
    await waitFor((how) => [...document.querySelectorAll(".toast")].some((t) => t.textContent.includes(how)), [status.how], "the explanation");
  });

  // The native menu can't be driven through WebDriver: check that every item's
  // command exists, and run one through the same event the menu sends.
  it("every native menu item runs a renderer command", async () => {
    const menu = await readFile(path.join(root, "src-tauri/src/menu.rs"), "utf8");
    const ids = [...menu.matchAll(/item\(app, "[^"]*", "([\w.]+)"/g)].map((m) => m[1]);
    assert.ok(ids.length > 15, `found the menu's commands: ${ids}`);
    await launch(fixture("sample.pdf"));
    await waitForRender();
    const missing = await browser.execute((ids) => ids.filter((id) => !window.simplePdfApp.commands.get(id)), ids);
    assert.deepEqual(missing, []);

    await browser.execute(() => window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "app-command", payload: "view.toggleSidebar" }));
    await waitFor(() => document.querySelector("#sidebar").getBoundingClientRect().width > 100, [], "the sidebar to open");
  });
});
