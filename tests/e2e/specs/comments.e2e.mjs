import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { browser, $ } from "@wdio/globals";
import { command, count, fixture, launch, press, screenshot, texts, waitFor, waitForRender } from "../helpers/index.mjs";

/** A copy of sample.pdf to write to (the fixtures stay untouched). */
function scratchCopy() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "simpler-pdf-comments-"));
  const file = path.join(dir, "review.pdf");
  copyFileSync(fixture("sample.pdf"), file);
  return file;
}

async function start(file) {
  await launch(file);
  await waitForRender();
  await browser.execute(() => localStorage.setItem("simpler-pdf.comments.author", "Erin Editor"));
  await waitFor(() => !!document.querySelector('.page[data-page-number="1"] .textLayer span'), [], "the text layer");
}

const commentCards = () => texts(".comment-card .comment-text");

async function typeComment(text) {
  const box = await $(".modal textarea");
  await box.waitForDisplayed();
  await box.setValue(text);
  await $(".modal button[type=submit]").click();
}

/** Drags on page 1 with pointer events, through `points` given as fractions of the page. */
async function drag(points) {
  // Adding a comment reloads the document: wait for page 1 to be drawn again.
  await waitFor(() => !!document.querySelector('.page[data-page-number="1"] .textLayer span'), [], "page 1's text layer");
  return browser.execute((points) => {
    const page = document.querySelector('.page[data-page-number="1"]');
    const container = page.closest(".viewer-container");
    const box = page.getBoundingClientRect();
    const at = ([x, y]) => ({ clientX: box.left + box.width * x, clientY: box.top + box.height * y, bubbles: true, cancelable: true, pointerId: 1, button: 0, isPrimary: true });
    page.querySelector(".textLayer").dispatchEvent(new PointerEvent("pointerdown", at(points[0])));
    for (const point of points.slice(1)) container.dispatchEvent(new PointerEvent("pointermove", at(point)));
    container.dispatchEvent(new PointerEvent("pointerup", at(points[points.length - 1])));
  }, points);
}

