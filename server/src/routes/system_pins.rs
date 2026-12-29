use axum::extract::{Multipart, Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::Utc;
use sqlx::{FromRow, SqliteConnection, SqlitePool};
use uuid::Uuid;

use crate::auth::AuthSession;
use crate::domain::maintenance_schedule::validate_enum;
use crate::domain::upload_safety::{
    cleanup_upload_if_unreferenced, detect_image_magic, write_bytes_safely, MAX_UPLOAD_BYTES,
};
use crate::domain::validation::{
    validate_finite_coord, validate_max_len, MAX_NAME_LEN, MAX_NOTES_LEN,
};
use crate::error::AppError;
use crate::models::floor::RoomRow;
use crate::models::system_pin::{
    pin_type_allowed_for_layer, EmergencyPanelDto, EmergencySheetDto, SystemPinDto,
    SystemPinListQuery, TimelineEventDto, TimelineQuery, UpsertSystemPinPayload,
    VALID_PIN_TYPES, VALID_SYSTEM_LAYERS, VALID_TIMELINE_EVENT_TYPES,
};
use crate::models::vendor::VendorDto;
use crate::routes::rooms::{resolve_room_id, room_row_to_dto};
use crate::routes::{extract_multipart_file, normalize_opt, OkResponse};
use crate::AppState;

const SYSTEM_PIN_BY_ID_SQL: &str = r#"
SELECT
    sp.id, sp.floor_id, fl.name AS floor_name,
    sp.room_id, r.name AS room_name,
    sp.asset_id, a.name AS asset_name,
    sp.system_layer, sp.pin_type, sp.name, sp.x, sp.y,
    sp.is_emergency_shutoff, sp.photo_path, sp.notes,
    sp.created_at, sp.updated_at
FROM system_pins sp
JOIN floors fl ON fl.id = sp.floor_id
LEFT JOIN rooms r ON r.id = sp.room_id
LEFT JOIN assets a ON a.id = sp.asset_id
WHERE sp.id = ?
"#;

#[derive(Debug, FromRow)]
struct ExistsRow {
    #[allow(dead_code)]
    id: String,
}

#[derive(Debug, FromRow)]
struct RoomFloorRow {
    floor_id: String,
}

#[derive(Debug, FromRow)]
struct PhotoRow {
    photo_path: Option<String>,
}

#[derive(Debug, FromRow)]
struct PinFloorRow {
    floor_id: String,
}

#[derive(Debug, FromRow)]
struct TimelineMaintRow {
    id: String,
    task_id: String,
    title: String,
    category: String,
    completed_at: String,
    performed_by: String,
    actual_cost_cents: Option<i64>,
}

#[derive(Debug, FromRow)]
struct TimelineProjectRow {
    id: String,
    title: String,
    category: String,
    completed_at: Option<String>,
    target_end_date: Option<String>,
    updated_at: String,
    permit_number: String,
    spent_cents: i64,
}

#[derive(Debug, FromRow)]
struct TimelineProjectExpenseRow {
    id: String,
    project_id: String,
    project_title: String,
    title: String,
    vendor: String,
    amount_cents: i64,
    incurred_date: Option<String>,
    created_at: String,
}

#[derive(Debug, FromRow)]
struct TimelineUpgradeRow {
    id: String,
    name: String,
    source_panel_id: String,
    target_panel_id: String,
    completed_at: Option<String>,
    target_date: Option<String>,
    updated_at: String,
}

#[derive(Debug, FromRow)]
struct TimelineAssetRow {
    id: String,
    name: String,
    category: String,
    manufacturer: String,
    install_date: Option<String>,
    purchase_date: Option<String>,
    purchase_price_cents: Option<i64>,
}

#[derive(Debug, FromRow)]
struct TimelineDocRow {
    id: String,
    title: String,
    doc_type: String,
    created_at: String,
    asset_name: Option<String>,
}

async fn validate_pin_payload(
    conn: &mut SqliteConnection,
    floor_id: &str,
    payload: &UpsertSystemPinPayload,
    is_create: bool,
) -> Result<(Option<String>, Option<String>), AppError> {
    let name = payload.name.trim();
    if name.is_empty() {
        return Err(AppError::BadRequest("Pin name is required".to_string()));
    }
    validate_max_len(name, MAX_NAME_LEN, "Pin name")?;
    validate_max_len(&payload.notes, MAX_NOTES_LEN, "Notes")?;
    validate_enum(&payload.system_layer, VALID_SYSTEM_LAYERS, "system_layer")?;
    validate_enum(&payload.pin_type, VALID_PIN_TYPES, "pin_type")?;
    if !pin_type_allowed_for_layer(&payload.system_layer, &payload.pin_type) {
        return Err(AppError::BadRequest(format!(
            "Pin type '{}' is not valid for layer '{}'",
            payload.pin_type, payload.system_layer
        )));
    }
    validate_finite_coord(payload.x, "x")?;
    validate_finite_coord(payload.y, "y")?;

    let explicit_room_id = normalize_opt(payload.room_id.as_deref());
    let room_id = if !is_create && payload.auto_resolve_room == Some(true) {
        let room_rows = sqlx::query_as::<_, RoomRow>("SELECT * FROM rooms WHERE floor_id = ?")
            .bind(floor_id)
            .fetch_all(&mut *conn)
            .await?;
        let rooms: Vec<_> = room_rows.into_iter().map(room_row_to_dto).collect();
        resolve_room_id(&rooms, payload.x, payload.y)
    } else if let Some(rid) = explicit_room_id {
        let room = sqlx::query_as::<_, RoomFloorRow>("SELECT floor_id FROM rooms WHERE id = ?")
            .bind(&rid)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or_else(|| AppError::BadRequest(format!("Room '{rid}' not found")))?;
        if room.floor_id != floor_id {
            return Err(AppError::BadRequest(
                "Selected room does not belong to this floor".to_string(),
            ));
        }
        Some(rid)
    } else if is_create && payload.auto_resolve_room.unwrap_or(true) {
        let room_rows = sqlx::query_as::<_, RoomRow>("SELECT * FROM rooms WHERE floor_id = ?")
            .bind(floor_id)
            .fetch_all(&mut *conn)
            .await?;
        let rooms: Vec<_> = room_rows.into_iter().map(room_row_to_dto).collect();
        resolve_room_id(&rooms, payload.x, payload.y)
    } else {
        None
    };

    let asset_id = normalize_opt(payload.asset_id.as_deref());
    if let Some(ref aid) = asset_id {
        let found = sqlx::query_as::<_, ExistsRow>("SELECT id FROM assets WHERE id = ?")
            .bind(aid)
            .fetch_optional(&mut *conn)
            .await?;
        if found.is_none() {
            return Err(AppError::BadRequest(format!("Asset '{aid}' not found")));
        }
    }

    Ok((room_id, asset_id))
}

async fn fetch_pin_conn(
    conn: &mut SqliteConnection,
    id: &str,
) -> Result<SystemPinDto, AppError> {
    sqlx::query_as::<_, SystemPinDto>(SYSTEM_PIN_BY_ID_SQL)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("System pin '{id}' not found")))
}

