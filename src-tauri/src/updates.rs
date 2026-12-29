//! In-app updates: checking GitHub for a newer release, then downloading, verifying and
//! installing it. tauri-plugin-updater does the checking, the download and the signature
//! verification; the windows only get the commands below, never the plugin's own.
//!
//! Nothing is downloaded or installed until the user asks. Installing ends the process
//! without the windows' usual close events, so before that every open window is asked to
//! prepare: it stops taking input, finishes edits in progress and offers to save unsaved
//! changes. Any window can turn the update down, and then all of them carry on as before.
//! The order is always download, verify, ask, install.

use crate::files::Staging;
use crate::{launch, reopen, windows};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tokio::sync::{Notify, mpsc};

const RELEASES_URL: &str = "https://github.com/bmanc2000/simpler-pdf/releases";
/// A check that takes longer than this has failed.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a window may take to start preparing before the update is called off.
const PREPARE_TIMEOUT: Duration = Duration::from_secs(20);
/// A window that is preparing is asked this often whether it's still there: it may have to
/// wait for a person as long as that takes, but its renderer may also have crashed.
const PING_EVERY: Duration = Duration::from_secs(10);
/// This many unanswered pings in a row mean it has. (Counted rather than timed, so the
/// computer going to sleep doesn't look like it.)
const MAX_MISSED_PINGS: u32 = 6;

/// A newer version, as shown to the user.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current_version: String,
    version: String,
    /// The release's section of CHANGELOG.md. It comes from the network: the renderer shows it as text.
    notes: Option<String>,
    release_url: String,
}

impl UpdateInfo {
    fn of(update: &Update) -> Self {
        UpdateInfo {
            current_version: update.current_version.clone(),
            version: update.version.clone(),
            notes: update.body.clone(),
            release_url: release_url(&update.version),
        }
    }
}

/// How far an update the user started has come; every window shows it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(tag = "phase", rename_all = "camelCase")]
pub enum Progress {
    #[default]
    Idle,
    Downloading {
        downloaded: u64,
        total: Option<u64>,
    },
    /// Windows are being asked to save their changes.
    Preparing,
    /// From here on no window takes input, and no new one opens.
    Installing,
}

#[derive(Serialize)]
pub struct UpdateStatus {
    update: Option<UpdateInfo>,
    progress: Progress,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CheckResult {
    Available {
        update: UpdateInfo,
    },
    #[serde(rename_all = "camelCase")]
    Current {
        current_version: String,
    },
    /// This copy can't update itself; `reason` says why.
    #[serde(rename_all = "camelCase")]
    Unavailable {
        current_version: String,
        reason: String,
    },
}

/// Why nothing was installed, when that isn't an error.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallCanceled {
    /// For the user; None when they canceled it themselves.
    reason: Option<String>,
}

/// What a window answers to "update-prepare".
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PrepareReply {
    /// It got the request; the answer may take as long as the user does. `unsaved`: it will ask them something.
    Started { unsaved: bool },
    /// Answers "update-ping".
    Alive,
    /// `paths`: the files open in its tabs.
    Ready { paths: Vec<PathBuf> },
    Declined { reason: Option<String> },
}

#[derive(Default)]
struct State {
    startup_checked: bool,
    found: Option<Update>,
    progress: Progress,
}

#[derive(Default)]
pub struct Updates {
    state: Mutex<State>,
    cancel: Notify,
    requests: Requests,
}

/// Whether the app is about to exit to install an update.
pub fn installing(app: &AppHandle) -> bool {
    app.state::<Updates>().state.lock().unwrap().progress == Progress::Installing
}

fn set_progress(app: &AppHandle, progress: Progress) {
    app.state::<Updates>().state.lock().unwrap().progress = progress;
    if let Err(error) = app.emit("update-progress", progress) {
        log::warn!("could not send update-progress: {error}");
    }
}

fn release_url(version: &str) -> String {
    format!("{RELEASES_URL}/tag/v{version}")
}

/// Whether `pubkey` is a minisign public key as `tauri signer generate` writes it (base64
/// of a comment line and a key line), rather than the placeholder in tauri.conf.json.
/// As strict as the plugin, which takes no whitespace: with a key it can't read, the app
/// would offer updates and then refuse every one. (scripts/latest-json.mjs checks the same.)
fn is_public_key(pubkey: &str) -> bool {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let Some(text) = STANDARD.decode(pubkey).ok().and_then(|bytes| String::from_utf8(bytes).ok()) else { return false };
    let key = text.lines().nth(1).and_then(|line| STANDARD.decode(line).ok());
    key.is_some_and(|key| key.len() == 42 && key.starts_with(b"Ed"))
}

