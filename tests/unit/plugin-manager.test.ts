import { describe, expect, it, vi } from "vitest";
import { toDisposable } from "../../src/core/disposable";
import { EventBus } from "../../src/core/event-bus";
import { PluginManager, type Plugin, type PluginContext } from "../../src/core/plugin";

const manager = () => new PluginManager((_plugin, subscriptions) => ({ subscriptions }) as unknown as PluginContext);

describe("PluginManager", () => {
  it("activates dependencies first", async () => {
    const order: string[] = [];
    const pm = manager();
    pm.register({ id: "b", dependsOn: ["a"], activate: () => void order.push("b") });
    pm.register({ id: "a", activate: () => void order.push("a") });
    await pm.activateAll();
    expect(order).toEqual(["a", "b"]);
  });

  it("disposes subscriptions on deactivate, dependents first", async () => {
    const disposed: string[] = [];
    const pm = manager();
    const plugin = (id: string, dependsOn?: string[]): Plugin => ({
      id,
      dependsOn,
      activate: ({ subscriptions }) => void subscriptions.add(toDisposable(() => disposed.push(id))),
    });
    pm.register(plugin("base"));
    pm.register(plugin("child", ["base"]));
    await pm.activateAll();
    await pm.deactivate("base");
    expect(disposed).toEqual(["child", "base"]);
    expect(pm.isActive("child")).toBe(false);
  });

  it("keeps going when one plugin fails", async () => {
    const pm = manager();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    pm.register({ id: "bad", activate: () => { throw new Error("boom"); } });
    pm.register({ id: "good", activate: () => {} });
    await pm.activateAll();
    expect(pm.isActive("bad")).toBe(false);
    expect(pm.isActive("good")).toBe(true);
    error.mockRestore();
  });

  it("detects circular dependencies", async () => {
    const pm = manager();
    pm.register({ id: "x", dependsOn: ["y"], activate() {} });
    pm.register({ id: "y", dependsOn: ["x"], activate() {} });
    await expect(pm.activate("x")).rejects.toThrow(/Circular/);
  });
});

describe("EventBus", () => {
  it("delivers typed events and supports once/dispose", () => {
    const bus = new EventBus<{ ping: number }>();
    const seen: number[] = [];
    const sub = bus.on("ping", (n) => seen.push(n));
    bus.once("ping", (n) => seen.push(n * 10));
    bus.emit("ping", 1);
    bus.emit("ping", 2);
    sub.dispose();
    bus.emit("ping", 3);
    expect(seen).toEqual([1, 10, 2]);
  });
});
