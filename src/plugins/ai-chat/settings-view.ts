import { DEFAULT_MODELS } from "../../shared/ai/settings";
import { PROVIDER_LABELS, type AiBridge, type AiSettings, type AiSettingsView, type ClaudeCodeStatus, type KeyedProviderId } from "../../shared/ai/types";
import { h } from "../../ui/dom";

export interface SettingsViewOptions {
  bridge: AiBridge;
  view: AiSettingsView;
  claudeCode: ClaudeCodeStatus | null;
  /** Called with every saved change, so the panel can refresh its provider picker. */
  onChange(view: AiSettingsView): void;
  onDetectClaudeCode(): Promise<ClaudeCodeStatus>;
  /** The AIs currently picked in the panel, which can change while settings are open. */
  currentSelected(): AiSettings["selected"];
}

const KEY_PAGES: Record<"anthropic" | "openai" | "gemini", { url: string; host: string }> = {
  anthropic: { url: "https://console.anthropic.com/settings/keys", host: "console.anthropic.com" },
  openai: { url: "https://platform.openai.com/api-keys", host: "platform.openai.com" },
  gemini: { url: "https://aistudio.google.com/app/apikey", host: "aistudio.google.com" },
};

function field(label: string, control: HTMLElement, hint?: Node | string): HTMLElement {
  const input = control.matches("input") ? control : control.querySelector("input");
  input?.setAttribute("aria-label", label);
  return h("div", { class: "ai-field" }, h("span", { class: "ai-field-label" }, label), control, hint ? h("span", { class: "ai-hint" }, hint) : null);
}

function link(url: string, text: string): HTMLAnchorElement {
  return h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text);
}

