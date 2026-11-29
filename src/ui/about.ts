import { brandMark, wordmark } from "./brand";
import { h } from "./dom";

export const SOURCE_URL = "https://github.com/bmanc2000/simpler-pdf";

/** Files that scripts/generate-notices.mjs writes into public/ for every release build. */
const LICENSE_FILE = "./LICENSE.txt";
const NOTICES_FILE = "./THIRD_PARTY_NOTICES.txt";

async function fetchText(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

export interface AboutOptions {
  version: string | null;
  openExternal?: (url: string) => Promise<void>;
  /** Open straight to the third-party licenses. */
  licenses?: boolean;
}

/** The About dialog: version, copyright, the app's license, and the third-party licenses. */
export function showAbout(root: HTMLElement, options: AboutOptions): void {
  root.querySelector(".about-backdrop")?.remove();
  const dialog = h("div", { class: "modal about", role: "dialog", "aria-modal": "true", "aria-labelledby": "aboutTitle" });
  const backdrop = h("div", { class: "modal-backdrop about-backdrop" }, dialog);
  const close = () => {
    backdrop.remove();
    previousFocus?.focus();
  };
  const previousFocus = document.activeElement as HTMLElement | null;
  backdrop.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  });
  backdrop.addEventListener("pointerdown", (event) => {
    if (event.target === backdrop) close();
  });

  const button = (label: string, onClick: () => void, primary = false) => {
    const el = h("button", { type: "button", class: `button${primary ? " button-primary" : ""}` }, label);
    el.addEventListener("click", onClick);
    return el;
  };
  const link = (label: string, onClick: () => void) => {
    const el = h("button", { type: "button", class: "about-link" }, label);
    el.addEventListener("click", onClick);
    return el;
  };

  const showMain = () => {
    const copyright = h("p", { class: "about-copyright" });
    void fetchText(LICENSE_FILE).then((text) => {
      const line = text?.match(/^Copyright .+$/m)?.[0];
      copyright.textContent = `${line ? `${line.replace(/\(c\)/i, "©")}. ` : ""}Released under the MIT License.`;
    });
    const links = h(
      "nav",
      { class: "about-links", "aria-label": "Licenses and source" },
      link("License", () => void showText("License", LICENSE_FILE)),
      link("Third-party licenses", () => void showText("Third-party licenses", NOTICES_FILE)),
      options.openExternal ? link("Source code", () => void options.openExternal?.(SOURCE_URL)) : null,
    );
    const closeButton = button("Close", close, true);
    dialog.classList.remove("about-wide");
    dialog.replaceChildren(
      h(
        "div",
        { class: "about-hero" },
        brandMark(72),
        h("h2", { id: "aboutTitle", class: "about-title", "aria-label": "Simpler PDF" }, wordmark()),
        options.version ? h("p", { class: "about-version" }, `Version ${options.version}`) : null,
      ),
      h("p", { class: "about-tagline" }, "A small, fast PDF reader."),
      copyright,
      links,
      h("div", { class: "modal-actions" }, closeButton),
    );
    closeButton.focus();
  };

  const showText = async (title: string, url: string) => {
    const body = h("pre", { class: "about-text", tabindex: 0 }, "Loading…");
    const back = button("Back", showMain);
    dialog.classList.add("about-wide");
    dialog.replaceChildren(h("h2", { id: "aboutTitle", class: "modal-title" }, title), body, h("div", { class: "modal-actions" }, back, button("Close", close, true)));
    back.focus();
    const text = await fetchText(url);
    body.textContent =
      text ??
      (url === NOTICES_FILE
        ? "The third-party notices are generated for release builds. Run `npm run notices` to create them in a development build."
        : "The license file is missing from this build. Simpler PDF is released under the MIT License.");
  };

  root.append(backdrop);
  if (options.licenses) void showText("Third-party licenses", NOTICES_FILE);
  else showMain();
}
