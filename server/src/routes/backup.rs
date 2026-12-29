use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use axum::body::Body;
use axum::extract::{Multipart, Query, Request, State};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::Response;
use axum::Json;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqliteConnection};
use tokio::io::AsyncWriteExt;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::auth::AuthSession;
use crate::domain::accessory_catalog::{
    find_catalog_item, outlet_expected_voltage, round_amps, DEFAULT_DUTY_CYCLE,
    MAX_ACCESSORIES_PER_OUTLET, MAX_ACCESSORY_AMPS, MAX_ACCESSORY_QUANTITY, MIN_ACCESSORY_AMPS,
    VALID_ACCESSORY_CATEGORIES, VALID_DUTY_CYCLES,
};
use crate::domain::maintenance_schedule::{
    validate_enum, validate_iso_date, VALID_ANCHOR_MODES, VALID_INTERVAL_UNITS,
    VALID_MAINTENANCE_CATEGORIES, VALID_MAINTENANCE_STATUSES, VALID_PRIORITIES,
    VALID_SCHEDULE_TYPES,
};
use crate::models::asset::{VALID_ASSET_CATEGORIES, VALID_ASSET_STATUSES, VALID_SPEC_TYPES};
use crate::models::consumable::VALID_CONSUMABLE_CATEGORIES;
use crate::models::document::VALID_DOC_TYPES;
use crate::models::project::{
    default_expense_quantity, MAX_EXPENSE_QUANTITY, VALID_EXPENSE_STATUSES, VALID_EXPENSE_TYPES,
    VALID_PERMIT_STATUSES, VALID_PHOTO_STAGES, VALID_PROJECT_CATEGORIES, VALID_PROJECT_STATUSES,
};
use crate::models::system_pin::{
    pin_type_allowed_for_layer, VALID_PIN_TYPES, VALID_SYSTEM_LAYERS,
};
use crate::models::vendor::VALID_VENDOR_TRADES;
use crate::domain::slot_validation::{
    validate_breaker_placement, validate_panel_config, BreakerPlacementInput,
    PanelValidationConfig, SlotClaim,
};
use crate::domain::upload_safety::{
    detect_document_magic, ensure_not_symlink, sanitize_filename,
    validate_document_filename_extension, MAX_UPLOAD_BYTES,
};
use crate::domain::validation::{
    validate_checklist_json, validate_finite_coord, validate_hex_color, validate_max_len,
    validate_optional_http_url, MAX_COORD_ABS, MAX_MAIN_AMPERAGE, MAX_NAME_LEN, MAX_NOTES_LEN,
    MAX_POINTS_COUNT,
};
use crate::error::AppError;
use crate::models::floor::Point2D;
use crate::models::upgrade::PreCutoverSnapshot;
use crate::AppState;

pub const BACKUP_SCHEMA_VERSION: u32 = 1;
const MAX_BACKUP_JSON_BYTES: usize = 10 * 1024 * 1024;
const MAX_BACKUP_IMPORT_BYTES: usize = 50 * 1024 * 1024;
const MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES: usize = 100 * 1024 * 1024;
const MAX_ZIP_ENTRIES: usize = 1_000;

struct TempFileGuard {
    path: PathBuf,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

struct StagedFilesGuard(Vec<StagedUpload>);

impl StagedFilesGuard {
    fn new() -> Self {
        Self(Vec::new())
    }

    fn push(&mut self, item: StagedUpload) {
        self.0.push(item);
    }

    fn len(&self) -> usize {
        self.0.len()
    }

