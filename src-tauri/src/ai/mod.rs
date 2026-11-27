//! The Ask AI backend: settings, keys kept in the OS credential store, the
//! providers, and answers streamed back to the asking window as "ai-event"
//! events. The JSON shapes match src/shared/ai/types.ts. Every request to an AI
//! service happens here (the renderer's CSP allows no network access, and keys
//! never leave this process).

mod http;
mod prompt;
mod providers;
mod settings;
mod types;

use crate::windows;
use base64::Engine;
use providers::claude_code::{ClaudeCode, ClaudeCodeStatus};
use serde_json::{Value, json};
use settings::{AiSettingsView, OsKeyring, SecretBox, SettingsStore};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Request;
use tauri::{AppHandle, Manager, WebviewWindow};
use types::{AiError, AiResult, Cancel, ChatRequest, PROVIDER_IDS, ProviderEvent};

pub struct AiState {
    store: Arc<SettingsStore>,
    claude_code: ClaudeCode,
    http: reqwest::Client,
    /// Answers in progress, by request id.
    running: Mutex<HashMap<String, Cancel>>,
}

impl AiState {
    fn new(data_dir: PathBuf, secrets: Box<dyn SecretBox>) -> Self {
        AiState {
            store: Arc::new(SettingsStore::new(data_dir.clone(), secrets)),
            claude_code: ClaudeCode::new(data_dir.join("ai-claude-code")),
            http: http::client(),
            running: Mutex::new(HashMap::new()),
        }
    }

    /// One answer, start to finish. Resolves with the complete answer when it differs from what was streamed.
    async fn answer(&self, request: &ChatRequest, cancel: &Cancel, emit: &(dyn Fn(ProviderEvent) + Send + Sync)) -> AiResult<Option<String>> {
        let store = self.store.clone();
        let provider = request.provider.clone();
        let (settings, api_key) = blocking(move || {
            let key = if provider == "claudeCode" { None } else { store.get_key(&provider) };
            (store.get_settings(), key)
        })
        .await
        .map_err(AiError::Failed)?;
        let document = &request.document;
        let pdf_base64 = (!document.is_text() && !document.pdf.is_empty()).then(|| base64::engine::general_purpose::STANDARD.encode(&document.pdf));
        let ctx = providers::Ctx { request, pdf_base64, api_key, settings: &settings, emit, cancel, http: &self.http };
        providers::send(&ctx, &self.claude_code).await
    }
}

/// Runs blocking work (files, the OS keyring) off the async runtime.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|e| e.to_string())
}

/// Called once at startup.
pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let data_dir = match crate::files::data_dir_override() {
        Some(dir) => dir,
        None => app.path().app_data_dir()?,
    };
    app.manage(AiState::new(data_dir, Box::new(OsKeyring)));
    Ok(())
}

#[tauri::command]
pub async fn ai_get_settings(app: AppHandle) -> Result<AiSettingsView, String> {
    let store = app.state::<AiState>().store.clone();
    blocking(move || store.view()).await
}

#[tauri::command]
pub async fn ai_save_settings(app: AppHandle, settings: Value) -> Result<AiSettingsView, String> {
    let store = app.state::<AiState>().store.clone();
    blocking(move || store.save_settings(&settings)).await?
}

#[tauri::command]
pub async fn ai_set_key(app: AppHandle, provider: String, key: Option<String>) -> Result<AiSettingsView, String> {
    let store = app.state::<AiState>().store.clone();
    blocking(move || store.set_key(&provider, key.as_deref())).await?
}

#[tauri::command]
pub async fn ai_detect_claude_code(app: AppHandle) -> Result<ClaudeCodeStatus, String> {
    let store = app.state::<AiState>().store.clone();
    let settings = blocking(move || store.get_settings()).await?;
    Ok(providers::claude_code::detect(&settings.providers.claude_code.command).await)
}

#[tauri::command]
pub async fn ai_list_models(app: AppHandle, provider: String) -> Result<Vec<String>, String> {
    let state = app.state::<AiState>();
    let store = state.store.clone();
    let id = provider.clone();
    let (settings, api_key) = blocking(move || (store.get_settings(), store.get_key(&id))).await?;
    providers::list_models(&provider, api_key.as_deref(), &settings, &state.http).await.map_err(|error| match error {
        AiError::Failed(message) => message,
        AiError::Cancelled => "Cancelled".into(),
    })
}

/// Raw body: the PDF bytes (may be empty). x-meta: the ChatRequest without `document.pdf`.
/// Returns once the answer has started; it streams back as "ai-event" events.
#[tauri::command]
pub async fn ai_chat(app: AppHandle, window: WebviewWindow, request: Request<'_>) -> Result<(), String> {
    let (mut chat, pdf): (ChatRequest, Vec<u8>) = windows::raw_request(&request)?;
    chat.document.pdf = pdf;
    let label = window.label().to_string();
    tauri::async_runtime::spawn(run_chat(app, label, chat));
    Ok(())
}

