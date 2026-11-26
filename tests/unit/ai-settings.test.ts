import { describe, expect, it } from "vitest";
import { DEFAULT_LOCAL_BASE_URL, DEFAULT_MODELS, defaultSettings, normalizeSettings } from "../../src/shared/ai/settings";

describe("normalizeSettings", () => {
  it("fills in defaults for missing or broken settings", () => {
    expect(normalizeSettings(undefined)).toEqual(defaultSettings());
    expect(normalizeSettings("garbage")).toEqual(defaultSettings());
    expect(normalizeSettings({ providers: { anthropic: { model: 42 } } }).providers.anthropic.model).toBe(DEFAULT_MODELS.anthropic);
  });

  it("keeps valid choices and drops unknown providers", () => {
    const settings = normalizeSettings({
      providers: { openai: { enabled: false, model: " gpt-6-luna " }, local: { baseUrl: "http://localhost:1234/v1/", model: "qwen", maxChars: 5 } },
      selected: ["gemini", "nope", "gemini", "anthropic"],
    });
    expect(settings.providers.openai).toEqual({ enabled: false, model: "gpt-6-luna" });
    expect(settings.providers.local).toMatchObject({ baseUrl: "http://localhost:1234/v1", model: "qwen", maxChars: 2000 });
    expect(settings.selected).toEqual(["gemini", "anthropic"]);
    expect(normalizeSettings({ providers: { local: { baseUrl: "" } } }).providers.local.baseUrl).toBe(DEFAULT_LOCAL_BASE_URL);
  });
});
