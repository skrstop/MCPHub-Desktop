//! At-rest encryption for OAuth secrets (upstream #1956 desktop equivalent).
//!
//! Threat model: protects secret values against plain `mcphub.db` file
//! exfiltration (backups, sync folders). The key lives beside the DB in the
//! app data dir (`secret_encryption.key`, 0600 on unix) — an attacker who can
//! read the DB can usually read the key too, so this is defense-in-depth, not
//! a sandbox. Documented trade-off: no OS keychain dependency (desktop has
//! none today); revisit if a keychain crate is adopted.
//!
//! Envelope format: `enc:v1:<base64(nonce || ciphertext)>` — AES-256-GCM,
//! random 12-byte nonce per value. Values not carrying the envelope prefix
//! are legacy plaintext: `decrypt_str` passes them through unchanged so old
//! rows keep working (lazy migration — they are re-encrypted on next write).

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::Engine;

const ENVELOPE_PREFIX: &str = "enc:v1:";

fn keyfile_path() -> Result<std::path::PathBuf, String> {
    // Prefer the dir the DB actually lives in (bundle-identifier dir, recorded
    // at db::initialize) so key and ciphertext share the directory's lifecycle
    // (app uninstall/clean removes both together). Tests (no app handle) fall
    // back to runtime_env's app data dir.
    crate::db::app_data_dir()
        .or_else(|| crate::services::runtime_env::app_data_dir(""))
        .ok_or_else(|| "app data dir unavailable".to_string())
        .map(|d| d.join("secret_encryption.key"))
}

/// Process-wide key cache — first caller creates the keyfile, the rest reuse
/// it (also removes the create_new race between parallel test threads).
static KEY_CACHE: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();

/// Load the 32-byte key, creating a random one on first use.
fn load_or_create_key() -> Result<Vec<u8>, String> {
    if let Some(k) = KEY_CACHE.get() {
        return Ok(k.clone());
    }
    let key = load_or_create_key_uncached()?;
    let _ = KEY_CACHE.set(key.clone());
    Ok(key)
}

fn load_or_create_key_uncached() -> Result<Vec<u8>, String> {
    let path = keyfile_path()?;
    if let Ok(bytes) = std::fs::read(&path) {
        if bytes.len() == 32 {
            return Ok(bytes);
        }
        return Err(format!(
            "secret key file has wrong length ({} bytes, expected 32): {}",
            bytes.len(),
            path.display()
        ));
    }
    let key: [u8; 32] = rand::random();
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .map_err(|e| format!("create secret key file: {e}"))?;
        f.write_all(&key).map_err(|e| format!("write secret key file: {e}"))?;
    }
    #[cfg(not(unix))]
    std::fs::write(&path, &key).map_err(|e| format!("write secret key file: {e}"))?;
    Ok(key.to_vec())
}

fn cipher() -> Result<Aes256Gcm, String> {
    let key = load_or_create_key()?;
    let key: Key<Aes256Gcm> = Key::<Aes256Gcm>::try_from(&key[..])
        .map_err(|_| "secret key length mismatch".to_string())?;
    Ok(Aes256Gcm::new(&key))
}

pub fn is_encrypted(value: &str) -> bool {
    value.starts_with(ENVELOPE_PREFIX)
}

/// Encrypt a secret value into the versioned envelope. Empty input stays
/// empty (absent-secret sentinel used across the DB layer).
pub fn encrypt_str(plain: &str) -> Result<String, String> {
    if plain.is_empty() {
        return Ok(String::new());
    }
    if is_encrypted(plain) {
        return Ok(plain.to_string());
    }
    let c = cipher()?;
    let nonce_bytes: [u8; 12] = rand::random();
    let nonce = Nonce::from(nonce_bytes);
    let ct = c
        .encrypt(&nonce, plain.as_bytes())
        .map_err(|e| format!("secret encrypt: {e}"))?;
    let mut blob = nonce.to_vec();
    blob.extend_from_slice(&ct);
    Ok(format!(
        "{}{}",
        ENVELOPE_PREFIX,
        base64::engine::general_purpose::STANDARD.encode(blob)
    ))
}

/// Decrypt an envelope value; legacy plaintext passes through unchanged.
pub fn decrypt_str(value: &str) -> Result<String, String> {
    let Some(b64) = value.strip_prefix(ENVELOPE_PREFIX) else {
        return Ok(value.to_string());
    };
    let blob = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("secret envelope decode: {e}"))?;
    if blob.len() < 12 {
        return Err("secret envelope too short".to_string());
    }
    let (nonce, ct) = blob.split_at(12);
    let c = cipher()?;
    let plain = c
        .decrypt(&Nonce::try_from(nonce).map_err(|_| "secret nonce length mismatch".to_string())?, ct)
        .map_err(|e| format!("secret decrypt: {e}"))?;
    String::from_utf8(plain).map_err(|e| format!("secret plaintext utf8: {e}"))
}

// ── ServerOauthConfig field-level helpers (servers.oauth column) ────────────
// Only the secret-bearing fields are enveloped; ids/scopes/endpoints stay
// plaintext so the config remains diffable and the UI reads them directly.

