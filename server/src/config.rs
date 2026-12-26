use std::env;
use std::io::Read;
use std::path::PathBuf;

const MAX_PASSWORD_FILE_BYTES: usize = 1024 + 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CookieSecureMode {
    Auto,
    True,
    False,
}

impl CookieSecureMode {
    pub fn from_env_str(val: &str) -> Self {
        match val.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" => Self::True,
            "false" | "0" | "no" => Self::False,
            _ => Self::Auto,
        }
    }
}

#[derive(Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub data_dir: PathBuf,
    pub static_dir: PathBuf,
    pub cookie_secure: CookieSecureMode,
    pub trust_proxy: bool,
    pub app_username: Option<String>,
    pub app_password: Option<String>,
}

impl std::fmt::Debug for Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Config")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("data_dir", &self.data_dir)
            .field("static_dir", &self.static_dir)
            .field("cookie_secure", &self.cookie_secure)
            .field("trust_proxy", &self.trust_proxy)
            .field("app_username", &self.app_username)
            .field(
                "app_password",
                &self.app_password.as_ref().map(|_| "[REDACTED]"),
            )
            .finish()
    }
}

fn resolve_app_password(
    password_file: Option<&str>,
    password_env: Option<&str>,
) -> Result<Option<String>, String> {
    if let Some(path) = password_file.map(str::trim).filter(|s| !s.is_empty()) {
        let file = std::fs::File::open(path)
            .map_err(|err| format!("Failed reading APP_PASSWORD_FILE '{path}': {err}"))?;
        let meta = file
            .metadata()
            .map_err(|err| format!("Failed reading APP_PASSWORD_FILE '{path}': {err}"))?;
        if !meta.is_file() {
            return Err(format!("APP_PASSWORD_FILE '{path}' is not a regular file"));
        }

        let mut buf = Vec::new();
        file.take((MAX_PASSWORD_FILE_BYTES + 1) as u64)
            .read_to_end(&mut buf)
            .map_err(|err| format!("Failed reading APP_PASSWORD_FILE '{path}': {err}"))?;
        if buf.len() > MAX_PASSWORD_FILE_BYTES {
            return Err(format!(
                "APP_PASSWORD_FILE '{path}' exceeds maximum size of {MAX_PASSWORD_FILE_BYTES} bytes"
            ));
        }

        let raw = String::from_utf8(buf)
            .map_err(|_| format!("APP_PASSWORD_FILE '{path}' is not valid UTF-8"))?;
        let trimmed = raw.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() {
            return Err(format!("APP_PASSWORD_FILE '{path}' is empty"));
        }
        return Ok(Some(trimmed.to_string()));
    }

    Ok(password_env.filter(|s| !s.is_empty()).map(ToString::to_string))
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let mut config = Self::from_env_without_secrets();
        config.app_username = env::var("APP_USERNAME")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let password_file = match env::var("APP_PASSWORD_FILE") {
            Ok(v) => Some(v),
            Err(env::VarError::NotPresent) => None,
            Err(env::VarError::NotUnicode(_)) => {
                return Err("APP_PASSWORD_FILE is not valid UTF-8".to_string());
            }
        };
        let password_env = match env::var("APP_PASSWORD") {
            Ok(v) => Some(v),
            Err(env::VarError::NotPresent) => None,
            Err(env::VarError::NotUnicode(_)) => {
                return Err("APP_PASSWORD is not valid UTF-8".to_string());
            }
        };
        config.app_password =
            resolve_app_password(password_file.as_deref(), password_env.as_deref())?;

        Ok(config)
    }

    /// Loads runtime config without reading initial seed credentials (for CLI subcommands).
    pub fn from_env_without_secrets() -> Self {
        let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(8080);
        let data_dir = PathBuf::from(env::var("DATA_DIR").unwrap_or_else(|_| "./data".to_string()));
        let static_dir =
            PathBuf::from(env::var("STATIC_DIR").unwrap_or_else(|_| "../client/dist".to_string()));
        let cookie_secure = env::var("COOKIE_SECURE")
            .map(|v| CookieSecureMode::from_env_str(&v))
            .unwrap_or(CookieSecureMode::Auto);
        let trust_proxy = env::var("TRUST_PROXY")
            .ok()
            .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes"));

        Self {
            host,
            port,
            data_dir,
            static_dir,
            cookie_secure,
            trust_proxy,
            app_username: None,
            app_password: None,
        }
    }

    /// Removes initial seed credentials from runtime config once startup seeding completes.
    pub fn clear_seed_credentials(&mut self) {
        self.app_username = None;
        self.app_password = None;
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("breaker-panel.db")
    }

    pub fn uploads_dir(&self) -> PathBuf {
        self.data_dir.join("uploads")
    }
}