    fn pop(&mut self) -> Option<StagedUpload> {
        self.0.pop()
    }
}

impl Drop for StagedFilesGuard {
    fn drop(&mut self) {
        for (staged, _, _) in &self.0 {
            let _ = std::fs::remove_file(staged);
        }
    }
}

async fn extract_multipart_file_to_path(
    mut multipart: Multipart,
    field_name: &str,
    dest_path: &Path,
    max_bytes: usize,
) -> Result<TempFileGuard, AppError> {
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Invalid multipart payload: {e}")))?
    {
        if field.name() == Some(field_name) {
            let guard = TempFileGuard::new(dest_path.to_path_buf());
            let mut file = tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(dest_path)
                .await
                .map_err(AppError::internal)?;
            let mut written: usize = 0;

            while let Some(chunk) = field
                .chunk()
                .await
                .map_err(|e| AppError::BadRequest(format!("Failed reading upload: {e}")))?
            {
                written = written.saturating_add(chunk.len());
                if written > max_bytes {
                    return Err(AppError::BadRequest(format!(
                        "Uploaded file exceeds maximum allowed size of {max_bytes} bytes"
                    )));
                }
                file.write_all(&chunk).await.map_err(AppError::internal)?;
            }

            file.flush().await.map_err(AppError::internal)?;
            drop(file);
            return Ok(guard);
        }
    }

    Err(AppError::BadRequest(format!(
        "Missing '{field_name}' field"
    )))
}

#[derive(Debug, Deserialize)]
pub struct ExportQuery {
    pub format: Option<String>,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupPanel {
    pub id: String,
    pub name: String,
    pub location: String,
    pub status: String,
    pub panel_role: String,
    pub bus_type: String,
    pub breaker_style: String,
    pub column_layout: String,
    pub phase_layout: String,
    pub plug_on_neutral: i64,
    pub total_slots: i64,
    pub split_upper_slots: Option<i64>,
    pub main_amperage: Option<i64>,
    pub voltage: String,
    pub manufacturer: String,
    pub model_number: String,
    pub photo_path: Option<String>,
    pub notes: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupBreaker {
    pub id: String,
    pub panel_id: String,
    pub bus_section: String,
    pub handle_tie_group: Option<String>,
    pub poles: i64,
    pub amperage: Option<i64>,
    pub circuit_voltage: Option<String>,
    pub wire_gauge: Option<String>,
    pub conductor_material: String,
    pub is_grounded: String,
    pub is_generator_backed: i64,
    pub protection_type: String,
    pub device_role: String,
    pub target_panel_id: Option<String>,
    pub label: String,
    pub category: String,
    pub color: String,
    pub is_on: i64,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupBreakerSlot {
    pub breaker_id: String,
    pub panel_id: String,
    pub slot_number: i64,
    pub half_slot: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupAccessory {
    pub id: String,
    pub panel_id: String,
    pub breaker_id: Option<String>,
    pub source_accessory_id: Option<String>,
    pub accessory_type: String,
    pub name: String,
    pub manufacturer: String,
    pub model_number: String,
    pub install_date: Option<String>,
    pub health_status: String,
    pub last_inspected_date: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupFloor {
    pub id: String,
    pub name: String,
    pub level_order: i64,
    pub canvas_width: i64,
    pub canvas_height: i64,
    pub background_image: Option<String>,
    pub background_opacity: f64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupRoom {
    pub id: String,
    pub floor_id: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub points_json: Option<String>,
    pub color: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupFixture {
    pub id: String,
    pub floor_id: String,
    pub room_id: Option<String>,
    pub breaker_id: Option<String>,
    pub protected_by_fixture_id: Option<String>,
    pub linked_panel_id: Option<String>,
    pub name: String,
    pub fixture_type: String,
    pub x: f64,
    pub y: f64,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupOutletAccessory {
    pub id: String,
    pub fixture_id: String,
    pub catalog_key: Option<String>,
    pub name: String,
    pub category: String,
    pub amps: f64,
    pub voltage: i64,
    pub quantity: i64,
    #[serde(default)]
    pub duty_cycle: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupPanelUpgrade {
    pub id: String,
    pub name: String,
    pub source_panel_id: String,
    pub target_panel_id: String,
    pub status: String,
    pub target_date: Option<String>,
    pub electrician_notes: String,
    pub checklist_json: String,
    pub pre_cutover_snapshot_json: Option<String>,
    pub completed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupUpgradeMapping {
    pub id: String,
    pub upgrade_id: String,
    pub source_breaker_id: String,
    pub target_breaker_id: Option<String>,
    pub action: String,
    pub cutover_notes: String,
    pub created_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupUpgradeFixtureOverride {
    pub upgrade_id: String,
    pub fixture_id: String,
    pub target_breaker_id: Option<String>,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupMaintenanceTask {
    pub id: String,
    pub title: String,
    pub description: String,
    pub category: String,
    pub priority: String,
    pub status: String,
    pub schedule_type: String,
    pub interval_value: Option<i64>,
    pub interval_unit: Option<String>,
    pub anchor_mode: String,
    pub next_due_date: Option<String>,
    pub last_completed_at: Option<String>,
    pub estimated_minutes: Option<i64>,
    pub estimated_cost_cents: Option<i64>,
    pub consumables_notes: String,
    pub floor_id: Option<String>,
    pub room_id: Option<String>,
    pub fixture_id: Option<String>,
    pub panel_id: Option<String>,
    #[serde(default)]
    pub asset_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupMaintenanceLog {
    pub id: String,
    pub task_id: String,
    pub completed_at: String,
    pub performed_by: String,
    pub actual_cost_cents: Option<i64>,
    pub duration_minutes: Option<i64>,
    pub notes: String,
    pub photo_path: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupProject {
    pub id: String,
    pub title: String,
    pub description: String,
    pub category: String,
    pub status: String,
    pub priority: String,
    pub budget_cents: Option<i64>,
    pub target_start_date: Option<String>,
    pub target_end_date: Option<String>,
    pub completed_at: Option<String>,
    pub contractor_name: String,
    pub contractor_contact: String,
    pub permit_number: String,
    pub permit_status: String,
    pub floor_id: Option<String>,
    pub room_id: Option<String>,
    pub panel_upgrade_id: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupProjectTask {
    pub id: String,
    pub project_id: String,
    pub phase: String,
    pub title: String,
    pub is_completed: i64,
    pub due_date: Option<String>,
    pub completed_at: Option<String>,
    pub sort_order: i64,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupProjectExpense {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub expense_type: String,
    pub amount_cents: i64,
    #[serde(default = "default_expense_quantity")]
    pub quantity: i64,
    pub vendor: String,
    #[serde(default)]
    pub url: String,
    pub incurred_date: Option<String>,
    pub status: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupProjectPhoto {
    pub id: String,
    pub project_id: String,
    pub stage: String,
    pub caption: String,
    pub file_path: String,
    pub taken_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupAsset {
    pub id: String,
    pub name: String,
    pub category: String,
    pub status: String,
    pub manufacturer: String,
    pub model_number: String,
    pub serial_number: String,
    pub purchase_date: Option<String>,
    pub install_date: Option<String>,
    pub purchase_price_cents: Option<i64>,
    pub warranty_expires_date: Option<String>,
    pub expected_lifespan_years: Option<i64>,
    pub photo_path: Option<String>,
    pub floor_id: Option<String>,
    pub room_id: Option<String>,
    pub fixture_id: Option<String>,
    pub panel_id: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupRoomSpec {
    pub id: String,
    pub room_id: String,
    pub spec_type: String,
    pub label: String,
    pub brand: String,
    pub color_name: String,
    pub color_hex: Option<String>,
    pub finish_or_sku: String,
    pub dimensions_or_qty: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupVendor {
    pub id: String,
    pub name: String,
    pub trade: String,
    pub phone: String,
    pub email: String,
    pub website: String,
    pub license_number: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupDocumentRecord {
    pub id: String,
    pub title: String,
    pub doc_type: String,
    pub file_path: String,
    pub original_filename: String,
    pub mime_type: String,
    pub file_size_bytes: i64,
    pub asset_id: Option<String>,
    pub project_id: Option<String>,
    pub room_id: Option<String>,
    pub panel_id: Option<String>,
    pub vendor_id: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupSystemPin {
    pub id: String,
    pub floor_id: String,
    pub room_id: Option<String>,
    pub asset_id: Option<String>,
    pub system_layer: String,
    pub pin_type: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub is_emergency_shutoff: i64,
    pub photo_path: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct BackupConsumable {
    pub id: String,
    pub name: String,
    pub category: String,
    pub part_spec: String,
    pub brand: String,
    pub quantity_on_hand: i64,
    pub reorder_threshold: i64,
    pub unit_cost_cents: Option<i64>,
    pub purchase_url: String,
    pub asset_id: Option<String>,
    pub maintenance_task_id: Option<String>,
    pub room_id: Option<String>,
    pub last_restocked_at: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupDocument {
    pub schema_version: u32,
    pub exported_at: String,
    pub panels: Vec<BackupPanel>,
    pub breakers: Vec<BackupBreaker>,
    pub breaker_slots: Vec<BackupBreakerSlot>,
    pub panel_accessories: Vec<BackupAccessory>,
    pub floors: Vec<BackupFloor>,
    pub rooms: Vec<BackupRoom>,
    pub fixtures: Vec<BackupFixture>,
    #[serde(default)]
    pub outlet_accessories: Vec<BackupOutletAccessory>,
    #[serde(default)]
    pub panel_upgrades: Vec<BackupPanelUpgrade>,
    #[serde(default)]
    pub upgrade_circuit_mappings: Vec<BackupUpgradeMapping>,
    #[serde(default)]
    pub upgrade_fixture_overrides: Vec<BackupUpgradeFixtureOverride>,
    #[serde(default)]
    pub maintenance_tasks: Vec<BackupMaintenanceTask>,
    #[serde(default)]
    pub maintenance_logs: Vec<BackupMaintenanceLog>,
    #[serde(default)]
    pub projects: Vec<BackupProject>,
    #[serde(default)]
    pub project_tasks: Vec<BackupProjectTask>,
    #[serde(default)]
    pub project_expenses: Vec<BackupProjectExpense>,
    #[serde(default)]
    pub project_photos: Vec<BackupProjectPhoto>,
    #[serde(default)]
    pub assets: Vec<BackupAsset>,
    #[serde(default)]
    pub room_specs: Vec<BackupRoomSpec>,
    #[serde(default)]
    pub vendors: Vec<BackupVendor>,
    #[serde(default)]
    pub documents: Vec<BackupDocumentRecord>,
    #[serde(default)]
    pub system_pins: Vec<BackupSystemPin>,
    #[serde(default)]
    pub consumables: Vec<BackupConsumable>,
}

#[derive(Debug, Serialize)]
pub struct BackupCounts {
    pub panels: usize,
    pub breakers: usize,
    pub accessories: usize,
    pub floors: usize,
    pub rooms: usize,
    pub fixtures: usize,
    pub outlet_accessories: usize,
    pub upgrades: usize,
    pub maintenance_tasks: usize,
    pub maintenance_logs: usize,
    pub projects: usize,
    pub assets: usize,
    pub room_specs: usize,
    pub vendors: usize,
    pub documents: usize,
    pub system_pins: usize,
    pub consumables: usize,
    pub uploads_restored: usize,
}

#[derive(Debug, Serialize)]
pub struct BackupImportResponse {
    pub ok: bool,
    pub counts: BackupCounts,
}

pub async fn export(
    State(state): State<AppState>,
    _session: AuthSession,
    Query(query): Query<ExportQuery>,
) -> Result<Response, AppError> {
    let format = query.format.as_deref().unwrap_or("zip");
    if !matches!(format, "zip" | "json") {
        return Err(AppError::BadRequest(format!(
            "Unsupported backup format '{format}': expected 'zip' or 'json'"
        )));
    }

    let _guard = state.backup_lock.lock().await;
    let mut tx = state.pool.begin_with("BEGIN DEFERRED").await?;

    let doc = BackupDocument {
        schema_version: BACKUP_SCHEMA_VERSION,
        exported_at: Utc::now().to_rfc3339(),
        panels: sqlx::query_as::<_, BackupPanel>(
            "SELECT * FROM panels ORDER BY sort_order ASC, created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        breakers: sqlx::query_as::<_, BackupBreaker>(
            "SELECT * FROM breakers ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        breaker_slots: sqlx::query_as::<_, BackupBreakerSlot>(
            "SELECT * FROM breaker_slots ORDER BY panel_id ASC, slot_number ASC, half_slot ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        panel_accessories: sqlx::query_as::<_, BackupAccessory>(
            "SELECT * FROM panel_accessories ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        floors: sqlx::query_as::<_, BackupFloor>(
            "SELECT * FROM floors ORDER BY level_order ASC, created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        rooms: sqlx::query_as::<_, BackupRoom>("SELECT * FROM rooms ORDER BY created_at ASC")
            .fetch_all(&mut *tx)
            .await?,
        fixtures: sqlx::query_as::<_, BackupFixture>(
            "SELECT * FROM fixtures ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        outlet_accessories: sqlx::query_as::<_, BackupOutletAccessory>(
            "SELECT * FROM outlet_accessories ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        panel_upgrades: sqlx::query_as::<_, BackupPanelUpgrade>(
            "SELECT * FROM panel_upgrades ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        upgrade_circuit_mappings: sqlx::query_as::<_, BackupUpgradeMapping>(
            "SELECT * FROM upgrade_circuit_mappings ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        upgrade_fixture_overrides: sqlx::query_as::<_, BackupUpgradeFixtureOverride>(
            "SELECT * FROM upgrade_fixture_overrides",
        )
        .fetch_all(&mut *tx)
        .await?,
        maintenance_tasks: sqlx::query_as::<_, BackupMaintenanceTask>(
            "SELECT * FROM maintenance_tasks ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        maintenance_logs: sqlx::query_as::<_, BackupMaintenanceLog>(
            "SELECT * FROM maintenance_logs ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        projects: sqlx::query_as::<_, BackupProject>(
            "SELECT * FROM projects ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        project_tasks: sqlx::query_as::<_, BackupProjectTask>(
            "SELECT * FROM project_tasks ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        project_expenses: sqlx::query_as::<_, BackupProjectExpense>(
            "SELECT * FROM project_expenses ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        project_photos: sqlx::query_as::<_, BackupProjectPhoto>(
            "SELECT * FROM project_photos ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        assets: sqlx::query_as::<_, BackupAsset>("SELECT * FROM assets ORDER BY created_at ASC")
            .fetch_all(&mut *tx)
            .await?,
        room_specs: sqlx::query_as::<_, BackupRoomSpec>(
            "SELECT * FROM room_specs ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        vendors: sqlx::query_as::<_, BackupVendor>("SELECT * FROM vendors ORDER BY created_at ASC")
            .fetch_all(&mut *tx)
            .await?,
        documents: sqlx::query_as::<_, BackupDocumentRecord>(
            "SELECT * FROM documents ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        system_pins: sqlx::query_as::<_, BackupSystemPin>(
            "SELECT * FROM system_pins ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
        consumables: sqlx::query_as::<_, BackupConsumable>(
            "SELECT * FROM consumables ORDER BY created_at ASC",
        )
        .fetch_all(&mut *tx)
        .await?,
    };

    tx.commit().await?;

    let json_bytes = serde_json::to_vec_pretty(&doc).map_err(AppError::internal)?;

    if format == "json" {
        let mut resp = Response::builder()
            .status(StatusCode::OK)
            .body(Body::from(json_bytes))
            .map_err(AppError::internal)?;
        resp.headers_mut().insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/json; charset=utf-8"),
        );
        resp.headers_mut().insert(
            CONTENT_DISPOSITION,
            HeaderValue::from_static("attachment; filename=\"home-ops-backup.json\""),
        );
        return Ok(resp);
    }

    // Collect unique referenced upload filenames
    let mut filenames: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for p in &doc.panels {
        if let Some(ref f) = p.photo_path
            && let Ok(safe) = sanitize_filename(f)
            && seen.insert(safe.to_string())
        {
            filenames.push(safe.to_string());
        }
    }
    for f in &doc.floors {
        if let Some(ref bg) = f.background_image
            && let Ok(safe) = sanitize_filename(bg)
            && seen.insert(safe.to_string())
        {
            filenames.push(safe.to_string());
        }
    }
    for ml in &doc.maintenance_logs {
        if let Some(ref photo) = ml.photo_path
            && let Ok(safe) = sanitize_filename(photo)
            && seen.insert(safe.to_string())
        {
            filenames.push(safe.to_string());
        }
    }
    for pp in &doc.project_photos {
        if let Ok(safe) = sanitize_filename(&pp.file_path)
            && seen.insert(safe.to_string())
        {
            filenames.push(safe.to_string());
        }
    }
    for a in &doc.assets {
        if let Some(ref photo) = a.photo_path
            && let Ok(safe) = sanitize_filename(photo)
            && seen.insert(safe.to_string())
        {
            filenames.push(safe.to_string());
        }
    }
    for d in &doc.documents {
        if let Ok(safe) = sanitize_filename(&d.file_path)
            && seen.insert(safe.to_string())
        {
            filenames.push(safe.to_string());
        }
    }
    for sp in &doc.system_pins {
        if let Some(ref photo) = sp.photo_path
            && let Ok(safe) = sanitize_filename(photo)
            && seen.insert(safe.to_string())
        {
            filenames.push(safe.to_string());
        }
    }

    let uploads_dir = state.config.uploads_dir();
    let data_dir = state.config.data_dir.clone();
    tokio::fs::create_dir_all(&data_dir)
        .await
        .map_err(AppError::internal)?;
    ensure_not_symlink(&data_dir).await?;

    let export_tmp_path = data_dir.join(format!(".tmp-export-{}.zip", Uuid::new_v4()));
    let _export_guard = tokio::task::spawn_blocking(move || -> Result<TempFileGuard, AppError> {
        let guard = TempFileGuard::new(export_tmp_path);
        let file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(guard.path())
            .map_err(AppError::internal)?;
        let mut zip = ZipWriter::new(std::io::BufWriter::new(file));
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        zip.start_file("backup.json", opts)
            .map_err(AppError::internal)?;
        zip.write_all(&json_bytes).map_err(AppError::internal)?;

        for name in filenames {
            let path = uploads_dir.join(&name);
            if let Ok(meta) = std::fs::symlink_metadata(&path)
                && !meta.file_type().is_symlink()
                && let Ok(mut src) = std::fs::File::open(&path)
            {
                zip.start_file(format!("uploads/{name}"), opts)
                    .map_err(AppError::internal)?;
                std::io::copy(&mut src, &mut zip).map_err(AppError::internal)?;
            }
        }

        let mut writer = zip.finish().map_err(AppError::internal)?;
        writer.flush().map_err(AppError::internal)?;
        Ok(guard)
    })
    .await
    .map_err(AppError::internal)??;

    let file_resp = ServeFile::new(_export_guard.path())
        .oneshot(Request::new(Body::empty()))
        .await
        .map_err(AppError::internal)?;

    if !file_resp.status().is_success() {
        return Err(AppError::internal(std::io::Error::other(format!(
            "Failed streaming backup archive (status {})",
            file_resp.status()
        ))));
    }

    let content_length = file_resp.headers().get(CONTENT_LENGTH).cloned();
    let mut resp = Response::builder()
        .status(StatusCode::OK)
        .body(Body::new(file_resp.into_body()))
        .map_err(AppError::internal)?;
    resp.headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));
    resp.headers_mut().insert(
        CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"home-ops-backup.zip\""),
    );
    if let Some(len) = content_length {
        resp.headers_mut().insert(CONTENT_LENGTH, len);
    }
    Ok(resp)
}

pub async fn import(
    State(state): State<AppState>,
    _session: AuthSession,
    headers: HeaderMap,
    multipart: Multipart,
) -> Result<Json<BackupImportResponse>, AppError> {
    let ct = headers
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    if !ct.starts_with("multipart/form-data") {
        return Err(AppError::BadRequest(
            "Upload backup as multipart/form-data with field 'file'".to_string(),
        ));
    }

    let data_dir = state.config.data_dir.clone();
    tokio::fs::create_dir_all(&data_dir)
        .await
        .map_err(AppError::internal)?;
    ensure_not_symlink(&data_dir).await?;

    let import_tmp_path = data_dir.join(format!(".tmp-import-{}", Uuid::new_v4()));
    let import_guard =
        extract_multipart_file_to_path(multipart, "file", &import_tmp_path, MAX_BACKUP_IMPORT_BYTES)
            .await?;

    let _guard = state.backup_lock.lock().await;

    let uploads_dir = state.config.uploads_dir();
    tokio::fs::create_dir_all(&uploads_dir)
        .await
        .map_err(AppError::internal)?;
    ensure_not_symlink(&uploads_dir).await?;

    let uploads_dir_for_extract = uploads_dir.clone();
    // Move import_guard into the blocking task so cancellation cannot unlink the archive mid-read.
    let (doc, mut staged_files) = tokio::task::spawn_blocking(move || {
        let _import_guard = import_guard;
        parse_validate_and_stage_backup(_import_guard.path(), &uploads_dir_for_extract)
    })
    .await
    .map_err(AppError::internal)??;

    let referenced_names = collect_referenced_filenames(&doc);

    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;
    apply_backup_inside_tx(&mut tx, &doc).await?;
    tx.commit().await?;

    let uploads_restored = staged_files.len();
    let mut restored_names: HashSet<String> = referenced_names;
    while let Some((staged, dest, fname)) = staged_files.pop() {
        if let Err(err) = tokio::fs::rename(&staged, &dest).await {
            tracing::warn!(error = %err, file = %fname, "Failed finalizing staged upload");
            let _ = tokio::fs::remove_file(&staged).await;
        }
        restored_names.insert(fname);
    }

    if let Ok(mut rd) = tokio::fs::read_dir(&uploads_dir).await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            if let Some(name) = entry.file_name().to_str()
                && !restored_names.contains(name)
            {
                let _ = tokio::fs::remove_file(entry.path()).await;
            }
        }
    }

    Ok(Json(BackupImportResponse {
        ok: true,
        counts: BackupCounts {
            panels: doc.panels.len(),
            breakers: doc.breakers.len(),
            accessories: doc.panel_accessories.len(),
            floors: doc.floors.len(),
            rooms: doc.rooms.len(),
            fixtures: doc.fixtures.len(),
            outlet_accessories: doc.outlet_accessories.len(),
            upgrades: doc.panel_upgrades.len(),
            maintenance_tasks: doc.maintenance_tasks.len(),
            maintenance_logs: doc.maintenance_logs.len(),
            projects: doc.projects.len(),
            assets: doc.assets.len(),
            room_specs: doc.room_specs.len(),
            vendors: doc.vendors.len(),
            documents: doc.documents.len(),
            system_pins: doc.system_pins.len(),
            consumables: doc.consumables.len(),
            uploads_restored,
        },
    }))
}

fn collect_referenced_filenames(doc: &BackupDocument) -> HashSet<String> {
    let mut referenced_names: HashSet<String> = HashSet::new();
    for p in &doc.panels {
        if let Some(ref f) = p.photo_path {
            referenced_names.insert(f.clone());
        }
    }
    for f in &doc.floors {
        if let Some(ref bg) = f.background_image {
            referenced_names.insert(bg.clone());
        }
    }
    for ml in &doc.maintenance_logs {
        if let Some(ref photo) = ml.photo_path {
            referenced_names.insert(photo.clone());
        }
    }
    for pp in &doc.project_photos {
        referenced_names.insert(pp.file_path.clone());
    }
    for a in &doc.assets {
        if let Some(ref photo) = a.photo_path {
            referenced_names.insert(photo.clone());
        }
    }
    for d in &doc.documents {
        referenced_names.insert(d.file_path.clone());
    }
    for sp in &doc.system_pins {
        if let Some(ref photo) = sp.photo_path {
            referenced_names.insert(photo.clone());
        }
    }
    referenced_names
}

fn write_staged_file_sync(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(AppError::internal)?;
    if let Err(err) = file.write_all(bytes).and_then(|()| file.flush()) {
        let _ = std::fs::remove_file(path);
        return Err(AppError::internal(err));
    }
    Ok(())
}

type StagedUpload = (PathBuf, PathBuf, String);

fn parse_validate_and_stage_backup(
    archive_path: &Path,
    uploads_dir: &Path,
) -> Result<(BackupDocument, StagedFilesGuard), AppError> {
    let mut file = std::fs::File::open(archive_path).map_err(AppError::internal)?;
    let file_len = file.metadata().map_err(AppError::internal)?.len();
    if file_len == 0 {
        return Err(AppError::BadRequest("Backup file is empty".to_string()));
    }

    let mut magic = [0u8; 4];
    let magic_read = file.read(&mut magic).map_err(AppError::internal)?;
    drop(file);

    // Detect ZIP archive via PK\x03\x04 magic header
    if magic_read == 4 && magic == [0x50, 0x4B, 0x03, 0x04] {
        let zip_file = std::fs::File::open(archive_path).map_err(AppError::internal)?;
        let mut archive = ZipArchive::new(zip_file)
            .map_err(|e| AppError::BadRequest(format!("Invalid ZIP archive: {e}")))?;

        if archive.len() > MAX_ZIP_ENTRIES {
            return Err(AppError::BadRequest(format!(
                "ZIP archive exceeds maximum entry count ({MAX_ZIP_ENTRIES})"
            )));
        }

        // Pass 1: validate entry names, detect duplicates, and parse/validate backup.json.
        let mut json_entry_idx: Option<usize> = None;
        let mut upload_entries: Vec<(usize, String, String)> = Vec::new();
        let mut seen_upload_names: HashSet<String> = HashSet::new();

        for i in 0..archive.len() {
            let entry = archive
                .by_index(i)
                .map_err(|e| AppError::BadRequest(format!("Corrupt ZIP entry: {e}")))?;
            if entry.is_dir() {
                continue;
            }
            let entry_name = entry
                .name()
                .map_err(|e| AppError::BadRequest(format!("Invalid ZIP entry name: {e}")))?
                .into_owned();

            if entry_name == "backup.json" {
                if json_entry_idx.is_some() {
                    return Err(AppError::BadRequest(
                        "ZIP archive contains duplicate 'backup.json' entries".to_string(),
                    ));
                }
                json_entry_idx = Some(i);
            } else if let Some(raw_fname) = entry_name.strip_prefix("uploads/") {
                let safe = sanitize_filename(raw_fname)?.to_string();
                if !seen_upload_names.insert(safe.clone()) {
                    return Err(AppError::BadRequest(format!(
                        "ZIP archive contains duplicate upload entry '{safe}'"
                    )));
                }
                upload_entries.push((i, entry_name, safe));
            }
        }

        let json_idx = json_entry_idx.ok_or_else(|| {
            AppError::BadRequest("ZIP backup is missing 'backup.json'".to_string())
        })?;

        let mut total_uncompressed: usize = 0;
        let json_bytes = {
            let entry = archive
                .by_index(json_idx)
                .map_err(|e| AppError::BadRequest(format!("Corrupt ZIP entry: {e}")))?;
            let mut buf = Vec::new();
            entry
                .take((MAX_BACKUP_JSON_BYTES + 1) as u64)
                .read_to_end(&mut buf)
                .map_err(|e| AppError::BadRequest(format!("Failed reading ZIP entry: {e}")))?;
            if buf.len() > MAX_BACKUP_JSON_BYTES {
                return Err(AppError::BadRequest(
                    "ZIP entry 'backup.json' exceeds maximum uncompressed size".to_string(),
                ));
            }
            total_uncompressed = total_uncompressed.saturating_add(buf.len());
            if total_uncompressed > MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES {
                return Err(AppError::BadRequest(
                    "ZIP backup exceeds maximum total uncompressed size".to_string(),
                ));
            }
            buf
        };

        let doc: BackupDocument = serde_json::from_slice(&json_bytes)
            .map_err(|e| AppError::BadRequest(format!("Invalid backup.json: {e}")))?;
        drop(json_bytes);
        validate_backup_domain(&doc)?;

        let referenced_names = collect_referenced_filenames(&doc);

        // Pass 2: validate and stage uploads one file at a time to bound peak memory.
        let mut staged_files = StagedFilesGuard::new();
        for (idx, entry_name, safe) in upload_entries {
            let entry = archive
                .by_index(idx)
                .map_err(|e| AppError::BadRequest(format!("Corrupt ZIP entry: {e}")))?;
            let mut buf = Vec::new();
            entry
                .take((MAX_UPLOAD_BYTES + 1) as u64)
                .read_to_end(&mut buf)
                .map_err(|e| AppError::BadRequest(format!("Failed reading ZIP entry: {e}")))?;
            if buf.len() > MAX_UPLOAD_BYTES {
                return Err(AppError::BadRequest(format!(
                    "ZIP entry '{entry_name}' exceeds maximum uncompressed size"
                )));
            }
            total_uncompressed = total_uncompressed.saturating_add(buf.len());
            if total_uncompressed > MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES {
                return Err(AppError::BadRequest(
                    "ZIP backup exceeds maximum total uncompressed size".to_string(),
                ));
            }

            let detected = detect_document_magic(&buf)?;
            validate_document_filename_extension(&safe, detected)?;

            if referenced_names.contains(&safe) {
                let dest = uploads_dir.join(&safe);
                match std::fs::symlink_metadata(&dest) {
                    Ok(meta) if meta.file_type().is_symlink() => {
                        return Err(AppError::BadRequest(
                            "Invalid file path (symlink not allowed)".to_string(),
                        ));
                    }
                    Ok(_) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(AppError::internal(e)),
                }
                let tmp_path = uploads_dir.join(format!(".tmp-restore-{}", Uuid::new_v4()));
                write_staged_file_sync(&tmp_path, &buf)?;
                staged_files.push((tmp_path, dest, safe));
            }
        }

        Ok((doc, staged_files))
    } else {
        if file_len > MAX_BACKUP_JSON_BYTES as u64 {
            return Err(AppError::BadRequest(format!(
                "JSON backup exceeds maximum size of {} MB",
                MAX_BACKUP_JSON_BYTES / (1024 * 1024)
            )));
        }
        let json_file = std::fs::File::open(archive_path).map_err(AppError::internal)?;
        let doc: BackupDocument = serde_json::from_reader(std::io::BufReader::new(json_file))
            .map_err(|e| AppError::BadRequest(format!("Invalid JSON backup: {e}")))?;
        validate_backup_domain(&doc)?;
        Ok((doc, StagedFilesGuard::new()))
    }
}

fn validate_backup_image_ref(name: &str, field: &str) -> Result<(), AppError> {
    let safe = sanitize_filename(name).map_err(|_| {
        AppError::BadRequest(format!("Backup contains invalid {field} filename"))
    })?;
    let ext = std::path::Path::new(safe)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        return Err(AppError::BadRequest(format!(
            "Backup {field} must use a .png, .jpg, .jpeg, or .webp extension"
        )));
    }
    Ok(())
}

fn validate_backup_document_ref(name: &str, field: &str) -> Result<(), AppError> {
    let safe = sanitize_filename(name).map_err(|_| {
        AppError::BadRequest(format!("Backup contains invalid {field} filename"))
    })?;
    let ext = std::path::Path::new(safe)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "pdf" | "png" | "jpg" | "jpeg" | "webp") {
        return Err(AppError::BadRequest(format!(
            "Backup {field} must use a .pdf, .png, .jpg, .jpeg, or .webp extension"
        )));
    }
    Ok(())
}

fn validate_backup_domain(doc: &BackupDocument) -> Result<(), AppError> {
    if doc.schema_version != BACKUP_SCHEMA_VERSION {
        return Err(AppError::BadRequest(format!(
            "Unsupported backup schema_version {} (expected {})",
            doc.schema_version, BACKUP_SCHEMA_VERSION
        )));
    }

    let mut panel_cfgs: HashMap<&str, PanelValidationConfig> = HashMap::new();
    for p in &doc.panels {
        if panel_cfgs.contains_key(p.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate panel ID '{}' in backup",
                p.id
            )));
        }
        validate_max_len(p.name.trim(), MAX_NAME_LEN, "Panel name")?;
        validate_max_len(p.location.trim(), MAX_NAME_LEN, "Panel location")?;
        validate_max_len(&p.notes, MAX_NOTES_LEN, "Panel notes")?;
        if let Some(amps) = p.main_amperage
            && !(1..=MAX_MAIN_AMPERAGE).contains(&amps)
        {
            return Err(AppError::BadRequest(format!(
                "Panel '{}' has invalid main_amperage",
                p.id
            )));
        }
        if let Some(ref photo) = p.photo_path {
            validate_backup_image_ref(photo, "photo_path")?;
        }

        let cfg = PanelValidationConfig {
            status: p.status.clone(),
            panel_role: p.panel_role.clone(),
            bus_type: p.bus_type.clone(),
            breaker_style: p.breaker_style.clone(),
            column_layout: p.column_layout.clone(),
            phase_layout: p.phase_layout.clone(),
            total_slots: p.total_slots,
            split_upper_slots: p.split_upper_slots,
        };
        validate_panel_config(&cfg)?;
        panel_cfgs.insert(p.id.as_str(), cfg);
    }

    let mut breaker_panel_ids: HashMap<&str, (&str, &str)> = HashMap::new();
    for b in &doc.breakers {
        if breaker_panel_ids
            .insert(b.id.as_str(), (b.panel_id.as_str(), b.device_role.as_str()))
            .is_some()
        {
            return Err(AppError::BadRequest(format!(
                "Duplicate breaker ID '{}' in backup",
                b.id
            )));
        }
        validate_max_len(b.label.trim(), MAX_NAME_LEN, "Breaker label")?;
        validate_max_len(&b.notes, MAX_NOTES_LEN, "Breaker notes")?;
        validate_hex_color(&b.color)?;
    }

    let mut slots_by_breaker: HashMap<&str, Vec<SlotClaim>> = HashMap::new();
    for s in &doc.breaker_slots {
        let Some(&(owner_panel_id, _)) = breaker_panel_ids.get(s.breaker_id.as_str()) else {
            return Err(AppError::BadRequest(format!(
                "Breaker slot references missing breaker '{}'",
                s.breaker_id
            )));
        };
        if s.panel_id != owner_panel_id {
            return Err(AppError::BadRequest(format!(
                "Breaker slot for '{}' has panel_id '{}' but breaker belongs to panel '{}'",
                s.breaker_id, s.panel_id, owner_panel_id
            )));
        }
        slots_by_breaker
            .entry(s.breaker_id.as_str())
            .or_default()
            .push(SlotClaim {
                slot_number: s.slot_number,
                half_slot: s.half_slot.clone(),
            });
    }

    let mut breakers_by_panel: HashMap<&str, Vec<BreakerPlacementInput>> = HashMap::new();
    let mut subpanel_edges: HashMap<&str, Vec<&str>> = HashMap::new();
    for b in &doc.breakers {
        let Some(cfg) = panel_cfgs.get(b.panel_id.as_str()) else {
            return Err(AppError::BadRequest(format!(
                "Breaker '{}' references missing panel '{}'",
                b.id, b.panel_id
            )));
        };
        if let Some(ref tid) = b.target_panel_id {
            let Some(tcfg) = panel_cfgs.get(tid.as_str()) else {
                return Err(AppError::BadRequest(format!(
                    "Breaker '{}' references missing target panel '{}'",
                    b.id, tid
                )));
            };
            if tcfg.status == "archived" {
                return Err(AppError::BadRequest(format!(
                    "Breaker '{}' targets archived panel '{}'",
                    b.id, tid
                )));
            }
            if cfg.status == "active" && tcfg.status != "active" {
                return Err(AppError::BadRequest(format!(
                    "Active panel breaker '{}' targets non-active panel '{}'",
                    b.id, tid
                )));
            }
            subpanel_edges
                .entry(b.panel_id.as_str())
                .or_default()
                .push(tid.as_str());
        }
        let input = BreakerPlacementInput {
            id: Some(b.id.clone()),
            bus_section: b.bus_section.clone(),
            handle_tie_group: b.handle_tie_group.clone(),
            poles: b.poles,
            amperage: b.amperage,
            circuit_voltage: b.circuit_voltage.clone(),
            wire_gauge: b.wire_gauge.clone(),
            conductor_material: b.conductor_material.clone(),
            is_grounded: b.is_grounded.clone(),
            protection_type: b.protection_type.clone(),
            device_role: b.device_role.clone(),
            label: b.label.clone(),
            slots: slots_by_breaker
                .get(b.id.as_str())
                .cloned()
                .unwrap_or_default(),
            estimated_load_amps: 0.0,
            continuous_load_amps: 0.0,
            nec_design_amps: 0.0,
            has_120v_outlet_fixtures: false,
            has_240v_outlet_fixtures: false,
        };

        let existing = breakers_by_panel.entry(b.panel_id.as_str()).or_default();
        validate_breaker_placement(cfg, &input, existing, None)?;
        existing.push(input);
    }

    // Check subpanel feeder cycles
    for &start in subpanel_edges.keys() {
        let mut visited: HashSet<&str> = HashSet::new();
        let mut stack: Vec<&str> = subpanel_edges.get(start).cloned().unwrap_or_default();
        while let Some(curr) = stack.pop() {
            if curr == start {
                return Err(AppError::BadRequest(
                    "Backup contains a subpanel feeder cycle".to_string(),
                ));
            }
            if visited.insert(curr)
                && let Some(nexts) = subpanel_edges.get(curr)
            {
                stack.extend(nexts.iter().copied());
            }
        }
    }

    // Validate accessories
    let mut seen_acc_ids: HashSet<&str> = HashSet::new();
    for a in &doc.panel_accessories {
        if !seen_acc_ids.insert(a.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate accessory ID '{}' in backup",
                a.id
            )));
        }
        if !panel_cfgs.contains_key(a.panel_id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Accessory '{}' references missing panel '{}'",
                a.id, a.panel_id
            )));
        }
        if let Some(ref bid) = a.breaker_id {
            let Some(&(owner_pid, _)) = breaker_panel_ids.get(bid.as_str()) else {
                return Err(AppError::BadRequest(format!(
                    "Accessory '{}' references missing breaker '{}'",
                    a.id, bid
                )));
            };
            if owner_pid != a.panel_id {
                return Err(AppError::BadRequest(format!(
                    "Accessory '{}' links to breaker '{}' on a different panel",
                    a.id, bid
                )));
            }
        }
        validate_max_len(a.name.trim(), MAX_NAME_LEN, "Accessory name")?;
        validate_max_len(&a.notes, MAX_NOTES_LEN, "Accessory notes")?;
    }

    // Validate floors & rooms
    let mut floor_ids: HashSet<&str> = HashSet::new();
    for f in &doc.floors {
        if !floor_ids.insert(f.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate floor ID '{}' in backup",
                f.id
            )));
        }
        validate_max_len(f.name.trim(), MAX_NAME_LEN, "Floor name")?;
        if !(200..=6000).contains(&f.canvas_width) || !(200..=6000).contains(&f.canvas_height) {
            return Err(AppError::BadRequest(format!(
                "Floor '{}' has out-of-range canvas dimensions",
                f.id
            )));
        }
        if !f.background_opacity.is_finite() || !(0.0..=1.0).contains(&f.background_opacity) {
            return Err(AppError::BadRequest(format!(
                "Floor '{}' has invalid background_opacity",
                f.id
            )));
        }
        if let Some(ref bg) = f.background_image {
            validate_backup_image_ref(bg, "background_image")?;
        }
    }

    let mut room_floors: HashMap<&str, &str> = HashMap::new();
    for r in &doc.rooms {
        if room_floors.insert(r.id.as_str(), r.floor_id.as_str()).is_some() {
            return Err(AppError::BadRequest(format!(
                "Duplicate room ID '{}' in backup",
                r.id
            )));
        }
        if !floor_ids.contains(r.floor_id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Room '{}' references missing floor '{}'",
                r.id, r.floor_id
            )));
        }
        validate_max_len(r.name.trim(), MAX_NAME_LEN, "Room name")?;
        validate_max_len(&r.notes, MAX_NOTES_LEN, "Room notes")?;
        validate_hex_color(&r.color)?;
        validate_finite_coord(r.x, "Room x")?;
        validate_finite_coord(r.y, "Room y")?;
        if !r.width.is_finite()
            || !r.height.is_finite()
            || r.width <= 0.0
            || r.height <= 0.0
            || r.width > MAX_COORD_ABS
            || r.height > MAX_COORD_ABS
        {
            return Err(AppError::BadRequest(format!(
                "Room '{}' has invalid dimensions",
                r.id
            )));
        }
        if let Some(ref pj) = r.points_json {
            let pts: Vec<Point2D> = serde_json::from_str(pj).map_err(|_| {
                AppError::BadRequest(format!("Room '{}' has invalid points_json", r.id))
            })?;
            if !(3..=MAX_POINTS_COUNT).contains(&pts.len()) {
                return Err(AppError::BadRequest(format!(
                    "Room '{}' polygon points count out of range",
                    r.id
                )));
            }
            for pt in &pts {
                validate_finite_coord(pt.x, "Polygon x")?;
                validate_finite_coord(pt.y, "Polygon y")?;
            }
        }
    }

    // Validate fixtures: active panel links, room-floor match, and acyclic GFCI chains
    let mut fixture_types: HashMap<&str, &str> = HashMap::new();
    let mut fixture_locations: HashMap<&str, (&str, Option<&str>)> = HashMap::new();
    let gfci_parent: HashMap<&str, Option<&str>> = doc
        .fixtures
        .iter()
        .map(|fx| (fx.id.as_str(), fx.protected_by_fixture_id.as_deref()))
        .collect();

    for fx in &doc.fixtures {
        if fixture_types
            .insert(fx.id.as_str(), fx.fixture_type.as_str())
            .is_some()
        {
            return Err(AppError::BadRequest(format!(
                "Duplicate fixture ID '{}' in backup",
                fx.id
            )));
        }
        fixture_locations.insert(
            fx.id.as_str(),
            (fx.floor_id.as_str(), fx.room_id.as_deref()),
        );
        if !floor_ids.contains(fx.floor_id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Fixture '{}' references missing floor '{}'",
                fx.id, fx.floor_id
            )));
        }
        if let Some(ref rid) = fx.room_id {
            let Some(&r_floor) = room_floors.get(rid.as_str()) else {
                return Err(AppError::BadRequest(format!(
                    "Fixture '{}' references missing room '{}'",
                    fx.id, rid
                )));
            };
            if r_floor != fx.floor_id {
                return Err(AppError::BadRequest(format!(
                    "Fixture '{}' references room '{}' on a different floor",
                    fx.id, rid
                )));
            }
        }
        validate_max_len(fx.name.trim(), MAX_NAME_LEN, "Fixture name")?;
        validate_max_len(&fx.notes, MAX_NOTES_LEN, "Fixture notes")?;
        validate_finite_coord(fx.x, "Fixture x")?;
        validate_finite_coord(fx.y, "Fixture y")?;

        if let Some(ref bid) = fx.breaker_id {
            let Some(&(pid, role)) = breaker_panel_ids.get(bid.as_str()) else {
                return Err(AppError::BadRequest(format!(
                    "Fixture '{}' references missing breaker '{}'",
                    fx.id, bid
                )));
            };
            if panel_cfgs.get(pid).is_some_and(|cfg| cfg.status != "active") {
                return Err(AppError::BadRequest(format!(
                    "Fixture '{}' links to breaker '{}' on non-active panel '{}'",
                    fx.id, bid, pid
                )));
            }
            if role == "blank" {
                return Err(AppError::BadRequest(format!(
                    "Fixture '{}' links to blank filler plate '{}'",
                    fx.id, bid
                )));
            }
        }
        if let Some(ref pid) = fx.linked_panel_id {
            let Some(cfg) = panel_cfgs.get(pid.as_str()) else {
                return Err(AppError::BadRequest(format!(
                    "Fixture '{}' references missing linked panel '{}'",
                    fx.id, pid
                )));
            };
            if cfg.status != "active" {
                return Err(AppError::BadRequest(format!(
                    "Fixture '{}' links to non-active panel '{}'",
                    fx.id, pid
                )));
            }
        }
        let mut seen: HashSet<&str> = HashSet::from([fx.id.as_str()]);
        let mut curr = fx.protected_by_fixture_id.as_deref();
        while let Some(next_id) = curr {
            if !seen.insert(next_id) {
                return Err(AppError::BadRequest(format!(
                    "Backup contains a GFCI protection chain cycle involving fixture '{}'",
                    fx.id
                )));
            }
            curr = gfci_parent.get(next_id).copied().flatten();
        }
    }

    // Validate outlet accessories
    let mut seen_outlet_acc_ids: HashSet<&str> = HashSet::new();
    let mut acc_count_by_fixture: HashMap<&str, i64> = HashMap::new();
    for oa in &doc.outlet_accessories {
        if !seen_outlet_acc_ids.insert(oa.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate outlet accessory ID '{}' in backup",
                oa.id
            )));
        }
        let Some(&ftype) = fixture_types.get(oa.fixture_id.as_str()) else {
            return Err(AppError::BadRequest(format!(
                "Outlet accessory '{}' references missing fixture '{}'",
                oa.id, oa.fixture_id
            )));
        };
        let Some(expected_voltage) = outlet_expected_voltage(ftype) else {
            return Err(AppError::BadRequest(format!(
                "Outlet accessory '{}' attaches to non-outlet fixture '{}'",
                oa.id, oa.fixture_id
            )));
        };
        if oa.voltage != expected_voltage {
            return Err(AppError::BadRequest(format!(
                "Outlet accessory '{}' voltage ({}V) does not match fixture '{}' ({}V)",
                oa.id, oa.voltage, oa.fixture_id, expected_voltage
            )));
        }
        let count = acc_count_by_fixture
            .entry(oa.fixture_id.as_str())
            .or_insert(0);
        *count += 1;
        if *count > MAX_ACCESSORIES_PER_OUTLET {
            return Err(AppError::BadRequest(format!(
                "Outlet '{}' exceeds maximum of {MAX_ACCESSORIES_PER_OUTLET} accessories",
                oa.fixture_id
            )));
        }
        if oa.name.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Outlet accessory '{}' has an empty name",
                oa.id
            )));
        }
        validate_max_len(oa.name.trim(), MAX_NAME_LEN, "Outlet accessory name")?;
        if let Some(ref dc) = oa.duty_cycle {
            let trimmed_dc = dc.trim();
            if !VALID_DUTY_CYCLES.contains(&trimmed_dc) {
                return Err(AppError::BadRequest(format!(
                    "Outlet accessory '{}' has invalid duty cycle '{}'",
                    oa.id, trimmed_dc
                )));
            }
        }
        if let Some(ref ck) = oa.catalog_key {
            let trimmed_ck = ck.trim();
            validate_max_len(trimmed_ck, MAX_NAME_LEN, "Catalog key")?;
            if !trimmed_ck.is_empty()
                && let Some(item) = find_catalog_item(trimmed_ck)
                && item.voltage != expected_voltage
            {
                return Err(AppError::BadRequest(format!(
                    "Outlet accessory '{}' catalog_key '{}' ({}V) does not match fixture '{}' ({}V)",
                    oa.id, trimmed_ck, item.voltage, oa.fixture_id, expected_voltage
                )));
            }
        }
        if !VALID_ACCESSORY_CATEGORIES.contains(&oa.category.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Outlet accessory '{}' has invalid category '{}'",
                oa.id, oa.category
            )));
        }
        if !oa.amps.is_finite() || !(MIN_ACCESSORY_AMPS..=MAX_ACCESSORY_AMPS).contains(&oa.amps) {
            return Err(AppError::BadRequest(format!(
                "Outlet accessory '{}' has invalid amps {}",
                oa.id, oa.amps
            )));
        }
        if !(1..=MAX_ACCESSORY_QUANTITY).contains(&oa.quantity) {
            return Err(AppError::BadRequest(format!(
                "Outlet accessory '{}' has invalid quantity {}",
                oa.id, oa.quantity
            )));
        }
        validate_max_len(&oa.notes, MAX_NOTES_LEN, "Outlet accessory notes")?;
    }

    // Validate upgrades and pre-cutover snapshots
    let mut seen_upgrade_ids: HashSet<&str> = HashSet::new();
    for u in &doc.panel_upgrades {
        if !seen_upgrade_ids.insert(u.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate upgrade ID '{}' in backup",
                u.id
            )));
        }
        if !panel_cfgs.contains_key(u.source_panel_id.as_str())
            || !panel_cfgs.contains_key(u.target_panel_id.as_str())
        {
            return Err(AppError::BadRequest(format!(
                "Upgrade '{}' references missing source or target panel",
                u.id
            )));
        }
        validate_max_len(u.name.trim(), MAX_NAME_LEN, "Upgrade name")?;
        validate_max_len(&u.electrician_notes, MAX_NOTES_LEN, "Electrician notes")?;
        validate_checklist_json(&u.checklist_json)?;
        if let Some(ref snap_json) = u.pre_cutover_snapshot_json {
            let snap: PreCutoverSnapshot = serde_json::from_str(snap_json).map_err(|_| {
                AppError::BadRequest(format!(
                    "Upgrade '{}' contains invalid pre_cutover_snapshot_json",
                    u.id
                ))
            })?;
            if snap.source_panel_id != u.source_panel_id
                || snap.target_panel_id != u.target_panel_id
                || snap.source_panel_prev_status != "active"
                || snap.target_panel_prev_status != "planned"
            {
                return Err(AppError::BadRequest(format!(
                    "Upgrade '{}' snapshot does not match its source/target panels",
                    u.id
                )));
            }
            if let Some(ref prev_status) = snap.upgrade_prev_status
                && !matches!(prev_status.as_str(), "draft" | "ready")
            {
                return Err(AppError::BadRequest(format!(
                    "Upgrade '{}' snapshot contains invalid upgrade_prev_status",
                    u.id
                )));
            }
            if snap
                .cancelled_sibling_upgrade_ids
                .iter()
                .any(|(_, s)| !matches!(s.as_str(), "draft" | "ready"))
            {
                return Err(AppError::BadRequest(format!(
                    "Upgrade '{}' snapshot contains invalid sibling upgrade status",
                    u.id
                )));
            }
        }
    }

    // Validate maintenance tasks & logs
    let mut seen_maint_ids: HashSet<&str> = HashSet::new();
    for t in &doc.maintenance_tasks {
        validate_backup_id_no_ctrl(&t.id, "maintenance task ID")?;
        if !seen_maint_ids.insert(t.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate maintenance task ID '{}' in backup",
                t.id
            )));
        }
        if t.title.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Maintenance task '{}' has an empty title",
                t.id
            )));
        }
        validate_max_len(t.title.trim(), MAX_NAME_LEN, "Maintenance task title")?;
        validate_max_len(&t.description, MAX_NOTES_LEN, "Maintenance task description")?;
        validate_max_len(&t.consumables_notes, MAX_NOTES_LEN, "Consumables notes")?;
        validate_enum(&t.category, VALID_MAINTENANCE_CATEGORIES, "category")?;
        validate_enum(&t.priority, VALID_PRIORITIES, "priority")?;
        validate_enum(&t.status, VALID_MAINTENANCE_STATUSES, "status")?;
        validate_enum(&t.schedule_type, VALID_SCHEDULE_TYPES, "schedule_type")?;
        validate_enum(&t.anchor_mode, VALID_ANCHOR_MODES, "anchor_mode")?;
        if t.schedule_type != "one_time" {
            let Some(val) = t.interval_value else {
                return Err(AppError::BadRequest(format!(
                    "Maintenance task '{}' is missing interval_value",
                    t.id
                )));
            };
            if !(1..=3_650).contains(&val) {
                return Err(AppError::BadRequest(format!(
                    "Maintenance task '{}' has invalid interval_value {}",
                    t.id, val
                )));
            }
            let Some(ref unit) = t.interval_unit else {
                return Err(AppError::BadRequest(format!(
                    "Maintenance task '{}' is missing interval_unit",
                    t.id
                )));
            };
            validate_enum(unit, VALID_INTERVAL_UNITS, "interval_unit")?;
        }
        if let Some(ref due) = t.next_due_date
            && !due.trim().is_empty()
        {
            validate_iso_date(due, "next_due_date")?;
        }
    }
    let mut seen_maint_log_ids: HashSet<&str> = HashSet::new();
    for ml in &doc.maintenance_logs {
        validate_backup_id_no_ctrl(&ml.id, "maintenance log ID")?;
        if !seen_maint_log_ids.insert(ml.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate maintenance log ID '{}' in backup",
                ml.id
            )));
        }
        if !seen_maint_ids.contains(ml.task_id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Maintenance log '{}' references missing task '{}'",
                ml.id, ml.task_id
            )));
        }
        validate_max_len(&ml.performed_by, MAX_NAME_LEN, "performed_by")?;
        validate_max_len(&ml.notes, MAX_NOTES_LEN, "Maintenance log notes")?;
        if let Some(ref photo) = ml.photo_path {
            validate_backup_image_ref(photo, "maintenance photo_path")?;
        }
    }

    // Validate projects, tasks, expenses & photos
    let mut seen_proj_ids: HashSet<&str> = HashSet::new();
    for pr in &doc.projects {
        validate_backup_id_no_ctrl(&pr.id, "project ID")?;
        if !seen_proj_ids.insert(pr.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate project ID '{}' in backup",
                pr.id
            )));
        }
        if pr.title.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Project '{}' has an empty title",
                pr.id
            )));
        }
        validate_max_len(pr.title.trim(), MAX_NAME_LEN, "Project title")?;
        validate_max_len(&pr.description, MAX_NOTES_LEN, "Project description")?;
        validate_max_len(&pr.contractor_name, MAX_NAME_LEN, "Contractor name")?;
        validate_max_len(&pr.contractor_contact, MAX_NAME_LEN, "Contractor contact")?;
        validate_max_len(&pr.permit_number, MAX_NAME_LEN, "Permit number")?;
        validate_max_len(&pr.notes, MAX_NOTES_LEN, "Project notes")?;
        validate_enum(&pr.category, VALID_PROJECT_CATEGORIES, "category")?;
        validate_enum(&pr.status, VALID_PROJECT_STATUSES, "status")?;
        validate_enum(&pr.priority, VALID_PRIORITIES, "priority")?;
        validate_enum(&pr.permit_status, VALID_PERMIT_STATUSES, "permit_status")?;
        if let Some(ref d) = pr.target_start_date
            && !d.trim().is_empty()
        {
            validate_iso_date(d, "target_start_date")?;
        }
        if let Some(ref d) = pr.target_end_date
            && !d.trim().is_empty()
        {
            validate_iso_date(d, "target_end_date")?;
        }
    }
    for pt in &doc.project_tasks {
        validate_backup_id_no_ctrl(&pt.id, "project task ID")?;
        if !seen_proj_ids.contains(pt.project_id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Project task '{}' references missing project '{}'",
                pt.id, pt.project_id
            )));
        }
        if pt.title.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Project task '{}' has an empty title",
                pt.id
            )));
        }
        validate_max_len(pt.title.trim(), MAX_NAME_LEN, "Project task title")?;
        validate_max_len(&pt.phase, MAX_NAME_LEN, "Phase")?;
        validate_max_len(&pt.notes, MAX_NOTES_LEN, "Project task notes")?;
        if let Some(ref d) = pt.due_date
            && !d.trim().is_empty()
        {
            validate_iso_date(d, "due_date")?;
        }
    }
    for pe in &doc.project_expenses {
        validate_backup_id_no_ctrl(&pe.id, "project expense ID")?;
        if !seen_proj_ids.contains(pe.project_id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Project expense '{}' references missing project '{}'",
                pe.id, pe.project_id
            )));
        }
        if pe.title.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Project expense '{}' has an empty title",
                pe.id
            )));
        }
        validate_max_len(pe.title.trim(), MAX_NAME_LEN, "Project expense title")?;
        if pe.amount_cents < 0 {
            return Err(AppError::BadRequest(format!(
                "Project expense '{}' has negative amount_cents",
                pe.id
            )));
        }
        if !(1..=MAX_EXPENSE_QUANTITY).contains(&pe.quantity) {
            return Err(AppError::BadRequest(format!(
                "Project expense '{}' has invalid quantity {}",
                pe.id, pe.quantity
            )));
        }
        if pe.amount_cents.checked_mul(pe.quantity).is_none() {
            return Err(AppError::BadRequest(format!(
                "Project expense '{}' total exceeds maximum allowed value",
                pe.id
            )));
        }
        validate_max_len(&pe.vendor, MAX_NAME_LEN, "Vendor")?;
        validate_optional_http_url(&pe.url, "Project expense URL")?;
        validate_max_len(&pe.notes, MAX_NOTES_LEN, "Project expense notes")?;
        validate_enum(&pe.expense_type, VALID_EXPENSE_TYPES, "expense_type")?;
        validate_enum(&pe.status, VALID_EXPENSE_STATUSES, "status")?;
        if let Some(ref d) = pe.incurred_date
            && !d.trim().is_empty()
        {
            validate_iso_date(d, "incurred_date")?;
        }
    }
    for pp in &doc.project_photos {
        validate_backup_id_no_ctrl(&pp.id, "project photo ID")?;
        if !seen_proj_ids.contains(pp.project_id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Project photo '{}' references missing project '{}'",
                pp.id, pp.project_id
            )));
        }
        validate_enum(&pp.stage, VALID_PHOTO_STAGES, "stage")?;
        validate_max_len(&pp.caption, MAX_NAME_LEN, "Project photo caption")?;
        if let Some(ref d) = pp.taken_at
            && !d.trim().is_empty()
        {
            validate_iso_date(d, "taken_at")?;
        }
        validate_backup_image_ref(&pp.file_path, "project photo file_path")?;
    }

    // Validate assets, room specs, vendors & documents
    let mut seen_asset_ids: HashSet<&str> = HashSet::new();
    for a in &doc.assets {
        validate_backup_id_no_ctrl(&a.id, "asset ID")?;
        if !seen_asset_ids.insert(a.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate asset ID '{}' in backup",
                a.id
            )));
        }
        if a.name.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Asset '{}' has an empty name",
                a.id
            )));
        }
        validate_max_len(a.name.trim(), MAX_NAME_LEN, "Asset name")?;
        validate_max_len(&a.manufacturer, MAX_NAME_LEN, "Manufacturer")?;
        validate_max_len(&a.model_number, MAX_NAME_LEN, "Model number")?;
        validate_max_len(&a.serial_number, MAX_NAME_LEN, "Serial number")?;
        validate_max_len(&a.notes, MAX_NOTES_LEN, "Asset notes")?;
        validate_enum(&a.category, VALID_ASSET_CATEGORIES, "category")?;
        validate_enum(&a.status, VALID_ASSET_STATUSES, "status")?;
        if let Some(ref d) = a.purchase_date
            && !d.trim().is_empty()
        {
            validate_iso_date(d, "purchase_date")?;
        }
        if let Some(ref d) = a.install_date
            && !d.trim().is_empty()
        {
            validate_iso_date(d, "install_date")?;
        }
        if let Some(ref d) = a.warranty_expires_date
            && !d.trim().is_empty()
        {
            validate_iso_date(d, "warranty_expires_date")?;
        }
        if let Some(years) = a.expected_lifespan_years
            && !(1..=200).contains(&years)
        {
            return Err(AppError::BadRequest(format!(
                "Asset '{}' has invalid expected_lifespan_years {}",
                a.id, years
            )));
        }
        if let Some(ref fid) = a.floor_id
            && !floor_ids.contains(fid.as_str())
        {
            return Err(AppError::BadRequest(format!(
                "Asset '{}' references missing floor '{}'",
                a.id, fid
            )));
        }
        if let Some(ref rid) = a.room_id {
            let Some(&r_floor) = room_floors.get(rid.as_str()) else {
                return Err(AppError::BadRequest(format!(
                    "Asset '{}' references missing room '{}'",
                    a.id, rid
                )));
            };
            if let Some(ref fid) = a.floor_id
                && fid.as_str() != r_floor
            {
                return Err(AppError::BadRequest(format!(
                    "Asset '{}' room '{}' does not belong to floor '{}'",
                    a.id, rid, fid
                )));
            }
        }
        if let Some(ref fxid) = a.fixture_id {
            let Some(&(fx_floor, fx_room)) = fixture_locations.get(fxid.as_str()) else {
                return Err(AppError::BadRequest(format!(
                    "Asset '{}' references missing fixture '{}'",
                    a.id, fxid
                )));
            };
            if let Some(ref fid) = a.floor_id
                && fid.as_str() != fx_floor
            {
                return Err(AppError::BadRequest(format!(
                    "Asset '{}' fixture '{}' does not belong to floor '{}'",
                    a.id, fxid, fid
                )));
            }
            if let Some(fx_rid) = fx_room
                && let Some(ref rid) = a.room_id
                && rid.as_str() != fx_rid
            {
                return Err(AppError::BadRequest(format!(
                    "Asset '{}' fixture '{}' does not belong to room '{}'",
                    a.id, fxid, rid
                )));
            }
        }
        if let Some(ref photo) = a.photo_path {
            validate_backup_image_ref(photo, "asset photo_path")?;
        }
    }
    for rs in &doc.room_specs {
        validate_backup_id_no_ctrl(&rs.id, "room spec ID")?;
        if !room_floors.contains_key(rs.room_id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Room spec '{}' references missing room '{}'",
                rs.id, rs.room_id
            )));
        }
        if rs.label.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Room spec '{}' has an empty label",
                rs.id
            )));
        }
        validate_max_len(rs.label.trim(), MAX_NAME_LEN, "Spec label")?;
        validate_max_len(&rs.brand, MAX_NAME_LEN, "Brand")?;
        validate_max_len(&rs.color_name, MAX_NAME_LEN, "Color name")?;
        validate_max_len(&rs.finish_or_sku, MAX_NAME_LEN, "Finish/SKU")?;
        validate_max_len(&rs.dimensions_or_qty, MAX_NAME_LEN, "Dimensions/quantity")?;
        validate_max_len(&rs.notes, MAX_NOTES_LEN, "Room spec notes")?;
        validate_enum(&rs.spec_type, VALID_SPEC_TYPES, "spec_type")?;
        if let Some(ref hex) = rs.color_hex
            && !hex.trim().is_empty()
        {
            validate_hex_color(hex)?;
        }
    }
    for v in &doc.vendors {
        validate_backup_id_no_ctrl(&v.id, "vendor ID")?;
        if v.name.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Vendor '{}' has an empty name",
                v.id
            )));
        }
        validate_max_len(v.name.trim(), MAX_NAME_LEN, "Vendor name")?;
        validate_max_len(&v.phone, MAX_NAME_LEN, "Phone")?;
        validate_max_len(&v.email, MAX_NAME_LEN, "Email")?;
        validate_max_len(&v.website, MAX_NAME_LEN, "Website")?;
        validate_max_len(&v.license_number, MAX_NAME_LEN, "License number")?;
        validate_max_len(&v.notes, MAX_NOTES_LEN, "Vendor notes")?;
        validate_enum(&v.trade, VALID_VENDOR_TRADES, "trade")?;
    }
    for d in &doc.documents {
        validate_backup_id_no_ctrl(&d.id, "document ID")?;
        if d.title.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Document '{}' has an empty title",
                d.id
            )));
        }
        validate_max_len(d.title.trim(), MAX_NAME_LEN, "Document title")?;
        validate_max_len(&d.original_filename, MAX_NAME_LEN, "Original filename")?;
        validate_max_len(&d.notes, MAX_NOTES_LEN, "Document notes")?;
        validate_enum(&d.doc_type, VALID_DOC_TYPES, "doc_type")?;
        validate_backup_document_ref(&d.file_path, "document file_path")?;
    }

    // Validate system pins
    let mut seen_pin_ids: HashSet<&str> = HashSet::new();
    for sp in &doc.system_pins {
        validate_backup_id_no_ctrl(&sp.id, "system pin ID")?;
        if !seen_pin_ids.insert(sp.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate system pin ID '{}' in backup",
                sp.id
            )));
        }
        if !floor_ids.contains(sp.floor_id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "System pin '{}' references missing floor '{}'",
                sp.id, sp.floor_id
            )));
        }
        if let Some(ref rid) = sp.room_id {
            let Some(&r_floor) = room_floors.get(rid.as_str()) else {
                return Err(AppError::BadRequest(format!(
                    "System pin '{}' references missing room '{}'",
                    sp.id, rid
                )));
            };
            if r_floor != sp.floor_id {
                return Err(AppError::BadRequest(format!(
                    "System pin '{}' room '{}' does not belong to floor '{}'",
                    sp.id, rid, sp.floor_id
                )));
            }
        }
        if let Some(ref aid) = sp.asset_id
            && !seen_asset_ids.contains(aid.as_str())
        {
            return Err(AppError::BadRequest(format!(
                "System pin '{}' references missing asset '{}'",
                sp.id, aid
            )));
        }
        if sp.is_emergency_shutoff != 0 && sp.is_emergency_shutoff != 1 {
            return Err(AppError::BadRequest(format!(
                "System pin '{}' has invalid is_emergency_shutoff flag {}",
                sp.id, sp.is_emergency_shutoff
            )));
        }
        if sp.name.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "System pin '{}' has an empty name",
                sp.id
            )));
        }
        validate_max_len(&sp.name, MAX_NAME_LEN, "System pin name")?;
        validate_max_len(&sp.notes, MAX_NOTES_LEN, "System pin notes")?;
        validate_enum(&sp.system_layer, VALID_SYSTEM_LAYERS, "system_layer")?;
        validate_enum(&sp.pin_type, VALID_PIN_TYPES, "pin_type")?;
        if !pin_type_allowed_for_layer(&sp.system_layer, &sp.pin_type) {
            return Err(AppError::BadRequest(format!(
                "System pin '{}' has pin_type '{}' incompatible with layer '{}'",
                sp.id, sp.pin_type, sp.system_layer
            )));
        }
        validate_finite_coord(sp.x, "System pin x")?;
        validate_finite_coord(sp.y, "System pin y")?;
        if let Some(ref photo) = sp.photo_path {
            validate_backup_image_ref(photo, "system pin photo_path")?;
        }
    }

    // Validate consumables
    let mut seen_consumable_ids: HashSet<&str> = HashSet::new();
    for c in &doc.consumables {
        validate_backup_id_no_ctrl(&c.id, "consumable ID")?;
        if !seen_consumable_ids.insert(c.id.as_str()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate consumable ID '{}' in backup",
                c.id
            )));
        }
        if c.name.trim().is_empty() {
            return Err(AppError::BadRequest(format!(
                "Consumable '{}' has an empty name",
                c.id
            )));
        }
        validate_max_len(&c.name, MAX_NAME_LEN, "Consumable name")?;
        validate_enum(&c.category, VALID_CONSUMABLE_CATEGORIES, "consumable category")?;
        validate_max_len(&c.part_spec, MAX_NAME_LEN, "Consumable part_spec")?;
        validate_max_len(&c.brand, MAX_NAME_LEN, "Consumable brand")?;
        validate_max_len(&c.notes, MAX_NOTES_LEN, "Consumable notes")?;
        if !(0..=1_000_000).contains(&c.quantity_on_hand) {
            return Err(AppError::BadRequest(format!(
                "Consumable '{}' has invalid quantity_on_hand",
                c.id
            )));
        }
        if !(0..=1_000_000).contains(&c.reorder_threshold) {
            return Err(AppError::BadRequest(format!(
                "Consumable '{}' has invalid reorder_threshold",
                c.id
            )));
        }
        if let Some(cost) = c.unit_cost_cents
            && !(0..=100_000_000).contains(&cost)
        {
            return Err(AppError::BadRequest(format!(
                "Consumable '{}' has invalid unit_cost_cents",
                c.id
            )));
        }
        if !c.purchase_url.trim().is_empty() {
            validate_max_len(&c.purchase_url, 500, "Consumable purchase_url")?;
            let parsed = reqwest::Url::parse(c.purchase_url.trim()).map_err(|_| {
                AppError::BadRequest(format!("Consumable '{}' has invalid purchase_url", c.id))
            })?;
            if parsed.scheme() != "http" && parsed.scheme() != "https" {
                return Err(AppError::BadRequest(format!(
                    "Consumable '{}' purchase_url must use http or https",
                    c.id
                )));
            }
        }
        if let Some(ref aid) = c.asset_id
            && !seen_asset_ids.contains(aid.as_str())
        {
            return Err(AppError::BadRequest(format!(
                "Consumable '{}' references missing asset '{}'",
                c.id, aid
            )));
        }
        if let Some(ref mid) = c.maintenance_task_id
            && !seen_maint_ids.contains(mid.as_str())
        {
            return Err(AppError::BadRequest(format!(
                "Consumable '{}' references missing maintenance task '{}'",
                c.id, mid
            )));
        }
        if let Some(ref rid) = c.room_id
            && !room_floors.contains_key(rid.as_str())
        {
            return Err(AppError::BadRequest(format!(
                "Consumable '{}' references missing room '{}'",
                c.id, rid
            )));
        }
    }

    Ok(())
}

