# Simpler PDF

A small, fast desktop PDF reader for Windows and Linux. It renders with the same
engine as Firefox's built-in viewer ([pdf.js](https://mozilla.github.io/pdf.js/))
and keeps the interface out of the way.

Simpler PDF is the [Tauri](https://tauri.app) port of the Electron-based
Simple PDF: the same features, with a Rust backend and the system web view
(WebView2 on Windows, WebKitGTK on Linux) instead of a bundled Chromium. The
Windows installer is about 4.5 MB (Electron: 119 MB) and the installed app
about 9 MB (Electron: 375 MB), and the window appears in roughly a third of
the time.

- **Opens at full width.** Documents open in *Fit Width*. Fit Page, Actual Size
  and fixed zoom levels are one click (or shortcut) away.
- **Collapsed navigation pane.** Bookmarks, page thumbnails and comments live
  in a left sidebar that starts collapsed. Toggle it with the toolbar button or `F4`.
- **Tabs.** Open several PDFs at once, each in its own tab with its own page and
  zoom. Drag tabs to reorder them. Drag a tab onto the right or left edge of
  the document area, or use `Mod+\`, to view two documents **side by side**.
  Drag a tab out of the window, or right-click it → *Move to New Window*, to
  give it a **window of its own**, and drag it back onto any window's tab strip.
  A moved tab keeps its page, zoom, password and filled-in form fields.
- **Printing.** A print dialog like Acrobat's, with a live preview:
  - printer, copies and collate, grayscale;
  - all pages, the current page, or a range such as `1-3, 5, 8-`, with odd or
    even pages only and reverse order;
  - **Fit**, **Actual size**, **Shrink oversized pages**, **Custom scale** and
    **Multiple** pages per sheet (2–16, optional borders);
  - **two-sided** printing (flip on long or short edge);
  - paper size, and orientation (*Auto* turns pages to suit the paper);
  - comments and form fields included or left out.

  *Use system dialog…* falls back to the operating system's own dialog.
- **Full-quality rendering.** Selectable text, clickable links, form fields,
  CJK text (CMaps), non-embedded standard fonts, JPEG 2000 and ICC colour
  profiles all work. Pages are drawn pixel-for-pixel at your display's scaling
  (125%, 150%, …) and kept at full resolution when zoomed in, with GPU-accelerated
  rendering.
- **Password-protected PDFs** open once you enter the password, with any
  standard encryption (RC4, AES-128, AES-256) and passwords containing
  non-ASCII characters. Either the user or the owner password works. A wrong
  password lets you try again, and cancelling leaves the app ready for the next file.
- **Comments and review.** Select text and click *Comment* (or `Shift+Mod+H`),
  or draw a **rectangle** or a **freehand area** with the toolbar tools, then
  type your comment. The *Comments* panel lists every comment as a thread:
  **reply** to one, or delete it. Comments are saved into the PDF itself
  (*File → Save*, `Mod+S`, or *Save As…*) as standard PDF annotations, so the
  file can go back and forth between reviewers: replies made in Acrobat or
  other PDF apps show up in the same threads, and theirs show ours. See
  [Comments](#comments).
- **Grab to pan.** Hold the middle mouse button and drag: the page moves with
  the pointer, as if you had grabbed it, instead of scrolling toward it.
- **Find** (`Ctrl/⌘+F`) highlights every match. **Drag and drop** a PDF anywhere on the window to
  open it, or use *Open With* / the command line.
- **Ask AI about the document.** The ✦ toolbar button (or `Shift+Mod+A`) opens
  a chat panel on the right for questions about the whole open PDF: summarize a
  research paper, explain what a bill charges for, find a clause. Answers cite
  pages, and clicking a citation jumps there. Pick one or more AIs and each
  answers side by side; follow-up questions remember the conversation, per
  document. See [Ask AI setup](#ask-ai-setup).
- **Extensible.** Every feature above beyond opening a file is a plugin built
  on the same public API that new features use. See [docs/PLUGINS.md](docs/PLUGINS.md).

- **Default PDF viewer.** If Simpler PDF isn't your default PDF viewer, a small
  bar offers to make it so (at most once per launch; *Don't ask again* turns it
  off). *File → Make Default PDF Viewer…* does the same at any time. See
  [Make it your default PDF viewer](#make-it-your-default-pdf-viewer).
- **Updates itself** when you say so: a button in the toolbar tells you about a
  new version and what's new in it. See [Updating](#updating).

## Install

Download the file for your system from the
[Releases page](https://github.com/bmanc2000/simpler-pdf/releases).

### Windows 10/11 (64-bit)

Run `Simpler PDF_<version>_x64-setup.exe`. It installs for the current user
(no admin rights needed) into `%LOCALAPPDATA%\Simpler PDF`, adds a Start menu
shortcut (and a desktop shortcut if you leave that box ticked), registers
Simpler PDF for `.pdf` files and lists it under **Settings → Apps → Default
apps**. Uninstall it from **Settings → Apps → Installed apps**; that removes
the file association and registration too.

Silent install: `"Simpler PDF_<version>_x64-setup.exe" /S` (add `/NS` to skip
the shortcuts).

A newer installer replaces the installed version in place (same folder, one
entry under *Installed apps*), closing Simpler PDF first if it's running, and
keeps your settings, AI keys and default-viewer choice.

The builds aren't code-signed yet, so Windows SmartScreen will warn you the
first time. Click **More info → Run anyway**. Simpler PDF uses the WebView2
runtime that ships with Windows 10/11; the installer fetches it if it's missing.

### Ubuntu 22.04 / 24.04 and other Debian-based systems (64-bit)

`simpler-pdf_<version>_amd64.deb` installs the app, its menu entry (Office) and
icon, and declares it a viewer for `application/pdf`.

```bash
sudo apt install ./simpler-pdf_<version>_amd64.deb   # apt pulls in WebKitGTK 4.1 and GTK 3; also upgrades an older version
simpler-pdf some-file.pdf                             # or launch "Simpler PDF" from the app grid
sudo apt remove simpler-pdf                           # uninstall
```

### Updating

Simpler PDF looks for a new version shortly after it starts. If there is one, an
**Update available** button appears in the toolbar (only its icon in narrow
windows); nothing is downloaded yet. The button shows what's new since your
version, and **Update and Restart** downloads and installs it:

- Every window first offers to save unsaved changes; *Cancel* in any of them
  calls the update off. So does an unfinished reply, an open dialog or a print
  job on its way.
- On Linux, the system asks for an administrator password, as for any package.
- Afterwards Simpler PDF starts again and opens the files that were open, as tabs
  in one window. Password-protected ones ask for their password again.

*Help → Check for Updates…* checks at any time. To stop the check on startup,
clear **Check for updates on startup** in its dialog.

Versions up to 1.3.1 can't update themselves: install a newer one by hand once,
from the [Releases page](https://github.com/bmanc2000/simpler-pdf/releases). The
same goes for copies that weren't installed with the installer or the `.deb`.

### Make it your default PDF viewer

Use the bar's **Make default** button or *File → Make Default PDF Viewer…*:

- **Windows** doesn't let apps make themselves the default, so this opens
  **Settings → Default apps** at Simpler PDF's page; set it for `.pdf` there.
  (You can also right-click a PDF → **Open with → Choose another app**, pick
  Simpler PDF and choose **Always**.) This needs the installed app: a copy run
  from a build folder isn't registered with Windows.
- **Linux** sets it directly with `xdg-mime` (from `xdg-utils`). By hand:
  `xdg-mime default simpler-pdf.desktop application/pdf`.

## Development

### Requirements

- Node.js 26 or newer (`.nvmrc`)
- Rust 1.94 or newer (stable; the crate uses edition 2024)
- **Windows:** the WebView2 runtime (preinstalled on Windows 10/11) and the
  Visual Studio C++ build tools
- **Linux (Ubuntu/Debian):**
  ```bash
  sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev \
    libayatana-appindicator3-dev libxdo-dev build-essential pkg-config
  ```

See [Tauri's prerequisites](https://tauri.app/start/prerequisites/) for other systems.

### Getting started

```bash
npm install          # also copies pdf.js fonts/CMaps/wasm into public/pdfjs
npm run dev          # the desktop app against the Vite dev server (hot reload)
npm run dev:web      # just the viewer in a browser at http://localhost:5173
                     #   tip: append ?file=/path/to/served.pdf to load a document
```

A debug build of the app, opening a file:

```bash
npx tauri build --debug --no-bundle
src-tauri/target/debug/simpler-pdf tests/fixtures/sample.pdf   # .exe on Windows
```

The app is single-instance: launching it again (e.g. *Open with*) hands the
files to the running instance. Opening several files at once (for example a
multi-selection in Explorer, which starts the app once per file) opens them all
as tabs in one window.

### Packaging

```bash
npx tauri build                    # Windows: src-tauri/target/release/bundle/nsis/*-setup.exe
npx tauri build --bundles deb      # Linux:   src-tauri/target/release/bundle/deb/*.deb
```

`npm run build:web` (which `tauri build` runs first) also runs `npm run notices`:
it writes the third-party license notices of every Rust crate, npm package and
pdf.js asset that ships in the app to `public/THIRD_PARTY_NOTICES.txt` (and
copies `LICENSE` beside it); *Help → Third-Party Licenses* and the About dialog
show them. It needs `cargo` on the path.

The first Windows build downloads the NSIS tools. Installer settings live in
the `bundle` section of `src-tauri/tauri.conf.json`; the Windows
Default apps registration is in `src-tauri/windows/hooks.nsh` and the Linux
desktop entry template in `src-tauri/linux/simpler-pdf.desktop`.

Pushing a tag such as `v0.2.0` (it must match `package.json`'s version) runs
`.github/workflows/release.yml`, which builds the Windows installer and the
`.deb` (on Ubuntu 22.04, so it installs on 22.04 and later) and publishes them
on a GitHub Release. The release stays a draft, invisible to users, until the
installers are signed and `latest.json`, which installed copies check for
updates, is on it; a failed run can simply be run again.

A release needs:

- **A section in [CHANGELOG.md](CHANGELOG.md)** for the version (`## 1.4.0 (date)`).
  It becomes the release's notes and the update dialog's *What's new*, so keep it short.
- **The updater's signing key.** `npx tauri signer generate` makes one. The public
  key goes into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`; the private
  key and its password only into the repository secrets `TAURI_SIGNING_PRIVATE_KEY` and
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Without a matching key the
  workflow refuses to publish; ordinary builds don't need the private key.

**Back up the private key and its password** outside the repository and GitHub (secrets
can't be read back). Installed copies accept only updates signed with it: if it is lost,
everyone has to install the next version by hand, and if it leaks, whoever has it can
sign updates that those copies trust.

CI (`.github/workflows/ci.yml`) type-checks and runs the
TypeScript and Rust tests, clippy, a build and the end-to-end UI tests on
Windows and Ubuntu for every push and pull request. Neither workflow uploads Actions artifacts.

## Comments

| To | Do |
| --- | --- |
| Comment on text | Select it, then click the *Comment* button that appears (or the highlighter in the toolbar, or `Shift+Mod+H`) |
| Comment on an area | Click the rectangle or freehand tool, then drag on the page (`Esc` cancels) |
| Reply | *Reply* under the comment in the *Comments* panel |
| Delete | *Delete* under the comment or reply (a comment's replies go with it) |
| Keep them | *File → Save* (`Mod+S`) or *Save As…* (`Shift+Mod+S`) |
| Show or hide them | The eye button in the toolbar |
| Go from one to the next | The ▲ / ▼ buttons next to it, or `Ctrl+↑` / `Ctrl+↓` (while comments are shown) |
| Change their color | The colored dot in the toolbar: pick a color, or *Custom…* |

The first time, Simpler PDF asks for the name to put on your comments
(*Change* at the top of the panel). New comments, replies and deletions show
at once and mark the tab with a dot until you save; closing a tab or the
window with unsaved comments asks whether to save them.

Simpler PDF draws highlights, rectangles, ellipses and freehand areas itself, in
the color you chose: text comments as a highlight, areas with a lighter fill of
the same color and a thin, darker outline. The color and whether comments are
shown are settings of the app on your computer, shared by all its windows; they
are not saved in documents, so other people (and other PDF apps) see comments
as stored in the file. Printing also uses the colors stored in the file.

Saving appends the changes to the end of the file (an *incremental update*, as
Acrobat does), so the original content and any digital signatures are left
untouched. Comments are standard annotations: text comments are highlights,
rectangles are *Square* annotations, freehand areas are *Ink* annotations, and
replies are notes that point at the comment they answer (`/IRT`), which is how
Acrobat, Foxit, PDF-XChange, Preview and Edge thread replies too.

Comments can't be added to encrypted (password-protected or
permission-restricted) PDFs yet.

## Ask AI setup

> **Your documents and the AI services.** Nothing about your documents is sent
> anywhere until you ask a question. Then the open PDF (or its text) and your question are sent
> to the service you picked: Anthropic, OpenAI or Google for the API-key options,
> Anthropic through Claude Code, or your own server for a local model. That
> service handles them under its own terms and privacy policy, not this
> project's. Don't use a cloud service for documents you aren't allowed to
> share with it; a local model keeps everything on your machine. Answers can be
> wrong, so check them against the document (each answer cites its pages).
> Separately, on startup Simpler PDF asks GitHub whether there is a new version;
> [you can turn that off](#updating).

Open the panel and click the gear for its settings. Any of these works, and you
can use several at once:

| Connect with | What you need | How the document is sent |
| --- | --- | --- |
| **Claude** (API key) | A key from [console.anthropic.com](https://console.anthropic.com/settings/keys) | The PDF itself, so Claude also sees scans, charts and tables |
| **ChatGPT** (API key) | A key from [platform.openai.com](https://platform.openai.com/api-keys) | The PDF itself |
| **Gemini** (API key) | A key from [aistudio.google.com](https://aistudio.google.com/app/apikey) | The PDF itself |
| **Claude Code** (no key) | [Claude Code](https://claude.com/claude-code) installed, and signed in once by running `claude` in a terminal | Claude Code reads the PDF from a private folder in the app's data folder, a few pages at a time, so very long PDFs work |
| **Local model** | [Ollama](https://ollama.com) (`ollama pull llama3.1`), LM Studio, or any OpenAI-compatible server | The PDF's extracted text, up to a limit you set (local models have small context windows) |

- **Keys** are kept in the operating system's credential store (Windows
  Credential Manager, the macOS Keychain, the Secret Service on Linux, e.g.
  GNOME Keyring), never in a settings file. They stay in the Rust backend: the
  window never sees them, and all requests to AI services are made from there.
  On Linux without a keyring, keys can't be saved. API use is billed to the
  account the key belongs to.
- **Models** can be changed per service; *Load models* lists what your key or
  server offers. Defaults: `claude-opus-5-5`, `gpt-6.2-astra`, `gemini-3.8-flash`.
- **Long PDFs.** Claude takes PDFs up to 600 pages and 32 MB per request (100
  pages on its older 200K-context models), Gemini up to 1,000 pages, ChatGPT
  up to 50 MB. Past those limits, or for password-protected PDFs, the
  document's text is sent instead and the answer says so. Scanned PDFs have no
  text, so for those use a service that reads the PDF itself.
- **Claude Code** runs as `claude -p` with only its Read tool allowed (no
  shell, editing or web access). Follow-ups resume the same Claude Code session.

## Keyboard shortcuts

`Mod` is `⌘` on macOS and `Ctrl` elsewhere.

| Action | Shortcut |
| --- | --- |
| Open | `Mod+O` |
| Save / Save As | `Mod+S` / `Shift+Mod+S` |
| Comment on selected text | `Shift+Mod+H` |
| Next / previous comment | `Ctrl+↓` / `Ctrl+↑` |
| Print | `Mod+P` |
| Find / next / previous | `Mod+F` / `Enter` or `F3` / `Shift+Enter` or `Shift+F3` |
| Toggle sidebar | `F4` |
| Zoom in / out | `Mod+=` / `Mod+-` (or `Mod` + mouse wheel / pinch) |
| Fit page / actual size / fit width | `Mod+0` / `Mod+1` / `Mod+2` |
| Previous / next page | `←` / `→` |
| First / last page | `Home` / `End` |
| Move the page (pan) | Hold the middle mouse button and drag |
| Go to page | `Shift+Mod+N` |
| Close tab | `Mod+W` (or middle-click the tab) |
| Next / previous tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` (or `Ctrl+PageDown` / `Ctrl+PageUp`) |
| Split right (side by side) | `Mod+\` |
| Move tab to new window | `Shift+Mod+M` |
| Ask AI panel | `Shift+Mod+A` |

## Testing

```bash
npm run typecheck
npm test             # renderer unit tests (Vitest)
npm run test:rust    # backend unit tests (cargo test)
npm run fixtures     # regenerate tests/fixtures/*.pdf (needs Python + reportlab)
npm run test:e2e     # builds the debug app and runs the UI tests (WebdriverIO + tauri-driver)
```

CI also checks that a new version installs over the latest release
(`tests/installer/`): the Windows installer must replace it in place and close
a running copy, and the `.deb` must upgrade the package.

The UI tests need `cargo install tauri-driver --locked`; on Linux also
`webkit2gtk-driver` and `xvfb` (run `dbus-run-session -- xvfb-run -a npm run test:e2e`
when headless). On Windows the suite downloads the msedgedriver matching the
installed WebView2 (or set `MSEDGEDRIVER`). Close Simpler PDF first: the app is
single-instance. The tests use their own data folder (`SIMPLER_PDF_DATA_DIR`),
never your settings. `TEST_FILTER=text` runs matching tests only;
`E2E_PRINTER=VirtualDuplex` (after `sudo bash tests/e2e/setup-virtual-printer.sh`,
Linux) adds a real print job. Screenshots go to `tests/e2e/artifacts/`.

## Project layout

```
src-tauri/           Rust backend (Tauri 2)
  src/lib.rs         app setup, plugins and the command list
  src/windows.rs     windows, tabs moving between windows, file opening
  src/launch.rs      files the OS asks to open; second launches handed over by the single-instance plugin
  src/files.rs       staging file bytes for the renderer
  src/annotate.rs    comments: writing annotations into a PDF as an incremental update
  src/saving.rs      Save / Save As
  src/menu.rs        the native menu (items run renderer commands)
  src/print.rs       printers and printing
  src/default_app.rs default PDF viewer status and change
  src/updates.rs     in-app updates: check, download, verify, ask every window, install
  src/reopen.rs      the files to open again after an update
  src/ai/            Ask AI: settings, keys in the OS credential store, one provider per AI service
  windows/hooks.nsh  NSIS installer hooks (Default apps registration)
  linux/             .deb desktop entry template
  tauri.conf.json    app and installer configuration
src/                 Renderer (runs in the Tauri web view or a plain browser)
  app.ts             composition root: wires services together and loads plugins
  workspace/         tabs, side-by-side groups, tab drag and drop, ActiveViewer facade
  core/              framework: commands + keybindings, event bus, plugin manager
  core/startup.ts    tells the host the renderer is ready, even if a startup step fails
  host/              environment abstraction (Tauri vs. web)
  viewer/            DocumentViewer, a thin wrapper over the pdf.js PDFViewer
  ui/                toolbar, sidebar, dialogs/toasts, About dialog, brand mark
  plugins/           every user-facing feature, one folder each
  shared/ai/         Ask AI types shared with the backend's JSON
tests/unit           Vitest unit tests
tests/e2e            WebdriverIO end-to-end tests (wdio.conf.mjs, specs/)
tests/installer      upgrade checks for the Windows installer and the .deb (run in CI)
scripts/             pdf.js asset copy, third-party notices, app icon, release notes and update manifest
tools/               local npm packages for the dev tooling (see Security)
docs/                Plugin guide
```

## Security

The renderer has no direct file system or network access and runs behind a
strict Content-Security-Policy. It reaches the backend only through the Tauri
commands registered in `src-tauri/src/lib.rs` (open file dialog, windows and
tabs, printing, default viewer, Ask AI, comments, saving and updates), so it cannot read
arbitrary files. Save can only overwrite files the app opened, or a file the
user picked in the *Save As* dialog. AI
requests are made by the backend, so the renderer's CSP still allows no
network access, and API keys never reach it. Links in documents open in the
system browser.

Updates come from this repository's GitHub releases over HTTPS, and are installed only
if they were signed with the project's key for exactly the announced version. That key is
used only in the last job of the release workflow, which runs no build or install scripts.
Release notes are shown as plain text.

Dependencies are checked in CI (the `security` job): `npm audit --audit-level=moderate`
and `cargo deny check` (advisories, licenses and crate sources, configured in
`src-tauri/deny.toml`; any ignored advisory says why). Dependabot proposes weekly
updates for npm, Cargo and the GitHub Actions, which are pinned to commit SHAs.

The e2e tooling's HTML parser (`webdriverio` → `cheerio`, dev only) asks for
releases with security advisories, so `overrides` in `package.json` puts newer
ones under `cheerio`. Its selector packages need one export (`isTag`) that
`domutils` 4 dropped: `tools/domutils-compat` is `domutils` 4 plus that export.
The shim and the overrides can go once `cheerio` works with fixed releases by
itself.

One advisory is open and ignored in `deny.toml`: RUSTSEC-2026-0724 in `zbus`
(Linux only). A crafted D-Bus message can make `zbus` stop reading its
connection, so until the app restarts, opening another file doesn't reach it and
saving or reading Ask AI keys fails; no data is exposed. The sender has to reach
the session bus as the same user (or root), or be a sandboxed app allowed to talk
to the app there. The fix is only in `zbus` 6.9, and the latest stable Tauri
plugins and `keyring` still require 5.

## License

Simpler PDF is released under the [MIT License](LICENSE).

It ships third-party software under its own licenses: pdf.js (Apache-2.0) and its
fonts, CMaps and image decoders (BSD, MIT, Apache-2.0, CC0; the Liberation Sans
fonts are GPL-2.0 with a font exception), Tauri and roughly 400 other Rust crates
(mostly MIT and/or Apache-2.0, a few MPL-2.0, Unicode-3.0, BSD, ISC and Zlib).
Their notices are generated into every build (see [Packaging](#packaging)) and
shown in the app under *Help → Third-Party Licenses*. `cargo deny check` keeps
Rust dependencies to licenses compatible with shipping the app under MIT.

Contributions are accepted under the same MIT License.
