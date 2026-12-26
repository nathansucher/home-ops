import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CalendarCheck2,
  CheckCircle2,
  Cpu,
  Hammer,
  History,
  Package,
  Plus,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { EmergencySheetModal } from './EmergencySheetModal';
import { HomeTimelineModal } from './HomeTimelineModal';
import { SpendAnalyticsCard } from './SpendAnalyticsCard';
import { getOverview } from '../../api/overview';
import { ApiError } from '../../api/client';
import { MaintenanceTask } from '../../types/maintenance';
import { OverviewResponse } from '../../types/overview';
import { PROJECT_STATUS_LABELS } from '../../types/project';
import { formatCurrencyCents, formatDueBadge, todayIsoDate } from '../../utils/format';
import { CompleteTaskModal } from '../maintenance/CompleteTaskModal';

interface OverviewViewProps {
  readOnly?: boolean;
  onOpenMaintenance: (taskId?: string | null) => void;
  onOpenProject: (projectId?: string | null) => void;
  onOpenAsset: (assetId?: string | null) => void;
  onOpenDocuments: () => void;
  onOpenConsumables: () => void;
  onOpenPanel: (panelId: string, accessoryId?: string | null) => void;
  onOpenBreaker?: (panelId: string, breakerId: string) => void;
  onOpenElectrical: () => void;
}

