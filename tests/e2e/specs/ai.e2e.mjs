import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { browser, $ } from "@wdio/globals";
import { fixture, launch, press, screenshot, text, waitFor, waitForPage, waitForRender } from "../helpers/index.mjs";
import { mockModelServer } from "../helpers/mock-model-server.mjs";

// The app reads ai-settings.json from here at startup (the run's own data folder, see wdio.conf.mjs).
const settingsFile = () => path.join(process.env.SIMPLER_PDF_DATA_DIR, "ai-settings.json");
// Claude Code off, so the tests don't depend on whether this machine has it.
const writeSettings = (settings) => writeFile(settingsFile(), JSON.stringify({ ...settings, providers: { claudeCode: { enabled: false }, ...settings.providers } }));

describe("Ask AI", () => {
  afterEach(() => rm(settingsFile(), { force: true }));

  it("with nothing set up, the panel points to settings", async () => {
    await writeSettings({});
    await launch(fixture("sample.pdf"));
    await waitForRender();
    await press("Control", "Shift", "a");
    const setup = $("button=Open AI settings");
    await setup.waitForDisplayed();
    await setup.click();
    await $("h3*=Gemini").waitForDisplayed();
  });

  it("asks a local model about the whole document and links its page citations", async () => {
    const server = await mockModelServer("The sample has **5 chapters**. Chapter 3 starts on p. 3.");
    try {
      await writeSettings({ providers: { local: { enabled: true, baseUrl: server.url, model: "mock-model" } }, selected: ["local"] });
      await launch(fixture("sample.pdf"));
      await waitForRender();
      await $('[data-toolbar-item="ai-chat"]').click();
      await waitFor(() => document.querySelector(".ai-panel").getBoundingClientRect().width > 200, [], "the panel to open");
      await $('.ai-chip[aria-pressed="true"]*=Local model').waitForDisplayed();

      await $(".ai-question-input").setValue("How many chapters are there?");
      await press("Enter");
      await waitFor(() => !!document.querySelector('.ai-answer[data-status="done"]'), [], "the answer", 30000);

      assert.equal(await text(".ai-question"), "How many chapters are there?");
      assert.equal(await text(".ai-answer-body strong"), "5 chapters");
      assert.equal(server.requests.length, 1);
      const [system, user] = server.requests[0].messages;
      assert.equal(server.requests[0].model, "mock-model");
      assert.match(system.content, /--- Page 1 ---/);
      assert.match(system.content, /--- Page 5 ---/);
      assert.equal(user.content, "How many chapters are there?");
      await screenshot("20-ask-ai");

      // A page citation jumps to the page.
      await $(".ai-page-ref*=p. 3").click();
      await waitForPage(3);

      // A follow-up carries the earlier exchange.
      await $(".ai-question-input").setValue("And the last one?");
      await press("Enter");
      await waitFor(() => document.querySelectorAll('.ai-answer[data-status="done"]').length === 2, [], "the second answer", 30000);
      assert.deepEqual(server.requests[1].messages.map((m) => m.role), ["system", "user", "assistant", "user"]);

      // Keys never reach the page, and settings open in the panel.
      assert.equal(await browser.execute(() => typeof window.simplePdfApp.host.ai.getKey), "undefined");
      await $('.ai-panel [aria-label="AI settings"]').click();
      await $("h3*=Claude Code").waitForDisplayed();
      await screenshot("21-ask-ai-settings");
    } finally {
      await server.close();
    }
  });
});
