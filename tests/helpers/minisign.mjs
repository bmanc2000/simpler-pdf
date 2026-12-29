// Minisign keys and signatures as `tauri signer` writes them, made in memory: throwaway
// keys for the tests, never written anywhere.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

export function throwawayKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = randomBytes(8);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const encode = (text) => Buffer.from(text).toString("base64");
  return {
    /** For plugins.updater.pubkey. */
    pubkey: encode(`untrusted comment: minisign public key\n${Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")}\n`),
    /** A .sig file's contents. */
    sign(bytes, version) {
      const signature = sign(null, createHash("blake2b512").update(bytes).digest(), privateKey);
      const comment = `timestamp:1700000000\tfile:installer${version ? `\tversion:${version}` : ""}`;
      const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
      return encode(
        `untrusted comment: signature from a test key\n${Buffer.concat([Buffer.from("ED"), id, signature]).toString("base64")}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`,
      );
    },
  };
}
