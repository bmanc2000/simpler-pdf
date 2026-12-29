import { describe, expect, it } from "vitest";
import { version } from "../../package.json";
import tauriConfig from "../../src-tauri/tauri.conf.json";
import { changelogSection, changelogSince, readChangelog } from "../../scripts/changelog.mjs";
import { latestJson, parsePublicKey } from "../../scripts/latest-json.mjs";
import { throwawayKey } from "../helpers/minisign.mjs";

describe("changelog", () => {
  const changelog = "# Changelog\n\nIntro.\n\n## Unreleased\n\n## 1.10.0 (2027-01-02)\r\n\r\n- Ten.\r\n- Eleven.\n\n## 1.1.0\n\n### Part\n\n- One.\n";

  it("extracts one version's section", () => {
    expect(changelogSection(changelog, "1.10.0")).toBe("- Ten.\n- Eleven.");
    expect(changelogSection(changelog, "1.1.0")).toBe("### Part\n\n- One.");
  });

  it("fails when the section is missing or empty", () => {
    expect(() => changelogSection(changelog, "1.1")).toThrow(/no section/);
    expect(() => changelogSection(changelog, "Unreleased")).toThrow(/empty/);
  });

  it("collects a version's section and the ones before it, for people who skipped some", () => {
    const three = `${changelog}\n## 1.0.0\n\n- Zero.\n`;
    expect(changelogSince(three, "1.10.0")).toBe("## 1.10.0 (2027-01-02)\n\n- Ten.\n- Eleven.\n\n## 1.1.0\n\n### Part\n\n- One.\n\n## 1.0.0\n\n- Zero.");
    expect(changelogSince(three, "1.10.0", 2)).not.toContain("Zero");
    expect(changelogSince(three, "1.0.0")).toBe("## 1.0.0\n\n- Zero.");
    expect(() => changelogSince(three, "2.0.0")).toThrow(/no section/);
  });

  it("has the current version, and one for every release so far", () => {
    for (const released of [version, "1.0.0", "1.1.0", "1.2.0", "1.3.0", "1.3.1"]) expect(changelogSection(readChangelog(), released)).toMatch(/^- /);
  });
});

describe("latest.json", () => {
  const key = throwawayKey();
  const exe = Buffer.from("MZ installer");
  const deb = Buffer.from("!<arch> package");
  const files = [
    { name: "Simpler.PDF_2.0.0_x64-setup.exe", bytes: exe, signature: `${key.sign(exe, "2.0.0")}\n` },
    { name: "simpler-pdf_2.0.0_amd64.deb", bytes: deb, signature: key.sign(deb, "2.0.0") },
  ];
  const input = { version: "2.0.0", notes: "- New.", date: new Date(0), files, downloads: "https://example.com/download", pubkey: key.pubkey };
  const withExe = (change: object) => ({ ...input, files: [{ ...files[0], ...change }, files[1]] });

  it("lists both installers with their signatures", () => {
    expect(latestJson(input)).toEqual({
      version: "2.0.0",
      notes: "- New.",
      pub_date: "1970-01-01T00:00:00.000Z",
      platforms: {
        "windows-x86_64-nsis": { url: "https://example.com/download/v2.0.0/Simpler.PDF_2.0.0_x64-setup.exe", signature: key.sign(exe, "2.0.0") },
        "linux-x86_64-deb": { url: "https://example.com/download/v2.0.0/simpler-pdf_2.0.0_amd64.deb", signature: key.sign(deb, "2.0.0") },
      },
    });
  });

  it("needs both installers and their signatures", () => {
    expect(() => latestJson({ ...input, files: [files[0]] })).toThrow(/linux-x86_64-deb, found 0/);
    expect(() => latestJson(withExe({ signature: undefined }))).toThrow(/no signature/);
  });

  it("refuses signatures the app would refuse", () => {
    expect(() => latestJson(withExe({ bytes: Buffer.from("MZ changed") }))).toThrow(/doesn't match the file/);
    expect(() => latestJson(withExe({ signature: throwawayKey().sign(exe, "2.0.0") }))).toThrow(/another key/);
    expect(() => latestJson(withExe({ signature: key.sign(exe, "1.0.0") }))).toThrow(/not signed for version 2.0.0/);
    expect(() => latestJson(withExe({ signature: key.sign(exe) }))).toThrow(/not signed for version/);
  });

  it("refuses a public key the app couldn't read", () => {
    expect(() => parsePublicKey(key.pubkey)).not.toThrow();
    for (const spoiled of [`${key.pubkey} `, ` ${key.pubkey}`, `${key.pubkey}\n`, `${key.pubkey.slice(0, 60)}\n${key.pubkey.slice(60)}`]) {
      expect(() => parsePublicKey(spoiled)).toThrow(/space or line break/);
    }
    const inner = Buffer.from(key.pubkey, "base64").toString().split("\n");
    expect(() => parsePublicKey(Buffer.from(`${inner[0]}\n${inner[1]} \n`).toString("base64"))).toThrow(/isn't a public key/);
  });

  it("accepts the app's own public key", () => {
    expect(() => parsePublicKey(tauriConfig.plugins.updater.pubkey)).not.toThrow();
  });

  it("refuses a placeholder instead of a public key", () => {
    expect(() => parsePublicKey("REPLACE_WITH_UPDATER_PUBLIC_KEY")).toThrow(/placeholder/);
    expect(() => latestJson({ ...input, pubkey: "" })).toThrow(/isn't a public key/);
  });
});
