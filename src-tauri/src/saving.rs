//! Saving documents: adding comments to a PDF's bytes and writing files.
//!
//! The renderer can only write to files the app itself opened, or ones the user
//! picked in a save dialog (see Staging::remember).

use crate::annotate::{self, Edit};
use crate::files::Staging;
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
}

/// Raw body: the file's new contents. Overwrites a file the app opened or saved before.
#[tauri::command]
pub async fn save_pdf(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let (meta, bytes): (SaveMeta, Vec<u8>) = raw_request(&request)?;
    let path = PathBuf::from(meta.path);
    if !app.state::<Staging>().is_known(&path) {
        return Err("Simpler PDF can only save over files it opened. Use Save As.".into());
    }
    tauri::async_runtime::spawn_blocking(move || write_atomically(&path, &bytes)).await.map_err(|e| e.to_string())?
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
    }
    let target = path.clone();
    tauri::async_runtime::spawn_blocking(move || write_atomically(&target, &bytes)).await.map_err(|e| e.to_string())??;
    app.state::<Staging>().remember(&path);
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| meta.name.clone());
    Ok(Some(SavedFile { name, path: path.to_string_lossy().into_owned() }))
}

/// Writes next to the target and renames over it, so a failed save never leaves half a file.
fn write_atomically(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let name = path.file_name().ok_or("Not a file name")?.to_string_lossy();
    let temp = path.with_file_name(format!(".{name}.{}.tmp", std::process::id()));
    let result = (|| {
        let mut out = std::fs::File::create(&temp)?;
        std::io::Write::write_all(&mut out, bytes)?;
        out.sync_all()?;
        drop(out);
        if let Ok(old) = std::fs::metadata(path) {
            std::fs::set_permissions(&temp, old.permissions())?;
        }
        std::fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result.map_err(|e| format!("Couldn't save {}: {e}", path.display()))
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
        std::fs::remove_dir_all(&dir).ok();
    }
}
