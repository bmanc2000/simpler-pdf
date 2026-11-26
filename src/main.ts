import "pdfjs-dist/web/pdf_viewer.css";
import "./styles.css";
import { App } from "./app";
import { createHost } from "./host";
import { builtinPlugins } from "./plugins";

const app = new App(createHost(), document.getElementById("app")!);
app.use(...builtinPlugins);
void app.start();

// Handy for debugging and for third-party plugins loaded at runtime.
(window as unknown as { simplePdfApp: App }).simplePdfApp = app;
