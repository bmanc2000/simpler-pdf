//! Files handed to the renderer, and the byte "staging" store.
//!
//! PDF bytes never travel inside JSON events: the backend stages them under a
//! numeric id and sends the id; the renderer then fetches the raw bytes with
//! `take_staged` (an ArrayBuffer, no base64). Each staged entry is taken once.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Default)]
pub struct Staging {
    next: AtomicU64,
    items: Mutex<HashMap<u64, Vec<u8>>>,
    /// Files the app read or the user saved to: the only ones Save may overwrite.
    known: Mutex<std::collections::HashSet<PathBuf>>,
}

impl Staging {
    pub fn stage(&self, bytes: Vec<u8>) -> u64 {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.items.lock().unwrap().insert(id, bytes);
        id
    }

    pub fn take(&self, id: u64) -> Option<Vec<u8>> {
        self.items.lock().unwrap().remove(&id)
    }

    /// Notes that the app read or wrote `path`, so Save may overwrite it.
    pub fn remember(&self, path: &Path) {
        self.known.lock().unwrap().insert(path.to_path_buf());
    }

    /// Whether the app opened or saved `path`.
    pub fn knows(&self, path: &Path) -> bool {
        self.known.lock().unwrap().contains(path)
    }

    /// Whether Save may overwrite `path`: a file the app opened or saved, and still as it
    /// was when this copy of the document was opened or last saved (`expected`, from
    /// FileStamp::token). Each open document carries its own token, so one window can't
    /// overwrite what another saved meanwhile, and changes by other apps are noticed too.
    pub fn check_can_save(&self, path: &Path, expected: Option<&str>) -> Result<(), String> {
        if !self.known.lock().unwrap().contains(path) {
            return Err("Simpler PDF can only save over files it opened. Use Save As.".into());
        }
        let current = FileStamp::of(path).map(|s| s.token());
        if current.is_some() && current.as_deref() != expected {
            return Err(format!(
                "{} was changed on disk (in another window or app) since it was opened here. Use Save As to keep both versions.",
                path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()
            ));
        }
        Ok(())
    }
}

/// A file's size and modification time.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct FileStamp {
    len: u64,
    modified: Option<std::time::SystemTime>,
}

impl FileStamp {
    pub fn of(path: &Path) -> Option<Self> {
        let meta = std::fs::metadata(path).ok()?;
        Some(Self { len: meta.len(), modified: meta.modified().ok() })
    }

    /// An opaque string the renderer keeps with the document and hands back to save.
    pub fn token(&self) -> String {
        let nanos = self.modified.and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
        format!("{}:{nanos}", self.len)
    }
}

/** A file for the renderer: its bytes wait in Staging under `stage_id`. */
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedFile {
    pub stage_id: u64,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// The file's FileStamp token when it was read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stamp: Option<String>,
}

pub fn read_and_stage(staging: &Staging, path: &Path) -> std::io::Result<StagedFile> {
    let bytes = std::fs::read(path)?;
    let stamp = FileStamp::of(path).map(|s| s.token());
    staging.remember(path);
    Ok(StagedFile {
        stage_id: staging.stage(bytes),
        name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "document.pdf".into()),
        path: Some(path.to_string_lossy().into_owned()),
        stamp,
    })
}

/// Files passed on the command line: by the OS file association ("Open with"), a
/// file manager or a terminal. Linux launchers may pass file:// URIs. `args`
/// excludes the executable itself.
pub fn pdf_paths_from_args<I: IntoIterator<Item = String>>(args: I, cwd: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        let candidate = match file_url_to_path(&arg) {
            Some(p) => p,
            None if arg.contains("://") => continue,
            None => PathBuf::from(&arg),
        };
        let full = normalize(&if candidate.is_absolute() { candidate } else { cwd.join(candidate) });
        if full.is_file() {
            paths.push(full);
        }
    }
    paths
}

/// Resolves "." and ".." and unifies separators without touching the disk (like
/// Node's path.resolve), so differently spelled paths to one file (e.g.
/// "docs\a.pdf" and "C:/x/docs/./a.pdf") become one tab, not two.
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// The app's data folder. SIMPLER_PDF_DATA_DIR overrides it (settings and web
/// storage), so the end-to-end tests never read or change the user's.
pub fn data_dir_override() -> Option<PathBuf> {
    std::env::var_os("SIMPLER_PDF_DATA_DIR").filter(|dir| !dir.is_empty()).map(PathBuf::from)
}