/// Why this copy can't update itself, if it can't.
fn unavailable_reason(has_key: bool, installed: bool) -> Option<&'static str> {
    if !has_key {
        Some("This version of Simpler PDF can’t update itself. New versions are on the Releases page.")
    } else if !installed {
        Some("This copy of Simpler PDF isn’t installed, so it can’t update itself. New versions are on the Releases page.")
    } else {
        None
    }
}

/// Whether the running program is an installed one that the matching installer replaces:
/// not a development build, and not a copy in target/ or elsewhere.
fn is_installed(bundle: Option<BundleType>, exe: &std::path::Path) -> bool {
    match bundle {
        Some(BundleType::Nsis) => exe.parent().is_some_and(|dir| dir.join("uninstall.exe").is_file()),
        Some(BundleType::Deb) => exe == std::path::Path::new("/usr/bin/simpler-pdf"),
        _ => false,
    }
}

/// Debug builds only (the end-to-end tests): another endpoint and key. With these set,
/// updates go as far as installing, which then fails instead of running anything.
#[cfg(debug_assertions)]
mod test_override {
    pub struct Override {
        pub endpoint: String,
        pub pubkey: String,
    }

    pub fn get() -> Option<Override> {
        let var = |name| std::env::var(name).ok().filter(|value| !value.is_empty());
        Some(Override { endpoint: var("SIMPLER_PDF_TEST_UPDATE_ENDPOINT")?, pubkey: var("SIMPLER_PDF_TEST_UPDATE_PUBKEY")? })
    }
}

/// Fails with the reason when this copy can't update itself.
fn check_available(app: &AppHandle) -> Result<(), &'static str> {
    #[cfg(debug_assertions)]
    if test_override::get().is_some() {
        return Ok(());
    }
    let pubkey = app.config().plugins.0.get("updater").and_then(|config| config["pubkey"].as_str()).unwrap_or_default();
    let installed = tauri::utils::platform::current_exe().is_ok_and(|exe| is_installed(tauri::utils::platform::bundle_type(), &exe));
    unavailable_reason(is_public_key(pubkey), installed).map_or(Ok(()), Err)
}

/// Asks the endpoint for a newer version.
async fn find_update(app: &AppHandle) -> Result<Option<Update>, Error> {
    crate::tls::ensure_provider();
    let builder = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        // The default hook hides every window before starting the installer; if that then
        // failed, the app would be left running with nothing to see.
        .on_before_exit(|| {});
    // Goes after the app's original arguments, which the installer starts the new version with.
    #[cfg(windows)]
    let builder = builder.installer_arg(reopen::AFTER_UPDATE_ARG);
    #[cfg(debug_assertions)]
    if let Some(test) = test_override::get() {
        return builder.endpoints(vec![test.endpoint.parse()?])?.pubkey(test.pubkey).configure_client(client_timeouts).build()?.check().await;
    }
    // Redirects (GitHub's to its file host) included.
    builder.configure_client(|client| client_timeouts(client).https_only(true)).build()?.check().await
}

/// For the check and the download: a stalled download fails rather than hang, a slow one may take its time.
fn client_timeouts(client: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    client.connect_timeout(Duration::from_secs(30)).read_timeout(Duration::from_secs(60))
}

/// Turns a failure into something a person can act on.
fn explain(error: &Error) -> String {
    match error {
        Error::Reqwest(e) if e.is_decode() => "The update information couldn’t be read.".into(),
        Error::Reqwest(e) if e.is_connect() || e.is_timeout() || e.is_request() || e.is_body() => {
            "Couldn’t reach GitHub. Check your internet connection and try again.".into()
        }
        Error::ReleaseNotFound => "The latest release has no update information.".into(),
        Error::Serialization(_) => "The update information couldn’t be read.".into(),
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => "The latest release has no installer for this system.".into(),
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) | Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion => {
            "The download’s signature couldn’t be verified, so it wasn’t installed.".into()
        }
        Error::Network(_) => "The download failed. Try again later.".into(),
        Error::Io(e) => format!("The installer couldn’t be started: {e}"),
        other => format!("The update failed: {other}"),
    }
}

