import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PageText } from "../../shared/ai/document";
import { PROVIDER_IDS, PROVIDER_LABELS, type AiBridge, type AiSettingsView, type ChatEvent, type ClaudeCodeStatus, type ProviderId } from "../../shared/ai/types";
import { toDisposable } from "../../core/disposable";
import type { Plugin, PluginContext } from "../../core/plugin";
import { h, svg } from "../../ui/dom";
import { icons, type IconName } from "../../ui/icons";
import { extractPages } from "./extract";
import { renderMarkdown } from "./markdown";
import { modelFor, prepareDocument, readyProviders, setupProblem } from "./prepare";
import { ChatSession, documentKey, type Answer, type Exchange } from "./session";
import { renderSettings } from "./settings-view";

const MIN_WIDTH = 280;
const MAX_WIDTH = 760;

function iconButton(icon: IconName, label: string, onClick: () => void): HTMLButtonElement {
  const button = h("button", { type: "button", class: "toolbar-button ai-icon-button", title: label, "aria-label": label });
  button.append(svg(icons[icon]));
  button.addEventListener("click", onClick);
  return button;
}

/** A right-hand panel for chatting with one or more AIs about the whole open document. */
class AiChatPanel {
  readonly element: HTMLElement;
  private readonly title: HTMLElement;
  private readonly subtitle: HTMLElement;
  private readonly picker: HTMLElement;
  private readonly body: HTMLElement;
  private readonly messages: HTMLElement;
  private readonly settingsHost: HTMLElement;
  private readonly composer: HTMLFormElement;
  private readonly input: HTMLTextAreaElement;
  private readonly sendButton: HTMLButtonElement;
  private readonly settingsButton: HTMLButtonElement;
  private readonly clearButton: HTMLButtonElement;

  private opened = false;
  private showingSettings = false;
  private view: AiSettingsView | null = null;
  private claudeCode: ClaudeCodeStatus | null = null;
  private loading?: Promise<void>;
  private readonly sessions = new Map<string, ChatSession>();
  private readonly answers = new Map<string, { answer: Answer; session: ChatSession; render?: () => void }>();
  private readonly pageText = new WeakMap<PDFDocumentProxy, Promise<PageText[]>>();
  private renderQueued = new Set<string>();