fn file_url_to_path(arg: &str) -> Option<PathBuf> {
    let rest = arg.strip_prefix("file://").or_else(|| arg.strip_prefix("FILE://"))?;
    let decoded = percent_encoding::percent_decode_str(rest).decode_utf8().ok()?.into_owned();
    // file:///C:/x on Windows, file:///home/x elsewhere; ignore a "localhost" host.
    let decoded = decoded.strip_prefix("localhost").unwrap_or(&decoded).to_string();
    if cfg!(windows) {
        Some(PathBuf::from(decoded.trim_start_matches('/').replace('/', "\\")))
    } else {
        Some(PathBuf::from(decoded))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staging_hands_each_entry_out_once() {
        let staging = Staging::default();
        let id = staging.stage(vec![1, 2, 3]);
        assert_eq!(staging.take(id), Some(vec![1, 2, 3]));
        assert_eq!(staging.take(id), None);
    }

    #[test]
    fn save_only_overwrites_known_unchanged_files() {
        let dir = std::env::temp_dir().join(format!("simpler-pdf-known-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.pdf");
        std::fs::write(&file, b"%PDF-1").unwrap();
        let staging = Staging::default();
        let token = || FileStamp::of(&file).map(|s| s.token());
        assert!(staging.check_can_save(&file, token().as_deref()).unwrap_err().contains("Save As"), "not opened by the app");
        // Two windows open the same file.
        let first = read_and_stage(&staging, &file).unwrap().stamp;
        let second = read_and_stage(&staging, &file).unwrap().stamp;
        assert_eq!(staging.check_can_save(&file, first.as_deref()), Ok(()));
        // The first saves; the second's copy is now out of date.
        std::fs::write(&file, b"%PDF-1 saved by the first window").unwrap();
        let after_save = token();
        assert!(staging.check_can_save(&file, second.as_deref()).unwrap_err().contains("changed on disk"));
        assert_eq!(staging.check_can_save(&file, after_save.as_deref()), Ok(()));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn args_keep_existing_files_only() {
        let dir = std::env::temp_dir().join(format!("simpler-pdf-args-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a b.pdf");
        std::fs::write(&file, b"%PDF").unwrap();
        let url = if cfg!(windows) {
            format!("file:///{}", file.to_string_lossy().replace('\\', "/").replace(' ', "%20"))
        } else {
            format!("file://{}", file.to_string_lossy().replace(' ', "%20"))
        };
        let found = pdf_paths_from_args(
            vec!["--flag".into(), "a b.pdf".into(), "missing.pdf".into(), url, "https://x/y.pdf".into()],
            &dir,
        );
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|p| p.ends_with("a b.pdf")));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn several_paths_in_one_launch_keep_their_order() {
        let dir = std::env::temp_dir().join(format!("simpler-pdf-many-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let names = ["c.pdf", "a b.pdf", "b.pdf"];
        for name in names {
            std::fs::write(dir.join(name), b"%PDF").unwrap();
        }
        // As a forwarded launch passes them: the executable is skipped by the caller, the
        // rest may mix absolute and relative paths.
        let args = vec![dir.join("c.pdf").to_string_lossy().into_owned(), "a b.pdf".into(), "b.pdf".into()];
        let found = pdf_paths_from_args(args, &dir);
        assert_eq!(found, names.iter().map(|n| dir.join(n)).collect::<Vec<_>>());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn differently_spelled_paths_to_one_file_are_equal() {
        let dir = std::env::temp_dir().join(format!("simpler-pdf-spelling-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.pdf"), b"%PDF").unwrap();
        let absolute = dir.join("a.pdf").to_string_lossy().into_owned();
        let mut args = vec!["a.pdf".to_string(), "./a.pdf".into(), "sub/../a.pdf".into(), absolute.clone()];
        if cfg!(windows) {
            args.push(absolute.replace('\\', "/"));
        }
        let found = pdf_paths_from_args(args.clone(), &dir);
        assert_eq!(found.len(), args.len());
        assert!(found.iter().all(|p| p == &dir.join("a.pdf")), "{found:?}");
        std::fs::remove_dir_all(&dir).ok();
    }
}
