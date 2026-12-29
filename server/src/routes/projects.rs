use axum::extract::{Multipart, Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::Utc;
use sqlx::{FromRow, SqliteConnection, SqlitePool};
use uuid::Uuid;

use crate::auth::AuthSession;
use crate::domain::maintenance_schedule::{validate_enum, validate_iso_date, VALID_PRIORITIES};
use crate::domain::upload_safety::{
    cleanup_upload_if_unreferenced, detect_image_magic, write_bytes_safely, MAX_UPLOAD_BYTES,
};
use crate::domain::validation::{
    validate_max_len, validate_optional_http_url, MAX_NAME_LEN, MAX_NOTES_LEN,
};
use crate::error::AppError;
use crate::models::project::{
    ProjectDetailDto, ProjectExpenseDto, ProjectListQuery, ProjectPhotoDto, ProjectSummaryDto,
    ProjectTaskDto, UpsertProjectExpensePayload, UpsertProjectPayload, UpsertProjectTaskPayload,
    MAX_EXPENSE_QUANTITY, VALID_EXPENSE_STATUSES, VALID_EXPENSE_TYPES, VALID_PERMIT_STATUSES,
    VALID_PHOTO_STAGES, VALID_PROJECT_CATEGORIES, VALID_PROJECT_STATUSES,
};
use crate::routes::{normalize_opt, OkResponse};
use crate::AppState;



#[derive(Debug, FromRow)]
struct ExistsRow {
    #[allow(dead_code)]
    id: String,
}

#[derive(Debug, FromRow)]
struct PhotoFileRow {
    #[allow(dead_code)]
    id: String,
    file_path: String,
}

#[derive(Debug, FromRow)]
struct RoomFloorRow {
    floor_id: String,
}

async fn ensure_ref_exists(
    conn: &mut SqliteConnection,
    table: &str,
    id: &str,
    label: &str,
    as_not_found: bool,
) -> Result<(), AppError> {
    let sql = match table {
        "floors" => "SELECT id FROM floors WHERE id = ?",
        "rooms" => "SELECT id FROM rooms WHERE id = ?",
        "panel_upgrades" => "SELECT id FROM panel_upgrades WHERE id = ?",
        "projects" => "SELECT id FROM projects WHERE id = ?",
        _ => return Err(AppError::BadRequest("Invalid reference table".to_string())),
    };
    let found = sqlx::query_as::<_, ExistsRow>(sql)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    if found.is_none() {
        let msg = format!("{label} '{id}' not found");
        return Err(if as_not_found {
            AppError::NotFound(msg)
        } else {
            AppError::BadRequest(msg)
        });
    }
    Ok(())
}

async fn validate_project_payload(
    conn: &mut SqliteConnection,
    payload: &UpsertProjectPayload,
) -> Result<
    (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ),
    AppError,
> {
    let title = payload.title.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("Project title is required".to_string()));
    }
    validate_max_len(title, MAX_NAME_LEN, "Project title")?;
    validate_max_len(&payload.description, MAX_NOTES_LEN, "Description")?;
    validate_max_len(&payload.contractor_name, MAX_NAME_LEN, "Contractor name")?;
    validate_max_len(&payload.contractor_contact, MAX_NAME_LEN, "Contractor contact")?;
    validate_max_len(&payload.permit_number, MAX_NAME_LEN, "Permit number")?;
    validate_max_len(&payload.notes, MAX_NOTES_LEN, "Notes")?;

    validate_enum(&payload.category, VALID_PROJECT_CATEGORIES, "category")?;
    validate_enum(&payload.status, VALID_PROJECT_STATUSES, "status")?;
    validate_enum(&payload.priority, VALID_PRIORITIES, "priority")?;
    validate_enum(&payload.permit_status, VALID_PERMIT_STATUSES, "permit_status")?;

    if let Some(budget) = payload.budget_cents
        && budget < 0
    {
        return Err(AppError::BadRequest(
            "budget_cents cannot be negative".to_string(),
        ));
    }

    let start_date = normalize_opt(payload.target_start_date.as_deref());
    let end_date = normalize_opt(payload.target_end_date.as_deref());
    if let Some(ref d) = start_date {
        validate_iso_date(d, "target_start_date")?;
    }
    if let Some(ref d) = end_date {
        validate_iso_date(d, "target_end_date")?;
    }

    let mut floor_id = normalize_opt(payload.floor_id.as_deref());
    let room_id = normalize_opt(payload.room_id.as_deref());
    let upgrade_id = normalize_opt(payload.panel_upgrade_id.as_deref());

    if let Some(ref fid) = floor_id {
        ensure_ref_exists(conn, "floors", fid, "Floor", false).await?;
    }
    if let Some(ref rid) = room_id {
        let room = sqlx::query_as::<_, RoomFloorRow>("SELECT floor_id FROM rooms WHERE id = ?")
            .bind(rid)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or_else(|| AppError::BadRequest(format!("Room '{rid}' not found")))?;
        if let Some(ref fid) = floor_id {
            if fid != &room.floor_id {
                return Err(AppError::BadRequest(
                    "Selected room does not belong to the selected floor".to_string(),
                ));
            }
        } else {
            floor_id = Some(room.floor_id);
        }
    }
    if let Some(ref uid) = upgrade_id {
        ensure_ref_exists(conn, "panel_upgrades", uid, "Panel upgrade", false).await?;
    }

    Ok((start_date, end_date, floor_id, room_id, upgrade_id))
}

