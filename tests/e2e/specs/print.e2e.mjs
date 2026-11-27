import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { browser, $ } from "@wdio/globals";
import { fixture, launch, press, screenshot, text, waitFor, waitForRender } from "../helpers/index.mjs";

const sample = fixture("sample.pdf");
const dialog = ".print-dialog";
const sheetLabel = (label) => waitFor((l) => document.querySelector(".pd-sheet-label")?.textContent === l, [label], `"${label}"`);
const printButton = () => $(dialog).$("button=Print");

/**
 * Replaces the host's print call (the step that hands the laid-out sheets to the
 * Rust backend and the printer) with a recorder of the job options and the print
 * DOM. WebDriver can't reach into the backend, so this is the closest check of
 * what would be printed; the real-printer test below covers the rest on Linux.
 */
const interceptPrint = () =>
  browser.execute(() => {
    window.__prints = [];
    window.simplePdfApp.host.print = async (options) => {
      window.__prints.push({
        options: options ?? null,
        sheets: [...document.querySelectorAll("#printContainer .print-sheet")].map((sheet) =>
          [...sheet.querySelectorAll("img")].map((img) => ({ w: parseFloat(img.style.width), h: parseFloat(img.style.height), px: img.naturalWidth })),
        ),
        css: [...document.head.querySelectorAll("style")].map((s) => s.textContent).join("\n"),
        printing: document.body.classList.contains("printing"),
      });
    };
  });

async function waitForPrint(n = 1) {
  await waitFor((n) => window.__prints.length >= n, [n], "the print job", 30000);
  await waitFor(() => !document.body.classList.contains("printing") && !document.querySelector("#printContainer .print-sheet"), [], "the print layout to be cleared");
  return browser.execute((n) => window.__prints[n - 1], n);
}

async function openDialog() {
  await press("Control", "p");
  await $(dialog).waitForDisplayed();
}

describe("printing", () => {
  it("print dialog: pages, two-sided, copies, grayscale, paper — and the job it sends", async () => {
    await launch(sample);
    await waitForRender();
    await interceptPrint();
    await openDialog();
    await sheetLabel("Sheet 1 of 5");
    assert.match(await text(".pd-preview-info"), /Scale: \d+%/);
    await screenshot("08-print-dialog");

    await $(".pd-text").setValue("2-4");
    await sheetLabel("Sheet 1 of 3");
    await $('input[aria-label="Copies"]').setValue("2");
    await $("label*=Print in grayscale").click();
    await $('select[aria-label="Paper size"]').selectByAttribute("value", "a4");
    await $("label*=Print on both sides of paper").click();
    await $("label*=Flip on short edge").click();
    // The preview pages through sheets.
    await $('button[aria-label="Next sheet"]').click();
    assert.equal(await text(".pd-sheet-label"), "Sheet 2 of 3");
    await screenshot("09-print-dialog-options");
    const printer = await browser.execute(() => document.querySelector('select[aria-label="Printer"]')?.value ?? "");
    await printButton().click();

    const job = await waitForPrint();
    const { deviceName, ...options } = job.options;
    assert.deepEqual(options, {
      copies: 2,
      collate: true,
      duplexMode: "shortEdge",
      color: false,
      landscape: false,
      paper: "a4",
      showSystemDialog: false,
      pageSize: { width: 210000, height: 297000 },
    });
    assert.equal(deviceName || "", printer, "the printer chosen in the dialog");
    assert.equal(job.printing, true);
    assert.equal(job.sheets.length, 3, "pages 2-4, one per sheet");
    // Page 3 is landscape: auto orientation turns it to fill the portrait sheet.
    const [p2, p3] = [job.sheets[0][0], job.sheets[1][0]];
    assert.ok(p2.h > p2.w && p3.h > p3.w, "all pages placed portrait");
    assert.ok(p2.px > 2300, `rendered near 300 DPI (${p2.px}px wide)`);
    assert.match(job.css, /size: 595\.2\d*pt 841\.8\d*pt/);
  });

  it("print dialog: multiple pages per sheet, range validation, remembered settings, system dialog, cancel", async () => {
    await launch(sample);
    await waitForRender();
    await interceptPrint();
    await openDialog();

    await $(".pd-text").setValue("9");
    await waitFor(() => /between 1 and 5/.test(document.querySelector(".pd-error")?.textContent ?? ""), [], "the range error");
    assert.equal(await printButton().isEnabled(), false);
    await $(".pd-text").setValue("1-5");
    await $(".pd-mode=Multiple").click();
    await $('select[aria-label="Pages per sheet"]').selectByAttribute("value", "4");
    await $("label*=Print page border").click();
    await sheetLabel("Sheet 1 of 2");
    await screenshot("10-print-multiple");
    await printButton().click();
    const job = await waitForPrint();
    assert.deepEqual(job.sheets.map((s) => s.length), [4, 1]);

    // Settings are remembered; the page choice is not.
    await openDialog();
    assert.equal(await $(".pd-mode=Multiple").getAttribute("aria-pressed"), "true");
    assert.equal(await $('input[name="pd-pages"][value="all"]').isSelected(), true);
    await $(dialog).$("button=Cancel").click();
    await $(dialog).waitForExist({ reverse: true });
    assert.equal(await browser.execute(() => window.__prints.length), 1, "cancel prints nothing");

    // "Use system dialog…" asks the backend for the OS dialog, pre-filled with the chosen settings.
    await openDialog();
    await $(".pd-system").click();
    const systemJob = await waitForPrint(2);
    assert.equal(systemJob.options.showSystemDialog, true);
    assert.equal(systemJob.sheets.length, 2);
  });

  // Real printing through CUPS, set up by tests/e2e/setup-virtual-printer.sh (CI does this).
  const printer = process.env.E2E_PRINTER;
  (printer && process.platform === "linux" ? it : it.skip)(`prints to a real printer (${printer || "E2E_PRINTER"}) with copies, two-sided and grayscale`, async () => {
    const jobs = () => execFileSync("lpstat", ["-W", "completed", "-o", printer], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
    const before = jobs().length;
    await launch(sample);
    await waitForRender();
    await openDialog();
    await $('select[aria-label="Printer"]').selectByAttribute("value", printer);
    // Two pages keep the virtual printer's (slow, Ghostscript-based) conversion short.
    await $(".pd-text").setValue("1-2");
    await $('input[aria-label="Copies"]').setValue("2");
    await $("label*=Print in grayscale").click();
    await $("label*=Print on both sides of paper").click();
    await $("label*=Flip on short edge").click();
    await printButton().click();
    await $(dialog).waitForExist({ reverse: true });
    await browser.waitUntil(async () => jobs().length > before, {
      timeout: 90000,
      interval: 500,
      timeoutMsg: `the job never completed (queue: ${execFileSync("lpstat", ["-o"], { encoding: "utf8" }) || "empty"})`,
    });
    const jobId = jobs().at(-1).split(/\s+/)[0].split("-").pop();
    const attributes = execFileSync("ipptool", ["-tv", `ipp://localhost/jobs/${jobId}`, "get-job-attributes.test"], { encoding: "utf8" });
    assert.match(attributes, /copies \(integer\) = 2/);
    assert.match(attributes, /Duplex \(nameWithoutLanguage\) = DuplexTumble/);
    assert.match(attributes, /ColorModel \(nameWithoutLanguage\) = Gray/);
  });
});
