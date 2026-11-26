# Simple PDF

A simple, fast desktop PDF reader. It renders with the same engine as Firefox's
built-in viewer ([pdf.js](https://mozilla.github.io/pdf.js/)) and keeps the
interface out of the way:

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

  Pages are rendered at 300 DPI. *Use system dialog…* falls back to the
  operating system's own dialog.
- **Full-quality rendering.** Selectable text, clickable links, form fields,
  CJK text (CMaps), non-embedded standard fonts, JPEG 2000 and ICC colour
  profiles all work. Pages are drawn pixel-for-pixel at your display's scaling
  (125%, 150%, …) and kept at full resolution when zoomed in, with GPU-accelerated
  rendering.
- **Password-protected PDFs** open once you enter the password, with any
  standard encryption (RC4, AES-128, AES-256) and passwords containing
  non-ASCII characters. Either the user or the owner password works. A wrong
  password lets you try again, and cancelling leaves the app ready for the next file.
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

## Install

Download the file for your system from the
[Releases page](https://github.com/bmanc2000/simple-pdf/releases).

### Windows 10/11 (64-bit)

| File | Use it to |
| --- | --- |
| `Simple-PDF-<version>-x64-portable.exe` | **Try it out.** A single file that runs without installing anything. Double-click it, or drag a PDF onto it. |
| `Simple-PDF-Setup-<version>-x64.exe` | **Install it** (per user, no admin rights needed), with Start menu and desktop shortcuts. You need this to make it your default PDF reader. |

The builds aren't code-signed yet, so Windows SmartScreen will warn you the
first time. Click **More info → Run anyway**.

**Make it your default PDF reader:** after installing, open
**Settings → Apps → Default apps**, search for `.pdf`, and choose **Simple PDF**.
You can also right-click a PDF → **Open with → Choose another app**, pick
Simple PDF and tick **Always**.
Uninstall it from **Settings → Apps → Installed apps**.

### Ubuntu 24.04 / 26.04 (64-bit)

`simple-pdf_<version>_amd64.deb` is a single package that installs the app,
its menu entry and icon. It also adds the AppArmor profile Ubuntu 24.04+
requires for Electron apps.

```bash
sudo apt install ./simple-pdf_<version>_amd64.deb   # install (apt pulls in any missing libraries)
simple-pdf some-file.pdf                            # or launch "Simple PDF" from the app grid
sudo apt remove simple-pdf                          # uninstall
```

Installing doesn't change your default PDF reader. Once you're happy with it:
right-click a PDF in Files → **Open With… →** select **Simple PDF** → turn on
**Always use for this file type**. Or run:

```bash
gio mime application/pdf simple-pdf.desktop
```

## Development

### Getting started

Requirements: Node.js 22.13 or newer.

```bash
npm install          # also copies pdf.js fonts/CMaps/wasm into public/pdfjs
npm start            # build and launch the app
npm run dev          # launch Electron against the Vite dev server (hot reload)
npm run dev:web      # run the viewer in a browser at http://localhost:5173
                     #   tip: append ?file=/path/to/served.pdf to load a document
```

Open a file from the command line with `npx electron . path/to/file.pdf`
after building.

### Packaging

```bash
npm run dist:linux   # release/simple-pdf_<version>_amd64.deb
npm run dist:win     # release/*.exe (installer + portable); build on Windows
```

Pushing a tag such as `v0.1.0` runs `.github/workflows/release.yml`. It builds
both platforms on GitHub's Windows and Ubuntu runners, smoke-tests each
packaged app, and publishes them as a GitHub Release. Pull requests that touch
packaging run the same builds and attach the files to the workflow run.
`python3 scripts/make-icon.py` regenerates the icons in `build/`.

## Ask AI setup

Open the panel and click the gear for its settings. Any of these works, and you
can use several at once:

| Connect with | What you need | How the document is sent |
| --- | --- | --- |
| **Claude** (API key) | A key from [console.anthropic.com](https://console.anthropic.com/settings/keys) | The PDF itself, so Claude also sees scans, charts and tables |
| **ChatGPT** (API key) | A key from [platform.openai.com](https://platform.openai.com/api-keys) | The PDF itself |
| **Gemini** (API key) | A key from [aistudio.google.com](https://aistudio.google.com/app/apikey) | The PDF itself |
| **Claude Code** (no key) | [Claude Code](https://claude.com/claude-code) installed, and signed in once by running `claude` in a terminal | Claude Code reads the PDF from a private folder in the app's data folder, a few pages at a time, so very long PDFs work |
| **Local model** | [Ollama](https://ollama.com) (`ollama pull llama3.1`), LM Studio, or any OpenAI-compatible server | The PDF's extracted text, up to a limit you set (local models have small context windows) |

- **Keys** are encrypted with the operating system's keychain (DPAPI on
  Windows, Keychain on macOS, the Secret Service on Linux) and stored in the
  app's settings folder. They stay in the main process: the window never sees
  them, and all requests to AI services are made from there. API use is billed
  to the account the key belongs to.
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
| Print | `Mod+P` |
| Find / next / previous | `Mod+F` / `Enter` or `F3` / `Shift+Enter` or `Shift+F3` |
| Toggle sidebar | `F4` |
| Zoom in / out | `Mod+=` / `Mod+-` (or `Mod` + mouse wheel / pinch) |
| Fit page / actual size / fit width | `Mod+0` / `Mod+1` / `Mod+2` |
| Previous / next page | `←` / `→` |
| First / last page | `Home` / `End` |
| Go to page | `Shift+Mod+N` |
| Close tab | `Mod+W` (or middle-click the tab) |
| Next / previous tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` (or `Ctrl+PageDown` / `Ctrl+PageUp`) |
| Split right (side by side) | `Mod+\` |
| Move tab to new window | `Shift+Mod+M` |
| Ask AI panel | `Shift+Mod+A` |

## Testing

```bash
npm test             # unit tests (Vitest)
npm run test:e2e     # builds, then drives the real Electron app with Playwright
                     #   on headless Linux: xvfb-run -a npm run test:e2e
npm run fixtures     # regenerate tests/fixtures/*.pdf (needs Python + reportlab)
TEST_FILTER=print npm run test:e2e          # run only matching e2e tests
E2E_PRINTER=VirtualDuplex npm run test:e2e  # also print through CUPS to a virtual
                                            #   printer from tests/e2e/setup-virtual-printer.sh
```

The end-to-end suite checks the full-width default, the collapsed sidebar,
bookmarks, thumbnails, comments, navigation, zoom, find, password prompts,
tabs, side-by-side views, moving tabs between windows, the Ask AI panel
(against a mock local model server), and the print dialog
(the exact settings sent to the printer and the printed sheets). In CI it also
prints to a virtual CUPS printer and checks that copies, two-sided and
grayscale reach the print driver. Screenshots go
to `tests/e2e/artifacts/`.

## Project layout

```
electron/            Main process: window, menus, file opening, print dialog, IPC
  main.ts            windows, app:// protocol, single-instance, OS file associations, tab hand-over, printing
  preload.ts         the small, typed bridge exposed to the renderer
  ai/                Ask AI: settings and encrypted keys, one provider per AI service, Claude Code runner
src/                 Renderer (runs in Electron or a plain browser)
  app.ts             composition root: wires services together and loads plugins
  workspace/         tabs, side-by-side groups, tab drag and drop, ActiveViewer facade
  core/              framework: commands + keybindings, event bus, plugin manager
  host/              environment abstraction (Electron vs. web)
  viewer/            DocumentViewer, a thin wrapper over the pdf.js PDFViewer
  ui/                toolbar, sidebar, dialogs/toasts
  plugins/           every user-facing feature, one folder each
tests/unit           Vitest unit tests
tests/e2e            Playwright + Electron end-to-end tests
docs/                Architecture and plugin guide
```

## Security

The renderer runs with `contextIsolation`, `sandbox` and no Node.js access,
behind a strict Content-Security-Policy. It is served from a custom `app://`
scheme rather than `file://`. Only open-file, print and Ask AI go over IPC; the
renderer cannot read arbitrary files. AI requests are made by the main process,
so the renderer's CSP still allows no network access, and API keys never reach it. Links in documents open in the system
browser, and in-app navigation away from the viewer is blocked.