/// Resolves when the window has closed: its answers aren't wanted any more.
async fn window_closed(app: &AppHandle, label: &str) {
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if app.get_webview_window(label).is_none() {
            return;
        }
    }
}

async fn run_chat(app: AppHandle, label: String, chat: ChatRequest) {
    let request_id = chat.request_id.clone();
    let send = |mut event: Value| {
        event["requestId"] = json!(request_id);
        windows::emit_to(&app, &label, "ai-event", event);
    };
    if !PROVIDER_IDS.contains(&chat.provider.as_str()) {
        return send(json!({"type": "error", "message": format!("Unknown provider {}.", chat.provider)}));
    }
    let state = app.state::<AiState>();
    let cancel = Cancel::default();
    state.running.lock().unwrap().insert(request_id.clone(), cancel.clone());
    let emit = |event: ProviderEvent| send(serde_json::to_value(event).unwrap_or_default());
    // Cancelling drops the answer's future: that aborts the HTTP stream or kills claude.
    let outcome = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(AiError::Cancelled),
        _ = window_closed(&app, &label) => Err(AiError::Cancelled),
        result = state.answer(&chat, &cancel, &emit) => result,
    };
    state.running.lock().unwrap().remove(&request_id);
    match outcome {
        _ if cancel.is_cancelled() => send(json!({"type": "done"})),
        Ok(Some(text)) => send(json!({"type": "done", "text": text})),
        Ok(None) | Err(AiError::Cancelled) => send(json!({"type": "done"})),
        Err(AiError::Failed(message)) => send(json!({"type": "error", "message": message})),
    }
}

#[tauri::command]
pub fn ai_cancel(app: AppHandle, request_id: String) {
    if let Some(cancel) = app.state::<AiState>().running.lock().unwrap().get(&request_id) {
        cancel.cancel();
    }
}

#[tauri::command]
pub fn ai_reset(app: AppHandle, document_key: String) {
    app.state::<AiState>().claude_code.reset(&document_key);
}

#[cfg(test)]
mod tests {
    use super::*;
    use providers::mock::{serve, sse, text_of};
    use settings::tests::{MemoryBox, temp_dir};
    use types::tests::{request, text_doc};

    /// The whole path an ai_chat takes after the IPC layer: settings and key from the
    /// store, the provider, streaming, against a mock OpenAI-compatible server.
    #[tokio::test]
    async fn answers_through_a_local_model_server() {
        let server = serve(vec![sse(
            &[json!({"choices": [{"delta": {"content": "It's "}}]}), json!({"choices": [{"delta": {"content": "$40."}}]}), json!("[DONE]")],
            false,
        )])
        .await;
        let dir = temp_dir("answer");
        let state = AiState::new(dir.clone(), Box::new(MemoryBox::default()));
        state.store.save_settings(&json!({"providers": {"local": {"enabled": true, "model": "llama3.1", "baseUrl": format!("{}/v1/", server.url)}}})).unwrap();
        state.store.set_key("local", Some("local-key")).unwrap();
        let mut chat = request();
        chat.provider = "local".into();
        chat.document = text_doc();
        let events = Mutex::new(Vec::new());
        let result = state.answer(&chat, &Cancel::default(), &|e| events.lock().unwrap().push(e)).await;
        assert_eq!(result, Ok(None));
        assert_eq!(text_of(&events.lock().unwrap()), "It's $40.");
        let call = server.calls.lock().unwrap()[0].clone();
        assert_eq!(call.path, "/v1/chat/completions");
        assert_eq!(call.headers["authorization"], "Bearer local-key");
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn sends_the_pdf_as_base64() {
        let server = serve(vec![sse(&[json!({"type": "response.output_text.delta", "delta": "ok"})], false)]).await;
        let dir = temp_dir("base64");
        let state = AiState::new(dir.clone(), Box::new(MemoryBox::default()));
        let mut chat = request();
        chat.provider = "openai".into();
        let pdf_base64 = (!chat.document.pdf.is_empty()).then(|| base64::engine::general_purpose::STANDARD.encode(&chat.document.pdf));
        assert_eq!(pdf_base64.as_deref(), Some("JVBERg=="));
        // No key saved: the provider says what to do instead of calling out.
        let result = state.answer(&chat, &Cancel::default(), &|_| {}).await;
        assert_eq!(result, Err(AiError::Failed("Add your OpenAI API key in settings first.".into())));
        assert!(server.calls.lock().unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }
}
