//! Printing (owned by the printing work stream). Prints the renderer's laid-out
//! sheets (#printContainer) with the options from the app's print dialog.

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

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

#[tauri::command]
pub async fn get_printers() -> Result<Vec<PrinterInfo>, String> {
    Ok(Vec::new())
}

/// Without options: the platform print dialog. With: straight to the printer.
#[tauri::command]
pub async fn print(window: WebviewWindow, options: Option<PrintJobOptions>) -> Result<(), String> {
    let _ = (window, options);
    Err("Printing isn't implemented yet.".into())
}
