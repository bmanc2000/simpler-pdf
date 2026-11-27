//! ChatGPT through the Responses API with the user's API key.

use super::Ctx;
use crate::ai::http::{network_error, read_sse, send as http_send};
use crate::ai::prompt::{conversation, document_text_block, system_prompt};
use crate::ai::types::{AiResult, ChatRequest, delta};
use serde_json::{Value, json};
use std::time::Duration;

pub const OPENAI_URL: &str = "https://api.openai.com/v1";

/// Body for the Responses API. The document leads the first message; OpenAI caches repeated prefixes itself.
pub fn body(request: &ChatRequest, model: &str, pdf_base64: Option<&str>) -> Value {
    let document = match pdf_base64 {
        Some(data) if !request.document.is_text() => {
            let name = &request.document.name;
            let filename = if name.ends_with(".pdf") { name.clone() } else { format!("{name}.pdf") };
            json!({"type": "input_file", "filename": filename, "file_data": format!("data:application/pdf;base64,{data}")})
        }
        _ => json!({"type": "input_text", "text": document_text_block(request.document.text())}),
    };
    let input: Vec<Value> = conversation(request)
        .into_iter()
        .enumerate()
        .map(|(index, turn)| {
            if turn.role == "assistant" {
                json!({"role": "assistant", "content": turn.text})
            } else if index == 0 {
                json!({"role": "user", "content": [document, {"type": "input_text", "text": turn.text}]})
            } else {
                json!({"role": "user", "content": [{"type": "input_text", "text": turn.text}]})
            }
        })
        .collect();
    json!({
        "model": model,
        "instructions": system_prompt(&request.document),
        "input": input,
        "stream": true,
        // Nothing is kept on OpenAI's side beyond the request itself.
        "store": false,
    })
}

pub async fn send(ctx: &Ctx<'_>, base: &str) -> AiResult<Option<String>> {
    let Some(api_key) = ctx.api_key.as_deref() else { return Err("Add your OpenAI API key in settings first.".into()) };
    let request = ctx
        .http
        .post(format!("{base}/responses"))
        .header("content-type", "application/json")
        .bearer_auth(api_key)
        .body(body(ctx.request, &ctx.settings.providers.openai.model, ctx.pdf_base64.as_deref()).to_string());
    let response = http_send(request, "ChatGPT", "ChatGPT", base).await?;
    read_sse(response, "ChatGPT", base, |message| {
        if message.data == "[DONE]" {
            return Ok(false);
        }
        let Ok(event) = serde_json::from_str::<Value>(&message.data) else { return Ok(true) };
        match event["type"].as_str().unwrap_or("") {
            "response.output_text.delta" => {
                if let Some(text) = event["delta"].as_str().filter(|t| !t.is_empty()) {
                    (ctx.emit)(delta(text));
                }
            }
            "error" => {
                let message = event["message"].as_str().unwrap_or("unknown error");
                return Err(format!("ChatGPT returned an error: {message}").into());
            }
            "response.failed" => {
                let message = event["response"]["error"]["message"].as_str().unwrap_or("the request failed");
                return Err(format!("ChatGPT couldn't answer: {message}").into());
            }
            "response.incomplete" => {
                let suffix = if event["response"]["incomplete_details"]["reason"] == "content_filter" {
                    "\n\n*(ChatGPT stopped: its content filter ended the answer.)*"
                } else {
                    "\n\n*(The answer was cut off at the length limit.)*"
                };
                (ctx.emit)(delta(suffix));
            }
            _ => {}
        }
        Ok(true)
    })
    .await?;
    Ok(None)
}

pub fn chat_model(id: &str) -> bool {
    let family = id.starts_with("gpt") || id.starts_with("chatgpt") || (id.starts_with('o') && id[1..].starts_with(|c: char| c.is_ascii_digit()));
    family && !["audio", "realtime", "tts", "transcribe", "image", "embedding", "search"].iter().any(|w| id.contains(w))
}

pub async fn list_models(api_key: Option<&str>, http: &reqwest::Client, base: &str) -> AiResult<Vec<String>> {
    let Some(api_key) = api_key else { return Err("Add your OpenAI API key first.".into()) };
    let request = http.get(format!("{base}/models")).bearer_auth(api_key).timeout(Duration::from_secs(20));
    let json: Value = http_send(request, "ChatGPT", "ChatGPT", base).await?.json().await.map_err(|e| network_error(&e, "ChatGPT", base))?;
    let mut ids: Vec<String> = json["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m["id"].as_str())
        .filter(|id| chat_model(id))
        .map(str::to_string)
        .collect();
    ids.sort();
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::providers::mock::{Run, json, serve, sse, text_of, with_ctx};
    use crate::ai::types::AiError;
    use crate::ai::types::tests::request;

    #[test]
    fn sends_the_pdf_as_an_input_file_with_the_responses_api() {
        let body = body(&request(), "gpt-6.2-astra", Some("JVBERg=="));
        assert_eq!(body["model"], "gpt-6.2-astra");
        assert_eq!(body["stream"], true);
        assert_eq!(body["store"], false);
        assert_eq!(
            body["input"][0],
            json!({"role": "user", "content": [
                {"type": "input_file", "filename": "bill.pdf", "file_data": "data:application/pdf;base64,JVBERg=="},
                {"type": "input_text", "text": "What is the total?"},
            ]})
        );
        assert!(chat_model("o3-mini") && chat_model("gpt-6") && !chat_model("gpt-6-audio") && !chat_model("omni-x"));
    }

    #[tokio::test]
    async fn streams_text_deltas_and_reports_failures() {
        let server = serve(vec![
            sse(
                &[
                    json!({"type": "response.created"}),
                    json!({"type": "response.output_text.delta", "delta": "Forty "}),
                    json!({"type": "response.output_text.delta", "delta": "dollars."}),
                    json!({"type": "response.completed"}),
                ],
                false,
            ),
            sse(&[json!({"type": "response.failed", "response": {"error": {"message": "file too big"}}})], false),
        ])
        .await;
        let mut r = request();
        r.provider = "openai".into();
        let (result, events) = with_ctx(&r, Run::default(), async |ctx| send(ctx, &server.url).await).await;
        assert_eq!(result, Ok(None));
        assert_eq!(text_of(&events), "Forty dollars.");
        let call = server.calls.lock().unwrap()[0].clone();
        assert_eq!(call.path, "/responses");
        assert_eq!(call.headers["authorization"], "Bearer test-key");
        let (result, _) = with_ctx(&r, Run::default(), async |ctx| send(ctx, &server.url).await).await;
        assert!(matches!(result, Err(AiError::Failed(m)) if m.contains("file too big")));
    }

    #[tokio::test]
    async fn explains_http_errors() {
        let server = serve(vec![json(429, json!({"error": {"message": "You exceeded your current quota"}}))]).await;
        let (result, _) = with_ctx(&request(), Run::default(), async |ctx| send(ctx, &server.url).await).await;
        assert!(matches!(result, Err(AiError::Failed(m)) if m.contains("quota") && m.starts_with("ChatGPT returned 429")));
    }
}
