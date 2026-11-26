import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { AiBridge, ChatEvent, ChatRequest } from "../shared/ai/types";
import { invokeRaw } from "./tauri-ipc";

/** The Ask AI bridge over Tauri commands; answers stream back as "ai-event" window events. */
export function createTauriAiBridge(): AiBridge {
  return {
    getSettings: () => invoke("ai_get_settings"),
    saveSettings: (settings) => invoke("ai_save_settings", { settings }),
    setKey: (provider, key) => invoke("ai_set_key", { provider, key }),
    detectClaudeCode: () => invoke("ai_detect_claude_code"),
    listModels: (provider) => invoke("ai_list_models", { provider }),
    async chat(request: ChatRequest) {
      const { pdf, ...document } = request.document;
      await invokeRaw("ai_chat", { ...request, document }, pdf);
    },
    cancel: (requestId) => void invoke("ai_cancel", { requestId }),
    reset: (documentKey) => void invoke("ai_reset", { documentKey }),
    onEvent(callback: (event: ChatEvent) => void) {
      const unlisten = getCurrentWebviewWindow().listen<ChatEvent>("ai-event", (e) => callback(e.payload));
      return () => void unlisten.then((stop) => stop());
    },
  };
}