describe("comments", () => {
  const file = scratchCopy();

  it("adds comments on selected text, a rectangle and a freehand area, replies, and saves them into the PDF", async () => {
    await start(file);
    const before = readFileSync(file);

    // Selected text: the floating Comment button.
    await browser.execute(() => {
      const span = [...document.querySelectorAll('.page[data-page-number="1"] .textLayer span')].find((s) => s.textContent.trim().length > 8);
      const range = document.createRange();
      range.selectNodeContents(span);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await $(".spdf-selection-comment").waitForDisplayed();
    await $(".spdf-selection-comment").click();
    await typeComment("Please reword this sentence");
    await waitFor(() => [...document.querySelectorAll(".comment-text")].some((e) => e.textContent === "Please reword this sentence"), [], "the text comment in the panel");
    assert.match(await browser.execute(() => document.querySelector(".tab.active").className), /tab-modified/);
    assert.match(await browser.getTitle(), /^• /);

    // A rectangle.
    await command("comments.rectangle");
    await waitFor(() => !!document.querySelector(".viewer-container.spdf-drawing"), [], "the rectangle tool");
    await drag([[0.55, 0.55], [0.7, 0.6], [0.85, 0.7]]);
    await typeComment("Move this box");
    await waitFor(() => [...document.querySelectorAll(".comment-text")].some((e) => e.textContent === "Move this box"), [], "the rectangle comment");

    // A freehand area.
    await command("comments.freehand");
    const circle = Array.from({ length: 40 }, (_, i) => [0.3 + 0.1 * Math.cos((i / 40) * 2 * Math.PI), 0.8 + 0.06 * Math.sin((i / 40) * 2 * Math.PI)]);
    await drag(circle);
    await typeComment("Is this figure current?");
    await waitFor(() => [...document.querySelectorAll(".comment-text")].some((e) => e.textContent === "Is this figure current?"), [], "the freehand comment");
    const meta = await texts(".comment-card .comment-meta");
    assert.ok(meta.some((m) => /^Highlight · Erin Editor/.test(m)), meta.join(" | "));
    assert.ok(meta.some((m) => /^Rectangle · Erin Editor/.test(m)), meta.join(" | "));
    assert.ok(meta.some((m) => /^Freehand · Erin Editor/.test(m)), meta.join(" | "));

    // A reply.
    const card = await $(".comment-card*=Move this box");
    await card.$("[data-action=reply]").click();
    await card.$("textarea").setValue("Done, moved it up");
    await card.$("button[type=submit]").click();
    await waitFor(() => [...document.querySelectorAll(".comment-reply-text")].some((e) => e.textContent === "Done, moved it up"), [], "the reply");
    await screenshot("20-comments");

    // Nothing is written until Save.
    assert.deepEqual(readFileSync(file), before);
    await press("Control", "s");
    await waitFor(() => !document.querySelector(".tab.active").classList.contains("tab-modified"), [], "the tab to be saved");
    const after = readFileSync(file);
    assert.ok(after.length > before.length && after.subarray(0, before.length).equals(before), "saved as an incremental update");
    await browser.pause(800);
    await screenshot("21-comments-saved");
  });

  it("finds the saved comments and the reply thread when the file is opened again", async () => {
    await start(file);
    await browser.execute(() => window.simplePdfApp.sidebar.open("comments"));
    await waitFor(() => document.querySelectorAll(".comment-card").length >= 5, [], "the comments");
    const all = await commentCards();
    for (const expected of ["Reviewer note on page 1", "Please reword this sentence", "Move this box", "Is this figure current?"]) assert.ok(all.includes(expected), all.join(" | "));
    const replies = await browser.execute(() =>
      [...document.querySelectorAll(".comment-card")].filter((c) => c.querySelector(".comment-text")?.textContent === "Move this box").flatMap((c) => [...c.querySelectorAll(".comment-reply-text")].map((e) => e.textContent)),
    );
    assert.deepEqual(replies, ["Done, moved it up"]);
    await screenshot("22-comments-reopened");
    // Replies are listed, not drawn on the page as note icons.
    assert.equal(await count('.annotationLayer section[hidden][data-annotation-id]') >= 1, true);
  });

  it("draws comments in the chosen color, hides them, and moves between them", async () => {
    await start(file);
    await waitFor(() => document.querySelectorAll('.page[data-page-number="1"] .spdf-comment-overlay .spdf-shape').length >= 3, [], "the comments drawn on page 1");
    await browser.pause(500);

    // The app draws them; pdf.js leaves them out of the page image (no red rectangle border in the canvas).
    const pixel = await browser.execute(() => {
      const shape = document.querySelector(".spdf-shape-area");
      const canvas = document.querySelector('.page[data-page-number="1"] canvas');
      const box = shape.getBoundingClientRect();
      const area = canvas.getBoundingClientRect();
      const scale = canvas.width / area.width;
      const [x, y] = [Math.round((box.left - area.left + 1) * scale), Math.round((box.top + box.height / 2 - area.top) * scale)];
      return [...canvas.getContext("2d").getImageData(x - 2, y, 5, 1).data];
    });
    for (let i = 0; i < pixel.length; i += 4) assert.ok(!(pixel[i] > 180 && pixel[i + 1] < 90 && pixel[i + 2] < 90), `red border pixel in the canvas: ${pixel}`);

    // Color: an app setting.
    await $(".spdf-color-button").click();
    await $('.spdf-swatch[aria-label="Blue"]').click();
    assert.equal(await browser.execute(() => getComputedStyle(document.querySelector(".spdf-shape-area")).fill), "rgb(77, 171, 247)");
    assert.equal(await browser.execute(() => getComputedStyle(document.querySelector(".spdf-shape-area")).stroke), "rgb(42, 94, 136)");
    assert.equal(await browser.execute(() => localStorage.getItem("simpler-pdf.comments.color")), "#4dabf7");
    await screenshot("23-comments-blue");

    // Ctrl+Down / Ctrl+Up go from comment to comment.
    const selectedText = () => browser.execute(() => document.querySelector(".comment-card.spdf-card-selected .comment-text")?.textContent ?? null);
    await press("Control", "ArrowDown");
    await waitFor(() => !!document.querySelector(".comment-card.spdf-card-selected"), [], "a selected comment");
    const first = await selectedText();
    await press("Control", "ArrowDown");
    await waitFor((first) => document.querySelector(".comment-card.spdf-card-selected .comment-text")?.textContent !== first, [first], "the next comment");
    const second = await selectedText();
    await press("Control", "ArrowUp");
    await waitFor((first) => document.querySelector(".comment-card.spdf-card-selected .comment-text")?.textContent === first, [first], "back to the first comment");
    await $(".spdf-comment-tools [aria-label='Next Comment']").click();
    await waitFor((second) => document.querySelector(".comment-card.spdf-card-selected .comment-text")?.textContent === second, [second], "the Next button");
    await waitFor(() => document.querySelectorAll(".spdf-shape-selected").length === 1 || !document.querySelector(".comment-card.spdf-card-selected [data-annotation]"), [], "the comment marked on the page");

    // Hidden: nothing drawn, navigation off.
    await $(".spdf-comment-tools [aria-label='Hide Comments']").click();
    assert.equal(await browser.execute(() => getComputedStyle(document.querySelector(".spdf-comment-overlay")).visibility), "hidden");
    assert.equal(await browser.execute(() => document.querySelector(".spdf-comment-tools [aria-label='Next Comment']").disabled), true);
    await press("Control", "ArrowDown");
    assert.equal(await selectedText(), second);
    await browser.pause(800);
    await screenshot("24-comments-hidden");
    await $(".spdf-comment-tools [aria-label='Show Comments']").click();
    assert.equal(await browser.execute(() => getComputedStyle(document.querySelector(".spdf-comment-overlay")).visibility), "visible");
    await browser.execute(() => {
      localStorage.removeItem("simpler-pdf.comments.color");
      localStorage.removeItem("simpler-pdf.comments.visible");
    });
  });

  it("deletes a comment with its replies, and asks before closing with unsaved changes", async () => {
    await start(file);
    await browser.execute(() => window.simplePdfApp.sidebar.open("comments"));
    // One step in the page, so a panel refresh can't swap the card out between finding and clicking it.
    await waitFor(() => {
      const card = [...document.querySelectorAll(".comment-card")].find((c) => c.querySelector(".comment-text")?.textContent === "Move this box");
      card?.querySelector(":scope > .spdf-comment-actions [data-action=delete]")?.click();
      return !!card;
    }, [], "the comment's Delete button");
    await $('[data-choice="delete"]').click();
    await waitFor(
      () =>
        document.querySelector(".tab.active.tab-modified") &&
        document.querySelectorAll(".comment-card").length > 0 &&
        ![...document.querySelectorAll(".comment-text")].some((e) => e.textContent === "Move this box"),
      [],
      "the comment to go",
    );
    assert.equal(await count(".comment-reply-text"), 0);

    // Something else changes the file meanwhile: Save won't overwrite that.
    appendFileSync(file, "\n% changed by another app\n");
    await press("Control", "s");
    await waitFor(() => /changed on disk/.test(document.querySelector(".toast-error")?.textContent ?? ""), [], "Save to refuse");
    assert.match(await browser.execute(() => document.querySelector(".tab.active").className), /tab-modified/);

    await command("file.close");
    await waitFor(() => /Save changes/.test(document.querySelector(".modal-title")?.textContent ?? ""), [], "the save prompt");
    await $('[data-choice="cancel"]').click();
    assert.equal(await count(".tab"), 1, "Cancel keeps the tab");
    await command("file.close");
    await $('[data-choice="discard"]').click();
    await waitFor(() => !document.querySelector("#welcome").hidden, [], "the tab to close");
    assert.ok(readFileSync(file).includes(Buffer.from("Move this box")), "Don't Save leaves the file as it was");
  });

  it("explains that encrypted PDFs can't take comments", async () => {
    await launch(fixture("restricted-owner-only.pdf"));
    await waitForRender();
    await command("comments.rectangle");
    await waitFor(() => /encrypted/.test(document.querySelector(".toast-error")?.textContent ?? ""), [], "the explanation");
    assert.equal(await count(".viewer-container.spdf-drawing"), 0);
  });
});
