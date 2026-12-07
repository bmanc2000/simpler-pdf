// Launching the app and small DOM helpers shared by the specs.
import { spawn, spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { browser } from "@wdio/globals";
import { application, artifacts, isWindows, root } from "./paths.mjs";

/**
 * Starts a fresh copy of the app (a new WebDriver session) with `files` opened as
 * if from the command line. msedgedriver turns every argument into a "--switch",
 * so on Windows the files go through a second launch instead, which hands them
 * to the running instance exactly like "Open with" does.
 */
export async function launch(...files) {
  await browser.reloadSession({
    "wdio:enforceWebDriverClassic": true,
    "tauri:options": { application, args: isWindows ? [] : files },
  });
  await waitFor(() => !!window.simplePdfApp?.workspace.windowId, [], "the app to start");
  // Remembered settings (e.g. print options) mustn't leak between tests.
  await browser.execute(() => localStorage.clear());
  if (isWindows && files.length) openFromSecondInstance(files);
}

/** Runs the app again with `files`: the single-instance plugin passes them to the running one. */
export function openFromSecondInstance(files, cwd = root) {
  const result = spawnSync(application, files, { cwd, timeout: 30000 });
  if (result.status !== 0) throw new Error(`The second instance exited with ${result.status}: ${result.stderr}`);
}

/**
 * Like openFromSecondInstance, without waiting, so several launches can run at once
 * (as when Explorer opens a multi-selection). Resolves to the launch's exit code.
 */
export function startSecondInstance(files, cwd = root) {
  return new Promise((resolve, reject) => {
    const child = spawn(application, files, { cwd, timeout: 30000, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? signal));
  });
}

/** Waits until `fn` (run in the page) returns something truthy, and returns it. */
export async function waitFor(fn, args = [], what = String(fn), timeout = 15000) {
  let value;
  await browser.waitUntil(async () => (value = await browser.execute(fn, ...args)), { timeout, timeoutMsg: `Timed out waiting for ${what}` });
  return value;
}

export const text = (selector) => browser.execute((s) => document.querySelector(s)?.textContent ?? null, selector);
export const count = (selector) => browser.execute((s) => document.querySelectorAll(s).length, selector);
export const value = (selector) => browser.execute((s) => document.querySelector(s)?.value ?? null, selector);
export const texts = (selector) => browser.execute((s) => [...document.querySelectorAll(s)].map((e) => e.textContent), selector);

export const waitForRender = () => waitFor(() => !!document.querySelector('.page[data-page-number="1"] canvas'), [], "page 1 to render");
export const waitForRendered = () =>
  waitFor(() => !!document.querySelector(".group.group-focused .viewer-container:not([hidden]) canvas, .viewer-container:not([hidden]) canvas"), [], "the active tab to render");
export const waitForTabs = (n) => waitFor((n) => document.querySelectorAll(".tab").length === n, [n], `${n} tab(s)`);
export const waitForPage = (n) => waitFor((n) => document.querySelector(".page-input").value === String(n), [n], `page ${n}`);
export const waitForTotal = (n) => waitFor((n) => document.querySelector(".page-total").textContent === `of ${n}`, [n], `a ${n}-page document`);
export const tabLabels = () => texts(".tab .tab-label");
export const tab = (label) => browser.$(`.tab*=${label}`);

/**
 * Middle-clicks an element. WebKitWebDriver reports the release as a left-button
 * mouseup, so WebKitGTK never fires auxclick; there the event is dispatched as
 * a real middle click would.
 */
export async function middleClick(selector) {
  if (isWindows) return browser.$(selector).click({ button: "middle" });
  await browser.execute((s) => document.querySelector(s).dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true })), selector);
}

/** Presses keys together, e.g. press("Control", "f"). */
export const press = (...keys) => browser.keys(keys);

/** Runs a renderer command, as the native menu does. */
export const command = (id) => browser.execute((id) => window.simplePdfApp.commands.execute(id), id);

export async function screenshot(name) {
  await mkdir(artifacts, { recursive: true });
  await browser.saveScreenshot(path.join(artifacts, `${name}.png`));
}

/**
 * HTML5 drag and drop. WebDriver's pointer actions don't produce HTML5 drag events
 * (in WebView2 or WebKitGTK), so this dispatches the events the browser would.
 * `at` is a point in the target, as fractions of its size; `data` adds drag data.
 */
export function dragAndDrop(source, target, { at = [0.5, 0.5], data } = {}) {
  return browser.execute(
    (source, target, at, data) => {
      const from = source ? document.querySelector(source) : null;
      const to = document.querySelector(target);
      const box = to.getBoundingClientRect();
      const point = { clientX: box.left + box.width * at[0], clientY: box.top + box.height * at[1] };
      const dataTransfer = new DataTransfer();
      for (const [type, value] of Object.entries(data ?? {})) dataTransfer.setData(type, value);
      const fire = (element, type) => element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, ...point }));
      if (from) fire(from, "dragstart");
      fire(to, "dragenter");
      fire(to, "dragover");
      fire(to, "drop");
      if (from) fire(from, "dragend");
    },
    source,
    target,
    at,
    data ?? null,
  );
}