pub async fn fetch_project_summary(
    pool: &SqlitePool,
    id: &str,
) -> Result<ProjectSummaryDto, AppError> {
    let mut conn = pool.acquire().await?;
    fetch_project_summary_conn(&mut conn, id).await
}

const PROJECT_BY_ID_SQL: &str = r#"
SELECT
    p.id, p.title, p.description, p.category, p.status, p.priority,
    p.budget_cents, p.target_start_date, p.target_end_date, p.completed_at,
    p.contractor_name, p.contractor_contact, p.permit_number, p.permit_status,
    p.floor_id, fl.name AS floor_name,
    p.room_id, r.name AS room_name,
    p.panel_upgrade_id, pu.name AS panel_upgrade_name,
    p.notes,
    (SELECT COUNT(*) FROM project_tasks pt WHERE pt.project_id = p.id) AS task_count,
    (SELECT COUNT(*) FROM project_tasks pt WHERE pt.project_id = p.id AND pt.is_completed = 1) AS completed_task_count,
    COALESCE((SELECT SUM(pe.amount_cents * pe.quantity) FROM project_expenses pe WHERE pe.project_id = p.id AND pe.status IN ('purchased', 'ordered')), 0) AS spent_cents,
    COALESCE((SELECT SUM(pe.amount_cents * pe.quantity) FROM project_expenses pe WHERE pe.project_id = p.id AND pe.status = 'planned'), 0) AS planned_cents,
    COALESCE((SELECT SUM(pe.amount_cents * pe.quantity) FROM project_expenses pe WHERE pe.project_id = p.id AND pe.status = 'quoted'), 0) AS quoted_cents,
    (SELECT COUNT(*) FROM project_photos pp WHERE pp.project_id = p.id) AS photo_count,
    p.created_at, p.updated_at
FROM projects p
LEFT JOIN floors fl ON fl.id = p.floor_id
LEFT JOIN rooms r ON r.id = p.room_id
LEFT JOIN panel_upgrades pu ON pu.id = p.panel_upgrade_id
WHERE p.id = ?
"#;

async fn fetch_project_summary_conn(
    conn: &mut SqliteConnection,
    id: &str,
) -> Result<ProjectSummaryDto, AppError> {
    sqlx::query_as::<_, ProjectSummaryDto>(PROJECT_BY_ID_SQL)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Project '{id}' not found")))
}

