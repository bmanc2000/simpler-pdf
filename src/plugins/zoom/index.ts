import type { Plugin } from "../../core/plugin";
import { h } from "../../ui/dom";
import type { ZoomValue } from "../../viewer/document-viewer";

const PRESETS: { value: ZoomValue; label: string }[] = [
  { value: "page-width", label: "Fit Width" },
  { value: "page-fit", label: "Fit Page" },
  { value: "page-actual", label: "Actual Size" },
];
const STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const CUSTOM = "custom";

/** Zoom controls: toolbar dropdown, +/- buttons, shortcuts and Ctrl/⌘ + wheel. */
export const zoomPlugin: Plugin = {
  id: "simple-pdf.zoom",
  name: "Zoom",
  activate({ viewer, workspace, commands, toolbar, events, subscriptions }) {
    const hasDoc = () => !!viewer.document;
    const register = (id: string, title: string, keybindings: string[], run: () => void) =>
      subscriptions.add(commands.register({ id, title, keybindings, isEnabled: hasDoc, run }));

    register("view.zoomIn", "Zoom In", ["Mod+=", "Mod++"], () => viewer.zoomIn());
    register("view.zoomOut", "Zoom Out", ["Mod+-"], () => viewer.zoomOut());
    register("view.fitPage", "Fit Page", ["Mod+0"], () => viewer.setZoom("page-fit"));
    register("view.actualSize", "Actual Size", ["Mod+1"], () => viewer.setZoom("page-actual"));
    register("view.fitWidth", "Fit Width", ["Mod+2"], () => viewer.setZoom("page-width"));

    const select = h("select", { class: "zoom-select", "aria-label": "Zoom", disabled: true });
    const custom = h("option", { value: CUSTOM, hidden: true }, "");
    select.append(
      ...PRESETS.map((preset) => h("option", { value: String(preset.value) }, preset.label)),
      h("option", { disabled: true }, "──────"),
      ...STEPS.map((step) => h("option", { value: String(step) }, `${Math.round(step * 100)}%`)),
      custom,
    );
    select.addEventListener("change", () => {
      const raw = select.value;
      if (raw === CUSTOM) return;
      const numeric = Number(raw);
      viewer.setZoom(Number.isFinite(numeric) ? numeric : (raw as ZoomValue));
      viewer.focus();
    });

    const group = h("div", { class: "toolbar-group zoom" });
    group.append(toolbar.createButton({ icon: "zoomOut", command: "view.zoomOut" }), select, toolbar.createButton({ icon: "zoomIn", command: "view.zoomIn" }));
    subscriptions.add(toolbar.add({ id: "zoom", section: "center", order: 20, element: group }));

    const sync = (scale: number, value: ZoomValue) => {
      select.disabled = !hasDoc();
      const match = [...select.options].find((option) => !option.hidden && !option.disabled && option.value === String(value));
      if (match) {
        select.value = match.value;
      } else {
        custom.textContent = `${Math.round(scale * 100)}%`;
        select.value = CUSTOM;
      }
    };
    subscriptions.add(events.on("zoom:changed", ({ scale, value }) => sync(scale, value)));
    subscriptions.add(events.on("document:loaded", () => sync(viewer.scale, viewer.zoom)));
    subscriptions.add(events.on("document:closed", () => (select.disabled = true)));
    subscriptions.add(events.on("viewer:changed", () => sync(viewer.scale, viewer.zoom)));

    // Ctrl/⌘ + wheel (and trackpad pinch, which browsers report as ctrl+wheel).
    // Zooms the tab under the pointer, which may be in either side-by-side group.
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const tab = workspace.tabFromElement(event.target);
      if (!tab?.viewer.document) return;
      event.preventDefault();
      const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
      tab.viewer.zoomBy(Math.exp(-delta / 300), [event.clientX, event.clientY]);
    };
    workspace.element.addEventListener("wheel", onWheel, { passive: false });
    subscriptions.add({ dispose: () => workspace.element.removeEventListener("wheel", onWheel) });
  },
};
