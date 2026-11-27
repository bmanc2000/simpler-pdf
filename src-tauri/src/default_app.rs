//! Whether Simpler PDF is the default PDF viewer, and making it so.
//!
//! Windows doesn't let apps make themselves the default, so there we open
//! Settings at this app's page (the installer registers it, see
//! windows/hooks.nsh). On Linux xdg-mime sets it directly.

use serde::Serialize;
use tauri::AppHandle;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DefaultViewerStatus {
    /// None when the platform can't tell.
    pub is_default: Option<bool>,
    /// Whether make_default_viewer can do anything on this platform/install.
    pub can_change: bool,
    /// What make_default_viewer will do, for the UI ("opens Settings", "sets it").
    pub how: String,
}

#[tauri::command]
pub async fn default_viewer_status() -> Result<DefaultViewerStatus, String> {
    Ok(platform::status().await)
}

#[tauri::command]
pub async fn make_default_viewer(app: AppHandle) -> Result<DefaultViewerStatus, String> {
    platform::make_default(&app).await
}

#[cfg(windows)]
mod platform {
    use super::{DefaultViewerStatus, REGISTERED_NAME};
    use tauri::AppHandle;
    use tauri_plugin_opener::OpenerExt;

    pub async fn status() -> DefaultViewerStatus {
        let registered = win::is_registered(REGISTERED_NAME);
        DefaultViewerStatus {
            is_default: Some(win::pdf_prog_id().is_some_and(|id| super::is_our_prog_id(&id))),
            can_change: registered,
            how: if registered {
                "Opens Windows Settings, where you can choose Simpler PDF for .pdf files.".into()
            } else {
                "Install Simpler PDF (this copy isn't installed) to make it your default PDF viewer.".into()
            },
        }
    }

    pub async fn make_default(app: &AppHandle) -> Result<DefaultViewerStatus, String> {
        let current = status().await;
        if !current.can_change {
            return Ok(current);
        }
        let opener = app.opener();
        opener
            .open_url(super::settings_url(REGISTERED_NAME), None::<&str>)
            .or_else(|_| opener.open_url("ms-settings:defaultapps", None::<&str>))
            .map_err(|e| format!("Couldn't open Windows Settings: {e}"))?;
        // The user picks the app in Settings; the renderer checks again later.
        Ok(current)
    }

    mod win {
        use windows_sys::Win32::System::Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
        use windows_sys::Win32::UI::Shell::{ASSOCF_NONE, ASSOCSTR_PROGID, AssocQueryStringW};

        fn wide(s: &str) -> Vec<u16> {
            s.encode_utf16().chain(Some(0)).collect()
        }

        fn from_wide(buf: &[u16]) -> String {
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            String::from_utf16_lossy(&buf[..end])
        }

        /// The ProgId Explorer actually uses for .pdf (honours UserChoice, UserChoiceLatest, HKCR).
        pub fn pdf_prog_id() -> Option<String> {
            let ext = wide(".pdf");
            let mut buf = [0u16; 512];
            let mut len = buf.len() as u32;
            // SAFETY: valid NUL-terminated input, and buf/len describe a writable buffer.
            let hr = unsafe { AssocQueryStringW(ASSOCF_NONE, ASSOCSTR_PROGID, ext.as_ptr(), std::ptr::null(), buf.as_mut_ptr(), &mut len) };
            (hr == 0).then(|| from_wide(&buf)).filter(|s| !s.is_empty())
        }

        fn reg_string(root: HKEY, key: &str, value: &str) -> Option<String> {
            let (key, value) = (wide(key), wide(value));
            let mut buf = [0u16; 512];
            let mut bytes = (buf.len() * 2) as u32;
            // SAFETY: valid NUL-terminated inputs, and buf/bytes describe a writable buffer.
            let err = unsafe {
                RegGetValueW(root, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut bytes)
            };
            (err == 0).then(|| from_wide(&buf))
        }

