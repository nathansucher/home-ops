use std::collections::{HashMap, HashSet};

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::Utc;
use sqlx::{FromRow, SqliteConnection};
use uuid::Uuid;

use crate::auth::AuthSession;
use crate::domain::accessory_catalog::{
    compute_circuit_load_summary, fixture_base_load_amps, round_amps,
};
use crate::domain::slot_validation::{validate_breaker_placement, BreakerPlacementInput};
use crate::domain::validation::{validate_hex_color, validate_max_len, MAX_NAME_LEN, MAX_NOTES_LEN};
use crate::error::AppError;
use crate::models::floor::{OutletAccessoryDto, OutletAccessoryRow};
use crate::models::panel::{
    BreakerDto, BreakerFixtureLoadDto, BreakerLoadsDto, BreakerRow, UpsertBreakerPayload,
};
use crate::routes::outlet_accessories::outlet_accessory_row_to_dto;
use crate::routes::panels::{
    fetch_panel_breakers, fetch_panel_breakers_conn, fetch_panel_row, fetch_panel_row_conn,
    fetch_planned_panel_projected_fixtures_conn,
};
use crate::routes::{normalize_opt, OkResponse};
use crate::AppState;

#[derive(Debug, FromRow)]
struct TargetPanelStatusRow {
    id: String,
    status: String,
}

#[derive(Debug, FromRow)]
struct TargetEdgeRow {
    target_panel_id: String,
}

#[derive(Debug, FromRow)]
struct BreakerFixtureRow {
    fixture_id: String,
    fixture_name: String,
    fixture_type: String,
    room_name: Option<String>,
    floor_name: String,
}

#[derive(Debug, FromRow)]
struct CountRow {
    count: i64,
}

fn validate_breaker_payload_fields(payload: &UpsertBreakerPayload) -> Result<String, AppError> {
    validate_max_len(payload.label.trim(), MAX_NAME_LEN, "Breaker label")?;
    validate_max_len(payload.category.trim(), MAX_NAME_LEN, "Category")?;
    validate_max_len(&payload.notes, MAX_NOTES_LEN, "Notes")?;
    if let Some(ref wg) = payload.wire_gauge {
        validate_max_len(wg.trim(), 64, "Wire gauge")?;
    }
    if let Some(ref ht) = payload.handle_tie_group {
        validate_max_len(ht.trim(), 64, "Handle-tie group")?;
    }
    validate_hex_color(&payload.color)
}

pub async fn create(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(panel_id): Path<String>,
    Json(payload): Json<UpsertBreakerPayload>,
) -> Result<(StatusCode, Json<BreakerDto>), AppError> {
    let valid_color = validate_breaker_payload_fields(&payload)?;
    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;

    let panel = fetch_panel_row_conn(&mut tx, &panel_id).await?;
    if panel.status == "archived" {
        return Err(AppError::BadRequest(
            "Archived panels are read-only".to_string(),
        ));
    }

    let existing_breakers = fetch_panel_breakers_conn(&mut tx, &panel).await?;
    let existing_inputs: Vec<BreakerPlacementInput> = existing_breakers
        .iter()
        .map(BreakerDto::to_placement_input)
        .collect();

    let target_panel_id = normalize_opt(payload.target_panel_id.as_deref());
    if let Some(ref tid) = target_panel_id {
        validate_subpanel_link(&mut tx, &panel.id, &panel.status, tid).await?;
    }

    let candidate = payload_to_input(None, &payload);
    validate_breaker_placement(
        &panel.to_validation_config(),
        &candidate,
        &existing_inputs,
        None,
    )?;

    let breaker_id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO breakers (
            id, panel_id, bus_section, handle_tie_group, poles, amperage,
            circuit_voltage, wire_gauge, conductor_material, is_grounded,
            is_generator_backed, protection_type, device_role, target_panel_id,
            label, category, color, is_on, notes, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&breaker_id)
    .bind(&panel.id)
    .bind(&payload.bus_section)
    .bind(normalize_opt(payload.handle_tie_group.as_deref()))
    .bind(payload.poles)
    .bind(payload.amperage)
    .bind(normalize_opt(payload.circuit_voltage.as_deref()))
    .bind(normalize_opt(payload.wire_gauge.as_deref()))
    .bind(&payload.conductor_material)
    .bind(&payload.is_grounded)
    .bind(if payload.is_generator_backed { 1i64 } else { 0i64 })
    .bind(&payload.protection_type)
    .bind(&payload.device_role)
    .bind(&target_panel_id)
    .bind(payload.label.trim())
    .bind(payload.category.trim())
    .bind(&valid_color)
    .bind(if payload.is_on { 1i64 } else { 0i64 })
    .bind(&payload.notes)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    for slot in &payload.slots {
        let res = sqlx::query(
            "INSERT INTO breaker_slots (breaker_id, panel_id, slot_number, half_slot) VALUES (?, ?, ?, ?)",
        )
        .bind(&breaker_id)
        .bind(&panel.id)
        .bind(slot.slot_number)
        .bind(&slot.half_slot)
        .execute(&mut *tx)
        .await;

        if let Err(err) = res {
            if let sqlx::Error::Database(db_err) = &err
                && db_err.is_unique_violation()
            {
                return Err(AppError::Conflict(format!(
                    "Slot collision at {}{}",
                    slot.slot_number, slot.half_slot
                )));
            }
            return Err(err.into());
        }
    }

    tx.commit().await?;

    let updated = fetch_panel_breakers(&state.pool, &panel)
        .await?
        .into_iter()
        .find(|b| b.id == breaker_id)
        .ok_or_else(|| AppError::NotFound("Created breaker not found".to_string()))?;

    Ok((StatusCode::CREATED, Json(updated)))
}

