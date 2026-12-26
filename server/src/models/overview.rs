use serde::Serialize;
use sqlx::FromRow;

use crate::models::asset::AssetDto;
use crate::models::consumable::ConsumableDto;
use crate::models::maintenance::MaintenanceTaskDto;
use crate::models::project::ProjectSummaryDto;

#[derive(Debug, Serialize)]
pub struct OverviewMaintenanceDto {
    pub active_count: i64,
    pub overdue_count: i64,
    pub due_soon_count: i64,
    pub overdue_tasks: Vec<MaintenanceTaskDto>,
    pub upcoming_tasks: Vec<MaintenanceTaskDto>,
}

#[derive(Debug, Serialize)]
pub struct OverviewProjectsDto {
    pub active_count: i64,
    pub total_budget_cents: i64,
    pub total_spent_cents: i64,
    pub active_projects: Vec<ProjectSummaryDto>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct OverviewAccessoryAlertDto {
    pub id: String,
    pub panel_id: String,
    pub panel_name: String,
    pub name: String,
    pub accessory_type: String,
    pub health_status: String,
    pub last_inspected_date: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OverviewBreakerOverloadDto {
    pub breaker_id: String,
    pub panel_id: String,
    pub panel_name: String,
    pub label: String,
    pub amperage: i64,
    pub estimated_load_amps: f64,
    pub load_pct: i64,
}

#[derive(Debug, Serialize)]
pub struct OverviewElectricalDto {
    pub panel_count: i64,
    pub active_upgrade_count: i64,
    pub replace_accessories: Vec<OverviewAccessoryAlertDto>,
    pub overloaded_breaker_count: i64,
    pub overloaded_breakers: Vec<OverviewBreakerOverloadDto>,
}

#[derive(Debug, Serialize)]
pub struct OverviewAssetsDto {
    pub active_count: i64,
    pub needs_repair_count: i64,
    pub expiring_warranties: Vec<AssetDto>,
}

#[derive(Debug, Serialize)]
pub struct OverviewConsumablesDto {
    pub total_count: i64,
    pub low_stock_count: i64,
    pub low_stock_items: Vec<ConsumableDto>,
}

#[derive(Debug, Serialize)]
pub struct OverviewResponseDto {
    pub today: String,
    pub maintenance: OverviewMaintenanceDto,
    pub projects: OverviewProjectsDto,
    pub assets: OverviewAssetsDto,
    pub electrical: OverviewElectricalDto,
    pub consumables: OverviewConsumablesDto,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonthlySpendDto {
    pub month: u32,
    pub label: &'static str,
    pub maintenance_cents: i64,
    pub project_cents: i64,
    pub asset_cents: i64,
    pub total_cents: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CategorySpendDto {
    pub category: String,
    pub amount_cents: i64,
}

#[derive(Debug, Serialize)]
pub struct SpendAnalyticsDto {
    pub year: String,
    pub available_years: Vec<String>,
    pub total_cents: i64,
    pub maintenance_cents: i64,
    pub project_cents: i64,
    pub asset_cents: i64,
    pub consumables_inventory_value_cents: i64,
    pub monthly: Vec<MonthlySpendDto>,
    pub by_category: Vec<CategorySpendDto>,
}
