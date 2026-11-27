import assert from "node:assert/strict";
import { browser, $, $$ } from "@wdio/globals";
import {
  command, dragAndDrop, fixture, fixtures, isWindows, launch, middleClick, openFromSecondInstance, press, screenshot, tab, tabLabels, text, value, waitFor, waitForPage, waitForRender, waitForTabs, waitForTotal,
} from "../helpers/index.mjs";

const sample = fixture("sample.pdf");
const second = fixture("second.pdf");
/** A tab button, as a CSS selector (its title is the file's path). */
const tabButton = (name) => `.tab[title$="${name}"]`;

/** Switches to the window that isn't `current`, once there are `n` windows. */
async function otherWindow(current, n = 2) {
  await browser.waitUntil(async () => (await browser.getWindowHandles()).length === n, { timeoutMsg: `${n} windows` });
  const handle = (await browser.getWindowHandles()).find((h) => h !== current);
  await browser.switchToWindow(handle);
  return handle;
}

describe("tabs and windows", () => {
  it("opens several files as tabs; toolbar, title, zoom and sidebar follow the active tab", async () => {
    await launch(sample, second);
    await waitForTabs(2);
    await waitFor(() => document.title === "Second Document — Simpler PDF", [], "the second document's title");
    assert.deepEqual(await tabLabels(), ["sample.pdf", "second.pdf"]);
    assert.equal(await text(".page-total"), "of 3");

    // Each tab keeps its own zoom.
    await $(".zoom-select").selectByAttribute("value", "2");
    await tab("sample.pdf").click();
    await waitForTotal(5);
    assert.equal(await browser.getTitle(), "Simple PDF Sample — Simpler PDF");
    assert.equal(await value(".zoom-select"), "page-width");
    await press("Control", "Tab");
    await waitForTotal(3);
    assert.equal(await value(".zoom-select"), "2");

    // The sidebar shows the active document's bookmarks.
    await press("F4");
    await waitFor(() => /no bookmarks/.test(document.querySelector(".outline-panel .panel-empty")?.textContent ?? ""), [], "no bookmarks");
    await press("Control", "Tab");
    await waitFor(() => [...document.querySelectorAll(".outline-link")].some((l) => l.textContent === "Chapter 1"), [], "the first document's bookmarks");

    // Opening an already-open file (here: from a second launch, as "Open with" does) switches to it.
    openFromSecondInstance([second]);
    await waitForTotal(3);
    assert.equal((await tabLabels()).length, 2);

    // Middle-click closes a tab.
    await middleClick(tabButton("second.pdf"));
    await waitForTabs(1);
    await waitForTotal(5);
    // A tab that was hidden while the layout changed (sidebar opened) still fits the width when shown.
    await waitFor(() => {
      const container = document.querySelector(".viewer-container:not([hidden])");
      const ratio = container.querySelector('.page[data-page-number="1"]').getBoundingClientRect().width / container.clientWidth;
      return ratio > 0.9 && ratio <= 1;
    }, [], "the page to fit the width", 5000);
    await screenshot("06-tabs");
  });

  it("opens one tab for one file however its path is spelled", async () => {
    const dotted = `${fixtures}/./../fixtures/sample.pdf`;
    if (isWindows) {
      // Through a second launch with a relative path, a forward-slash path and a "." segment.
      await launch();
      openFromSecondInstance(["tests\\fixtures\\sample.pdf", sample.replaceAll("\\", "/"), dotted]);
    } else {
      // On the first launch's command line.
      await launch(sample, dotted, `${fixtures}//sample.pdf`);
    }
    await waitForRender();
    // Every file has arrived once the next one shows up.
    openFromSecondInstance(["tests/fixtures/second.pdf", "./tests/fixtures/second.pdf"]);
    await waitForTabs(2);
    await waitForTotal(3);
    await browser.pause(500);
    assert.deepEqual(await tabLabels(), ["sample.pdf", "second.pdf"]);
  });

  it("side-by-side: split, focus, drag tabs between groups, join", async () => {
    await launch(sample, second);
    await waitForTabs(2);
    await waitForTotal(3);
    await press("Control", "\\");
    await waitFor(() => document.querySelectorAll(".group").length === 2, [], "two groups");
    // Both documents are visible and rendered, each in its own half.
    await waitFor(() => [...document.querySelectorAll(".group")].every((g) => g.querySelector(".viewer-container:not([hidden]) canvas")), [], "both groups to render");
    const widths = await browser.execute(() => [...document.querySelectorAll(".group")].map((g) => g.getBoundingClientRect().width));
    assert.ok(Math.abs(widths[0] - widths[1]) < 10, `groups split evenly: ${widths}`);
    await screenshot("07-side-by-side");

    // Clicking into the left group makes it the active one.
    await (await $$(".group-body"))[0].click({ x: -100, y: 0 });
    await waitForTotal(5);
    assert.equal(await browser.getTitle(), "Simple PDF Sample — Simpler PDF");

    // Drag the right group's tab into the left strip: back to one group with two tabs.
    await dragAndDrop(tabButton("second.pdf"), ".group .tab-strip", { at: [0.9, 0.5] });
    await waitFor(() => document.querySelectorAll(".group").length === 1, [], "one group");
    assert.equal((await tabLabels()).length, 2);

    // Drag a tab onto the right edge of the document area: splits again.
    await dragAndDrop(tabButton("sample.pdf"), ".group-body", { at: [0.97, 0.5] });
    await waitFor(() => document.querySelectorAll(".group").length === 2, [], "two groups again");
    assert.deepEqual(await browser.execute(() => [...document.querySelectorAll(".group")].map((g) => g.querySelector(".tab-label").textContent)), ["second.pdf", "sample.pdf"]);

    await command("view.joinGroups");
    await waitFor(() => document.querySelectorAll(".group").length === 1, [], "joined");
    assert.equal((await tabLabels()).length, 2);
  });

  it("moves a tab to a new window (keeping page and zoom) and back again", async () => {
    await launch(sample, second);
    await waitForTabs(2);
    await tab("sample.pdf").click();
    await waitForTotal(5);
    await $(".zoom-select").selectByAttribute("value", "1.5");
    await $(".page-input").setValue("4");
    await press("Enter");
    await waitForPage(4);

    const main = await browser.getWindowHandle();
    await tab("sample.pdf").click({ button: "right" });
    await $(".context-menu-item=Move to New Window").click();
    await otherWindow(main);
    await waitFor(() => !!document.querySelector('.page[data-page-number="4"] canvas'), [], "page 4 in the new window");
    await waitForPage(4);
    assert.equal(await value(".zoom-select"), "1.5");
    assert.deepEqual(await tabLabels(), ["sample.pdf"]);
    const { windowId, tabId } = await browser.execute(() => ({
      windowId: window.simplePdfApp.workspace.windowId,
      tabId: window.simplePdfApp.workspace.tabs[0].id,
    }));

    await browser.switchToWindow(main);
    await waitForTabs(1);
    assert.deepEqual(await tabLabels(), ["second.pdf"]);

    // Drop the other window's tab onto this window's tab strip (as a cross-window drag would).
    await dragAndDrop(null, ".tab-strip", { data: { "application/x-simple-pdf-tab": JSON.stringify({ windowId, tabId }) } });
    await waitForTabs(2);
    await waitForPage(4);
    // The emptied window closes itself.
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, { timeoutMsg: "the emptied window to close" });
  });

  it("a protected document moved to a new window doesn't ask for its password again", async () => {
    await launch(fixture("protected-aes128.pdf"), second);
    await $(".modal input[type=password]").setValue("secret");
    await press("Enter");
    await waitForTabs(2);
    await tab("protected-aes128.pdf").click();
    await waitForTotal(5);
    const main = await browser.getWindowHandle();
    await press("Control", "Shift", "m");
    await otherWindow(main);
    await waitForRender();
    assert.equal(await browser.execute(() => document.querySelectorAll(".modal").length), 0);
    assert.equal(await text(".page-total"), "of 5");
  });
});
