import { describe, expect, it } from "vitest";
import { outcomeMessage, shouldOffer } from "../../src/plugins/default-viewer/prompt";

const status = (isDefault: boolean | null, canChange = true) => ({ isDefault, canChange, how: "Sets it with xdg-mime." });
const ask = { dontAsk: false, firstWindow: true };

describe("default viewer prompt", () => {
  it("offers only when not the default and it can change it", () => {
    expect(shouldOffer(status(false), ask)).toBe(true);
    expect(shouldOffer(status(true), ask)).toBe(false);
    expect(shouldOffer(status(null), ask)).toBe(false);
    expect(shouldOffer(status(false, false), ask)).toBe(false);
    expect(shouldOffer(null, ask)).toBe(false);
  });

  it("respects don't ask again and asks in the first window only", () => {
    expect(shouldOffer(status(false), { ...ask, dontAsk: true })).toBe(false);
    expect(shouldOffer(status(false), { ...ask, firstWindow: false })).toBe(false);
  });

  it("describes the outcome", () => {
    expect(outcomeMessage(status(true))).toEqual({ text: "Simpler PDF is now your default PDF viewer.", kind: "info" });
    expect(outcomeMessage({ isDefault: false, canChange: false, how: "Install it first." })).toEqual({ text: "Install it first.", kind: "error" });
    expect(outcomeMessage(status(false)).text).toMatch(/Settings/);
  });
});
