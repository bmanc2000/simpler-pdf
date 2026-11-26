import type { Plugin } from "../../core/plugin";

/** Toolbar buttons for the sidebar toggle and opening files. */
export const sidebarTogglePlugin: Plugin = {
  id: "simple-pdf.sidebar-toggle",
  name: "Sidebar toggle",
  activate({ toolbar, events, subscriptions }) {
    subscriptions.add(toolbar.addButton({ id: "sidebar", section: "start", order: 0, icon: "sidebar", command: "view.toggleSidebar" }));
    subscriptions.add(toolbar.addButton({ id: "open", section: "start", order: 10, icon: "open", command: "file.open" }));
    const button = document.querySelector<HTMLButtonElement>('[data-toolbar-item="sidebar"]');
    button?.setAttribute("aria-pressed", "false");
    subscriptions.add(events.on("sidebar:toggled", ({ open }) => button?.setAttribute("aria-pressed", String(open))));
  },
};
