//! Saving documents: adding comments to a PDF's bytes and writing files.
//!
//! The renderer can only write to files the app itself opened, or ones the user
//! picked in a save dialog (see Staging::remember).

use crate::annotate::{self, Edit};
use crate::files::{FileStamp, Staging};
use crate::windows::raw_request;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::ipc::{Request, Response};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;

#[derive(Deserialize)]
struct AnnotateMeta {
    edits: Vec<Edit>,
}

/// Raw body: the PDF. Returns the PDF with the edits appended as an incremental update.
#[tauri::command]
pub async fn annotate_pdf(request: Request<'_>) -> Result<Response, String> {
    let (meta, bytes): (AnnotateMeta, Vec<u8>) = raw_request(&request)?;
    let updated = tauri::async_runtime::spawn_blocking(move || annotate::apply(&bytes, &meta.edits)).await.map_err(|e| e.to_string())??;
    Ok(Response::new(updated))
}

#[derive(Deserialize)]
struct SaveMeta {
    path: String,
    /// The FileStamp token of the file as this document last saw it.
    #[serde(default)]
    stamp: Option<String>,
}

/// Raw body: the file's new contents. Overwrites a file the app opened or saved before,
/// if nothing else changed it since. Returns the file's new stamp token.
#[tauri::command]
pub async fn save_pdf(app: AppHandle, request: Request<'_>) -> Result<Option<String>, String> {
    let (meta, bytes): (SaveMeta, Vec<u8>) = raw_request(&request)?;
    let path = PathBuf::from(meta.path);
    app.state::<Staging>().check_can_save(&path, meta.stamp.as_deref())?;
    let target = path.clone();
    tauri::async_runtime::spawn_blocking(move || write_atomically(&target, &bytes)).await.map_err(|e| e.to_string())??;
    Ok(FileStamp::of(&path).map(|s| s.token()))
}

#[derive(Deserialize)]
struct SaveAsMeta {
    name: String,
    #[serde(default)]
    path: Option<String>,
}

#[derive(Serialize)]
pub struct SavedFile {
    name: String,
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    stamp: Option<String>,
}

/// Raw body: the file's contents. Asks where to save it; null if the user cancels.
#[tauri::command]
pub async fn save_pdf_as(app: AppHandle, window: WebviewWindow, request: Request<'_>) -> Result<Option<SavedFile>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (meta, bytes): (SaveAsMeta, Vec<u8>) = raw_request(&request)?;
    let mut dialog = app.dialog().file().set_parent(&window).add_filter("PDF Documents", &["pdf"]).set_file_name(&meta.name);
    if let Some(dir) = meta.path.as_deref().map(Path::new).and_then(Path::parent) {
        dialog = dialog.set_directory(dir);
    }
    let (tx, rx) = oneshot::channel();
    dialog.save_file(move |file| {
        let _ = tx.send(file);
    });
    let Some(file) = rx.await.map_err(|e| e.to_string())? else { return Ok(None) };
    let mut path = file.into_path().map_err(|e| e.to_string())?;
    if path.extension().is_none() {
        path.set_extension("pdf");
        // The dialog only asked about overwriting the name without ".pdf".
        if path.exists() {
            return Err(format!("{} already exists. Choose another name, or include .pdf to replace it.", path.display()));
        }
    }
    let target = path.clone();
    tauri::async_runtime::spawn_blocking(move || write_atomically(&target, &bytes)).await.map_err(|e| e.to_string())??;
    app.state::<Staging>().remember(&path);
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| meta.name.clone());
    let stamp = FileStamp::of(&path).map(|s| s.token());
    Ok(Some(SavedFile { name, path: path.to_string_lossy().into_owned(), stamp }))
}

/// Writes next to the target and renames over it, so a failed save never leaves half a file.
/// A symbolic link is followed, so the file it points to is the one replaced.
fn write_atomically(shown: &Path, bytes: &[u8]) -> Result<(), String> {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let real = std::fs::canonicalize(shown).unwrap_or_else(|_| shown.to_path_buf());
    let path = real.as_path();
    if std::fs::metadata(path).is_ok_and(|m| m.permissions().readonly()) {
        return Err(format!("{} is read-only. Use Save As.", shown.display()));
    }
    let name = path.file_name().ok_or("Not a file name")?.to_string_lossy();
    let unique = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temp = path.with_file_name(format!(".{name}.{}-{unique}.tmp", std::process::id()));
    let result = (|| {
        let mut out = std::fs::File::create(&temp)?;
        std::io::Write::write_all(&mut out, bytes)?;
        out.sync_all()?;
        drop(out);
        // Keep the mode bits (Unix); Windows only has the read-only flag, checked above.
        #[cfg(unix)]
        if let Ok(old) = std::fs::metadata(path) {
            std::fs::set_permissions(&temp, old.permissions())?;
        }
        std::fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result.map_err(|e| format!("Couldn't save {}: {e}", shown.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_writes_replace_the_file() {
        let dir = std::env::temp_dir().join(format!("simpler-pdf-save-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.pdf");
        std::fs::write(&file, b"old").unwrap();
        write_atomically(&file, b"new contents").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"new contents");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no temporary file left behind");
        assert!(write_atomically(&dir.join("missing-dir").join("b.pdf"), b"x").is_err());
        let locked = dir.join("locked.pdf");
        std::fs::write(&locked, b"old").unwrap();
        let mut permissions = std::fs::metadata(&locked).unwrap().permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&locked, permissions.clone()).unwrap();
        assert!(write_atomically(&locked, b"new").unwrap_err().contains("read-only"));
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        std::fs::set_permissions(&locked, permissions).unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }
}
