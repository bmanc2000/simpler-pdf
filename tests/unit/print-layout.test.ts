import { describe, expect, it } from "vitest";
import { printCanvasSize } from "../../src/plugins/print/layout";

describe("printCanvasSize", () => {
  it("renders at the requested DPI", () => {
    expect(printCanvasSize({ width: 612, height: 792 }, 300, 1e9)).toMatchObject({ width: 2550, height: 3300 });
  });

  it("caps huge pages", () => {
    const size = printCanvasSize({ width: 2384, height: 3370 }, 300, 25e6); // A0
    expect(size.width * size.height).toBeLessThanOrEqual(25e6);
  });
});
