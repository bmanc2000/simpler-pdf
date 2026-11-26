import type { Plugin } from "../../core/plugin";
import { h } from "../../ui/dom";

/** Page navigation: toolbar page box, prev/next buttons and keyboard shortcuts. */
export const navigationPlugin: Plugin = {
  id: "simple-pdf.navigation",
  name: "Page navigation",
  activate({ viewer, commands, toolbar, events, subscriptions }) {
    const hasDoc = () => !!viewer.document;
    const notFirst = () => hasDoc() && viewer.currentPage > 1;
    const notLast = () => hasDoc() && viewer.currentPage < viewer.pageCount;

    subscriptions.add(commands.register({ id: "nav.prevPage", title: "Previous Page", keybindings: ["ArrowLeft"], isEnabled: notFirst, run: () => viewer.previousPage() }));
    subscriptions.add(commands.register({ id: "nav.nextPage", title: "Next Page", keybindings: ["ArrowRight"], isEnabled: notLast, run: () => viewer.nextPage() }));
    subscriptions.add(commands.register({ id: "nav.firstPage", title: "First Page", keybindings: ["Home"], isEnabled: notFirst, run: () => viewer.goToPage(1) }));
    subscriptions.add(commands.register({ id: "nav.lastPage", title: "Last Page", keybindings: ["End"], isEnabled: notLast, run: () => viewer.goToPage(viewer.pageCount) }));
    subscriptions.add(
      commands.register({
        id: "nav.goToPage",
        title: "Go to Page…",
        keybindings: ["Shift+Mod+N"],
        isEnabled: hasDoc,
        run: () => {
          input.focus();
          input.select();
        },
      }),
    );

    const input = h("input", { class: "page-input", type: "text", inputmode: "numeric", "aria-label": "Page number", value: "", disabled: true });
    const total = h("span", { class: "page-total" }, "");
    const group = h("div", { class: "toolbar-group page-nav" });
    group.append(toolbar.createButton({ icon: "chevronUp", command: "nav.prevPage" }), input, total, toolbar.createButton({ icon: "chevronDown", command: "nav.nextPage" }));
    subscriptions.add(toolbar.add({ id: "navigation", section: "center", order: 10, element: group }));

    const sync = () => {
      const count = viewer.pageCount;
      input.disabled = count === 0;
      input.value = count ? String(viewer.currentPage) : "";
      input.size = Math.max(2, String(count).length);
      total.textContent = count ? `of ${count}` : "";
      toolbar.refresh();
    };

    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        const page = Number.parseInt(input.value, 10);
        if (Number.isFinite(page)) viewer.goToPage(page);
        sync();
        viewer.focus();
      } else if (event.key === "Escape") {
        sync();
        viewer.focus();
      }
    });
    input.addEventListener("blur", sync);

    subscriptions.add(events.on("document:loaded", sync));
    subscriptions.add(events.on("document:closed", sync));
    subscriptions.add(events.on("page:changed", sync));
    subscriptions.add(events.on("viewer:changed", sync));
  },
};
