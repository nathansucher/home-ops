use std::collections::{BTreeMap, BTreeSet};

use axum::extract::{Query, State};
use axum::Json;
use chrono::{Datelike, Days, Utc};
use serde::Deserialize;
use sqlx::FromRow;

use crate::auth::AuthSession;
use crate::domain::accessory_catalog::compute_circuit_load_summary;
use crate::domain::maintenance_schedule::validate_iso_date;
use crate::error::AppError;
use crate::models::asset::AssetDto;
use crate::models::consumable::{ConsumableDto, ConsumableRow};
use crate::models::maintenance::MaintenanceTaskDto;
use crate::models::overview::{
    CategorySpendDto, MonthlySpendDto, OverviewAccessoryAlertDto, OverviewAssetsDto,
    OverviewBreakerOverloadDto, OverviewConsumablesDto, OverviewElectricalDto,
    OverviewMaintenanceDto, OverviewProjectsDto, OverviewResponseDto, SpendAnalyticsDto,
};
use crate::models::project::ProjectSummaryDto;
use crate::AppState;

#[derive(Debug, FromRow)]
struct CountRow {
    count: i64,
}

#[derive(Debug, FromRow)]
struct SumRow {
    total: i64,
}

#[derive(Debug, FromRow)]
struct SpendEntryRow {
    date_str: String,
    category: String,
    amount_cents: i64,
}

#[derive(Debug, FromRow)]
struct YearRow {
    yr: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SpendAnalyticsQuery {
    pub year: Option<String>,
}

#[derive(Debug, FromRow)]
struct BudgetRow {
    total_budget_cents: i64,
    total_spent_cents: i64,
}

#[derive(Debug, FromRow)]
struct BreakerLoadRow {
    breaker_id: String,
    panel_id: String,
    panel_name: String,
    label: String,
    amperage: i64,
    continuous_amps: f64,
    intermittent_amps: f64,
    temporary_amps: f64,
    max_temporary_amps: f64,
    light_count: i64,
}

#[derive(Debug, Deserialize)]
pub struct OverviewQuery {
    pub today: Option<String>,
}

pub async fn get_overview(
    State(state): State<AppState>,
    _session: AuthSession,
    Query(query): Query<OverviewQuery>,
) -> Result<Json<OverviewResponseDto>, AppError> {
    let today_date = match query.today.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => validate_iso_date(raw, "today")?,
        None => Utc::now().date_naive(),
    };
    let today = today_date.format("%Y-%m-%d").to_string();
    let soon_date = today_date
        .checked_add_days(Days::new(14))
        .unwrap_or(today_date)
        .format("%Y-%m-%d")
        .to_string();

