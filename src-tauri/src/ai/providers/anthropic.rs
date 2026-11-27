//! Claude through the Messages API with the user's API key.

use super::Ctx;
use crate::ai::http::{error_detail, read_sse};
use crate::ai::prompt::{conversation, document_text_block, system_prompt};
use crate::ai::types::{AiError, AiResult, ChatRequest, ProviderEvent, delta};
use serde_json::{Value, json};
use std::time::Duration;

pub const ANTHROPIC_URL: &str = "https://api.anthropic.com/v1";
const API_VERSION: &str = "2026-10-21";
const FALLBACK_BETA: &str = "server-side-fallback-2026-07-01";
const MAX_RETRIES: u32 = 2;

/// Models that accept server-side refusal fallbacks (`fallbacks: "default"`).
fn takes_fallbacks(model: &str) -> bool {
    matches!(model, "claude-fable-5-1" | "claude-fable-5-2" | "claude-opus-5" | "claude-opus-5-5" | "claude-sonnet-5-5")
}

/// Models that accept output_config.effort.
fn takes_effort(model: &str) -> bool {
    ["claude-fable", "claude-mythos", "claude-opus-5", "claude-sonnet-5", "claude-haiku-5"].iter().any(|p| model.starts_with(p))
        || model.strip_prefix("claude-opus-4-").and_then(|rest| rest.chars().next()).is_some_and(|c| ('5'..='8').contains(&c))
}

pub fn messages(request: &ChatRequest, pdf_base64: Option<&str>) -> Vec<Value> {
    // The document leads the first message and carries the cache breakpoint, so follow-up
    // questions reuse the cached document instead of paying for it again.
    let document = match pdf_base64 {
        Some(data) if !request.document.is_text() => json!({
            "type": "document",
            "source": {"type": "base64", "media_type": "application/pdf", "data": data},
            "title": request.document.name,
            "cache_control": {"type": "ephemeral"},
        }),
        _ => json!({"type": "text", "text": document_text_block(request.document.text()), "cache_control": {"type": "ephemeral"}}),
    };
    conversation(request)
        .into_iter()
        .enumerate()
        .map(|(index, turn)| {
            let content = if index == 0 { json!([document, {"type": "text", "text": turn.text}]) } else { json!(turn.text) };
            json!({"role": turn.role, "content": content})
        })
        .collect()
}

pub fn params(request: &ChatRequest, model: &str, pdf_base64: Option<&str>) -> Value {
    let mut params = json!({
        "model": model,
        "max_tokens": 16000,
        "system": system_prompt(&request.document),
        "messages": messages(request, pdf_base64),
        "stream": true,
    });
    if takes_effort(model) {
        params["output_config"] = json!({"effort": "medium"});
    }
    if takes_fallbacks(model) {
        // If a safety classifier declines, the API retries on a suitable model in the same call.
        params["fallbacks"] = json!("default");
    }
    params
}

/// The API's own error message from an error body.
fn api_message(body: &str) -> String {
    error_detail(body).trim().chars().take(500).collect()
}

fn status_error(status: u16, body: &str) -> AiError {
    let message = api_message(body);
    AiError::Failed(match status {
        401 => "Claude didn't accept the API key. Check it in settings.".into(),
        403 => format!("Claude refused the request: {message}"),
        404 => "Claude doesn't know that model. Check the model name in settings.".into(),
        429 => "Claude is rate-limiting requests right now, or the account is out of credit. Try again shortly.".into(),
        400 => format!("Claude couldn't take this request: {message}"),
        _ => format!("Claude returned an error ({status}): {message}"),
    })
}

/// Sends with the same retries the official SDK makes (twice, on 408/409/429/5xx and connection errors).
async fn request(builder: reqwest::RequestBuilder) -> AiResult<reqwest::Response> {
    let mut attempt = 0;
    loop {
        let retry = attempt < MAX_RETRIES;
        let backoff = Duration::from_millis(500 << attempt).min(Duration::from_secs(8));
        attempt += 1;
        match builder.try_clone().expect("request body is bytes").send().await {
            Ok(response) if response.status().is_success() => return Ok(response),
            Ok(response) => {
                let status = response.status().as_u16();
                let header = |name: &str| response.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
                let should_retry = match header("x-should-retry").as_deref() {
                    Some("true") => true,
                    Some("false") => false,
                    _ => matches!(status, 408 | 409 | 429) || status >= 500,
                };
                let wait = header("retry-after").and_then(|s| s.parse::<u64>().ok()).filter(|s| *s <= 60).map(Duration::from_secs);
                if retry && should_retry {
                    tokio::time::sleep(wait.unwrap_or(backoff)).await;
                    continue;
                }
                return Err(status_error(status, &response.text().await.unwrap_or_default()));
            }
            Err(error) if retry && (error.is_connect() || error.is_timeout()) => tokio::time::sleep(backoff).await,
            Err(_) => return Err("Couldn't reach Claude. Check your connection.".into()),
        }
    }
}

