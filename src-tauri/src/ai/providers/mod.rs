//! One module per AI service. Adding a service means writing its `send` (and
//! `list_models`), listing it in `answer` below and in PROVIDER_IDS, plus a label in
//! src/shared/ai/types.ts and its limits in src/shared/ai/document.ts.

pub mod anthropic;
pub mod claude_code;
pub mod claude_code_protocol;
pub mod gemini;
pub mod local;
pub mod openai;

use super::settings::AiSettings;
use super::types::{AiResult, Cancel, ChatRequest, Emit};

/// Everything a provider needs to answer one question.
pub struct Ctx<'a> {
    pub request: &'a ChatRequest,
    /// The PDF as base64, when the document goes as a file.
    pub pdf_base64: Option<String>,
    pub api_key: Option<String>,
    pub settings: &'a AiSettings,
    pub emit: Emit<'a>,
    pub cancel: &'a Cancel,
    pub http: &'a reqwest::Client,
}

/// Streams the answer through ctx.emit. Resolves with the complete answer when it differs from what was streamed.
pub async fn send(ctx: &Ctx<'_>, claude_code: &claude_code::ClaudeCode) -> AiResult<Option<String>> {
    match ctx.request.provider.as_str() {
        "anthropic" => anthropic::send(ctx, anthropic::ANTHROPIC_URL).await,
        "openai" => openai::send(ctx, openai::OPENAI_URL).await,
        "gemini" => gemini::send(ctx, gemini::GEMINI_URL).await,
        "local" => local::send(ctx).await,
        "claudeCode" => claude_code.send(ctx).await,
        other => Err(format!("Unknown provider {other}.").into()),
    }
}

/// Model ids the provider offers with the saved key / endpoint (none for Claude Code).
pub async fn list_models(provider: &str, api_key: Option<&str>, settings: &AiSettings, http: &reqwest::Client) -> AiResult<Vec<String>> {
    match provider {
        "anthropic" => anthropic::list_models(api_key, http, anthropic::ANTHROPIC_URL).await,
        "openai" => openai::list_models(api_key, http, openai::OPENAI_URL).await,
        "gemini" => gemini::list_models(api_key, http, gemini::GEMINI_URL).await,
        "local" => local::list_models(api_key, settings, http).await,
        _ => Ok(vec![]),
    }
}

/// A tiny HTTP server for provider tests: answers each request with the next canned response.
#[cfg(test)]
pub mod mock {
    use crate::ai::settings::{AiSettings, default_settings};
    use crate::ai::types::{Cancel, ChatRequest, ProviderEvent};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[derive(Debug, Clone)]
    pub struct Recorded {
        pub path: String,
        pub headers: HashMap<String, String>,
        pub body: serde_json::Value,
    }

    pub struct Server {
        pub url: String,
        pub calls: Arc<Mutex<Vec<Recorded>>>,
    }

    pub struct Reply {
        pub status: u16,
        pub content_type: &'static str,
        pub body: String,
    }

    pub fn json(status: u16, body: serde_json::Value) -> Reply {
        Reply { status, content_type: "application/json", body: body.to_string() }
    }

    /// An SSE body of `data:` lines (named events when `events` is set).
    pub fn sse(messages: &[serde_json::Value], events: bool) -> Reply {
        let body = messages
            .iter()
            .map(|m| {
                let data = m.as_str().map(str::to_string).unwrap_or_else(|| m.to_string());
                let name = if events { format!("event: {}\n", m["type"].as_str().unwrap_or("")) } else { String::new() };
                format!("{name}data: {data}\n\n")
            })
            .collect();
        Reply { status: 200, content_type: "text/event-stream", body }
    }

    pub async fn serve(replies: Vec<Reply>) -> Server {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let calls = Arc::new(Mutex::new(Vec::new()));
        let recorded = calls.clone();
        tokio::spawn(async move {
            for reply in replies {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let mut data = Vec::new();
                let mut buf = [0u8; 4096];
                let (head_end, length) = loop {
                    let n = socket.read(&mut buf).await.unwrap();
                    data.extend_from_slice(&buf[..n]);
                    if let Some(end) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&data[..end]).to_lowercase();
                        let length = head
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap()))
                            .unwrap_or(0);
                        break (end + 4, length);
                    }
                };
                while data.len() < head_end + length {
                    let n = socket.read(&mut buf).await.unwrap();
                    data.extend_from_slice(&buf[..n]);
                }
                let head = String::from_utf8_lossy(&data[..head_end]).into_owned();
                let mut lines = head.lines();
                let path = lines.next().unwrap().split(' ').nth(1).unwrap().to_string();
                let headers = lines
                    .filter_map(|l| l.split_once(':'))
                    .map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_string()))
                    .collect();
                let body = serde_json::from_slice(&data[head_end..]).unwrap_or(serde_json::Value::Null);
                recorded.lock().unwrap().push(Recorded { path, headers, body });

                let head = format!(
                    "HTTP/1.1 {} X\r\ncontent-type: {}\r\nconnection: close\r\n\r\n",
                    reply.status, reply.content_type
                );
                socket.write_all(head.as_bytes()).await.unwrap();
                // Awkward chunks, so parsers see events split mid-line.
                for chunk in reply.body.as_bytes().chunks(7) {
                    socket.write_all(chunk).await.unwrap();
                    socket.flush().await.unwrap();
                }
                let _ = socket.shutdown().await;
            }
        });
        Server { url, calls }
    }

    /// Runs a provider with a recording emitter; returns its result and the streamed events.
    pub struct Run {
        pub settings: AiSettings,
        pub api_key: Option<String>,
        pub pdf_base64: Option<String>,
    }

    impl Default for Run {
        fn default() -> Self {
            Run { settings: default_settings(), api_key: Some("test-key".into()), pdf_base64: Some("JVBERg==".into()) }
        }
    }

    pub fn text_of(events: &[ProviderEvent]) -> String {
        events
            .iter()
            .filter_map(|e| match e {
                ProviderEvent::Delta { text } => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    /// Calls `f` with a context built from `run`; returns its result and the events it emitted.
    pub async fn with_ctx<F, T>(request: &ChatRequest, run: Run, f: F) -> (T, Vec<ProviderEvent>)
    where
        F: AsyncFnOnce(&super::Ctx<'_>) -> T,
    {
        let events = Mutex::new(Vec::new());
        let emit = |e: ProviderEvent| events.lock().unwrap().push(e);
        let cancel = Cancel::default();
        let http = crate::ai::http::client();
        let pdf_base64 = if request.document.is_text() { None } else { run.pdf_base64 };
        let ctx = super::Ctx { request, pdf_base64, api_key: run.api_key, settings: &run.settings, emit: &emit, cancel: &cancel, http: &http };
        let result = f(&ctx).await;
        (result, events.into_inner().unwrap())
    }
}
