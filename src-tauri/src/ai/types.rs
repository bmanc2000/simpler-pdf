//! The request and event shapes shared with the renderer (src/shared/ai/types.ts),
//! and what providers stream while they work.

use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::sync::watch;

pub const PROVIDER_IDS: [&str; 5] = ["anthropic", "openai", "gemini", "claudeCode", "local"];
/// Providers that need an API key saved in the app.
pub const KEYED_PROVIDERS: [&str; 4] = ["anthropic", "openai", "gemini", "local"];

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct ChatTurn {
    pub role: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDocument {
    /// Stable id for the open document (keeps Claude Code's conversation per document).
    pub key: String,
    pub name: String,
    pub page_count: u64,
    /// "pdf": the file itself goes to the model. "text": only the extracted text does.
    pub mode: String,
    #[serde(default)]
    pub text: Option<String>,
    /// The PDF's bytes: the raw body of ai_chat, not part of the JSON.
    #[serde(skip)]
    pub pdf: Vec<u8>,
}

impl ChatDocument {
    pub fn is_text(&self) -> bool {
        self.mode == "text"
    }

    pub fn text(&self) -> &str {
        self.text.as_deref().unwrap_or("")
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub request_id: String,
    pub provider: String,
    pub document: ChatDocument,
    #[serde(default)]
    pub history: Vec<ChatTurn>,
    pub question: String,
}

/// What a provider streams while it works. The runner adds the request id and the final done/error.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ProviderEvent {
    Delta { text: String },
    Reset,
    Status { text: String },
}

pub fn delta(text: impl Into<String>) -> ProviderEvent {
    ProviderEvent::Delta { text: text.into() }
}

pub type Emit<'a> = &'a (dyn Fn(ProviderEvent) + Send + Sync);

#[derive(Debug, PartialEq)]
pub enum AiError {
    Cancelled,
    /// A message fit to show.
    Failed(String),
}

impl From<String> for AiError {
    fn from(message: String) -> Self {
        AiError::Failed(message)
    }
}

impl From<&str> for AiError {
    fn from(message: &str) -> Self {
        AiError::Failed(message.into())
    }
}

pub type AiResult<T> = Result<T, AiError>;

/// Cancels one answer: ai_cancel, or its window closing.
#[derive(Clone)]
pub struct Cancel(Arc<watch::Sender<bool>>);

impl Default for Cancel {
    fn default() -> Self {
        Cancel(Arc::new(watch::channel(false).0))
    }
}

impl Cancel {
    pub fn cancel(&self) {
        self.0.send_replace(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.0.borrow()
    }

    pub async fn cancelled(&self) {
        let mut rx = self.0.subscribe();
        let _ = rx.wait_for(|cancelled| *cancelled).await;
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn request() -> ChatRequest {
        ChatRequest {
            request_id: "r1".into(),
            provider: "anthropic".into(),
            document: ChatDocument {
                key: "doc".into(),
                name: "bill.pdf".into(),
                page_count: 3,
                mode: "pdf".into(),
                text: None,
                pdf: b"%PDF".to_vec(),
            },
            history: vec![],
            question: "What is the total?".into(),
        }
    }

    pub fn text_doc() -> ChatDocument {
        ChatDocument {
            key: "doc".into(),
            name: "big.pdf".into(),
            page_count: 900,
            mode: "text".into(),
            text: Some("--- Page 1 ---\nHello".into()),
            pdf: vec![],
        }
    }

    #[test]
    fn reads_the_renderers_request() {
        let json = r#"{"requestId":"r","provider":"local","document":{"key":"k","name":"a.pdf","pageCount":2,"mode":"text","text":"hi"},"history":[{"role":"user","text":"q"}],"question":"why"}"#;
        let request: ChatRequest = serde_json::from_str(json).unwrap();
        assert_eq!(request.document.page_count, 2);
        assert_eq!(request.history.len(), 1);
        assert_eq!(serde_json::to_value(ProviderEvent::Reset).unwrap(), serde_json::json!({"type": "reset"}));
        assert_eq!(serde_json::to_value(delta("x")).unwrap(), serde_json::json!({"type": "delta", "text": "x"}));
    }
}
