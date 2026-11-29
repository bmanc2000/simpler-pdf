// Writes public/THIRD_PARTY_NOTICES.txt (and copies LICENSE to public/LICENSE.txt): the license and copyright notices of everything
// that ships inside the app (Rust crates compiled into the binary, JavaScript bundled into
// the renderer, and the pdf.js fonts, CMaps and decoders copied to public/pdfjs). The
// About dialog shows this file. Run by `npm run build:web` (so every release has it);
// needs `cargo` and an `npm install`.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const outFile = path.join(root, "public", "THIRD_PARTY_NOTICES.txt");
// The platforms releases are built for (see src-tauri/deny.toml).
const TARGETS = ["x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu"];
const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright|unlicense)([-._].*)?$/i;

function licenseFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => LICENSE_FILE.test(name) && statSync(path.join(dir, name)).isFile())
    .sort()
    .map((name) => ({ name, text: readFileSync(path.join(dir, name), "utf8").replace(/\r\n/g, "\n").trim() }));
}

/** Rust crates linked into the app on either release platform (normal dependencies only: no build or dev tools). */
function rustPackages() {
  const found = new Map();
  for (const target of TARGETS) {
    const json = execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--filter-platform", target], {
      cwd: path.join(root, "src-tauri"),
      maxBuffer: 256 * 1024 * 1024,
      encoding: "utf8",
    });
    const meta = JSON.parse(json);
    const nodes = new Map(meta.resolve.nodes.map((node) => [node.id, node]));
    const packages = new Map(meta.packages.map((pkg) => [pkg.id, pkg]));
    const seen = new Set();
    const stack = [meta.resolve.root];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      for (const dep of nodes.get(id).deps) if (dep.dep_kinds.some((kind) => kind.kind === null)) stack.push(dep.pkg);
    }
    seen.delete(meta.resolve.root);
    for (const id of seen) {
      const pkg = packages.get(id);
      const key = `${pkg.name}@${pkg.version}`;
      if (found.has(key)) continue;
      const dir = path.dirname(pkg.manifest_path);
      const files = licenseFiles(dir);
      if (pkg.license_file && !files.some((f) => path.join(dir, f.name) === path.resolve(dir, pkg.license_file))) {
        const file = path.resolve(dir, pkg.license_file);
        if (existsSync(file)) files.push({ name: path.basename(file), text: readFileSync(file, "utf8").trim() });
      }
      found.set(key, {
        name: pkg.name,
        version: pkg.version,
        license: pkg.license ?? "See license file",
        url: pkg.repository ?? `https://crates.io/crates/${pkg.name}`,
        authors: pkg.authors ?? [],
        files,
      });
    }
  }
  return [...found.values()];
}

/** npm packages bundled into the renderer: the production dependencies and everything they depend on. */
function npmPackages() {
  const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8")).packages;
  const found = new Map();
  const visit = (name, from) => {
    // Resolve as Node does: the nearest node_modules up from the dependent package.
    let base = from;
    let key;
    for (;;) {
      key = `${base ? `${base}/` : ""}node_modules/${name}`;
      if (lock[key] || !base) break;
      base = base.includes("node_modules/") ? base.slice(0, base.lastIndexOf("/node_modules/")) : "";
    }
    const entry = lock[key];
    if (!entry || found.has(key)) return;
    found.set(key, entry);
    for (const dep of Object.keys(entry.dependencies ?? {})) visit(dep, key);
  };
  for (const dep of Object.keys(lock[""].dependencies ?? {})) visit(dep, "");
  return [...found].map(([key, entry]) => {
    const dir = path.join(root, key);
    const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    return {
      name: pkg.name,
      version: pkg.version,
      license: entry.license ?? pkg.license ?? "See license file",
      url: typeof pkg.repository === "string" ? pkg.repository : (pkg.repository?.url ?? pkg.homepage ?? `https://www.npmjs.com/package/${pkg.name}`),
      authors: [],
      files: licenseFiles(dir),
    };
  });
}

