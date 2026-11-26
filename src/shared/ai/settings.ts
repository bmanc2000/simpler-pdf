import { PROVIDER_IDS, type AiSettings, type ProviderId } from "./types";

/**
 * Default model for each API. They're ordinary settings, so newer models can be
 * picked in the panel (its "Load models" button lists what the key can use).
 */
export const DEFAULT_MODELS = {
  anthropic: "claude-opus-5-5",
  openai: "gpt-6.2-astra",
  gemini: "gemini-3.8-flash",
} as const;

export const DEFAULT_LOCAL_BASE_URL = "http://localhost:11434/v1";
/** About 10,000 tokens: fits the context window most local models run with. */
export const DEFAULT_LOCAL_MAX_CHARS = 40_000;

export function defaultSettings(): AiSettings {
  return {
    providers: {
      anthropic: { enabled: true, model: DEFAULT_MODELS.anthropic },
      openai: { enabled: true, model: DEFAULT_MODELS.openai },
      gemini: { enabled: true, model: DEFAULT_MODELS.gemini },
      local: { enabled: false, baseUrl: DEFAULT_LOCAL_BASE_URL, model: "", maxChars: DEFAULT_LOCAL_MAX_CHARS },
      claudeCode: { enabled: true, command: "", model: "" },
    },
    selected: [],
  };
}

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown, fallback: string) => (typeof value === "string" ? value.trim() : fallback);
const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

/** Accepts anything (a settings file from an older or newer version, or garbage) and returns valid settings. */
export function normalizeSettings(raw: unknown): AiSettings {
  const defaults = defaultSettings();
  const input = isObject(raw) ? raw : {};
  const providers = isObject(input.providers) ? input.providers : {};
  const section = (id: string): Loose => (isObject(providers[id]) ? (providers[id] as Loose) : {});

  const api = (id: "anthropic" | "openai" | "gemini") => {
    const p = section(id);
    return { enabled: bool(p.enabled, defaults.providers[id].enabled), model: str(p.model, "") || defaults.providers[id].model };
  };
  const local = section("local");
  const maxChars = typeof local.maxChars === "number" && Number.isFinite(local.maxChars) ? Math.round(local.maxChars) : DEFAULT_LOCAL_MAX_CHARS;
  const claudeCode = section("claudeCode");

  const selected = Array.isArray(input.selected)
    ? [...new Set(input.selected.filter((id): id is ProviderId => PROVIDER_IDS.includes(id as ProviderId)))]
    : [];

  return {
    providers: {
      anthropic: api("anthropic"),
      openai: api("openai"),
      gemini: api("gemini"),
      local: {
        enabled: bool(local.enabled, defaults.providers.local.enabled),
        baseUrl: (str(local.baseUrl, "") || DEFAULT_LOCAL_BASE_URL).replace(/\/+$/, ""),
        model: str(local.model, ""),
        maxChars: Math.min(2_000_000, Math.max(2_000, maxChars)),
      },
      claudeCode: {
        enabled: bool(claudeCode.enabled, defaults.providers.claudeCode.enabled),
        command: str(claudeCode.command, ""),
        model: str(claudeCode.model, ""),
      },
    },
    selected,
  };
}
