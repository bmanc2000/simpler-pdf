//! App windows: creation, the "ready" handshake, delivering files and menu
//! commands, and moving tabs between windows.

use crate::files::{StagedFile, Staging, data_dir_override, read_and_stage};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::Duration;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

pub const TITLE: &str = "Simpler PDF";

/// A tab another window handed over (None if it declined).
type HandOver = Option<(TabMeta, Vec<u8>)>;

/// Something to send once a window's renderer has loaded.
type Pending = Box<dyn FnOnce(&AppHandle, &str) + Send>;

#[derive(Default)]
struct WindowState {
    /// The renderer has reported ready (see `renderer_ready`).
    ready: bool,
    /// Shown by the SHOW_ANYWAY_AFTER fallback while still not ready.
    shown: bool,
    queue: Vec<Pending>,
}

#[derive(Default)]
pub struct Windows {
    next_id: AtomicU32,
    state: Mutex<HashMap<String, WindowState>>,
    last_focused: Mutex<Option<String>>,
    next_request: AtomicU64,
    hand_overs: Mutex<HashMap<u64, oneshot::Sender<HandOver>>>,
    /// Serialises file opening, so tabs appear in the order files were given.
    open_lock: tokio::sync::Mutex<()>,
}

/// How long a new window may stay hidden waiting for its renderer's "ready" before it
/// is shown anyway, so a renderer that never reports ready can't leave the app running
/// with no visible window (which would also swallow every later "Open").
const SHOW_ANYWAY_AFTER: Duration = Duration::from_secs(5);

pub fn label_for(id: u32) -> String {
    format!("w{id}")
}

pub fn id_of(label: &str) -> u32 {
    label.trim_start_matches('w').parse().unwrap_or(0)
}

/// Everything about a tab except its bytes (those travel separately).
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabMeta {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    /// The file's stamp token as this document last saw it (see files::FileStamp).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stamp: Option<String>,
    /// The bytes hold unsaved changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    /// A preset name such as "page-width", or a numeric scale.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zoom: Option<Value>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedTab {
    pub stage_id: u64,
    #[serde(flatten)]
    pub meta: TabMeta,
}

#[derive(Clone, Copy, Deserialize)]
pub struct ScreenPoint {
    pub x: f64,
    pub y: f64,
}

pub fn create_window(app: &AppHandle, at: Option<ScreenPoint>, size: Option<(f64, f64)>) -> tauri::Result<WebviewWindow> {
    let windows = app.state::<Windows>();
    let id = windows.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let label = label_for(id);
    windows.state.lock().unwrap().insert(label.clone(), WindowState::default());

    let (width, height) = size.unwrap_or((1200.0, 900.0));
    let opener = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title(TITLE)
        .inner_size(width, height)
        .min_inner_size(480.0, 360.0)
        .background_color(tauri::window::Color(0x3b, 0x3d, 0x41, 0xff))
        .visible(false)
        .disable_drag_drop_handler()
        // Links inside PDFs open in the user's browser, never inside the app.
        .on_navigation(move |url| {
            let internal = matches!(url.scheme(), "tauri" | "asset")
                || url.host_str() == Some("tauri.localhost")
                || url.host_str() == Some("localhost") && cfg!(debug_assertions);
            if !internal && matches!(url.scheme(), "http" | "https" | "mailto") {
                open_external(&opener, url.as_str());
            }
            internal
        });
    let opener = app.clone();
    builder = builder.on_new_window(move |url, _features| {
        if matches!(url.scheme(), "http" | "https" | "mailto") {
            open_external(&opener, url.as_str());
        }
        tauri::webview::NewWindowResponse::Deny
    });
    if let Some(dir) = data_dir_override() {
        builder = builder.data_directory(dir.join("webview"));
    }
    if let Some(extra) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok().filter(|args| !args.trim().is_empty()) {
        builder = builder.additional_browser_args(&browser_args(&extra));
    }
    if let Some(at) = at {
        // A torn-off tab's window appears under the cursor, holding it by the tab strip.
        builder = builder.position(at.x - 120.0, at.y - 60.0);
    }
    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => {
            windows.state.lock().unwrap().remove(&label);
            return Err(error);
        }
    };

    let handle = app.clone();
    let event_label = label.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Focused(true) => {
            *handle.state::<Windows>().last_focused.lock().unwrap() = Some(event_label.clone());
        }
        tauri::WindowEvent::Destroyed => {
            let windows = handle.state::<Windows>();
            windows.state.lock().unwrap().remove(&event_label);
            let mut last = windows.last_focused.lock().unwrap();
            if last.as_deref() == Some(event_label.as_str()) {
                *last = None;
            }
        }
        _ => {}
    });

    let handle = app.clone();
    let hidden = label.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SHOW_ANYWAY_AFTER).await;
        let waiting = match handle.state::<Windows>().state.lock().unwrap().get_mut(&hidden) {
            Some(entry) if !entry.ready => {
                entry.shown = true;
                true
            }
            _ => false,
        };
        if waiting && let Some(window) = handle.get_webview_window(&hidden) {
            log::warn!("{hidden}: renderer not ready after {SHOW_ANYWAY_AFTER:?}; showing the window anyway");
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
    Ok(window)
}

