//! HTTP for the API providers: the client, server-sent events, and errors in
//! words a person can act on.

use super::types::{AiError, AiResult};
use serde_json::Value;
use std::sync::Once;

/// One server-sent event.
#[derive(Debug, PartialEq)]
pub struct SseMessage {
    pub event: Option<String>,
    pub data: String,
}

/// Parses a server-sent-events body as it arrives (OpenAI, Gemini, Anthropic and
/// OpenAI-compatible local servers all stream this way). Follows the WHATWG rules that
/// matter here: CRLF, CR or LF line endings, multi-line `data:`, comments, and a last
/// event without a trailing blank line.
#[derive(Default)]
pub struct SseParser {
    buffer: Vec<u8>,
    /// The last line ended in CR, so an LF that starts the next chunk belongs to it.
    skip_lf: bool,
    event: Option<String>,
    data: Vec<String>,
}

impl SseParser {
    pub fn feed(&mut self, chunk: &[u8]) -> Vec<SseMessage> {
        let mut out = Vec::new();
        for &byte in chunk {
            if std::mem::take(&mut self.skip_lf) && byte == b'\n' {
                continue;
            }
            if byte == b'\n' || byte == b'\r' {
                self.skip_lf = byte == b'\r';
                // Line breaks are ASCII, so a whole line is never a split UTF-8 sequence.
                let line = String::from_utf8_lossy(&std::mem::take(&mut self.buffer)).into_owned();
                out.extend(self.line(&line));
            } else {
                self.buffer.push(byte);
            }
        }
        out
    }

    /// The end of the body.
    pub fn finish(&mut self) -> Option<SseMessage> {
        if !self.buffer.is_empty() {
            let line = String::from_utf8_lossy(&std::mem::take(&mut self.buffer)).into_owned();
            if let Some(message) = self.line(&line) {
                return Some(message);
            }
        }
        self.flush()
    }

    fn flush(&mut self) -> Option<SseMessage> {
        let event = self.event.take();
        if self.data.is_empty() {
            return None;
        }
        Some(SseMessage { event, data: std::mem::take(&mut self.data).join("\n") })
    }

    fn line(&mut self, line: &str) -> Option<SseMessage> {
        if line.is_empty() {
            return self.flush();
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "data" => self.data.push(value.to_string()),
            "event" => self.event = Some(value.to_string()),
            _ => {}
        }
        None
    }
}

/// Reads an SSE response to the end, handing each event to `on_event`, which returns
/// false to stop early (OpenAI's "[DONE]").
pub async fn read_sse(
    mut response: reqwest::Response,
    service: &str,
    url: &str,
    mut on_event: impl FnMut(SseMessage) -> AiResult<bool>,
) -> AiResult<()> {
    let mut parser = SseParser::default();
    loop {
        let chunk = response.chunk().await.map_err(|e| network_error(&e, service, url))?;
        let Some(chunk) = chunk else { break };
        for message in parser.feed(&chunk) {
            if !on_event(message)? {
                return Ok(());
            }
        }
    }
    if let Some(message) = parser.finish() {
        on_event(message)?;
    }
    Ok(())
}

