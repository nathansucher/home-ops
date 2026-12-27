use std::io::{BufRead, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use tokio::net::TcpListener;
use tokio::signal;
use tokio::sync::Semaphore;
use tracing_subscriber::EnvFilter;

use home_breaker_panel::auth::{
    hash_password, prune_expired_sessions, seed_initial_user_if_configured, validate_password,
    validate_username,
};
use home_breaker_panel::config::Config;
use home_breaker_panel::{build_router, db, AppState};

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();

    if args.get(1).map(String::as_str) == Some("--healthcheck") {
        let config = Config::from_env_without_secrets();
        return run_healthcheck(&config.host, config.port);
    }

    if args.get(1).map(String::as_str) == Some("reset-password") {
        let config = Config::from_env_without_secrets();
        return match handle_reset_password_cli(&config, &args[2..]).await {
            Ok(true) => {
                println!(
                    "Password updated and existing sessions cleared ({}).",
                    config.db_path().display()
                );
                ExitCode::SUCCESS
            }
            Ok(false) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("Failed to reset password: {err}");
                ExitCode::FAILURE
            }
        };
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("home_breaker_panel=info,tower_http=info")),
        )
        .init();

    let mut config = match Config::from_env() {
        Ok(cfg) => cfg,
        Err(err) => {
            tracing::error!(error = %err, "Invalid configuration");
            return ExitCode::FAILURE;
        }
    };

    if let Err(err) = tokio::fs::create_dir_all(config.uploads_dir()).await {
        tracing::error!(error = %err, dir = %config.uploads_dir().display(), "Failed to create data directory");
        return ExitCode::FAILURE;
    }

    cleanup_orphaned_temp_files(&config).await;

    let pool = match db::init_pool(&config.db_path()).await {
        Ok(pool) => pool,
        Err(err) => {
            tracing::error!(error = %err, path = %config.db_path().display(), "Failed to initialize SQLite database");
            return ExitCode::FAILURE;
        }
    };

    harden_data_permissions(&config);

    let hash_semaphore = Arc::new(Semaphore::new(4));
    if let Err(err) = seed_initial_user_if_configured(&pool, &config, hash_semaphore.clone()).await {
        tracing::error!(error = %err, "Failed to seed initial user");
        return ExitCode::FAILURE;
    }
    // Remove initial plaintext seed credentials from runtime config once startup seeding completes.
    config.clear_seed_credentials();

    let mut state = AppState::new(pool, config.clone());
    state.hash_semaphore = hash_semaphore;

    match prune_expired_sessions(&state.pool).await {
        Ok(removed) if removed > 0 => {
            tracing::info!(removed, "Pruned expired sessions on startup");
        }
        Ok(_) => {}
        Err(err) => tracing::warn!(error = %err, "Failed to prune expired sessions on startup"),
    }

    let addr: SocketAddr = match format!("{}:{}", config.host, config.port).parse() {
        Ok(addr) => addr,
        Err(err) => {
            tracing::error!(error = %err, "Invalid bind address");
            return ExitCode::FAILURE;
        }
    };

    let listener = match TcpListener::bind(addr).await {
        Ok(listener) => listener,
        Err(err) => {
            tracing::error!(error = %err, %addr, "Failed to bind TCP listener");
            return ExitCode::FAILURE;
        }
    };

    tracing::info!(%addr, data_dir = %config.data_dir.display(), "Home Ops server listening");

    let digest_pool = state.pool.clone();
    let digest_client = state.http_client.clone();
    let digest_lock = state.digest_lock.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(15 * 60));
        // Skip immediate tick on startup so startup stays fast and quiet.
        interval.tick().await;
        loop {
            interval.tick().await;
            let summary = home_breaker_panel::domain::notifications::run_due_digests(
                &digest_pool,
                &digest_client,
                &digest_lock,
                false,
            )
            .await;
            if summary.channels_sent > 0 || summary.channels_failed > 0 {
                tracing::info!(
                    sent = summary.channels_sent,
                    failed = summary.channels_failed,
                    skipped = summary.channels_skipped,
                    "Completed scheduled notification digest run"
                );
            }
        }
    });

    let app = build_router(state);
    if let Err(err) = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
        .with_graceful_shutdown(shutdown_signal())
        .await
    {
        tracing::error!(error = %err, "Server exited with error");
        return ExitCode::FAILURE;
    }

    ExitCode::SUCCESS
}

