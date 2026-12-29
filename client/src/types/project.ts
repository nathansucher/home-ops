export type ProjectCategory =
  | 'remodel'
  | 'electrical'
  | 'plumbing'
  | 'hvac'
  | 'exterior'
  | 'landscaping'
  | 'repair'
  | 'upgrade'
  | 'general';

export type ProjectStatus =
  | 'idea'
  | 'planning'
  | 'in_progress'
  | 'on_hold'
  | 'completed'
  | 'cancelled';

export type ProjectPriority = 'low' | 'normal' | 'high';
export type PermitStatus = 'none' | 'required' | 'applied' | 'approved' | 'inspected';
export type ExpenseType = 'materials' | 'labor' | 'permit' | 'tool' | 'quote' | 'other';
export type ExpenseStatus = 'planned' | 'ordered' | 'purchased' | 'quoted';
export type PhotoStage = 'before' | 'during' | 'in_wall' | 'after' | 'receipt';

export interface ProjectSummary {
  id: string;
  title: string;
  description: string;
  category: ProjectCategory;
  status: ProjectStatus;
  priority: ProjectPriority;
  budget_cents: number | null;
  target_start_date: string | null;
  target_end_date: string | null;
  completed_at: string | null;
  contractor_name: string;
  contractor_contact: string;
  permit_number: string;
  permit_status: PermitStatus;
  floor_id: string | null;
  floor_name: string | null;
  room_id: string | null;
  room_name: string | null;
  panel_upgrade_id: string | null;
  panel_upgrade_name: string | null;
  notes: string;
  task_count: number;
  completed_task_count: number;
  spent_cents: number;
  planned_cents: number;
  quoted_cents: number;
  photo_count: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectTask {
  id: string;
  project_id: string;
  phase: string;
  title: string;
  is_completed: boolean;
  due_date: string | null;
  completed_at: string | null;
  sort_order: number;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectExpense {
  id: string;
  project_id: string;
  title: string;
  expense_type: ExpenseType;
  amount_cents: number;
  quantity: number;
  vendor: string;
  url: string;
  incurred_date: string | null;
  status: ExpenseStatus;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectPhoto {
  id: string;
  project_id: string;
  stage: PhotoStage;
  caption: string;
  file_path: string;
  taken_at: string | null;
  created_at: string;
}

export interface ProjectDetail {
  project: ProjectSummary;
  tasks: ProjectTask[];
  expenses: ProjectExpense[];
  photos: ProjectPhoto[];
}

export interface UpsertProjectPayload {
  title: string;
  description: string;
  category: ProjectCategory;
  status: ProjectStatus;
  priority: ProjectPriority;
  budget_cents: number | null;
  target_start_date: string | null;
  target_end_date: string | null;
  contractor_name: string;
  contractor_contact: string;
  permit_number: string;
  permit_status: PermitStatus;
  floor_id: string | null;
  room_id: string | null;
  panel_upgrade_id: string | null;
  notes: string;
}

export interface UpsertProjectTaskPayload {
  phase: string;
  title: string;
  is_completed: boolean;
  due_date: string | null;
  sort_order: number;
  notes: string;
}

export interface UpsertProjectExpensePayload {
  title: string;
  expense_type: ExpenseType;
  amount_cents: number;
  quantity: number;
  vendor: string;
  url: string;
  incurred_date: string | null;
  status: ExpenseStatus;
  notes: string;
}

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  idea: 'Idea',
  planning: 'Planning',
  in_progress: 'In Progress',
  on_hold: 'On Hold',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export const PROJECT_CATEGORY_LABELS: Record<ProjectCategory, string> = {
  remodel: 'Remodel',
  electrical: 'Electrical',
  plumbing: 'Plumbing',
  hvac: 'HVAC',
  exterior: 'Exterior',
  landscaping: 'Landscaping',
  repair: 'Repair',
  upgrade: 'Upgrade',
  general: 'General',
};

export const PERMIT_STATUS_LABELS: Record<PermitStatus, string> = {
  none: 'No Permit',
  required: 'Required',
  applied: 'Applied',
  approved: 'Approved',
  inspected: 'Inspected',
};

export const PHOTO_STAGE_LABELS: Record<PhotoStage, string> = {
  before: 'Before',
  during: 'During',
  in_wall: 'In-Wall',
  after: 'After',
  receipt: 'Receipt',
};
