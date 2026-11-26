//! The Ask AI backend (owned by the AI work stream): settings, encrypted keys,
//! providers, and streaming answers back to the window as "ai-event" events.
//! The JSON shapes match src/shared/ai/types.ts.

use serde_json::Value;
use tauri::ipc::Request;
use tauri::{AppHandle, WebviewWindow};

/// Called once at startup (e.g. to register state).
pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let _ = app;
    Ok(())
}

#[tauri::command]
pub async fn ai_get_settings(app: AppHandle) -> Result<Value, String> {
    let _ = app;
    Err("AI isn't implemented yet.".into())
}

#[tauri::command]
pub async fn ai_save_settings(app: AppHandle, settings: Value) -> Result<Value, String> {
    let _ = (app, settings);
    Err("AI isn't implemented yet.".into())
}

#[tauri::command]
pub async fn ai_set_key(app: AppHandle, provider: String, key: Option<String>) -> Result<Value, String> {
    let _ = (app, provider, key);
    Err("AI isn't implemented yet.".into())
}

#[tauri::command]
pub async fn ai_detect_claude_code(app: AppHandle) -> Result<Value, String> {
    let _ = app;
    Err("AI isn't implemented yet.".into())
}

#[tauri::command]
pub async fn ai_list_models(app: AppHandle, provider: String) -> Result<Vec<String>, String> {
    let _ = (app, provider);
    Err("AI isn't implemented yet.".into())
}

/// Raw body: the PDF bytes (may be empty). x-meta: the ChatRequest without `document.pdf`.
#[tauri::command]
pub async fn ai_chat(app: AppHandle, window: WebviewWindow, request: Request<'_>) -> Result<(), String> {
    let _ = (app, window, request);
    Err("AI isn't implemented yet.".into())
}

#[tauri::command]
pub fn ai_cancel(app: AppHandle, request_id: String) {
    let _ = (app, request_id);
}

#[tauri::command]
pub fn ai_reset(app: AppHandle, document_key: String) {
    let _ = (app, document_key);
}