/** pdf.js's runtime assets (copied by copy-pdfjs-assets.mjs) carry their own licenses. */
function pdfjsAssets() {
  const pdfjs = path.join(root, "node_modules", "pdfjs-dist");
  const groups = [
    ["pdf.js CMaps (Adobe)", "cmaps", "BSD-3-Clause"],
    ["pdf.js standard fonts (Foxit, Liberation Sans)", "standard_fonts", "BSD-3-Clause; Liberation fonts: GPL-2.0 with font exception"],
    ["pdf.js ICC profile", "iccs", "CC0-1.0"],
    ["pdf.js image decoders and JavaScript engine (OpenJPEG, PDFium JBIG2, qcms, QuickJS)", "wasm", "BSD-2-Clause, BSD-3-Clause, MIT, Apache-2.0"],
  ];
  return groups.map(([name, dir, license]) => ({
    name,
    version: "",
    license,
    url: "https://github.com/mozilla/pdf.js",
    authors: [],
    files: licenseFiles(path.join(pdfjs, dir)),
  }));
}

function render(sections) {
  const rule = "=".repeat(78);
  const out = [
    "Simpler PDF: third-party notices",
    "",
    "Simpler PDF is released under the MIT License (see LICENSE). It includes the",
    "following third-party software, each under its own license. Their license texts",
    "and copyright notices are reproduced below as those licenses require.",
    "",
    "The Liberation Sans fonts (part of pdf.js's standard fonts) are licensed under the",
    "GNU General Public License v2 with a font exception. They are separate font files",
    "that the app loads; their corresponding source is the font files themselves, and",
    "is also available from https://github.com/liberationfonts and",
    "https://github.com/mozilla/pdf.js.",
    "",
    "Crates under the Mozilla Public License 2.0 are used unmodified; their source is",
    "available from https://crates.io.",
    "",
  ];
  // Identical texts (most Apache-2.0 copies) are printed once; later packages point back to them.
  const firstWithText = new Map();
  for (const [title, packages] of sections) {
    out.push(rule, title, rule, "");
    for (const pkg of packages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))) {
      const label = `${pkg.name}${pkg.version ? ` ${pkg.version}` : ""}`;
      out.push("-".repeat(78), label, `License: ${pkg.license}`, `Source: ${pkg.url.replace(/^git\+/, "")}`);
      if (pkg.authors.length) out.push(`Authors: ${pkg.authors.join(", ")}`);
      out.push("");
      if (!pkg.files.length) {
        const ids = [...new Set(pkg.license.match(/[A-Za-z0-9.+-]+/g) ?? [])].filter((id) => !["AND", "OR", "WITH"].includes(id));
        out.push(
          "This package ships no license file. Its license, as published on its package",
          `registry, is ${pkg.license}${pkg.authors.length ? `, copyright ${pkg.authors.join(", ")}` : ""}. Full texts:`,
          ...ids.map((id) => `  https://spdx.org/licenses/${id}.html`),
          "",
        );
      }
      for (const file of pkg.files) {
        const first = firstWithText.get(file.text);
        if (first) {
          out.push(`--- ${file.name}: same text as ${first} above ---`, "");
        } else {
          firstWithText.set(file.text, `${file.name} of ${label}`);
          out.push(`--- ${file.name} ---`, "", file.text, "");
        }
      }
    }
  }
  return out.join("\n");
}

const rust = rustPackages();
const npm = npmPackages();
const assets = pdfjsAssets();
const missing = [...rust, ...npm].filter((pkg) => !pkg.files.length).map((pkg) => `${pkg.name}@${pkg.version}`);
await mkdir(path.dirname(outFile), { recursive: true });
await copyFile(path.join(root, "LICENSE"), path.join(root, "public", "LICENSE.txt"));
await writeFile(
  outFile,
  render([
    ["JavaScript (bundled into the app's interface)", npm],
    ["pdf.js runtime assets", assets],
    ["Rust crates (compiled into the app)", rust],
  ]),
);
console.log(
  `Third-party notices: ${rust.length} crates, ${npm.length} npm packages, ${assets.length} asset groups -> ${path.relative(root, outFile)}` +
    (missing.length ? `\n  No license file shipped (linked to the SPDX text): ${missing.join(", ")}` : ""),
);
