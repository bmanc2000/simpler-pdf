//! Printing (owned by the printing work stream). Prints the renderer's laid-out
//! sheets (#printContainer) with the options from the app's print dialog. The
//! renderer has already done the layout (scaling, n-up, page ranges); this only
//! configures the printer: WebView2's print API on Windows, WebKitGTK's on Linux.

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod win;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterInfo {
    pub name: String,
    pub display_name: String,
    pub is_default: bool,
}

/// Mirrors PrintJobOptions in src/host/types.ts.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintJobOptions {
    pub device_name: Option<String>,
    pub copies: u32,
    pub collate: bool,
    /// "simplex" | "longEdge" | "shortEdge"
    pub duplex_mode: String,
    pub color: bool,
    pub landscape: bool,
    /// "letter" | "legal" | "tabloid" | "a3" | "a4" | "a5"
    pub paper: String,
    #[serde(default)]
    pub show_system_dialog: bool,
    /// Paper size in microns (1/1000 mm).
    pub page_size: PageSize,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PageSize {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub enum Duplex {
    Simplex,
    LongEdge,
    ShortEdge,
}

#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
impl PrintJobOptions {
    pub fn duplex(&self) -> Duplex {
        match self.duplex_mode.as_str() {
            "longEdge" => Duplex::LongEdge,
            "shortEdge" => Duplex::ShortEdge,
            _ => Duplex::Simplex,
        }
    }

    pub fn copies(&self) -> u32 {
        self.copies.clamp(1, 999)
    }

    /// The printer to use; None for the system default.
    pub fn printer(&self) -> Option<&str> {
        self.device_name.as_deref().filter(|name| !name.is_empty())
    }

    /// Paper size in inches, portrait (short side first): the orientation is
    /// given separately, as the platforms' print settings expect.
    pub fn paper_inches(&self) -> (f64, f64) {
        let PageSize { width, height } = self.page_size;
        let inches = |microns: u32| f64::from(microns) / 25_400.0;
        (inches(width.min(height)), inches(width.max(height)))
    }
}

#[tauri::command]
pub async fn get_printers() -> Result<Vec<PrinterInfo>, String> {
    #[cfg(windows)]
    return win::get_printers().await;
    #[cfg(target_os = "linux")]
    return linux::get_printers().await;
    #[cfg(not(any(windows, target_os = "linux")))]
    Ok(Vec::new())
}

/// Without options: the platform print dialog. With: straight to the printer
/// (or the platform dialog, when the options ask for it). Resolves once the job
/// has been handed to the printer or the dialog was cancelled, so the renderer
/// knows when it may clear the print layout.
#[tauri::command]
pub async fn print(window: WebviewWindow, options: Option<PrintJobOptions>) -> Result<(), String> {
    #[cfg(windows)]
    return win::print(window, options).await;
    #[cfg(target_os = "linux")]
    return linux::print(window, options).await;
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (window, options);
        Err("Printing isn't supported on this platform yet.".into())
    }
}

/// Hands a print job's outcome back to the waiting command, once: platform
/// callbacks can fire more than once (e.g. GTK's "failed" then "finished").
#[cfg(any(windows, target_os = "linux"))]
type Outcome = tokio::sync::oneshot::Sender<Result<(), String>>;

#[cfg(any(windows, target_os = "linux"))]
#[derive(Clone)]
struct Reply(std::sync::Arc<std::sync::Mutex<Option<Outcome>>>);

#[cfg(any(windows, target_os = "linux"))]
impl Reply {
    fn new() -> (Self, tokio::sync::oneshot::Receiver<Result<(), String>>) {
        let (tx, rx) = tokio::sync::oneshot::channel();
        (Self(std::sync::Arc::new(std::sync::Mutex::new(Some(tx)))), rx)
    }

    fn send(&self, result: Result<(), String>) {
        if let Some(tx) = self.0.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = tx.send(result);
        }
    }
}

/// Runs `start` on the window's webview (on the main thread) and waits for the
/// outcome it reports through the Reply.
#[cfg(any(windows, target_os = "linux"))]
async fn run_on_webview(
    window: &WebviewWindow,
    start: impl FnOnce(tauri::webview::PlatformWebview, Reply) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    let (reply, outcome) = Reply::new();
    window
        .with_webview(move |webview| {
            if let Err(error) = start(webview, reply.clone()) {
                reply.send(Err(error));
            }
        })
        .map_err(|e| format!("Couldn't start printing: {e}"))?;
    outcome.await.unwrap_or_else(|_| Err("Printing stopped unexpectedly.".into()))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn job() -> PrintJobOptions {
        serde_json::from_value(serde_json::json!({
            "deviceName": "Brother MFC-L3770CDW series Printer",
            "copies": 2,
            "collate": true,
            "duplexMode": "longEdge",
            "color": false,
            "landscape": false,
            "paper": "a4",
            "pageSize": { "width": 210000, "height": 297000 },
        }))
        .unwrap()
    }

    #[test]
    fn reads_the_renderers_options() {
        let job = job();
        assert_eq!(job.duplex(), Duplex::LongEdge);
        assert_eq!(job.copies(), 2);
        assert_eq!(job.printer(), Some("Brother MFC-L3770CDW series Printer"));
        assert!(!job.show_system_dialog);
    }

    #[test]
    fn maps_duplex_modes() {
        let with = |mode: &str| PrintJobOptions { duplex_mode: mode.into(), ..job() }.duplex();
        assert_eq!(with("simplex"), Duplex::Simplex);
        assert_eq!(with("longEdge"), Duplex::LongEdge);
        assert_eq!(with("shortEdge"), Duplex::ShortEdge);
        assert_eq!(with("bogus"), Duplex::Simplex);
    }

    #[test]
    fn paper_is_portrait_inches() {
        let (w, h) = job().paper_inches();
        assert!((w - 8.2677).abs() < 1e-3 && (h - 11.6929).abs() < 1e-3, "{w} x {h}");
        let letter = PrintJobOptions { page_size: PageSize { width: 279400, height: 215900 }, ..job() };
        assert_eq!(letter.paper_inches(), (8.5, 11.0));
    }

    #[test]
    fn empty_printer_name_means_the_default() {
        assert_eq!(PrintJobOptions { device_name: Some(String::new()), ..job() }.printer(), None);
        assert_eq!(PrintJobOptions { device_name: None, ..job() }.printer(), None);
    }

    #[test]
    fn copies_are_at_least_one() {
        assert_eq!(PrintJobOptions { copies: 0, ..job() }.copies(), 1);
    }
}