    let active_maint = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM maintenance_tasks WHERE status = 'active'",
    )
    .fetch_one(&state.pool)
    .await?
    .count;

    let overdue_count = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM maintenance_tasks WHERE status = 'active' AND next_due_date IS NOT NULL AND next_due_date < ?",
    )
    .bind(&today)
    .fetch_one(&state.pool)
    .await?
    .count;

    let due_soon_count = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM maintenance_tasks WHERE status = 'active' AND next_due_date IS NOT NULL AND next_due_date >= ? AND next_due_date <= ?",
    )
    .bind(&today)
    .bind(&soon_date)
    .fetch_one(&state.pool)
    .await?
    .count;

    let overdue_tasks = sqlx::query_as::<_, MaintenanceTaskDto>(
        r#"
        SELECT
            t.id, t.title, t.description, t.category, t.priority, t.status,
            t.schedule_type, t.interval_value, t.interval_unit, t.anchor_mode,
            t.next_due_date, t.last_completed_at, t.estimated_minutes,
            t.estimated_cost_cents, t.consumables_notes,
            t.floor_id, fl.name AS floor_name,
            t.room_id, r.name AS room_name,
            t.fixture_id, fx.name AS fixture_name,
            t.panel_id, p.name AS panel_name,
            t.asset_id, a.name AS asset_name,
            (SELECT COUNT(*) FROM maintenance_logs ml WHERE ml.task_id = t.id) AS log_count,
            t.created_at, t.updated_at
        FROM maintenance_tasks t
        LEFT JOIN floors fl ON fl.id = t.floor_id
        LEFT JOIN rooms r ON r.id = t.room_id
        LEFT JOIN fixtures fx ON fx.id = t.fixture_id
        LEFT JOIN panels p ON p.id = t.panel_id
        LEFT JOIN assets a ON a.id = t.asset_id
        WHERE t.status = 'active' AND t.next_due_date IS NOT NULL AND t.next_due_date < ?
        ORDER BY t.next_due_date ASC
        LIMIT 8
        "#,
    )
    .bind(&today)
    .fetch_all(&state.pool)
    .await?;

    let upcoming_tasks = sqlx::query_as::<_, MaintenanceTaskDto>(
        r#"
        SELECT
            t.id, t.title, t.description, t.category, t.priority, t.status,
            t.schedule_type, t.interval_value, t.interval_unit, t.anchor_mode,
            t.next_due_date, t.last_completed_at, t.estimated_minutes,
            t.estimated_cost_cents, t.consumables_notes,
            t.floor_id, fl.name AS floor_name,
            t.room_id, r.name AS room_name,
            t.fixture_id, fx.name AS fixture_name,
            t.panel_id, p.name AS panel_name,
            t.asset_id, a.name AS asset_name,
            (SELECT COUNT(*) FROM maintenance_logs ml WHERE ml.task_id = t.id) AS log_count,
            t.created_at, t.updated_at
        FROM maintenance_tasks t
        LEFT JOIN floors fl ON fl.id = t.floor_id
        LEFT JOIN rooms r ON r.id = t.room_id
        LEFT JOIN fixtures fx ON fx.id = t.fixture_id
        LEFT JOIN panels p ON p.id = t.panel_id
        LEFT JOIN assets a ON a.id = t.asset_id
        WHERE t.status = 'active' AND t.next_due_date IS NOT NULL AND t.next_due_date >= ? AND t.next_due_date <= ?
        ORDER BY t.next_due_date ASC
        LIMIT 8
        "#,
    )
    .bind(&today)
    .bind(&soon_date)
    .fetch_all(&state.pool)
    .await?;

    let active_projects_count = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM projects WHERE status IN ('planning', 'in_progress', 'on_hold')",
    )
    .fetch_one(&state.pool)
    .await?
    .count;

    let budget_totals = sqlx::query_as::<_, BudgetRow>(
        r#"
        SELECT
            COALESCE(SUM(COALESCE(p.budget_cents, 0)), 0) AS total_budget_cents,
            COALESCE((
                SELECT SUM(pe.amount_cents * pe.quantity)
                FROM project_expenses pe
                JOIN projects p2 ON p2.id = pe.project_id
                WHERE p2.status IN ('planning', 'in_progress', 'on_hold')
                  AND pe.status IN ('purchased', 'ordered')
            ), 0) AS total_spent_cents
        FROM projects p
        WHERE p.status IN ('planning', 'in_progress', 'on_hold')
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let active_projects = sqlx::query_as::<_, ProjectSummaryDto>(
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
        WHERE p.status IN ('planning', 'in_progress', 'on_hold')
        ORDER BY CASE p.status WHEN 'in_progress' THEN 0 WHEN 'planning' THEN 1 ELSE 2 END ASC,
                 p.updated_at DESC
        LIMIT 6
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let panel_count = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM panels WHERE status = 'active'",
    )
    .fetch_one(&state.pool)
    .await?
    .count;

    let active_upgrade_count = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM panel_upgrades WHERE status IN ('draft', 'ready')",
    )
    .fetch_one(&state.pool)
    .await?
    .count;

    let replace_accessories = sqlx::query_as::<_, OverviewAccessoryAlertDto>(
        r#"
        SELECT pa.id, pa.panel_id, p.name AS panel_name, pa.name,
               pa.accessory_type, pa.health_status, pa.last_inspected_date
        FROM panel_accessories pa
        JOIN panels p ON p.id = pa.panel_id
        WHERE pa.health_status = 'replace' AND p.status = 'active'
        ORDER BY p.name ASC, pa.name ASC
        LIMIT 10
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    // Separate subqueries prevent join fanout between outlet accessories and light fixtures.
    let breaker_loads = sqlx::query_as::<_, BreakerLoadRow>(
        r#"
        SELECT
            b.id AS breaker_id,
            b.panel_id,
            p.name AS panel_name,
            b.label,
            b.amperage,
            COALESCE(oa_agg.continuous_amps, 0.0) AS continuous_amps,
            COALESCE(oa_agg.intermittent_amps, 0.0) AS intermittent_amps,
            COALESCE(oa_agg.temporary_amps, 0.0) AS temporary_amps,
            COALESCE(oa_agg.max_temporary_amps, 0.0) AS max_temporary_amps,
            COALESCE(lt_agg.light_count, 0) AS light_count
        FROM breakers b
        JOIN panels p ON p.id = b.panel_id
        LEFT JOIN (
            SELECT
                f.breaker_id,
                COALESCE(SUM(CASE WHEN oa.duty_cycle = 'continuous' THEN oa.amps * oa.quantity ELSE 0.0 END), 0.0) AS continuous_amps,
                COALESCE(SUM(CASE WHEN oa.duty_cycle = 'intermittent' THEN oa.amps * oa.quantity ELSE 0.0 END), 0.0) AS intermittent_amps,
                COALESCE(SUM(CASE WHEN oa.duty_cycle = 'temporary' THEN oa.amps * oa.quantity ELSE 0.0 END), 0.0) AS temporary_amps,
                COALESCE(MAX(CASE WHEN oa.duty_cycle = 'temporary' THEN oa.amps ELSE 0.0 END), 0.0) AS max_temporary_amps
            FROM outlet_accessories oa
            JOIN fixtures f ON f.id = oa.fixture_id
            WHERE f.breaker_id IS NOT NULL
            GROUP BY f.breaker_id
        ) oa_agg ON oa_agg.breaker_id = b.id
        LEFT JOIN (
            SELECT f.breaker_id, COUNT(*) AS light_count
            FROM fixtures f
            WHERE f.breaker_id IS NOT NULL AND f.fixture_type = 'light'
            GROUP BY f.breaker_id
        ) lt_agg ON lt_agg.breaker_id = b.id
        WHERE p.status = 'active'
          AND b.device_role != 'blank'
          AND b.amperage IS NOT NULL
          AND b.amperage > 0
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let mut overloaded_breakers: Vec<OverviewBreakerOverloadDto> = breaker_loads
        .into_iter()
        .filter_map(|row| {
            let summary = compute_circuit_load_summary(
                row.continuous_amps,
                row.intermittent_amps,
                row.temporary_amps,
                row.max_temporary_amps,
                row.light_count,
            );
            let load = summary.estimated_load_amps;
            let limit = row.amperage as f64;
            if !load.is_finite() || load <= limit {
                return None;
            }
            let mut load_pct = ((load / limit) * 100.0).round() as i64;
            if load_pct <= 100 {
                load_pct = 101;
            }
            Some(OverviewBreakerOverloadDto {
                breaker_id: row.breaker_id,
                panel_id: row.panel_id,
                panel_name: row.panel_name,
                label: row.label,
                amperage: row.amperage,
                estimated_load_amps: load,
                load_pct,
            })
        })
        .collect();
    overloaded_breakers.sort_by(|a, b| {
        b.load_pct
            .cmp(&a.load_pct)
            .then_with(|| a.panel_name.cmp(&b.panel_name))
            .then_with(|| a.label.cmp(&b.label))
            .then_with(|| a.breaker_id.cmp(&b.breaker_id))
    });
    let overloaded_breaker_count = overloaded_breakers.len() as i64;
    overloaded_breakers.truncate(20);

    let warranty_cutoff = today_date
        .checked_add_days(Days::new(60))
        .unwrap_or(today_date)
        .format("%Y-%m-%d")
        .to_string();

    let active_assets_count = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM assets WHERE status != 'retired'",
    )
    .fetch_one(&state.pool)
    .await?
    .count;

    let needs_repair_count = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM assets WHERE status = 'needs_repair'",
    )
    .fetch_one(&state.pool)
    .await?
    .count;

    let expiring_warranties = sqlx::query_as::<_, AssetDto>(
        r#"
        SELECT
            a.id, a.name, a.category, a.status,
            a.manufacturer, a.model_number, a.serial_number,
            a.purchase_date, a.install_date, a.purchase_price_cents,
            a.warranty_expires_date, a.expected_lifespan_years, a.photo_path,
            a.floor_id, fl.name AS floor_name,
            a.room_id, r.name AS room_name,
            a.fixture_id, fx.name AS fixture_name,
            a.panel_id, p.name AS panel_name,
            a.notes,
            (SELECT COUNT(*) FROM documents d WHERE d.asset_id = a.id) AS document_count,
            (SELECT COUNT(*) FROM maintenance_tasks mt WHERE mt.asset_id = a.id) AS maintenance_count,
            a.created_at, a.updated_at
        FROM assets a
        LEFT JOIN floors fl ON fl.id = a.floor_id
        LEFT JOIN rooms r ON r.id = a.room_id
        LEFT JOIN fixtures fx ON fx.id = a.fixture_id
        LEFT JOIN panels p ON p.id = a.panel_id
        WHERE a.status != 'retired'
          AND a.warranty_expires_date IS NOT NULL
          AND a.warranty_expires_date >= ?
          AND a.warranty_expires_date <= ?
        ORDER BY a.warranty_expires_date ASC
        LIMIT 8
        "#,
    )
    .bind(&today)
    .bind(&warranty_cutoff)
    .fetch_all(&state.pool)
    .await?;

    let consumables_total = sqlx::query_as::<_, CountRow>("SELECT COUNT(*) AS count FROM consumables")
        .fetch_one(&state.pool)
        .await?
        .count;

    let low_stock_count = sqlx::query_as::<_, CountRow>(
        "SELECT COUNT(*) AS count FROM consumables WHERE quantity_on_hand <= reorder_threshold",
    )
    .fetch_one(&state.pool)
    .await?
    .count;

    let low_stock_rows = sqlx::query_as::<_, ConsumableRow>(
        r#"
        SELECT
            c.id, c.name, c.category, c.part_spec, c.brand,
            c.quantity_on_hand, c.reorder_threshold, c.unit_cost_cents,
            c.purchase_url, c.asset_id, a.name AS asset_name,
            c.maintenance_task_id, mt.title AS maintenance_task_title,
            c.room_id, r.name AS room_name,
            c.last_restocked_at, c.notes, c.created_at, c.updated_at
        FROM consumables c
        LEFT JOIN assets a ON a.id = c.asset_id
        LEFT JOIN maintenance_tasks mt ON mt.id = c.maintenance_task_id
        LEFT JOIN rooms r ON r.id = c.room_id
        WHERE c.quantity_on_hand <= c.reorder_threshold
        ORDER BY c.quantity_on_hand ASC, LOWER(c.name) ASC
        LIMIT 8
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let low_stock_items: Vec<ConsumableDto> =
        low_stock_rows.into_iter().map(Into::into).collect();

    Ok(Json(OverviewResponseDto {
        today,
        maintenance: OverviewMaintenanceDto {
            active_count: active_maint,
            overdue_count,
            due_soon_count,
            overdue_tasks,
            upcoming_tasks,
        },
        projects: OverviewProjectsDto {
            active_count: active_projects_count,
            total_budget_cents: budget_totals.total_budget_cents,
            total_spent_cents: budget_totals.total_spent_cents,
            active_projects,
        },
        assets: OverviewAssetsDto {
            active_count: active_assets_count,
            needs_repair_count,
            expiring_warranties,
        },
        electrical: OverviewElectricalDto {
            panel_count,
            active_upgrade_count,
            replace_accessories,
            overloaded_breaker_count,
            overloaded_breakers,
        },
        consumables: OverviewConsumablesDto {
            total_count: consumables_total,
            low_stock_count,
            low_stock_items,
        },
    }))
}

