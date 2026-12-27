import type { Plugin } from "../core/plugin";
import { aiChatPlugin } from "./ai-chat";
import { commentsPlugin } from "./comments";
import { defaultViewerPlugin } from "./default-viewer";
import { findPlugin } from "./find";
import { grabPanPlugin } from "./grab-pan";
import { navigationPlugin } from "./navigation";
import { outlinePlugin } from "./outline";
import { printPlugin } from "./print";
import { sidebarTogglePlugin } from "./sidebar-toggle";
import { thumbnailsPlugin } from "./thumbnails";
import { updatesPlugin } from "./updates";
import { zoomPlugin } from "./zoom";

/** Everything Simpler PDF ships with. Each entry is an independent, removable plugin. */
export const builtinPlugins: Plugin[] = [
  sidebarTogglePlugin,
  navigationPlugin,
  zoomPlugin,
  grabPanPlugin,
  findPlugin,
  printPlugin,
  outlinePlugin,
  thumbnailsPlugin,
  commentsPlugin,
  aiChatPlugin,
  defaultViewerPlugin,
  updatesPlugin,
];