  constructor(
    private readonly ctx: PluginContext,
    private readonly bridge: AiBridge | undefined,
  ) {
    this.title = h("div", { class: "ai-title" }, "Ask AI");
    this.subtitle = h("div", { class: "ai-subtitle" });
    this.clearButton = iconButton("trash", "Clear this chat", () => this.clear());
    this.settingsButton = iconButton("settings", "AI settings", () => this.toggleSettings());
    this.settingsButton.setAttribute("aria-pressed", "false");
    const header = h(
      "div",
      { class: "ai-header" },
      h("div", { class: "ai-heading" }, this.title, this.subtitle),
      this.clearButton,
      this.settingsButton,
      iconButton("close", "Close", () => this.close()),
    );
    this.picker = h("div", { class: "ai-picker", role: "group", "aria-label": "Ask" });
    this.messages = h("div", { class: "ai-messages", "aria-live": "polite" });
    this.settingsHost = h("div", { class: "ai-settings-host", hidden: true });
    this.body = h("div", { class: "ai-body" }, this.messages, this.settingsHost);

    this.input = h("textarea", { class: "ai-input ai-question-input", rows: 1, placeholder: "Ask about this document…", "aria-label": "Question" });
    this.sendButton = h("button", { type: "submit", class: "button button-primary ai-send", title: "Ask (Enter)", "aria-label": "Ask" });
    this.sendButton.append(svg(icons.send));
    this.composer = h("form", { class: "ai-composer" }, this.input, this.sendButton);
    this.composer.addEventListener("submit", (event) => {
      event.preventDefault();
      if (this.currentSession()?.busy) this.stop();
      else void this.ask();
    });
    this.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        this.composer.requestSubmit();
      }
    });
    this.input.addEventListener("input", () => this.autosize());

    const resizer = h("div", { class: "ai-resizer", role: "separator", "aria-orientation": "vertical", title: "Drag to resize" });
    this.element = h("aside", { class: "ai-panel", "aria-label": "Ask AI about this document", "aria-hidden": "true" }, header, this.picker, this.body, this.composer, resizer);
    this.element.inert = true;
    this.enableResize(resizer);

    if (bridge) {
      ctx.subscriptions.add(toDisposable(bridge.onEvent((event) => this.onEvent(event))));
    }
  }

  get isOpen() {
    return this.opened;
  }

  toggle() {
    if (this.opened) this.close();
    else this.open();
  }

  open() {
    if (!this.opened) {
      this.opened = true;
      this.element.classList.add("open");
      this.element.removeAttribute("aria-hidden");
      this.element.inert = false;
      document.querySelector('[data-toolbar-item="ai-chat"]')?.setAttribute("aria-pressed", "true");
    }
    void this.load().then(() => this.refresh());
    this.refresh();
    requestAnimationFrame(() => this.input.focus());
  }

  close() {
    if (!this.opened) return;
    this.opened = false;
    this.element.classList.remove("open");
    this.element.setAttribute("aria-hidden", "true");
    this.element.inert = true;
    document.querySelector('[data-toolbar-item="ai-chat"]')?.setAttribute("aria-pressed", "false");
    this.ctx.viewer.focus();
  }

  /** Loads settings and looks for Claude Code, once. */
  private load(): Promise<void> {
    if (!this.bridge) return Promise.resolve();
    this.loading ??= (async () => {
      try {
        this.view = await this.bridge!.getSettings();
        this.refresh();
        this.claudeCode = await this.bridge!.detectClaudeCode();
        if (!this.view.settings.selected.length) {
          const first = readyProviders(this.view, this.claudeCode)[0];
          if (first) this.view = await this.bridge!.saveSettings({ ...this.view.settings, selected: [first] });
        }
      } catch (error) {
        console.error("AI chat: couldn't load settings", error);
        this.loading = undefined;
      }
    })();
    return this.loading;
  }

  private detectClaudeCode = async () => {
    this.claudeCode = await this.bridge!.detectClaudeCode();
    this.renderPicker();
    return this.claudeCode;
  };

  private toggleSettings(force?: boolean) {
    if (!this.bridge || !this.view) return;
    this.showingSettings = force ?? !this.showingSettings;
    this.settingsButton.setAttribute("aria-pressed", String(this.showingSettings));
    this.messages.hidden = this.showingSettings;
    this.settingsHost.hidden = !this.showingSettings;
    if (this.showingSettings) {
      renderSettings(this.settingsHost, {
        bridge: this.bridge,
        view: this.view,
        claudeCode: this.claudeCode,
        onChange: (view) => {
          this.view = view;
          this.renderPicker();
        },
        onDetectClaudeCode: this.detectClaudeCode,
        currentSelected: () => this.view?.settings.selected ?? [],
      });
    } else {
      this.refresh();
    }
  }

  /** The chat for the active tab's document. */
  private currentSession(create = false): ChatSession | null {
    const doc = this.ctx.viewer.document;
    if (!doc) return null;
    const key = documentKey(doc.pdf.fingerprints?.[0] ?? undefined, doc.name, doc.data.byteLength);
    let session = this.sessions.get(key);
    if (!session && create) this.sessions.set(key, (session = new ChatSession(key)));
    return session ?? null;
  }

  /** Re-renders everything for the current document; called on open and when the active tab changes. */
  refresh() {
    if (!this.opened) return;
    const doc = this.ctx.viewer.document;
    this.subtitle.textContent = doc ? doc.title || doc.name : "";
    this.renderPicker();
    if (!this.showingSettings) this.renderMessages();
    this.updateComposer();
  }

  private renderPicker() {
    if (!this.view) {
      this.picker.replaceChildren();
      return;
    }
    const { settings } = this.view;
    const chips = PROVIDER_IDS.filter((id) => settings.providers[id].enabled).map((id) => {
      const selected = settings.selected.includes(id);
      const problem = setupProblem(id, this.view!, this.claudeCode);
      const chip = h(
        "button",
        { type: "button", class: `ai-chip${problem ? " needs-setup" : ""}`, "aria-pressed": String(selected), title: problem ?? `Ask ${PROVIDER_LABELS[id]}` },
        PROVIDER_LABELS[id],
      );
      chip.addEventListener("click", () => void this.toggleProvider(id));
      return chip;
    });
    this.picker.replaceChildren(...(chips.length ? [h("span", { class: "ai-picker-label" }, "Ask"), ...chips] : []));
  }

  private async toggleProvider(id: ProviderId) {
    if (!this.view || !this.bridge) return;
    const selected = this.view.settings.selected.includes(id)
      ? this.view.settings.selected.filter((p) => p !== id)
      : [...this.view.settings.selected, id];
    this.view = { ...this.view, settings: { ...this.view.settings, selected } };
    this.renderPicker();
    this.updateComposer();
    try {
      this.view = await this.bridge.saveSettings(this.view.settings);
    } catch (error) {
      console.error("AI chat: couldn't save the selection", error);
    }
  }

  private renderMessages() {
    const doc = this.ctx.viewer.document;
    if (!this.bridge) {
      this.messages.replaceChildren(h("p", { class: "panel-empty" }, "Chatting with AI about a document works in the Simpler PDF desktop app."));
      return;
    }
    if (!doc) {
      this.messages.replaceChildren(h("p", { class: "panel-empty" }, "Open a PDF to ask questions about it."));
      return;
    }
    const session = this.currentSession();
    if (!session?.exchanges.length) {
      const ready = this.view ? readyProviders(this.view, this.claudeCode) : [];
      const setup =
        this.view && !ready.length
          ? h(
              "div",
              { class: "ai-setup" },
              h("p", {}, "First, connect an AI: add an API key for Claude, ChatGPT or Gemini, use your Claude Code sign-in, or point to a local model."),
              (() => {
                const button = h("button", { type: "button", class: "button button-primary" }, "Open AI settings");
                button.addEventListener("click", () => this.toggleSettings(true));
                return button;
              })(),
            )
          : null;
      this.messages.replaceChildren(
        h(
          "div",
          { class: "ai-empty" },
          h("p", {}, "Ask anything about the whole document: a summary, what a bill charges for, what a paper found."),
          h("p", { class: "ai-hint" }, "Answers cite pages; click a citation to jump there. Pick more than one AI to compare their answers."),
          setup,
        ),
      );
      return;
    }
    this.messages.replaceChildren(...session.exchanges.map((exchange) => this.renderExchange(exchange)));
    this.scrollToEnd();
  }

  private renderExchange(exchange: Exchange): HTMLElement {
    const answers = h("div", { class: `ai-answers${exchange.answers.length > 1 ? " multi" : ""}` }, ...exchange.answers.map((a) => this.renderAnswer(a)));
    return h("div", { class: "ai-exchange" }, h("div", { class: "ai-question" }, exchange.question), answers);
  }

  private renderAnswer(answer: Answer): HTMLElement {
    const el = h("article", { class: "ai-answer" });
    const copy = iconButton("copy", "Copy answer", () => void navigator.clipboard?.writeText(answer.text));
    const render = () => {
      el.dataset.status = answer.status;
      copy.hidden = !answer.text || answer.status === "streaming";
      const head = h(
        "div",
        { class: "ai-answer-head" },
        h("span", { class: "ai-answer-label" }, PROVIDER_LABELS[answer.provider]),
        answer.model ? h("span", { class: "ai-answer-model" }, answer.model) : null,
        copy,
      );
      const parts: Node[] = [head];
      if (answer.notice) parts.push(h("p", { class: "ai-notice" }, answer.notice));
      if (answer.text) {
        const body = h("div", { class: "ai-answer-body" });
        body.append(renderMarkdown(answer.text, { pageCount: this.ctx.viewer.pageCount, onPage: (page) => this.ctx.viewer.goToPage(page) }));
        parts.push(body);
      }
      if (answer.status === "waiting" || answer.status === "streaming") {
        if (!answer.text) parts.push(h("p", { class: "ai-activity" }, h("span", { class: "ai-spinner", "aria-hidden": "true" }), answer.activity ?? "Thinking…"));
      } else if (answer.status === "error") {
        parts.push(h("p", { class: "ai-error" }, answer.error ?? "Something went wrong."));
      } else if (answer.status === "stopped") {
        parts.push(h("p", { class: "ai-hint" }, answer.text ? "Stopped." : "Stopped before answering."));
      }
      el.replaceChildren(...parts);
    };
    render();
    const entry = this.answers.get(answer.requestId);
    if (entry) entry.render = render;
    return el;
  }

  private scrollToEnd() {
    this.messages.scrollTop = this.messages.scrollHeight;
  }

  private updateComposer() {
    const busy = !!this.currentSession()?.busy;
    const hasDoc = !!this.ctx.viewer.document && !!this.bridge;
    this.input.disabled = !hasDoc;
    this.sendButton.disabled = !hasDoc;
    this.sendButton.replaceChildren(svg(busy ? icons.stop : icons.send));
    this.sendButton.title = busy ? "Stop" : "Ask (Enter)";
    this.sendButton.setAttribute("aria-label", busy ? "Stop" : "Ask");
    this.clearButton.disabled = !this.currentSession()?.exchanges.length;
  }

  private autosize() {
    this.input.style.height = "auto";
    this.input.style.height = `${Math.min(this.input.scrollHeight, 160)}px`;
  }

  private async ask() {
    const question = this.input.value.trim();
    const doc = this.ctx.viewer.document;
    if (!question || !doc || !this.bridge) return;
    await this.load();
    const view = this.view;
    if (!view) return;
    const providers = view.settings.selected.filter((id) => view.settings.providers[id].enabled);
    if (!providers.length) {
      this.picker.classList.remove("attention");
      void this.picker.offsetWidth;
      this.picker.classList.add("attention");
      if (!readyProviders(view, this.claudeCode).length) this.toggleSettings(true);
      return;
    }

    const session = this.currentSession(true)!;
    const facts = {
      key: session.key,
      name: doc.name,
      pageCount: doc.pdf.numPages,
      data: doc.data,
      encrypted: !!doc.password,
    };
    const getPages = () => {
      let pages = this.pageText.get(doc.pdf);
      if (!pages) this.pageText.set(doc.pdf, (pages = extractPages(doc.pdf)));
      return pages;
    };

    const exchange: Exchange = { question, answers: [] };
    const jobs = providers.map((provider) => {
      const history = session.historyFor(provider);
      const model = modelFor(provider, view.settings) || undefined;
      const answer: Answer = { provider, requestId: crypto.randomUUID(), model, text: "", status: "waiting", activity: "Thinking…" };
      exchange.answers.push(answer);
      this.answers.set(answer.requestId, { answer, session });
      return { provider, history, answer };
    });
    session.exchanges.push(exchange);
    this.input.value = "";
    this.autosize();
    this.renderMessages();
    this.updateComposer();

    await Promise.all(
      jobs.map(async ({ provider, history, answer }) => {
        const problem = setupProblem(provider, view, this.claudeCode);
        if (problem) return this.finish(answer, { status: "error", error: problem });
        try {
          const prepared = await prepareDocument(provider, facts, view.settings, getPages);
          if ("error" in prepared) return this.finish(answer, { status: "error", error: prepared.error });
          if (answer.status === "stopped") return void this.answers.delete(answer.requestId);
          answer.notice = prepared.notice;
          answer.status = "streaming";
          this.queueRender(answer.requestId);
          await this.bridge!.chat({ requestId: answer.requestId, provider, document: prepared.document, history, question });
        } catch (error) {
          this.finish(answer, { status: "error", error: (error as Error).message });
        }
      }),
    );
  }

  private onEvent(event: ChatEvent) {
    const entry = this.answers.get(event.requestId);
    if (!entry) return;
    const { answer } = entry;
    switch (event.type) {
      case "delta":
        answer.text += event.text;
        break;
      case "reset":
        answer.text = "";
        break;
      case "status":
        answer.activity = event.text;
        break;
      case "done":
        if (event.text !== undefined) answer.text = event.text;
        this.finish(answer, { status: answer.status === "stopped" ? "stopped" : "done" });
        return;
      case "error":
        this.finish(answer, { status: "error", error: event.message });
        return;
    }
    this.queueRender(answer.requestId);
  }

  private finish(answer: Answer, change: Partial<Answer>) {
    Object.assign(answer, change);
    if (answer.status === "done" && !answer.text.trim()) Object.assign(answer, { status: "error", error: "The answer came back empty." });
    this.answers.delete(answer.requestId);
    this.renderAnswerNow(answer);
    this.updateComposer();
  }

  private queueRender(requestId: string) {
    if (this.renderQueued.has(requestId)) return;
    this.renderQueued.add(requestId);
    requestAnimationFrame(() => {
      this.renderQueued.delete(requestId);
      const entry = this.answers.get(requestId);
      if (entry) this.renderAnswerNow(entry.answer, entry.render);
    });
  }

  private renderAnswerNow(answer: Answer, render?: () => void) {
    if (!this.opened || this.showingSettings) return;
    const session = this.currentSession();
    if (!session?.exchanges.some((e) => e.answers.includes(answer))) return;
    const stuckToBottom = this.messages.scrollHeight - this.messages.scrollTop - this.messages.clientHeight < 40;
    if (render) render();
    else this.renderMessages();
    if (stuckToBottom) this.scrollToEnd();
  }

  private stop() {
    const session = this.currentSession();
    for (const [requestId, entry] of this.answers) {
      if (entry.session !== session) continue;
      if (entry.answer.status === "waiting" || entry.answer.status === "streaming") {
        entry.answer.status = "stopped";
        this.bridge?.cancel(requestId);
        this.renderAnswerNow(entry.answer, entry.render);
      }
    }
    this.updateComposer();
  }

  private clear() {
    const session = this.currentSession();
    if (!session) return;
    this.stop();
    session.clear();
    this.bridge?.reset(session.key);
    this.renderMessages();
    this.updateComposer();
    this.input.focus();
  }

  private enableResize(handle: HTMLElement) {
    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const right = this.element.getBoundingClientRect().right;
      this.element.classList.add("ai-resizing");
      const move = (e: PointerEvent) => {
        const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, right - e.clientX));
        document.documentElement.style.setProperty("--ai-panel-width", `${width}px`);
      };
      const up = () => {
        this.element.classList.remove("ai-resizing");
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
  }
}

