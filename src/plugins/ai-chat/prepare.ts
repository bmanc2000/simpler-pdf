import { formatPages, looksScanned, planDocument, scannedProblem, textNotice, type PageText } from "../../shared/ai/document";
import { PROVIDER_LABELS, type AiSettings, type AiSettingsView, type ChatDocument, type ClaudeCodeStatus, type ProviderId } from "../../shared/ai/types";

export interface DocumentFacts {
  key: string;
  name: string;
  pageCount: number;
  data: Uint8Array;
  /** Opened with a password. */
  encrypted: boolean;
}

export function modelFor(provider: ProviderId, settings: AiSettings): string {
  switch (provider) {
    case "anthropic":
    case "openai":
    case "gemini":
    case "local":
      return settings.providers[provider].model;
    case "claudeCode":
      return settings.providers.claudeCode.model;
  }
}

/** What stops a provider from answering before anything is sent, if anything. */
export function setupProblem(provider: ProviderId, view: AiSettingsView, claudeCode?: ClaudeCodeStatus | null): string | undefined {
  const label = PROVIDER_LABELS[provider];
  switch (provider) {
    case "anthropic":
    case "openai":
    case "gemini":
      return view.hasKey[provider] ? undefined : `Add your ${label} API key in AI settings (the gear above).`;
    case "local":
      return view.settings.providers.local.model ? undefined : "Choose a local model in AI settings (the gear above).";
    case "claudeCode":
      return claudeCode && !claudeCode.found ? `${claudeCode.error ?? "Claude Code wasn't found."} Install it, or set its path in AI settings.` : undefined;
  }
}

/** Providers that look ready to answer, for picking a default. */
export function readyProviders(view: AiSettingsView, claudeCode?: ClaudeCodeStatus | null): ProviderId[] {
  const { providers } = view.settings;
  const order: ProviderId[] = ["anthropic", "openai", "gemini", "claudeCode", "local"];
  return order.filter((id) => providers[id].enabled && !setupProblem(id, view, claudeCode) && (id !== "claudeCode" || !!claudeCode?.found));
}

export type Prepared = { document: ChatDocument; notice?: string } | { error: string };

/**
 * Decides what one provider gets: the PDF itself when it fits the service's
 * limits, else the extracted text (and a notice saying so). `getPages` extracts
 * text on demand and is only called when text is needed.
 */
export async function prepareDocument(provider: ProviderId, facts: DocumentFacts, settings: AiSettings, getPages: () => Promise<PageText[]>): Promise<Prepared> {
  const plan = planDocument(
    provider,
    { pageCount: facts.pageCount, byteLength: facts.data.byteLength, encrypted: facts.encrypted },
    modelFor(provider, settings),
    settings.providers.local.maxChars,
  );
  const base = { key: facts.key, name: facts.name, pageCount: facts.pageCount };
  if (plan.mode === "pdf") return { document: { ...base, mode: "pdf", pdf: facts.data } };

  const pages = await getPages();
  if (looksScanned(pages)) {
    const problem = scannedProblem(provider, plan);
    if (problem) return { error: problem };
  }
  const formatted = formatPages(pages, plan.maxChars);
  return {
    document: { ...base, mode: "text", text: formatted.text },
    notice: textNotice(provider, plan, formatted, facts.pageCount),
  };
}