const OAUTH_SECRET_FIELDS: [&str; 3] = ["client_secret", "access_token", "refresh_token"];

/// Encrypt the secret fields of a server OAuth config (clone semantics —
/// call sites serialize the returned copy). Errors propagate: a keyfile
/// failure must not silently downgrade to plaintext persistence.
pub fn encrypt_oauth_config(
    cfg: &crate::models::server::ServerOauthConfig,
) -> Result<crate::models::server::ServerOauthConfig, String> {
    let mut out = cfg.clone();
    for field in OAUTH_SECRET_FIELDS {
        let slot = match field {
            "client_secret" => &mut out.client_secret,
            "access_token" => &mut out.access_token,
            _ => &mut out.refresh_token,
        };
        if let Some(v) = slot.as_deref().filter(|v| !v.is_empty()) {
            *slot = Some(encrypt_str(v)?);
        }
    }
    Ok(out)
}

/// Decrypt the secret fields in place. Legacy plaintext passes through.
/// A decrypt failure drops the field (fail-soft, matches the lenient column
/// read philosophy) and logs — a half-readable secret is worse than none.
pub fn decrypt_oauth_config_in_place(cfg: &mut crate::models::server::ServerOauthConfig) {
    for field in OAUTH_SECRET_FIELDS {
        let slot = match field {
            "client_secret" => &mut cfg.client_secret,
            "access_token" => &mut cfg.access_token,
            _ => &mut cfg.refresh_token,
        };
        if let Some(v) = slot.as_deref().filter(|v| is_encrypted(v)) {
            match decrypt_str(v) {
                Ok(plain) => *slot = Some(plain),
                Err(e) => {
                    log::warn!("[secrets] oauth field '{}' decrypt failed ({}), dropped", field, e);
                    *slot = None;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_envelope_shape() {
        let enc = encrypt_str("super-secret-token").unwrap();
        assert!(enc.starts_with("enc:v1:"));
        assert_ne!(enc, "super-secret-token");
        assert_eq!(decrypt_str(&enc).unwrap(), "super-secret-token");
    }

    #[test]
    fn legacy_plaintext_passes_through() {
        assert_eq!(decrypt_str("plain-old-value").unwrap(), "plain-old-value");
        assert!(!is_encrypted("plain-old-value"));
    }

    #[test]
    fn empty_string_stays_empty() {
        assert_eq!(encrypt_str("").unwrap(), "");
        assert_eq!(decrypt_str("").unwrap(), "");
    }

    #[test]
    fn double_encrypt_is_idempotent() {
        let once = encrypt_str("v").unwrap();
        assert_eq!(encrypt_str(&once).unwrap(), once);
    }

    #[test]
    fn tampered_ciphertext_fails() {
        let enc = encrypt_str("v").unwrap();
        let mut bytes = enc.into_bytes();
        let last = bytes.len() - 1;
        bytes[last] = bytes[last].wrapping_add(1);
        assert!(decrypt_str(std::str::from_utf8(&bytes).unwrap()).is_err());
    }

    #[test]
    fn unique_nonce_per_call() {
        assert_ne!(encrypt_str("v").unwrap(), encrypt_str("v").unwrap());
    }

    #[test]
    fn oauth_config_field_roundtrip() {
        use crate::models::server::ServerOauthConfig;
        let mut cfg = ServerOauthConfig {
            client_id: Some("cid".into()),
            client_secret: Some("sec".into()),
            access_token: Some("tok".into()),
            refresh_token: Some("rft".into()),
            ..Default::default()
        };
        let enc = encrypt_oauth_config(&cfg).unwrap();
        assert!(enc.client_secret.as_deref().is_some_and(is_encrypted));
        assert!(enc.refresh_token.as_deref().is_some_and(is_encrypted));
        assert_eq!(enc.client_id.as_deref(), Some("cid")); // non-secret untouched
        decrypt_oauth_config_in_place(&mut enc.clone()); // no-op sanity
        let mut back = enc;
        decrypt_oauth_config_in_place(&mut back);
        assert_eq!(back.client_secret.as_deref(), Some("sec"));
        assert_eq!(back.access_token.as_deref(), Some("tok"));
        assert_eq!(back.refresh_token.as_deref(), Some("rft"));
    }

    #[test]
    fn oauth_config_legacy_plaintext_untouched() {
        use crate::models::server::ServerOauthConfig;
        let mut cfg = ServerOauthConfig {
            client_secret: Some("legacy-plain".into()),
            ..Default::default()
        };
        decrypt_oauth_config_in_place(&mut cfg);
        assert_eq!(cfg.client_secret.as_deref(), Some("legacy-plain"));
    }

    #[test]
    fn oauth_config_empty_fields_stay_empty() {
        use crate::models::server::ServerOauthConfig;
        let cfg = ServerOauthConfig {
            client_secret: Some("".into()),
            ..Default::default()
        };
        let enc = encrypt_oauth_config(&cfg).unwrap();
        assert_eq!(enc.client_secret.as_deref(), Some(""));
    }
}