/// wry's default WebView2 arguments plus `extra` (WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS).
/// Some WebView2 runtimes (157 on GitHub's Windows runners) drop that variable when the
/// app passes arguments of its own, which loses msedgedriver's --remote-debugging-port
/// and breaks WebDriver; so the app passes them itself. --disable-features lists merge,
/// as only one such switch takes effect.
fn browser_args(extra: &str) -> String {
    let mut features = vec!["msWebOOUI", "msPdfOOUI", "msSmartScreenProtection"];
    let mut rest = vec!["--autoplay-policy=no-user-gesture-required"];
    for arg in extra.split_whitespace() {
        match arg.strip_prefix("--disable-features=") {
            Some(list) => {
                for feature in list.split(',').filter(|f| !f.is_empty()) {
                    if !features.contains(&feature) {
                        features.push(feature);
                    }
                }
            }
            None => rest.push(arg),
        }
    }
    format!("--disable-features={} {}", features.join(","), rest.join(" "))
}

fn open_external(app: &AppHandle, url: &str) {
    use tauri_plugin_opener::OpenerExt;
    if let Err(error) = app.opener().open_url(url, None::<&str>) {
        log::warn!("could not open {url}: {error}");
    }
}

/// Runs `send` now if the window's renderer is ready, otherwise once it is.
pub fn deliver(app: &AppHandle, label: &str, send: impl FnOnce(&AppHandle, &str) + Send + 'static) {
    let windows = app.state::<Windows>();
    let mut state = windows.state.lock().unwrap();
    match state.get_mut(label) {
        Some(entry) if entry.ready => {
            drop(state);
            send(app, label);
        }
        Some(entry) => {
            if entry.shown {
                log::warn!("{label}: renderer still not ready; holding what was sent to it until it is");
            }
            entry.queue.push(Box::new(send));
        }
        None => {}
    }
}

/// Resolves when the window has closed (not while it is still being built).
pub async fn closed(app: &AppHandle, label: &str) {
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if !app.state::<Windows>().state.lock().unwrap().contains_key(label) {
            return;
        }
    }
}

/// The labels of every open window, including ones still being built, oldest first.
pub fn open_labels(app: &AppHandle) -> Vec<String> {
    let mut labels: Vec<String> = app.state::<Windows>().state.lock().unwrap().keys().cloned().collect();
    labels.sort_by_key(|label| id_of(label));
    labels
}

pub fn emit_to<S: Serialize + Clone>(app: &AppHandle, label: &str, event: &str, payload: S) {
    if let Err(error) = app.emit_to(EventTarget::webview_window(label), event, payload) {
        log::warn!("could not send {event} to {label}: {error}");
    }
}

/// The window that should receive files and menu commands (creating one if none is open).
///
/// Considers every window this module created, including one still being built (it is
/// in `state` before its webview exists, and its queue holds deliveries until its
/// renderer is ready), so files arriving during startup never make a second window.
/// Makes no blocking calls into the event loop, so it is safe from async tasks.
pub fn target_window(app: &AppHandle) -> String {
    let windows = app.state::<Windows>();
    let last = windows.last_focused.lock().unwrap().clone();
    let open: Vec<String> = windows.state.lock().unwrap().keys().cloned().collect();
    if let Some(label) = pick_target(last.as_deref(), &open) {
        return label;
    }
    create_window(app, None, None).map(|w| w.label().to_string()).unwrap_or_default()
}

/// The last focused window if it is still open, else the oldest open one.
fn pick_target(last_focused: Option<&str>, open: &[String]) -> Option<String> {
    if let Some(last) = last_focused.filter(|last| open.iter().any(|label| label == last)) {
        return Some(last.to_string());
    }
    open.iter().min_by_key(|label| id_of(label)).cloned()
}