pub async fn send(ctx: &Ctx<'_>, base: &str) -> AiResult<Option<String>> {
    let Some(api_key) = ctx.api_key.as_deref() else { return Err("Add your Claude API key in settings first.".into()) };
    let model = &ctx.settings.providers.anthropic.model;
    let mut builder = ctx
        .http
        .post(format!("{base}/messages"))
        .header("x-api-key", api_key)
        .header("anthropic-version", API_VERSION)
        .header("content-type", "application/json")
        .body(params(ctx.request, model, ctx.pdf_base64.as_deref()).to_string());
    if takes_fallbacks(model) {
        builder = builder.header("anthropic-beta", FALLBACK_BETA);
    }
    let response = request(builder).await?;

    // The message as it builds up: each content block's type and text, by index.
    let mut blocks: Vec<(String, String)> = Vec::new();
    let mut stop_reason = String::new();
    let mut explanation = String::new();
    let mut switched = false;
    read_sse(response, "Claude", base, |message| {
        let Ok(event) = serde_json::from_str::<Value>(&message.data) else { return Ok(true) };
        let index = event["index"].as_u64().unwrap_or(0) as usize;
        match event["type"].as_str().unwrap_or("") {
            "content_block_start" => {
                let block = &event["content_block"];
                let kind = block["type"].as_str().unwrap_or("").to_string();
                if blocks.len() <= index {
                    blocks.resize(index + 1, Default::default());
                }
                if kind == "fallback" {
                    switched = true;
                    (ctx.emit)(ProviderEvent::Reset);
                }
                blocks[index] = (kind, block["text"].as_str().unwrap_or("").to_string());
            }
            "content_block_delta" if event["delta"]["type"] == "text_delta" => {
                let text = event["delta"]["text"].as_str().unwrap_or("");
                if let Some(block) = blocks.get_mut(index) {
                    block.1.push_str(text);
                }
                (ctx.emit)(delta(text));
            }
            "message_delta" => {
                if let Some(reason) = event["delta"]["stop_reason"].as_str() {
                    stop_reason = reason.to_string();
                }
                if let Some(text) = event["delta"]["stop_details"]["explanation"].as_str() {
                    explanation = text.to_string();
                }
            }
            "error" => {
                let message = event["error"]["message"].as_str().unwrap_or("unknown error");
                return Err(format!("Claude returned an error: {message}").into());
            }
            _ => {}
        }
        Ok(true)
    })
    .await
    .map_err(|error| match error {
        AiError::Failed(message) if message.starts_with("Couldn't reach") => "Couldn't reach Claude. Check your connection.".into(),
        other => other,
    })?;

    if stop_reason == "refusal" {
        let reason = if explanation.is_empty() { String::new() } else { format!(" {explanation}") };
        return Err(format!("Claude declined to answer this.{reason}").into());
    }
    // After a fallback, only the text from the model that finished counts.
    let last_switch = blocks.iter().rposition(|(kind, _)| kind == "fallback").map_or(0, |i| i + 1);
    let mut text: String = blocks[last_switch..].iter().filter(|(kind, _)| kind == "text").map(|(_, t)| t.as_str()).collect();
    let cut_off = stop_reason == "max_tokens";
    if cut_off {
        text.push_str("\n\n*(The answer was cut off at the length limit.)*");
    }
    Ok((switched || cut_off).then_some(text))
}

