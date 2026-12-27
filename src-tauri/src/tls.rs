//! TLS for every HTTPS client in the app (Ask AI and updates).

use std::sync::Once;

/// Installs rustls's crypto provider (ring). reqwest is built without one, so creating a
/// client before this runs panics: call it first. Safe to call any number of times.
pub fn ensure_provider() {
    static PROVIDER: Once = Once::new();
    PROVIDER.call_once(|| {
        // Deprecated in rustls 0.23.48 only because ring has no post-quantum key
        // exchange. Switching to another provider (e.g. aws-lc-rs) is a separate decision.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}
