//! The native menu. Items map to renderer commands; shortcuts are only shown
//! (the renderer's keybinding service owns every shortcut, as on the web).

use crate::windows::send_command;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Runtime};

/// Menu item id prefix for items that run a renderer command.
const COMMAND: &str = "cmd:";
/// Handled here, not by a renderer.
const QUIT: &str = "app.quit";

fn label(text: &str, shortcut: &str) -> String {
    // Windows menus right-align text after a tab: the shortcut is shown but not registered.
    if cfg!(windows) && !shortcut.is_empty() { format!("{text}\t{shortcut}") } else { text.replace('&', "") }
}

fn item<R: Runtime>(app: &AppHandle<R>, text: &str, command: &str, shortcut: &str) -> tauri::Result<MenuItem<R>> {
    MenuItem::with_id(app, format!("{COMMAND}{command}"), label(text, shortcut), true, None::<&str>)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let sep = || PredefinedMenuItem::separator(app);
    let file = Submenu::with_items(
        app,
        "&File",
        true,
        &[
            &item(app, "&Open…", "file.open", "Ctrl+O")?,
            &item(app, "&Save", "file.save", "Ctrl+S")?,
            &item(app, "Save &As…", "file.saveAs", "Ctrl+Shift+S")?,
            &sep()?,
            &item(app, "&Print…", "file.print", "Ctrl+P")?,
            &sep()?,
            &item(app, "&Close Tab", "file.close", "Ctrl+W")?,
            &item(app, "Make &Default PDF Viewer…", "app.makeDefaultViewer", "")?,
            &sep()?,
            // Not the predefined Quit: closing each window lets it offer to save changes first.
            &item(app, "E&xit", QUIT, "")?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "&Edit",
        true,
        &[&PredefinedMenuItem::copy(app, None)?, &PredefinedMenuItem::select_all(app, None)?, &sep()?, &item(app, "&Find…", "find.open", "Ctrl+F")?],
    )?;
    let view = Submenu::with_items(
        app,
        "&View",
        true,
        &[
            &item(app, "Toggle &Sidebar", "view.toggleSidebar", "F4")?,
            &item(app, "Ask AI About &Document", "ai.togglePanel", "Ctrl+Shift+A")?,
            &sep()?,
            &item(app, "Zoom &In", "view.zoomIn", "Ctrl+=")?,
            &item(app, "Zoom &Out", "view.zoomOut", "Ctrl+-")?,
            &sep()?,
            &item(app, "Fit &Page", "view.fitPage", "Ctrl+0")?,
            &item(app, "&Actual Size", "view.actualSize", "Ctrl+1")?,
            &item(app, "Fit &Width", "view.fitWidth", "Ctrl+2")?,
            &sep()?,
            &item(app, "Split &Right", "view.splitRight", "Ctrl+\\")?,
            &item(app, "&Join Side-by-Side Views", "view.joinGroups", "")?,
            &sep()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    let go = Submenu::with_items(
        app,
        "&Go",
        true,
        &[
            &item(app, "&First Page", "nav.firstPage", "Home")?,
            &item(app, "&Previous Page", "nav.prevPage", "Left")?,
            &item(app, "&Next Page", "nav.nextPage", "Right")?,
            &item(app, "&Last Page", "nav.lastPage", "End")?,
            &sep()?,
            &item(app, "Next &Tab", "tab.next", "Ctrl+Tab")?,
            &item(app, "Previous T&ab", "tab.previous", "Ctrl+Shift+Tab")?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "&Window",
        true,
        &[&item(app, "Move Tab to &New Window", "tab.moveToNewWindow", "Ctrl+Shift+M")?, &sep()?, &PredefinedMenuItem::minimize(app, None)?],
    )?;
    let help = Submenu::with_items(
        app,
        "&Help",
        true,
        &[
            &item(app, "Check for &Updates…", "app.checkForUpdates", "")?,
            &sep()?,
            &item(app, "Third-Party &Licenses", "app.licenses", "")?,
            &item(app, "&About Simpler PDF", "app.about", "")?,
        ],
    )?;
    Menu::with_items(app, &[&file, &edit, &view, &go, &window, &help])
}

pub fn on_event(app: &AppHandle, id: &str) {
    match id.strip_prefix(COMMAND) {
        Some(QUIT) => {
            // The app exits once the last window has closed.
            for window in app.webview_windows().into_values() {
                let _ = window.close();
            }
        }
        Some(command) => send_command(app, command),
        None => {}
    }
}