pub async fn list_models(api_key: Option<&str>, http: &reqwest::Client, base: &str) -> AiResult<Vec<String>> {
    let Some(api_key) = api_key else { return Err("Add your Claude API key first.".into()) };
    let mut ids = Vec::new();
    let mut after: Option<String> = None;
    loop {
        let mut url = format!("{base}/models?limit=100");
        if let Some(after) = &after {
            url.push_str("&after_id=");
            url.push_str(&percent_encoding::utf8_percent_encode(after, percent_encoding::NON_ALPHANUMERIC).to_string());
        }
        let builder = http
            .get(url)
            .header("x-api-key", api_key)
            .header("anthropic-version", API_VERSION)
            .timeout(Duration::from_secs(20));
        let page: Value = request(builder).await?.json().await.map_err(|e| AiError::Failed(e.to_string()))?;
        let data = page["data"].as_array().cloned().unwrap_or_default();
        ids.extend(data.iter().filter_map(|m| m["id"].as_str().map(str::to_string)));
        match (page["has_more"].as_bool(), page["last_id"].as_str()) {
            (Some(true), Some(last)) if !data.is_empty() => after = Some(last.to_string()),
            _ => return Ok(ids),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::providers::mock::{Run, json, serve, sse, text_of, with_ctx};
    use crate::ai::types::tests::{request, text_doc};

    #[test]
    fn sends_the_pdf_as_a_cached_document_block_ahead_of_the_question() {
        let params = params(&request(), "claude-opus-5-5", Some("JVBERg=="));
        assert_eq!(params["model"], "claude-opus-5-5");
        assert_eq!(params["stream"], true);
        assert!(params["system"].as_str().unwrap().contains("bill.pdf"));
        let first = &params["messages"][0];
        assert_eq!(first["role"], "user");
        assert_eq!(
            first["content"],
            json!([
                {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "JVBERg=="}, "title": "bill.pdf", "cache_control": {"type": "ephemeral"}},
                {"type": "text", "text": "What is the total?"},
            ])
        );
        assert_eq!(params["output_config"], json!({"effort": "medium"}));
        assert_eq!(params["fallbacks"], "default");
    }

    #[test]
    fn sends_text_when_the_pdf_cant_go_as_a_file_and_only_adds_options_the_model_takes() {
        let mut r = request();
        r.document = text_doc();
        let params = params(&r, "claude-haiku-4-5", None);
        assert_eq!(params["messages"][0]["content"][0]["type"], "text");
        assert!(params["messages"][0]["content"][0]["text"].as_str().unwrap().contains("<document>"));
        assert!(params.get("output_config").is_none());
        assert!(params.get("fallbacks").is_none());
        assert!(takes_effort("claude-opus-4-7") && !takes_effort("claude-opus-4-1"));
    }

    #[tokio::test]
    async fn streams_the_answer() {
        let events = [
            json!({"type": "message_start", "message": {"id": "m1", "type": "message", "role": "assistant", "content": [], "stop_reason": null}}),
            json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
            json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "The total is "}}),
            json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "$40 (p. 3)."}}),
            json!({"type": "content_block_stop", "index": 0}),
            json!({"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": null}, "usage": {"output_tokens": 8}}),
            json!({"type": "message_stop"}),
        ];
        let server = serve(vec![sse(&events, true)]).await;
        let (result, events) = with_ctx(&request(), Run::default(), async |ctx| send(ctx, &server.url).await).await;
        assert_eq!(result, Ok(None));
        assert_eq!(text_of(&events), "The total is $40 (p. 3).");
        let call = server.calls.lock().unwrap()[0].clone();
        assert_eq!(call.path, "/messages");
        assert_eq!(call.body["model"], "claude-opus-5-5");
        assert_eq!(call.body["messages"][0]["content"][0]["type"], "document");
        assert!(call.body.get("betas").is_none());
        assert_eq!(call.headers["anthropic-beta"], FALLBACK_BETA);
        assert_eq!(call.headers["x-api-key"], "test-key");
        assert_eq!(call.headers["anthropic-version"], API_VERSION);
    }

    #[tokio::test]
    async fn keeps_only_the_fallback_models_text_and_reports_refusals() {
        let events = [
            json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
            json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "partial"}}),
            json!({"type": "content_block_start", "index": 1, "content_block": {"type": "fallback"}}),
            json!({"type": "content_block_start", "index": 2, "content_block": {"type": "text", "text": ""}}),
            json!({"type": "content_block_delta", "index": 2, "delta": {"type": "text_delta", "text": "Full answer."}}),
            json!({"type": "message_delta", "delta": {"stop_reason": "end_turn"}}),
        ];
        let refusal = [json!({"type": "message_delta", "delta": {"stop_reason": "refusal", "stop_details": {"explanation": "Not this."}}})];
        let server = serve(vec![sse(&events, true), sse(&refusal, true)]).await;
        let (result, events) = with_ctx(&request(), Run::default(), async |ctx| send(ctx, &server.url).await).await;
        assert_eq!(result, Ok(Some("Full answer.".into())));
        assert!(events.contains(&ProviderEvent::Reset));
        let (result, _) = with_ctx(&request(), Run::default(), async |ctx| send(ctx, &server.url).await).await;
        assert_eq!(result, Err(AiError::Failed("Claude declined to answer this. Not this.".into())));
    }

    #[tokio::test]
    async fn turns_a_bad_key_into_advice() {
        let server = serve(vec![json(401, json!({"type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"}}))]).await;
        let (result, _) = with_ctx(&request(), Run::default(), async |ctx| send(ctx, &server.url).await).await;
        assert!(matches!(result, Err(AiError::Failed(m)) if m.contains("didn't accept the API key")));
    }

    #[tokio::test]
    async fn needs_a_key() {
        let run = Run { api_key: None, ..Default::default() };
        let (result, _) = with_ctx(&request(), run, async |ctx| send(ctx, "http://127.0.0.1:9").await).await;
        assert!(matches!(result, Err(AiError::Failed(m)) if m.contains("API key")));
    }

    #[tokio::test]
    async fn lists_models_across_pages() {
        let server = serve(vec![
            json(200, json!({"data": [{"id": "claude-a"}], "has_more": true, "last_id": "claude-a"})),
            json(200, json!({"data": [{"id": "claude-b"}], "has_more": false, "last_id": "claude-b"})),
        ])
        .await;
        let models = list_models(Some("k"), &crate::ai::http::client(), &server.url).await.unwrap();
        assert_eq!(models, vec!["claude-a", "claude-b"]);
        assert_eq!(server.calls.lock().unwrap()[1].path, "/models?limit=100&after_id=claude%2Da");
    }
}