#[cfg(test)]
mod tests {
    use super::resolve_app_password;
    use uuid::Uuid;

    #[test]
    fn resolve_app_password_errors_on_missing_file_even_if_env_set() {
        let missing = std::env::temp_dir().join(format!("home-ops-missing-pw-{}", Uuid::new_v4()));
        let missing_str = missing.to_string_lossy().to_string();
        let err = resolve_app_password(Some(&missing_str), Some("fallback-secret"))
            .expect_err("expected missing file error");
        assert!(err.contains("APP_PASSWORD_FILE"));
        assert!(err.contains(&missing_str));
        assert!(!err.contains("fallback-secret"));
    }

    #[test]
    fn resolve_app_password_errors_on_empty_or_newline_only_file() {
        let path = std::env::temp_dir().join(format!("home-ops-empty-pw-{}", Uuid::new_v4()));
        std::fs::write(&path, "\r\n\n").unwrap();
        let path_str = path.to_string_lossy().to_string();
        let err = resolve_app_password(Some(&path_str), None)
            .expect_err("expected empty file error");
        let _ = std::fs::remove_file(&path);
        assert!(err.contains("APP_PASSWORD_FILE"));
        assert!(err.contains("empty"));
    }

    #[test]
    fn resolve_app_password_reads_file_trims_newlines_and_prefers_it_over_env() {
        let path = std::env::temp_dir().join(format!("home-ops-valid-pw-{}", Uuid::new_v4()));
        std::fs::write(&path, "file-secret-123\r\n").unwrap();
        let path_str = path.to_string_lossy().to_string();
        let res = resolve_app_password(Some(&path_str), Some("env-secret-456")).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(res.as_deref(), Some("file-secret-123"));
    }

    #[test]
    fn resolve_app_password_falls_back_to_env_when_file_unset() {
        assert_eq!(
            resolve_app_password(None, Some("env-secret-456")).unwrap().as_deref(),
            Some("env-secret-456")
        );
        assert_eq!(
            resolve_app_password(Some("   "), Some("env-secret-456")).unwrap().as_deref(),
            Some("env-secret-456")
        );
        assert_eq!(resolve_app_password(None, None).unwrap(), None);
        assert_eq!(resolve_app_password(None, Some("")).unwrap(), None);
    }

    #[test]
    fn resolve_app_password_rejects_oversized_file_and_directory() {
        let dir = std::env::temp_dir().join(format!("home-ops-dir-pw-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let dir_str = dir.to_string_lossy().to_string();
        let dir_err = resolve_app_password(Some(&dir_str), None)
            .expect_err("expected directory error");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(dir_err.contains("not a regular file"), "unexpected: {dir_err}");

        let big = std::env::temp_dir().join(format!("home-ops-big-pw-{}", Uuid::new_v4()));
        std::fs::write(&big, "a".repeat(super::MAX_PASSWORD_FILE_BYTES + 1)).unwrap();
        let big_str = big.to_string_lossy().to_string();
        let big_err = resolve_app_password(Some(&big_str), None)
            .expect_err("expected oversized file error");
        let _ = std::fs::remove_file(&big);
        assert!(big_err.contains("exceeds maximum size"), "unexpected: {big_err}");
    }
}
