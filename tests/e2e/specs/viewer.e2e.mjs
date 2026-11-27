import assert from "node:assert/strict";
import { browser, $, $$ } from "@wdio/globals";
import { count, fixture, launch, press, screenshot, text, texts, value, waitFor, waitForPage, waitForRender } from "../helpers/index.mjs";

const sample = fixture("sample.pdf");

describe("viewer", () => {
  it("shows the welcome screen with no file", async () => {
    await launch();
    await waitFor(() => !document.querySelector("#welcome").hidden, [], "the welcome screen");
    assert.equal(await $('[data-toolbar-item="print"]').isEnabled(), false);
    assert.equal(await browser.getTitle(), "Simpler PDF");
    await screenshot("00-welcome");
  });

  it("opens a file from the command line at full width with the sidebar collapsed", async () => {
    await launch(sample);
    await waitForRender();
    await waitFor(() => document.title === "Simple PDF Sample — Simpler PDF", [], "the document title");
    assert.equal(await text(".page-total"), "of 5");
    assert.equal(await value(".zoom-select"), "page-width");
    assert.equal(await browser.execute(() => document.querySelector("#sidebar").getBoundingClientRect().width), 0);

    const { pageWidth, containerWidth } = await browser.execute(() => ({
      pageWidth: document.querySelector('.page[data-page-number="1"]').getBoundingClientRect().width,
      containerWidth: document.querySelector(".viewer-container:not([hidden])").clientWidth,
    }));
    assert.ok(pageWidth > containerWidth * 0.9, `page ${pageWidth}px should fill container ${containerWidth}px`);

    // Text layer is present, so text is selectable and searchable.
    await waitFor(() => !!document.querySelector('.page[data-page-number="1"] .textLayer span'), [], "the text layer");
    await screenshot("01-full-width");
  });

  it("sidebar shows bookmarks, thumbnails and comments and navigates", async () => {
    await launch(sample);
    await waitForRender();
    await press("F4");
    await waitFor(() => document.querySelector("#sidebar").getBoundingClientRect().width > 100, [], "the sidebar to open");

    // Fit-width re-flows when the sidebar takes space.
    await waitFor(() => {
      const page = document.querySelector('.page[data-page-number="1"]');
      return page.getBoundingClientRect().width <= document.querySelector(".viewer-container:not([hidden])").clientWidth;
    }, [], "the page to fit next to the sidebar");

    assert.deepEqual(await texts(".outline-link"), ["Chapter 1", "Introduction", "Chapter 2", "Chapter 3", "Chapter 4", "Chapter 5"]);
    await screenshot("02-bookmarks");
    await $(".outline-link=Chapter 4").click();
    await waitForPage(4);

    await $('.sidebar-tab[data-panel="thumbnails"]').click();
    await waitFor(() => !!document.querySelector(".thumb canvas"), [], "thumbnails");
    assert.equal(await count(".thumb"), 5);
    await $('.thumb[data-page="2"]').click();
    await waitForPage(2);
    await screenshot("03-thumbnails");

    await $('.sidebar-tab[data-panel="comments"]').click();
    await waitFor(() => !!document.querySelector(".comment-card"), [], "comments");
    assert.deepEqual(await texts(".comment-text"), ["Reviewer note on page 1", "Reviewer note on page 3"]);
    assert.match(await text(".comment-meta"), /Alice Reviewer/);
    await (await $$(".comment-card"))[1].click();
    await waitForPage(3);
    await screenshot("04-comments");

    await press("F4");
    await waitFor(() => document.querySelector("#sidebar").getBoundingClientRect().width === 0, [], "the sidebar to close");
  });

  it("page navigation and zoom controls", async () => {
    await launch(sample);
    await waitForRender();
    await $(".page-input").setValue("5");
    await press("Enter");
    await waitForPage(5);
    await browser.execute(() => document.activeElement.blur());
    await press("Home");
    await waitForPage(1);

    const zoom = (expected) => waitFor((z) => document.querySelector(".zoom-select").value === z, [expected], `zoom ${expected}`);
    await press("Control", "1");
    await zoom("page-actual");
    await press("Control", "=");
    await zoom("custom");
    await $(".zoom-select").selectByAttribute("value", "2");
    await zoom("2");
    await press("Control", "2");
    await zoom("page-width");
  });

  it("find highlights matches and jumps to them", async () => {
    await launch(sample);
    await waitForRender();
    await press("Control", "f");
    await waitFor(() => !document.querySelector(".find-bar").hidden, [], "the find bar");
    await browser.keys("zebracorn");
    await waitFor(() => document.querySelector(".find-status").textContent === "1 of 1", [], "one match");
    await waitFor(() => !!document.querySelector('.page[data-page-number="2"] .textLayer .highlight.selected'), [], "the match highlighted on page 2");
    await screenshot("05-find");
    await press("Escape");
    await waitFor(() => document.querySelector(".find-bar").hidden, [], "the find bar to close");
  });
});
