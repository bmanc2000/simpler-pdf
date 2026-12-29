// The update manifest (latest.json) that installed copies of the app check, see
// src-tauri/src/updates.rs. Used by the release workflow.
//
//   node scripts/latest-json.mjs check-key       fails unless tauri.conf.json has a real public key
//   node scripts/latest-json.mjs create <dir>    writes <dir>/latest.json for the signed installers in <dir>
import { createHash, createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changelogSince, readChangelog } from "./changelog.mjs";

/** Installers by the key the app looks itself up with: <os>-<arch>-<bundle type>. */
const PLATFORMS = {
  "windows-x86_64-nsis": /_x64-setup\.exe$/,
  "linux-x86_64-deb": /_amd64\.deb$/,
};

/** Strict, unlike Buffer.from: the app doesn't accept whitespace or anything else that isn't base64. */
function decode(text) {
  const bytes = Buffer.from(text, "base64");
  if (!text || bytes.toString("base64") !== text) throw new Error("not valid base64");
  return bytes;
}
const lines = (bytes) => bytes.toString("utf8").split(/\r?\n/);

/**
 * Reads a public key as `tauri signer generate` writes it (a base64-encoded minisign key file).
 * As strict as the app: with a stray space in it, every installed copy would refuse all updates.
 */
export function parsePublicKey(pubkey) {
  let key;
  try {
    key = decode(lines(decode(pubkey))[1] ?? "");
  } catch {
    // Reported below.
  }
  if (key?.length !== 42 || key.subarray(0, 2).toString() !== "Ed") {
    throw new Error("plugins.updater.pubkey in src-tauri/tauri.conf.json isn't a public key (is it still the placeholder, or is there a space or line break in it?)");
  }
  // The DER header of an Ed25519 public key.
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]);
  return { id: key.subarray(2, 10), key: createPublicKey({ key: der, format: "der", type: "spki" }) };
}

/**
 * Checks a .sig file's contents like the app will: that the key in tauri.conf.json signed
 * exactly these bytes, for this version. Catches a signing key that doesn't match before
 * every installed copy refuses the update.
 */
export function verifySignature(bytes, signature, publicKey, version) {
  const [, main, trusted, global] = lines(decode(signature.trim()));
  const raw = decode(main ?? "");
  const comment = (trusted ?? "").replace(/^trusted comment: /, "");
  if (raw.length !== 74 || raw.subarray(0, 2).toString() !== "ED") throw new Error("not a minisign signature");
  if (!raw.subarray(2, 10).equals(publicKey.id)) throw new Error("signed with another key than the public key in tauri.conf.json");
  const hash = createHash("blake2b512").update(bytes).digest();
  if (!verify(null, hash, publicKey.key, raw.subarray(10))) throw new Error("the signature doesn't match the file");
  if (!verify(null, Buffer.concat([raw.subarray(10), Buffer.from(comment)]), publicKey.key, decode(global ?? ""))) throw new Error("the signature's comment was changed");
  if (!comment.split("\t").includes(`version:${version}`)) throw new Error(`not signed for version ${version}`);
}

/** `files`: { name, bytes, signature } per installer, named as on the release. */
export function latestJson({ version, notes, date, files, downloads, pubkey }) {
  const publicKey = parsePublicKey(pubkey);
  const platforms = {};
  for (const [platform, pattern] of Object.entries(PLATFORMS)) {
    const matches = files.filter((file) => pattern.test(file.name));
    if (matches.length !== 1) throw new Error(`Expected one installer for ${platform}, found ${matches.length}`);
    const [{ name, bytes, signature }] = matches;
    if (!signature) throw new Error(`${name} has no signature`);
    try {
      verifySignature(bytes, signature, publicKey, version);
    } catch (error) {
      throw new Error(`${name}: ${error.message}`);
    }
    platforms[platform] = { signature: signature.trim(), url: `${downloads}/v${version}/${encodeURIComponent(name)}` };
  }
  return { version, notes, pub_date: date.toISOString(), platforms };
}

function main([command, dir]) {
  const json = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const { pubkey } = json("../src-tauri/tauri.conf.json").plugins.updater;
  if (command === "check-key") {
    parsePublicKey(pubkey);
    return;
  }
  if (command !== "create" || !dir) throw new Error("Usage: node scripts/latest-json.mjs check-key | create <dir>");
  const { version, homepage } = json("../package.json");
  const names = readdirSync(dir);
  const files = names
    .filter((name) => Object.values(PLATFORMS).some((pattern) => pattern.test(name)))
    .map((name) => ({
      name,
      bytes: readFileSync(path.join(dir, name)),
      signature: names.includes(`${name}.sig`) ? readFileSync(path.join(dir, `${name}.sig`), "utf8") : undefined,
    }));
  const manifest = latestJson({ version, notes: changelogSince(readChangelog(), version), date: new Date(), files, downloads: `${homepage}/releases/download`, pubkey });
  writeFileSync(path.join(dir, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`latest.json for ${version}: ${Object.keys(manifest.platforms).join(", ")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
