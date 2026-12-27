use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::AuthSession;
use crate::domain::maintenance_schedule::validate_enum;
use crate::domain::notifications::{
    build_digest, record_channel_result, run_due_digests, send_channel_notification,
    validate_notification_url, DigestCounts, DigestPayload, DigestRunSummary,
    NotificationChannelRow, VALID_CHANNEL_TYPES,
};
use crate::domain::validation::{validate_max_len, MAX_NAME_LEN};
use crate::error::AppError;
use crate::routes::OkResponse;
use crate::AppState;

#[derive(Debug, Clone, Serialize)]
pub struct NotificationChannelDto {
    pub id: String,
    pub name: String,
    pub channel_type: String,
    pub endpoint_url: String,
    pub has_auth_token: bool,
    pub has_user_key: bool,
    pub is_enabled: bool,
    pub notify_overdue: bool,
    pub notify_due_soon_days: i64,
    pub notify_warranty_days: i64,
    pub notify_low_stock: bool,
    pub digest_interval_hours: i64,
    pub last_sent_at: Option<String>,
    pub last_status: String,
    pub last_error: String,
    pub created_at: String,
    pub updated_at: String,
}

impl From<NotificationChannelRow> for NotificationChannelDto {
    fn from(r: NotificationChannelRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            channel_type: r.channel_type,
            endpoint_url: r.endpoint_url,
            has_auth_token: !r.auth_token.is_empty(),
            has_user_key: !r.user_key.is_empty(),
            is_enabled: r.is_enabled != 0,
            notify_overdue: r.notify_overdue != 0,
            notify_due_soon_days: r.notify_due_soon_days,
            notify_warranty_days: r.notify_warranty_days,
            notify_low_stock: r.notify_low_stock != 0,
            digest_interval_hours: r.digest_interval_hours,
            last_sent_at: r.last_sent_at,
            last_status: r.last_status,
            last_error: r.last_error,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct UpsertNotificationChannelPayload {
    pub name: String,
    pub channel_type: String,
    pub endpoint_url: String,
    #[serde(default)]
    pub auth_token: String,
    #[serde(default)]
    pub clear_auth_token: bool,
    #[serde(default)]
    pub user_key: String,
    #[serde(default)]
    pub clear_user_key: bool,
    #[serde(default = "default_true")]
    pub is_enabled: bool,
    #[serde(default = "default_true")]
    pub notify_overdue: bool,
    #[serde(default = "default_due_days")]
    pub notify_due_soon_days: i64,
    #[serde(default = "default_warranty_days")]
    pub notify_warranty_days: i64,
    #[serde(default = "default_true")]
    pub notify_low_stock: bool,
    #[serde(default = "default_interval_hours")]
    pub digest_interval_hours: i64,
}

fn default_true() -> bool {
    true
}
fn default_due_days() -> i64 {
    7
}
fn default_warranty_days() -> i64 {
    30
}
fn default_interval_hours() -> i64 {
    24
}

fn validate_channel_payload(
    payload: &UpsertNotificationChannelPayload,
    effective_token: &str,
    effective_user_key: &str,
) -> Result<String, AppError> {
    let name = payload.name.trim();
    if name.is_empty() {
        return Err(AppError::BadRequest("Channel name is required".to_string()));
    }
    validate_max_len(name, MAX_NAME_LEN, "Channel name")?;
    validate_enum(&payload.channel_type, VALID_CHANNEL_TYPES, "channel_type")?;
    let endpoint_url = validate_notification_url(&payload.endpoint_url)?;
    validate_max_len(effective_token, 500, "Auth token")?;
    validate_max_len(effective_user_key, 200, "User key")?;

    if !effective_token.is_empty() {
        if effective_token.chars().any(char::is_control) {
            return Err(AppError::BadRequest(
                "Auth token must not contain control characters".to_string(),
            ));
        }
        if matches!(payload.channel_type.as_str(), "ntfy" | "webhook")
            && reqwest::header::HeaderValue::from_str(&format!("Bearer {effective_token}")).is_err()
        {
            return Err(AppError::BadRequest(
                "Auth token contains characters not allowed in HTTP headers".to_string(),
            ));
        }
    }

    if payload.channel_type == "pushover"
        && (effective_token.is_empty() || effective_user_key.is_empty())
    {
        return Err(AppError::BadRequest(
            "Pushover requires both an app token and a user key".to_string(),
        ));
    }

    if !(0..=90).contains(&payload.notify_due_soon_days) {
        return Err(AppError::BadRequest(
            "notify_due_soon_days must be between 0 and 90".to_string(),
        ));
    }
    if !(0..=180).contains(&payload.notify_warranty_days) {
        return Err(AppError::BadRequest(
            "notify_warranty_days must be between 0 and 180".to_string(),
        ));
    }
    if !(1..=168).contains(&payload.digest_interval_hours) {
        return Err(AppError::BadRequest(
            "digest_interval_hours must be between 1 and 168".to_string(),
        ));
    }
    Ok(endpoint_url)
}

async fn fetch_channel_row(
    pool: &sqlx::SqlitePool,
    id: &str,
) -> Result<NotificationChannelRow, AppError> {
    sqlx::query_as::<_, NotificationChannelRow>(
        "SELECT * FROM notification_channels WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("Notification channel '{id}' not found")))
}

pub async fn list_channels(
    State(state): State<AppState>,
    _session: AuthSession,
) -> Result<Json<Vec<NotificationChannelDto>>, AppError> {
    let rows = sqlx::query_as::<_, NotificationChannelRow>(
        "SELECT * FROM notification_channels ORDER BY LOWER(name) ASC",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

pub async fn create_channel(
    State(state): State<AppState>,
    _session: AuthSession,
    Json(payload): Json<UpsertNotificationChannelPayload>,
) -> Result<(StatusCode, Json<NotificationChannelDto>), AppError> {
    let auth_token = payload.auth_token.trim();
    let user_key = payload.user_key.trim();
    let endpoint_url = validate_channel_payload(&payload, auth_token, user_key)?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO notification_channels (
            id, name, channel_type, endpoint_url, auth_token, user_key,
            is_enabled, notify_overdue, notify_due_soon_days, notify_warranty_days,
            notify_low_stock, digest_interval_hours, last_sent_at, last_status, last_error,
            created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', '', ?, ?)
        "#,
    )
    .bind(&id)
    .bind(payload.name.trim())
    .bind(&payload.channel_type)
    .bind(&endpoint_url)
    .bind(payload.auth_token.trim())
    .bind(payload.user_key.trim())
    .bind(if payload.is_enabled { 1i64 } else { 0i64 })
    .bind(if payload.notify_overdue { 1i64 } else { 0i64 })
    .bind(payload.notify_due_soon_days)
    .bind(payload.notify_warranty_days)
    .bind(if payload.notify_low_stock { 1i64 } else { 0i64 })
    .bind(payload.digest_interval_hours)
    .bind(&now)
    .bind(&now)
    .execute(&state.pool)
    .await?;

    let row = fetch_channel_row(&state.pool, &id).await?;
    Ok((StatusCode::CREATED, Json(row.into())))
}

pub async fn update_channel(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
    Json(payload): Json<UpsertNotificationChannelPayload>,
) -> Result<Json<NotificationChannelDto>, AppError> {
    let existing = fetch_channel_row(&state.pool, &id).await?;
    let destination_changed = payload.endpoint_url.trim() != existing.endpoint_url
        || payload.channel_type != existing.channel_type;

    let next_token = if payload.clear_auth_token {
        String::new()
    } else if !payload.auth_token.trim().is_empty() {
        payload.auth_token.trim().to_string()
    } else if destination_changed {
        String::new()
    } else {
        existing.auth_token
    };

    let next_user_key = if payload.clear_user_key {
        String::new()
    } else if !payload.user_key.trim().is_empty() {
        payload.user_key.trim().to_string()
    } else if destination_changed {
        String::new()
    } else {
        existing.user_key
    };

    let endpoint_url = validate_channel_payload(&payload, &next_token, &next_user_key)?;

    let credentials_changed = !payload.auth_token.trim().is_empty()
        || payload.clear_auth_token
        || !payload.user_key.trim().is_empty()
        || payload.clear_user_key;

    let (next_last_status, next_last_error) = if destination_changed || credentials_changed {
        ("", "")
    } else {
        (existing.last_status.as_str(), existing.last_error.as_str())
    };

    let now = Utc::now().to_rfc3339();
    sqlx::query(
        r#"
        UPDATE notification_channels
        SET name = ?, channel_type = ?, endpoint_url = ?, auth_token = ?, user_key = ?,
            is_enabled = ?, notify_overdue = ?, notify_due_soon_days = ?, notify_warranty_days = ?,
            notify_low_stock = ?, digest_interval_hours = ?, last_status = ?, last_error = ?,
            updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(payload.name.trim())
    .bind(&payload.channel_type)
    .bind(&endpoint_url)
    .bind(&next_token)
    .bind(&next_user_key)
    .bind(if payload.is_enabled { 1i64 } else { 0i64 })
    .bind(if payload.notify_overdue { 1i64 } else { 0i64 })
    .bind(payload.notify_due_soon_days)
    .bind(payload.notify_warranty_days)
    .bind(if payload.notify_low_stock { 1i64 } else { 0i64 })
    .bind(payload.digest_interval_hours)
    .bind(next_last_status)
    .bind(next_last_error)
    .bind(&now)
    .bind(&id)
    .execute(&state.pool)
    .await?;

    let row = fetch_channel_row(&state.pool, &id).await?;
    Ok(Json(row.into()))
}

pub async fn delete_channel(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<OkResponse>, AppError> {
    let res = sqlx::query("DELETE FROM notification_channels WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound(format!(
            "Notification channel '{id}' not found"
        )));
    }
    Ok(Json(OkResponse { ok: true }))
}

pub async fn test_channel(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<NotificationChannelDto>, AppError> {
    let row = fetch_channel_row(&state.pool, &id).await?;
    let digest = build_digest(&state.pool, &row).await?.unwrap_or_else(|| DigestPayload {
        title: "Home Ops Test Notification".to_string(),
        message: "Your Home Ops notification channel is configured and working.".to_string(),
        generated_at: Utc::now().to_rfc3339(),
        counts: DigestCounts {
            overdue_tasks: 0,
            due_soon_tasks: 0,
            expiring_warranties: 0,
            low_stock_consumables: 0,
        },
    });
    let result = send_channel_notification(&state.http_client, &row, &digest).await;
    record_channel_result(&state.pool, &id, &result, false).await;
    let updated = fetch_channel_row(&state.pool, &id).await?;
    if let Err(err) = result {
        return Err(AppError::BadRequest(format!(
            "Notification test failed: {err}"
        )));
    }
    Ok(Json(updated.into()))
}

pub async fn run_digest_now(
    State(state): State<AppState>,
    _session: AuthSession,
) -> Result<Json<DigestRunSummary>, AppError> {
    let summary = run_due_digests(&state.pool, &state.http_client, &state.digest_lock, true).await;
    Ok(Json(summary))
}