const MONTH_LABELS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

fn parse_month_index(date_str: &str) -> Option<usize> {
    let slice = date_str.get(5..7)?;
    let m: usize = slice.parse().ok()?;
    if (1..=12).contains(&m) {
        Some(m - 1)
    } else {
        None
    }
}

pub async fn get_spend_analytics(
    State(state): State<AppState>,
    _session: AuthSession,
    Query(query): Query<SpendAnalyticsQuery>,
) -> Result<Json<SpendAnalyticsDto>, AppError> {
    let current_year = Utc::now().year().to_string();
    let year = match query.year.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            if raw.len() != 4 || !raw.chars().all(|c| c.is_ascii_digit()) {
                return Err(AppError::BadRequest(
                    "year must be a 4-digit year".to_string(),
                ));
            }
            raw.to_string()
        }
        None => current_year.clone(),
    };

    let mut available_set: BTreeSet<String> = BTreeSet::new();
    available_set.insert(current_year);
    available_set.insert(year.clone());

    let year_rows = sqlx::query_as::<_, YearRow>(
        r#"
        SELECT DISTINCT substr(ml.completed_at, 1, 4) AS yr
        FROM maintenance_logs ml
        WHERE ml.actual_cost_cents IS NOT NULL
        UNION
        SELECT DISTINCT substr(COALESCE(NULLIF(TRIM(pe.incurred_date), ''), pe.created_at), 1, 4) AS yr
        FROM project_expenses pe
        WHERE pe.status IN ('purchased', 'ordered')
        UNION
        SELECT DISTINCT substr(COALESCE(NULLIF(TRIM(a.purchase_date), ''), NULLIF(TRIM(a.install_date), '')), 1, 4) AS yr
        FROM assets a
        WHERE a.purchase_price_cents IS NOT NULL
          AND COALESCE(NULLIF(TRIM(a.purchase_date), ''), NULLIF(TRIM(a.install_date), '')) IS NOT NULL
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    for r in year_rows {
        if let Some(yr) = r.yr
            && yr.len() == 4
            && yr.chars().all(|c| c.is_ascii_digit())
        {
            available_set.insert(yr);
        }
    }
    let available_years: Vec<String> = available_set.into_iter().rev().collect();

    let mut monthly: Vec<MonthlySpendDto> = MONTH_LABELS
        .iter()
        .enumerate()
        .map(|(i, label)| MonthlySpendDto {
            month: (i + 1) as u32,
            label,
            maintenance_cents: 0,
            project_cents: 0,
            asset_cents: 0,
            total_cents: 0,
        })
        .collect();
    let mut by_category_map: BTreeMap<String, i64> = BTreeMap::new();
    let mut maintenance_cents = 0i64;
    let mut project_cents = 0i64;
    let mut asset_cents = 0i64;

    let maint_rows = sqlx::query_as::<_, SpendEntryRow>(
        r#"
        SELECT ml.completed_at AS date_str, mt.category AS category, ml.actual_cost_cents AS amount_cents
        FROM maintenance_logs ml
        JOIN maintenance_tasks mt ON mt.id = ml.task_id
        WHERE ml.actual_cost_cents IS NOT NULL
          AND substr(ml.completed_at, 1, 4) = ?
        "#,
    )
    .bind(&year)
    .fetch_all(&state.pool)
    .await?;

    for r in maint_rows {
        maintenance_cents = maintenance_cents.saturating_add(r.amount_cents);
        let entry = by_category_map.entry(r.category).or_default();
        *entry = entry.saturating_add(r.amount_cents);
        if let Some(idx) = parse_month_index(&r.date_str) {
            monthly[idx].maintenance_cents =
                monthly[idx].maintenance_cents.saturating_add(r.amount_cents);
            monthly[idx].total_cents = monthly[idx].total_cents.saturating_add(r.amount_cents);
        }
    }

    let proj_rows = sqlx::query_as::<_, SpendEntryRow>(
        r#"
        SELECT COALESCE(NULLIF(TRIM(pe.incurred_date), ''), pe.created_at) AS date_str,
               p.category AS category,
               (pe.amount_cents * pe.quantity) AS amount_cents
        FROM project_expenses pe
        JOIN projects p ON p.id = pe.project_id
        WHERE pe.status IN ('purchased', 'ordered')
          AND substr(COALESCE(NULLIF(TRIM(pe.incurred_date), ''), pe.created_at), 1, 4) = ?
        "#,
    )
    .bind(&year)
    .fetch_all(&state.pool)
    .await?;

    for r in proj_rows {
        project_cents = project_cents.saturating_add(r.amount_cents);
        let entry = by_category_map.entry(r.category).or_default();
        *entry = entry.saturating_add(r.amount_cents);
        if let Some(idx) = parse_month_index(&r.date_str) {
            monthly[idx].project_cents = monthly[idx].project_cents.saturating_add(r.amount_cents);
            monthly[idx].total_cents = monthly[idx].total_cents.saturating_add(r.amount_cents);
        }
    }

    let asset_rows = sqlx::query_as::<_, SpendEntryRow>(
        r#"
        SELECT COALESCE(NULLIF(TRIM(a.purchase_date), ''), NULLIF(TRIM(a.install_date), '')) AS date_str,
               a.category AS category,
               a.purchase_price_cents AS amount_cents
        FROM assets a
        WHERE a.purchase_price_cents IS NOT NULL
          AND substr(COALESCE(NULLIF(TRIM(a.purchase_date), ''), NULLIF(TRIM(a.install_date), '')), 1, 4) = ?
        "#,
    )
    .bind(&year)
    .fetch_all(&state.pool)
    .await?;

    for r in asset_rows {
        asset_cents = asset_cents.saturating_add(r.amount_cents);
        let entry = by_category_map.entry(r.category).or_default();
        *entry = entry.saturating_add(r.amount_cents);
        if let Some(idx) = parse_month_index(&r.date_str) {
            monthly[idx].asset_cents = monthly[idx].asset_cents.saturating_add(r.amount_cents);
            monthly[idx].total_cents = monthly[idx].total_cents.saturating_add(r.amount_cents);
        }
    }

    let consumables_inventory_value_cents = sqlx::query_as::<_, SumRow>(
        "SELECT COALESCE(SUM(quantity_on_hand * COALESCE(unit_cost_cents, 0)), 0) AS total FROM consumables",
    )
    .fetch_one(&state.pool)
    .await?
    .total;

    let mut by_category: Vec<CategorySpendDto> = by_category_map
        .into_iter()
        .filter(|(_, amt)| *amt > 0)
        .map(|(category, amount_cents)| CategorySpendDto {
            category,
            amount_cents,
        })
        .collect();
    by_category.sort_by(|a, b| b.amount_cents.cmp(&a.amount_cents).then_with(|| a.category.cmp(&b.category)));

    Ok(Json(SpendAnalyticsDto {
        year,
        available_years,
        total_cents: maintenance_cents
            .saturating_add(project_cents)
            .saturating_add(asset_cents),
        maintenance_cents,
        project_cents,
        asset_cents,
        consumables_inventory_value_cents,
        monthly,
        by_category,
    }))
}
