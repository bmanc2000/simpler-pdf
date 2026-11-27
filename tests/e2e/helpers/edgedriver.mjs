// Windows: msedgedriver must match the installed WebView2 runtime's version exactly.
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { download } from "edgedriver";

const WEBVIEW2_CLIENT = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

/** The WebView2 runtime version, from the keys its installer writes (machine-wide or per user). */
export function webView2Version() {
  const keys = [
    `HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
    `HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
    `HKCU\\Software\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
  ];
  for (const key of keys) {
    try {
      const version = execFileSync("reg", ["query", key, "/v", "pv"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).match(/pv\s+REG_SZ\s+([\d.]+)/)?.[1];
      if (version && version !== "0.0.0.0") return version;
    } catch {
      // Not installed this way; try the next key.
    }
  }
  throw new Error("The WebView2 runtime isn't installed.");
}

/** MSEDGEDRIVER overrides; otherwise the matching driver is downloaded once per version. */
export async function nativeDriver() {
  if (process.env.MSEDGEDRIVER) return process.env.MSEDGEDRIVER;
  const version = webView2Version();
  return download(version, path.join(os.tmpdir(), "simpler-pdf-msedgedriver", version));
}
