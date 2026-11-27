//! Answers through the Claude Code CLI installed on this computer, with whatever
//! account it's signed in to: no API key in the app. Each question runs `claude -p`
//! in the background with the document in a private folder under the app's data;
//! follow-ups resume the same Claude Code session, so it remembers the document.

use super::Ctx;
use super::claude_code_protocol::{Stream, StreamResult, args, error_message, first_prompt};
use crate::ai::types::{AiError, AiResult, ProviderEvent};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Serialize)]
pub struct ClaudeCodeStatus {
    pub found: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn env(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Folders Claude Code's installers use, which a GUI app's PATH often lacks (notably on macOS).
fn extra_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = env(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        dirs.extend([home.join(".local").join("bin"), home.join(".claude").join("local"), home.join(".npm-global").join("bin")]);
    }
    if cfg!(windows) {
        dirs.extend(env("APPDATA").map(|d| d.join("npm")));
        dirs.extend(env("LOCALAPPDATA").map(|d| d.join("Programs").join("claude")));
    } else {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    }
    dirs
}

/// Finds the `claude` executable: the configured path, else PATH and the installers' usual folders.
pub fn find_claude(configured: &str) -> Option<PathBuf> {
    if !configured.is_empty() {
        let path = PathBuf::from(configured);
        return path.is_file().then_some(path);
    }
    let names: &[&str] = if cfg!(windows) { &["claude.exe", "claude.cmd", "claude.bat"] } else { &["claude"] };
    let path_dirs = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default();
    find_in(&[path_dirs, extra_dirs()].concat(), names)
}

fn find_in(dirs: &[PathBuf], names: &[&str]) -> Option<PathBuf> {
    dirs.iter().filter(|d| !d.as_os_str().is_empty()).flat_map(|dir| names.iter().map(move |n| dir.join(n))).find(|c| c.is_file())
}

/// A command with no console window. Rust runs an npm claude.cmd through cmd.exe itself,
/// quoting the (already validated) arguments.
fn command(program: &Path) -> tokio::process::Command {
    #[allow(unused_mut)]
    let mut command = tokio::process::Command::new(program);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

pub async fn detect(configured: &str) -> ClaudeCodeStatus {
    let Some(path) = find_claude(configured) else {
        let error = if configured.is_empty() { "Claude Code isn't installed, or isn't on this computer's PATH.".to_string() } else { format!("No file at {configured}.") };
        return ClaudeCodeStatus { found: false, path: None, version: None, error: Some(error) };
    };
    let shown = path.display().to_string();
    let mut version = command(&path);
    version.arg("--version").stdin(Stdio::null()).kill_on_drop(true);
    let failed = |why: String| ClaudeCodeStatus { found: false, path: Some(shown.clone()), version: None, error: Some(format!("Found {shown}, but it didn't run: {why}")) };
    match tokio::time::timeout(Duration::from_secs(15), version.output()).await {
        Err(_) => failed("it didn't answer within 15 seconds".into()),
        Ok(Err(error)) => failed(error.to_string()),
        Ok(Ok(output)) if !output.status.success() => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            failed(format!("{}{}", output.status, if stderr.is_empty() { String::new() } else { format!(": {stderr}") }))
        }
        Ok(Ok(output)) => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            ClaudeCodeStatus { found: true, path: Some(shown.clone()), version: stdout.split_whitespace().next().map(str::to_string), error: None }
        }
    }
}

/// Kills a running claude if its answer is abandoned (cancelled, or the window closed).
/// On Windows that is the whole tree: killing cmd.exe alone would leave claude running.
struct KillOnDrop(Option<u32>);

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        #[cfg(windows)]
        if let Some(pid) = self.0 {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("taskkill")
                .args(["/pid", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
        }
        // Elsewhere tokio's kill_on_drop ends the child.
    }
}

struct RunResult {
    result: StreamResult,
    session_id: Option<String>,
}

pub struct ClaudeCode {
    /// Inside the per-user app-data folder, not the shared system temp folder: on a
    /// multi-user machine anyone can pre-create a folder there and plant files
    /// (CLAUDE.md, .claude/settings.json hooks) that Claude Code would load.
    root: PathBuf,
    /// Claude Code session per document, for follow-up questions.
    sessions: Mutex<HashMap<String, String>>,
}

impl ClaudeCode {
    pub fn new(root: PathBuf) -> Self {
        ClaudeCode { root, sessions: Mutex::new(HashMap::new()) }
    }

    pub fn reset(&self, document_key: &str) {
        self.sessions.lock().unwrap().remove(document_key);
    }

    fn prepare_folder(&self, document_key: &str) -> std::io::Result<PathBuf> {
        let hash = Sha256::digest(document_key.as_bytes());
        let name: String = hash.iter().map(|b| format!("{b:02x}")).collect::<String>()[..24].to_string();
        let dir = self.root.join(name);
        std::fs::create_dir_all(&dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&self.root, std::fs::Permissions::from_mode(0o700))?;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(dir)
    }

