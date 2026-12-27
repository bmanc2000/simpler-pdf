import { describe, expect, it, vi } from "vitest";
import { CommandRegistry } from "../../src/core/commands";
import { PendingWork } from "../../src/core/pending-work";
import { prepareForUpdate, type PrepareSteps } from "../../src/core/prepare-update";
import type { UpdateBridge, UpdateInfo, UpdateProgress } from "../../src/host/types";
import { dialogView, UpdateController } from "../../src/plugins/updates/model";
import { parseNotes } from "../../src/plugins/updates/notes";

const update: UpdateInfo = { currentVersion: "1.3.1", version: "1.4.0", notes: "- Faster.", releaseUrl: "https://example.com/v1.4.0" };
const idle: UpdateProgress = { phase: "idle" };

function setup(patch: Partial<UpdateBridge> = {}) {
  const none = { dispose() {} };
  const bridge: UpdateBridge = {
    status: async () => ({ update: null, progress: idle }),
    checkAtStartup: async () => {},
    check: async () => ({ status: "available", update }),
    install: async () => ({ reason: null }),
    cancel: vi.fn(),
    onFound: () => none,
    onProgress: () => none,
    onPrepare: () => none,
    onRelease: () => none,
    arrivals: async () => {},
    ...patch,
  };
  const changed = vi.fn();
  const controller = new UpdateController(bridge, changed);
  const view = () => controller.dialog && dialogView(controller.dialog, controller.progress);
  return { controller, bridge, changed, view };
}
const actions = (view: ReturnType<ReturnType<typeof setup>["view"]>) => view?.actions.map((action) => action.id);

describe("update indicator", () => {
  it("shows what another window or the startup check found, without opening anything", async () => {
    const { controller } = setup({ status: async () => ({ update, progress: idle }) });
    await controller.load();
    expect(controller.update).toBe(update);
    expect(controller.dialog).toBeNull();
    controller.onFound(null);
    expect(controller.update).toBeNull();
    controller.onFound(update);
    expect(controller.dialog).toBeNull();
  });

  it("keeps what was found while the status was on its way", async () => {
    const { controller } = setup();
    const loading = controller.load();
    controller.onFound(update);
    await loading;
    expect(controller.update).toBe(update);
  });

  it("stays silent when the check at startup fails", async () => {
    const { controller, changed } = setup({ checkAtStartup: () => Promise.reject("Couldn’t reach GitHub.") });
    await controller.checkAtStartup();
    expect(changed).not.toHaveBeenCalled();
    expect(controller.dialog).toBeNull();
  });
});

describe("update dialog", () => {
  it("shows versions, notes and the choices", () => {
    const { controller, view } = setup();
    controller.onFound(update);
    controller.show();
    expect(view()).toMatchObject({ versions: { current: "1.3.1", next: "1.4.0" }, notes: "- Faster.", releaseUrl: update.releaseUrl, showStartupSetting: true });
    expect(actions(view())).toEqual(["close", "install"]);
    controller.close();
    expect(view()).toBeNull();
    expect(controller.update).toBe(update);
  });

  it("a manual check reports every outcome", async () => {
    const { controller, view } = setup({ check: async () => ({ status: "current", currentVersion: "1.3.1" }) });
    const checking = controller.check();
    expect(view()?.title).toMatch(/Checking/);
    await checking;
    expect(view()?.title).toMatch(/up to date/);

    const failing = setup({ check: () => Promise.reject("Couldn’t reach GitHub.") });
    await failing.controller.check();
    expect(failing.view()).toMatchObject({ error: "Couldn’t reach GitHub." });
    expect(actions(failing.view())).toEqual(["close", "releases"]);

    const unavailable = setup({ check: async () => ({ status: "unavailable", currentVersion: "1.3.1", reason: "This copy isn’t installed." }) });
    await unavailable.controller.check();
    expect(unavailable.view()).toMatchObject({ message: "This copy isn’t installed." });
    expect(actions(unavailable.view())).toEqual(["close", "releases"]);
  });

  it("doesn't come back when it was closed during the check", async () => {
    const { controller } = setup();
    const checking = controller.check();
    controller.close();
    await checking;
    expect(controller.dialog).toBeNull();
  });

  it("installs only what it shows, and shows the progress", async () => {
    let finish!: (result: { reason: string | null }) => void;
    const install = vi.fn(() => new Promise<{ reason: string | null }>((resolve) => (finish = resolve)));
    const { controller, bridge, view } = setup({ install });
    await controller.install();
    expect(install).not.toHaveBeenCalled();

    controller.onFound(update);
    controller.show();
    const installing = controller.install();
    void controller.install();
    expect(install).toHaveBeenCalledExactlyOnceWith("1.4.0");
    controller.onProgress({ phase: "downloading", downloaded: 1_000_000, total: 4_000_000 });
    expect(view()).toMatchObject({ progress: { fraction: 0.25, label: "Downloading: 1.0 of 4.0 MB" }, closable: false });
    expect(actions(view())).toEqual(["cancel"]);
    controller.cancel();
    expect(bridge.cancel).toHaveBeenCalled();
    controller.onProgress({ phase: "installing" });
    expect(actions(view())).toEqual([]);

    finish({ reason: null });
    await installing;
    expect(view()?.notice).toMatch(/wasn’t installed. Nothing was changed/);
    expect(actions(view())).toEqual(["close", "install"]);
  });

  it("says why it was called off, and offers the Releases page after a failure", async () => {
    const off = setup({ install: async () => ({ reason: "A dialog is open." }) });
    off.controller.onFound(update);
    off.controller.show();
    await off.controller.install();
    expect(off.view()?.notice).toContain("A dialog is open.");

    const failed = setup({ install: () => Promise.reject("The download failed.") });
    failed.controller.onFound(update);
    failed.controller.show();
    await failed.controller.install();
    expect(failed.view()).toMatchObject({ error: "The download failed.", closable: true });
    expect(actions(failed.view())).toEqual(["close", "releases", "install"]);
  });

  it("shows an update another window started, and doesn't start a second", async () => {
    const install = vi.fn(async () => ({ reason: null }));
    const { controller, view } = setup({ install });
    controller.onFound(update);
    controller.onProgress({ phase: "downloading", downloaded: 5, total: null });
    await controller.check();
    expect(view()?.progress).toEqual({ fraction: null, label: "Downloading: 0.0 MB" });
    await controller.install();
    expect(install).not.toHaveBeenCalled();
  });
});