pub async fn update(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
    Json(payload): Json<UpsertBreakerPayload>,
) -> Result<Json<BreakerDto>, AppError> {
    let valid_color = validate_breaker_payload_fields(&payload)?;
    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;

    let breaker = sqlx::query_as::<_, BreakerRow>("SELECT * FROM breakers WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Breaker '{id}' not found")))?;

    let panel = fetch_panel_row_conn(&mut tx, &breaker.panel_id).await?;
    if panel.status == "archived" {
        return Err(AppError::BadRequest(
            "Archived panels are read-only".to_string(),
        ));
    }

    if payload.device_role == "blank" {
        let linked = sqlx::query_as::<_, CountRow>(
            "SELECT COUNT(*) AS count FROM fixtures WHERE breaker_id = ?",
        )
        .bind(&id)
        .fetch_one(&mut *tx)
        .await?;
        if linked.count > 0 {
            return Err(AppError::BadRequest(
                "Unlink floor-plan fixtures before changing this breaker to a blank filler plate"
                    .to_string(),
            ));
        }
    }

    let existing_breakers = fetch_panel_breakers_conn(&mut tx, &panel).await?;
    let existing_inputs: Vec<BreakerPlacementInput> = existing_breakers
        .iter()
        .map(BreakerDto::to_placement_input)
        .collect();

    let target_panel_id = normalize_opt(payload.target_panel_id.as_deref());
    if let Some(ref tid) = target_panel_id {
        validate_subpanel_link(&mut tx, &panel.id, &panel.status, tid).await?;
    }

    let candidate = payload_to_input(Some(id.clone()), &payload);
    validate_breaker_placement(
        &panel.to_validation_config(),
        &candidate,
        &existing_inputs,
        Some(&id),
    )?;

    let now = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        UPDATE breakers
        SET bus_section = ?, handle_tie_group = ?, poles = ?, amperage = ?,
            circuit_voltage = ?, wire_gauge = ?, conductor_material = ?, is_grounded = ?,
            is_generator_backed = ?, protection_type = ?, device_role = ?, target_panel_id = ?,
            label = ?, category = ?, color = ?, is_on = ?, notes = ?, updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(&payload.bus_section)
    .bind(normalize_opt(payload.handle_tie_group.as_deref()))
    .bind(payload.poles)
    .bind(payload.amperage)
    .bind(normalize_opt(payload.circuit_voltage.as_deref()))
    .bind(normalize_opt(payload.wire_gauge.as_deref()))
    .bind(&payload.conductor_material)
    .bind(&payload.is_grounded)
    .bind(if payload.is_generator_backed { 1i64 } else { 0i64 })
    .bind(&payload.protection_type)
    .bind(&payload.device_role)
    .bind(&target_panel_id)
    .bind(payload.label.trim())
    .bind(payload.category.trim())
    .bind(&valid_color)
    .bind(if payload.is_on { 1i64 } else { 0i64 })
    .bind(&payload.notes)
    .bind(&now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM breaker_slots WHERE breaker_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;

    for slot in &payload.slots {
        let res = sqlx::query(
            "INSERT INTO breaker_slots (breaker_id, panel_id, slot_number, half_slot) VALUES (?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&panel.id)
        .bind(slot.slot_number)
        .bind(&slot.half_slot)
        .execute(&mut *tx)
        .await;

        if let Err(err) = res {
            if let sqlx::Error::Database(db_err) = &err
                && db_err.is_unique_violation()
            {
                return Err(AppError::Conflict(format!(
                    "Slot collision at {}{}",
                    slot.slot_number, slot.half_slot
                )));
            }
            return Err(err.into());
        }
    }

    tx.commit().await?;

    let updated = fetch_panel_breakers(&state.pool, &panel)
        .await?
        .into_iter()
        .find(|b| b.id == id)
        .ok_or_else(|| AppError::NotFound("Updated breaker not found".to_string()))?;

    Ok(Json(updated))
}

pub async fn delete(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<OkResponse>, AppError> {
    let breaker = sqlx::query_as::<_, BreakerRow>("SELECT * FROM breakers WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Breaker '{id}' not found")))?;

    let panel = fetch_panel_row(&state.pool, &breaker.panel_id).await?;
    if panel.status == "archived" {
        return Err(AppError::BadRequest(
            "Archived panels are read-only".to_string(),
        ));
    }

    sqlx::query("DELETE FROM breakers WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;

    Ok(Json(OkResponse { ok: true }))
}

pub async fn get_loads(
    State(state): State<AppState>,
    _session: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<BreakerLoadsDto>, AppError> {
    let mut tx = state.pool.begin_with("BEGIN DEFERRED").await?;

    let breaker = sqlx::query_as::<_, BreakerRow>("SELECT * FROM breakers WHERE id = ?")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Breaker '{id}' not found")))?;

    let panel = fetch_panel_row_conn(&mut tx, &breaker.panel_id).await?;

    let (fixture_rows, accessory_rows) = if panel.status == "planned" {
        let projection = fetch_planned_panel_projected_fixtures_conn(&mut tx, &panel).await?;
        let mapped_fixture_ids: HashSet<String> = projection
            .as_ref()
            .map(|proj| {
                proj.fixtures
                    .iter()
                    .filter(|pf| pf.target_breaker_id == id)
                    .map(|pf| pf.fixture_id.clone())
                    .collect()
            })
            .unwrap_or_default();

        if mapped_fixture_ids.is_empty() {
            (Vec::new(), Vec::new())
        } else {
            let source_panel_id = projection.unwrap().source_panel_id;
            let all_fixtures = sqlx::query_as::<_, BreakerFixtureRow>(
                r#"
                SELECT fx.id AS fixture_id, fx.name AS fixture_name, fx.fixture_type,
                       r.name AS room_name, fl.name AS floor_name
                FROM fixtures fx
                JOIN floors fl ON fl.id = fx.floor_id
                LEFT JOIN rooms r ON r.id = fx.room_id
                JOIN breakers b ON b.id = fx.breaker_id
                WHERE b.panel_id = ?
                ORDER BY fl.level_order ASC, r.name ASC, fx.name ASC
                "#,
            )
            .bind(&source_panel_id)
            .fetch_all(&mut *tx)
            .await?;

            let all_accessories = sqlx::query_as::<_, OutletAccessoryRow>(
                r#"
                SELECT oa.*
                FROM outlet_accessories oa
                JOIN fixtures fx ON fx.id = oa.fixture_id
                JOIN breakers b ON b.id = fx.breaker_id
                WHERE b.panel_id = ?
                ORDER BY oa.created_at ASC
                "#,
            )
            .bind(&source_panel_id)
            .fetch_all(&mut *tx)
            .await?;

            let f_rows = all_fixtures
                .into_iter()
                .filter(|fx| mapped_fixture_ids.contains(&fx.fixture_id))
                .collect();
            let a_rows = all_accessories
                .into_iter()
                .filter(|oa| mapped_fixture_ids.contains(&oa.fixture_id))
                .collect();
            (f_rows, a_rows)
        }
    } else {
        let f_rows = sqlx::query_as::<_, BreakerFixtureRow>(
            r#"
            SELECT fx.id AS fixture_id, fx.name AS fixture_name, fx.fixture_type,
                   r.name AS room_name, fl.name AS floor_name
            FROM fixtures fx
            JOIN floors fl ON fl.id = fx.floor_id
            LEFT JOIN rooms r ON r.id = fx.room_id
            WHERE fx.breaker_id = ?
            ORDER BY fl.level_order ASC, r.name ASC, fx.name ASC
            "#,
        )
        .bind(&id)
        .fetch_all(&mut *tx)
        .await?;

        let a_rows = sqlx::query_as::<_, OutletAccessoryRow>(
            r#"
            SELECT oa.*
            FROM outlet_accessories oa
            JOIN fixtures fx ON fx.id = oa.fixture_id
            WHERE fx.breaker_id = ?
            ORDER BY oa.created_at ASC
            "#,
        )
        .bind(&id)
        .fetch_all(&mut *tx)
        .await?;

        (f_rows, a_rows)
    };

    tx.commit().await?;

    let mut accessories_by_fixture: HashMap<String, Vec<OutletAccessoryDto>> = HashMap::new();
    let mut outlet_accessory_count: i64 = 0;
    for row in accessory_rows {
        outlet_accessory_count += 1;
        accessories_by_fixture
            .entry(row.fixture_id.clone())
            .or_default()
            .push(outlet_accessory_row_to_dto(row));
    }

    let mut continuous_outlet_amps = 0.0;
    let mut intermittent_outlet_amps = 0.0;
    let mut temporary_outlet_amps = 0.0;
    let mut max_temporary_amps = 0.0_f64;
    let mut light_count: i64 = 0;

    let fixtures: Vec<BreakerFixtureLoadDto> = fixture_rows
        .into_iter()
        .map(|fx| {
            if fx.fixture_type == "light" {
                light_count += 1;
            }
            let accessories = accessories_by_fixture
                .remove(&fx.fixture_id)
                .unwrap_or_default();
            let mut accessory_amps = 0.0;
            for acc in &accessories {
                let total = acc.amps * (acc.quantity as f64);
                accessory_amps += total;
                match acc.duty_cycle.as_str() {
                    "intermittent" => intermittent_outlet_amps += total,
                    "temporary" => {
                        temporary_outlet_amps += total;
                        if acc.amps > max_temporary_amps {
                            max_temporary_amps = acc.amps;
                        }
                    }
                    _ => continuous_outlet_amps += total,
                }
            }
            let total_load_amps =
                round_amps(accessory_amps + fixture_base_load_amps(&fx.fixture_type));
            BreakerFixtureLoadDto {
                fixture_id: fx.fixture_id,
                fixture_name: fx.fixture_name,
                fixture_type: fx.fixture_type,
                room_name: fx.room_name,
                floor_name: fx.floor_name,
                total_load_amps,
                accessories,
            }
        })
        .collect();

    let summary = compute_circuit_load_summary(
        continuous_outlet_amps,
        intermittent_outlet_amps,
        temporary_outlet_amps,
        max_temporary_amps,
        light_count,
    );

    Ok(Json(BreakerLoadsDto {
        breaker_id: id,
        estimated_load_amps: summary.estimated_load_amps,
        continuous_load_amps: summary.continuous_amps,
        intermittent_load_amps: summary.intermittent_amps,
        temporary_load_amps: summary.temporary_amps,
        max_temporary_amps: summary.max_temporary_amps,
        nec_design_amps: summary.nec_design_amps,
        connected_peak_amps: summary.connected_peak_amps,
        outlet_accessory_count,
        fixtures,
    }))
}

fn payload_to_input(id: Option<String>, payload: &UpsertBreakerPayload) -> BreakerPlacementInput {
    BreakerPlacementInput {
        id,
        bus_section: payload.bus_section.clone(),
        handle_tie_group: normalize_opt(payload.handle_tie_group.as_deref()),
        poles: payload.poles,
        amperage: payload.amperage,
        circuit_voltage: normalize_opt(payload.circuit_voltage.as_deref()),
        wire_gauge: normalize_opt(payload.wire_gauge.as_deref()),
        conductor_material: payload.conductor_material.clone(),
        is_grounded: payload.is_grounded.clone(),
        protection_type: payload.protection_type.clone(),
        device_role: payload.device_role.clone(),
        label: payload.label.clone(),
        slots: payload.slots.clone(),
        estimated_load_amps: 0.0,
        continuous_load_amps: 0.0,
        nec_design_amps: 0.0,
        has_120v_outlet_fixtures: false,
        has_240v_outlet_fixtures: false,
    }
}

async fn validate_subpanel_link(
    conn: &mut SqliteConnection,
    source_panel_id: &str,
    source_status: &str,
    target_panel_id: &str,
) -> Result<(), AppError> {
    if source_panel_id == target_panel_id {
        return Err(AppError::BadRequest(
            "A panel cannot feed itself".to_string(),
        ));
    }

    let target = sqlx::query_as::<_, TargetPanelStatusRow>(
        "SELECT id, status FROM panels WHERE id = ?",
    )
    .bind(target_panel_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::BadRequest(format!("Target panel '{target_panel_id}' not found")))?;

    if target.status == "archived" {
        return Err(AppError::BadRequest(
            "Cannot feed an archived panel".to_string(),
        ));
    }
    if source_status == "active" && target.status != "active" {
        return Err(AppError::BadRequest(
            "An active panel can only feed another active panel".to_string(),
        ));
    }

    // BFS from target_panel_id to ensure we never cycle back to source_panel_id.
    let mut visited: HashSet<String> = HashSet::new();
    let mut stack: Vec<String> = vec![target.id];

    while let Some(curr) = stack.pop() {
        if curr == source_panel_id {
            return Err(AppError::BadRequest(
                "Subpanel feeder loop detected: target panel feeds back into this panel".to_string(),
            ));
        }
        if !visited.insert(curr.clone()) {
            continue;
        }
        let next_rows = sqlx::query_as::<_, TargetEdgeRow>(
            "SELECT target_panel_id FROM breakers WHERE panel_id = ? AND target_panel_id IS NOT NULL",
        )
        .bind(&curr)
        .fetch_all(&mut *conn)
        .await?;
        for r in next_rows {
            stack.push(r.target_panel_id);
        }
    }

    Ok(())
}