pub fn send_command(app: &AppHandle, command_id: &str) {
    let label = target_window(app);
    let command = command_id.to_string();
    deliver(app, &label, move |app, label| emit_to(app, label, "app-command", command));
}

/// Opens the files `take` returns (in order) as tabs in the target window, after
/// bringing it to the front. `take` runs under a lock that serialises opening, so
/// files taken by one call all appear before those of the next. The window is raised
/// before the files are read: Windows lets this app take the foreground only until the
/// user's next input, so it mustn't wait for large files.
pub async fn open_queued(app: &AppHandle, take: impl FnOnce() -> Vec<PathBuf>) {
    let windows = app.state::<Windows>();
    let _guard = windows.open_lock.lock().await;
    let paths = take();
    let label = target_window(app);
    reveal(app, &label);
    for path in paths {
        let reader = app.clone();
        let read = {
            let path = path.clone();
            tauri::async_runtime::spawn_blocking(move || read_and_stage(&reader.state::<Staging>(), &path)).await
        };
        match read.unwrap_or_else(|error| Err(std::io::Error::other(error.to_string()))) {
            Ok(file) => deliver(app, &label, move |app, label| emit_to(app, label, "file-opened", file)),
            Err(error) => {
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                app.dialog()
                    .message(format!("{}\n\n{error}", path.display()))
                    .title("Could not open file")
                    .kind(MessageDialogKind::Error)
                    .show(|_| {});
            }
        }
    }
}

/// Resolves once the files being opened now are on their way to their window.
pub async fn opening_done(app: &AppHandle) {
    drop(app.state::<Windows>().open_lock.lock().await);
}

/// Brings a window to the front. One that is still hidden waiting for its renderer
/// is left alone: `renderer_ready` shows and focuses it (or the SHOW_ANYWAY_AFTER
/// fallback does, after which it is raised like any other).
pub fn reveal(app: &AppHandle, label: &str) {
    let visible = app.state::<Windows>().state.lock().unwrap().get(label).is_some_and(|entry| entry.ready || entry.shown);
    if !visible {
        return;
    }
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Reads a raw-body invoke: JSON metadata in the percent-encoded `x-meta` header, bytes in the body.
pub fn raw_request<T: for<'de> Deserialize<'de>>(request: &Request<'_>) -> Result<(T, Vec<u8>), String> {
    let header = request.headers().get("x-meta").ok_or("missing x-meta header")?;
    let decoded = percent_encoding::percent_decode(header.as_bytes()).decode_utf8().map_err(|e| e.to_string())?;
    let meta = serde_json::from_str(&decoded).map_err(|e| e.to_string())?;
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => Vec::new(),
    };
    Ok((meta, bytes))
}

// ---- commands ----

#[tauri::command]
pub fn renderer_ready(app: AppHandle, window: WebviewWindow) {
    let label = window.label().to_string();
    let (first, pending) = {
        let windows = app.state::<Windows>();
        let mut state = windows.state.lock().unwrap();
        let Some(entry) = state.get_mut(&label) else { return };
        let first = !entry.ready;
        entry.ready = true;
        (first, std::mem::take(&mut entry.queue))
    };
    // Only when the window first appears: a reload in the background mustn't steal focus.
    if first {
        let _ = window.show();
        let _ = window.set_focus();
    }
    for send in pending {
        send(&app, &label);
    }
}

#[tauri::command]
pub fn take_staged(staging: tauri::State<'_, Staging>, id: u64) -> Result<tauri::ipc::Response, String> {
    staging.take(id).map(tauri::ipc::Response::new).ok_or_else(|| "That file is no longer available.".into())
}

#[tauri::command]
pub async fn open_file_dialog(app: AppHandle, window: WebviewWindow) -> Result<Vec<StagedFile>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .add_filter("PDF Documents", &["pdf"])
        .pick_files(move |files| {
            let _ = tx.send(files);
        });
    let picked = rx.await.map_err(|e| e.to_string())?.unwrap_or_default();
    let staging = app.state::<Staging>();
    let mut out = Vec::new();
    for file in picked {
        let path = file.into_path().map_err(|e| e.to_string())?;
        out.push(read_and_stage(&staging, &path).map_err(|e| format!("{}: {e}", path.display()))?);
    }
    Ok(out)
}

