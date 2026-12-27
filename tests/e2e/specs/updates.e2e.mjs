import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { $, browser } from "@wdio/globals";
import { command, count, fixture, launch, openFromSecondInstance, screenshot, tabLabels, text, waitFor, waitForRender, waitForTabs } from "../helpers/index.mjs";
import { releaseUpdate, updateChecks } from "../helpers/mock-update-server.mjs";

const PILL = '[data-toolbar-item="update"]';
const DIALOG = ".update-dialog";
const release = { version: "99.0.0", notes: "- Faster **printing**.\n- <img src=x onerror=\"document.title='hacked'\">" };

/** What to open again after an update (see src-tauri/src/reopen.rs). */
const record = () => path.join(process.env.SIMPLER_PDF_DATA_DIR, "reopen-after-update.json");

const waitForPill = () => waitFor((s) => !!document.querySelector(s), [PILL], "the update button");
const waitForDialog = (pattern) => waitFor((s, p) => new RegExp(p).test(document.querySelector(s)?.textContent ?? ""), [DIALOG, pattern], `the dialog to say ${pattern}`);
const setModified = (modified) => browser.execute((modified) => window.simplePdfApp.workspace.tabs.forEach((tab) => tab.viewer.setModified(modified)), modified);
const isModified = () => browser.execute(() => window.simplePdfApp.workspace.tabs.some((tab) => tab.viewer.modified));
const isFrozen = () => browser.execute(() => document.querySelector("#app").inert || window.simplePdfApp.commands.suspended);

/** Switches to the window that isn't `current`, once there are two. */
async function otherWindow(current) {
  await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 2, { timeoutMsg: "two windows" });
  const handle = (await browser.getWindowHandles()).find((h) => h !== current);
  await browser.switchToWindow(handle);
  return handle;
}

async function allTabs(windows) {
  const labels = [];
  for (const handle of windows) {
    await browser.switchToWindow(handle);
    labels.push(...(await tabLabels()));
  }
  return labels;
}

