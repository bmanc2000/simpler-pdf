//! AI settings (normalised exactly like src/shared/ai/settings.ts) and API keys.
//!
//! Settings live in ai-settings.json in the app data folder. API keys never touch
//! that file: they go to the OS credential store (Windows Credential Manager, the
//! macOS Keychain, the Secret Service on Linux) and never reach the renderer.

use super::types::{KEYED_PROVIDERS, PROVIDER_IDS};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Default model for each API. They're ordinary settings, so newer models can be picked in the panel.
pub const DEFAULT_ANTHROPIC_MODEL: &str = "claude-opus-5-5";
pub const DEFAULT_OPENAI_MODEL: &str = "gpt-6.2-astra";
pub const DEFAULT_GEMINI_MODEL: &str = "gemini-3.8-flash";
pub const DEFAULT_LOCAL_BASE_URL: &str = "http://localhost:11434/v1";
/// About 10,000 tokens: fits the context window most local models run with.
pub const DEFAULT_LOCAL_MAX_CHARS: i64 = 40_000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ApiProviderSettings {
    pub enabled: bool,
    pub model: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalProviderSettings {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    pub max_chars: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClaudeCodeSettings {
    pub enabled: bool,
    pub command: String,
    pub model: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Providers {
    pub anthropic: ApiProviderSettings,
    pub openai: ApiProviderSettings,
    pub gemini: ApiProviderSettings,
    pub local: LocalProviderSettings,
    pub claude_code: ClaudeCodeSettings,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AiSettings {
    pub providers: Providers,
    pub selected: Vec<String>,
}

pub fn default_settings() -> AiSettings {
    let api = |model: &str| ApiProviderSettings { enabled: true, model: model.into() };
    AiSettings {
        providers: Providers {
            anthropic: api(DEFAULT_ANTHROPIC_MODEL),
            openai: api(DEFAULT_OPENAI_MODEL),
            gemini: api(DEFAULT_GEMINI_MODEL),
            local: LocalProviderSettings {
                enabled: false,
                base_url: DEFAULT_LOCAL_BASE_URL.into(),
                model: String::new(),
                max_chars: DEFAULT_LOCAL_MAX_CHARS,
            },
            claude_code: ClaudeCodeSettings { enabled: true, command: String::new(), model: String::new() },
        },
        selected: vec![],
    }
}

/// Accepts anything (a settings file from an older or newer version, or garbage) and returns valid settings.
pub fn normalize_settings(raw: &Value) -> AiSettings {
    let defaults = default_settings();
    let empty = Map::new();
    fn object<'a>(value: Option<&'a Value>, empty: &'a Map<String, Value>) -> &'a Map<String, Value> {
        match value {
            Some(Value::Object(map)) => map,
            _ => empty,
        }
    }
    let object = |value| object(value, &empty);
    let input = object(Some(raw));
    let providers = object(input.get("providers"));
    let section = |id: &str| object(providers.get(id));
    let string = |map: &Map<String, Value>, key: &str| map.get(key).and_then(Value::as_str).map(|s| s.trim().to_string()).unwrap_or_default();
    let boolean = |map: &Map<String, Value>, key: &str, fallback: bool| map.get(key).and_then(Value::as_bool).unwrap_or(fallback);
    let api = |id: &str, fallback: &ApiProviderSettings| {
        let p = section(id);
        let model = string(p, "model");
        ApiProviderSettings {
            enabled: boolean(p, "enabled", fallback.enabled),
            model: if model.is_empty() { fallback.model.clone() } else { model },
        }
    };

    let local = section("local");
    let max_chars = match local.get("maxChars").and_then(Value::as_f64) {
        // JavaScript's Math.round: halves round up.
        Some(n) if n.is_finite() => (n + 0.5).floor().clamp(2_000.0, 2_000_000.0) as i64,
        _ => DEFAULT_LOCAL_MAX_CHARS,
    };
    let base_url = string(local, "baseUrl");
    let base_url = if base_url.is_empty() { DEFAULT_LOCAL_BASE_URL.to_string() } else { base_url };
    let claude_code = section("claudeCode");

    let mut selected: Vec<String> = Vec::new();
    if let Some(Value::Array(ids)) = input.get("selected") {
        for id in ids.iter().filter_map(Value::as_str) {
            if PROVIDER_IDS.contains(&id) && !selected.iter().any(|s| s == id) {
                selected.push(id.to_string());
            }
        }
    }

    AiSettings {
        providers: Providers {
            anthropic: api("anthropic", &defaults.providers.anthropic),
            openai: api("openai", &defaults.providers.openai),
            gemini: api("gemini", &defaults.providers.gemini),
            local: LocalProviderSettings {
                enabled: boolean(local, "enabled", defaults.providers.local.enabled),
                base_url: base_url.trim_end_matches('/').to_string(),
                model: string(local, "model"),
                max_chars,
            },
            claude_code: ClaudeCodeSettings {
                enabled: boolean(claude_code, "enabled", defaults.providers.claude_code.enabled),
                command: string(claude_code, "command"),
                model: string(claude_code, "model"),
            },
        },
        selected,
    }
}

/// What the renderer gets: settings plus which keys exist (never the keys themselves).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSettingsView {
    pub settings: AiSettings,
    pub has_key: BTreeMap<&'static str, bool>,
    /// False when the OS offers no secure storage (e.g. Linux without a keyring); keys can't be saved then.
    pub secure_storage: bool,
}

/// Where API keys are kept. Err means there is no usable secure storage.
pub trait SecretBox: Send + Sync {
    fn get(&self, provider: &str) -> Result<Option<String>, String>;
    fn set(&self, provider: &str, key: &str) -> Result<(), String>;
    fn delete(&self, provider: &str) -> Result<(), String>;
}

const NO_SECURE_STORAGE: &str =
    "This computer has no secure storage for keys (on Linux, a keyring such as GNOME Keyring), so the key wasn't saved.";

/// The OS credential store, through the keyring crate.
pub struct OsKeyring;

impl OsKeyring {
    fn entry(provider: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new("simpler-pdf", &format!("{provider}-api-key")).map_err(|e| e.to_string())
    }
}

impl SecretBox for OsKeyring {
    fn get(&self, provider: &str) -> Result<Option<String>, String> {
        match Self::entry(provider)?.get_password() {
            Ok(key) => Ok(Some(key)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn set(&self, provider: &str, key: &str) -> Result<(), String> {
        Self::entry(provider)?.set_password(key).map_err(|e| e.to_string())
    }

    fn delete(&self, provider: &str) -> Result<(), String> {
        match Self::entry(provider)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
}

/// Settings and keys. Its methods block (file and keyring access): call them off the async runtime.
pub struct SettingsStore {
    dir: PathBuf,
    secrets: Box<dyn SecretBox>,
    settings: Mutex<Option<AiSettings>>,
    /// Which providers have a key; only cached once secure storage has answered.
    has_key: Mutex<Option<BTreeMap<&'static str, bool>>>,
}

impl SettingsStore {
    pub fn new(dir: PathBuf, secrets: Box<dyn SecretBox>) -> Self {
        SettingsStore { dir, secrets, settings: Mutex::new(None), has_key: Mutex::new(None) }
    }

    fn settings_file(&self) -> PathBuf {
        self.dir.join("ai-settings.json")
    }

    pub fn get_settings(&self) -> AiSettings {
        let mut cached = self.settings.lock().unwrap();
        cached
            .get_or_insert_with(|| {
                let raw = std::fs::read_to_string(self.settings_file()).ok().and_then(|text| serde_json::from_str(&text).ok());
                normalize_settings(&raw.unwrap_or(Value::Null))
            })
            .clone()
    }

    /// Which providers have a key, and whether secure storage works at all.
    fn key_status(&self) -> (BTreeMap<&'static str, bool>, bool) {
        if let Some(cached) = self.has_key.lock().unwrap().clone() {
            return (cached, true);
        }
        let mut has_key = BTreeMap::new();
        for id in KEYED_PROVIDERS {
            match self.secrets.get(id) {
                Ok(key) => has_key.insert(id, key.is_some()),
                Err(error) => {
                    log::warn!("secure storage unavailable: {error}");
                    return (KEYED_PROVIDERS.iter().map(|id| (*id, false)).collect(), false);
                }
            };
        }
        *self.has_key.lock().unwrap() = Some(has_key.clone());
        (has_key, true)
    }

    pub fn view(&self) -> AiSettingsView {
        let (has_key, secure_storage) = self.key_status();
        AiSettingsView { settings: self.get_settings(), has_key, secure_storage }
    }

    pub fn save_settings(&self, raw: &Value) -> Result<AiSettingsView, String> {
        let settings = normalize_settings(raw);
        let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
        write_private(&self.settings_file(), json.as_bytes()).map_err(|e| format!("Couldn't save the AI settings: {e}"))?;
        *self.settings.lock().unwrap() = Some(settings);
        Ok(self.view())
    }

    pub fn set_key(&self, provider: &str, key: Option<&str>) -> Result<AiSettingsView, String> {
        let Some(id) = KEYED_PROVIDERS.iter().copied().find(|id| *id == provider) else {
            return Err(format!("Unknown provider {provider}"));
        };
        let value = key.map(str::trim).unwrap_or("");
        if value.is_empty() {
            if let Err(error) = self.secrets.delete(id) {
                // Without secure storage nothing was saved, so there's nothing to remove.
                log::warn!("couldn't remove the {id} key: {error}");
            }
        } else {
            let (_, secure) = self.key_status();
            if !secure {
                return Err(NO_SECURE_STORAGE.into());
            }
            self.secrets.set(id, value).map_err(|e| format!("{NO_SECURE_STORAGE} ({e})"))?;
        }
        if let Some(cached) = self.has_key.lock().unwrap().as_mut() {
            cached.insert(id, !value.is_empty());
        }
        Ok(self.view())
    }

    /// The key itself, for the backend only.
    pub fn get_key(&self, provider: &str) -> Option<String> {
        self.secrets.get(provider).ok().flatten()
    }
}

/// Writes a file only this user can read, replacing it atomically.
fn write_private(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let temp = file.with_extension("json.tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    std::io::Write::write_all(&mut options.open(&temp)?, bytes)?;
    std::fs::rename(&temp, file)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::HashMap;
    use std::sync::Arc;

    /// An in-memory stand-in for the OS keyring.
    #[derive(Clone, Default)]
    pub struct MemoryBox {
        pub keys: Arc<Mutex<HashMap<String, String>>>,
        pub unavailable: bool,
    }

    impl SecretBox for MemoryBox {
        fn get(&self, provider: &str) -> Result<Option<String>, String> {
            if self.unavailable {
                return Err("no keyring".into());
            }
            Ok(self.keys.lock().unwrap().get(provider).cloned())
        }
        fn set(&self, provider: &str, key: &str) -> Result<(), String> {
            if self.unavailable {
                return Err("no keyring".into());
            }
            self.keys.lock().unwrap().insert(provider.into(), key.into());
            Ok(())
        }
        fn delete(&self, provider: &str) -> Result<(), String> {
            self.keys.lock().unwrap().remove(provider);
            Ok(())
        }
    }

    pub fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("simpler-pdf-{name}-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Reads (never writes) the real OS store: run with --ignored to see whether it answers here.
    #[test]
    #[ignore]
    fn os_keyring_answers() {
        let store = SettingsStore::new(temp_dir("os-keyring"), Box::new(OsKeyring));
        println!("secureStorage = {}", store.view().secure_storage);
    }

    #[test]
    fn fills_in_defaults_for_missing_or_broken_settings() {
        assert_eq!(normalize_settings(&Value::Null), default_settings());
        assert_eq!(normalize_settings(&json!("garbage")), default_settings());
        assert_eq!(normalize_settings(&json!({"providers": {"anthropic": {"model": 42}}})).providers.anthropic.model, DEFAULT_ANTHROPIC_MODEL);
    }

    #[test]
    fn keeps_valid_choices_and_drops_unknown_providers() {
        let settings = normalize_settings(&json!({
            "providers": {"openai": {"enabled": false, "model": " gpt-6-luna "}, "local": {"baseUrl": "http://localhost:1234/v1/", "model": "qwen", "maxChars": 5}},
            "selected": ["gemini", "nope", "gemini", "anthropic"],
        }));
        assert_eq!(settings.providers.openai, ApiProviderSettings { enabled: false, model: "gpt-6-luna".into() });
        assert_eq!(settings.providers.local.base_url, "http://localhost:1234/v1");
        assert_eq!(settings.providers.local.model, "qwen");
        assert_eq!(settings.providers.local.max_chars, 2000);
        assert_eq!(settings.selected, vec!["gemini", "anthropic"]);
        assert_eq!(normalize_settings(&json!({"providers": {"local": {"baseUrl": ""}}})).providers.local.base_url, DEFAULT_LOCAL_BASE_URL);
        assert_eq!(normalize_settings(&json!({"providers": {"local": {"maxChars": 12345.5}}})).providers.local.max_chars, 12346);
    }

    #[test]
    fn serialises_like_the_typescript_settings() {
        let value = serde_json::to_value(default_settings()).unwrap();
        assert_eq!(value["providers"]["local"]["baseUrl"], DEFAULT_LOCAL_BASE_URL);
        assert_eq!(value["providers"]["local"]["maxChars"], 40000);
        assert_eq!(value["providers"]["claudeCode"]["enabled"], true);
        assert_eq!(normalize_settings(&value), default_settings());
    }

    #[test]
    fn keeps_keys_in_secure_storage_and_out_of_what_the_renderer_sees() {
        let dir = temp_dir("keys");
        let secrets = MemoryBox::default();
        let store = SettingsStore::new(dir.clone(), Box::new(secrets.clone()));
        let view = store.set_key("anthropic", Some("  sk-ant-secret  ")).unwrap();
        assert_eq!(view.has_key, BTreeMap::from([("anthropic", true), ("gemini", false), ("local", false), ("openai", false)]));
        assert!(view.secure_storage);
        assert!(!serde_json::to_string(&view).unwrap().contains("secret"));
        store.save_settings(&json!({})).unwrap();
        for entry in std::fs::read_dir(&dir).unwrap() {
            assert!(!std::fs::read_to_string(entry.unwrap().path()).unwrap().contains("secret"));
        }
        assert_eq!(store.get_key("anthropic").as_deref(), Some("sk-ant-secret"));

        let again = SettingsStore::new(dir.clone(), Box::new(secrets));
        assert_eq!(again.get_key("anthropic").as_deref(), Some("sk-ant-secret"));
        assert!(!again.set_key("anthropic", None).unwrap().has_key["anthropic"]);
        assert_eq!(again.get_key("anthropic"), None);
        assert!(again.set_key("claudeCode", Some("x")).is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn refuses_to_save_keys_without_secure_storage() {
        let dir = temp_dir("nokeys");
        let store = SettingsStore::new(dir.clone(), Box::new(MemoryBox { unavailable: true, ..Default::default() }));
        assert!(!store.view().secure_storage);
        assert!(store.set_key("openai", Some("sk-1")).unwrap_err().contains("secure storage"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn saves_settings_cleaned_up() {
        let dir = temp_dir("settings");
        let store = SettingsStore::new(dir.clone(), Box::new(MemoryBox::default()));
        store.save_settings(&json!({"selected": ["gemini", "bogus"], "providers": {"gemini": {"model": "gemini-4-argon"}}})).unwrap();
        let reloaded = SettingsStore::new(dir.clone(), Box::new(MemoryBox::default())).get_settings();
        assert_eq!(reloaded.selected, vec!["gemini"]);
        assert_eq!(reloaded.providers.gemini.model, "gemini-4-argon");
        std::fs::remove_dir_all(dir).ok();
    }
}