#[tauri::command]
pub fn window_id(window: WebviewWindow) -> u32 {
    id_of(window.label())
}

#[tauri::command]
pub fn close_window(window: WebviewWindow) {
    let _ = window.close();
}

#[tauri::command]
pub fn set_title(window: WebviewWindow, title: String) {
    let _ = window.set_title(&title);
}

#[derive(Deserialize)]
struct DetachMeta {
    payload: TabMeta,
    at: Option<ScreenPoint>,
}

/// Raw body: the tab's bytes. Opens the tab in a new window. Async, because
/// building a window inside a synchronous command deadlocks on Windows (WebView2
/// needs the event loop that the command would be blocking).
#[tauri::command]
pub async fn detach_tab(app: AppHandle, window: WebviewWindow, request: Request<'_>) -> Result<(), String> {
    if crate::updates::installing(&app) {
        return Err("Simpler PDF is about to restart to install an update.".into());
    }
    let (meta, bytes): (DetachMeta, Vec<u8>) = raw_request(&request)?;
    let size = window
        .inner_size()
        .ok()
        .and_then(|s| window.scale_factor().ok().map(|f| (s.width as f64 / f, s.height as f64 / f)));
    let target = create_window(&app, meta.at, size).map_err(|e| e.to_string())?;
    let stage_id = app.state::<Staging>().stage(bytes);
    let tab = StagedTab { stage_id, meta: meta.payload };
    deliver(&app, target.label(), move |app, label| emit_to(app, label, "tab-adopted", tab));
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TabRequested {
    request_id: u64,
    tab_id: String,
}

/// Asks another window for one of its tabs; resolves to null if it doesn't answer.
#[tauri::command]
pub async fn request_tab(app: AppHandle, source_window_id: u32, tab_id: String) -> Result<Option<StagedTab>, String> {
    let label = label_for(source_window_id);
    if app.get_webview_window(&label).is_none() {
        return Ok(None);
    }
    let windows = app.state::<Windows>();
    let request_id = windows.next_request.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, rx) = oneshot::channel();
    windows.hand_overs.lock().unwrap().insert(request_id, tx);
    emit_to(&app, &label, "tab-requested", TabRequested { request_id, tab_id });
    let answer = tokio::time::timeout(Duration::from_secs(15), rx).await;
    windows.hand_overs.lock().unwrap().remove(&request_id);
    match answer {
        Ok(Ok(Some((meta, bytes)))) => Ok(Some(StagedTab { stage_id: app.state::<Staging>().stage(bytes), meta })),
        _ => Ok(None),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HandOverMeta {
    request_id: u64,
    payload: Option<TabMeta>,
}

/// Raw body: the tab's bytes, in reply to "tab-requested".
#[tauri::command]
pub fn tab_handed_over(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let (meta, bytes): (HandOverMeta, Vec<u8>) = raw_request(&request)?;
    if let Some(tx) = app.state::<Windows>().hand_overs.lock().unwrap().remove(&meta.request_id) {
        let _ = tx.send(meta.payload.map(|m| (m, bytes)));
    }
    Ok(())
}

#[tauri::command]
pub fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:")) {
        return Err("Only web and mail links can be opened.".into());
    }
    open_external(&app, &url);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{browser_args, pick_target};

    #[test]
    fn files_go_to_the_last_focused_window_else_the_oldest() {
        let open = |labels: &[&str]| labels.iter().map(|l| l.to_string()).collect::<Vec<_>>();
        assert_eq!(pick_target(Some("w3"), &open(&["w1", "w3"])), Some("w3".into()));
        // A window still being built counts, so startup files don't make a second one.
        assert_eq!(pick_target(None, &open(&["w1"])), Some("w1".into()));
        assert_eq!(pick_target(Some("w2"), &open(&["w10", "w9"])), Some("w9".into()), "closed: oldest open");
        assert_eq!(pick_target(None, &[]), None);
    }

    #[test]
    fn browser_args_keep_the_defaults_and_merge_disabled_features() {
        assert_eq!(
            browser_args("--enable-automation --disable-features=IgnoreDuplicateNavs,Prewarm,msPdfOOUI  --remote-debugging-port=0"),
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,IgnoreDuplicateNavs,Prewarm \
             --autoplay-policy=no-user-gesture-required --enable-automation --remote-debugging-port=0"
        );
        assert_eq!(
            browser_args(" "),
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required"
        );
    }
}