/// The shared client: rustls with the OS's certificate verifier, no OpenSSL.
pub fn client() -> reqwest::Client {
    static PROVIDER: Once = Once::new();
    PROVIDER.call_once(|| {
        // Deprecated in rustls 0.23.48 only because ring has no post-quantum key
        // exchange. Switching to another provider (e.g. aws-lc-rs) is a separate decision.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .user_agent(concat!("SimplerPDF/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("HTTP client")
}

/// The OS error code behind a failed request, named the way Node names it.
fn error_code(error: &reqwest::Error) -> Option<&'static str> {
    let mut source: Option<&dyn std::error::Error> = Some(error);
    while let Some(current) = source {
        if let Some(io) = current.downcast_ref::<std::io::Error>() {
            use std::io::ErrorKind::*;
            match io.kind() {
                ConnectionRefused => return Some("ECONNREFUSED"),
                ConnectionReset | ConnectionAborted => return Some("ECONNRESET"),
                TimedOut => return Some("ETIMEDOUT"),
                _ => {}
            }
        }
        let text = current.to_string().to_lowercase();
        if text.contains("dns error") || text.contains("failed to lookup address") {
            return Some("ENOTFOUND");
        }
        source = current.source();
    }
    None
}

/// Turns a failed request into something a person can act on.
pub fn network_error(error: &reqwest::Error, service: &str, url: &str) -> AiError {
    let code = error_code(error);
    if code.is_some() || error.is_connect() || error.is_timeout() {
        let code = code.map(|c| format!(" ({c})")).unwrap_or_default();
        let running = if service == "the local model server" { " and that the server is running" } else { "" };
        return AiError::Failed(format!("Couldn't reach {service} at {url}{code}. Check your connection{running}."));
    }
    AiError::Failed(error.to_string())
}

/// The message inside an error body, as the services word it.
pub fn error_detail(body: &str) -> String {
    match serde_json::from_str::<Value>(body) {
        Ok(json) => {
            let error = &json["error"];
            error
                .as_str()
                .or_else(|| error["message"].as_str())
                .or_else(|| json["message"].as_str())
                .map(str::to_string)
                .unwrap_or_else(|| body.to_string())
        }
        Err(_) => body.to_string(),
    }
}

/// The error for a failed HTTP response.
pub fn http_error(status: u16, body: &str, service: &str) -> AiError {
    let detail: String = error_detail(body).trim().chars().take(400).collect();
    let hint = match status {
        401 | 403 => " Check the API key in settings.",
        404 => " Check the model name in settings.",
        429 => " The service is rate-limiting requests or the account is out of credit.",
        _ => "",
    };
    let detail = if detail.is_empty() { String::new() } else { format!(": {detail}") };
    AiError::Failed(format!("{service} returned {status}{detail}.{hint}"))
}

/// Sends a request; a non-2xx answer becomes the service's error.
pub async fn send(request: reqwest::RequestBuilder, service: &str, http_service: &str, url: &str) -> AiResult<reqwest::Response> {
    let response = request.send().await.map_err(|e| network_error(&e, service, url))?;
    if response.status().is_success() {
        return Ok(response);
    }
    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();
    Err(http_error(status, &body, http_service))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect(text: &str, size: usize) -> Vec<SseMessage> {
        let mut parser = SseParser::default();
        let mut out: Vec<SseMessage> = text.as_bytes().chunks(size).flat_map(|c| parser.feed(c)).collect();
        out.extend(parser.finish());
        out
    }

    fn message(event: Option<&str>, data: &str) -> SseMessage {
        SseMessage { event: event.map(str::to_string), data: data.into() }
    }

    #[test]
    fn reads_events_split_across_chunks_with_crlf_comments_and_multi_line_data() {
        let text = ": keep-alive\r\nevent: delta\r\ndata: {\"a\":1}\r\n\r\ndata: line1\ndata: line2\n\ndata: last";
        for size in [1, 2, 5, 100] {
            assert_eq!(
                collect(text, size),
                vec![message(Some("delta"), "{\"a\":1}"), message(None, "line1\nline2"), message(None, "last")],
                "chunk size {size}"
            );
        }
    }

    #[test]
    fn handles_multi_byte_characters_split_across_chunks() {
        assert_eq!(collect("data: café – ✓\n\n", 5)[0].data, "café – ✓");
    }

    #[test]
    fn uses_the_services_message_and_a_hint_for_bad_keys() {
        let AiError::Failed(message) = http_error(401, r#"{"error":{"message":"Incorrect API key provided"}}"#, "ChatGPT") else { panic!() };
        assert_eq!(message, "ChatGPT returned 401: Incorrect API key provided. Check the API key in settings.");
        let AiError::Failed(message) = http_error(500, "", "Gemini") else { panic!() };
        assert_eq!(message, "Gemini returned 500.");
        assert_eq!(error_detail(r#"{"error":"nope"}"#), "nope");
        assert_eq!(error_detail(r#"{"message":"m"}"#), "m");
    }
}
