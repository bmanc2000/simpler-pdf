import { describe, expect, it, vi } from "vitest";
import { CommandRegistry, formatKeybinding, matchesKeybinding, parseKeybinding } from "../../src/core/commands";

const key = (init: Partial<KeyboardEvent> & { key: string }) =>
  ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init }) as KeyboardEvent;

describe("parseKeybinding", () => {
  it("parses modifiers and keys", () => {
    expect(parseKeybinding("Mod+O")).toEqual({ key: "o", mod: true, shift: false, alt: false });
    expect(parseKeybinding("Shift+Mod+G")).toEqual({ key: "g", mod: true, shift: true, alt: false });
    expect(parseKeybinding("F4")).toEqual({ key: "F4", mod: false, shift: false, alt: false });
  });

  it("handles the plus key", () => {
    expect(parseKeybinding("Mod++")).toEqual({ key: "+", mod: true, shift: false, alt: false });
  });
});

describe("matchesKeybinding", () => {
  it("maps Mod to Ctrl on Windows/Linux and Cmd on macOS", () => {
    const binding = parseKeybinding("Mod+P");
    expect(matchesKeybinding(key({ key: "p", ctrlKey: true }), binding, false)).toBe(true);
    expect(matchesKeybinding(key({ key: "p", metaKey: true }), binding, false)).toBe(false);
    expect(matchesKeybinding(key({ key: "p", metaKey: true }), binding, true)).toBe(true);
  });

  it("is strict about shift for letters but not for symbols", () => {
    expect(matchesKeybinding(key({ key: "G", ctrlKey: true, shiftKey: true }), parseKeybinding("Mod+G"), false)).toBe(false);
    expect(matchesKeybinding(key({ key: "G", ctrlKey: true, shiftKey: true }), parseKeybinding("Shift+Mod+G"), false)).toBe(true);
    expect(matchesKeybinding(key({ key: "+", ctrlKey: true, shiftKey: true }), parseKeybinding("Mod++"), false)).toBe(true);
  });
});

describe("formatKeybinding", () => {
  it("formats per platform", () => {
    expect(formatKeybinding("Mod+P", false)).toBe("Ctrl+P");
    expect(formatKeybinding("Shift+Mod+G", true)).toBe("⌘⇧G");
  });
});

describe("CommandRegistry", () => {
  it("executes enabled commands only", async () => {
    const registry = new CommandRegistry();
    const run = vi.fn();
    let enabled = false;
    registry.register({ id: "a", title: "A", run, isEnabled: () => enabled });
    expect(await registry.execute("a")).toBe(false);
    enabled = true;
    expect(await registry.execute("a")).toBe(true);
    expect(run).toHaveBeenCalledOnce();
  });

  it("rejects duplicates and unregisters on dispose", () => {
    const registry = new CommandRegistry();
    const disposable = registry.register({ id: "a", title: "A", run() {} });
    expect(() => registry.register({ id: "a", title: "A", run() {} })).toThrow();
    disposable.dispose();
    expect(registry.get("a")).toBeUndefined();
  });
});
