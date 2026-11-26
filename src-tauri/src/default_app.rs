//! Whether Simpler PDF is the default PDF viewer, and making it so
//! (owned by the default-viewer work stream).

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultViewerStatus {
    /// None when the platform can't tell.
    pub is_default: Option<bool>,
    /// Whether make_default_viewer can do anything on this platform/install.
    pub can_change: bool,
    /// What make_default_viewer will do, for the UI ("opens Settings", "sets it").
    pub how: String,
}

#[tauri::command]
pub async fn default_viewer_status() -> Result<DefaultViewerStatus, String> {
    Ok(DefaultViewerStatus { is_default: None, can_change: false, how: String::new() })
}

#[tauri::command]
pub async fn make_default_viewer() -> Result<DefaultViewerStatus, String> {
    Err("Not implemented yet.".into())
}