pub async fn list_projects(
    State(state): State<AppState>,
    _session: AuthSession,
    Query(query): Query<ProjectListQuery>,
) -> Result<Json<Vec<ProjectSummaryDto>>, AppError> {
    let status = normalize_opt(query.status.as_deref());
    if let Some(ref s) = status {
        validate_enum(s, VALID_PROJECT_STATUSES, "status")?;
    }
    let category = normalize_opt(query.category.as_deref());
    if let Some(ref c) = category {
        validate_enum(c, VALID_PROJECT_CATEGORIES, "category")?;
    }
    let room_id = normalize_opt(query.room_id.as_deref());

    let items = sqlx::query_as::<_, ProjectSummaryDto>(
        r#"
        SELECT
            p.id, p.title, p.description, p.category, p.status, p.priority,
            p.budget_cents, p.target_start_date, p.target_end_date, p.completed_at,
            p.contractor_name, p.contractor_contact, p.permit_number, p.permit_status,
            p.floor_id, fl.name AS floor_name,
            p.room_id, r.name AS room_name,
            p.panel_upgrade_id, pu.name AS panel_upgrade_name,
            p.notes,
            (SELECT COUNT(*) FROM project_tasks pt WHERE pt.project_id = p.id) AS task_count,
            (SELECT COUNT(*) FROM project_tasks pt WHERE pt.project_id = p.id AND pt.is_completed = 1) AS completed_task_count,
            COALESCE((SELECT SUM(pe.amount_cents * pe.quantity) FROM project_expenses pe WHERE pe.project_id = p.id AND pe.status IN ('purchased', 'ordered')), 0) AS spent_cents,
            COALESCE((SELECT SUM(pe.amount_cents * pe.quantity) FROM project_expenses pe WHERE pe.project_id = p.id AND pe.status = 'planned'), 0) AS planned_cents,
            COALESCE((SELECT SUM(pe.amount_cents * pe.quantity) FROM project_expenses pe WHERE pe.project_id = p.id AND pe.status = 'quoted'), 0) AS quoted_cents,
            (SELECT COUNT(*) FROM project_photos pp WHERE pp.project_id = p.id) AS photo_count,
            p.created_at, p.updated_at
        FROM projects p
        LEFT JOIN floors fl ON fl.id = p.floor_id
        LEFT JOIN rooms r ON r.id = p.room_id
        LEFT JOIN panel_upgrades pu ON pu.id = p.panel_upgrade_id
        WHERE (?1 IS NULL OR p.status = ?1)
          AND (?2 IS NULL OR p.category = ?2)
          AND (?3 IS NULL OR p.room_id = ?3)
        ORDER BY CASE p.status
            WHEN 'in_progress' THEN 0
            WHEN 'planning' THEN 1
            WHEN 'on_hold' THEN 2
            WHEN 'idea' THEN 3
            WHEN 'completed' THEN 4
            ELSE 5 END ASC, p.updated_at DESC
        "#,
    )
    .bind(status)
    .bind(category)
    .bind(room_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(items))
}

