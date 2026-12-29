import http from "node:http";
import { throwawayKey } from "../../helpers/minisign.mjs";

/**
 * A stand-in for the GitHub release that the app checks for updates. Debug builds take its
 * address and key from the environment (see src-tauri/src/updates.rs); they check, download
 * and verify as usual, but never run an installer. It runs in the wdio launcher, since the
 * app inherits its environment from there; specs set what is released with `releaseUpdate`.
 */
export async function startUpdateServer() {
  const key = throwawayKey();
  const installer = Buffer.alloc(300_000, "x");
  let release = null;
  let checks = 0;
  const server = http.createServer((req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/release" && req.method === "PUT") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        release = JSON.parse(body);
        checks = 0;
        json(200, {});
      });
    } else if (req.url === "/checks") {
      json(200, checks);
    } else if (req.url === "/latest.json") {
      checks++;
      // Like a release from before in-app updates.
      if (!release) return json(404, {});
      const platform = { url: `${url}/installer`, signature: key.sign(installer, release.signedVersion ?? release.version) };
      json(200, { version: release.version, notes: release.notes, platforms: { "windows-x86_64": platform, "linux-x86_64": platform } });
    } else if (req.url === "/installer") {
      res.writeHead(200, { "content-length": installer.length });
      res.end(installer);
    } else {
      json(404, {});
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  process.env.SIMPLER_PDF_TEST_UPDATE_ENDPOINT = `${url}/latest.json`;
  process.env.SIMPLER_PDF_TEST_UPDATE_PUBKEY = key.pubkey;
  return { close: () => new Promise((resolve) => server.close(resolve)) };
}

const at = (path) => new URL(path, process.env.SIMPLER_PDF_TEST_UPDATE_ENDPOINT);

/** What the app finds from now on: { version, notes, signedVersion? }, or null for nothing. */
export async function releaseUpdate(release) {
  const response = await fetch(at("/release"), { method: "PUT", body: JSON.stringify(release) });
  if (!response.ok) throw new Error(`The mock update server answered ${response.status}`);
}

/** How often the app asked since the last releaseUpdate. */
export const updateChecks = async () => (await fetch(at("/checks"))).json();
