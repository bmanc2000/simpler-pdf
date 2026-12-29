import { afterEach, expect, it, vi } from "vitest";
import { CommandRegistry } from "../../src/core/commands";
import { DisposableStore } from "../../src/core/disposable";
import { PendingWork } from "../../src/core/pending-work";
import { printPlugin } from "../../src/plugins/print";

vi.mock("../../src/plugins/print/print-dialog", () => ({
  showPrintDialog: async () => ({ settings: { paper: "a4", copies: 1 }, layout: { landscape: false }, useSystemDialog: true }),
}));
vi.mock("../../src/plugins/print/print-service", () => ({
  pageSizes: async () => [],
  preparePrint: async () => () => {},
  PrintCancelledError: class extends Error {},
}));

afterEach(() => vi.unstubAllGlobals());

function setup(print: () => Promise<void>) {
  vi.stubGlobal("document", { getElementById: () => ({}) });
  const commands = new CommandRegistry();
  const pendingWork = new PendingWork();
  const progress = { update: vi.fn(), close: vi.fn() };
  printPlugin.activate({
    viewer: { document: { pdf: {} }, currentPage: 1 },
    host: { kind: "tauri", getPrinters: async () => [], print: vi.fn(print) },
    overlays: { progress: () => progress, toast: vi.fn() },
    toolbar: { addButton: () => ({ dispose() {} }) },
    workspace: { pendingWork },
    subscriptions: new DisposableStore(),
    commands,
  } as never);
  void commands.execute("file.print");
  return { pendingWork, progress };
}

it("counts as under way until the printer, or the system's print dialog, is done with it", async () => {
  let done!: () => void;
  const { pendingWork, progress } = setup(() => new Promise((resolve) => (done = resolve)));
  expect(pendingWork.busy()).toBe("printing");
  // Our own dialogs are gone by now, so nothing else tells that a job is on its way.
  await vi.waitFor(() => expect(progress.close).toHaveBeenCalled());
  expect(pendingWork.busy()).toBe("printing");
  done();
  await pendingWork.settled();
  expect(pendingWork.busy()).toBeNull();
});

it("is over when printing fails", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { pendingWork } = setup(() => Promise.reject(new Error("No printer")));
  await pendingWork.settled();
  expect(pendingWork.busy()).toBeNull();
  error.mockRestore();
});