pub async fn fetch_pin(pool: &SqlitePool, id: &str) -> Result<SystemPinDto, AppError> {
    let mut conn = pool.acquire().await?;
    fetch_pin_conn(&mut conn, id).await
}

pub async fn list_pins(
    State(state): State<AppState>,
    _session: AuthSession,
    Query(query): Query<SystemPinListQuery>,
) -> Result<Json<Vec<SystemPinDto>>, AppError> {
    let floor_id = normalize_opt(query.floor_id.as_deref());
    let system_layer = normalize_opt(query.system_layer.as_deref());
    if let Some(ref layer) = system_layer {
        validate_enum(layer, VALID_SYSTEM_LAYERS, "system_layer")?;
    }
    let emergency_only = matches!(
        query.emergency_only.as_deref(),
        Some("1") | Some("true") | Some("yes")
    );

    let items = sqlx::query_as::<_, SystemPinDto>(
        r#"
        SELECT
            sp.id, sp.floor_id, fl.name AS floor_name,
            sp.room_id, r.name AS room_name,
            sp.asset_id, a.name AS asset_name,
            sp.system_layer, sp.pin_type, sp.name, sp.x, sp.y,
            sp.is_emergency_shutoff, sp.photo_path, sp.notes,
            sp.created_at, sp.updated_at
        FROM system_pins sp
        JOIN floors fl ON fl.id = sp.floor_id
        LEFT JOIN rooms r ON r.id = sp.room_id
        LEFT JOIN assets a ON a.id = sp.asset_id
        WHERE (?1 IS NULL OR sp.floor_id = ?1)
          AND (?2 IS NULL OR sp.system_layer = ?2)
          AND (?3 = 0 OR sp.is_emergency_shutoff = 1)
        ORDER BY fl.level_order ASC, sp.system_layer ASC, sp.name ASC
        "#,
    )
    .bind(floor_id)
    .bind(system_layer)
    .bind(if emergency_only { 1i64 } else { 0i64 })
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(items))
}