fn run_healthcheck(host: &str, port: u16) -> ExitCode {
    let connect_host = match host.trim() {
        "" | "0.0.0.0" => "127.0.0.1",
        "::" | "[::]" => "[::1]",
        other => other,
    };
    let addr: SocketAddr = match format!("{connect_host}:{port}").parse() {
        Ok(a) => a,
        Err(_) => return ExitCode::FAILURE,
    };

    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_secs(3)) else {
        return ExitCode::FAILURE;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

    let req = format!(
        "GET /api/health HTTP/1.1\r\nHost: {connect_host}:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return ExitCode::FAILURE;
    }

    let mut buf = [0u8; 256];
    let Ok(n) = stream.read(&mut buf) else {
        return ExitCode::FAILURE;
    };
    let head = String::from_utf8_lossy(&buf[..n]);
    if head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200") {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

async fn cleanup_orphaned_temp_files(config: &Config) {
    let targets = [
        (config.data_dir.clone(), [".tmp-export-", ".tmp-import-"].as_slice()),
        (config.uploads_dir(), [".tmp-restore-"].as_slice()),
    ];

    for (dir, prefixes) in targets {
        let Ok(mut rd) = tokio::fs::read_dir(&dir).await else {
            continue;
        };
        while let Ok(Some(entry)) = rd.next_entry().await {
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if prefixes.iter().any(|p| name_str.starts_with(p))
                && let Ok(meta) = entry.metadata().await
                && meta.is_file()
            {
                let _ = tokio::fs::remove_file(entry.path()).await;
            }
        }
    }
}

fn harden_data_permissions(config: &Config) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for dir in [&config.data_dir, &config.uploads_dir()] {
            if let Err(err) = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            {
                tracing::warn!(error = %err, path = %dir.display(), "Failed setting 0700 directory permissions");
            }
        }
        let db = config.db_path();
        for suffix in ["", "-wal", "-shm"] {
            let p = Path::new(&format!("{}{}", db.display(), suffix)).to_path_buf();
            if p.exists()
                && let Err(err) =
                    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600))
            {
                tracing::warn!(error = %err, path = %p.display(), "Failed setting 0600 file permissions");
            }
        }
    }
    #[cfg(not(unix))]
    let _ = config;
}

const RESET_PASSWORD_USAGE: &str =
    "Usage: home-breaker-panel reset-password <username> [--password-stdin] [--create]";

#[derive(Debug, PartialEq, Eq)]
struct ResetPasswordArgs<'a> {
    help: bool,
    create_if_missing: bool,
    password_stdin: bool,
    username: &'a str,
    password_arg: Option<&'a str>,
}

fn parse_reset_password_args(args: &[String]) -> Result<ResetPasswordArgs<'_>, String> {
    let mut create_if_missing = false;
    let mut password_stdin = false;
    let mut positional: Vec<&str> = Vec::new();
    let mut end_of_flags = false;

    for arg in args {
        if !end_of_flags && arg == "--" {
            end_of_flags = true;
            continue;
        }
        if !end_of_flags {
            match arg.as_str() {
                "-h" | "--help" => {
                    return Ok(ResetPasswordArgs {
                        help: true,
                        create_if_missing: false,
                        password_stdin: false,
                        username: "",
                        password_arg: None,
                    });
                }
                "--create" => {
                    create_if_missing = true;
                    continue;
                }
                "--password-stdin" => {
                    password_stdin = true;
                    continue;
                }
                flag if flag.starts_with('-') && flag != "-" => {
                    let display_flag = flag.split_once('=').map_or(flag, |(name, _)| name);
                    return Err(format!("Unknown flag '{display_flag}'. {RESET_PASSWORD_USAGE}"));
                }
                _ => {}
            }
        }
        positional.push(arg.as_str());
    }

    if positional.is_empty() || positional.len() > 2 || (password_stdin && positional.len() != 1) {
        return Err(RESET_PASSWORD_USAGE.to_string());
    }

    Ok(ResetPasswordArgs {
        help: false,
        create_if_missing,
        password_stdin,
        username: positional[0],
        password_arg: positional.get(1).copied(),
    })
}

