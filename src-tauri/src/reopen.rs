//! What to open again after an update restarted the app: the files that were open in its
//! windows, not the ones it was once started with.
//!
//! Just before installing, their paths go into a file in the app's data folder; the next
//! start takes them from there, once. Only paths: no contents, passwords or positions.

use crate::launch::LaunchQueue;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

/// The restart after an update passes this, so that the files the app was originally
/// started with (the Windows installer passes those too) aren't taken for a new request.
pub const AFTER_UPDATE_ARG: &str = "--after-update";

const FILE_NAME: &str = "reopen-after-update.json";
/// An older record belongs to an update that never restarted the app.
const MAX_AGE: Duration = Duration::from_secs(60 * 60);

#[derive(Serialize, Deserialize)]
struct Record {
    /// Seconds since 1970.
    created: u64,
    paths: Vec<PathBuf>,
}

/// While the installer runs: the files open in the windows.
#[derive(Default)]
pub struct Reopen(Mutex<Option<Vec<PathBuf>>>);

fn write(file: &Path, paths: Vec<PathBuf>, now: SystemTime) -> std::io::Result<()> {
    use std::io::Write;
    let created = now.duration_since(UNIX_EPOCH).map_or(0, |age| age.as_secs());
    let json = serde_json::to_vec(&Record { created, paths })?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let temp = file.with_extension("tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&temp)?.write_all(&json)?;
    std::fs::rename(&temp, file)
}

/// Reads the record and deletes it, before anything in it is opened: a file that makes
/// the app crash mustn't do so at every start. None if there is no usable record.
fn take(file: &Path, now: SystemTime) -> Option<Vec<PathBuf>> {
    let json = std::fs::read(file).ok()?;
    if let Err(error) = std::fs::remove_file(file) {
        log::warn!("not reopening files, since {} can't be deleted: {error}", file.display());
        return None;
    }
    let record: Record = serde_json::from_slice(&json).inspect_err(|error| log::warn!("ignoring {}: {error}", file.display())).ok()?;
    let age = now.duration_since(UNIX_EPOCH + Duration::from_secs(record.created.min(u32::MAX.into()))).ok()?;
    (age <= MAX_AGE).then(|| record.paths.into_iter().filter(|path| path.is_absolute()).collect())
}

/// The files to open at startup: `reopened` if this start follows an update (those that
/// still exist), then `requested`, what the command line asks for.
fn startup_paths(reopened: Option<Vec<PathBuf>>, requested: Vec<PathBuf>, after_update: bool) -> Vec<PathBuf> {
    let Some(reopened) = reopened else { return requested };
    // Someone may open a file before the installer restarts the app: they get theirs as well.
    let requested = if after_update { Vec::new() } else { requested };
    let mut paths: Vec<PathBuf> = Vec::new();
    for path in reopened.into_iter().filter(|path| path.is_file()).chain(requested) {
        if !paths.contains(&path) {
            paths.push(path);
        }
    }
    paths
}

fn record_file(app: &AppHandle) -> Option<PathBuf> {
    let dir = crate::files::data_dir_override().or_else(|| app.path().app_data_dir().ok())?;
    Some(dir.join(FILE_NAME))
}

/// Called once per start, with the files on the command line. Looks at the disk (a network
/// drive can take a while), so not on the main thread.
pub fn at_startup(app: &AppHandle, requested: Vec<PathBuf>) -> Vec<PathBuf> {
    let reopened = record_file(app).and_then(|file| take(&file, SystemTime::now()));
    startup_paths(reopened, requested, std::env::args().any(|arg| arg == AFTER_UPDATE_ARG))
}

/// The installer is about to run: records `open`, and from now on also every file that
/// another launch hands over (see `file_arrived`).
pub fn record(app: &AppHandle, open: Vec<PathBuf>) {
    *app.state::<Reopen>().0.lock().unwrap() = Some(open);
    file_arrived(app);
}

/// Another launch's files are in the launch queue, which waits while an update is being
/// installed: if that ends the app, the next start opens them.
pub fn file_arrived(app: &AppHandle) {
    let state = app.state::<Reopen>();
    let open = state.0.lock().unwrap();
    let Some(open) = open.as_ref() else { return };
    let paths = open.iter().cloned().chain(app.state::<LaunchQueue>().waiting()).collect();
    let written = record_file(app).ok_or_else(|| std::io::Error::other("no data folder")).and_then(|file| write(&file, paths, SystemTime::now()));
    if let Err(error) = written {
        log::warn!("the open files won't be reopened after the update: {error}");
    }
}

/// Nothing was installed; the app carries on.
pub fn discard(app: &AppHandle) {
    let state = app.state::<Reopen>();
    let mut open = state.0.lock().unwrap();
    if open.take().is_some()
        && let Some(file) = record_file(app)
    {
        let _ = std::fs::remove_file(file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of its own per test, removed afterwards.
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("simpler-pdf-reopen-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Folder(dir)
        }

        fn pdf(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            std::fs::write(&path, b"%PDF").unwrap();
            path
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    #[test]
    fn a_record_is_used_once() {
        let folder = Folder::new("once");
        // The data folder may not exist yet.
        let file = folder.0.join("data").join(FILE_NAME);
        let paths = vec![folder.pdf("b.pdf"), folder.pdf("a ü.pdf")];
        let now = SystemTime::now();
        assert_eq!(take(&file, now), None);
        write(&file, vec![folder.pdf("old.pdf")], now).unwrap();
        write(&file, paths.clone(), now).unwrap();
        assert_eq!(take(&file, now), Some(paths));
        assert!(!file.exists());
        assert_eq!(take(&file, now), None);
    }

    #[test]
    fn stale_and_malformed_records_are_deleted_and_ignored() {
        let folder = Folder::new("stale");
        let file = folder.0.join(FILE_NAME);
        let now = SystemTime::now();
        for created in [now - MAX_AGE - Duration::from_secs(60), now + Duration::from_secs(600)] {
            write(&file, vec![folder.pdf("a.pdf")], created).unwrap();
            assert_eq!(take(&file, now), None);
            assert!(!file.exists());
        }
        for json in ["", "{", "[]", r#"{"created":18446744073709551615,"paths":[]}"#, r#"{"created":1,"paths":"a.pdf"}"#] {
            std::fs::write(&file, json).unwrap();
            assert_eq!(take(&file, now), None, "{json}");
            assert!(!file.exists());
        }
        write(&file, vec!["relative.pdf".into()], now).unwrap();
        assert_eq!(take(&file, now), Some(vec![]));
    }

    #[test]
    fn the_restart_opens_what_was_open_instead_of_the_original_files() {
        let folder = Folder::new("restart");
        let (open, saved_as, original) = (folder.pdf("open.pdf"), folder.pdf("saved-as.pdf"), folder.pdf("original.pdf"));
        let gone = folder.0.join("gone.pdf");
        let reopened = Some(vec![open.clone(), gone, saved_as.clone(), open.clone()]);
        assert_eq!(startup_paths(reopened, vec![original.clone()], true), vec![open, saved_as]);
        // Everything was closed: nothing comes back.
        assert!(startup_paths(Some(vec![]), vec![original.clone()], true).is_empty());
        // Without a record, what it was started with is still better than nothing.
        assert_eq!(startup_paths(None, vec![original.clone()], true), vec![original]);
    }

    #[test]
    fn a_users_own_launch_keeps_its_files() {
        let folder = Folder::new("user");
        let (a, b) = (folder.pdf("a.pdf"), folder.pdf("b.pdf"));
        assert_eq!(startup_paths(Some(vec![a.clone()]), vec![a.clone(), b.clone()], false), vec![a.clone(), b]);
        assert_eq!(startup_paths(None, vec![a.clone()], false), vec![a]);
    }
}