pub async fn get_project(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<ProjectDetailDto>, AppError> {
    let project = fetch_project_summary(&state.pool, &id).await?;
    let tasks = sqlx::query_as::<_, ProjectTaskDto>(
        "SELECT * FROM project_tasks WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC",
    )
    .bind(&id)
    .fetch_all(&state.pool)
    .await?;
    let expenses = sqlx::query_as::<_, ProjectExpenseDto>(
        "SELECT * FROM project_expenses WHERE project_id = ? ORDER BY COALESCE(incurred_date, created_at) DESC, created_at DESC",
    )
    .bind(&id)
    .fetch_all(&state.pool)
    .await?;
    let photos = sqlx::query_as::<_, ProjectPhotoDto>(
        "SELECT * FROM project_photos WHERE project_id = ? ORDER BY created_at DESC",
    )
    .bind(&id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(ProjectDetailDto {
        project,
        tasks,
        expenses,
        photos,
    }))
}

pub async fn create_project(
    State(state): State<AppState>,
    _session: AuthSession,
    Json(payload): Json<UpsertProjectPayload>,
) -> Result<(StatusCode, Json<ProjectSummaryDto>), AppError> {
    let mut conn = state.pool.acquire().await?;
    let (start_date, end_date, floor_id, room_id, upgrade_id) =
        validate_project_payload(&mut conn, &payload).await?;

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let completed_at = if payload.status == "completed" {
        Some(now.clone())
    } else {
        None
    };

    sqlx::query(
        r#"
        INSERT INTO projects (
            id, title, description, category, status, priority,
            budget_cents, target_start_date, target_end_date, completed_at,
            contractor_name, contractor_contact, permit_number, permit_status,
            floor_id, room_id, panel_upgrade_id, notes, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(payload.title.trim())
    .bind(payload.description.trim())
    .bind(&payload.category)
    .bind(&payload.status)
    .bind(&payload.priority)
    .bind(payload.budget_cents)
    .bind(start_date)
    .bind(end_date)
    .bind(completed_at)
    .bind(payload.contractor_name.trim())
    .bind(payload.contractor_contact.trim())
    .bind(payload.permit_number.trim())
    .bind(&payload.permit_status)
    .bind(floor_id)
    .bind(room_id)
    .bind(upgrade_id)
    .bind(payload.notes.trim())
    .bind(&now)
    .bind(&now)
    .execute(&mut *conn)
    .await?;

    let summary = fetch_project_summary_conn(&mut conn, &id).await?;
    Ok((StatusCode::CREATED, Json(summary)))
}

pub async fn update_project(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
    Json(payload): Json<UpsertProjectPayload>,
) -> Result<Json<ProjectSummaryDto>, AppError> {
    let mut conn = state.pool.acquire().await?;
    let existing = fetch_project_summary_conn(&mut conn, &id).await?;
    let (start_date, end_date, floor_id, room_id, upgrade_id) =
        validate_project_payload(&mut conn, &payload).await?;

    let now = Utc::now().to_rfc3339();
    let completed_at = if payload.status == "completed" {
        existing.completed_at.or_else(|| Some(now.clone()))
    } else {
        None
    };

    sqlx::query(
        r#"
        UPDATE projects
        SET title = ?, description = ?, category = ?, status = ?, priority = ?,
            budget_cents = ?, target_start_date = ?, target_end_date = ?, completed_at = ?,
            contractor_name = ?, contractor_contact = ?, permit_number = ?, permit_status = ?,
            floor_id = ?, room_id = ?, panel_upgrade_id = ?, notes = ?, updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(payload.title.trim())
    .bind(payload.description.trim())
    .bind(&payload.category)
    .bind(&payload.status)
    .bind(&payload.priority)
    .bind(payload.budget_cents)
    .bind(start_date)
    .bind(end_date)
    .bind(completed_at)
    .bind(payload.contractor_name.trim())
    .bind(payload.contractor_contact.trim())
    .bind(payload.permit_number.trim())
    .bind(&payload.permit_status)
    .bind(floor_id)
    .bind(room_id)
    .bind(upgrade_id)
    .bind(payload.notes.trim())
    .bind(&now)
    .bind(&id)
    .execute(&mut *conn)
    .await?;

    let summary = fetch_project_summary_conn(&mut conn, &id).await?;
    Ok(Json(summary))
}

pub async fn delete_project(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<OkResponse>, AppError> {
    let _guard = state.backup_lock.lock().await;
    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;
    let _existing = fetch_project_summary_conn(&mut tx, &id).await?;
    let photos = sqlx::query_as::<_, PhotoFileRow>(
        "SELECT id, file_path FROM project_photos WHERE project_id = ?",
    )
    .bind(&id)
    .fetch_all(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM projects WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let uploads_dir = state.config.uploads_dir();
    for p in photos {
        cleanup_upload_if_unreferenced(&state.pool, &uploads_dir, &p.file_path).await;
    }

    Ok(Json(OkResponse { ok: true }))
}

pub async fn create_task(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(project_id): AxumPath<String>,
    Json(payload): Json<UpsertProjectTaskPayload>,
) -> Result<(StatusCode, Json<ProjectTaskDto>), AppError> {
    let title = payload.title.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("Task title is required".to_string()));
    }
    validate_max_len(title, MAX_NAME_LEN, "Task title")?;
    validate_max_len(&payload.phase, MAX_NAME_LEN, "Phase")?;
    validate_max_len(&payload.notes, MAX_NOTES_LEN, "Notes")?;

    let due_date = normalize_opt(payload.due_date.as_deref());
    if let Some(ref d) = due_date {
        validate_iso_date(d, "due_date")?;
    }

    let mut conn = state.pool.acquire().await?;
    ensure_ref_exists(&mut conn, "projects", &project_id, "Project", true).await?;

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let completed_at = if payload.is_completed {
        Some(now.clone())
    } else {
        None
    };

    sqlx::query(
        r#"
        INSERT INTO project_tasks (
            id, project_id, phase, title, is_completed, due_date,
            completed_at, sort_order, notes, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(&project_id)
    .bind(payload.phase.trim())
    .bind(title)
    .bind(if payload.is_completed { 1i64 } else { 0i64 })
    .bind(due_date)
    .bind(completed_at)
    .bind(payload.sort_order)
    .bind(payload.notes.trim())
    .bind(&now)
    .bind(&now)
    .execute(&mut *conn)
    .await?;

    sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&project_id)
        .execute(&mut *conn)
        .await?;

    let task = sqlx::query_as::<_, ProjectTaskDto>("SELECT * FROM project_tasks WHERE id = ?")
        .bind(&id)
        .fetch_one(&mut *conn)
        .await?;
    Ok((StatusCode::CREATED, Json(task)))
}

pub async fn update_task(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
    Json(payload): Json<UpsertProjectTaskPayload>,
) -> Result<Json<ProjectTaskDto>, AppError> {
    let title = payload.title.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("Task title is required".to_string()));
    }
    validate_max_len(title, MAX_NAME_LEN, "Task title")?;
    validate_max_len(&payload.phase, MAX_NAME_LEN, "Phase")?;
    validate_max_len(&payload.notes, MAX_NOTES_LEN, "Notes")?;

    let due_date = normalize_opt(payload.due_date.as_deref());
    if let Some(ref d) = due_date {
        validate_iso_date(d, "due_date")?;
    }

    let existing = sqlx::query_as::<_, ProjectTaskDto>("SELECT * FROM project_tasks WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Project task '{id}' not found")))?;

    let now = Utc::now().to_rfc3339();
    let completed_at = if payload.is_completed {
        existing.completed_at.or_else(|| Some(now.clone()))
    } else {
        None
    };

    sqlx::query(
        r#"
        UPDATE project_tasks
        SET phase = ?, title = ?, is_completed = ?, due_date = ?,
            completed_at = ?, sort_order = ?, notes = ?, updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(payload.phase.trim())
    .bind(title)
    .bind(if payload.is_completed { 1i64 } else { 0i64 })
    .bind(due_date)
    .bind(completed_at)
    .bind(payload.sort_order)
    .bind(payload.notes.trim())
    .bind(&now)
    .bind(&id)
    .execute(&state.pool)
    .await?;

    sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&existing.project_id)
        .execute(&state.pool)
        .await?;

    let task = sqlx::query_as::<_, ProjectTaskDto>("SELECT * FROM project_tasks WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(task))
}

pub async fn delete_task(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<OkResponse>, AppError> {
    let existing = sqlx::query_as::<_, ProjectTaskDto>("SELECT * FROM project_tasks WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Project task '{id}' not found")))?;

    sqlx::query("DELETE FROM project_tasks WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;

    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&existing.project_id)
        .execute(&state.pool)
        .await?;

    Ok(Json(OkResponse { ok: true }))
}

pub async fn create_expense(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(project_id): AxumPath<String>,
    Json(payload): Json<UpsertProjectExpensePayload>,
) -> Result<(StatusCode, Json<ProjectExpenseDto>), AppError> {
    let title = payload.title.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("Expense title is required".to_string()));
    }
    validate_max_len(title, MAX_NAME_LEN, "Expense title")?;
    validate_max_len(&payload.vendor, MAX_NAME_LEN, "Vendor")?;
    let url = validate_optional_http_url(&payload.url, "Item URL")?;
    validate_max_len(&payload.notes, MAX_NOTES_LEN, "Notes")?;
    validate_enum(&payload.expense_type, VALID_EXPENSE_TYPES, "expense_type")?;
    validate_enum(&payload.status, VALID_EXPENSE_STATUSES, "status")?;
    if payload.amount_cents < 0 {
        return Err(AppError::BadRequest(
            "amount_cents cannot be negative".to_string(),
        ));
    }
    if !(1..=MAX_EXPENSE_QUANTITY).contains(&payload.quantity) {
        return Err(AppError::BadRequest(format!(
            "quantity must be between 1 and {MAX_EXPENSE_QUANTITY}"
        )));
    }
    if payload.amount_cents.checked_mul(payload.quantity).is_none() {
        return Err(AppError::BadRequest(
            "amount_cents * quantity exceeds maximum allowed value".to_string(),
        ));
    }

    let incurred_date = normalize_opt(payload.incurred_date.as_deref());
    if let Some(ref d) = incurred_date {
        validate_iso_date(d, "incurred_date")?;
    }

    let mut conn = state.pool.acquire().await?;
    ensure_ref_exists(&mut conn, "projects", &project_id, "Project", true).await?;

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO project_expenses (
            id, project_id, title, expense_type, amount_cents, quantity, vendor, url,
            incurred_date, status, notes, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(&project_id)
    .bind(title)
    .bind(&payload.expense_type)
    .bind(payload.amount_cents)
    .bind(payload.quantity)
    .bind(payload.vendor.trim())
    .bind(&url)
    .bind(incurred_date)
    .bind(&payload.status)
    .bind(payload.notes.trim())
    .bind(&now)
    .bind(&now)
    .execute(&mut *conn)
    .await?;

    sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&project_id)
        .execute(&mut *conn)
        .await?;

    let expense =
        sqlx::query_as::<_, ProjectExpenseDto>("SELECT * FROM project_expenses WHERE id = ?")
            .bind(&id)
            .fetch_one(&mut *conn)
            .await?;
    Ok((StatusCode::CREATED, Json(expense)))
}

