import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { Plugin } from "../../core/plugin";
import { h } from "../../ui/dom";

const THUMB_WIDTH = 140;

/** "Pages" sidebar panel with lazily rendered page thumbnails. */
export const thumbnailsPlugin: Plugin = {
  id: "simple-pdf.thumbnails",
  name: "Page thumbnails",
  activate({ viewer, sidebar, events, subscriptions }) {
    let container: HTMLElement | null = null;
    let observer: IntersectionObserver | null = null;
    let items: HTMLButtonElement[] = [];
    const tasks = new Set<RenderTask>();

    const reset = () => {
      observer?.disconnect();
      observer = null;
      for (const task of tasks) task.cancel();
      tasks.clear();
      items = [];
    };

    const renderThumb = async (pdf: PDFDocumentProxy, item: HTMLButtonElement) => {
      const pageNumber = Number(item.dataset.page);
      const page = await pdf.getPage(pageNumber);
      if (viewer.document?.pdf !== pdf) return;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: (THUMB_WIDTH / base.width) * Math.min(window.devicePixelRatio || 1, 2) });
      const canvas = h("canvas", { width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
      const task = page.render({ canvas, viewport });
      tasks.add(task);
      try {
        await task.promise;
        item.querySelector(".thumb-frame")?.replaceChildren(canvas);
        (item.querySelector(".thumb-frame") as HTMLElement).style.aspectRatio = `${base.width} / ${base.height}`;
      } catch {
        // Cancelled because the document changed; nothing to do.
      } finally {
        tasks.delete(task);
      }
    };

    const markCurrent = (page: number, reveal: boolean) => {
      for (const item of items) {
        const active = Number(item.dataset.page) === page;
        item.classList.toggle("active", active);
        if (active) {
          item.setAttribute("aria-current", "page");
          if (reveal && sidebar.isOpen && sidebar.activePanel === "thumbnails") item.scrollIntoView({ block: "nearest" });
        } else {
          item.removeAttribute("aria-current");
        }
      }
    };

    const build = async () => {
      if (!container) return;
      reset();
      const pdf = viewer.document?.pdf;
      if (!pdf) {
        container.replaceChildren(h("p", { class: "panel-empty" }, "No document open."));
        return;
      }
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (viewer.document?.pdf !== pdf || !container) return;

      const scrollRoot = container.closest<HTMLElement>(".sidebar-content");
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            io.unobserve(entry.target);
            void renderThumb(pdf, entry.target as HTMLButtonElement);
          }
        },
        { root: scrollRoot, rootMargin: "200px 0px" },
      );
      observer = io;

      const grid = h("div", { class: "thumb-grid" });
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const frame = h("div", { class: "thumb-frame" });
        frame.style.aspectRatio = `${first.width} / ${first.height}`;
        const item = h("button", { type: "button", class: "thumb", "data-page": pageNumber, "aria-label": `Page ${pageNumber}` }, frame, h("span", { class: "thumb-label" }, String(pageNumber)));
        item.addEventListener("click", () => viewer.goToPage(pageNumber));
        grid.append(item);
        items.push(item);
        io.observe(item);
      }
      container.replaceChildren(grid);
      markCurrent(viewer.currentPage, true);
    };

    subscriptions.add(
      sidebar.addPanel({
        id: "thumbnails",
        title: "Pages",
        icon: "pages",
        order: 20,
        render(element) {
          container = element;
          void build();
          return {
            dispose: () => {
              reset();
              container = null;
            },
          };
        },
        onShow: () => markCurrent(viewer.currentPage, true),
      }),
    );
    subscriptions.add(events.on("document:loaded", () => void build()));
    subscriptions.add(events.on("document:closed", () => void build()));
    subscriptions.add(events.on("viewer:changed", () => void build()));
    subscriptions.add(events.on("page:changed", ({ page }) => markCurrent(page, true)));
    subscriptions.add({ dispose: reset });
  },
};