async fn handle_reset_password_cli(config: &Config, args: &[String]) -> Result<bool, String> {
    let parsed = parse_reset_password_args(args)?;
    if parsed.help {
        println!("{RESET_PASSWORD_USAGE}");
        return Ok(false);
    }

    // Validate username and DB existence before prompting or reading stdin.
    validate_username(parsed.username).map_err(|e| e.to_string())?;
    if !parsed.create_if_missing && !config.db_path().exists() {
        return Err(format!(
            "Database not found at '{}' (set DATA_DIR or pass --create)",
            config.db_path().display()
        ));
    }

    let raw_password = if let Some(arg_pw) = parsed.password_arg {
        eprintln!(
            "Warning: passing passwords as CLI arguments exposes them in process listings; prefer --password-stdin."
        );
        arg_pw.to_string()
    } else {
        if !parsed.password_stdin {
            eprint!("Enter new password: ");
            let _ = std::io::stderr().flush();
        }
        let mut line = String::new();
        std::io::stdin()
            .lock()
            .read_line(&mut line)
            .map_err(|e| format!("read password from stdin: {e}"))?;
        line.trim_end_matches(&['\r', '\n'][..]).to_string()
    };

    validate_password(&raw_password).map_err(|e| e.to_string())?;

    let result = run_reset_password(config, parsed.username, &raw_password).await;
    if config.db_path().exists() {
        harden_data_permissions(config);
    }
    result?;
    Ok(true)
}