pub async fn update_expense(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
    Json(payload): Json<UpsertProjectExpensePayload>,
) -> Result<Json<ProjectExpenseDto>, AppError> {
    let title = payload.title.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("Expense title is required".to_string()));
    }
    validate_max_len(title, MAX_NAME_LEN, "Expense title")?;
    validate_max_len(&payload.vendor, MAX_NAME_LEN, "Vendor")?;
    let url = validate_optional_http_url(&payload.url, "Item URL")?;
    validate_max_len(&payload.notes, MAX_NOTES_LEN, "Notes")?;
    validate_enum(&payload.expense_type, VALID_EXPENSE_TYPES, "expense_type")?;
    validate_enum(&payload.status, VALID_EXPENSE_STATUSES, "status")?;
    if payload.amount_cents < 0 {
        return Err(AppError::BadRequest(
            "amount_cents cannot be negative".to_string(),
        ));
    }
    if !(1..=MAX_EXPENSE_QUANTITY).contains(&payload.quantity) {
        return Err(AppError::BadRequest(format!(
            "quantity must be between 1 and {MAX_EXPENSE_QUANTITY}"
        )));
    }
    if payload.amount_cents.checked_mul(payload.quantity).is_none() {
        return Err(AppError::BadRequest(
            "amount_cents * quantity exceeds maximum allowed value".to_string(),
        ));
    }

    let incurred_date = normalize_opt(payload.incurred_date.as_deref());
    if let Some(ref d) = incurred_date {
        validate_iso_date(d, "incurred_date")?;
    }

    let existing =
        sqlx::query_as::<_, ProjectExpenseDto>("SELECT * FROM project_expenses WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Project expense '{id}' not found")))?;

    let now = Utc::now().to_rfc3339();
    sqlx::query(
        r#"
        UPDATE project_expenses
        SET title = ?, expense_type = ?, amount_cents = ?, quantity = ?, vendor = ?, url = ?,
            incurred_date = ?, status = ?, notes = ?, updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(title)
    .bind(&payload.expense_type)
    .bind(payload.amount_cents)
    .bind(payload.quantity)
    .bind(payload.vendor.trim())
    .bind(&url)
    .bind(incurred_date)
    .bind(&payload.status)
    .bind(payload.notes.trim())
    .bind(&now)
    .bind(&id)
    .execute(&state.pool)
    .await?;

    sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&existing.project_id)
        .execute(&state.pool)
        .await?;

    let expense =
        sqlx::query_as::<_, ProjectExpenseDto>("SELECT * FROM project_expenses WHERE id = ?")
            .bind(&id)
            .fetch_one(&state.pool)
            .await?;
    Ok(Json(expense))
}