/// Waits for one window's answer: the files open in it when it's ready (none if it has
/// closed), else why it isn't.
async fn await_ready(
    replies: &mut mpsc::UnboundedReceiver<PrepareReply>,
    closed: impl Future<Output = ()>,
    timeout: Duration,
    ping_every: Duration,
    mut on_unsaved: impl FnMut(),
    mut ping: impl FnMut(),
) -> Result<Vec<PathBuf>, InstallCanceled> {
    let not_responding = || Err(InstallCanceled { reason: Some("A window of Simpler PDF isn’t responding.".into()) });
    tokio::pin!(closed);
    // Until it has started: for the answer. Then: for the next ping.
    let timer = tokio::time::sleep(timeout);
    tokio::pin!(timer);
    let mut started = false;
    let mut missed_pings = 0;
    loop {
        tokio::select! {
            biased;
            reply = replies.recv() => {
                missed_pings = 0;
                match reply {
                    Some(PrepareReply::Started { unsaved }) => {
                        if !started {
                            started = true;
                            timer.as_mut().reset(tokio::time::Instant::now() + ping_every);
                        }
                        if unsaved {
                            on_unsaved();
                        }
                    }
                    Some(PrepareReply::Alive) => {}
                    Some(PrepareReply::Ready { paths }) => return Ok(paths),
                    Some(PrepareReply::Declined { reason }) => return Err(InstallCanceled { reason }),
                    None => return Err(InstallCanceled { reason: None }),
                }
            },
            _ = &mut closed => return Ok(Vec::new()),
            _ = &mut timer => {
                if !started || missed_pings == MAX_MISSED_PINGS {
                    return not_responding();
                }
                missed_pings += 1;
                ping();
                timer.as_mut().reset(tokio::time::Instant::now() + ping_every);
            }
        }
    }
}

/// Requests that still wait for a window's answer.
#[derive(Default)]
struct Requests {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, mpsc::UnboundedSender<PrepareReply>>>,
}

impl Requests {
    fn open(&self) -> (u64, mpsc::UnboundedReceiver<PrepareReply>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = mpsc::unbounded_channel();
        self.waiting.lock().unwrap().insert(id, tx);
        (id, rx)
    }

    fn close(&self, id: u64) {
        self.waiting.lock().unwrap().remove(&id);
    }

    fn is_open(&self, id: u64) -> bool {
        self.waiting.lock().unwrap().contains_key(&id)
    }

    /// Whether anyone still waited for it.
    fn answer(&self, id: u64, reply: PrepareReply) -> bool {
        self.waiting.lock().unwrap().get(&id).is_some_and(|tx| tx.send(reply).is_ok())
    }
}

async fn prepare_window(app: &AppHandle, label: &str) -> Result<Vec<PathBuf>, InstallCanceled> {
    let requests = &app.state::<Updates>().requests;
    let (id, mut replies) = requests.open();
    // Held until the window's renderer is ready, after any tab it was created for. By then
    // the update may have been called off: a window that prepared for it would stay frozen.
    windows::deliver(app, label, move |app, label| {
        if app.state::<Updates>().requests.is_open(id) {
            windows::emit_to(app, label, "update-prepare", id);
        }
    });
    let answer = await_ready(
        &mut replies,
        windows::closed(app, label),
        PREPARE_TIMEOUT,
        PING_EVERY,
        || windows::reveal(app, label),
        || windows::emit_to(app, label, "update-ping", id),
    )
    .await;
    requests.close(id);
    answer
}

/// Asks every window in turn to prepare, until all open ones have, then blocks new ones.
/// A prepared window takes no input, so nothing can change in it afterwards. Returns the
/// files open in them.
async fn prepare_windows(app: &AppHandle) -> Result<Vec<PathBuf>, InstallCanceled> {
    // Files opened from now on wait, rather than end up in a window that has answered.
    if tokio::time::timeout(PREPARE_TIMEOUT, launch::hold(app)).await.is_err() {
        return Err(InstallCanceled { reason: Some("Simpler PDF is still opening a file. Try again when it’s done.".into()) });
    }
    let mut prepared: Vec<(String, Vec<PathBuf>)> = Vec::new();
    let is_prepared = |prepared: &[(String, _)], label: &String| prepared.iter().any(|(done, _)| done == label);
    loop {
        let next = windows::open_labels(app).into_iter().find(|label| !is_prepared(&prepared, label));
        if let Some(label) = next {
            let paths = prepare_window(app, &label).await?;
            prepared.push((label, paths));
            continue;
        }
        set_progress(app, Progress::Installing);
        // One that opened just before that is asked too.
        let open = windows::open_labels(app);
        if open.iter().all(|label| is_prepared(&prepared, label)) {
            // The next start reads these files: only ones the user opened here, whatever a window says.
            let staging = app.state::<Staging>();
            let paths = prepared.into_iter().filter(|(label, _)| open.contains(label)).flat_map(|(_, paths)| paths);
            return Ok(paths.filter(|path| staging.knows(path)).collect());
        }
        set_progress(app, Progress::Preparing);
    }
}