/** "Ask AI": a side panel to chat with Claude, ChatGPT, Gemini, Claude Code or a local model about the open PDF. */
export const aiChatPlugin: Plugin = {
  id: "simple-pdf.ai-chat",
  name: "Ask AI",
  activate(ctx) {
    const { commands, toolbar, events, subscriptions } = ctx;
    const panel = new AiChatPanel(ctx, ctx.host.ai);
    const workspace = document.querySelector(".workspace") ?? document.body;
    workspace.append(panel.element);
    subscriptions.add(toDisposable(() => panel.element.remove()));

    subscriptions.add(
      commands.register({ id: "ai.togglePanel", title: "Ask AI About Document", keybindings: ["Shift+Mod+A"], allowInInput: true, run: () => panel.toggle() }),
    );
    subscriptions.add(toolbar.addButton({ id: "ai-chat", section: "end", order: 30, icon: "sparkle", command: "ai.togglePanel", label: "Ask AI" }));
    document.querySelector('[data-toolbar-item="ai-chat"]')?.setAttribute("aria-pressed", "false");

    subscriptions.add(events.on("viewer:changed", () => panel.refresh()));
    subscriptions.add(events.on("document:loaded", () => panel.refresh()));
    subscriptions.add(events.on("document:closed", () => panel.refresh()));
  },
};
