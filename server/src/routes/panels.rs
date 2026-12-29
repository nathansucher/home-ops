use std::collections::{BTreeSet, HashMap, HashSet};

use axum::extract::{Multipart, Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::Utc;
use serde::Deserialize;
use sqlx::{FromRow, SqliteConnection, SqlitePool};
use uuid::Uuid;

use crate::auth::AuthSession;
use crate::domain::accessory_catalog::{compute_circuit_load_summary, outlet_expected_voltage};
use crate::domain::slot_validation::{
    compute_panel_warnings, slot_phase_leg, validate_panel_config, validate_panel_resize,
    BreakerPlacementInput, PanelValidationConfig, SlotClaim,
};
use crate::domain::upgrade_planner::{resolve_projected_target_breaker, UpgradeMappingRef};
use crate::domain::upload_safety::{
    cleanup_upload_if_unreferenced, save_validated_image, MAX_UPLOAD_BYTES,
};
use crate::domain::validation::{validate_max_len, MAX_MAIN_AMPERAGE, MAX_NAME_LEN, MAX_NOTES_LEN};
use crate::error::AppError;
use crate::models::panel::{
    AccessoryDto, AccessoryRow, BreakerDto, BreakerRow, BreakerSlotRow, FeederLinkDto,
    PanelDetailDto, PanelRow, PanelSummaryDto, UpsertPanelPayload,
};
use crate::routes::{extract_multipart_file, OkResponse};
use crate::AppState;

#[derive(Debug, Deserialize)]
pub struct ListPanelsQuery {
    pub status: Option<String>,
}

#[derive(Debug, FromRow)]
struct CountRow {
    count: i64,
}

#[derive(Debug, FromRow)]
struct GroupedCountRow {
    id: String,
    count: i64,
}

#[derive(Debug, FromRow)]
struct BreakerLoadAggRow {
    id: String,
    continuous_amps: f64,
    intermittent_amps: f64,
    temporary_amps: f64,
    max_temporary_amps: f64,
    item_count: i64,
}

#[derive(Debug, FromRow)]
struct BreakerFixtureTypeRow {
    breaker_id: String,
    fixture_type: String,
}

#[derive(Debug, FromRow)]
struct FeederQueryRow {
    panel_id: String,
    panel_name: String,
    breaker_id: String,
    breaker_label: String,
}

#[derive(Debug, FromRow)]
struct PanelNameRow {
    id: String,
    name: String,
}

#[derive(Debug, FromRow)]
struct ActiveUpgradeForTargetRow {
    id: String,
    source_panel_id: String,
}

#[derive(Debug, FromRow)]
struct UpgradeMappingProjRow {
    source_breaker_id: String,
    target_breaker_id: Option<String>,
    action: String,
}

#[derive(Debug, FromRow)]
struct UpgradeOverrideProjRow {
    fixture_id: String,
    target_breaker_id: Option<String>,
}

#[derive(Debug, FromRow)]
struct SourceFixtureProjRow {
    fixture_id: String,
    breaker_id: String,
    fixture_type: String,
}

#[derive(Debug, FromRow)]
struct SourceOutletAccessoryLoadRow {
    fixture_id: String,
    amps: f64,
    quantity: i64,
    duty_cycle: String,
}

#[derive(Debug, Clone)]
pub struct ProjectedFixture {
    pub fixture_id: String,
    pub fixture_type: String,
    pub target_breaker_id: String,
}

#[derive(Debug, Clone)]
pub struct PlannedPanelProjection {
    pub source_panel_id: String,
    pub fixtures: Vec<ProjectedFixture>,
}

/// Resolves projected fixture assignments for a planned upgrade target panel.
/// Returns `Ok(None)` for active/archived panels or planned panels without a draft/ready upgrade.
pub async fn fetch_planned_panel_projected_fixtures_conn(
    conn: &mut SqliteConnection,
    panel: &PanelRow,
) -> Result<Option<PlannedPanelProjection>, AppError> {
    if panel.status != "planned" {
        return Ok(None);
    }

    let upgrade = sqlx::query_as::<_, ActiveUpgradeForTargetRow>(
        r#"
        SELECT id, source_panel_id
        FROM panel_upgrades
        WHERE target_panel_id = ? AND status IN ('draft', 'ready')
        "#,
    )
    .bind(&panel.id)
    .fetch_optional(&mut *conn)
    .await?;

    let Some(upgrade) = upgrade else {
        return Ok(None);
    };

    let mapping_rows = sqlx::query_as::<_, UpgradeMappingProjRow>(
        r#"
        SELECT source_breaker_id, target_breaker_id, action
        FROM upgrade_circuit_mappings
        WHERE upgrade_id = ?
        ORDER BY created_at ASC
        "#,
    )
    .bind(&upgrade.id)
    .fetch_all(&mut *conn)
    .await?;

    let mapping_refs: Vec<UpgradeMappingRef> = mapping_rows
        .into_iter()
        .map(|m| UpgradeMappingRef {
            source_breaker_id: m.source_breaker_id,
            target_breaker_id: m.target_breaker_id,
            action: m.action,
        })
        .collect();

    let mut mappings_by_source: HashMap<&str, Vec<&UpgradeMappingRef>> = HashMap::new();
    for m in &mapping_refs {
        mappings_by_source
            .entry(m.source_breaker_id.as_str())
            .or_default()
            .push(m);
    }

    let override_rows = sqlx::query_as::<_, UpgradeOverrideProjRow>(
        "SELECT fixture_id, target_breaker_id FROM upgrade_fixture_overrides WHERE upgrade_id = ?",
    )
    .bind(&upgrade.id)
    .fetch_all(&mut *conn)
    .await?;
    let overrides: HashMap<String, Option<String>> = override_rows
        .into_iter()
        .map(|o| (o.fixture_id, o.target_breaker_id))
        .collect();

    let source_fixtures = sqlx::query_as::<_, SourceFixtureProjRow>(
        r#"
        SELECT fx.id AS fixture_id, fx.breaker_id, fx.fixture_type
        FROM fixtures fx
        JOIN breakers b ON b.id = fx.breaker_id
        WHERE b.panel_id = ?
        "#,
    )
    .bind(&upgrade.source_panel_id)
    .fetch_all(&mut *conn)
    .await?;

    let mut projected = Vec::new();
    for fx in source_fixtures {
        let Some(src_mappings) = mappings_by_source.get(fx.breaker_id.as_str()) else {
            continue;
        };
        if let Some(target_breaker_id) =
            resolve_projected_target_breaker(&fx.fixture_id, src_mappings, &overrides)
        {
            projected.push(ProjectedFixture {
                fixture_id: fx.fixture_id,
                fixture_type: fx.fixture_type,
                target_breaker_id,
            });
        }
    }

    Ok(Some(PlannedPanelProjection {
        source_panel_id: upgrade.source_panel_id,
        fixtures: projected,
    }))
}

pub async fn list(
    State(state): State<AppState>,
    _session: AuthSession,
    Query(query): Query<ListPanelsQuery>,
) -> Result<Json<Vec<PanelSummaryDto>>, AppError> {
    let status_filter = query.status.as_deref().unwrap_or("active");
    let panels: Vec<PanelRow> = match status_filter {
        "all" => {
            sqlx::query_as::<_, PanelRow>(
                "SELECT * FROM panels ORDER BY sort_order ASC, created_at ASC",
            )
            .fetch_all(&state.pool)
            .await?
        }
        "active" | "planned" | "archived" => {
            sqlx::query_as::<_, PanelRow>(
                "SELECT * FROM panels WHERE status = ? ORDER BY sort_order ASC, created_at ASC",
            )
            .bind(status_filter)
            .fetch_all(&state.pool)
            .await?
        }
        other => {
            return Err(AppError::BadRequest(format!(
                "Invalid status filter '{other}'"
            )));
        }
    };

    let breaker_counts = sqlx::query_as::<_, GroupedCountRow>(
        "SELECT panel_id AS id, COUNT(*) AS count FROM breakers GROUP BY panel_id",
    )
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .map(|r| (r.id, r.count))
    .collect::<HashMap<_, _>>();

    let used_slot_counts = sqlx::query_as::<_, GroupedCountRow>(
        "SELECT panel_id AS id, COUNT(DISTINCT slot_number) AS count FROM breaker_slots GROUP BY panel_id",
    )
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .map(|r| (r.id, r.count))
    .collect::<HashMap<_, _>>();

    let accessory_counts = sqlx::query_as::<_, GroupedCountRow>(
        "SELECT panel_id AS id, COUNT(*) AS count FROM panel_accessories GROUP BY panel_id",
    )
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .map(|r| (r.id, r.count))
    .collect::<HashMap<_, _>>();

    let feeder_rows = sqlx::query_as::<_, TargetIdRow>(
        r#"
        SELECT b.target_panel_id, p.id AS panel_id, p.name AS panel_name,
               b.id AS breaker_id, b.label AS breaker_label
        FROM breakers b
        JOIN panels p ON p.id = b.panel_id
        WHERE b.target_panel_id IS NOT NULL AND p.status = 'active'
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let mut fed_by_map: HashMap<String, FeederLinkDto> = HashMap::new();
    for r in feeder_rows {
        fed_by_map.insert(
            r.target_panel_id,
            FeederLinkDto {
                panel_id: r.panel_id,
                panel_name: r.panel_name,
                breaker_id: r.breaker_id,
                breaker_label: r.breaker_label,
            },
        );
    }

    let result = panels
        .into_iter()
        .map(|p| {
            let pid = p.id.clone();
            PanelSummaryDto {
                id: p.id,
                name: p.name,
                location: p.location,
                status: p.status,
                panel_role: p.panel_role,
                bus_type: p.bus_type,
                breaker_style: p.breaker_style,
                column_layout: p.column_layout,
                phase_layout: p.phase_layout,
                plug_on_neutral: p.plug_on_neutral != 0,
                total_slots: p.total_slots,
                split_upper_slots: p.split_upper_slots,
                main_amperage: p.main_amperage,
                voltage: p.voltage,
                manufacturer: p.manufacturer,
                model_number: p.model_number,
                photo_path: p.photo_path,
                notes: p.notes,
                sort_order: p.sort_order,
                breaker_count: *breaker_counts.get(&pid).unwrap_or(&0),
                used_slots: *used_slot_counts.get(&pid).unwrap_or(&0),
                accessory_count: *accessory_counts.get(&pid).unwrap_or(&0),
                fed_by: fed_by_map.get(&pid).cloned(),
            }
        })
        .collect();

    Ok(Json(result))
}

#[derive(Debug, FromRow)]
struct TargetIdRow {
    target_panel_id: String,
    panel_id: String,
    panel_name: String,
    breaker_id: String,
    breaker_label: String,
}

pub async fn create(
    State(state): State<AppState>,
    _session: AuthSession,
    Json(payload): Json<UpsertPanelPayload>,
) -> Result<(StatusCode, Json<PanelDetailDto>), AppError> {
    let name = payload.name.trim();
    if name.is_empty() {
        return Err(AppError::BadRequest("Panel name is required".to_string()));
    }
    validate_panel_payload_bounds(&payload)?;

    let cfg = PanelValidationConfig {
        status: "active".to_string(),
        panel_role: payload.panel_role.clone(),
        bus_type: payload.bus_type.clone(),
        breaker_style: payload.breaker_style.clone(),
        column_layout: payload.column_layout.clone(),
        phase_layout: payload.phase_layout.clone(),
        total_slots: payload.total_slots,
        split_upper_slots: payload.split_upper_slots,
    };
    validate_panel_config(&cfg)?;

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let split_upper = if payload.bus_type == "split_bus" {
        payload.split_upper_slots
    } else {
        None
    };

    sqlx::query(
        r#"
        INSERT INTO panels (
            id, name, location, status, panel_role, bus_type, breaker_style,
            column_layout, phase_layout, plug_on_neutral, total_slots, split_upper_slots,
            main_amperage, voltage, manufacturer, model_number, notes, sort_order,
            created_at, updated_at
        )
        VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(name)
    .bind(payload.location.trim())
    .bind(&payload.panel_role)
    .bind(&payload.bus_type)
    .bind(&payload.breaker_style)
    .bind(&payload.column_layout)
    .bind(&payload.phase_layout)
    .bind(if payload.plug_on_neutral { 1i64 } else { 0i64 })
    .bind(payload.total_slots)
    .bind(split_upper)
    .bind(payload.main_amperage)
    .bind(payload.voltage.trim())
    .bind(payload.manufacturer.trim())
    .bind(payload.model_number.trim())
    .bind(&payload.notes)
    .bind(payload.sort_order)
    .bind(&now)
    .bind(&now)
    .execute(&state.pool)
    .await?;

    let detail = fetch_panel_detail(&state.pool, &id).await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

pub async fn get(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<PanelDetailDto>, AppError> {
    let detail = fetch_panel_detail(&state.pool, &id).await?;
    Ok(Json(detail))
}

pub async fn update(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
    Json(payload): Json<UpsertPanelPayload>,
) -> Result<Json<PanelDetailDto>, AppError> {
    let name = payload.name.trim();
    if name.is_empty() {
        return Err(AppError::BadRequest("Panel name is required".to_string()));
    }
    validate_panel_payload_bounds(&payload)?;

    let split_upper = if payload.bus_type == "split_bus" {
        payload.split_upper_slots
    } else {
        None
    };

    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;

    let existing_panel = fetch_panel_row_conn(&mut tx, &id).await?;
    if existing_panel.status == "archived" {
        return Err(AppError::BadRequest(
            "Archived panels are read-only".to_string(),
        ));
    }

    let new_cfg = PanelValidationConfig {
        status: existing_panel.status.clone(),
        panel_role: payload.panel_role.clone(),
        bus_type: payload.bus_type.clone(),
        breaker_style: payload.breaker_style.clone(),
        column_layout: payload.column_layout.clone(),
        phase_layout: payload.phase_layout.clone(),
        total_slots: payload.total_slots,
        split_upper_slots: split_upper,
    };

    let existing_breakers = fetch_panel_breakers_conn(&mut tx, &existing_panel).await?;
    let placement_inputs: Vec<BreakerPlacementInput> = existing_breakers
        .iter()
        .map(BreakerDto::to_placement_input)
        .collect();
    validate_panel_resize(&new_cfg, &placement_inputs)?;

    let now = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        UPDATE panels
        SET name = ?, location = ?, panel_role = ?, bus_type = ?, breaker_style = ?,
            column_layout = ?, phase_layout = ?, plug_on_neutral = ?, total_slots = ?,
            split_upper_slots = ?, main_amperage = ?, voltage = ?, manufacturer = ?,
            model_number = ?, notes = ?, sort_order = ?, updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(name)
    .bind(payload.location.trim())
    .bind(&payload.panel_role)
    .bind(&payload.bus_type)
    .bind(&payload.breaker_style)
    .bind(&payload.column_layout)
    .bind(&payload.phase_layout)
    .bind(if payload.plug_on_neutral { 1i64 } else { 0i64 })
    .bind(payload.total_slots)
    .bind(split_upper)
    .bind(payload.main_amperage)
    .bind(payload.voltage.trim())
    .bind(payload.manufacturer.trim())
    .bind(payload.model_number.trim())
    .bind(&payload.notes)
    .bind(payload.sort_order)
    .bind(&now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;

    // Sync breaker bus_section if switching between split_bus and non-split_bus
    if payload.bus_type != "split_bus" {
        sqlx::query("UPDATE breakers SET bus_section = 'main', updated_at = ? WHERE panel_id = ?")
            .bind(&now)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    } else if let Some(upper_max) = split_upper {
        for b in &existing_breakers {
            if b.bus_section == "main" {
                let all_upper = b.slots.iter().all(|s| s.slot_number <= upper_max);
                let next_sec = if all_upper { "upper" } else { "lower" };
                sqlx::query("UPDATE breakers SET bus_section = ?, updated_at = ? WHERE id = ?")
                    .bind(next_sec)
                    .bind(&now)
                    .bind(&b.id)
                    .execute(&mut *tx)
                    .await?;
            }
        }
    }

    tx.commit().await?;

    let detail = fetch_panel_detail(&state.pool, &id).await?;
    Ok(Json(detail))
}

pub async fn delete(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<OkResponse>, AppError> {
    let _guard = state.backup_lock.lock().await;
    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;
    let panel = sqlx::query_as::<_, PanelRow>("SELECT * FROM panels WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Panel '{id}' not found")))?;

    let upgrade_ref = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM panel_upgrades WHERE source_panel_id = ? OR target_panel_id = ?",
    )
    .bind(&id)
    .bind(&id)
    .fetch_one(&mut *tx)
    .await?;
    if upgrade_ref.count > 0 {
        return Err(AppError::Conflict(
            "Cannot delete a panel referenced by an upgrade plan".to_string(),
        ));
    }

    sqlx::query("DELETE FROM panels WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    if let Some(photo) = panel.photo_path {
        cleanup_upload_if_unreferenced(&state.pool, &state.config.uploads_dir(), &photo).await;
    }

    Ok(Json(OkResponse { ok: true }))
}

pub async fn upload_photo(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
    multipart: Multipart,
) -> Result<Json<PanelDetailDto>, AppError> {
    let bytes = extract_multipart_file(multipart, "file", MAX_UPLOAD_BYTES).await?;
    let _guard = state.backup_lock.lock().await;
    let panel = fetch_panel_row(&state.pool, &id).await?;
    if panel.status == "archived" {
        return Err(AppError::BadRequest(
            "Archived panels are read-only".to_string(),
        ));
    }

    let filename = save_validated_image(&state.config.uploads_dir(), &bytes).await?;
    let now = Utc::now().to_rfc3339();

    let res = sqlx::query("UPDATE panels SET photo_path = ?, updated_at = ? WHERE id = ?")
        .bind(&filename)
        .bind(&now)
        .bind(&id)
        .execute(&state.pool)
        .await;

    match res {
        Ok(done) if done.rows_affected() > 0 => {}
        Ok(_) => {
            let _ = tokio::fs::remove_file(state.config.uploads_dir().join(&filename)).await;
            return Err(AppError::NotFound(format!("Panel '{id}' not found")));
        }
        Err(err) => {
            let _ = tokio::fs::remove_file(state.config.uploads_dir().join(&filename)).await;
            return Err(err.into());
        }
    }

    if let Some(old_photo) = panel.photo_path {
        cleanup_upload_if_unreferenced(&state.pool, &state.config.uploads_dir(), &old_photo).await;
    }

    let detail = fetch_panel_detail(&state.pool, &id).await?;
    Ok(Json(detail))
}

pub async fn delete_photo(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<PanelDetailDto>, AppError> {
    let _guard = state.backup_lock.lock().await;
    let panel = fetch_panel_row(&state.pool, &id).await?;
    if panel.status == "archived" {
        return Err(AppError::BadRequest(
            "Archived panels are read-only".to_string(),
        ));
    }
    let now = Utc::now().to_rfc3339();

    sqlx::query("UPDATE panels SET photo_path = NULL, updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&id)
        .execute(&state.pool)
        .await?;

    if let Some(old_photo) = panel.photo_path {
        cleanup_upload_if_unreferenced(&state.pool, &state.config.uploads_dir(), &old_photo).await;
    }

    let detail = fetch_panel_detail(&state.pool, &id).await?;
    Ok(Json(detail))
}

pub fn validate_panel_payload_bounds(payload: &UpsertPanelPayload) -> Result<(), AppError> {
    validate_max_len(payload.name.trim(), MAX_NAME_LEN, "Panel name")?;
    validate_max_len(payload.location.trim(), MAX_NAME_LEN, "Location")?;
    validate_max_len(payload.voltage.trim(), 64, "Voltage")?;
    validate_max_len(payload.manufacturer.trim(), MAX_NAME_LEN, "Manufacturer")?;
    validate_max_len(payload.model_number.trim(), MAX_NAME_LEN, "Model number")?;
    validate_max_len(&payload.notes, MAX_NOTES_LEN, "Notes")?;
    if let Some(amps) = payload.main_amperage
        && !(1..=MAX_MAIN_AMPERAGE).contains(&amps)
    {
        return Err(AppError::BadRequest(format!(
            "main_amperage must be between 1 and {MAX_MAIN_AMPERAGE}"
        )));
    }
    Ok(())
}

pub async fn fetch_panel_row(pool: &SqlitePool, id: &str) -> Result<PanelRow, AppError> {
    let mut conn = pool.acquire().await?;
    fetch_panel_row_conn(&mut conn, id).await
}

pub async fn fetch_panel_row_conn(
    conn: &mut SqliteConnection,
    id: &str,
) -> Result<PanelRow, AppError> {
    sqlx::query_as::<_, PanelRow>("SELECT * FROM panels WHERE id = ?")
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Panel '{id}' not found")))
}

pub async fn fetch_panel_breakers(
    pool: &SqlitePool,
    panel: &PanelRow,
) -> Result<Vec<BreakerDto>, AppError> {
    let mut conn = pool.acquire().await?;
    fetch_panel_breakers_conn(&mut conn, panel).await
}

pub async fn fetch_panel_breakers_conn(
    conn: &mut SqliteConnection,
    panel: &PanelRow,
) -> Result<Vec<BreakerDto>, AppError> {
    let projection = fetch_planned_panel_projected_fixtures_conn(conn, panel).await?;
    fetch_panel_breakers_with_projection_conn(conn, panel, projection.as_ref()).await
}

async fn fetch_panel_breakers_with_projection_conn(
    conn: &mut SqliteConnection,
    panel: &PanelRow,
    projection: Option<&PlannedPanelProjection>,
) -> Result<Vec<BreakerDto>, AppError> {
    let rows = sqlx::query_as::<_, BreakerRow>(
        "SELECT * FROM breakers WHERE panel_id = ? ORDER BY created_at ASC",
    )
    .bind(&panel.id)
    .fetch_all(&mut *conn)
    .await?;

    let slot_rows = sqlx::query_as::<_, BreakerSlotRow>(
        "SELECT breaker_id, slot_number, half_slot FROM breaker_slots WHERE panel_id = ? ORDER BY slot_number ASC, half_slot ASC",
    )
    .bind(&panel.id)
    .fetch_all(&mut *conn)
    .await?;

    let mut slots_by_breaker: HashMap<String, Vec<SlotClaim>> = HashMap::new();
    for s in slot_rows {
        slots_by_breaker
            .entry(s.breaker_id)
            .or_default()
            .push(SlotClaim {
                slot_number: s.slot_number,
                half_slot: s.half_slot,
            });
    }

    let accessory_counts = sqlx::query_as::<_, GroupedCountRow>(
        r#"
        SELECT breaker_id AS id, COUNT(*) AS count
        FROM panel_accessories
        WHERE panel_id = ? AND breaker_id IS NOT NULL
        GROUP BY breaker_id
        "#,
    )
    .bind(&panel.id)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|r| (r.id, r.count))
    .collect::<HashMap<_, _>>();

    let target_panel_names = sqlx::query_as::<_, PanelNameRow>("SELECT id, name FROM panels")
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|r| (r.id, r.name))
        .collect::<HashMap<_, _>>();

    let (fixture_counts, outlet_loads, light_counts) = if panel.status == "planned" {
        if let Some(proj) = projection {
            let mut fixture_to_target: HashMap<&str, &str> = HashMap::new();
            let mut f_counts: HashMap<String, i64> = HashMap::new();
            let mut l_counts: HashMap<String, i64> = HashMap::new();
            for pf in &proj.fixtures {
                fixture_to_target.insert(pf.fixture_id.as_str(), pf.target_breaker_id.as_str());
                *f_counts.entry(pf.target_breaker_id.clone()).or_insert(0) += 1;
                if pf.fixture_type == "light" {
                    *l_counts.entry(pf.target_breaker_id.clone()).or_insert(0) += 1;
                }
            }

            let acc_rows = sqlx::query_as::<_, SourceOutletAccessoryLoadRow>(
                r#"
                SELECT oa.fixture_id, oa.amps, oa.quantity, oa.duty_cycle
                FROM outlet_accessories oa
                JOIN fixtures f ON f.id = oa.fixture_id
                JOIN breakers b ON b.id = f.breaker_id
                WHERE b.panel_id = ?
                "#,
            )
            .bind(&proj.source_panel_id)
            .fetch_all(&mut *conn)
            .await?;

            let mut o_loads: HashMap<String, (f64, f64, f64, f64, i64)> = HashMap::new();
            for oa in acc_rows {
                let Some(&target_breaker_id) = fixture_to_target.get(oa.fixture_id.as_str()) else {
                    continue;
                };
                let entry = o_loads
                    .entry(target_breaker_id.to_string())
                    .or_insert((0.0, 0.0, 0.0, 0.0, 0));
                let total = oa.amps * (oa.quantity as f64);
                match oa.duty_cycle.as_str() {
                    "intermittent" => entry.1 += total,
                    "temporary" => {
                        entry.2 += total;
                        if oa.amps > entry.3 {
                            entry.3 = oa.amps;
                        }
                    }
                    _ => entry.0 += total,
                }
                entry.4 += 1;
            }

            (f_counts, o_loads, l_counts)
        } else {
            (HashMap::new(), HashMap::new(), HashMap::new())
        }
    } else {
        let f_counts = sqlx::query_as::<_, GroupedCountRow>(
            r#"
            SELECT f.breaker_id AS id, COUNT(*) AS count
            FROM fixtures f
            JOIN breakers b ON b.id = f.breaker_id
            WHERE b.panel_id = ?
            GROUP BY f.breaker_id
            "#,
        )
        .bind(&panel.id)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|r| (r.id, r.count))
        .collect::<HashMap<_, _>>();

        let o_loads = sqlx::query_as::<_, BreakerLoadAggRow>(
            r#"
            SELECT f.breaker_id AS id,
                   COALESCE(SUM(CASE WHEN oa.duty_cycle = 'continuous' THEN oa.amps * oa.quantity ELSE 0.0 END), 0.0) AS continuous_amps,
                   COALESCE(SUM(CASE WHEN oa.duty_cycle = 'intermittent' THEN oa.amps * oa.quantity ELSE 0.0 END), 0.0) AS intermittent_amps,
                   COALESCE(SUM(CASE WHEN oa.duty_cycle = 'temporary' THEN oa.amps * oa.quantity ELSE 0.0 END), 0.0) AS temporary_amps,
                   COALESCE(MAX(CASE WHEN oa.duty_cycle = 'temporary' THEN oa.amps ELSE 0.0 END), 0.0) AS max_temporary_amps,
                   COUNT(oa.id) AS item_count
            FROM outlet_accessories oa
            JOIN fixtures f ON f.id = oa.fixture_id
            JOIN breakers b ON b.id = f.breaker_id
            WHERE b.panel_id = ?
            GROUP BY f.breaker_id
            "#,
        )
        .bind(&panel.id)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|r| {
            (
                r.id,
                (
                    r.continuous_amps,
                    r.intermittent_amps,
                    r.temporary_amps,
                    r.max_temporary_amps,
                    r.item_count,
                ),
            )
        })
        .collect::<HashMap<_, _>>();

        let l_counts = sqlx::query_as::<_, GroupedCountRow>(
            r#"
            SELECT f.breaker_id AS id, COUNT(*) AS count
            FROM fixtures f
            JOIN breakers b ON b.id = f.breaker_id
            WHERE b.panel_id = ? AND f.fixture_type = 'light'
            GROUP BY f.breaker_id
            "#,
        )
        .bind(&panel.id)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|r| (r.id, r.count))
        .collect::<HashMap<_, _>>();

        (f_counts, o_loads, l_counts)
    };

    let mut breakers: Vec<BreakerDto> = rows
        .into_iter()
        .map(|b| {
            let slots = slots_by_breaker.remove(&b.id).unwrap_or_default();
            let mut legs = BTreeSet::new();
            for s in &slots {
                legs.insert(
                    slot_phase_leg(
                        s.slot_number,
                        &panel.column_layout,
                        &panel.phase_layout,
                        panel.total_slots,
                    )
                    .as_str()
                    .to_string(),
                );
            }
            let target_panel_name = b
                .target_panel_id
                .as_ref()
                .and_then(|tid| target_panel_names.get(tid).cloned());
            let linked_fixture_count = *fixture_counts.get(&b.id).unwrap_or(&0);
            let linked_accessory_count = *accessory_counts.get(&b.id).unwrap_or(&0);
            let (
                continuous_outlet_amps,
                intermittent_outlet_amps,
                temporary_outlet_amps,
                max_temporary_amps,
                outlet_accessory_count,
            ) = outlet_loads
                .get(&b.id)
                .copied()
                .unwrap_or((0.0, 0.0, 0.0, 0.0, 0));
            let light_count = *light_counts.get(&b.id).unwrap_or(&0);
            let load_summary = compute_circuit_load_summary(
                continuous_outlet_amps,
                intermittent_outlet_amps,
                temporary_outlet_amps,
                max_temporary_amps,
                light_count,
            );

            BreakerDto {
                id: b.id,
                panel_id: b.panel_id,
                bus_section: b.bus_section,
                handle_tie_group: b.handle_tie_group,
                poles: b.poles,
                amperage: b.amperage,
                circuit_voltage: b.circuit_voltage,
                wire_gauge: b.wire_gauge,
                conductor_material: b.conductor_material,
                is_grounded: b.is_grounded,
                is_generator_backed: b.is_generator_backed != 0,
                protection_type: b.protection_type,
                device_role: b.device_role,
                target_panel_id: b.target_panel_id,
                target_panel_name,
                label: b.label,
                category: b.category,
                color: b.color,
                is_on: b.is_on != 0,
                notes: b.notes,
                slots,
                phase_legs: legs.into_iter().collect(),
                linked_fixture_count,
                linked_accessory_count,
                estimated_load_amps: load_summary.estimated_load_amps,
                continuous_load_amps: load_summary.continuous_amps,
                intermittent_load_amps: load_summary.intermittent_amps,
                temporary_load_amps: load_summary.temporary_amps,
                max_temporary_amps: load_summary.max_temporary_amps,
                nec_design_amps: load_summary.nec_design_amps,
                connected_peak_amps: load_summary.connected_peak_amps,
                outlet_accessory_count,
                created_at: b.created_at,
                updated_at: b.updated_at,
            }
        })
        .collect();

    breakers.sort_by_key(|b| {
        (
            b.slots.first().map(|s| s.slot_number).unwrap_or(i64::MAX),
            b.slots
                .first()
                .map(|s| s.half_slot.clone())
                .unwrap_or_default(),
        )
    });

    Ok(breakers)
}

pub async fn fetch_panel_detail(
    pool: &SqlitePool,
    panel_id: &str,
) -> Result<PanelDetailDto, AppError> {
    let mut tx = pool.begin_with("BEGIN DEFERRED").await?;
    let panel = fetch_panel_row_conn(&mut tx, panel_id).await?;
    let projection = fetch_planned_panel_projected_fixtures_conn(&mut tx, &panel).await?;
    let breakers =
        fetch_panel_breakers_with_projection_conn(&mut tx, &panel, projection.as_ref()).await?;

    let breaker_labels: HashMap<String, String> = breakers
        .iter()
        .map(|b| (b.id.clone(), b.label.clone()))
        .collect();

    let accessory_rows = sqlx::query_as::<_, AccessoryRow>(
        "SELECT * FROM panel_accessories WHERE panel_id = ? ORDER BY created_at ASC",
    )
    .bind(&panel.id)
    .fetch_all(&mut *tx)
    .await?;

    let accessories = accessory_rows
        .into_iter()
        .map(|a| {
            let breaker_label = a
                .breaker_id
                .as_ref()
                .and_then(|bid| breaker_labels.get(bid).cloned());
            AccessoryDto {
                id: a.id,
                panel_id: a.panel_id,
                breaker_id: a.breaker_id,
                breaker_label,
                source_accessory_id: a.source_accessory_id,
                accessory_type: a.accessory_type,
                name: a.name,
                manufacturer: a.manufacturer,
                model_number: a.model_number,
                install_date: a.install_date,
                health_status: a.health_status,
                last_inspected_date: a.last_inspected_date,
                notes: a.notes,
                created_at: a.created_at,
                updated_at: a.updated_at,
            }
        })
        .collect();

    let fed_by = sqlx::query_as::<_, FeederQueryRow>(
        r#"
        SELECT p.id AS panel_id, p.name AS panel_name,
               b.id AS breaker_id, b.label AS breaker_label
        FROM breakers b
        JOIN panels p ON p.id = b.panel_id
        WHERE b.target_panel_id = ? AND p.status = 'active'
        LIMIT 1
        "#,
    )
    .bind(&panel.id)
    .fetch_optional(&mut *tx)
    .await?
    .map(|r| FeederLinkDto {
        panel_id: r.panel_id,
        panel_name: r.panel_name,
        breaker_id: r.breaker_id,
        breaker_label: r.breaker_label,
    });

    let mut outlets_120v: HashSet<String> = HashSet::new();
    let mut outlets_240v: HashSet<String> = HashSet::new();
    if panel.status == "planned" {
        if let Some(proj) = &projection {
            for pf in &proj.fixtures {
                if !matches!(
                    pf.fixture_type.as_str(),
                    "outlet" | "gfci_outlet" | "outlet_240v"
                ) {
                    continue;
                }
                match outlet_expected_voltage(&pf.fixture_type) {
                    Some(120) => {
                        outlets_120v.insert(pf.target_breaker_id.clone());
                    }
                    Some(240) => {
                        outlets_240v.insert(pf.target_breaker_id.clone());
                    }
                    _ => {}
                }
            }
        }
    } else {
        let fixture_type_rows = sqlx::query_as::<_, BreakerFixtureTypeRow>(
            r#"
            SELECT DISTINCT f.breaker_id, f.fixture_type
            FROM fixtures f
            JOIN breakers b ON b.id = f.breaker_id
            WHERE b.panel_id = ? AND f.fixture_type IN ('outlet', 'gfci_outlet', 'outlet_240v')
            "#,
        )
        .bind(&panel.id)
        .fetch_all(&mut *tx)
        .await?;

        for row in fixture_type_rows {
            match outlet_expected_voltage(&row.fixture_type) {
                Some(120) => {
                    outlets_120v.insert(row.breaker_id);
                }
                Some(240) => {
                    outlets_240v.insert(row.breaker_id);
                }
                _ => {}
            }
        }
    }

    tx.commit().await?;

    let placement_inputs: Vec<BreakerPlacementInput> = breakers
        .iter()
        .map(|b| {
            let mut input = b.to_placement_input();
            input.has_120v_outlet_fixtures = outlets_120v.contains(&b.id);
            input.has_240v_outlet_fixtures = outlets_240v.contains(&b.id);
            input
        })
        .collect();
    let warnings = compute_panel_warnings(&panel.to_validation_config(), &placement_inputs);

    Ok(PanelDetailDto {
        id: panel.id,
        name: panel.name,
        location: panel.location,
        status: panel.status,
        panel_role: panel.panel_role,
        bus_type: panel.bus_type,
        breaker_style: panel.breaker_style,
        column_layout: panel.column_layout,
        phase_layout: panel.phase_layout,
        plug_on_neutral: panel.plug_on_neutral != 0,
        total_slots: panel.total_slots,
        split_upper_slots: panel.split_upper_slots,
        main_amperage: panel.main_amperage,
        voltage: panel.voltage,
        manufacturer: panel.manufacturer,
        model_number: panel.model_number,
        photo_path: panel.photo_path,
        notes: panel.notes,
        sort_order: panel.sort_order,
        fed_by,
        breakers,
        accessories,
        warnings,
        created_at: panel.created_at,
        updated_at: panel.updated_at,
    })
}