/// Another launch's files wait for the outcome of an update (see launch.rs).
pub fn file_arrived(app: &AppHandle) {
    reopen::file_arrived(app);
    // The window says why nothing opens. Not over the administrator password prompt, though.
    if app.state::<Updates>().state.lock().unwrap().progress == Progress::Preparing {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { windows::reveal(&app, &windows::target_window(&app)) });
    }
}

/// Runs the installer. On Windows a success never returns: the process exits, and the
/// installer replaces the app and starts it again.
#[cfg(not(target_os = "linux"))]
fn install(update: &Update, bytes: &[u8]) -> Result<(), String> {
    update.install(bytes).map_err(|error| explain(&error))
}

/// Installs the .deb with apt, asking for administrator rights through pkexec.
///
/// Not the plugin's own install: after a refusal that asks for the password again itself
/// and then runs sudo in the terminal the app was started from, if any, where it would wait
/// unseen while every window is blocked. It also uses dpkg, which leaves the package half
/// installed when a new version needs another library; apt gets it, or changes nothing.
///
/// Accepted: another program of the same user could replace the verified file before apt
/// reads it, and so get its own package installed with the password the user gives here.
/// Such a program can already change what the user runs and imitate the prompt.
#[cfg(target_os = "linux")]
fn install(_update: &Update, bytes: &[u8]) -> Result<(), String> {
    use std::process::{Command, Stdio};
    let failed = |error: std::io::Error| format!("The installer couldn’t be started: {error}");
    let dir = private_folder().map_err(failed)?;
    let package = dir.path().join("simpler-pdf.deb");
    std::fs::write(&package, bytes).map_err(failed)?;
    let output = Command::new("pkexec")
        // The full path: what runs with administrator rights doesn't depend on PATH.
        .args(["/usr/bin/apt-get", "install", "--yes", "-o", "DPkg::Lock::Timeout=60"])
        .arg(&package)
        .stdin(Stdio::null())
        .output();
    match output {
        Ok(output) if output.status.success() => Ok(()),
        Ok(output) => {
            log::warn!("apt-get install failed ({}): {}", output.status, String::from_utf8_lossy(&output.stderr));
            Err(deb_failure(output.status.code()))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err("Installing needs administrator rights, and this system has no pkexec to ask for them.".into())
        }
        Err(error) => Err(failed(error)),
    }
}

/// A folder in the temp folder, removed when dropped. Only this user (and root) can enter
/// it, whatever the umask: the temp folder is shared with every user.
#[cfg(target_os = "linux")]
fn private_folder() -> std::io::Result<tempfile::TempDir> {
    use std::os::unix::fs::PermissionsExt;
    tempfile::Builder::new().prefix("simpler-pdf-update-").permissions(std::fs::Permissions::from_mode(0o700)).tempdir()
}

/// pkexec exits with 126 when the user dismissed the password dialog and 127 when they
/// aren't allowed (or nothing could ask them); otherwise the code is apt's.
#[cfg(any(test, target_os = "linux"))]
fn deb_failure(code: Option<i32>) -> String {
    match code {
        Some(126 | 127) => "The update wasn’t installed, because administrator rights weren’t given.".into(),
        _ => "The system’s package manager couldn’t install the update.".into(),
    }
}

