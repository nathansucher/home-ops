pub mod auth;
pub mod config;
pub mod db;
pub mod domain;
pub mod error;
pub mod models;
pub mod routes;

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::header::{
    CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE, REFERRER_POLICY,
    STRICT_TRANSPORT_SECURITY, X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS,
};
use axum::http::{HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{get, post, put};
use axum::Router;
use sqlx::SqlitePool;
use tokio::sync::{Mutex, Semaphore};
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::timeout::TimeoutLayer;
use tower_http::trace::TraceLayer;

use crate::auth::csrf::csrf_middleware;
use crate::auth::rate_limit::RateLimiter;
use crate::auth::{should_set_secure_cookie, AuthSession};
use crate::config::Config;
use crate::error::AppError;

#[derive(Clone)]
pub struct AppState {
    pub pool: SqlitePool,
    pub config: Config,
    pub rate_limiter: Arc<RateLimiter>,
    pub share_rate_limiter: Arc<RateLimiter>,
    pub hash_semaphore: Arc<Semaphore>,
    pub backup_lock: Arc<Mutex<()>>,
    pub digest_lock: Arc<Mutex<()>>,
    pub http_client: reqwest::Client,
}

impl AppState {
    pub fn new(pool: SqlitePool, config: Config) -> Self {
        Self::with_rate_limit(pool, config, 5, Duration::from_secs(60))
    }

    pub fn with_rate_limit(
        pool: SqlitePool,
        config: Config,
        max_attempts: usize,
        window: Duration,
    ) -> Self {
        let http_client = reqwest::Client::builder()
            .no_proxy()
            .dns_resolver(Arc::new(crate::domain::notifications::SafeDnsResolver))
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .user_agent(concat!("home-ops/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("failed to build notification HTTP client");

        Self {
            pool,
            config,
            rate_limiter: Arc::new(RateLimiter::new(max_attempts, window)),
            share_rate_limiter: Arc::new(RateLimiter::new(60, Duration::from_secs(60))),
            hash_semaphore: Arc::new(Semaphore::new(4)),
            backup_lock: Arc::new(Mutex::new(())),
            digest_lock: Arc::new(Mutex::new(())),
            http_client,
        }
    }
}

async fn require_auth_middleware(_session: AuthSession, req: Request, next: Next) -> Response {
    next.run(req).await
}

async fn require_member_write_middleware(
    session: AuthSession,
    req: Request,
    next: Next,
) -> Result<Response, AppError> {
    if !matches!(session.role.as_str(), "admin" | "member")
        && !matches!(
            *req.method(),
            Method::GET | Method::HEAD | Method::OPTIONS
        )
    {
        return Err(AppError::Forbidden(
            "Viewer accounts have read-only access".to_string(),
        ));
    }
    Ok(next.run(req).await)
}

async fn require_admin_middleware(
    session: AuthSession,
    req: Request,
    next: Next,
) -> Result<Response, AppError> {
    if session.role != "admin" {
        return Err(AppError::Forbidden(
            "Administrator access required".to_string(),
        ));
    }
    Ok(next.run(req).await)
}

async fn security_headers_middleware(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let is_api = req.uri().path().starts_with("/api/");
    let secure_transport = should_set_secure_cookie(
        state.config.cookie_secure,
        req.headers(),
        state.config.trust_proxy,
    );

    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();

    headers
        .entry(X_CONTENT_TYPE_OPTIONS)
        .or_insert_with(|| HeaderValue::from_static("nosniff"));
    headers
        .entry(X_FRAME_OPTIONS)
        .or_insert_with(|| HeaderValue::from_static("DENY"));
    headers
        .entry(REFERRER_POLICY)
        .or_insert_with(|| HeaderValue::from_static("no-referrer"));
    headers
        .entry("permissions-policy")
        .or_insert_with(|| {
            HeaderValue::from_static(
                "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
            )
        });
    headers.entry(CONTENT_SECURITY_POLICY).or_insert_with(|| {
        HeaderValue::from_static(
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
        )
    });

    if is_api {
        headers
            .entry(CACHE_CONTROL)
            .or_insert_with(|| HeaderValue::from_static("no-store"));
    } else if headers
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.starts_with("text/html"))
    {
        // Revalidate index.html so browsers pick up new hashed asset bundles after an upgrade.
        headers
            .entry(CACHE_CONTROL)
            .or_insert_with(|| HeaderValue::from_static("no-cache"));
    }

    if secure_transport {
        headers.entry(STRICT_TRANSPORT_SECURITY).or_insert_with(|| {
            HeaderValue::from_static("max-age=31536000; includeSubDomains")
        });
    }

    resp
}

pub fn build_router(state: AppState) -> Router {
    let public_auth_write = Router::new()
        .route("/auth/setup", post(routes::auth::setup))
        .route("/auth/login", post(routes::auth::login))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(RequestBodyLimitLayer::new(16 * 1024));

    let public_routes = Router::new()
        .route("/health", get(routes::health::health))
        .route("/auth/status", get(routes::auth::status))
        .route("/auth/logout", post(routes::auth::logout))
        .route("/public/share/{token}", get(routes::shares::get_public_share))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(RequestBodyLimitLayer::new(64 * 1024));

    let protected_self_auth = Router::new()
        .route("/auth/password", post(routes::auth::change_password))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_auth_middleware,
        ))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(RequestBodyLimitLayer::new(64 * 1024));

    let protected_standard = Router::new()
        .route(
            "/panels",
            get(routes::panels::list).post(routes::panels::create),
        )
        .route(
            "/panels/{id}",
            get(routes::panels::get)
                .put(routes::panels::update)
                .delete(routes::panels::delete),
        )
        .route("/panels/{id}/photo", axum::routing::delete(routes::panels::delete_photo))
        .route("/panels/{id}/breakers", post(routes::breakers::create))
        .route(
            "/breakers/{id}",
            put(routes::breakers::update).delete(routes::breakers::delete),
        )
        .route("/breakers/{id}/loads", get(routes::breakers::get_loads))
        .route(
            "/panels/{id}/accessories",
            post(routes::accessories::create),
        )
        .route(
            "/accessories/{id}",
            put(routes::accessories::update).delete(routes::accessories::delete),
        )
        .route(
            "/outlet-accessory-catalog",
            get(routes::outlet_accessories::catalog),
        )
        .route(
            "/fixtures/{id}/accessories",
            post(routes::outlet_accessories::create),
        )
        .route(
            "/outlet-accessories/{id}",
            put(routes::outlet_accessories::update).delete(routes::outlet_accessories::delete),
        )
        .route(
            "/floors",
            get(routes::floors::list).post(routes::floors::create),
        )
        .route(
            "/floors/{id}",
            get(routes::floors::get)
                .put(routes::floors::update)
                .delete(routes::floors::delete),
        )
        .route(
            "/floors/{id}/background",
            axum::routing::delete(routes::floors::delete_background),
        )
        .route("/floors/{id}/rooms", post(routes::rooms::create))
        .route(
            "/rooms/{id}",
            put(routes::rooms::update).delete(routes::rooms::delete),
        )
        .route("/floors/{id}/fixtures", post(routes::fixtures::create))
        .route(
            "/fixtures/{id}",
            put(routes::fixtures::update).delete(routes::fixtures::delete),
        )
        .route("/overview", get(routes::overview::get_overview))
        .route(
            "/maintenance/tasks",
            get(routes::maintenance::list_tasks).post(routes::maintenance::create_task),
        )
        .route(
            "/maintenance/tasks/{id}",
            get(routes::maintenance::get_task)
                .put(routes::maintenance::update_task)
                .delete(routes::maintenance::delete_task),
        )
        .route(
            "/maintenance/tasks/{id}/complete",
            post(routes::maintenance::complete_task),
        )
        .route(
            "/maintenance/logs/{id}",
            axum::routing::delete(routes::maintenance::delete_log),
        )
        .route(
            "/maintenance/templates",
            get(routes::maintenance::list_templates),
        )
        .route(
            "/maintenance/calendar.ics",
            get(routes::maintenance::export_calendar_ics),
        )
        .route(
            "/projects",
            get(routes::projects::list_projects).post(routes::projects::create_project),
        )
        .route(
            "/projects/{id}",
            get(routes::projects::get_project)
                .put(routes::projects::update_project)
                .delete(routes::projects::delete_project),
        )
        .route(
            "/projects/{id}/tasks",
            post(routes::projects::create_task),
        )
        .route(
            "/project-tasks/{id}",
            put(routes::projects::update_task).delete(routes::projects::delete_task),
        )
        .route(
            "/projects/{id}/expenses",
            post(routes::projects::create_expense),
        )
        .route(
            "/project-expenses/{id}",
            put(routes::projects::update_expense).delete(routes::projects::delete_expense),
        )
        .route(
            "/project-photos/{id}",
            axum::routing::delete(routes::projects::delete_photo),
        )
        .route(
            "/assets",
            get(routes::assets::list_assets).post(routes::assets::create_asset),
        )
        .route(
            "/assets/{id}",
            get(routes::assets::get_asset)
                .put(routes::assets::update_asset)
                .delete(routes::assets::delete_asset),
        )
        .route(
            "/assets/{id}/photo",
            axum::routing::delete(routes::assets::delete_photo),
        )
        .route(
            "/room-specs",
            get(routes::assets::list_room_specs).post(routes::assets::create_room_spec),
        )
        .route(
            "/room-specs/{id}",
            put(routes::assets::update_room_spec).delete(routes::assets::delete_room_spec),
        )
        .route(
            "/vendors",
            get(routes::vendors::list_vendors).post(routes::vendors::create_vendor),
        )
        .route(
            "/vendors/{id}",
            put(routes::vendors::update_vendor).delete(routes::vendors::delete_vendor),
        )
        .route("/documents", get(routes::documents::list_documents))
        .route(
            "/documents/{id}",
            put(routes::documents::update_document).delete(routes::documents::delete_document),
        )
        .route(
            "/documents/{id}/download",
            get(routes::documents::download_document),
        )
        .route("/system-pins", get(routes::system_pins::list_pins))
        .route(
            "/floors/{id}/system-pins",
            post(routes::system_pins::create_pin),
        )
        .route(
            "/system-pins/{id}",
            get(routes::system_pins::get_pin)
                .put(routes::system_pins::update_pin)
                .delete(routes::system_pins::delete_pin),
        )
        .route(
            "/system-pins/{id}/photo",
            axum::routing::delete(routes::system_pins::delete_photo),
        )
        .route(
            "/emergency-sheet",
            get(routes::system_pins::get_emergency_sheet),
        )
        .route("/timeline", get(routes::system_pins::get_timeline))
        .route("/analytics/spend", get(routes::overview::get_spend_analytics))
        .route(
            "/consumables",
            get(routes::consumables::list_consumables).post(routes::consumables::create_consumable),
        )
        .route(
            "/consumables/{id}",
            put(routes::consumables::update_consumable)
                .delete(routes::consumables::delete_consumable),
        )
        .route(
            "/consumables/{id}/adjust",
            post(routes::consumables::adjust_consumable),
        )
        .route("/search", get(routes::search::search))
        .route(
            "/upgrades",
            get(routes::upgrades::list).post(routes::upgrades::create),
        )
        .route(
            "/upgrades/{id}",
            get(routes::upgrades::get)
                .put(routes::upgrades::update)
                .delete(routes::upgrades::delete),
        )
        .route(
            "/upgrades/{id}/mappings",
            put(routes::upgrades::upsert_mappings),
        )
        .route(
            "/upgrades/{id}/mappings/{source_breaker_id}",
            axum::routing::delete(routes::upgrades::delete_source_mapping),
        )
        .route(
            "/upgrades/{id}/fixture-overrides",
            put(routes::upgrades::upsert_fixture_overrides),
        )
        .route(
            "/upgrades/{id}/carry-over-accessory",
            post(routes::upgrades::carry_over_accessory),
        )
        .route(
            "/upgrades/{id}/cutover-preview",
            get(routes::upgrades::cutover_preview),
        )
        .route(
            "/upgrades/{id}/cutover",
            post(routes::upgrades::execute_cutover),
        )
        .route(
            "/upgrades/{id}/revert",
            post(routes::upgrades::revert_cutover),
        )
        .route("/uploads/{filename}", get(routes::uploads::serve))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_member_write_middleware,
        ))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .layer(RequestBodyLimitLayer::new(1024 * 1024));

    let protected_admin = Router::new()
        .route(
            "/users",
            get(routes::users::list_users).post(routes::users::create_user),
        )
        .route(
            "/users/{id}",
            put(routes::users::update_user).delete(routes::users::delete_user),
        )
        .route(
            "/notifications/channels",
            get(routes::notifications::list_channels).post(routes::notifications::create_channel),
        )
        .route(
            "/notifications/channels/{id}",
            put(routes::notifications::update_channel)
                .delete(routes::notifications::delete_channel),
        )
        .route(
            "/notifications/channels/{id}/test",
            post(routes::notifications::test_channel),
        )
        .route(
            "/notifications/run-digest",
            post(routes::notifications::run_digest_now),
        )
        .route(
            "/share-links",
            get(routes::shares::list_share_links).post(routes::shares::create_share_link),
        )
        .route(
            "/share-links/{id}",
            axum::routing::delete(routes::shares::delete_share_link),
        )
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_admin_middleware,
        ))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .layer(RequestBodyLimitLayer::new(1024 * 1024));

    let protected_image_uploads = Router::new()
        .route("/panels/{id}/photo", post(routes::panels::upload_photo))
        .route(
            "/floors/{id}/background",
            post(routes::floors::upload_background),
        )
        .route(
            "/maintenance/logs/{id}/photo",
            post(routes::maintenance::upload_log_photo),
        )
        .route(
            "/projects/{id}/photos",
            post(routes::projects::upload_photo),
        )
        .route(
            "/assets/{id}/photo",
            post(routes::assets::upload_photo),
        )
        .route("/documents", post(routes::documents::upload_document))
        .route(
            "/system-pins/{id}/photo",
            post(routes::system_pins::upload_photo),
        )
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_member_write_middleware,
        ))
        .layer(DefaultBodyLimit::max(12 * 1024 * 1024))
        .layer(RequestBodyLimitLayer::new(12 * 1024 * 1024));

    let protected_backup_export = Router::new()
        .route("/backup/export", get(routes::backup::export))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_admin_middleware,
        ))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(RequestBodyLimitLayer::new(64 * 1024));

    let protected_backup_import = Router::new()
        .route("/backup/import", post(routes::backup::import))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_admin_middleware,
        ))
        .layer(DefaultBodyLimit::max(50 * 1024 * 1024))
        .layer(RequestBodyLimitLayer::new(50 * 1024 * 1024));

    let backup_api_router = Router::new()
        .merge(protected_backup_export)
        .merge(protected_backup_import)
        .layer(middleware::from_fn_with_state(state.clone(), csrf_middleware))
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            Duration::from_secs(180),
        ));

    let standard_api_router = Router::new()
        .merge(public_auth_write)
        .merge(public_routes)
        .merge(protected_self_auth)
        .merge(protected_standard)
        .merge(protected_admin)
        .merge(protected_image_uploads)
        .fallback(|| async { AppError::NotFound("API endpoint not found".to_string()) })
        .layer(middleware::from_fn_with_state(state.clone(), csrf_middleware))
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            Duration::from_secs(30),
        ));

    let api_router = standard_api_router.merge(backup_api_router);

    let mut router = Router::new().nest("/api", api_router);

    let static_dir = &state.config.static_dir;
    if static_dir.is_dir() {
        let index_file = static_dir.join("index.html");
        let serve_dir = ServeDir::new(static_dir).fallback(ServeFile::new(index_file));
        let static_router = Router::new()
            .fallback_service(serve_dir)
            .layer(TimeoutLayer::with_status_code(
                StatusCode::REQUEST_TIMEOUT,
                Duration::from_secs(30),
            ));
        router = router.fallback_service(static_router);
    }

    router
        .layer(middleware::from_fn_with_state(
            state.clone(),
            security_headers_middleware,
        ))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
