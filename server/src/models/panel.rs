use serde::{Deserialize, Serialize};
use sqlx::FromRow;

use crate::domain::slot_validation::{
    BreakerPlacementInput, ElectricalWarning, PanelValidationConfig, SlotClaim,
};
use crate::models::floor::OutletAccessoryDto;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct PanelRow {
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

impl PanelRow {
    pub fn to_validation_config(&self) -> PanelValidationConfig {
        PanelValidationConfig {
            status: self.status.clone(),
            panel_role: self.panel_role.clone(),
            bus_type: self.bus_type.clone(),
            breaker_style: self.breaker_style.clone(),
            column_layout: self.column_layout.clone(),
            phase_layout: self.phase_layout.clone(),
            total_slots: self.total_slots,
            split_upper_slots: self.split_upper_slots,
        }
    }
}

#[derive(Debug, Clone, FromRow)]
pub struct BreakerRow {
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

#[derive(Debug, Clone, FromRow)]
pub struct BreakerSlotRow {
    pub breaker_id: String,
    pub slot_number: i64,
    pub half_slot: String,
}

#[derive(Debug, Clone, FromRow)]
pub struct AccessoryRow {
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

#[derive(Debug, Clone, Serialize)]
pub struct FeederLinkDto {
    pub panel_id: String,
    pub panel_name: String,
    pub breaker_id: String,
    pub breaker_label: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PanelSummaryDto {
    pub id: String,
    pub name: String,
    pub location: String,
    pub status: String,
    pub panel_role: String,
    pub bus_type: String,
    pub breaker_style: String,
    pub column_layout: String,
    pub phase_layout: String,
    pub plug_on_neutral: bool,
    pub total_slots: i64,
    pub split_upper_slots: Option<i64>,
    pub main_amperage: Option<i64>,
    pub voltage: String,
    pub manufacturer: String,
    pub model_number: String,
    pub photo_path: Option<String>,
    pub notes: String,
    pub sort_order: i64,
    pub breaker_count: i64,
    pub used_slots: i64,
    pub accessory_count: i64,
    pub fed_by: Option<FeederLinkDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BreakerDto {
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
    pub is_generator_backed: bool,
    pub protection_type: String,
    pub device_role: String,
    pub target_panel_id: Option<String>,
    pub target_panel_name: Option<String>,
    pub label: String,
    pub category: String,
    pub color: String,
    pub is_on: bool,
    pub notes: String,
    pub slots: Vec<SlotClaim>,
    pub phase_legs: Vec<String>,
    pub linked_fixture_count: i64,
    pub linked_accessory_count: i64,
    pub estimated_load_amps: f64,
    pub continuous_load_amps: f64,
    pub intermittent_load_amps: f64,
    pub temporary_load_amps: f64,
    pub max_temporary_amps: f64,
    pub nec_design_amps: f64,
    pub connected_peak_amps: f64,
    pub outlet_accessory_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BreakerFixtureLoadDto {
    pub fixture_id: String,
    pub fixture_name: String,
    pub fixture_type: String,
    pub room_name: Option<String>,
    pub floor_name: String,
    pub total_load_amps: f64,
    pub accessories: Vec<OutletAccessoryDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BreakerLoadsDto {
    pub breaker_id: String,
    pub estimated_load_amps: f64,
    pub continuous_load_amps: f64,
    pub intermittent_load_amps: f64,
    pub temporary_load_amps: f64,
    pub max_temporary_amps: f64,
    pub nec_design_amps: f64,
    pub connected_peak_amps: f64,
    pub outlet_accessory_count: i64,
    pub fixtures: Vec<BreakerFixtureLoadDto>,
}

impl BreakerDto {
    pub fn to_placement_input(&self) -> BreakerPlacementInput {
        BreakerPlacementInput {
            id: Some(self.id.clone()),
            bus_section: self.bus_section.clone(),
            handle_tie_group: self.handle_tie_group.clone(),
            poles: self.poles,
            amperage: self.amperage,
            circuit_voltage: self.circuit_voltage.clone(),
            wire_gauge: self.wire_gauge.clone(),
            conductor_material: self.conductor_material.clone(),
            is_grounded: self.is_grounded.clone(),
            protection_type: self.protection_type.clone(),
            device_role: self.device_role.clone(),
            label: self.label.clone(),
            slots: self.slots.clone(),
            estimated_load_amps: self.estimated_load_amps,
            continuous_load_amps: self.continuous_load_amps,
            nec_design_amps: self.nec_design_amps,
            has_120v_outlet_fixtures: false,
            has_240v_outlet_fixtures: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AccessoryDto {
    pub id: String,
    pub panel_id: String,
    pub breaker_id: Option<String>,
    pub breaker_label: Option<String>,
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

#[derive(Debug, Clone, Serialize)]
pub struct PanelDetailDto {
    pub id: String,
    pub name: String,
    pub location: String,
    pub status: String,
    pub panel_role: String,
    pub bus_type: String,
    pub breaker_style: String,
    pub column_layout: String,
    pub phase_layout: String,
    pub plug_on_neutral: bool,
    pub total_slots: i64,
    pub split_upper_slots: Option<i64>,
    pub main_amperage: Option<i64>,
    pub voltage: String,
    pub manufacturer: String,
    pub model_number: String,
    pub photo_path: Option<String>,
    pub notes: String,
    pub sort_order: i64,
    pub fed_by: Option<FeederLinkDto>,
    pub breakers: Vec<BreakerDto>,
    pub accessories: Vec<AccessoryDto>,
    pub warnings: Vec<ElectricalWarning>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
pub struct UpsertPanelPayload {
    pub name: String,
    #[serde(default)]
    pub location: String,
    #[serde(default = "default_panel_role")]
    pub panel_role: String,
    pub bus_type: String,
    pub breaker_style: String,
    pub column_layout: String,
    pub phase_layout: String,
    #[serde(default)]
    pub plug_on_neutral: bool,
    pub total_slots: i64,
    pub split_upper_slots: Option<i64>,
    pub main_amperage: Option<i64>,
    #[serde(default = "default_voltage")]
    pub voltage: String,
    #[serde(default)]
    pub manufacturer: String,
    #[serde(default)]
    pub model_number: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpsertBreakerPayload {
    #[serde(default = "default_bus_section")]
    pub bus_section: String,
    pub handle_tie_group: Option<String>,
    #[serde(default = "default_poles")]
    pub poles: i64,
    pub amperage: Option<i64>,
    pub circuit_voltage: Option<String>,
    pub wire_gauge: Option<String>,
    #[serde(default = "default_unknown")]
    pub conductor_material: String,
    #[serde(default = "default_unknown")]
    pub is_grounded: String,
    #[serde(default)]
    pub is_generator_backed: bool,
    #[serde(default = "default_protection")]
    pub protection_type: String,
    #[serde(default = "default_device_role")]
    pub device_role: String,
    pub target_panel_id: Option<String>,
    #[serde(default)]
    pub label: String,
    #[serde(default = "default_category")]
    pub category: String,
    #[serde(default = "default_color")]
    pub color: String,
    #[serde(default = "default_true")]
    pub is_on: bool,
    #[serde(default)]
    pub notes: String,
    pub slots: Vec<SlotClaim>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertAccessoryPayload {
    pub breaker_id: Option<String>,
    pub accessory_type: String,
    pub name: String,
    #[serde(default)]
    pub manufacturer: String,
    #[serde(default)]
    pub model_number: String,
    pub install_date: Option<String>,
    #[serde(default = "default_unknown")]
    pub health_status: String,
    pub last_inspected_date: Option<String>,
    #[serde(default)]
    pub notes: String,
}

fn default_panel_role() -> String {
    "main_service".to_string()
}
fn default_voltage() -> String {
    "120/240V".to_string()
}
fn default_bus_section() -> String {
    "main".to_string()
}
fn default_poles() -> i64 {
    1
}
fn default_unknown() -> String {
    "unknown".to_string()
}
fn default_protection() -> String {
    "standard".to_string()
}
fn default_device_role() -> String {
    "branch".to_string()
}
fn default_category() -> String {
    "general".to_string()
}
fn default_color() -> String {
    "#64748b".to_string()
}
fn default_true() -> bool {
    true
}
