import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Plugin } from "../../core/plugin";
import type { PrintJobOptions } from "../../host/types";
import type { PageSize } from "./layout";
import { showPrintDialog, type PrintDialogResult } from "./print-dialog";
import { pageSizes, preparePrint, PrintCancelledError } from "./print-service";
import { PAPER_SIZES } from "./sheet-layout";

/** Printer settings for Chromium. Paper is given portrait plus a landscape flag. */
export function jobOptions({ settings, layout }: PrintDialogResult): PrintJobOptions {
  return {
    deviceName: settings.printer || undefined,
    copies: settings.copies,
    collate: settings.collate,
    duplexMode: settings.duplex,
    color: !settings.grayscale,
    landscape: layout.landscape,
    paper: settings.paper,
    pageSize: { ...PAPER_SIZES[settings.paper].microns },
  };
}

/** File > Print: the print dialog, then rendering and sending the job to the printer. */
export const printPlugin: Plugin = {
  id: "simple-pdf.print",
  name: "Print",
  activate({ viewer, commands, toolbar, host, overlays, workspace, subscriptions }) {
    let busy = false;
    const sizeCache = new WeakMap<PDFDocumentProxy, Promise<PageSize[]>>();

    // Tracked until the printer (or the system's dialog) has the job: an update that restarted
    // the app before would cut it short. No dialog of ours is open during that last part.
    const print = async () => {
      const doc = viewer.document;
      const container = document.getElementById("printContainer");
      if (!doc || !container || busy) return;
      busy = true;
      try {
        let sizes = sizeCache.get(doc.pdf);
        if (!sizes) sizeCache.set(doc.pdf, (sizes = pageSizes(doc.pdf)));
        const [pageSizeList, printers] = await Promise.all([sizes, host.getPrinters().catch(() => [])]);
        const choice = await showPrintDialog({
          pdf: doc.pdf,
          sizes: pageSizeList,
          currentPage: viewer.currentPage,
          printers,
          canConfigurePrinter: host.kind === "tauri",
        });
        if (!choice) return;

        const abort = new AbortController();
        const progress = overlays.progress("Preparing document for printing…", () => abort.abort());
        try {
          const cleanup = await preparePrint(doc.pdf, container, choice.layout, {
            annotations: choice.settings.annotations,
            pageBorders: choice.settings.pageBorders && choice.settings.sizing === "multiple",
            signal: abort.signal,
            onProgress: (done, total) => progress.update(done / total, `Page ${done} of ${total}`),
          });
          progress.close();
          try {
            // "Use system dialog…" opens the OS dialog pre-filled with these settings.
            await host.print({ ...jobOptions(choice), showSystemDialog: choice.useSystemDialog });
          } finally {
            cleanup();
          }
        } finally {
          progress.close();
        }
      } catch (error) {
        if (!(error instanceof PrintCancelledError)) {
          console.error(error);
          overlays.toast((error as Error).message || "Printing failed", "error");
        }
      } finally {
        busy = false;
      }
    };

    subscriptions.add(commands.register({ id: "file.print", title: "Print…", keybindings: ["Mod+P"], allowInInput: true, isEnabled: () => !!viewer.document && !busy, run: () => workspace.pendingWork.track(print(), "printing") }));
    subscriptions.add(toolbar.addButton({ id: "print", section: "end", order: 20, icon: "print", command: "file.print" }));
  },
};
