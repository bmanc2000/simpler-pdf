# Writing plugins

Simple PDF has a small core (open a document, show it) and puts everything else
in plugins: the bookmarks, thumbnails and comments panels, find, print, zoom,
page navigation, middle-button grab to pan, in-app updates, and the Ask AI panel. New features
use the same API, so look at [`src/plugins/`](../src/plugins) for working
examples.

## Anatomy

```ts
import type { Plugin } from "../../core/plugin";

export const wordCountPlugin: Plugin = {
  id: "acme.word-count",           // unique and stable
  name: "Word count",
  dependsOn: [],                   // ids of plugins that must activate first
  activate(ctx) {
    // Register commands, toolbar items, sidebar panels and event listeners here.
    // Add every returned Disposable to ctx.subscriptions so it's cleaned up on deactivate.
  },
  deactivate() {
    // Optional: extra cleanup beyond ctx.subscriptions.
  },
};
```

Register it in [`src/plugins/index.ts`](../src/plugins/index.ts) to ship it
built in, or at runtime with `app.use(plugin)` before `app.start()`. For
runtime plugins loaded after startup, call
`app.plugins.register(plugin)` and then `app.plugins.activate(plugin.id)`.

## The plugin context

| Member | What it's for |
| --- | --- |
| `viewer` | The **active tab's** viewer, as a stable `ActiveViewer` facade: the open document (`viewer.document?.pdf` is a pdf.js `PDFDocumentProxy`), page navigation (`goToPage`, `goToDestination`, `scrollToPoint`), zoom (`setZoom`, `zoomIn`, `zoomBy`), `focus()`. Its methods always act on whichever tab is active, so it's safe to hold on to. `viewer.current` is the underlying `DocumentViewer` (or null), with the raw pdf.js objects `pdfViewer`, `pdfEventBus`, `linkService` and `findController`. |
| `events` | Typed app events. `document:loading`, `document:loaded`, `document:error`, `document:closed`, `page:changed` and `zoom:changed` come from the **active tab only**. `viewer:changed` fires when the active tab changes: refresh anything derived from the current document. Also `sidebar:toggled`. |
| `commands` | `register({ id, title, run, isEnabled?, keybindings? })`. Commands drive toolbar buttons, keyboard shortcuts and the native menu. |
| `toolbar` | `addButton({ id, section, order, icon, command, label? })` (`label` shows text beside the icon, like *Ask AI*) or `add({ id, section, order, element })` for custom controls. Sections are `start`, `center` and `end`. Call `refresh()` after state changes that affect `isEnabled`. |
| `sidebar` | `addPanel({ id, title, icon, order, render(container) })`. `render` runs lazily the first time the panel is shown. You can also call `open(id)`, `close()` and `toggle()`. |
| `overlays` | `toast(message)`, `prompt({...})` (also `multiline`, `required`), `choose({ title, choices, cancelId })` for a question with buttons, `progress(title, onCancel)`, `contextMenu(x, y, items)`. |
| `workspace` | All tabs and side-by-side groups in the window: `tabs`, `activeTab`, `activeGroup`, `groups`, `open()`, `activate()`, `close()`, `move()`, `split()`, `tabFromElement()`. Each group has an `overlay` element for floating UI (the find bar lives in `workspace.activeGroup.overlay`). Listen to `workspace.events` for `active:changed` and `tabs:changed`. `pendingWork` is what an update must not cut short, see [below](#surviving-an-update). |
| `host` | The environment: `openFileDialog()`, `getPrinters()`, `print(options?)`, `kind` (`"tauri"` or `"web"`), `isMac`, `supportsWindows`, moving tabs between windows (`detachTab`, `requestTab`), and in the desktop app `annotate(data, edits)` (add or delete comments, see the comments plugin), `saveFile`/`saveFileAs`, and `updates` (finding and installing new versions; the updates plugin is its user interface). |
| `subscriptions` | Put disposables here. Everything in it is released when the plugin deactivates. |

Built-in items use orders in multiples of 10, so you can slot your own in
between them.

## Example: a sidebar panel with document info

```ts
import type { Plugin } from "../../core/plugin";
import { h } from "../../ui/dom";

export const documentInfoPlugin: Plugin = {
  id: "acme.document-info",
  activate({ viewer, sidebar, events, subscriptions }) {
    let container: HTMLElement | null = null;

    const render = async () => {
      if (!container) return;
      const pdf = viewer.document?.pdf;
      if (!pdf) return void container.replaceChildren(h("p", { class: "panel-empty" }, "No document open."));
      const { info } = await pdf.getMetadata();
      const rows = Object.entries(info as Record<string, unknown>)
        .filter(([, value]) => typeof value === "string" && value)
        .map(([key, value]) => h("div", {}, h("strong", {}, `${key}: `), String(value)));
      container.replaceChildren(...rows, h("div", {}, `Pages: ${pdf.numPages}`));
    };

    subscriptions.add(
      sidebar.addPanel({
        id: "document-info",
        title: "Document Info",
        icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></svg>',
        order: 40,
        render(element) {
          container = element;
          void render();
          return { dispose: () => (container = null) };
        },
      }),
    );
    subscriptions.add(events.on("document:loaded", () => void render()));
    subscriptions.add(events.on("viewer:changed", () => void render()));
  },
};
```

## Adding an AI service to Ask AI

The Ask AI panel ([`src/plugins/ai-chat/`](../src/plugins/ai-chat)) talks to AI
services through the host (`ctx.host.ai`); the requests themselves run in the
Rust backend ([`src-tauri/src/ai/`](../src-tauri/src/ai)), where API keys are kept.
To add a service, write a provider module in `src-tauri/src/ai/providers/`
(its `send` and `list_models`), list it in `answer` in `providers/mod.rs` and
in `PROVIDER_IDS` (both `src-tauri/src/ai/types.rs` and `src/shared/ai/types.ts`),
and give it a label in `src/shared/ai/types.ts` and its document limits in
`src/shared/ai/document.ts`.

## Example: a command with a toolbar button and shortcut

```ts
export const rotatePlugin: Plugin = {
  id: "acme.rotate",
  activate({ viewer, commands, toolbar, subscriptions }) {
    subscriptions.add(
      commands.register({
        id: "view.rotateClockwise",
        title: "Rotate Clockwise",
        keybindings: ["Mod+]"],
        isEnabled: () => !!viewer.document,
        run: () => {
          const pdfViewer = viewer.current!.pdfViewer;
          pdfViewer.pagesRotation = (pdfViewer.pagesRotation + 90) % 360;
        },
      }),
    );
    subscriptions.add(
      toolbar.addButton({ id: "rotate", section: "end", order: 5, icon: "pages", command: "view.rotateClockwise" }),
    );
  },
};
```

To put a command in the native application menu as well, add an entry in
`build()` in [`src-tauri/src/menu.rs`](../src-tauri/src/menu.rs) with
`item(app, label, commandId, shortcut)`. The shortcut is only shown there; the
renderer's keybinding service handles the key itself.

## Changing the document

A plugin that changes the PDF (as the comments plugin does) produces new bytes and
hands them to the tab's viewer with `viewer.current.replaceData(bytes)`. The
document reloads at the same page, zoom and scroll position and counts as
*modified* (`document:modified` fires, the tab shows a dot) until the user
saves it with `file.save` / `file.saveAs`; closing it first asks to save.

## Surviving an update

Installing an update ends the app without the windows' usual close events. Before
that, each window stops taking input, waits for work under way, and offers to save
documents marked as modified. Tell it about anything else that would be lost:

```ts
// Work that finishes by itself. The optional text completes "Simpler PDF is still …",
// for when it takes longer than the update waits (30 seconds).
await workspace.pendingWork.track(exportPages(), "exporting pages");

// Something only the user can finish: return what to tell them, or null if there is nothing.
subscriptions.add(workspace.pendingWork.addDraftCheck(() => (input.value ? "A note isn’t finished. Save or discard it, then try again." : null)));
```

Both call the update off rather than lose anything. An open dialog from `overlays`
does so by itself.

## Changing how pages are drawn

`addDocumentPreparer(prepare)` (from `src/viewer/document-viewer.ts`) runs
`prepare(pdf, viewer)` for every document any tab opens, after it loads and
before its pages are shown; the document waits for it, so keep it quick. The
comments plugin uses it to tell pdf.js which annotations to leave out of the
page images (it draws them itself, in an SVG layer on each page's
`.canvasWrapper`). After changing such a decision, `viewer.current.redrawPages()`
draws every page again. `viewer.current.revealArea(page, [x1, y1, x2, y2])`
scrolls an area of a page into view.

## Working with tabs

Most plugins only need `viewer` and `events`. Because events come from the
active tab, a plugin that shows something about "the document" (like the
bookmarks panel) should refresh on both `document:loaded` and `viewer:changed`:

```ts
subscriptions.add(events.on("document:loaded", () => void refresh()));
subscriptions.add(events.on("viewer:changed", () => void refresh()));
```

Async work should check that `viewer.document?.pdf` is still the document it
started with before writing to the DOM. The user may have switched tabs in the
meantime.

To act on a tab other than the active one, for example the tab under the
mouse, use `workspace`:

```ts
workspace.element.addEventListener("wheel", (event) => {
  const tab = workspace.tabFromElement(event.target);
  tab?.viewer.zoomBy(1.1);
});
```

## Guidelines

- **Prefix CSS classes.** pdf.js ships global class names such as `.sidebar`,
  `.dialog`, `.comment` and `.focused`. `tests/unit/css.test.ts` fails if
  `src/styles.css` reuses one of them. Use a prefix for plugin-specific styles.
- **Do work lazily.** Render panel content in `render()` and process pages on
  demand. Documents can have thousands of pages.
- **Guard against document and tab switches.** Async work should check that
  `viewer.document?.pdf` is still the document it started with before writing
  to the DOM (see the thumbnails and comments plugins).
- **Stay host-agnostic.** Go through `host` rather than calling Tauri APIs,
  so the plugin also works in the web build used for development and tests. If
  you need a new native capability, add it to the `Host` interface (optional,
  if the web host can't provide it), both host implementations, and a Tauri
  command in `src-tauri/` registered in `lib.rs`.