async fn run_reset_password(
    config: &Config,
    raw_username: &str,
    raw_password: &str,
) -> Result<(), String> {
    let username = validate_username(raw_username).map_err(|e| e.to_string())?;
    validate_password(raw_password).map_err(|e| e.to_string())?;

    std::fs::create_dir_all(config.uploads_dir())
        .map_err(|e| format!("create data dir: {e}"))?;

    let pool = db::init_pool(&config.db_path())
        .await
        .map_err(|e| format!("init db: {e}"))?;

    // Check target existence before paying Argon2id hashing cost.
    let existing_household: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM household_users WHERE LOWER(username) = LOWER(?)",
    )
    .bind(&username)
    .fetch_optional(&pool)
    .await
    .map_err(|e| e.to_string())?;

    if existing_household.is_none()
        && let Some((owner_name,)) =
            sqlx::query_as::<_, (String,)>("SELECT username FROM auth_user WHERE id = 1")
                .fetch_optional(&pool)
                .await
                .map_err(|e| e.to_string())?
        && !owner_name.eq_ignore_ascii_case(&username)
    {
        return Err(format!(
            "No user found named '{username}' (existing owner account is '{owner_name}')"
        ));
    }

    let semaphore = Arc::new(Semaphore::new(1));
    let password_hash = hash_password(raw_password.to_string(), semaphore)
        .await
        .map_err(|e| e.to_string())?;
    let now = Utc::now().to_rfc3339();

    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let existing_household: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM household_users WHERE LOWER(username) = LOWER(?)",
    )
    .bind(&username)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    if let Some((hh_id,)) = existing_household {
        sqlx::query(
            "UPDATE household_users SET password_hash = ?, is_active = 1, updated_at = ? WHERE id = ?",
        )
        .bind(&password_hash)
        .bind(&now)
        .bind(&hh_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query("DELETE FROM household_sessions WHERE user_id = ?")
            .bind(&hh_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    } else {
        let existing_owner: Option<(String,)> =
            sqlx::query_as("SELECT username FROM auth_user WHERE id = 1")
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        if let Some((owner_name,)) = existing_owner
            && !owner_name.eq_ignore_ascii_case(&username)
        {
            return Err(format!(
                "No user found named '{username}' (existing owner account is '{owner_name}')"
            ));
        }

        sqlx::query(
            r#"
            INSERT INTO auth_user (id, username, password_hash, created_at, updated_at)
            VALUES (1, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                username = excluded.username,
                password_hash = excluded.password_hash,
                updated_at = excluded.updated_at
            "#,
        )
        .bind(&username)
        .bind(&password_hash)
        .bind(&now)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query("DELETE FROM auth_sessions")
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }

    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sigterm) = signal::unix::signal(signal::unix::SignalKind::terminate()) {
            sigterm.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use home_breaker_panel::config::CookieSecureMode;
    use uuid::Uuid;

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn parse_reset_password_args_rejects_unknown_flags() {
        for bad in [
            vec!["admin", "--stdin"],
            vec!["--bogus", "admin"],
            vec!["admin", "-x"],
            vec!["--password", "admin"],
        ] {
            let err = parse_reset_password_args(&args(&bad)).expect_err("expected unknown flag error");
            assert!(err.contains("Unknown flag"), "unexpected error: {err}");
            assert!(err.contains("Usage:"), "missing usage hint: {err}");
        }

        let redacted_raw = args(&["admin", "--password=SuperSecret123!"]);
        let redacted_err = parse_reset_password_args(&redacted_raw).expect_err("expected unknown flag error");
        assert!(redacted_err.contains("Unknown flag '--password'"));
        assert!(!redacted_err.contains("SuperSecret123!"));
    }

    #[test]
    fn parse_reset_password_args_enforces_positional_counts() {
        assert!(parse_reset_password_args(&args(&[])).is_err());
        assert!(parse_reset_password_args(&args(&["admin", "--password-stdin", "extra"])).is_err());
        assert!(parse_reset_password_args(&args(&["admin", "pw1", "pw2"])).is_err());
    }

    #[test]
    fn parse_reset_password_args_accepts_valid_forms_and_double_dash() {
        let stdin_raw = args(&["admin", "--password-stdin"]);
        let stdin_case = parse_reset_password_args(&stdin_raw).unwrap();
        assert_eq!(stdin_case.username, "admin");
        assert!(stdin_case.password_stdin);
        assert!(!stdin_case.create_if_missing);
        assert!(stdin_case.password_arg.is_none());

        let create_raw = args(&["--create", "admin", "--password-stdin"]);
        let create_case = parse_reset_password_args(&create_raw).unwrap();
        assert_eq!(create_case.username, "admin");
        assert!(create_case.create_if_missing);
        assert!(create_case.password_stdin);

        let dash_raw = args(&["admin", "--", "-weirdpass-"]);
        let dash_pw = parse_reset_password_args(&dash_raw).unwrap();
        assert_eq!(dash_pw.username, "admin");
        assert_eq!(dash_pw.password_arg, Some("-weirdpass-"));

        let help_raw = args(&["--help"]);
        let help_case = parse_reset_password_args(&help_raw).unwrap();
        assert!(help_case.help);
    }

    #[tokio::test]
    async fn run_reset_password_validates_before_creating_db() {
        let dir = std::env::temp_dir().join(format!("home-ops-cli-test-{}", Uuid::new_v4()));
        let cfg = Config {
            host: "127.0.0.1".to_string(),
            port: 8080,
            data_dir: dir.clone(),
            static_dir: dir.clone(),
            cookie_secure: CookieSecureMode::Auto,
            trust_proxy: false,
            app_username: None,
            app_password: None,
        };

        assert!(run_reset_password(&cfg, "admin", "short").await.is_err());
        assert!(run_reset_password(&cfg, " ", "ValidPass123!").await.is_err());
        assert!(!cfg.db_path().exists(), "DB should not be created on invalid input");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
