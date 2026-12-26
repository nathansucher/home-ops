import { Asset } from './asset';
import { Consumable } from './consumable';
import { MaintenanceTask } from './maintenance';
import { ProjectSummary } from './project';

export interface OverviewAccessoryAlert {
  id: string;
  panel_id: string;
  panel_name: string;
  name: string;
  accessory_type: string;
  health_status: string;
  last_inspected_date: string | null;
}

export interface OverviewBreakerOverload {
  breaker_id: string;
  panel_id: string;
  panel_name: string;
  label: string;
  amperage: number;
  estimated_load_amps: number;
  load_pct: number;
}

export interface OverviewResponse {
  today: string;
  maintenance: {
    active_count: number;
    overdue_count: number;
    due_soon_count: number;
    overdue_tasks: MaintenanceTask[];
    upcoming_tasks: MaintenanceTask[];
  };
  projects: {
    active_count: number;
    total_budget_cents: number;
    total_spent_cents: number;
    active_projects: ProjectSummary[];
  };
  assets: {
    active_count: number;
    needs_repair_count: number;
    expiring_warranties: Asset[];
  };
  electrical: {
    panel_count: number;
    active_upgrade_count: number;
    replace_accessories: OverviewAccessoryAlert[];
    overloaded_breaker_count: number;
    overloaded_breakers: OverviewBreakerOverload[];
  };
  consumables: {
    total_count: number;
    low_stock_count: number;
    low_stock_items: Consumable[];
  };
}

export interface MonthlySpend {
  month: number;
  label: string;
  maintenance_cents: number;
  project_cents: number;
  asset_cents: number;
  total_cents: number;
}

export interface CategorySpend {
  category: string;
  amount_cents: number;
}

export interface SpendAnalytics {
  year: string;
  available_years: string[];
  total_cents: number;
  maintenance_cents: number;
  project_cents: number;
  asset_cents: number;
  consumables_inventory_value_cents: number;
  monthly: MonthlySpend[];
  by_category: CategorySpend[];
}
