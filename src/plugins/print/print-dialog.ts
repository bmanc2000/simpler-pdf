import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PrinterInfo } from "../../host/types";
import { h } from "../../ui/dom";
import { pdfjsLib } from "../../viewer/pdfjs";
import type { PageSize } from "./layout";
import { selectPages, type PageSelection, type PageSubset } from "./page-ranges";
import { defaultPaper, layoutSheets, PAGES_PER_SHEET, PAPER_SIZES, type LayoutSettings, type Orientation, type PaperId, type SheetLayout, type Sizing } from "./sheet-layout";

export interface PrintSettings extends LayoutSettings {
  /** Printer name; "" means the system default. */
  printer: string;
  copies: number;
  collate: boolean;
  duplex: "simplex" | "longEdge" | "shortEdge";
  grayscale: boolean;
  /** Include comments, stamps and filled-in form fields. */
  annotations: boolean;
  pageBorders: boolean;
  selection: PageSelection;
  range: string;
  subset: PageSubset;
  reverse: boolean;
}

export interface PrintDialogResult {
  settings: PrintSettings;
  pages: number[];
  layout: SheetLayout;
  /** The user chose "Use system dialog…" instead of printing directly. */
  useSystemDialog: boolean;
}

export interface PrintDialogOptions {
  pdf: PDFDocumentProxy;
  sizes: PageSize[];
  currentPage: number;
  printers: PrinterInfo[];
  /** False in a browser, where printer, copies and two-sided printing can't be set from the page. */
  canConfigurePrinter: boolean;
  container?: HTMLElement;
}

const STORAGE_KEY = "simple-pdf.print-settings";
/** Settings remembered between prints; page choice and copies start fresh each time. */
const REMEMBERED: (keyof PrintSettings)[] = ["printer", "collate", "duplex", "grayscale", "annotations", "pageBorders", "paper", "sizing", "customScale", "pagesPerSheet", "orientation"];

export function defaultSettings(): PrintSettings {
  const settings: PrintSettings = {
    printer: "",
    copies: 1,
    collate: true,
    duplex: "simplex",
    grayscale: false,
    annotations: true,
    pageBorders: false,
    paper: defaultPaper(),
    sizing: "fit",
    customScale: 100,
    pagesPerSheet: 2,
    orientation: "auto",
    selection: "all",
    range: "",
    subset: "all",
    reverse: false,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    for (const key of REMEMBERED) if (key in saved && typeof saved[key] === typeof settings[key]) (settings as unknown as Record<string, unknown>)[key] = saved[key];
  } catch {
    // Storage unavailable or corrupt: defaults are fine.
  }
  if (!(settings.paper in PAPER_SIZES)) settings.paper = defaultPaper();
  return settings;
}

function remember(settings: PrintSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(REMEMBERED.map((key) => [key, settings[key]]))));
  } catch {
    // Not critical.
  }
}

type Choice<T extends string | number> = { value: T; label: string };

function radioGroup<T extends string>(name: string, choices: Choice<T>[], current: T, onChange: (value: T) => void): HTMLElement {
  const group = h("div", { class: "pd-radios", role: "radiogroup" });
  for (const choice of choices) {
    const input = h("input", { type: "radio", name, value: choice.value, checked: choice.value === current });
    input.addEventListener("change", () => input.checked && onChange(choice.value));
    group.append(h("label", { class: "pd-radio" }, input, choice.label));
  }
  return group;
}

function select<T extends string | number>(choices: Choice<T>[], current: T, onChange: (value: T) => void, label: string): HTMLSelectElement {
  const el = h("select", { class: "pd-select", "aria-label": label });
  for (const choice of choices) el.append(h("option", { value: String(choice.value), selected: choice.value === current }, choice.label));
  el.addEventListener("change", () => onChange(choices.find((c) => String(c.value) === el.value)!.value));
  return el;
}