        /// Listed under RegisteredApplications, i.e. installed (a dev build in target/ isn't).
        pub fn is_registered(name: &str) -> bool {
            [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().any(|root| reg_string(root, r"Software\RegisteredApplications", name).is_some())
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::DefaultViewerStatus;
    use std::path::PathBuf;
    use tauri::AppHandle;
    use tokio::process::Command;

    async fn xdg_mime(args: &[&str]) -> Option<std::process::Output> {
        Command::new("xdg-mime").args(args).output().await.ok()
    }

    fn installed() -> bool {
        let env = |name| std::env::var_os(name).map(PathBuf::from);
        super::applications_dirs(env("XDG_DATA_HOME"), env("HOME"), std::env::var("XDG_DATA_DIRS").ok().as_deref())
            .iter()
            .any(|dir| dir.join(super::DESKTOP_FILE).is_file())
    }

    pub async fn status() -> DefaultViewerStatus {
        let query = xdg_mime(&["query", "default", super::PDF_MIME]).await;
        let installed = installed();
        let (is_default, how) = match &query {
            None => (None, "Install xdg-utils (xdg-mime) to change the default PDF viewer."),
            Some(_) if !installed => (Some(false), "Install the Simpler PDF package to make it your default PDF viewer."),
            Some(out) => (Some(super::is_our_desktop_file(&String::from_utf8_lossy(&out.stdout))), "Sets it with xdg-mime."),
        };
        DefaultViewerStatus { is_default, can_change: query.is_some() && installed, how: how.into() }
    }

    pub async fn make_default(_app: &AppHandle) -> Result<DefaultViewerStatus, String> {
        let current = status().await;
        if !current.can_change {
            return Ok(current);
        }
        match xdg_mime(&["default", super::DESKTOP_FILE, super::PDF_MIME]).await {
            Some(out) if out.status.success() => Ok(status().await),
            Some(out) => Err(format!("xdg-mime failed: {}", String::from_utf8_lossy(&out.stderr).trim())),
            None => Err("Couldn't run xdg-mime.".into()),
        }
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    use super::DefaultViewerStatus;
    use tauri::AppHandle;

    pub async fn status() -> DefaultViewerStatus {
        DefaultViewerStatus { is_default: None, can_change: false, how: "Not supported on this platform yet.".into() }
    }

    pub async fn make_default(_app: &AppHandle) -> Result<DefaultViewerStatus, String> {
        Ok(status().await)
    }
}

// Pure helpers, kept outside the platform modules so they're tested everywhere.

#[cfg(target_os = "linux")]
const PDF_MIME: &str = "application/pdf";
/// Tauri's deb names the desktop entry after productName, which tauri.linux.conf.json
/// sets to this (a desktop file id with a space breaks xdg-mime's lookups).
#[cfg(any(test, target_os = "linux"))]
const DESKTOP_FILE: &str = "simpler-pdf.desktop";

/// The ms-settings page listing this app's defaults (a bare "defaultapps" ignores unknown names).
/// The ProgId the installer registers: bundle.fileAssociations[].name in tauri.conf.json.
#[cfg(any(test, windows))]
const PROG_ID: &str = "SimplerPDF.Document";
/// The value name under RegisteredApplications written by windows/hooks.nsh.
#[cfg(any(test, windows))]
const REGISTERED_NAME: &str = "Simpler PDF";

#[cfg(any(test, windows))]
fn settings_url(registered_name: &str) -> String {
    let name = percent_encoding::utf8_percent_encode(registered_name, percent_encoding::NON_ALPHANUMERIC);
    format!("ms-settings:defaultapps?registeredAppUser={name}")
}

#[cfg(any(test, windows))]
fn is_our_prog_id(prog_id: &str) -> bool {
    // ProgIds are case-insensitive, like the registry.
    prog_id.trim().eq_ignore_ascii_case(PROG_ID)
}

/// `xdg-mime query default` prints the desktop file id (or nothing).
#[cfg(any(test, target_os = "linux"))]
fn is_our_desktop_file(query_output: &str) -> bool {
    query_output.lines().next().is_some_and(|line| line.trim() == DESKTOP_FILE)
}

/// Where desktop entries live, per the XDG base directory spec.
#[cfg(any(test, target_os = "linux"))]
fn applications_dirs(data_home: Option<std::path::PathBuf>, home: Option<std::path::PathBuf>, data_dirs: Option<&str>) -> Vec<std::path::PathBuf> {
    let home_dir = data_home.filter(|p| p.is_absolute()).or_else(|| home.map(|h| h.join(".local/share")));
    let system = data_dirs.filter(|s| !s.trim().is_empty()).unwrap_or("/usr/local/share:/usr/share");
    home_dir.into_iter().chain(system.split(':').filter(|s| !s.is_empty()).map(Into::into)).map(|dir| dir.join("applications")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn settings_url_encodes_the_registered_name() {
        assert_eq!(settings_url(REGISTERED_NAME), "ms-settings:defaultapps?registeredAppUser=Simpler%20PDF");
    }

    #[test]
    fn prog_id_comparison_ignores_case() {
        assert!(is_our_prog_id("simplerpdf.document"));
        assert!(!is_our_prog_id("Acrobat.Document.DC"));
        assert!(!is_our_prog_id(""));
    }

    #[test]
    fn desktop_file_from_xdg_mime_output() {
        assert!(is_our_desktop_file("simpler-pdf.desktop\n"));
        assert!(!is_our_desktop_file("Simpler PDF.desktop\n"));
        assert!(!is_our_desktop_file("org.gnome.Evince.desktop\n"));
        assert!(!is_our_desktop_file(""));
    }

    /// Prints what this machine reports; run by hand with --ignored (e.g. after installing the .deb).
    #[tokio::test]
    #[ignore]
    async fn print_platform_status() {
        println!("{:?}", platform::status().await);
    }

    #[test]
    fn applications_dirs_follow_xdg_defaults() {
        let dirs = applications_dirs(None, Some("/home/u".into()), None);
        let expected: Vec<PathBuf> = ["/home/u/.local/share/applications", "/usr/local/share/applications", "/usr/share/applications"].map(PathBuf::from).into();
        assert_eq!(dirs, expected);
        // A relative XDG_DATA_HOME is invalid and ignored.
        assert_eq!(applications_dirs(Some("rel".into()), Some("/h".into()), Some("/s"))[0], PathBuf::from("/h/.local/share/applications"));
        #[cfg(unix)] // "/data" is only absolute on Unix.
        {
            let dirs = applications_dirs(Some("/data".into()), Some("/home/u".into()), Some("/opt/share:"));
            assert_eq!(dirs, vec![PathBuf::from("/data/applications"), PathBuf::from("/opt/share/applications")]);
        }
    }
}