describe("release notes", () => {
  it("reads bullets, headings and wrapped lines", () => {
    expect(parseNotes("### New\r\n\r\n- **Fast** `x`,\r\n  and *small*\n* See [the page](https://example.com)\n\nBye.")).toEqual([
      { type: "heading", text: "New" },
      { type: "item", text: "Fast x, and small" },
      { type: "item", text: "See the page" },
      { type: "text", text: "Bye." },
    ]);
  });

  it("keeps HTML as text and limits the length", () => {
    expect(parseNotes("- <img src=x onerror=alert(1)>")).toEqual([{ type: "item", text: "<img src=x onerror=alert(1)>" }]);
    expect(parseNotes("- a\n".repeat(500))).toHaveLength(40);
    expect(parseNotes("a".repeat(100_000))[0].text.length).toBeLessThan(500);
    expect(parseNotes(" \n ")).toEqual([]);
  });
});

describe("preparing a window for an update", () => {
  const steps = (patch: Partial<PrepareSteps> = {}) => {
    const calls: string[] = [];
    const log = (name: string) => () => void calls.push(name);
    const all: PrepareSteps = {
      freeze: log("freeze"),
      release: log("release"),
      started: (unsaved) => void calls.push(`started:${unsaved}`),
      settled: async () => {},
      unfinished: () => null,
      hasUnsavedChanges: () => false,
      confirmClose: async () => (calls.push("confirm"), true),
      ...patch,
    };
    return { calls, all };
  };

  it("freezes before asking, and stays frozen when ready", async () => {
    const { calls, all } = steps({ hasUnsavedChanges: () => true });
    expect(await prepareForUpdate(all)).toEqual({ ready: true });
    expect(calls).toEqual(["freeze", "started:false", "started:true", "confirm"]);
  });

  it("Cancel calls the update off and gives the window back", async () => {
    const { calls, all } = steps({ confirmClose: async () => false });
    expect(await prepareForUpdate(all)).toEqual({ ready: false, reason: null });
    expect(calls.at(-1)).toBe("release");
  });

  it("waits for edits under way before looking for unsaved changes", async () => {
    const work = new PendingWork();
    let modified = false;
    void work.track(new Promise<void>((resolve) => setTimeout(resolve, 120)).then(() => void (modified = true)));
    const confirmClose = vi.fn(async () => modified);
    expect(await prepareForUpdate(steps({ settled: () => work.settled(), confirmClose }).all)).toEqual({ ready: true });
  });

  it("declines when something only the user can finish is open, even if work waits for it", async () => {
    const confirmClose = vi.fn(async () => true);
    const { calls, all } = steps({ settled: () => new Promise(() => {}), unfinished: () => (calls.length ? "A dialog is open." : null), confirmClose });
    expect(await prepareForUpdate(all)).toEqual({ ready: false, reason: "A dialog is open." });
    expect(confirmClose).not.toHaveBeenCalled();
    expect(calls.at(-1)).toBe("release");
  });

  it("declines when work doesn't finish or something breaks", async () => {
    const stuck = steps({ settled: () => new Promise(() => {}) });
    expect(await prepareForUpdate(stuck.all, 60)).toMatchObject({ ready: false, reason: expect.stringMatching(/busy/) });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = steps({ confirmClose: () => Promise.reject(new Error("no")) });
    expect(await prepareForUpdate(broken.all)).toMatchObject({ ready: false });
    expect(broken.calls.at(-1)).toBe("release");
    error.mockRestore();
  });
});

describe("pending work", () => {
  it("settles after work started by other work, also when it fails", async () => {
    const work = new PendingWork();
    const order: string[] = [];
    work.track(Promise.reject(new Error("failed"))).catch(() => {});
    void work.track(
      Promise.resolve().then(() => {
        void work.track(new Promise<void>((resolve) => setTimeout(resolve, 10)).then(() => void order.push("second")));
      }),
    );
    await work.settled();
    expect(order).toEqual(["second"]);
  });

  it("reports drafts until their check is removed", () => {
    const work = new PendingWork();
    const check = work.addDraftCheck(() => "A reply isn’t finished.");
    expect(work.draft()).toBe("A reply isn’t finished.");
    check.dispose();
    expect(work.draft()).toBeNull();
  });
});

describe("suspended commands", () => {
  it("do nothing, whatever runs them", async () => {
    const commands = new CommandRegistry();
    const run = vi.fn();
    commands.register({ id: "file.open", title: "Open", run });
    commands.suspended = true;
    expect(commands.isEnabled("file.open")).toBe(false);
    expect(await commands.execute("file.open")).toBe(false);
    commands.suspended = false;
    expect(await commands.execute("file.open")).toBe(true);
    expect(run).toHaveBeenCalledOnce();
  });
});
