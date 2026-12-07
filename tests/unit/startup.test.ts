import { describe, expect, it, vi } from "vitest";
import { readyAfter } from "../../src/core/startup";

describe("readyAfter", () => {
  it("reports ready after the startup work", async () => {
    const order: string[] = [];
    await readyAfter(
      async () => {
        await Promise.resolve();
        order.push("work");
      },
      () => order.push("ready"),
    );
    expect(order).toEqual(["work", "ready"]);
  });

  it("still reports ready when the startup work fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const ready = vi.fn();
    await expect(
      readyAfter(async () => {
        throw new Error("window id unavailable");
      }, ready),
    ).resolves.toBeUndefined();
    expect(ready).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