/** The panel's settings: which AIs to offer, API keys, models, Claude Code and the local model server. */
export function renderSettings(container: HTMLElement, options: SettingsViewOptions): void {
  const { bridge } = options;
  let view = options.view;
  let claudeCode = options.claudeCode;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const draft: AiSettings = structuredClone(view.settings);

  const status = h("p", { class: "ai-settings-status", role: "status" });
  const say = (text: string, isError = false) => {
    status.textContent = text;
    status.classList.toggle("ai-failed", isError);
  };

  const current = (): AiSettings => ({ ...draft, selected: options.currentSelected().filter((id) => draft.providers[id].enabled) });

  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        view = await bridge.saveSettings(current());
        options.onChange(view);
      } catch (error) {
        say(`Couldn't save settings: ${(error as Error).message}`, true);
      }
    }, 300);
  };

  const enabledToggle = (id: keyof AiSettings["providers"]) => {
    const input = h("input", { type: "checkbox" });
    input.checked = draft.providers[id].enabled;
    input.addEventListener("change", () => {
      draft.providers[id].enabled = input.checked;
      save();
    });
    return h("label", { class: "ai-toggle" }, input, "Show in the chat");
  };

  const textInput = (value: string, placeholder: string, onInput: (value: string) => void, type = "text") => {
    const input = h("input", { type, class: "ai-input", placeholder, spellcheck: "false", autocomplete: "off" });
    input.value = value;
    input.addEventListener("input", () => {
      onInput(input.value);
      save();
    });
    return input;
  };

  const modelField = (id: KeyedProviderId, placeholder: string) => {
    const listId = `ai-models-${id}`;
    const input = textInput(draft.providers[id].model, placeholder, (value) => (draft.providers[id].model = value.trim()));
    input.setAttribute("list", listId);
    const list = h("datalist", { id: listId });
    const load = h("button", { type: "button", class: "button ai-small-button" }, "Load models");
    load.addEventListener("click", async () => {
      load.disabled = true;
      say(`Loading ${PROVIDER_LABELS[id]} models…`);
      try {
        await flushSave();
        const models = await bridge.listModels(id);
        list.replaceChildren(...models.map((m) => h("option", { value: m })));
        say(models.length ? `${models.length} models available. Pick one in the Model box.` : "No models found.");
      } catch (error) {
        say(`Couldn't load models: ${(error as Error).message}`, true);
      } finally {
        load.disabled = false;
      }
    });
    return field("Model", h("div", { class: "ai-row" }, input, load, list));
  };

  const flushSave = async () => {
    if (saveTimer === undefined) return;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    view = await bridge.saveSettings(current());
    options.onChange(view);
  };

  const keyField = (id: KeyedProviderId, optional = false) => {
    const input = h("input", { type: "password", class: "ai-input", spellcheck: "false", autocomplete: "off" });
    const saveButton = h("button", { type: "button", class: "button ai-small-button" }, "Save key");
    const removeButton = h("button", { type: "button", class: "button ai-small-button" }, "Remove");
    const refresh = () => {
      input.placeholder = view.hasKey[id] ? "Saved. Paste a new key to replace it." : optional ? "Only if your server needs one" : "Paste your API key";
      removeButton.hidden = !view.hasKey[id];
    };
    refresh();
    const run = async (key: string | null) => {
      saveButton.disabled = removeButton.disabled = true;
      try {
        view = await bridge.setKey(id, key);
        input.value = "";
        refresh();
        options.onChange(view);
        say(key ? `${PROVIDER_LABELS[id]} key saved.` : `${PROVIDER_LABELS[id]} key removed.`);
      } catch (error) {
        say((error as Error).message, true);
      } finally {
        saveButton.disabled = removeButton.disabled = false;
      }
    };
    saveButton.addEventListener("click", () => input.value.trim() && void run(input.value));
    input.addEventListener("keydown", (event) => event.key === "Enter" && input.value.trim() && void run(input.value));
    removeButton.addEventListener("click", () => void run(null));
    return field("API key", h("div", { class: "ai-row" }, input, saveButton, removeButton));
  };

  const apiSection = (id: "anthropic" | "openai" | "gemini") =>
    h(
      "section",
      { class: "ai-settings-section" },
      h("h3", {}, PROVIDER_LABELS[id], h("span", { class: "ai-section-note" }, " · API key")),
      enabledToggle(id),
      keyField(id),
      h("p", { class: "ai-hint" }, "Get a key at ", link(KEY_PAGES[id].url, KEY_PAGES[id].host), ". Use of the API is billed to that account."),
      modelField(id, DEFAULT_MODELS[id]),
    );

  const claudeStatus = h("p", { class: "ai-hint" });
  const showClaudeStatus = () => {
    claudeStatus.textContent = !claudeCode
      ? "Checking for Claude Code…"
      : claudeCode.found
        ? `Found Claude Code ${claudeCode.version ?? ""} at ${claudeCode.path}. It answers with the account you signed in to in Claude Code.`
        : `${claudeCode.error ?? "Claude Code wasn't found."} Install Claude Code, run claude in a terminal once to sign in, then check again.`;
  };
  showClaudeStatus();
  const check = h("button", { type: "button", class: "button ai-small-button" }, "Check again");
  check.addEventListener("click", async () => {
    check.disabled = true;
    await flushSave().catch(() => {});
    claudeCode = null;
    showClaudeStatus();
    claudeCode = await options.onDetectClaudeCode();
    showClaudeStatus();
    check.disabled = false;
  });

  const cc = draft.providers.claudeCode;
  const local = draft.providers.local;
  const maxChars = h("input", { type: "number", class: "ai-input", min: 2000, max: 2000000, step: 1000 });
  maxChars.value = String(local.maxChars);
  maxChars.addEventListener("change", () => {
    const value = Number(maxChars.value);
    if (Number.isFinite(value)) local.maxChars = Math.min(2_000_000, Math.max(2_000, Math.round(value)));
    maxChars.value = String(local.maxChars);
    save();
  });

  container.replaceChildren(
    h(
      "div",
      { class: "ai-settings" },
      h("p", { class: "ai-hint" }, "Pick one or more AIs above the question box; each answers on its own. Keys are encrypted with your computer's keychain and stay on this computer."),
      view.secureStorage ? null : h("p", { class: "ai-hint ai-failed" }, "This computer offers no secure storage, so API keys can't be saved. Claude Code and local models still work."),
      apiSection("anthropic"),
      apiSection("openai"),
      apiSection("gemini"),
      h(
        "section",
        { class: "ai-settings-section" },
        h("h3", {}, "Claude Code", h("span", { class: "ai-section-note" }, " · your Claude sign-in, no key")),
        enabledToggle("claudeCode"),
        claudeStatus,
        h("div", { class: "ai-row" }, check),
        field("Path to claude (optional)", textInput(cc.command, "Found automatically", (value) => (cc.command = value.trim()))),
        field("Model (optional)", textInput(cc.model, "Claude Code's default", (value) => (cc.model = value.trim())), "For example opus or sonnet."),
      ),
      h(
        "section",
        { class: "ai-settings-section" },
        h("h3", {}, "Local model", h("span", { class: "ai-section-note" }, " · Ollama, LM Studio or any OpenAI-compatible server")),
        enabledToggle("local"),
        field("Server URL", textInput(local.baseUrl, "http://localhost:11434/v1", (value) => (local.baseUrl = value.trim())), "Ollama: http://localhost:11434/v1 · LM Studio: http://localhost:1234/v1"),
        modelField("local", "e.g. llama3.1"),
        keyField("local", true),
        field("Most document text to send (characters)", maxChars, "Local models get the PDF's text, not the file. Raise this if your model has a larger context window."),
      ),
      status,
    ),
  );
}
