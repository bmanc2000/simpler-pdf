//! The instructions and conversation every provider sends.

use super::types::{ChatDocument, ChatRequest, ChatTurn};

/// The instructions every provider gets. They depend only on the document, so
/// they stay byte-identical across a conversation (which keeps prompt caches warm).
pub fn system_prompt(document: &ChatDocument) -> String {
    let pages = if document.page_count == 1 { "1 page".to_string() } else { format!("{} pages", document.page_count) };
    let form = if document.is_text() {
        "Its extracted text is included below, with a marker at the start of each page."
    } else {
        "The PDF itself is attached."
    };
    [
        format!(
            "You are the assistant built into Simpler PDF, a PDF reader. The user has opened \"{}\" ({pages}) and is asking about it. {form}",
            document.name
        ),
        "Answer from the document. When you rely on a specific part, say which page it's on, like (p. 4). If the document doesn't answer the question, say so plainly, then answer from general knowledge only if that still helps, and say that you did.".into(),
        "Be concise. Use short paragraphs, and Markdown lists or tables only when they make the answer clearer.".into(),
    ]
    .join("\n\n")
}

/// The document's extracted text, fenced so the model can tell it from the instructions.
pub fn document_text_block(text: &str) -> String {
    format!("<document>\n{text}\n</document>")
}

/// Earlier turns plus the new question, as alternating user/assistant turns that start with the user.
pub fn conversation(request: &ChatRequest) -> Vec<ChatTurn> {
    let mut turns: Vec<ChatTurn> = Vec::new();
    for turn in &request.history {
        if turn.text.trim().is_empty() {
            continue;
        }
        match turns.last_mut() {
            Some(last) if last.role == turn.role => {
                last.text.push_str("\n\n");
                last.text.push_str(&turn.text);
            }
            Some(_) => turns.push(turn.clone()),
            None if turn.role == "user" => turns.push(turn.clone()),
            None => {}
        }
    }
    // The new question must follow an answer; a dangling question (no answer) is merged into it.
    match turns.last_mut() {
        Some(last) if last.role == "user" => {
            last.text.push_str("\n\n");
            last.text.push_str(&request.question);
        }
        _ => turns.push(ChatTurn { role: "user".into(), text: request.question.clone() }),
    }
    turns
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::types::tests::request;

    fn turn(role: &str, text: &str) -> ChatTurn {
        ChatTurn { role: role.into(), text: text.into() }
    }

    #[test]
    fn puts_the_new_question_after_earlier_turns() {
        let mut r = request();
        r.history = vec![turn("user", "Q1"), turn("assistant", "A1")];
        r.question = "Q2".into();
        assert_eq!(conversation(&r), vec![turn("user", "Q1"), turn("assistant", "A1"), turn("user", "Q2")]);
    }

    #[test]
    fn keeps_turns_alternating_and_starting_with_a_question() {
        let mut r = request();
        r.history = vec![turn("assistant", "stray"), turn("user", "Q1"), turn("user", "Q1b")];
        r.question = "Q2".into();
        assert_eq!(conversation(&r), vec![turn("user", "Q1\n\nQ1b\n\nQ2")]);
    }

    #[test]
    fn names_the_document_in_the_system_prompt() {
        let prompt = system_prompt(&request().document);
        assert!(prompt.contains("\"bill.pdf\" (3 pages)"));
        assert!(prompt.contains("The PDF itself is attached."));
    }
}
