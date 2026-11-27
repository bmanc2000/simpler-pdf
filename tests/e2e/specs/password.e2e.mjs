import assert from "node:assert/strict";
import { browser, $ } from "@wdio/globals";
import { count, fixture, launch, openFromSecondInstance, press, text, waitFor, waitForRender, waitForTotal } from "../helpers/index.mjs";

const passwordInput = ".modal input[type=password]";
const modalTitle = (title) => waitFor((t) => document.querySelector(".modal-title")?.textContent === t, [title], `the "${title}" prompt`);

async function enterPassword(password) {
  await $(passwordInput).waitForDisplayed();
  await $(passwordInput).setValue(password);
  await press("Enter");
}

describe("password-protected PDFs", () => {
  for (const { file, password, pages, label } of [
    { file: "protected.pdf", password: "secret", pages: 1, label: "RC4 (legacy)" },
    { file: "protected-aes128.pdf", password: "secret", pages: 5, label: "AES-128" },
    { file: "protected-aes256.pdf", password: "pässwörd", pages: 5, label: "AES-256, non-ASCII password" },
  ]) {
    it(`opens after a wrong attempt: ${label}`, async () => {
      await launch(fixture(file));
      await modalTitle("Password required");
      assert.match(await text(".modal-message"), new RegExp(file.replace(".", "\\.")));
      await enterPassword("wrong");
      await modalTitle("Incorrect password");
      await enterPassword(password);
      await waitForRender();
      assert.equal(await text(".page-total"), `of ${pages}`);
      assert.equal(await count(".modal"), 0);
    });
  }

  it("the owner password also unlocks it, and its content is searchable and printable", async () => {
    await launch(fixture("protected-aes256.pdf"));
    await enterPassword("owner-256");
    await waitForRender();
    await waitFor(() => !!document.querySelector('.page[data-page-number="1"] .textLayer span'), [], "the text layer");
    await press("Control", "f");
    await browser.keys("zebracorn");
    await waitFor(() => document.querySelector(".find-status").textContent === "1 of 1", [], "one match");
    await press("Escape");
    assert.equal(await $('[data-toolbar-item="print"]').isEnabled(), true);
  });

  it("cancelling the prompt leaves the app usable and the file can be opened again", async () => {
    const file = fixture("protected-aes128.pdf");
    await launch(file);
    await $(passwordInput).waitForDisplayed();
    await $(".modal").$("button=Cancel").click();
    await waitFor(() => !document.querySelector("#welcome").hidden, [], "the welcome screen");
    assert.equal(await count(".toast-error"), 0, "cancelling is not an error");
    assert.equal(await browser.getTitle(), "Simpler PDF");

    // Open the same file again, as "Open with" delivers it.
    openFromSecondInstance([file]);
    await enterPassword("secret");
    await waitForRender();
    assert.equal(await text(".page-total"), "of 5");
  });

  it("a PDF with only an owner password (permissions) opens without prompting", async () => {
    await launch(fixture("restricted-owner-only.pdf"));
    await waitForRender();
    assert.equal(await count(".modal"), 0);
    await waitForTotal(5);
  });
});
