use serde::{Deserialize, Serialize};
use sqlx::FromRow;

pub const VALID_PROJECT_CATEGORIES: &[&str] = &[
    "remodel",
    "electrical",
    "plumbing",
    "hvac",
    "exterior",
    "landscaping",
    "repair",
    "upgrade",
    "general",
];

pub const VALID_PROJECT_STATUSES: &[&str] = &[
    "idea",
    "planning",
    "in_progress",
    "on_hold",
    "completed",
    "cancelled",
];

pub const VALID_PERMIT_STATUSES: &[&str] =
    &["none", "required", "applied", "approved", "inspected"];

pub const VALID_EXPENSE_TYPES: &[&str] =
    &["materials", "labor", "permit", "tool", "quote", "other"];

pub const VALID_EXPENSE_STATUSES: &[&str] = &["planned", "ordered", "purchased", "quoted"];

pub const VALID_PHOTO_STAGES: &[&str] = &["before", "during", "in_wall", "after", "receipt"];

pub const MAX_EXPENSE_QUANTITY: i64 = 100_000;

pub fn default_expense_quantity() -> i64 {
    1
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ProjectRow {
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

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ProjectSummaryDto {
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
    pub floor_name: Option<String>,
    pub room_id: Option<String>,
    pub room_name: Option<String>,
    pub panel_upgrade_id: Option<String>,
    pub panel_upgrade_name: Option<String>,
    pub notes: String,
    pub task_count: i64,
    pub completed_task_count: i64,
    pub spent_cents: i64,
    pub planned_cents: i64,
    pub quoted_cents: i64,
    pub photo_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ProjectTaskDto {
    pub id: String,
    pub project_id: String,
    pub phase: String,
    pub title: String,
    pub is_completed: bool,
    pub due_date: Option<String>,
    pub completed_at: Option<String>,
    pub sort_order: i64,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ProjectExpenseDto {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub expense_type: String,
    pub amount_cents: i64,
    pub quantity: i64,
    pub vendor: String,
    pub url: String,
    pub incurred_date: Option<String>,
    pub status: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ProjectPhotoDto {
    pub id: String,
    pub project_id: String,
    pub stage: String,
    pub caption: String,
    pub file_path: String,
    pub taken_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct ProjectDetailDto {
    pub project: ProjectSummaryDto,
    pub tasks: Vec<ProjectTaskDto>,
    pub expenses: Vec<ProjectExpenseDto>,
    pub photos: Vec<ProjectPhotoDto>,
}

#[derive(Debug, Deserialize)]
pub struct ProjectListQuery {
    pub status: Option<String>,
    pub category: Option<String>,
    pub room_id: Option<String>,
}

fn default_project_category() -> String {
    "general".to_string()
}

fn default_project_status() -> String {
    "idea".to_string()
}

fn default_priority() -> String {
    "normal".to_string()
}

fn default_permit_status() -> String {
    "none".to_string()
}

fn default_expense_type() -> String {
    "materials".to_string()
}

fn default_expense_status() -> String {
    "purchased".to_string()
}

#[derive(Debug, Deserialize)]
pub struct UpsertProjectPayload {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_project_category")]
    pub category: String,
    #[serde(default = "default_project_status")]
    pub status: String,
    #[serde(default = "default_priority")]
    pub priority: String,
    pub budget_cents: Option<i64>,
    pub target_start_date: Option<String>,
    pub target_end_date: Option<String>,
    #[serde(default)]
    pub contractor_name: String,
    #[serde(default)]
    pub contractor_contact: String,
    #[serde(default)]
    pub permit_number: String,
    #[serde(default = "default_permit_status")]
    pub permit_status: String,
    pub floor_id: Option<String>,
    pub room_id: Option<String>,
    pub panel_upgrade_id: Option<String>,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Deserialize)]
pub struct UpsertProjectTaskPayload {
    #[serde(default)]
    pub phase: String,
    pub title: String,
    #[serde(default)]
    pub is_completed: bool,
    pub due_date: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Deserialize)]
pub struct UpsertProjectExpensePayload {
    pub title: String,
    #[serde(default = "default_expense_type")]
    pub expense_type: String,
    pub amount_cents: i64,
    #[serde(default = "default_expense_quantity")]
    pub quantity: i64,
    #[serde(default)]
    pub vendor: String,
    #[serde(default)]
    pub url: String,
    pub incurred_date: Option<String>,
    #[serde(default = "default_expense_status")]
    pub status: String,
    #[serde(default)]
    pub notes: String,
}