    pub async fn send(&self, ctx: &Ctx<'_>) -> AiResult<Option<String>> {
        let settings = &ctx.settings.providers.claude_code;
        let Some(program) = find_claude(&settings.command) else {
            return Err("Claude Code isn't installed on this computer, or the app can't find it. Install it, or set its path in settings.".into());
        };
        let document = &ctx.request.document;
        let dir = self.prepare_folder(&document.key).map_err(|e| AiError::Failed(format!("Couldn't prepare a folder for Claude Code: {e}")))?;
        // Encrypted PDFs go as their text: Claude Code can't open them without the password.
        let is_text = document.is_text();
        let file_name = if is_text { "document.txt" } else { "document.pdf" };
        let contents: &[u8] = if is_text { document.text().as_bytes() } else { &document.pdf };
        if !is_text && contents.is_empty() {
            return Err("The document wasn't sent.".into());
        }
        write_private(&dir.join(file_name), contents).map_err(|e| AiError::Failed(format!("Couldn't save the document for Claude Code: {e}")))?;

        let prompt = |resume: bool| {
            if resume {
                ctx.request.question.clone()
            } else {
                first_prompt(file_name, &document.name, document.page_count, is_text, &ctx.request.question)
            }
        };
        let previous = if ctx.request.history.is_empty() { None } else { self.sessions.lock().unwrap().get(&document.key).cloned() };
        let mut run = self.run(ctx, &program, &dir, &prompt(previous.is_some()), previous.as_deref()).await?;
        if !run.result.ok && previous.is_some() && run.result.text.to_lowercase().contains("session") {
            // Claude Code cleaned up the old session ("No conversation found"): start over with the document.
            self.reset(&document.key);
            (ctx.emit)(ProviderEvent::Reset);
            run = self.run(ctx, &program, &dir, &prompt(false), None).await?;
        }
        if !run.result.ok {
            return Err(AiError::Failed(error_message(&run.result.text)));
        }
        if let Some(id) = run.session_id {
            self.sessions.lock().unwrap().insert(document.key.clone(), id);
        }
        Ok(Some(run.result.text))
    }

    async fn run(&self, ctx: &Ctx<'_>, program: &Path, dir: &Path, prompt: &str, resume: Option<&str>) -> AiResult<RunResult> {
        // Never start claude for a question that's already been cancelled.
        if ctx.cancel.is_cancelled() {
            return Err(AiError::Cancelled);
        }
        let args = args(&ctx.settings.providers.claude_code.model, resume)?;
        let mut child = command(program)
            .args(&args)
            .current_dir(dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| AiError::Failed(format!("Couldn't start Claude Code at {}: {e}", program.display())))?;
        let mut guard = KillOnDrop(child.id());

        let mut stdin = child.stdin.take().expect("piped stdin");
        let prompt = prompt.to_string();
        // The process may exit before reading stdin; its exit code tells the story.
        let write = async move {
            let _ = stdin.write_all(prompt.as_bytes()).await;
            let _ = stdin.shutdown().await;
        };
        let mut stderr = child.stderr.take().expect("piped stderr");
        let read_stderr = async move {
            let mut bytes = Vec::new();
            let _ = stderr.read_to_end(&mut bytes).await;
            let text = String::from_utf8_lossy(&bytes).into_owned();
            let skip = text.chars().count().saturating_sub(4000);
            text.chars().skip(skip).collect::<String>()
        };
        let mut stdout = BufReader::new(child.stdout.take().expect("piped stdout"));
        let mut parser = Stream::default();
        let read_stdout = async {
            let mut line = Vec::new();
            while stdout.read_until(b'\n', &mut line).await.unwrap_or(0) > 0 {
                for event in parser.feed(&String::from_utf8_lossy(&line)) {
                    (ctx.emit)(event);
                }
                line.clear();
            }
        };
        let ((), (), stderr) = tokio::join!(write, read_stdout, read_stderr);
        let status = child.wait().await;
        guard.0 = None;
        if ctx.cancel.is_cancelled() {
            return Err(AiError::Cancelled);
        }
        let session_id = parser.session_id.clone();
        let result = match parser.result.take() {
            Some(result) => result,
            None => {
                let code = status.ok().and_then(|s| s.code()).map_or("unknown".into(), |c| c.to_string());
                let text = if stderr.trim().is_empty() { format!("Claude Code exited with code {code}.") } else { stderr.trim().to_string() };
                StreamResult { ok: false, text }
            }
        };
        Ok(RunResult { result, session_id })
    }
}

fn write_private(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    std::io::Write::write_all(&mut options.open(file)?, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::providers::mock::{Run, with_ctx};
    use crate::ai::settings::tests::temp_dir;
    use crate::ai::types::tests::{request, text_doc};

    #[tokio::test]
    async fn doesnt_start_claude_when_the_question_was_cancelled_before_launch() {
        let dir = temp_dir("cc");
        let provider = ClaudeCode::new(dir.clone());
        let mut run = Run::default();
        // Any existing file passes the lookup; a cancelled question must stop before starting it.
        run.settings.providers.claude_code.command = std::env::current_exe().unwrap().display().to_string();
        let mut r = request();
        r.provider = "claudeCode".into();
        r.document = text_doc();
        let (result, events) = with_ctx(&r, run, async |ctx| {
            ctx.cancel.cancel();
            provider.send(ctx).await
        })
        .await;
        assert_eq!(result, Err(AiError::Cancelled));
        assert!(events.is_empty());
        // The document went into a private per-document folder under the given root.
        let folder = std::fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
        assert_eq!(folder.file_name().unwrap().len(), 24);
        assert_eq!(std::fs::read_to_string(folder.join("document.txt")).unwrap(), "--- Page 1 ---\nHello");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn finds_claude_in_the_given_folders() {
        let dir = temp_dir("find");
        let name = if cfg!(windows) { "claude.cmd" } else { "claude" };
        std::fs::write(dir.join(name), "").unwrap();
        assert_eq!(find_in(&[PathBuf::from("/nope"), dir.clone()], &["claude.exe", name]), Some(dir.join(name)));
        assert_eq!(find_in(&[PathBuf::from("/nope")], &[name]), None);
        assert_eq!(find_claude(&dir.join("missing").display().to_string()), None);
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn reports_a_missing_configured_path() {
        let status = detect("/definitely/not/claude").await;
        assert!(!status.found);
        assert_eq!(status.error.as_deref(), Some("No file at /definitely/not/claude."));
    }
}
