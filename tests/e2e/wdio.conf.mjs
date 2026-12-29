// End-to-end tests: WebdriverIO drives the debug build through tauri-driver
// (WebKitWebDriver on Linux, msedgedriver on Windows). Run with `npm run test:e2e`;
// on headless Linux wrap it in `dbus-run-session -- xvfb-run -a`.
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { application, isWindows } from "./helpers/paths.mjs";
import { nativeDriver } from "./helpers/edgedriver.mjs";
import { startUpdateServer } from "./helpers/mock-update-server.mjs";

let driver;
let dataDir;
let updateServer;

/** Resolves once something listens on the port. */
async function waitForPort(port, timeout = 20000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const open = await new Promise((resolve) => {
      const socket = net.connect(port, "127.0.0.1", () => {
        socket.end();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
    });
    if (open) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`tauri-driver didn't start listening on port ${port}`);
}

/** The app is single-instance: a copy already running would receive the tests' files instead. */
function assertNotRunning() {
  const running = isWindows
    ? execFileSync("tasklist", ["/FI", "IMAGENAME eq simpler-pdf.exe", "/NH"], { encoding: "utf8" }).includes("simpler-pdf.exe")
    : (() => {
        try {
          execFileSync("pgrep", ["-x", "simpler-pdf"]);
          return true;
        } catch {
          return false;
        }
      })();
  if (running) throw new Error("Simpler PDF is running. Close it first: the tests' files would open in it.");
}

export const config = {
  runner: "local",
  specs: ["./specs/*.e2e.mjs"],
  maxInstances: 1,
  hostname: "127.0.0.1",
  port: 4444,
  capabilities: [{ "wdio:enforceWebDriverClassic": true, "tauri:options": { application, args: [] } }],
  logLevel: "warn",
  bail: 0,
  waitforTimeout: 15000,
  connectionRetryTimeout: 60000,
  connectionRetryCount: 1,
  framework: "mocha",
  reporters: ["spec"],
  mochaOpts: { ui: "bdd", timeout: 120000, grep: process.env.TEST_FILTER },

  async onPrepare() {
    assertNotRunning();
    // Settings, keys' metadata and web storage go here, never to the user's profile (see files.rs).
    dataDir = await mkdtemp(path.join(os.tmpdir(), "simpler-pdf-e2e-"));
    process.env.SIMPLER_PDF_DATA_DIR = dataDir;
    // Never the real releases: nothing is released until a spec says so.
    updateServer = await startUpdateServer();
    const args = isWindows ? ["--native-driver", await nativeDriver()] : [];
    driver = spawn(process.env.TAURI_DRIVER || "tauri-driver", args, { stdio: ["ignore", "inherit", "inherit"] });
    driver.on("error", (error) => console.error("tauri-driver failed to start (cargo install tauri-driver --locked):", error.message));
    await waitForPort(4444);
  },

  async onComplete() {
    driver?.kill();
    await updateServer?.close();
    if (dataDir) await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
  },
};