/// Everything after the user's click. Only returns when nothing was installed.
async fn run_install(app: &AppHandle, label: &str, update: Update) -> Result<InstallCanceled, String> {
    let updates = app.state::<Updates>();
    let mut downloaded = 0;
    let mut last_sent = Instant::now();
    let report = |chunk: usize, total: Option<u64>| {
        downloaded += chunk as u64;
        if last_sent.elapsed() >= Duration::from_millis(100) {
            last_sent = Instant::now();
            set_progress(app, Progress::Downloading { downloaded, total });
        }
    };
    let bytes = tokio::select! {
        biased;
        _ = updates.cancel.notified() => return Ok(InstallCanceled { reason: None }),
        // Whoever asked for it is gone.
        _ = windows::closed(app, label) => return Ok(InstallCanceled { reason: None }),
        // Also verifies the signature, and that it was made for this version.
        bytes = update.download(report, || {}) => bytes.map_err(|error| explain(&error))?,
    };

    set_progress(app, Progress::Preparing);
    let open = match prepare_windows(app).await {
        Ok(open) => open,
        Err(canceled) => return Ok(canceled),
    };
    // Before the installer: on Windows its start is the last thing this process does.
    reopen::record(app, open);

    #[cfg(debug_assertions)]
    if test_override::get().is_some() {
        return Err("The installer couldn’t be started: this is a test.".into());
    }
    tauri::async_runtime::spawn_blocking(move || install(&update, &bytes)).await.map_err(|error| error.to_string())??;
    restart(app).await
}

/// Linux: the new version is in place. Restarting closes the windows without asking them
/// again. Like AppHandle::restart, but the new process gets AFTER_UPDATE_ARG instead of
/// the files this one was started with.
async fn restart(app: &AppHandle) -> ! {
    let mut env = app.env();
    env.args_os.truncate(1);
    env.args_os.push(reopen::AFTER_UPDATE_ARG.into());
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        handle.cleanup_before_exit();
        tauri::process::restart(&env)
    });
    // The process ends meanwhile.
    std::future::pending().await
}

// ---- commands ----

#[tauri::command]
pub fn update_status(updates: tauri::State<'_, Updates>) -> UpdateStatus {
    let state = updates.state.lock().unwrap();
    UpdateStatus { update: state.found.as_ref().map(UpdateInfo::of), progress: state.progress }
}

/// Looks for a newer version. With `startup`, only the first call since the app started
/// does (each window asks); later ones resolve to null. Every window hears about the result.
#[tauri::command]
pub async fn update_check(app: AppHandle, startup: bool) -> Result<Option<CheckResult>, String> {
    if startup && std::mem::replace(&mut app.state::<Updates>().state.lock().unwrap().startup_checked, true) {
        return Ok(None);
    }
    let current_version = app.package_info().version.to_string();
    if let Err(reason) = check_available(&app) {
        return Ok(Some(CheckResult::Unavailable { current_version, reason: reason.into() }));
    }
    let found = find_update(&app).await.map_err(|error| {
        log::info!("update check failed: {error}");
        explain(&error)
    })?;
    let info = found.as_ref().map(UpdateInfo::of);
    app.state::<Updates>().state.lock().unwrap().found = found;
    let _ = app.emit("update-found", &info);
    Ok(Some(info.map_or(CheckResult::Current { current_version }, |update| CheckResult::Available { update })))
}

/// Downloads, verifies and installs `version`, which must be the one last found (and shown
/// to the user). Resolves only when it wasn't installed: canceled, or failed (an error).
#[tauri::command]
pub async fn update_install(app: AppHandle, window: WebviewWindow, version: String) -> Result<InstallCanceled, String> {
    check_available(&app)?;
    let update = {
        let updates = app.state::<Updates>();
        let mut state = updates.state.lock().unwrap();
        if state.progress != Progress::Idle {
            return Err("The update is already being installed.".into());
        }
        let update = state.found.clone().filter(|update| update.version == version).ok_or("That update is no longer available. Check again.")?;
        // Claimed under the lock, so two windows can't both start it.
        state.progress = Progress::Downloading { downloaded: 0, total: None };
        update
    };
    set_progress(&app, Progress::Downloading { downloaded: 0, total: None });
    let outcome = run_install(&app, window.label(), update).await;
    reopen::discard(&app);
    set_progress(&app, Progress::Idle);
    // The windows take input again.
    let _ = app.emit("update-release", ());
    launch::release(&app);
    outcome
}

/// Stops the download. Later on it's up to the windows' own questions.
#[tauri::command]
pub fn update_cancel(updates: tauri::State<'_, Updates>) {
    if matches!(updates.state.lock().unwrap().progress, Progress::Downloading { .. }) {
        updates.cancel.notify_waiters();
    }
}