pub async fn get_pin(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<SystemPinDto>, AppError> {
    Ok(Json(fetch_pin(&state.pool, &id).await?))
}

pub async fn create_pin(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(floor_id): AxumPath<String>,
    Json(payload): Json<UpsertSystemPinPayload>,
) -> Result<(StatusCode, Json<SystemPinDto>), AppError> {
    let mut conn = state.pool.acquire().await?;
    let floor_exists = sqlx::query_as::<_, ExistsRow>("SELECT id FROM floors WHERE id = ?")
        .bind(&floor_id)
        .fetch_optional(&mut *conn)
        .await?;
    if floor_exists.is_none() {
        return Err(AppError::NotFound(format!("Floor '{floor_id}' not found")));
    }

    let (room_id, asset_id) = validate_pin_payload(&mut conn, &floor_id, &payload, true).await?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO system_pins (
            id, floor_id, room_id, asset_id, system_layer, pin_type,
            name, x, y, is_emergency_shutoff, photo_path, notes, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(&floor_id)
    .bind(room_id)
    .bind(asset_id)
    .bind(&payload.system_layer)
    .bind(&payload.pin_type)
    .bind(payload.name.trim())
    .bind(payload.x)
    .bind(payload.y)
    .bind(if payload.is_emergency_shutoff { 1i64 } else { 0i64 })
    .bind(payload.notes.trim())
    .bind(&now)
    .bind(&now)
    .execute(&mut *conn)
    .await?;

    let pin = fetch_pin_conn(&mut conn, &id).await?;
    Ok((StatusCode::CREATED, Json(pin)))
}

pub async fn update_pin(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
    Json(payload): Json<UpsertSystemPinPayload>,
) -> Result<Json<SystemPinDto>, AppError> {
    let mut conn = state.pool.acquire().await?;
    let existing = sqlx::query_as::<_, PinFloorRow>("SELECT floor_id FROM system_pins WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("System pin '{id}' not found")))?;

    let (room_id, asset_id) =
        validate_pin_payload(&mut conn, &existing.floor_id, &payload, false).await?;
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        UPDATE system_pins
        SET room_id = ?, asset_id = ?, system_layer = ?, pin_type = ?,
            name = ?, x = ?, y = ?, is_emergency_shutoff = ?, notes = ?, updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(room_id)
    .bind(asset_id)
    .bind(&payload.system_layer)
    .bind(&payload.pin_type)
    .bind(payload.name.trim())
    .bind(payload.x)
    .bind(payload.y)
    .bind(if payload.is_emergency_shutoff { 1i64 } else { 0i64 })
    .bind(payload.notes.trim())
    .bind(&now)
    .bind(&id)
    .execute(&mut *conn)
    .await?;

    let pin = fetch_pin_conn(&mut conn, &id).await?;
    Ok(Json(pin))
}

pub async fn delete_pin(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<OkResponse>, AppError> {
    let _guard = state.backup_lock.lock().await;
    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;
    let existing = sqlx::query_as::<_, PhotoRow>("SELECT photo_path FROM system_pins WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("System pin '{id}' not found")))?;

    sqlx::query("DELETE FROM system_pins WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    if let Some(photo) = existing.photo_path {
        cleanup_upload_if_unreferenced(&state.pool, &state.config.uploads_dir(), &photo).await;
    }

    Ok(Json(OkResponse { ok: true }))
}

pub async fn upload_photo(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
    multipart: Multipart,
) -> Result<Json<SystemPinDto>, AppError> {
    let bytes = extract_multipart_file(multipart, "file", MAX_UPLOAD_BYTES).await?;
    let detected = detect_image_magic(&bytes)?;

    let _guard = state.backup_lock.lock().await;
    let existing = sqlx::query_as::<_, PhotoRow>("SELECT photo_path FROM system_pins WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("System pin '{id}' not found")))?;

    let uploads_dir = state.config.uploads_dir();
    tokio::fs::create_dir_all(&uploads_dir)
        .await
        .map_err(AppError::internal)?;
    let filename = format!("pin-{}.{}", Uuid::new_v4(), detected.extension);
    write_bytes_safely(&uploads_dir.join(&filename), &bytes).await?;

    let now = Utc::now().to_rfc3339();
    let res = sqlx::query("UPDATE system_pins SET photo_path = ?, updated_at = ? WHERE id = ?")
        .bind(&filename)
        .bind(&now)
        .bind(&id)
        .execute(&state.pool)
        .await;

    match res {
        Ok(done) if done.rows_affected() > 0 => {}
        Ok(_) => {
            let _ = tokio::fs::remove_file(uploads_dir.join(&filename)).await;
            return Err(AppError::NotFound(format!("System pin '{id}' not found")));
        }
        Err(err) => {
            let _ = tokio::fs::remove_file(uploads_dir.join(&filename)).await;
            return Err(err.into());
        }
    }

    if let Some(old) = existing.photo_path {
        cleanup_upload_if_unreferenced(&state.pool, &uploads_dir, &old).await;
    }

    Ok(Json(fetch_pin(&state.pool, &id).await?))
}

pub async fn delete_photo(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<SystemPinDto>, AppError> {
    let _guard = state.backup_lock.lock().await;
    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;
    let existing = sqlx::query_as::<_, PhotoRow>("SELECT photo_path FROM system_pins WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("System pin '{id}' not found")))?;

    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE system_pins SET photo_path = NULL, updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    if let Some(old) = existing.photo_path {
        cleanup_upload_if_unreferenced(&state.pool, &state.config.uploads_dir(), &old).await;
    }

    Ok(Json(fetch_pin(&state.pool, &id).await?))
}

pub async fn get_emergency_sheet(
    State(state): State<AppState>,
    _session: AuthSession,
) -> Result<Json<EmergencySheetDto>, AppError> {
    let shutoff_pins = sqlx::query_as::<_, SystemPinDto>(
        r#"
        SELECT
            sp.id, sp.floor_id, fl.name AS floor_name,
            sp.room_id, r.name AS room_name,
            sp.asset_id, a.name AS asset_name,
            sp.system_layer, sp.pin_type, sp.name, sp.x, sp.y,
            sp.is_emergency_shutoff, sp.photo_path, sp.notes,
            sp.created_at, sp.updated_at
        FROM system_pins sp
        JOIN floors fl ON fl.id = sp.floor_id
        LEFT JOIN rooms r ON r.id = sp.room_id
        LEFT JOIN assets a ON a.id = sp.asset_id
        WHERE sp.is_emergency_shutoff = 1
        ORDER BY sp.system_layer ASC, fl.level_order ASC, sp.name ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let main_panels = sqlx::query_as::<_, EmergencyPanelDto>(
        r#"
        SELECT id, name, location, panel_role, main_amperage, voltage, photo_path
        FROM panels
        WHERE status = 'active' AND panel_role IN ('main_service', 'meter_main')
        ORDER BY sort_order ASC, name ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let emergency_vendors = sqlx::query_as::<_, VendorDto>(
        r#"
        SELECT
            v.id, v.name, v.trade, v.phone, v.email, v.website,
            v.license_number, v.notes,
            (SELECT COUNT(*) FROM documents d WHERE d.vendor_id = v.id) AS document_count,
            v.created_at, v.updated_at
        FROM vendors v
        WHERE v.trade IN ('electrical', 'plumbing', 'hvac', 'roofing')
        ORDER BY v.trade ASC, v.name ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(EmergencySheetDto {
        shutoff_pins,
        main_panels,
        emergency_vendors,
    }))
}

fn date_prefix_10(raw: &str) -> String {
    if raw.len() >= 10 && raw.is_char_boundary(10) {
        raw[..10].to_string()
    } else {
        raw.to_string()
    }
}

fn non_empty_trimmed(opt: Option<&str>) -> Option<&str> {
    opt.map(str::trim).filter(|s| !s.is_empty())
}

pub async fn get_timeline(
    State(state): State<AppState>,
    _session: AuthSession,
    Query(query): Query<TimelineQuery>,
) -> Result<Json<Vec<TimelineEventDto>>, AppError> {
    let event_type_filter = normalize_opt(query.event_type.as_deref());
    if let Some(ref et) = event_type_filter {
        validate_enum(et, VALID_TIMELINE_EVENT_TYPES, "event_type")?;
    }
    let year_filter = normalize_opt(query.year.as_deref());
    if let Some(ref y) = year_filter
        && (y.len() != 4 || !y.chars().all(|c| c.is_ascii_digit()))
    {
        return Err(AppError::BadRequest(
            "year must be a 4-digit year".to_string(),
        ));
    }

    let mut events: Vec<TimelineEventDto> = Vec::new();

    if event_type_filter.as_deref().is_none_or(|t| t == "maintenance") {
        let rows = sqlx::query_as::<_, TimelineMaintRow>(
            r#"
            SELECT ml.id, ml.task_id, mt.title, mt.category,
                   ml.completed_at, ml.performed_by, ml.actual_cost_cents
            FROM maintenance_logs ml
            JOIN maintenance_tasks mt ON mt.id = ml.task_id
            WHERE (?1 IS NULL OR substr(ml.completed_at, 1, 4) = ?1)
            ORDER BY ml.completed_at DESC
            LIMIT 200
            "#,
        )
        .bind(year_filter.as_deref())
        .fetch_all(&state.pool)
        .await?;
        for r in rows {
            let sub = if r.performed_by.trim().is_empty() {
                format!("Maintenance · {}", r.category)
            } else {
                format!("Maintenance · {} · {}", r.category, r.performed_by)
            };
            events.push(TimelineEventDto {
                id: format!("maint-{}", r.id),
                event_type: "maintenance".to_string(),
                date: date_prefix_10(&r.completed_at),
                title: r.title,
                subtitle: sub,
                cost_cents: r.actual_cost_cents,
                target_kind: "task".to_string(),
                target_id: r.task_id,
            });
        }
    }

    if event_type_filter.as_deref().is_none_or(|t| t == "project") {
        let rows = sqlx::query_as::<_, TimelineProjectRow>(
            r#"
            SELECT p.id, p.title, p.category, p.completed_at, p.target_end_date,
                   p.updated_at, p.permit_number,
                   COALESCE((
                       SELECT SUM(pe.amount_cents * pe.quantity)
                       FROM project_expenses pe
                       WHERE pe.project_id = p.id AND pe.status IN ('purchased', 'ordered')
                   ), 0) AS spent_cents
            FROM projects p
            WHERE p.status = 'completed'
              AND (?1 IS NULL OR substr(COALESCE(NULLIF(TRIM(p.completed_at), ''), NULLIF(TRIM(p.target_end_date), ''), p.updated_at), 1, 4) = ?1)
            ORDER BY COALESCE(NULLIF(TRIM(p.completed_at), ''), NULLIF(TRIM(p.target_end_date), ''), p.updated_at) DESC
            LIMIT 200
            "#,
        )
        .bind(year_filter.as_deref())
        .fetch_all(&state.pool)
        .await?;
        for r in rows {
            let date = date_prefix_10(
                non_empty_trimmed(r.completed_at.as_deref())
                    .or(non_empty_trimmed(r.target_end_date.as_deref()))
                    .unwrap_or(&r.updated_at),
            );
            let sub = if r.permit_number.trim().is_empty() {
                format!("Completed project · {}", r.category)
            } else {
                format!("Completed project · {} · Permit #{}", r.category, r.permit_number)
            };
            events.push(TimelineEventDto {
                id: format!("proj-{}", r.id),
                event_type: "project".to_string(),
                date,
                title: r.title,
                subtitle: sub,
                cost_cents: if r.spent_cents > 0 { Some(r.spent_cents) } else { None },
                target_kind: "project".to_string(),
                target_id: r.id,
            });
        }

        // Include purchased/ordered expenses for active projects without duplicating completed project summaries.
        let expense_rows = sqlx::query_as::<_, TimelineProjectExpenseRow>(
            r#"
            SELECT pe.id, pe.project_id, p.title AS project_title,
                   pe.title, pe.vendor, (pe.amount_cents * pe.quantity) AS amount_cents, pe.incurred_date, pe.created_at
            FROM project_expenses pe
            JOIN projects p ON p.id = pe.project_id
            WHERE p.status NOT IN ('completed', 'cancelled')
              AND pe.status IN ('purchased', 'ordered')
              AND (?1 IS NULL OR substr(COALESCE(NULLIF(TRIM(pe.incurred_date), ''), pe.created_at), 1, 4) = ?1)
            ORDER BY COALESCE(NULLIF(TRIM(pe.incurred_date), ''), pe.created_at) DESC
            LIMIT 200
            "#,
        )
        .bind(year_filter.as_deref())
        .fetch_all(&state.pool)
        .await?;
        for r in expense_rows {
            let date = date_prefix_10(
                non_empty_trimmed(r.incurred_date.as_deref()).unwrap_or(&r.created_at),
            );
            let sub = if r.vendor.trim().is_empty() {
                format!("Project expense · {}", r.project_title)
            } else {
                format!("Project expense · {} · {}", r.project_title, r.vendor.trim())
            };
            events.push(TimelineEventDto {
                id: format!("proj-exp-{}", r.id),
                event_type: "project".to_string(),
                date,
                title: r.title,
                subtitle: sub,
                cost_cents: if r.amount_cents > 0 {
                    Some(r.amount_cents)
                } else {
                    None
                },
                target_kind: "project".to_string(),
                target_id: r.project_id,
            });
        }
    }

    if event_type_filter.as_deref().is_none_or(|t| t == "upgrade") {
        let rows = sqlx::query_as::<_, TimelineUpgradeRow>(
            r#"
            SELECT id, name, source_panel_id, target_panel_id, completed_at, target_date, updated_at
            FROM panel_upgrades
            WHERE status = 'completed'
              AND (?1 IS NULL OR substr(COALESCE(NULLIF(TRIM(completed_at), ''), NULLIF(TRIM(target_date), ''), updated_at), 1, 4) = ?1)
            ORDER BY COALESCE(NULLIF(TRIM(completed_at), ''), NULLIF(TRIM(target_date), ''), updated_at) DESC
            LIMIT 100
            "#,
        )
        .bind(year_filter.as_deref())
        .fetch_all(&state.pool)
        .await?;
        for r in rows {
            let date = date_prefix_10(
                non_empty_trimmed(r.completed_at.as_deref())
                    .or(non_empty_trimmed(r.target_date.as_deref()))
                    .unwrap_or(&r.updated_at),
            );
            let _ = r.source_panel_id;
            events.push(TimelineEventDto {
                id: format!("upg-{}", r.id),
                event_type: "upgrade".to_string(),
                date,
                title: r.name,
                subtitle: "Panel upgrade cutover completed".to_string(),
                cost_cents: None,
                target_kind: "panel".to_string(),
                target_id: r.target_panel_id,
            });
        }
    }

    if event_type_filter.as_deref().is_none_or(|t| t == "asset") {
        let rows = sqlx::query_as::<_, TimelineAssetRow>(
            r#"
            SELECT id, name, category, manufacturer, install_date, purchase_date, purchase_price_cents
            FROM assets
            WHERE (NULLIF(TRIM(COALESCE(install_date, '')), '') IS NOT NULL
                   OR NULLIF(TRIM(COALESCE(purchase_date, '')), '') IS NOT NULL)
              AND (?1 IS NULL OR substr(COALESCE(NULLIF(TRIM(install_date), ''), NULLIF(TRIM(purchase_date), '')), 1, 4) = ?1)
            ORDER BY COALESCE(NULLIF(TRIM(install_date), ''), NULLIF(TRIM(purchase_date), '')) DESC
            LIMIT 200
            "#,
        )
        .bind(year_filter.as_deref())
        .fetch_all(&state.pool)
        .await?;
        for r in rows {
            let installed = non_empty_trimmed(r.install_date.as_deref());
            let (action_label, date) = match installed {
                Some(d) => ("Asset installed", date_prefix_10(d)),
                None => (
                    "Asset purchased",
                    non_empty_trimmed(r.purchase_date.as_deref())
                        .map(date_prefix_10)
                        .unwrap_or_default(),
                ),
            };
            let sub = if r.manufacturer.trim().is_empty() {
                format!("{action_label} · {}", r.category)
            } else {
                format!("{action_label} · {} · {}", r.category, r.manufacturer)
            };
            events.push(TimelineEventDto {
                id: format!("asset-{}", r.id),
                event_type: "asset".to_string(),
                date,
                title: r.name,
                subtitle: sub,
                cost_cents: r.purchase_price_cents,
                target_kind: "asset".to_string(),
                target_id: r.id,
            });
        }
    }

    if event_type_filter.as_deref().is_none_or(|t| t == "document") {
        let rows = sqlx::query_as::<_, TimelineDocRow>(
            r#"
            SELECT d.id, d.title, d.doc_type, d.created_at, a.name AS asset_name
            FROM documents d
            LEFT JOIN assets a ON a.id = d.asset_id
            WHERE d.doc_type IN ('permit', 'inspection', 'warranty')
              AND (?1 IS NULL OR substr(d.created_at, 1, 4) = ?1)
            ORDER BY d.created_at DESC
            LIMIT 200
            "#,
        )
        .bind(year_filter.as_deref())
        .fetch_all(&state.pool)
        .await?;
        for r in rows {
            let sub = match r.asset_name {
                Some(name) => format!("Document · {} · {}", r.doc_type, name),
                None => format!("Document · {}", r.doc_type),
            };
            events.push(TimelineEventDto {
                id: format!("doc-{}", r.id),
                event_type: "document".to_string(),
                date: date_prefix_10(&r.created_at),
                title: r.title,
                subtitle: sub,
                cost_cents: None,
                target_kind: "documents".to_string(),
                target_id: r.id,
            });
        }
    }

    if let Some(ref y) = year_filter {
        events.retain(|e| e.date.starts_with(y));
    }
    events.sort_by(|a, b| b.date.cmp(&a.date).then_with(|| a.title.cmp(&b.title)));
    events.truncate(250);

    Ok(Json(events))
}