function checkbox(label: string, checked: boolean, onChange: (checked: boolean) => void): { label: HTMLLabelElement; input: HTMLInputElement } {
  const input = h("input", { type: "checkbox", checked });
  input.addEventListener("change", () => onChange(input.checked));
  return { label: h("label", { class: "pd-check" }, input, label), input };
}

function section(title: string, ...children: (Node | null)[]): HTMLElement {
  return h("fieldset", { class: "pd-section" }, h("legend", {}, title), ...children);
}

/** Opens the print dialog; resolves with what to print, or null if cancelled. */
export function showPrintDialog(options: PrintDialogOptions): Promise<PrintDialogResult | null> {
  const { pdf, sizes, printers } = options;
  const settings = defaultSettings();
  if (settings.printer && !printers.some((p) => p.name === settings.printer)) settings.printer = "";
  let sheetIndex = 0;
  let current: { pages: number[]; layout: SheetLayout } | null = null;

  return new Promise((resolve) => {
    // ----- Printer -----
    const printerChoices: Choice<string>[] = [
      { value: "", label: "System default printer" },
      ...printers.map((p) => ({ value: p.name, label: p.displayName + (p.isDefault ? " (default)" : "") })),
    ];
    const copies = h("input", { type: "number", class: "pd-number", min: 1, max: 999, value: settings.copies, "aria-label": "Copies" });
    const collate = checkbox("Collate", settings.collate, (v) => (settings.collate = v));
    copies.addEventListener("input", () => {
      settings.copies = Math.min(999, Math.max(1, Math.floor(Number(copies.value) || 1)));
      collate.input.disabled = settings.copies < 2;
    });
    collate.input.disabled = settings.copies < 2;
    const grayscale = checkbox("Print in grayscale (black and white)", settings.grayscale, (v) => {
      settings.grayscale = v;
      update();
    });
    const printerSection = options.canConfigurePrinter
      ? section(
          "Printer",
          h("div", { class: "pd-row" }, h("span", { class: "pd-label" }, "Printer"), select(printerChoices, settings.printer, (v) => (settings.printer = v), "Printer")),
          h("div", { class: "pd-row" }, h("span", { class: "pd-label" }, "Copies"), copies, collate.label),
          grayscale.label,
        )
      : h("p", { class: "pd-note" }, "Printer, copies, two-sided and color options are chosen in the browser’s print dialog after this step.");

    // ----- Pages -----
    const rangeInput = h("input", { type: "text", class: "pd-text", placeholder: `e.g. 1-3, 5 (1–${pdf.numPages})`, value: settings.range, "aria-label": "Pages" });
    const rangeError = h("div", { class: "pd-error", role: "alert" });
    const pagesRadios = radioGroup<PageSelection>(
      "pd-pages",
      [
        { value: "all", label: `All (${pdf.numPages})` },
        { value: "current", label: `Current page (${options.currentPage})` },
        { value: "range", label: "Pages" },
      ],
      settings.selection,
      (v) => {
        settings.selection = v;
        if (v === "range") rangeInput.focus();
        update();
      },
    );
    pagesRadios.lastElementChild!.append(rangeInput);
    rangeInput.addEventListener("focus", () => {
      settings.selection = "range";
      pagesRadios.querySelector<HTMLInputElement>('input[value="range"]')!.checked = true;
    });
    rangeInput.addEventListener("input", () => {
      settings.range = rangeInput.value;
      update();
    });
    const moreOptions = h(
      "details",
      { class: "pd-more" },
      h("summary", {}, "More options"),
      h(
        "div",
        { class: "pd-row" },
        h("span", { class: "pd-label" }, "Odd or even"),
        select<PageSubset>(
          [
            { value: "all", label: "All pages in range" },
            { value: "odd", label: "Odd pages only" },
            { value: "even", label: "Even pages only" },
          ],
          settings.subset,
          (v) => {
            settings.subset = v;
            update();
          },
          "Odd or even pages",
        ),
      ),
      checkbox("Reverse pages", settings.reverse, (v) => {
        settings.reverse = v;
        update();
      }).label,
    );
    const pagesSection = section("Pages to Print", pagesRadios, rangeError, moreOptions);

    // ----- Sizing -----
    const sizePane = h("div", { class: "pd-pane" });
    const multiplePane = h("div", { class: "pd-pane" });
    const customScale = h("input", { type: "number", class: "pd-number", min: 1, max: 1000, value: settings.customScale, "aria-label": "Custom scale" });
    customScale.addEventListener("input", () => {
      settings.customScale = Math.min(1000, Math.max(1, Number(customScale.value) || 100));
      if (settings.sizing !== "custom") {
        settings.sizing = "custom";
        sizePane.querySelector<HTMLInputElement>('input[value="custom"]')!.checked = true;
      }
      update();
    });
    const sizeRadios = radioGroup<Sizing>(
      "pd-sizing",
      [
        { value: "fit", label: "Fit" },
        { value: "actual", label: "Actual size" },
        { value: "shrink", label: "Shrink oversized pages" },
        { value: "custom", label: "Custom scale" },
      ],
      settings.sizing === "multiple" ? "fit" : settings.sizing,
      (v) => {
        settings.sizing = v;
        update();
      },
    );
    sizeRadios.lastElementChild!.append(customScale, " %");
    sizePane.append(sizeRadios);
    multiplePane.append(
      h(
        "div",
        { class: "pd-row" },
        h("span", { class: "pd-label" }, "Pages per sheet"),
        select(
          PAGES_PER_SHEET.map((n) => ({ value: n, label: String(n) })),
          settings.pagesPerSheet,
          (v) => {
            settings.pagesPerSheet = v;
            update();
          },
          "Pages per sheet",
        ),
      ),
      checkbox("Print page border", settings.pageBorders, (v) => {
        settings.pageBorders = v;
        update();
      }).label,
    );
    const modeButtons = ["Size", "Multiple"].map((label) => h("button", { type: "button", class: "pd-mode", "aria-pressed": "false" }, label));
    let lastSingleSizing: Sizing = settings.sizing === "multiple" ? "fit" : settings.sizing;
    const showMode = (multiple: boolean) => {
      modeButtons[0].setAttribute("aria-pressed", String(!multiple));
      modeButtons[1].setAttribute("aria-pressed", String(multiple));
      sizePane.hidden = multiple;
      multiplePane.hidden = !multiple;
    };
    modeButtons[0].addEventListener("click", () => {
      settings.sizing = lastSingleSizing;
      showMode(false);
      update();
    });
    modeButtons[1].addEventListener("click", () => {
      if (settings.sizing !== "multiple") lastSingleSizing = settings.sizing;
      settings.sizing = "multiple";
      showMode(true);
      update();
    });
    showMode(settings.sizing === "multiple");
    const sizingSection = section("Page Sizing & Handling", h("div", { class: "pd-modes" }, ...modeButtons), sizePane, multiplePane);

    // ----- Paper, sides, orientation, comments -----
    const paperSelect = select(
      (Object.keys(PAPER_SIZES) as PaperId[]).map((id) => ({ value: id, label: PAPER_SIZES[id].label })),
      settings.paper,
      (v) => {
        settings.paper = v;
        update();
      },
      "Paper size",
    );
    const duplexOn = checkbox("Print on both sides of paper", settings.duplex !== "simplex", (v) => {
      settings.duplex = v ? (flip.querySelector<HTMLInputElement>("input:checked")?.value as PrintSettings["duplex"]) || "longEdge" : "simplex";
      for (const input of flip.querySelectorAll("input")) input.disabled = !v;
    });
    const flip = radioGroup<"longEdge" | "shortEdge">(
      "pd-flip",
      [
        { value: "longEdge", label: "Flip on long edge" },
        { value: "shortEdge", label: "Flip on short edge" },
      ],
      settings.duplex === "shortEdge" ? "shortEdge" : "longEdge",
      (v) => {
        if (settings.duplex !== "simplex") settings.duplex = v;
      },
    );
    flip.classList.add("pd-indent");
    for (const input of flip.querySelectorAll("input")) input.disabled = settings.duplex === "simplex";
    const orientation = radioGroup<Orientation>(
      "pd-orientation",
      [
        { value: "auto", label: "Auto" },
        { value: "portrait", label: "Portrait" },
        { value: "landscape", label: "Landscape" },
      ],
      settings.orientation,
      (v) => {
        settings.orientation = v;
        update();
      },
    );
    orientation.classList.add("pd-inline");
    const annotations = select<"yes" | "no">(
      [
        { value: "yes", label: "Document and markups" },
        { value: "no", label: "Document only (no comments or form fields)" },
      ],
      settings.annotations ? "yes" : "no",
      (v) => {
        settings.annotations = v === "yes";
        thumbs.clear();
        update();
      },
      "Comments and forms",
    );
    const paperSection = section(
      "Paper",
      h("div", { class: "pd-row" }, h("span", { class: "pd-label" }, "Paper size"), paperSelect),
      options.canConfigurePrinter ? duplexOn.label : null,
      options.canConfigurePrinter ? flip : null,
      h("div", { class: "pd-row" }, h("span", { class: "pd-label" }, "Orientation"), orientation),
    );
    const commentsSection = section("Comments & Forms", annotations);

    // ----- Preview -----
    const previewInfo = h("div", { class: "pd-preview-info" });
    const canvas = h("canvas", { class: "pd-preview-canvas" });
    const prevSheet = h("button", { type: "button", class: "button", "aria-label": "Previous sheet" }, "‹");
    const nextSheet = h("button", { type: "button", class: "button", "aria-label": "Next sheet" }, "›");
    const sheetLabel = h("span", { class: "pd-sheet-label" });
    prevSheet.addEventListener("click", () => {
      sheetIndex = Math.max(0, sheetIndex - 1);
      void drawPreview();
    });
    nextSheet.addEventListener("click", () => {
      sheetIndex = Math.min((current?.layout.sheets.length ?? 1) - 1, sheetIndex + 1);
      void drawPreview();
    });
    const preview = h("div", { class: "pd-preview" }, previewInfo, h("div", { class: "pd-preview-stage" }, canvas), h("div", { class: "pd-preview-nav" }, prevSheet, sheetLabel, nextSheet));

    // ----- Buttons -----
    const printButton = h("button", { type: "submit", class: "button button-primary" }, "Print");
    const cancelButton = h("button", { type: "button", class: "button" }, "Cancel");
    const systemButton = h("button", { type: "button", class: "button pd-system" }, "Use system dialog…");

    const form = h(
      "form",
      { class: "print-dialog", "aria-label": "Print" },
      h("h2", { class: "modal-title" }, "Print"),
      h("div", { class: "pd-body" }, h("div", { class: "pd-settings" }, printerSection, pagesSection, sizingSection, paperSection, commentsSection), preview),
      h("div", { class: "pd-actions" }, options.canConfigurePrinter ? systemButton : h("span"), h("span", { class: "pd-spacer" }), cancelButton, printButton),
    );
    const backdrop = h("div", { class: "modal-backdrop" }, form);

    // ----- Behaviour -----
    const thumbs = new Map<number, Promise<HTMLCanvasElement>>();
    const thumbnail = (pageNumber: number) => {
      let thumb = thumbs.get(pageNumber);
      if (!thumb) {
        thumb = (async () => {
          const page = await pdf.getPage(pageNumber);
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: 600 / Math.max(base.width, base.height) });
          const c = h("canvas", { width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) });
          const annotationMode = settings.annotations ? pdfjsLib.AnnotationMode.ENABLE_STORAGE : pdfjsLib.AnnotationMode.DISABLE;
          await page.render({ canvas: c, viewport, intent: "print", annotationMode }).promise;
          return c;
        })();
        thumbs.set(pageNumber, thumb);
      }
      return thumb;
    };

    let drawToken = 0;
    const drawPreview = async () => {
      const token = ++drawToken;
      const sheets = current?.layout.sheets ?? [];
      sheetIndex = Math.min(sheetIndex, Math.max(0, sheets.length - 1));
      prevSheet.disabled = sheetIndex === 0;
      nextSheet.disabled = sheetIndex >= sheets.length - 1;
      sheetLabel.textContent = sheets.length ? `Sheet ${sheetIndex + 1} of ${sheets.length}` : "Nothing to print";
      const paper = current?.layout.paper ?? PAPER_SIZES[settings.paper];
      const box = canvas.parentElement!.getBoundingClientRect();
      const fit = Math.min((box.width - 16) / paper.width, (box.height - 16) / paper.height);
      const dpr = window.devicePixelRatio || 1;
      canvas.style.width = `${paper.width * fit}px`;
      canvas.style.height = `${paper.height * fit}px`;
      canvas.width = Math.round(paper.width * fit * dpr);
      canvas.height = Math.round(paper.height * fit * dpr);
      const placements = sheets[sheetIndex] ?? [];
      const images = await Promise.all(placements.map((p) => thumbnail(p.page)));
      if (token !== drawToken) return;
      const ctx = canvas.getContext("2d")!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(fit * dpr, fit * dpr);
      ctx.filter = settings.grayscale ? "grayscale(1)" : "none";
      placements.forEach((p, i) => {
        ctx.save();
        ctx.translate(p.x, p.y);
        if (p.rotate) {
          ctx.translate(p.width, 0);
          ctx.rotate(Math.PI / 2);
          ctx.drawImage(images[i], 0, 0, p.height, p.width);
        } else {
          ctx.drawImage(images[i], 0, 0, p.width, p.height);
        }
        ctx.restore();
        if (settings.pageBorders && settings.sizing === "multiple") {
          ctx.strokeStyle = "#000";
          ctx.lineWidth = 0.5;
          ctx.strokeRect(p.x, p.y, p.width, p.height);
        }
      });
    };

    function update() {
      try {
        const pages = selectPages(settings, pdf.numPages, options.currentPage);
        if (!pages.length) throw new Error("No pages match these options");
        current = { pages, layout: layoutSheets(sizes, pages, settings) };
        rangeError.textContent = "";
        rangeInput.classList.remove("invalid");
        printButton.disabled = systemButton.disabled = false;
      } catch (error) {
        current = null;
        rangeError.textContent = (error as Error).message;
        rangeInput.classList.toggle("invalid", settings.selection === "range");
        printButton.disabled = systemButton.disabled = true;
      }
      const first = current?.layout.sheets[0]?.[0];
      const paper = PAPER_SIZES[settings.paper];
      const inches = (pt: number) => Math.round((pt / 72) * 100) / 100;
      const scaleText = first && settings.sizing !== "multiple" ? `Scale: ${Math.round(first.scale * 100)}%` : settings.sizing === "multiple" ? `${settings.pagesPerSheet} pages per sheet` : "";
      previewInfo.replaceChildren(h("div", {}, scaleText), h("div", {}, `${inches(paper.width)} × ${inches(paper.height)} in · ${current?.layout.landscape ? "Landscape" : "Portrait"}`));
      void drawPreview();
    }

    const finish = (useSystemDialog: boolean | null) => {
      backdrop.remove();
      window.removeEventListener("keydown", onKey, true);
      if (useSystemDialog === null || !current) return resolve(null);
      remember(settings);
      resolve({ settings: { ...settings }, pages: current.pages, layout: current.layout, useSystemDialog });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
      }
    };
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!printButton.disabled) finish(false);
    });
    cancelButton.addEventListener("click", () => finish(null));
    systemButton.addEventListener("click", () => finish(true));
    window.addEventListener("keydown", onKey, true);

    (options.container ?? document.body).append(backdrop);
    update();
    printButton.focus();
  });
}
