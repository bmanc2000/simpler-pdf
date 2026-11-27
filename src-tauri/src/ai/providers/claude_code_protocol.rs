//! The parts of the Claude Code integration that don't touch the OS: the
//! command-line arguments, the prompt, and reading `--output-format stream-json`.

use crate::ai::types::{AiError, AiResult, ProviderEvent, delta};
use serde_json::Value;

/// Tools Claude Code may never use from here: the panel only asks it to read the document.
pub const DENIED_TOOLS: &str = "Bash,PowerShell,Edit,Write,NotebookEdit,WebFetch,WebSearch";

fn is_session_id(id: &str) -> bool {
    let groups: Vec<&str> = id.split('-').collect();
    groups.len() == 5
        && groups.iter().zip([8, 4, 4, 4, 12]).all(|(g, len)| g.len() == len && g.chars().all(|c| c.is_ascii_hexdigit()))
}

fn is_model_name(model: &str) -> bool {
    !model.is_empty() && model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '[' | ']' | '-'))
}

/// Arguments for `claude`. Everything here is a fixed token or a validated id (the
/// question goes in on stdin), so it's safe even when Windows runs an npm claude.cmd
/// through cmd.exe.
pub fn args(model: &str, resume: Option<&str>) -> AiResult<Vec<String>> {
    // --tools limits the built-in tools to Read, and --strict-mcp-config (with no --mcp-config)
    // loads none of the user's MCP servers: a deny list alone misses tools it doesn't name, and
    // a hostile PDF could otherwise prompt Claude Code into using them.
    let mut args: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--tools",
        "Read",
        "--strict-mcp-config",
        "--allowedTools",
        "Read",
        "--disallowedTools",
        DENIED_TOOLS,
    ]
    .map(String::from)
    .to_vec();
    if !model.is_empty() {
        if !is_model_name(model) {
            return Err(AiError::Failed(format!("\"{model}\" isn't a valid Claude Code model name.")));
        }
        args.extend(["--model".into(), model.into()]);
    }
    if let Some(session) = resume {
        if !is_session_id(session) {
            return Err("Invalid Claude Code session id.".into());
        }
        args.extend(["--resume".into(), session.into()]);
    }
    Ok(args)
}

/// The first message of a conversation; follow-ups (resumed sessions) send just the question.
pub fn first_prompt(file_name: &str, document_name: &str, page_count: u64, is_text: bool, question: &str) -> String {
    let what = if is_text { format!("the text of \"{document_name}\"") } else { format!("\"{document_name}\"") };
    let pages = if page_count == 1 { "1 page".to_string() } else { format!("{page_count} pages") };
    [
        format!("I'm reading a PDF in Simpler PDF, a PDF reader. {file_name} in the current folder is {what} ({pages}). Read it with the Read tool, reading long documents a section at a time, then answer my question about it."),
        "Only read that file: don't run commands, change files or browse. Answer from the document and say which page you're drawing on, like (p. 4). If the document doesn't answer the question, say so. Reply with just the answer, in concise Markdown.".into(),
        format!("My question: {question}"),
    ]
    .join("\n\n")
}

#[derive(Clone, Debug, PartialEq)]
pub struct StreamResult {
    pub ok: bool,
    pub text: String,
}

/// Reads Claude Code's stream-json output one line at a time.
#[derive(Default)]
pub struct Stream {
    pub session_id: Option<String>,
    pub result: Option<StreamResult>,
    /// Whether text of the current assistant message has been shown.
    has_text: bool,
}

impl Stream {
    pub fn feed(&mut self, line: &str) -> Vec<ProviderEvent> {
        if line.trim().is_empty() {
            return vec![];
        }
        let Ok(message) = serde_json::from_str::<Value>(line) else { return vec![] };
        if self.session_id.is_none()
            && let Some(id) = message["session_id"].as_str().filter(|s| !s.is_empty())
        {
            self.session_id = Some(id.to_string());
        }
        if message["type"] == "result" {
            let ok = message["is_error"] != true && message["subtype"] == "success";
            let text = message["result"]
                .as_str()
                .map(str::to_string)
                .or_else(|| message["errors"].as_array().map(|e| e.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n")))
                .or_else(|| message["subtype"].as_str().map(str::to_string))
                .unwrap_or_default();
            self.result = Some(StreamResult { ok, text });
            return vec![];
        }
        if message["type"] != "stream_event" {
            return vec![];
        }
        let event = &message["event"];
        if event["type"] == "content_block_start" && event["content_block"]["type"] == "tool_use" {
            // Claude often thinks aloud before reading more; that isn't the answer.
            let mut events = if std::mem::take(&mut self.has_text) { vec![ProviderEvent::Reset] } else { vec![] };
            let text = if event["content_block"]["name"] == "Read" { "Reading the document…" } else { "Working…" };
            events.push(ProviderEvent::Status { text: text.into() });
            return events;
        }
        if event["type"] == "content_block_delta"
            && event["delta"]["type"] == "text_delta"
            && let Some(text) = event["delta"]["text"].as_str().filter(|t| !t.is_empty())
        {
            self.has_text = true;
            return vec![delta(text)];
        }
        vec![]
    }
}

/// Puts Claude Code's own error text into words that say what to do.
pub fn error_message(detail: &str) -> String {
    let text = detail.trim();
    let lower = text.to_lowercase();
    let signed_out = ["not logged in", "/login", "invalid api key", "authentication", "oauth", "unauthorized", "unauthorised", "credit balance"]
        .iter()
        .any(|w| lower.contains(w));
    if signed_out {
        let details: String = text.chars().take(200).collect();
        let details = if details.is_empty() { "no details".to_string() } else { details };
        return format!("Claude Code isn't signed in or can't use its account ({details}). Open a terminal, run claude, sign in, then ask again.");
    }
    if text.is_empty() {
        return "Claude Code couldn't answer.".into();
    }
    format!("Claude Code couldn't answer: {}", text.chars().take(500).collect::<String>())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn after<'a>(args: &'a [String], flag: &str) -> &'a str {
        &args[args.iter().position(|a| a == flag).unwrap() + 1]
    }

