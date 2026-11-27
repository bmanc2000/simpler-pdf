//! Gemini through streamGenerateContent with the user's API key (sent in a header, never in the URL).

use super::Ctx;
use crate::ai::http::{network_error, read_sse, send as http_send};
use crate::ai::prompt::{conversation, document_text_block, system_prompt};
use crate::ai::types::{AiError, AiResult, ChatRequest, delta};
use serde_json::{Value, json};
use std::time::Duration;

pub const GEMINI_URL: &str = "https://generativelanguage.googleapis.com/v1beta";

const BLOCKED: [&str; 6] = ["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY"];

pub fn body(request: &ChatRequest, pdf_base64: Option<&str>) -> Value {
    let document = match pdf_base64 {
        Some(data) if !request.document.is_text() => json!({"inlineData": {"mimeType": "application/pdf", "data": data}}),
        _ => json!({"text": document_text_block(request.document.text())}),
    };
    let contents: Vec<Value> = conversation(request)
        .into_iter()
        .enumerate()
        .map(|(index, turn)| {
            let role = if turn.role == "assistant" { "model" } else { "user" };
            let parts = if index == 0 { json!([document, {"text": turn.text}]) } else { json!([{"text": turn.text}]) };
            json!({"role": role, "parts": parts})
        })
        .collect();
    json!({"systemInstruction": {"parts": [{"text": system_prompt(&request.document)}]}, "contents": contents})
}

pub fn model_path(model: &str) -> AiResult<String> {
    let id = model.strip_prefix("models/").unwrap_or(model);
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')) {
        return Err(AiError::Failed(format!("\"{model}\" isn't a valid Gemini model name.")));
    }
    Ok(format!("models/{id}"))
}

pub async fn send(ctx: &Ctx<'_>, base: &str) -> AiResult<Option<String>> {
    let Some(api_key) = ctx.api_key.as_deref() else { return Err("Add your Gemini API key in settings first.".into()) };
    let url = format!("{base}/{}:streamGenerateContent?alt=sse", model_path(&ctx.settings.providers.gemini.model)?);
    let request = ctx
        .http
        .post(url)
        .header("content-type", "application/json")
        .header("x-goog-api-key", api_key)
        .body(body(ctx.request, ctx.pdf_base64.as_deref()).to_string());
    let response = http_send(request, "Gemini", "Gemini", base).await?;
    read_sse(response, "Gemini", base, |message| {
        let Ok(chunk) = serde_json::from_str::<Value>(&message.data) else { return Ok(true) };
        if chunk.get("error").is_some_and(|e| !e.is_null()) {
            let message = chunk["error"]["message"].as_str().unwrap_or("unknown error");
            return Err(format!("Gemini returned an error: {message}").into());
        }
        if let Some(reason) = chunk["promptFeedback"]["blockReason"].as_str().filter(|r| !r.is_empty()) {
            return Err(format!("Gemini declined to answer this ({}).", reason.to_lowercase()).into());
        }
        let candidate = &chunk["candidates"][0];
        for part in candidate["content"]["parts"].as_array().into_iter().flatten() {
            if let Some(text) = part["text"].as_str().filter(|t| !t.is_empty())
                && part["thought"] != true
            {
                (ctx.emit)(delta(text));
            }
        }
        match candidate["finishReason"].as_str() {
            Some(finish) if BLOCKED.contains(&finish) => {
                let words = finish.to_lowercase().replace('_', " ");
                (ctx.emit)(delta(format!("\n\n*(Gemini stopped the answer: {words}.)*")));
            }
            Some("MAX_TOKENS") => (ctx.emit)(delta("\n\n*(The answer was cut off at the length limit.)*")),
            _ => {}
        }
        Ok(true)
    })
    .await?;
    Ok(None)
}

pub async fn list_models(api_key: Option<&str>, http: &reqwest::Client, base: &str) -> AiResult<Vec<String>> {
    let Some(api_key) = api_key else { return Err("Add your Gemini API key first.".into()) };
    let request = http.get(format!("{base}/models?pageSize=1000")).header("x-goog-api-key", api_key).timeout(Duration::from_secs(20));
    let json: Value = http_send(request, "Gemini", "Gemini", base).await?.json().await.map_err(|e| network_error(&e, "Gemini", base))?;
    let mut ids: Vec<String> = json["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["supportedGenerationMethods"].as_array().is_some_and(|ms| ms.iter().any(|x| x == "generateContent")))
        .filter_map(|m| m["name"].as_str())
        .filter(|name| name.contains("gemini") && !["embedding", "image", "tts", "audio", "live"].iter().any(|w| name.contains(w)))
        .map(|name| name.strip_prefix("models/").unwrap_or(name).to_string())
        .collect();
    ids.sort();
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::providers::mock::{Run, serve, sse, text_of, with_ctx};
    use crate::ai::types::ChatTurn;
    use crate::ai::types::tests::request;

    #[test]
    fn sends_the_pdf_inline_with_the_models_turns_as_role_model() {
        let mut r = request();
        r.history = vec![ChatTurn { role: "user".into(), text: "Q1".into() }, ChatTurn { role: "assistant".into(), text: "A1".into() }];
        let body = body(&r, Some("JVBERg=="));
        let roles: Vec<&str> = body["contents"].as_array().unwrap().iter().map(|c| c["role"].as_str().unwrap()).collect();
        assert_eq!(roles, ["user", "model", "user"]);
        assert_eq!(body["contents"][0]["parts"][0], json!({"inlineData": {"mimeType": "application/pdf", "data": "JVBERg=="}}));
        assert!(body["systemInstruction"]["parts"][0]["text"].as_str().unwrap().contains("bill.pdf"));
    }

    #[test]
    fn checks_model_names_before_putting_them_in_the_url() {
        assert_eq!(model_path("models/gemini-3.8-flash").unwrap(), "models/gemini-3.8-flash");
        assert!(model_path("../../evil").is_err());
        assert!(model_path("a?key=x").is_err());
    }

    #[tokio::test]
    async fn streams_text_and_skips_thoughts() {
        let server = serve(vec![sse(
            &[
                json!({"candidates": [{"content": {"parts": [{"text": "pondering", "thought": true}]}}]}),
                json!({"candidates": [{"content": {"parts": [{"text": "It's $40."}]}, "finishReason": "STOP"}]}),
            ],
            false,
        )])
        .await;
        let mut r = request();
        r.provider = "gemini".into();
        let (result, events) = with_ctx(&r, Run::default(), async |ctx| send(ctx, &server.url).await).await;
        assert_eq!(result, Ok(None));
        assert_eq!(text_of(&events), "It's $40.");
        let call = server.calls.lock().unwrap()[0].clone();
        assert_eq!(call.path, "/models/gemini-3.8-flash:streamGenerateContent?alt=sse");
        assert_eq!(call.headers["x-goog-api-key"], "test-key");
    }

    #[tokio::test]
    async fn reports_a_blocked_prompt() {
        let server = serve(vec![sse(&[json!({"promptFeedback": {"blockReason": "SAFETY"}})], false)]).await;
        let (result, _) = with_ctx(&request(), Run::default(), async |ctx| send(ctx, &server.url).await).await;
        assert!(matches!(result, Err(AiError::Failed(m)) if m.contains("declined") && m.contains("(safety)")));
    }
}
