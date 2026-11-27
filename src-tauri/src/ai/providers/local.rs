//! Any server with an OpenAI-compatible Chat Completions API: Ollama
//! (http://localhost:11434/v1), LM Studio (http://localhost:1234/v1), llama.cpp's
//! server, vLLM and others. Local models get the document's text, not the PDF.

use super::Ctx;
use crate::ai::http::{network_error, read_sse, send as http_send};
use crate::ai::prompt::{conversation, document_text_block, system_prompt};
use crate::ai::settings::AiSettings;
use crate::ai::types::{AiResult, ChatRequest, delta};
use serde_json::{Value, json};
use std::time::Duration;

const SERVICE: &str = "the local model server";
const HTTP_SERVICE: &str = "The local model server";

pub fn body(request: &ChatRequest, model: &str) -> Value {
    let system = format!("{}\n\n{}", system_prompt(&request.document), document_text_block(request.document.text()));
    let mut messages = vec![json!({"role": "system", "content": system})];
    messages.extend(conversation(request).into_iter().map(|turn| json!({"role": turn.role, "content": turn.text})));
    json!({"model": model, "stream": true, "messages": messages})
}

fn with_key(request: reqwest::RequestBuilder, api_key: Option<&str>) -> reqwest::RequestBuilder {
    match api_key {
        Some(key) => request.bearer_auth(key),
        None => request,
    }
}

pub async fn send(ctx: &Ctx<'_>) -> AiResult<Option<String>> {
    let local = &ctx.settings.providers.local;
    if local.model.is_empty() {
        return Err("Choose a local model in settings first.".into());
    }
    let base = local.base_url.as_str();
    let request = ctx
        .http
        .post(format!("{base}/chat/completions"))
        .header("content-type", "application/json")
        .body(body(ctx.request, &local.model).to_string());
    let response = http_send(with_key(request, ctx.api_key.as_deref()), SERVICE, HTTP_SERVICE, base).await?;
    read_sse(response, SERVICE, base, |message| {
        if message.data == "[DONE]" {
            return Ok(false);
        }
        let Ok(chunk) = serde_json::from_str::<Value>(&message.data) else { return Ok(true) };
        let error = &chunk["error"];
        if !error.is_null() {
            let message = error.as_str().or_else(|| error["message"].as_str()).unwrap_or("unknown error");
            return Err(format!("The local model returned an error: {message}").into());
        }
        let choice = &chunk["choices"][0];
        if let Some(text) = choice["delta"]["content"].as_str().filter(|t| !t.is_empty()) {
            (ctx.emit)(delta(text));
        }
        if choice["finish_reason"] == "length" {
            (ctx.emit)(delta("\n\n*(The answer was cut off at the model's length limit.)*"));
        }
        Ok(true)
    })
    .await?;
    Ok(None)
}

pub async fn list_models(api_key: Option<&str>, settings: &AiSettings, http: &reqwest::Client) -> AiResult<Vec<String>> {
    let base = settings.providers.local.base_url.as_str();
    let request = with_key(http.get(format!("{base}/models")), api_key).timeout(Duration::from_secs(20));
    let json: Value = http_send(request, SERVICE, HTTP_SERVICE, base).await?.json().await.map_err(|e| network_error(&e, SERVICE, base))?;
    let mut ids: Vec<String> = json["data"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str().map(str::to_string)).collect();
    ids.sort();
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::providers::mock::{Run, json, serve, sse, text_of, with_ctx};
    use crate::ai::settings::default_settings;
    use crate::ai::types::AiError;
    use crate::ai::types::tests::{request, text_doc};

    fn settings(base_url: &str) -> AiSettings {
        let mut settings = default_settings();
        settings.providers.local.enabled = true;
        settings.providers.local.model = "llama3.1".into();
        settings.providers.local.base_url = base_url.into();
        settings
    }

    fn text_request() -> ChatRequest {
        let mut r = request();
        r.provider = "local".into();
        r.document = text_doc();
        r
    }

    #[test]
    fn puts_the_document_text_in_the_system_message() {
        let body = body(&text_request(), "llama3.1");
        assert_eq!(body["messages"][0]["role"], "system");
        assert!(body["messages"][0]["content"].as_str().unwrap().contains("<document>\n--- Page 1 ---\nHello\n</document>"));
        assert_eq!(body["messages"][1], json!({"role": "user", "content": "What is the total?"}));
    }

    #[tokio::test]
    async fn streams_chat_completion_chunks() {
        let server = serve(vec![sse(
            &[
                json!({"choices": [{"delta": {"role": "assistant"}}]}),
                json!({"choices": [{"delta": {"content": "Hi "}}]}),
                json!({"choices": [{"delta": {"content": "there"}}]}),
                json!("[DONE]"),
            ],
            false,
        )])
        .await;
        let run = Run { settings: settings(&server.url), api_key: None, ..Default::default() };
        let (result, events) = with_ctx(&text_request(), run, async |ctx| send(ctx).await).await;
        assert_eq!(result, Ok(None));
        assert_eq!(text_of(&events), "Hi there");
        let call = server.calls.lock().unwrap()[0].clone();
        assert_eq!(call.path, "/chat/completions");
        assert!(!call.headers.contains_key("authorization"));
        assert_eq!(call.body["model"], "llama3.1");
    }

    #[tokio::test]
    async fn says_when_the_server_isnt_running() {
        // Bind and drop a listener, so the port is (almost certainly) closed.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let run = Run { settings: settings(&format!("http://127.0.0.1:{port}/v1")), ..Default::default() };
        let (result, _) = with_ctx(&text_request(), run, async |ctx| send(ctx).await).await;
        let Err(AiError::Failed(message)) = result else { panic!("expected an error") };
        assert!(message.contains("server is running"), "{message}");
    }

    #[tokio::test]
    async fn lists_the_servers_models() {
        let server = serve(vec![json(200, json!({"data": [{"id": "qwen3"}, {"id": "llama3.1"}]}))]).await;
        let models = list_models(None, &settings(&server.url), &crate::ai::http::client()).await.unwrap();
        assert_eq!(models, vec!["llama3.1", "qwen3"]);
    }
}