fn validate_backup_id_no_ctrl(id: &str, field: &str) -> Result<(), AppError> {
    if id.is_empty() || id.chars().any(char::is_control) {
        return Err(AppError::BadRequest(format!(
            "Backup contains invalid {field}"
        )));
    }
    Ok(())
}

fn map_backup_db_err(context: &str, err: sqlx::Error) -> AppError {
    tracing::warn!(error = %err, context, "Backup import database error");
    if let sqlx::Error::Database(_) = &err {
        AppError::BadRequest(format!("{context} violates backup data constraints"))
    } else {
        AppError::Internal(Box::new(err))
    }
}

async fn apply_backup_inside_tx(
    conn: &mut SqliteConnection,
    doc: &BackupDocument,
) -> Result<(), AppError> {
    // Delete domain tables in reverse dependency order (keep auth, household users, share links, and notification channels)
    for stmt in [
        "DELETE FROM consumables",
        "DELETE FROM system_pins",
        "DELETE FROM documents",
        "DELETE FROM vendors",
        "DELETE FROM room_specs",
        "DELETE FROM project_photos",
        "DELETE FROM project_expenses",
        "DELETE FROM project_tasks",
        "DELETE FROM projects",
        "DELETE FROM maintenance_logs",
        "DELETE FROM maintenance_tasks",
        "DELETE FROM assets",
        "DELETE FROM upgrade_fixture_overrides",
        "DELETE FROM upgrade_circuit_mappings",
        "DELETE FROM panel_upgrades",
        "DELETE FROM outlet_accessories",
        "DELETE FROM fixtures",
        "DELETE FROM rooms",
        "DELETE FROM floors",
        "DELETE FROM panel_accessories",
        "DELETE FROM breaker_slots",
        "DELETE FROM breakers",
        "DELETE FROM panels",
    ] {
        sqlx::query(stmt).execute(&mut *conn).await?;
    }

    // 1. Panels
    for p in &doc.panels {
        sqlx::query(
            r#"
            INSERT INTO panels (
                id, name, location, status, panel_role, bus_type, breaker_style,
                column_layout, phase_layout, plug_on_neutral, total_slots, split_upper_slots,
                main_amperage, voltage, manufacturer, model_number, photo_path, notes,
                sort_order, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&p.id)
        .bind(&p.name)
        .bind(&p.location)
        .bind(&p.status)
        .bind(&p.panel_role)
        .bind(&p.bus_type)
        .bind(&p.breaker_style)
        .bind(&p.column_layout)
        .bind(&p.phase_layout)
        .bind(p.plug_on_neutral)
        .bind(p.total_slots)
        .bind(p.split_upper_slots)
        .bind(p.main_amperage)
        .bind(&p.voltage)
        .bind(&p.manufacturer)
        .bind(&p.model_number)
        .bind(&p.photo_path)
        .bind(&p.notes)
        .bind(p.sort_order)
        .bind(&p.created_at)
        .bind(&p.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Panel row", e))?;
    }

    // 2. Breakers & breaker_slots
    for b in &doc.breakers {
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
        .bind(&b.id)
        .bind(&b.panel_id)
        .bind(&b.bus_section)
        .bind(&b.handle_tie_group)
        .bind(b.poles)
        .bind(b.amperage)
        .bind(&b.circuit_voltage)
        .bind(&b.wire_gauge)
        .bind(&b.conductor_material)
        .bind(&b.is_grounded)
        .bind(b.is_generator_backed)
        .bind(&b.protection_type)
        .bind(&b.device_role)
        .bind(&b.target_panel_id)
        .bind(&b.label)
        .bind(&b.category)
        .bind(&b.color)
        .bind(b.is_on)
        .bind(&b.notes)
        .bind(&b.created_at)
        .bind(&b.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Breaker row", e))?;
    }

    for s in &doc.breaker_slots {
        sqlx::query(
            "INSERT INTO breaker_slots (breaker_id, panel_id, slot_number, half_slot) VALUES (?, ?, ?, ?)",
        )
        .bind(&s.breaker_id)
        .bind(&s.panel_id)
        .bind(s.slot_number)
        .bind(&s.half_slot)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Breaker slot row", e))?;
    }

    // 3. Accessories (two-pass for self-referential source_accessory_id)
    for a in &doc.panel_accessories {
        sqlx::query(
            r#"
            INSERT INTO panel_accessories (
                id, panel_id, breaker_id, source_accessory_id, accessory_type, name,
                manufacturer, model_number, install_date, health_status,
                last_inspected_date, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&a.id)
        .bind(&a.panel_id)
        .bind(&a.breaker_id)
        .bind(&a.accessory_type)
        .bind(&a.name)
        .bind(&a.manufacturer)
        .bind(&a.model_number)
        .bind(&a.install_date)
        .bind(&a.health_status)
        .bind(&a.last_inspected_date)
        .bind(&a.notes)
        .bind(&a.created_at)
        .bind(&a.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Accessory row", e))?;
    }
    for a in &doc.panel_accessories {
        if let Some(ref src) = a.source_accessory_id {
            sqlx::query("UPDATE panel_accessories SET source_accessory_id = ? WHERE id = ?")
                .bind(src)
                .bind(&a.id)
                .execute(&mut *conn)
                .await
                .map_err(|e| map_backup_db_err("Accessory source reference", e))?;
        }
    }

    // 4. Floors, Rooms, Fixtures (two-pass for self-referential protected_by_fixture_id)
    for f in &doc.floors {
        sqlx::query(
            r#"
            INSERT INTO floors (
                id, name, level_order, canvas_width, canvas_height,
                background_image, background_opacity, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&f.id)
        .bind(&f.name)
        .bind(f.level_order)
        .bind(f.canvas_width)
        .bind(f.canvas_height)
        .bind(&f.background_image)
        .bind(f.background_opacity)
        .bind(&f.created_at)
        .bind(&f.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Floor row", e))?;
    }

    for r in &doc.rooms {
        sqlx::query(
            r#"
            INSERT INTO rooms (
                id, floor_id, name, x, y, width, height, points_json,
                color, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&r.id)
        .bind(&r.floor_id)
        .bind(&r.name)
        .bind(r.x)
        .bind(r.y)
        .bind(r.width)
        .bind(r.height)
        .bind(&r.points_json)
        .bind(&r.color)
        .bind(&r.notes)
        .bind(&r.created_at)
        .bind(&r.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Room row", e))?;
    }

    for fx in &doc.fixtures {
        sqlx::query(
            r#"
            INSERT INTO fixtures (
                id, floor_id, room_id, breaker_id, protected_by_fixture_id, linked_panel_id,
                name, fixture_type, x, y, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&fx.id)
        .bind(&fx.floor_id)
        .bind(&fx.room_id)
        .bind(&fx.breaker_id)
        .bind(&fx.linked_panel_id)
        .bind(&fx.name)
        .bind(&fx.fixture_type)
        .bind(fx.x)
        .bind(fx.y)
        .bind(&fx.notes)
        .bind(&fx.created_at)
        .bind(&fx.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Fixture row", e))?;
    }
    for fx in &doc.fixtures {
        if let Some(ref prot) = fx.protected_by_fixture_id {
            sqlx::query("UPDATE fixtures SET protected_by_fixture_id = ? WHERE id = ?")
                .bind(prot)
                .bind(&fx.id)
                .execute(&mut *conn)
                .await
                .map_err(|e| map_backup_db_err("Fixture GFCI reference", e))?;
        }
    }

    for oa in &doc.outlet_accessories {
        let norm_catalog_key = oa
            .catalog_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let duty_cycle = oa
            .duty_cycle
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                norm_catalog_key
                    .and_then(find_catalog_item)
                    .map(|item| item.default_duty_cycle)
            })
            .unwrap_or(DEFAULT_DUTY_CYCLE);
        sqlx::query(
            r#"
            INSERT INTO outlet_accessories (
                id, fixture_id, catalog_key, name, category, amps, voltage,
                quantity, duty_cycle, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&oa.id)
        .bind(&oa.fixture_id)
        .bind(norm_catalog_key)
        .bind(oa.name.trim())
        .bind(&oa.category)
        .bind(round_amps(oa.amps))
        .bind(oa.voltage)
        .bind(oa.quantity)
        .bind(duty_cycle)
        .bind(&oa.notes)
        .bind(&oa.created_at)
        .bind(&oa.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Outlet accessory row", e))?;
    }

    // 5. Panel Upgrades, Mappings, Fixture Overrides
    for u in &doc.panel_upgrades {
        sqlx::query(
            r#"
            INSERT INTO panel_upgrades (
                id, name, source_panel_id, target_panel_id, status, target_date,
                electrician_notes, checklist_json, pre_cutover_snapshot_json,
                completed_at, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&u.id)
        .bind(&u.name)
        .bind(&u.source_panel_id)
        .bind(&u.target_panel_id)
        .bind(&u.status)
        .bind(&u.target_date)
        .bind(&u.electrician_notes)
        .bind(&u.checklist_json)
        .bind(&u.pre_cutover_snapshot_json)
        .bind(&u.completed_at)
        .bind(&u.created_at)
        .bind(&u.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Upgrade row", e))?;
    }

    for m in &doc.upgrade_circuit_mappings {
        sqlx::query(
            r#"
            INSERT INTO upgrade_circuit_mappings (
                id, upgrade_id, source_breaker_id, target_breaker_id,
                action, cutover_notes, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&m.id)
        .bind(&m.upgrade_id)
        .bind(&m.source_breaker_id)
        .bind(&m.target_breaker_id)
        .bind(&m.action)
        .bind(&m.cutover_notes)
        .bind(&m.created_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Upgrade mapping row", e))?;
    }

    for o in &doc.upgrade_fixture_overrides {
        sqlx::query(
            "INSERT INTO upgrade_fixture_overrides (upgrade_id, fixture_id, target_breaker_id) VALUES (?, ?, ?)",
        )
        .bind(&o.upgrade_id)
        .bind(&o.fixture_id)
        .bind(&o.target_breaker_id)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Fixture override row", e))?;
    }

    // 6. Assets (must precede maintenance_tasks & documents)
    for a in &doc.assets {
        sqlx::query(
            r#"
            INSERT INTO assets (
                id, name, category, status, manufacturer, model_number, serial_number,
                purchase_date, install_date, purchase_price_cents, warranty_expires_date,
                expected_lifespan_years, photo_path, floor_id, room_id, fixture_id,
                panel_id, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&a.id)
        .bind(&a.name)
        .bind(&a.category)
        .bind(&a.status)
        .bind(&a.manufacturer)
        .bind(&a.model_number)
        .bind(&a.serial_number)
        .bind(a.purchase_date.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(a.install_date.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(a.purchase_price_cents)
        .bind(a.warranty_expires_date.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(a.expected_lifespan_years)
        .bind(&a.photo_path)
        .bind(&a.floor_id)
        .bind(&a.room_id)
        .bind(&a.fixture_id)
        .bind(&a.panel_id)
        .bind(&a.notes)
        .bind(&a.created_at)
        .bind(&a.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Asset row", e))?;
    }

    // 7. Maintenance tasks & logs
    for t in &doc.maintenance_tasks {
        sqlx::query(
            r#"
            INSERT INTO maintenance_tasks (
                id, title, description, category, priority, status,
                schedule_type, interval_value, interval_unit, anchor_mode,
                next_due_date, last_completed_at, estimated_minutes,
                estimated_cost_cents, consumables_notes, floor_id, room_id,
                fixture_id, panel_id, asset_id, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&t.id)
        .bind(&t.title)
        .bind(&t.description)
        .bind(&t.category)
        .bind(&t.priority)
        .bind(&t.status)
        .bind(&t.schedule_type)
        .bind(t.interval_value)
        .bind(&t.interval_unit)
        .bind(&t.anchor_mode)
        .bind(t.next_due_date.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(t.last_completed_at.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(t.estimated_minutes)
        .bind(t.estimated_cost_cents)
        .bind(&t.consumables_notes)
        .bind(&t.floor_id)
        .bind(&t.room_id)
        .bind(&t.fixture_id)
        .bind(&t.panel_id)
        .bind(&t.asset_id)
        .bind(&t.created_at)
        .bind(&t.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Maintenance task row", e))?;
    }

    for ml in &doc.maintenance_logs {
        sqlx::query(
            r#"
            INSERT INTO maintenance_logs (
                id, task_id, completed_at, performed_by, actual_cost_cents,
                duration_minutes, notes, photo_path, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&ml.id)
        .bind(&ml.task_id)
        .bind(&ml.completed_at)
        .bind(&ml.performed_by)
        .bind(ml.actual_cost_cents)
        .bind(ml.duration_minutes)
        .bind(&ml.notes)
        .bind(&ml.photo_path)
        .bind(&ml.created_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Maintenance log row", e))?;
    }

    // 7. Projects, tasks, expenses & photos
    for pr in &doc.projects {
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
        .bind(&pr.id)
        .bind(&pr.title)
        .bind(&pr.description)
        .bind(&pr.category)
        .bind(&pr.status)
        .bind(&pr.priority)
        .bind(pr.budget_cents)
        .bind(pr.target_start_date.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(pr.target_end_date.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(pr.completed_at.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(&pr.contractor_name)
        .bind(&pr.contractor_contact)
        .bind(&pr.permit_number)
        .bind(&pr.permit_status)
        .bind(&pr.floor_id)
        .bind(&pr.room_id)
        .bind(&pr.panel_upgrade_id)
        .bind(&pr.notes)
        .bind(&pr.created_at)
        .bind(&pr.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Project row", e))?;
    }

    for pt in &doc.project_tasks {
        sqlx::query(
            r#"
            INSERT INTO project_tasks (
                id, project_id, phase, title, is_completed, due_date,
                completed_at, sort_order, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&pt.id)
        .bind(&pt.project_id)
        .bind(&pt.phase)
        .bind(&pt.title)
        .bind(pt.is_completed)
        .bind(pt.due_date.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(pt.completed_at.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(pt.sort_order)
        .bind(&pt.notes)
        .bind(&pt.created_at)
        .bind(&pt.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Project task row", e))?;
    }

    for pe in &doc.project_expenses {
        sqlx::query(
            r#"
            INSERT INTO project_expenses (
                id, project_id, title, expense_type, amount_cents, quantity, vendor, url,
                incurred_date, status, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&pe.id)
        .bind(&pe.project_id)
        .bind(&pe.title)
        .bind(&pe.expense_type)
        .bind(pe.amount_cents)
        .bind(pe.quantity)
        .bind(&pe.vendor)
        .bind(pe.url.trim())
        .bind(pe.incurred_date.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(&pe.status)
        .bind(&pe.notes)
        .bind(&pe.created_at)
        .bind(&pe.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Project expense row", e))?;
    }

    for pp in &doc.project_photos {
        sqlx::query(
            r#"
            INSERT INTO project_photos (
                id, project_id, stage, caption, file_path, taken_at, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&pp.id)
        .bind(&pp.project_id)
        .bind(&pp.stage)
        .bind(&pp.caption)
        .bind(&pp.file_path)
        .bind(&pp.taken_at)
        .bind(&pp.created_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Project photo row", e))?;
    }

    // 8. Room specs, vendors & documents
    for rs in &doc.room_specs {
        sqlx::query(
            r#"
            INSERT INTO room_specs (
                id, room_id, spec_type, label, brand, color_name, color_hex,
                finish_or_sku, dimensions_or_qty, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&rs.id)
        .bind(&rs.room_id)
        .bind(&rs.spec_type)
        .bind(&rs.label)
        .bind(&rs.brand)
        .bind(&rs.color_name)
        .bind(rs.color_hex.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(&rs.finish_or_sku)
        .bind(&rs.dimensions_or_qty)
        .bind(&rs.notes)
        .bind(&rs.created_at)
        .bind(&rs.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Room spec row", e))?;
    }

    for v in &doc.vendors {
        sqlx::query(
            r#"
            INSERT INTO vendors (
                id, name, trade, phone, email, website, license_number, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&v.id)
        .bind(&v.name)
        .bind(&v.trade)
        .bind(&v.phone)
        .bind(&v.email)
        .bind(&v.website)
        .bind(&v.license_number)
        .bind(&v.notes)
        .bind(&v.created_at)
        .bind(&v.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Vendor row", e))?;
    }

    for d in &doc.documents {
        sqlx::query(
            r#"
            INSERT INTO documents (
                id, title, doc_type, file_path, original_filename, mime_type,
                file_size_bytes, asset_id, project_id, room_id, panel_id,
                vendor_id, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&d.id)
        .bind(&d.title)
        .bind(&d.doc_type)
        .bind(&d.file_path)
        .bind(&d.original_filename)
        .bind(&d.mime_type)
        .bind(d.file_size_bytes)
        .bind(&d.asset_id)
        .bind(&d.project_id)
        .bind(&d.room_id)
        .bind(&d.panel_id)
        .bind(&d.vendor_id)
        .bind(&d.notes)
        .bind(&d.created_at)
        .bind(&d.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Document row", e))?;
    }

    for sp in &doc.system_pins {
        sqlx::query(
            r#"
            INSERT INTO system_pins (
                id, floor_id, room_id, asset_id, system_layer, pin_type,
                name, x, y, is_emergency_shutoff, photo_path, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&sp.id)
        .bind(&sp.floor_id)
        .bind(&sp.room_id)
        .bind(&sp.asset_id)
        .bind(&sp.system_layer)
        .bind(&sp.pin_type)
        .bind(&sp.name)
        .bind(sp.x)
        .bind(sp.y)
        .bind(sp.is_emergency_shutoff)
        .bind(&sp.photo_path)
        .bind(&sp.notes)
        .bind(&sp.created_at)
        .bind(&sp.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("System pin row", e))?;
    }

    for c in &doc.consumables {
        sqlx::query(
            r#"
            INSERT INTO consumables (
                id, name, category, part_spec, brand, quantity_on_hand, reorder_threshold,
                unit_cost_cents, purchase_url, asset_id, maintenance_task_id, room_id,
                last_restocked_at, notes, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&c.id)
        .bind(&c.name)
        .bind(&c.category)
        .bind(&c.part_spec)
        .bind(&c.brand)
        .bind(c.quantity_on_hand)
        .bind(c.reorder_threshold)
        .bind(c.unit_cost_cents)
        .bind(&c.purchase_url)
        .bind(&c.asset_id)
        .bind(&c.maintenance_task_id)
        .bind(&c.room_id)
        .bind(c.last_restocked_at.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(&c.notes)
        .bind(&c.created_at)
        .bind(&c.updated_at)
        .execute(&mut *conn)
        .await
        .map_err(|e| map_backup_db_err("Consumable row", e))?;
    }

    Ok(())
}
