use serde::{Deserialize, Serialize};
use sqlx::FromRow;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Point2D {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, FromRow)]
pub struct FloorRow {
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

#[derive(Debug, Clone, FromRow)]
pub struct RoomRow {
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

#[derive(Debug, Clone, FromRow)]
pub struct FixtureRow {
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

#[derive(Debug, Clone, Serialize)]
pub struct FloorSummaryDto {
    pub id: String,
    pub name: String,
    pub level_order: i64,
    pub canvas_width: i64,
    pub canvas_height: i64,
    pub background_image: Option<String>,
    pub background_opacity: f64,
    pub room_count: i64,
    pub fixture_count: i64,
    pub unassigned_fixture_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RoomDto {
    pub id: String,
    pub floor_id: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub points: Option<Vec<Point2D>>,
    pub color: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow)]
pub struct OutletAccessoryRow {
    pub id: String,
    pub fixture_id: String,
    pub catalog_key: Option<String>,
    pub name: String,
    pub category: String,
    pub amps: f64,
    pub voltage: i64,
    pub quantity: i64,
    pub duty_cycle: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OutletAccessoryDto {
    pub id: String,
    pub fixture_id: String,
    pub catalog_key: Option<String>,
    pub name: String,
    pub category: String,
    pub amps: f64,
    pub voltage: i64,
    pub quantity: i64,
    pub duty_cycle: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
pub struct UpsertOutletAccessoryPayload {
    pub catalog_key: Option<String>,
    pub name: Option<String>,
    pub category: Option<String>,
    pub amps: Option<f64>,
    pub voltage: Option<i64>,
    #[serde(default = "default_quantity")]
    pub quantity: i64,
    pub duty_cycle: Option<String>,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FixtureDto {
    pub id: String,
    pub floor_id: String,
    pub room_id: Option<String>,
    pub room_name: Option<String>,
    pub breaker_id: Option<String>,
    pub panel_id: Option<String>,
    pub panel_name: Option<String>,
    pub breaker_label: Option<String>,
    pub breaker_slots_summary: Option<String>,
    pub breaker_color: Option<String>,
    pub breaker_is_generator_backed: bool,
    pub protected_by_fixture_id: Option<String>,
    pub protected_by_fixture_name: Option<String>,
    pub linked_panel_id: Option<String>,
    pub linked_panel_name: Option<String>,
    pub name: String,
    pub fixture_type: String,
    pub x: f64,
    pub y: f64,
    pub notes: String,
    pub accessories: Vec<OutletAccessoryDto>,
    pub total_load_amps: f64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FloorDetailDto {
    pub id: String,
    pub name: String,
    pub level_order: i64,
    pub canvas_width: i64,
    pub canvas_height: i64,
    pub background_image: Option<String>,
    pub background_opacity: f64,
    pub rooms: Vec<RoomDto>,
    pub fixtures: Vec<FixtureDto>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
pub struct UpsertFloorPayload {
    pub name: String,
    #[serde(default)]
    pub level_order: i64,
    #[serde(default = "default_canvas_width")]
    pub canvas_width: i64,
    #[serde(default = "default_canvas_height")]
    pub canvas_height: i64,
    #[serde(default = "default_opacity")]
    pub background_opacity: f64,
}

#[derive(Debug, Deserialize)]
pub struct UpsertRoomPayload {
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub points: Option<Vec<Point2D>>,
    #[serde(default = "default_room_color")]
    pub color: String,
    #[serde(default)]
    pub notes: String,
    pub translate_fixtures: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertFixturePayload {
    pub room_id: Option<String>,
    pub breaker_id: Option<String>,
    pub protected_by_fixture_id: Option<String>,
    pub linked_panel_id: Option<String>,
    pub name: String,
    pub fixture_type: String,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub notes: String,
    pub auto_resolve_room: Option<bool>,
}

fn default_canvas_width() -> i64 {
    1200
}
fn default_canvas_height() -> i64 {
    800
}
fn default_opacity() -> f64 {
    0.35
}
fn default_room_color() -> String {
    "#334155".to_string()
}
fn default_quantity() -> i64 {
    1
}