/// Returns whether the update still waits for this window; if not, it carries on as before.
#[tauri::command]
pub fn update_prepare_reply(updates: tauri::State<'_, Updates>, request_id: u64, reply: PrepareReply) -> bool {
    updates.requests.answer(request_id, reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn config() -> serde_json::Value {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    #[test]
    fn the_configuration_keeps_updates_signed_and_encrypted() {
        let config = config();
        let updater = &config["plugins"]["updater"];
        let endpoints = updater["endpoints"].as_array().unwrap();
        assert_eq!(endpoints.len(), 1);
        assert!(endpoints[0].as_str().unwrap().starts_with(&format!("{RELEASES_URL}/latest/download/")));
        assert!(is_public_key(updater["pubkey"].as_str().unwrap()), "without a readable key no copy could ever update");
        assert_eq!(updater["requireSignedVersion"], true, "an old release mustn't pass for a new one");
        assert!(updater.as_object().unwrap().keys().all(|key| !key.starts_with("dangerous") && key != "allowDowngrades"));
    }

    #[test]
    fn windows_cannot_use_the_plugin_directly() {
        assert!(!include_str!("../capabilities/default.json").contains("updater"));
    }

    #[test]
    fn recognizes_a_public_key_and_not_the_placeholder() {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let mut key = b"Ed".to_vec();
        key.extend([7; 40]);
        let file = |key: &[u8]| STANDARD.encode(format!("untrusted comment: minisign public key: 07\n{}\n", STANDARD.encode(key)));
        assert!(is_public_key(&file(&key)));
        assert!(!is_public_key(&file(&key[..20])));
        // The plugin refuses these.
        assert!(!is_public_key(&format!("{} ", file(&key))));
        assert!(!is_public_key(&format!("{}\n", file(&key))));
        assert!(!is_public_key(&format!("{}\n{}", &file(&key)[..40], &file(&key)[40..])));
        assert!(!is_public_key(&STANDARD.encode(format!("untrusted comment: x\n{} \n", STANDARD.encode(&key)))));
        assert!(!is_public_key("REPLACE_WITH_UPDATER_PUBLIC_KEY"));
        assert!(!is_public_key(""));
    }

    #[test]
    fn copies_that_are_not_installed_do_not_update() {
        assert!(!is_installed(None, Path::new("/usr/bin/simpler-pdf")));
        assert!(is_installed(Some(BundleType::Deb), Path::new("/usr/bin/simpler-pdf")));
        assert!(!is_installed(Some(BundleType::Deb), Path::new("/home/u/simpler-pdf/target/release/simpler-pdf")));
        let dir = std::env::temp_dir().join(format!("simpler-pdf-installed-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("simpler-pdf.exe");
        assert!(!is_installed(Some(BundleType::Nsis), &exe));
        std::fs::write(dir.join("uninstall.exe"), b"").unwrap();
        assert!(is_installed(Some(BundleType::Nsis), &exe));
        assert!(!is_installed(None, &exe));
        std::fs::remove_dir_all(&dir).ok();

        assert!(unavailable_reason(false, true).is_some());
        assert!(unavailable_reason(true, false).unwrap().contains("isn’t installed"));
        assert_eq!(unavailable_reason(true, true), None);
    }

    #[test]
    fn explains_failures() {
        assert!(explain(&Error::ReleaseNotFound).contains("no update information"));
        assert!(explain(&Error::TargetsNotFound(vec![])).contains("no installer for this system"));
        assert!(explain(&Error::MissingSignedVersion).contains("signature"));
        assert!(explain(&Error::SignedVersionMismatch { signed: "1.0.0".into(), announced: "9.0.0".into() }).contains("signature"));
        assert!(explain(&Error::Io(std::io::Error::other("Access is denied"))).contains("Access is denied"));
        assert!(deb_failure(Some(126)).contains("administrator rights"));
        assert!(deb_failure(Some(100)).contains("package manager"));
    }

    const SOON: Duration = Duration::from_millis(20);
    const LATER: Duration = Duration::from_secs(60);

    fn canceled<T>(reason: Option<&str>) -> Result<T, InstallCanceled> {
        Err(InstallCanceled { reason: reason.map(Into::into) })
    }

    #[tokio::test]
    async fn a_window_has_all_the_time_it_needs_once_it_started() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        tx.send(PrepareReply::Started { unsaved: true }).unwrap();
        let pings = tx.clone();
        tokio::spawn(async move {
            tokio::time::sleep(SOON * 12).await;
            tx.send(PrepareReply::Ready { paths: vec!["a.pdf".into()] }).unwrap();
        });
        let mut raised = 0;
        // Far more pings than it may miss, all answered.
        let ping = || pings.send(PrepareReply::Alive).unwrap();
        let answer = await_ready(&mut rx, std::future::pending(), SOON, SOON, || raised += 1, ping).await;
        assert_eq!(answer, Ok(vec!["a.pdf".into()]));
        assert_eq!(raised, 1, "the window that asks something comes to the front");
    }

    #[tokio::test]
    async fn a_window_can_decline_or_not_respond() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        tx.send(PrepareReply::Started { unsaved: true }).unwrap();
        tx.send(PrepareReply::Declined { reason: None }).unwrap();
        assert_eq!(await_ready(&mut rx, std::future::pending(), SOON, LATER, || {}, || {}).await, canceled(None));

        let (_tx, mut rx) = mpsc::unbounded_channel();
        let answer = await_ready(&mut rx, std::future::pending(), SOON, LATER, || {}, || {}).await;
        assert_eq!(answer, canceled(Some("A window of Simpler PDF isn’t responding.")));
    }

    #[tokio::test]
    async fn a_window_that_crashes_while_it_asks_does_not_hold_up_the_update_forever() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        tx.send(PrepareReply::Started { unsaved: true }).unwrap();
        let mut pings = 0;
        let answer = await_ready(&mut rx, std::future::pending(), LATER, Duration::from_millis(5), || {}, || pings += 1).await;
        assert_eq!(answer, canceled(Some("A window of Simpler PDF isn’t responding.")));
        assert_eq!(pings, MAX_MISSED_PINGS);
    }

    #[tokio::test]
    async fn a_window_that_closed_does_not_hold_up_the_others() {
        let (_tx, mut rx) = mpsc::unbounded_channel();
        assert_eq!(await_ready(&mut rx, std::future::ready(()), LATER, LATER, || {}, || {}).await, Ok(vec![]));
    }

    #[test]
    fn a_window_learns_that_its_request_is_dead() {
        let requests = Requests::default();
        let (first, mut replies) = requests.open();
        assert!(requests.answer(first, PrepareReply::Started { unsaved: false }));
        assert!(matches!(replies.try_recv(), Ok(PrepareReply::Started { .. })));
        requests.close(first);
        let (second, _replies) = requests.open();
        // Neither a request still queued for a window nor a late answer to one counts.
        assert!(!requests.is_open(first));
        assert!(!requests.answer(first, PrepareReply::Ready { paths: vec![] }));
        assert!(requests.is_open(second));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn nobody_else_can_reach_the_downloaded_package() {
        use std::os::unix::fs::PermissionsExt;
        let folder = private_folder().unwrap();
        assert_eq!(folder.path().metadata().unwrap().permissions().mode() & 0o777, 0o700);
    }

    #[test]
    fn progress_and_replies_match_the_renderers_types() {
        let json = |progress| serde_json::to_value(progress).unwrap();
        assert_eq!(json(Progress::Idle), serde_json::json!({"phase": "idle"}));
        assert_eq!(json(Progress::Downloading { downloaded: 1, total: None }), serde_json::json!({"phase": "downloading", "downloaded": 1, "total": null}));
        let result = CheckResult::Current { current_version: "1.0.0".into() };
        assert_eq!(serde_json::to_value(result).unwrap(), serde_json::json!({"status": "current", "currentVersion": "1.0.0"}));
        assert!(matches!(serde_json::from_str(r#"{"type":"started","unsaved":true}"#).unwrap(), PrepareReply::Started { unsaved: true }));
        assert!(matches!(serde_json::from_str(r#"{"type":"alive"}"#).unwrap(), PrepareReply::Alive));
        let ready = serde_json::from_str(r#"{"type":"ready","paths":["a.pdf"]}"#).unwrap();
        assert!(matches!(ready, PrepareReply::Ready { paths } if paths == [Path::new("a.pdf")]));
        assert!(matches!(serde_json::from_str(r#"{"type":"declined"}"#).unwrap(), PrepareReply::Declined { reason: None }));
    }
}