pub async fn delete_expense(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<OkResponse>, AppError> {
    let existing =
        sqlx::query_as::<_, ProjectExpenseDto>("SELECT * FROM project_expenses WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Project expense '{id}' not found")))?;

    sqlx::query("DELETE FROM project_expenses WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;

    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&existing.project_id)
        .execute(&state.pool)
        .await?;

    Ok(Json(OkResponse { ok: true }))
}

pub async fn upload_photo(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(project_id): AxumPath<String>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<ProjectPhotoDto>), AppError> {
    // Drain and validate multipart body before acquiring backup_lock so slow clients cannot block backups.
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut stage = "during".to_string();
    let mut caption = String::new();
    let mut taken_at: Option<String> = None;

    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Invalid multipart payload: {e}")))?
    {
        match field.name() {
            Some("file") => {
                let mut out = Vec::new();
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Failed reading upload: {e}")))?
                {
                    if out.len().saturating_add(chunk.len()) > MAX_UPLOAD_BYTES {
                        return Err(AppError::BadRequest(format!(
                            "Uploaded file exceeds maximum allowed size of {MAX_UPLOAD_BYTES} bytes"
                        )));
                    }
                    out.extend_from_slice(&chunk);
                }
                file_bytes = Some(out);
            }
            Some("stage") => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Invalid stage field: {e}")))?;
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    stage = trimmed.to_string();
                }
            }
            Some("caption") => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Invalid caption field: {e}")))?;
                caption = text.trim().to_string();
            }
            Some("taken_at") => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Invalid taken_at field: {e}")))?;
                taken_at = normalize_opt(Some(text.as_str()));
            }
            _ => {}
        }
    }

    let bytes = file_bytes
        .ok_or_else(|| AppError::BadRequest("Missing 'file' field".to_string()))?;
    validate_enum(&stage, VALID_PHOTO_STAGES, "stage")?;
    validate_max_len(&caption, MAX_NAME_LEN, "Caption")?;
    if let Some(ref d) = taken_at {
        validate_iso_date(d, "taken_at")?;
    }

    let detected = detect_image_magic(&bytes)?;

    let _guard = state.backup_lock.lock().await;
    let mut conn = state.pool.acquire().await?;
    ensure_ref_exists(&mut conn, "projects", &project_id, "Project", true).await?;
    drop(conn);

    let uploads_dir = state.config.uploads_dir();
    tokio::fs::create_dir_all(&uploads_dir)
        .await
        .map_err(AppError::internal)?;
    let filename = format!("proj-{}.{}", Uuid::new_v4(), detected.extension);
    write_bytes_safely(&uploads_dir.join(&filename), &bytes).await?;

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let res = sqlx::query(
        r#"
        INSERT INTO project_photos (id, project_id, stage, caption, file_path, taken_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(&project_id)
    .bind(&stage)
    .bind(&caption)
    .bind(&filename)
    .bind(&taken_at)
    .bind(&now)
    .execute(&state.pool)
    .await;

    if let Err(err) = res {
        let _ = tokio::fs::remove_file(uploads_dir.join(&filename)).await;
        return Err(err.into());
    }

    let _ = sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&project_id)
        .execute(&state.pool)
        .await;

    let photo = sqlx::query_as::<_, ProjectPhotoDto>("SELECT * FROM project_photos WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok((StatusCode::CREATED, Json(photo)))
}

pub async fn delete_photo(
    State(state): State<AppState>,
    _session: AuthSession,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<OkResponse>, AppError> {
    let _guard = state.backup_lock.lock().await;
    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;
    let existing = sqlx::query_as::<_, PhotoFileRow>(
        "SELECT id, file_path FROM project_photos WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("Project photo '{id}' not found")))?;

    sqlx::query("DELETE FROM project_photos WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    cleanup_upload_if_unreferenced(
        &state.pool,
        &state.config.uploads_dir(),
        &existing.file_path,
    )
    .await;

    Ok(Json(OkResponse { ok: true }))
}
