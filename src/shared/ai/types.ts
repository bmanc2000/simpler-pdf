/**
 * Types shared by the main process (which talks to the AI services) and the
 * renderer (the chat panel). This file and the rest of src/shared/ai/ are
 * pure: no Node or DOM APIs, so both sides and the unit tests can import them.
 */

/** Every way the chat panel can get an answer. */
export type ProviderId = "anthropic" | "openai" | "gemini" | "claudeCode" | "local";

export const PROVIDER_IDS: readonly ProviderId[] = ["anthropic", "openai", "gemini", "claudeCode", "local"];

/** Providers that need an API key saved in the app. */
export type KeyedProviderId = "anthropic" | "openai" | "gemini" | "local";

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  anthropic: "Claude",
  openai: "ChatGPT",
  gemini: "Gemini",
  claudeCode: "Claude Code",
  local: "Local model",
};

export interface ApiProviderSettings {
  /** Shown in the panel's provider picker. */
  enabled: boolean;
  model: string;
}

export interface LocalProviderSettings {
  enabled: boolean;
  /** An OpenAI-compatible endpoint, e.g. Ollama's http://localhost:11434/v1. */
  baseUrl: string;
  model: string;
  /** Local models have small context windows: at most this much document text is sent. */
  maxChars: number;
}

export interface ClaudeCodeSettings {
  enabled: boolean;
  /** Full path to the `claude` executable; empty to find it automatically. */
  command: string;
  /** Passed as --model when set (e.g. "opus", "sonnet"); empty for Claude Code's default. */
  model: string;
}

/** Everything about the AI panel except the API keys, which are stored separately and encrypted. */
export interface AiSettings {
  providers: {
    anthropic: ApiProviderSettings;
    openai: ApiProviderSettings;
    gemini: ApiProviderSettings;
    local: LocalProviderSettings;
    claudeCode: ClaudeCodeSettings;
  };
  /** Providers the next question goes to. More than one asks each and shows the answers together. */
  selected: ProviderId[];
}

/** What the renderer gets: settings plus which keys exist (never the keys themselves). */
export interface AiSettingsView {
  settings: AiSettings;
  hasKey: Record<KeyedProviderId, boolean>;
  /** False when the OS offers no secure storage (e.g. Linux without a keyring); keys can't be saved then. */
  secureStorage: boolean;
}

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

/** The document as a chat request carries it. */
export interface ChatDocument {
  /** Stable id for the open document (keeps Claude Code's conversation per document). */
  key: string;
  name: string;
  pageCount: number;
  /** "pdf": the file itself goes to the model. "text": only the extracted text does. */
  mode: "pdf" | "text";
  /** The PDF's bytes, when mode is "pdf" (Claude Code also gets them in text mode when unencrypted). */
  pdf?: Uint8Array;
  /** Extracted text with page markers, when mode is "text". */
  text?: string;
}

export interface ChatRequest {
  requestId: string;
  provider: ProviderId;
  document: ChatDocument;
  /** Earlier questions and this provider's answers about the same document, oldest first. */
  history: ChatTurn[];
  question: string;
}

/**
 * Streamed from the main process while an answer is produced.
 * - delta: more answer text.
 * - reset: discard the text so far (Claude Code thinks aloud between reading steps).
 * - status: what's happening, e.g. "Reading the document…".
 * - done: finished; `text`, when present, is the complete answer and replaces what was streamed.
 * - error: failed, with a message fit to show.
 */
export type ChatEvent =
  | { requestId: string; type: "delta"; text: string }
  | { requestId: string; type: "reset" }
  | { requestId: string; type: "status"; text: string }
  | { requestId: string; type: "done"; text?: string }
  | { requestId: string; type: "error"; message: string };

export interface ClaudeCodeStatus {
  found: boolean;
  /** Where the executable was found. */
  path?: string;
  version?: string;
  error?: string;
}

/** The AI part of the preload bridge (window.simplePdf.ai). */
export interface AiBridge {
  getSettings(): Promise<AiSettingsView>;
  saveSettings(settings: AiSettings): Promise<AiSettingsView>;
  /** Saves (or with null, removes) a provider's API key. */
  setKey(provider: KeyedProviderId, key: string | null): Promise<AiSettingsView>;
  detectClaudeCode(): Promise<ClaudeCodeStatus>;
  /** Model ids the provider offers with the saved key / endpoint. */
  listModels(provider: KeyedProviderId): Promise<string[]>;
  /** Starts an answer; events arrive through onEvent. */
  chat(request: ChatRequest): Promise<void>;
  cancel(requestId: string): void;
  /** Forgets any conversation the main process keeps for this document (Claude Code's session). */
  reset(documentKey: string): void;
  onEvent(callback: (event: ChatEvent) => void): () => void;
}