    #[test]
    fn runs_headless_read_only_with_streamed_json() {
        let args = args("", None).unwrap();
        assert_eq!(args[..5], ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"]);
        assert_eq!(after(&args, "--allowedTools"), "Read");
        assert!(after(&args, "--disallowedTools").contains("Bash"));
        assert!(after(&args, "--disallowedTools").contains("PowerShell"));
        // Only the Read tool exists, and none of the user's MCP servers load.
        assert_eq!(after(&args, "--tools"), "Read");
        assert!(args.contains(&"--strict-mcp-config".into()));
        assert!(!args.contains(&"--mcp-config".into()));
        assert!(!args.contains(&"--model".into()));
    }

    #[test]
    fn passes_a_model_and_resumes_a_session_and_rejects_odd_values() {
        let session = "0b3f1f9e-2a7c-4d7e-9a77-1f2e3d4c5b6a";
        let args = args("opus", Some(session)).unwrap();
        assert_eq!(after(&args, "--model"), "opus");
        assert_eq!(after(&args, "--resume"), session);
        assert!(super::args("claude-opus-5-5[1m]", None).is_ok());
        assert!(super::args("opus; rm -rf /", None).is_err());
        assert!(super::args("opus & calc", None).is_err());
        assert!(super::args("", Some("not-a-session")).is_err());
    }

    #[test]
    fn names_the_file_and_the_question_in_the_first_prompt() {
        let prompt = first_prompt("document.pdf", "Paper.pdf", 12, false, "What did they find?");
        assert!(prompt.contains("document.pdf") && prompt.contains("Paper.pdf") && prompt.contains("What did they find?"));
        assert!(prompt.contains("(12 pages)"));
    }

    #[test]
    fn streams_the_answer_drops_thinking_aloud_before_reads_and_keeps_the_session_id() {
        let mut stream = Stream::default();
        let lines = [
            json!({"type": "system", "subtype": "init", "session_id": "s-1"}).to_string(),
            json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Let me read it."}}}).to_string(),
            json!({"type": "stream_event", "event": {"type": "content_block_start", "content_block": {"type": "tool_use", "name": "Read"}}}).to_string(),
            json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": "PDF pages extracted: 3 page(s)"}]}}).to_string(),
            json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "The total is $40."}}}).to_string(),
            json!({"type": "result", "subtype": "success", "is_error": false, "result": "The total is $40.", "session_id": "s-1"}).to_string(),
            "not json".into(),
            String::new(),
        ];
        let events: Vec<ProviderEvent> = lines.iter().flat_map(|l| stream.feed(l)).collect();
        assert_eq!(
            events,
            vec![delta("Let me read it."), ProviderEvent::Reset, ProviderEvent::Status { text: "Reading the document…".into() }, delta("The total is $40.")]
        );
        assert_eq!(stream.session_id.as_deref(), Some("s-1"));
        assert_eq!(stream.result, Some(StreamResult { ok: true, text: "The total is $40.".into() }));
    }

    #[test]
    fn reports_failures() {
        let mut stream = Stream::default();
        stream.feed(&json!({"type": "result", "subtype": "error_during_execution", "is_error": true, "errors": ["boom"]}).to_string());
        assert_eq!(stream.result, Some(StreamResult { ok: false, text: "boom".into() }));
    }

    #[test]
    fn tells_people_to_sign_in_when_claude_code_isnt() {
        assert!(error_message("Invalid API key · Please run /login").contains("run claude, sign in"));
        assert_eq!(error_message("something else"), "Claude Code couldn't answer: something else");
    }
}