describe("updates", () => {
  afterEach(async () => {
    // So that closing the windows doesn't ask anything.
    await setModified(false).catch(() => {});
    await releaseUpdate(null);
  });

  it("says nothing on startup when there is no update; a manual check reports it", async () => {
    await releaseUpdate(null);
    await launch();
    await browser.waitUntil(async () => (await updateChecks()) === 1, { timeoutMsg: "the check at startup" });
    await browser.pause(500);
    assert.equal(await count(PILL), 0);
    assert.equal(await count(".modal-backdrop, .toast"), 0);

    await command("app.checkForUpdates");
    await waitForDialog("no update information");
    assert.equal(await count(`${DIALOG} [data-action="releases"]`), 1);
    await $(`${DIALOG} [data-action="close"]`).click();
    assert.equal(await count(DIALOG), 0);
  });

  it("shows a button in every window after one check, and what's new behind it", async () => {
    await releaseUpdate(release);
    // Two, since a window closes when its last tab moves away.
    await launch(fixture("sample.pdf"), fixture("second.pdf"));
    await waitFor(() => document.querySelectorAll(".tab").length === 2, [], "two tabs");
    await waitForRender();
    await waitForPill();
    assert.equal(await count(".modal-backdrop"), 0, "nothing pops up");
    await screenshot("30-update-available");

    await $(PILL).click();
    await waitForDialog("99.0.0 is available");
    assert.deepEqual(await browser.execute((s) => [...document.querySelectorAll(`${s} li`)].map((li) => li.textContent), DIALOG), ["Faster printing.", release.notes.split("\n- ")[1]]);
    assert.equal(await count(`${DIALOG} img`), 0, "notes are text");
    assert.equal(await $(`${DIALOG} input[type=checkbox]`).isSelected(), true);
    await screenshot("31-update-dialog");
    await $(`${DIALOG} [data-action="close"]`).click();

    // A window that opens later shows it too, without another check.
    const main = await browser.getWindowHandle();
    await command("tab.moveToNewWindow");
    await otherWindow(main);
    await waitForPill();
    await browser.pause(3000);
    assert.equal(await updateChecks(), 1);
  });

  it("asks every window first; Cancel in one calls it off and loses nothing", async () => {
    await releaseUpdate(release);
    await launch(fixture("sample.pdf"), fixture("second.pdf"));
    await waitFor(() => document.querySelectorAll(".tab").length === 2, [], "two tabs");
    await waitForRender();
    await waitForPill();
    const main = await browser.getWindowHandle();
    await command("tab.moveToNewWindow");
    const second = await otherWindow(main);
    await waitFor(() => !!window.simplePdfApp?.viewer.document, [], "the document in the new window");
    await waitForRender();
    await setModified(true);

    await browser.switchToWindow(main);
    await setModified(true);
    await $(PILL).click();
    await waitForDialog("99.0.0 is available");
    await $(`${DIALOG} [data-action="install"]`).click();
    // This window first: it doesn't want to save, and takes no input from then on.
    await $('[data-choice="discard"]').waitForExist();
    await $('[data-choice="discard"]').click();
    assert.equal(await isFrozen(), true);

    await browser.switchToWindow(second);
    await $('[data-choice="cancel"]').waitForExist();
    assert.equal(await isFrozen(), true);
    await screenshot("32-update-asks-to-save");

    // A file opened now has to wait for the outcome, but isn't lost.
    const late = path.join(process.env.SIMPLER_PDF_DATA_DIR, "opened-meanwhile.pdf");
    await copyFile(fixture("sample.pdf"), late);
    openFromSecondInstance([late]);
    await browser.pause(1000);
    assert.equal((await allTabs([main, second])).length, 2);
    await browser.switchToWindow(second);
    await $('[data-choice="cancel"]').click();
    await waitFor(() => !document.querySelector("#app").inert, [], "the second window to be usable again");
    assert.equal(await isModified(), true);

    await browser.switchToWindow(main);
    await waitForDialog("wasn’t installed");
    assert.equal(await isFrozen(), false);
    assert.equal(await isModified(), true, "what wasn't saved is still there");

    await browser.waitUntil(async () => (await allTabs([main, second])).includes("opened-meanwhile.pdf"), { timeoutMsg: "the file opened meanwhile" });

    // For the next test's launch.
    await browser.switchToWindow(main);
    await setModified(false);
    await browser.switchToWindow(second);
    await setModified(false);
  });

  it("carries on when the installer can't run", async () => {
    await releaseUpdate(release);
    await launch(fixture("sample.pdf"));
    await waitForRender();
    await command("app.checkForUpdates");
    await waitForDialog("99.0.0 is available");
    await $(`${DIALOG} [data-action="install"]`).click();
    await waitForDialog("installer couldn’t be started");
    assert.equal(await isFrozen(), false);
    assert.equal(await count(`${DIALOG} [data-action="releases"]`), 1);
    assert.equal(existsSync(record()), false, "nothing to reopen at the next start");
    await $(`${DIALOG} [data-action="close"]`).click();
    await command("view.toggleSidebar");
    await waitFor(() => document.querySelector("#sidebar").getBoundingClientRect().width > 100, [], "the sidebar to open");
  });

  it("opens what was open before the update, once, and what the user asks for as well", async () => {
    const paths = [fixture("second.pdf"), fixture("no-longer-there.pdf")];
    await writeFile(record(), JSON.stringify({ created: Math.floor(Date.now() / 1000), paths }));
    await launch(fixture("sample.pdf"));
    await waitForTabs(2);
    assert.deepEqual(await tabLabels(), ["second.pdf", "sample.pdf"]);
    assert.equal(await count(".toast"), 0, "a missing file isn't mentioned");
    assert.equal(existsSync(record()), false);
  });

  it("refuses an installer that was signed for another version", async () => {
    await releaseUpdate({ ...release, signedVersion: "1.0.0" });
    await launch(fixture("sample.pdf"));
    await waitForRender();
    await setModified(true);
    await command("app.checkForUpdates");
    await waitForDialog("99.0.0 is available");
    await $(`${DIALOG} [data-action="install"]`).click();
    // Verified before anyone is asked to save.
    await waitForDialog("signature couldn’t be verified");
    assert.equal(await count("[data-choice]"), 0);
    assert.equal(await isFrozen(), false);
  });
});