export function OverviewView({
  readOnly = false,
  onOpenMaintenance,
  onOpenProject,
  onOpenAsset,
  onOpenDocuments,
  onOpenConsumables,
  onOpenPanel,
  onOpenBreaker,
  onOpenElectrical,
}: OverviewViewProps) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [completingTask, setCompletingTask] = useState<MaintenanceTask | null>(null);
  const [showEmergency, setShowEmergency] = useState(false);
  const [showTimeline, setShowTimeline] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getOverview(todayIsoDate());
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return <p className="py-12 text-center text-xs text-slate-500">Loading Home Ops overview...</p>;
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-500">
        {error ?? 'Unable to load dashboard.'}
      </div>
    );
  }

  const attentionTasks = [
    ...data.maintenance.overdue_tasks,
    ...data.maintenance.upcoming_tasks,
  ].slice(0, 8);

  const overloadedBreakers = data.electrical.overloaded_breakers ?? [];
  const overloadedBreakerCount =
    data.electrical.overloaded_breaker_count ?? overloadedBreakers.length;
  const electricalAlertCount =
    data.electrical.replace_accessories.length + overloadedBreakerCount;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Home Overview</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Maintenance schedule, active projects, and electrical health as of {data.today}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setShowEmergency(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-500/20 dark:text-red-300"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            Emergency Sheet
          </button>
          <button
            type="button"
            onClick={() => setShowTimeline(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
          >
            <History className="h-3.5 w-3.5 text-amber-500" />
            Timeline
          </button>
          <button
            type="button"
            onClick={() => onOpenMaintenance(null)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-500" />
            Maintenance
          </button>
          <button
            type="button"
            onClick={() => onOpenProject(null)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Plus className="h-3.5 w-3.5" />
            Projects
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <button
          type="button"
          onClick={() => onOpenMaintenance(null)}
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:border-red-500/40 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="text-[11px] font-medium text-slate-500">Overdue Tasks</div>
          <div
            className={`mt-1 text-2xl font-bold ${
              data.maintenance.overdue_count > 0 ? 'text-red-500' : ''
            }`}
          >
            {data.maintenance.overdue_count}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenMaintenance(null)}
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:border-amber-500/40 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="text-[11px] font-medium text-slate-500">Due Next 14 Days</div>
          <div className="mt-1 text-2xl font-bold text-amber-600 dark:text-amber-400">
            {data.maintenance.due_soon_count}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenProject(null)}
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:border-sky-500/40 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="text-[11px] font-medium text-slate-500">Active Projects</div>
          <div className="mt-1 text-2xl font-bold">{data.projects.active_count}</div>
        </button>

        <button
          type="button"
          onClick={() => onOpenProject(null)}
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:border-emerald-500/40 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="text-[11px] font-medium text-slate-500">Project Spend</div>
          <div className="mt-1 text-lg font-bold">
            {formatCurrencyCents(data.projects.total_spent_cents)}
          </div>
          <div className="text-[10px] text-slate-500">
            of {formatCurrencyCents(data.projects.total_budget_cents)} budgeted
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenElectrical}
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:border-amber-500/40 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="text-[11px] font-medium text-slate-500">Electrical Alerts</div>
          <div
            className={`mt-1 text-2xl font-bold ${
              electricalAlertCount > 0 ? 'text-red-500' : 'text-emerald-500'
            }`}
          >
            {electricalAlertCount}
          </div>
          <div className="text-[10px] text-slate-500">
            {data.electrical.panel_count} active panel{data.electrical.panel_count === 1 ? '' : 's'}
          </div>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <CalendarCheck2 className="h-4 w-4 text-emerald-500" />
              Needs Attention
            </h2>
            <button
              type="button"
              onClick={() => onOpenMaintenance(null)}
              className="text-xs font-medium text-amber-600 hover:underline dark:text-amber-400"
            >
              View All
            </button>
          </div>

          {attentionTasks.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              All caught up! Nothing overdue or due in the next 14 days.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {attentionTasks.map((task) => {
                const badge = formatDueBadge(task.next_due_date, task.status, data.today);
                return (
                  <div
                    key={task.id}
                    className="flex items-center justify-between gap-3 py-2.5 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenMaintenance(task.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate font-medium hover:text-amber-600 dark:hover:text-amber-400">
                        {task.title}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px]">
                        <span
                          className={
                            badge.tone === 'overdue'
                              ? 'font-semibold text-red-500'
                              : 'font-medium text-amber-600 dark:text-amber-400'
                          }
                        >
                          {badge.label}
                        </span>
                        {task.room_name && (
                          <span className="text-slate-500">{task.room_name}</span>
                        )}
                      </div>
                    </button>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => setCompletingTask(task)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-600/25 dark:text-emerald-400"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Done
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Hammer className="h-4 w-4 text-sky-500" />
              Active Projects
            </h2>
            <button
              type="button"
              onClick={() => onOpenProject(null)}
              className="text-xs font-medium text-amber-600 hover:underline dark:text-amber-400"
            >
              View All
            </button>
          </div>

          {data.projects.active_projects.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              No active projects yet. Start one under Projects.
            </p>
          ) : (
            <div className="space-y-2.5">
              {data.projects.active_projects.map((p) => {
                const pct =
                  p.task_count > 0 ? Math.round((p.completed_task_count / p.task_count) * 100) : 0;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onOpenProject(p.id)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-left text-xs transition hover:border-amber-500/40 dark:border-slate-800 dark:bg-slate-950/60"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold">{p.title}</span>
                      <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        {PROJECT_STATUS_LABELS[p.status]}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                      <span>
                        {p.completed_task_count}/{p.task_count} tasks ({pct}%)
                      </span>
                      <span>
                        {formatCurrencyCents(p.spent_cents)}
                        {p.budget_cents != null ? ` / ${formatCurrencyCents(p.budget_cents)}` : ''}
                      </span>
                    </div>
                    {p.task_count > 0 && (
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                        <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {data.assets?.expiring_warranties?.length > 0 && (
        <section className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-700 dark:text-amber-300">
            <Box className="h-4 w-4" />
            Warranties Expiring Within 60 Days
          </h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {data.assets.expiring_warranties.map((asset) => (
              <button
                key={asset.id}
                type="button"
                onClick={() => onOpenAsset(asset.id)}
                className="flex items-center justify-between rounded-xl border border-amber-500/20 bg-white px-3 py-2 text-left text-xs hover:border-amber-500/50 dark:bg-slate-900"
              >
                <span className="truncate font-semibold">{asset.name}</span>
                <span className="shrink-0 font-mono text-[11px] text-amber-700 dark:text-amber-300">
                  {asset.warranty_expires_date}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {data.consumables?.low_stock_items?.length > 0 && (
        <section className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-700 dark:text-amber-300">
              <Package className="h-4 w-4" />
              Low-Stock Consumables &amp; Parts ({data.consumables.low_stock_count})
            </h2>
            <button
              type="button"
              onClick={onOpenConsumables}
              className="text-xs font-medium text-amber-700 hover:underline dark:text-amber-300"
            >
              Manage Stock
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {data.consumables.low_stock_items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={onOpenConsumables}
                className="flex items-center justify-between rounded-xl border border-amber-500/20 bg-white px-3 py-2 text-left text-xs hover:border-amber-500/50 dark:bg-slate-900"
              >
                <span className="truncate font-semibold">
                  {item.name}
                  {item.part_spec ? (
                    <span className="ml-1.5 font-mono font-normal text-slate-500">
                      {item.part_spec}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-red-600 dark:text-red-400">
                  {item.quantity_on_hand} / {item.reorder_threshold}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      <SpendAnalyticsCard />

      {overloadedBreakers.length > 0 && (
        <section className="rounded-2xl border border-red-500/30 bg-red-500/5 p-4">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-600 dark:text-red-400">
            <AlertTriangle className="h-4 w-4" />
            Overloaded Electrical Circuits ({overloadedBreakerCount}
            {overloadedBreakerCount > overloadedBreakers.length
              ? ` · showing top ${overloadedBreakers.length}`
              : ''}
            )
          </h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {overloadedBreakers.map((b) => (
              <button
                key={b.breaker_id}
                type="button"
                onClick={() =>
                  onOpenBreaker
                    ? onOpenBreaker(b.panel_id, b.breaker_id)
                    : onOpenPanel(b.panel_id, null)
                }
                className="flex items-center justify-between gap-2 rounded-xl border border-red-500/20 bg-white px-3 py-2 text-left text-xs hover:border-red-500/50 dark:bg-slate-900"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold">{b.label || 'Unnamed breaker'}</div>
                  <div className="text-[11px] text-slate-500">{b.panel_name}</div>
                </div>
                <span className="shrink-0 font-mono text-[11px] font-semibold text-red-600 dark:text-red-400">
                  {b.estimated_load_amps}A / {b.amperage}A ({b.load_pct}%)
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {data.electrical.replace_accessories.length > 0 && (
        <section className="rounded-2xl border border-red-500/30 bg-red-500/5 p-4">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-600 dark:text-red-400">
            <AlertTriangle className="h-4 w-4" />
            Electrical Accessories Flagged for Replacement
          </h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {data.electrical.replace_accessories.map((acc) => (
              <button
                key={acc.id}
                type="button"
                onClick={() => onOpenPanel(acc.panel_id, acc.id)}
                className="flex items-center justify-between rounded-xl border border-red-500/20 bg-white px-3 py-2 text-left text-xs hover:border-red-500/50 dark:bg-slate-900"
              >
                <div className="flex items-center gap-2">
                  <Cpu className="h-3.5 w-3.5 text-red-500" />
                  <span className="font-semibold">{acc.name}</span>
                </div>
                <span className="text-[11px] text-slate-500">{acc.panel_name}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {completingTask && (
        <CompleteTaskModal
          task={completingTask}
          onCompleted={() => {
            setCompletingTask(null);
            void load();
          }}
          onClose={() => setCompletingTask(null)}
        />
      )}

      {showEmergency && (
        <EmergencySheetModal onClose={() => setShowEmergency(false)} />
      )}

      {showTimeline && (
        <HomeTimelineModal
          onNavigate={(kind, targetId) => {
            if (kind === 'task') onOpenMaintenance(targetId);
            else if (kind === 'project') onOpenProject(targetId);
            else if (kind === 'asset') onOpenAsset(targetId);
            else if (kind === 'panel') onOpenPanel(targetId, null);
            else if (kind === 'documents') onOpenDocuments();
          }}
          onClose={() => setShowTimeline(false)}
        />
      )}
    </div>
  );
}
