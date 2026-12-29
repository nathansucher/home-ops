import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Camera,
  CheckSquare,
  DollarSign,
  Edit2,
  ExternalLink,
  Layers,
  Plus,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  createProjectExpense,
  createProjectTask,
  deleteProject,
  deleteProjectExpense,
  deleteProjectPhoto,
  deleteProjectTask,
  getProject,
  updateProjectExpense,
  updateProjectTask,
  uploadProjectPhoto,
} from '../../api/projects';
import { ApiError } from '../../api/client';
import {
  ExpenseStatus,
  ExpenseType,
  PERMIT_STATUS_LABELS,
  PHOTO_STAGE_LABELS,
  PROJECT_CATEGORY_LABELS,
  PROJECT_STATUS_LABELS,
  PhotoStage,
  ProjectDetail,
  ProjectExpense,
  ProjectTask,
} from '../../types/project';
import { formatCurrencyCents, parseCurrencyToCents, todayIsoDate } from '../../utils/format';
import { ProjectEditorModal } from './ProjectEditorModal';

type DetailTab = 'tasks' | 'expenses' | 'photos';

interface ProjectDetailViewProps {
  projectId: string;
  readOnly?: boolean;
  onBack: () => void;
  onDeleted: () => void;
  onOpenFloor?: (floorId: string, roomId?: string | null) => void;
  onOpenUpgrades?: () => void;
}

const PHOTO_STAGES = Object.keys(PHOTO_STAGE_LABELS) as PhotoStage[];

function safeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

export function ProjectDetailView({
  projectId,
  readOnly = false,
  onBack,
  onDeleted,
  onOpenFloor,
  onOpenUpgrades,
}: ProjectDetailViewProps) {
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<DetailTab>('tasks');
  const [showEditor, setShowEditor] = useState(false);

  // Task quick-add
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskPhase, setNewTaskPhase] = useState('');
  const [newTaskDue, setNewTaskDue] = useState('');

  // Expense quick-add / edit
  const [editingExpense, setEditingExpense] = useState<ProjectExpense | null>(null);
  const [expTitle, setExpTitle] = useState('');
  const [expType, setExpType] = useState<ExpenseType>('materials');
  const [expStatus, setExpStatus] = useState<ExpenseStatus>('purchased');
  const [expQty, setExpQty] = useState('1');
  const [expAmount, setExpAmount] = useState('');
  const [expVendor, setExpVendor] = useState('');
  const [expUrl, setExpUrl] = useState('');
  const [expDate, setExpDate] = useState(todayIsoDate());

  // Photo upload
  const [photoStage, setPhotoStage] = useState<PhotoStage>('during');
  const [photoCaption, setPhotoCaption] = useState('');
  const [photoFilter, setPhotoFilter] = useState<string>('');
  const [uploading, setUploading] = useState(false);
  const reqSeqRef = useRef(0);

  const loadDetail = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await getProject(projectId);
      if (seq === reqSeqRef.current) setDetail(data);
    } catch (err) {
      if (seq === reqSeqRef.current) {
        setError(err instanceof ApiError ? err.message : 'Failed to load project.');
      }
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [projectId]);

  const resetExpenseForm = useCallback(() => {
    setEditingExpense(null);
    setExpTitle('');
    setExpType('materials');
    setExpStatus('purchased');
    setExpQty('1');
    setExpAmount('');
    setExpVendor('');
    setExpUrl('');
    setExpDate(todayIsoDate());
  }, []);

  useEffect(() => {
    resetExpenseForm();
    void loadDetail();
  }, [loadDetail, resetExpenseForm]);

  async function handleDeleteProject() {
    if (!detail) return;
    if (
      !window.confirm(
        `Delete project "${detail.project.title}" along with all tasks, expenses, and photos?`
      )
    ) {
      return;
    }
    try {
      await deleteProject(detail.project.id);
      onDeleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete project.');
    }
  }

  async function handleAddTask(e: FormEvent) {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    try {
      await createProjectTask(projectId, {
        phase: newTaskPhase.trim(),
        title: newTaskTitle.trim(),
        is_completed: false,
        due_date: newTaskDue || null,
        sort_order: detail?.tasks.length ?? 0,
        notes: '',
      });
      setNewTaskTitle('');
      setNewTaskDue('');
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add task.');
    }
  }

  async function handleToggleTask(task: ProjectTask) {
    try {
      await updateProjectTask(task.id, {
        phase: task.phase,
        title: task.title,
        is_completed: !task.is_completed,
        due_date: task.due_date,
        sort_order: task.sort_order,
        notes: task.notes,
      });
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update task.');
    }
  }

  async function handleDeleteTask(taskId: string) {
    try {
      await deleteProjectTask(taskId);
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete task.');
    }
  }

  function handleStartEditExpense(ex: ProjectExpense) {
    setEditingExpense(ex);
    setExpTitle(ex.title);
    setExpType(ex.expense_type);
    setExpStatus(ex.status);
    setExpQty(String(ex.quantity));
    setExpAmount((ex.amount_cents / 100).toFixed(2));
    setExpVendor(ex.vendor);
    setExpUrl(ex.url);
    setExpDate(ex.incurred_date ?? '');
    setError(null);
  }

  async function handleSaveExpense(e: FormEvent) {
    e.preventDefault();
    const trimmedQty = expQty.trim();
    const quantity = /^\d+$/.test(trimmedQty) ? Number(trimmedQty) : NaN;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) {
      setError('Quantity must be a whole number between 1 and 100,000.');
      return;
    }
    const amountCents = parseCurrencyToCents(expAmount);
    if (!expTitle.trim() || amountCents == null) {
      setError('Expense title and a valid amount are required.');
      return;
    }
    setError(null);
    try {
      if (editingExpense) {
        await updateProjectExpense(editingExpense.id, {
          title: expTitle.trim(),
          expense_type: expType,
          status: expStatus,
          amount_cents: amountCents,
          quantity,
          vendor: expVendor.trim(),
          url: expUrl.trim(),
          incurred_date: expDate || null,
          notes: editingExpense.notes,
        });
        resetExpenseForm();
      } else {
        await createProjectExpense(projectId, {
          title: expTitle.trim(),
          expense_type: expType,
          status: expStatus,
          amount_cents: amountCents,
          quantity,
          vendor: expVendor.trim(),
          url: expUrl.trim(),
          incurred_date: expDate || null,
          notes: '',
        });
        setExpTitle('');
        setExpQty('1');
        setExpAmount('');
        setExpVendor('');
        setExpUrl('');
      }
      await loadDetail();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : editingExpense
            ? 'Failed to update expense.'
            : 'Failed to add expense.'
      );
    }
  }

  async function handleDeleteExpense(expenseId: string) {
    try {
      await deleteProjectExpense(expenseId);
      if (editingExpense?.id === expenseId) {
        resetExpenseForm();
      }
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete expense.');
    }
  }

  async function handleUploadPhoto(file: File) {
    setUploading(true);
    setError(null);
    try {
      await uploadProjectPhoto(projectId, file, photoStage, photoCaption.trim(), todayIsoDate());
      setPhotoCaption('');
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload photo.');
    } finally {
      setUploading(false);
    }
  }

  async function handleDeletePhoto(photoId: string) {
    try {
      await deleteProjectPhoto(photoId);
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete photo.');
    }
  }

  const filteredPhotos = useMemo(() => {
    if (!detail) return [];
    if (!photoFilter) return detail.photos;
    return detail.photos.filter((p) => p.stage === photoFilter);
  }, [detail, photoFilter]);

  if (loading && !detail) {
    return <p className="py-10 text-center text-xs text-slate-500">Loading project...</p>;
  }

  if (!detail) {
    return (
      <div className="space-y-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Projects
        </button>
        <p className="text-sm text-red-500">{error ?? 'Project not found.'}</p>
      </div>
    );
  }

  const { project, tasks, expenses, photos } = detail;
  const pct =
    project.task_count > 0
      ? Math.round((project.completed_task_count / project.task_count) * 100)
      : 0;
  const remainingCents =
    project.budget_cents != null ? project.budget_cents - project.spent_cents : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Projects
        </button>
        {!readOnly && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowEditor(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <Edit2 className="h-3.5 w-3.5" />
              Edit Project
            </button>
            <button
              type="button"
              onClick={handleDeleteProject}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-500/20 dark:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">{project.title}</h1>
              <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                {PROJECT_STATUS_LABELS[project.status]}
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {PROJECT_CATEGORY_LABELS[project.category]}
              </span>
              {project.permit_status !== 'none' && (
                <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                  Permit: {PERMIT_STATUS_LABELS[project.permit_status]}
                  {project.permit_number ? ` #${project.permit_number}` : ''}
                </span>
              )}
            </div>
            {project.description && (
              <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
                {project.description}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {project.floor_id && (
              <button
                type="button"
                onClick={() => onOpenFloor?.(project.floor_id!, project.room_id)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <Layers className="h-3.5 w-3.5 text-emerald-500" />
                {project.room_name ?? project.floor_name ?? 'Floor'}
              </button>
            )}
            {project.panel_upgrade_id && (
              <button
                type="button"
                onClick={() => onOpenUpgrades?.()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <ArrowLeftRight className="h-3.5 w-3.5 text-amber-500" />
                {project.panel_upgrade_name ?? 'Panel Upgrade'}
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
          <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950/60">
            <div className="text-[11px] text-slate-500">Task Progress</div>
            <div className="mt-0.5 text-base font-semibold">
              {project.completed_task_count}/{project.task_count} ({pct}%)
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950/60">
            <div className="text-[11px] text-slate-500">Budget</div>
            <div className="mt-0.5 text-base font-semibold">
              {formatCurrencyCents(project.budget_cents)}
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950/60">
            <div className="text-[11px] text-slate-500">Spent (Ordered/Purchased)</div>
            <div className="mt-0.5 text-base font-semibold">
              {formatCurrencyCents(project.spent_cents)}
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950/60">
            <div className="text-[11px] text-slate-500">Remaining</div>
            <div
              className={`mt-0.5 text-base font-semibold ${
                remainingCents != null && remainingCents < 0 ? 'text-red-500' : ''
              }`}
            >
              {formatCurrencyCents(remainingCents)}
            </div>
          </div>
        </div>

        {(project.contractor_name || project.target_start_date || project.target_end_date) && (
          <div className="mt-3 flex flex-wrap gap-4 text-[11px] text-slate-500 dark:text-slate-400">
            {project.contractor_name && (
              <span>
                Contractor: <strong className="text-slate-700 dark:text-slate-200">{project.contractor_name}</strong>
                {project.contractor_contact ? ` (${project.contractor_contact})` : ''}
              </span>
            )}
            {(project.target_start_date || project.target_end_date) && (
              <span>
                Target Dates: {project.target_start_date ?? '—'} → {project.target_end_date ?? '—'}
              </span>
            )}
          </div>
        )}

        {project.notes.trim() && (
          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs whitespace-pre-wrap text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
            {project.notes}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      <div className="flex gap-1 border-b border-slate-200 dark:border-slate-800">
        {(
          [
            ['tasks', `Tasks (${tasks.length})`, CheckSquare],
            ['expenses', `Budget & Expenses (${expenses.length})`, DollarSign],
            ['photos', `Photos (${photos.length})`, Camera],
          ] as [DetailTab, string, typeof CheckSquare][]
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition ${
              tab === key
                ? 'border-amber-500 text-amber-700 dark:text-amber-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {tab === 'tasks' && (
        <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          {!readOnly && (
          <form onSubmit={handleAddTask} className="flex flex-wrap gap-2 text-xs">
            <input
              type="text"
              value={newTaskPhase}
              onChange={(e) => setNewTaskPhase(e.target.value)}
              placeholder="Phase (e.g. Demo)"
              className="w-36 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="text"
              required
              value={newTaskTitle}
              onChange={(e) => setNewTaskTitle(e.target.value)}
              placeholder="Add task or milestone..."
              className="min-w-[200px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="date"
              value={newTaskDue}
              onChange={(e) => setNewTaskDue(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </form>
          )}

          {tasks.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">No tasks yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {tasks.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-3 py-2 text-xs">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => handleToggleTask(t)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
                  >
                    {t.is_completed ? (
                      <CheckSquare className="h-4 w-4 shrink-0 text-emerald-500" />
                    ) : (
                      <Square className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <span className={t.is_completed ? 'line-through text-slate-400' : 'font-medium'}>
                      {t.title}
                    </span>
                    {t.phase && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                        {t.phase}
                      </span>
                    )}
                    {t.due_date && (
                      <span className="text-[11px] text-slate-400">{t.due_date}</span>
                    )}
                  </button>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => handleDeleteTask(t.id)}
                      className="rounded p-1 text-slate-400 hover:bg-red-500/10 hover:text-red-500"
                      title="Delete task"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'expenses' && (
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap gap-4 text-xs">
            <span>
              Spent: <strong>{formatCurrencyCents(project.spent_cents)}</strong>
            </span>
            <span>
              Planned: <strong>{formatCurrencyCents(project.planned_cents)}</strong>
            </span>
            <span>
              Quoted: <strong>{formatCurrencyCents(project.quoted_cents)}</strong>
            </span>
          </div>

          {!readOnly && (
          <form onSubmit={handleSaveExpense} className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-12">
            <input
              type="text"
              required
              value={expTitle}
              onChange={(e) => setExpTitle(e.target.value)}
              placeholder="Item / description"
              className="col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 sm:col-span-3 dark:border-slate-700 dark:bg-slate-950"
            />
            <select
              value={expType}
              onChange={(e) => setExpType(e.target.value as ExpenseType)}
              className="col-span-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 outline-none focus:border-amber-500 sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="materials">Materials</option>
              <option value="labor">Labor</option>
              <option value="permit">Permit</option>
              <option value="tool">Tool</option>
              <option value="quote">Quote</option>
              <option value="other">Other</option>
            </select>
            <select
              value={expStatus}
              onChange={(e) => setExpStatus(e.target.value as ExpenseStatus)}
              className="col-span-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 outline-none focus:border-amber-500 sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="purchased">Purchased</option>
              <option value="ordered">Ordered</option>
              <option value="planned">Planned</option>
              <option value="quoted">Quoted</option>
            </select>
            <input
              type="number"
              min={1}
              max={100000}
              step={1}
              required
              value={expQty}
              onChange={(e) => setExpQty(e.target.value)}
              placeholder="Qty"
              aria-label="Quantity"
              className="col-span-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 sm:col-span-1 dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="text"
              required
              inputMode="decimal"
              value={expAmount}
              onChange={(e) => setExpAmount(e.target.value)}
              placeholder="Unit price ($)"
              className="col-span-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
            />
            {editingExpense ? (
              <div className="col-span-2 flex gap-1.5 sm:col-span-2">
                <button
                  type="submit"
                  className="inline-flex flex-1 items-center justify-center rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-amber-400"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={resetExpenseForm}
                  title="Cancel editing"
                  className="inline-flex items-center justify-center rounded-lg border border-slate-300 px-2 py-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="submit"
                className="col-span-2 inline-flex items-center justify-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 sm:col-span-2"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            )}
            <input
              type="text"
              value={expVendor}
              onChange={(e) => setExpVendor(e.target.value)}
              placeholder="Vendor (optional)"
              className="col-span-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 sm:col-span-4 dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="date"
              value={expDate}
              onChange={(e) => setExpDate(e.target.value)}
              className="col-span-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 sm:col-span-4 dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="url"
              value={expUrl}
              onChange={(e) => setExpUrl(e.target.value)}
              placeholder="Link / URL (optional, https://...)"
              className="col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 sm:col-span-4 dark:border-slate-700 dark:bg-slate-950"
            />
          </form>
          )}

          {expenses.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">No expenses or quotes recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Item</th>
                    <th className="py-2 pr-3 font-medium">Type</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Vendor</th>
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 text-right font-medium">Qty</th>
                    <th className="py-2 pr-3 text-right font-medium">Unit</th>
                    <th className="py-2 pr-3 text-right font-medium">Total</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {expenses.map((ex) => {
                    const safeUrl = ex.url ? safeHttpUrl(ex.url) : null;
                    return (
                      <tr
                        key={ex.id}
                        className={editingExpense?.id === ex.id ? 'bg-amber-500/5' : undefined}
                      >
                        <td className="py-2 pr-3 font-medium">
                          {safeUrl ? (
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={safeUrl}
                              className="inline-flex items-center gap-1 text-sky-600 hover:underline dark:text-sky-400"
                            >
                              <span>{ex.title}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          ) : (
                            ex.title
                          )}
                        </td>
                        <td className="py-2 pr-3 capitalize text-slate-500">{ex.expense_type}</td>
                        <td className="py-2 pr-3 capitalize text-slate-500">{ex.status}</td>
                        <td className="py-2 pr-3 text-slate-500">{ex.vendor || '—'}</td>
                        <td className="py-2 pr-3 text-slate-500">{ex.incurred_date || '—'}</td>
                        <td className="py-2 pr-3 text-right font-mono text-slate-500">
                          {ex.quantity}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono text-slate-500">
                          {formatCurrencyCents(ex.amount_cents)}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono font-medium">
                          {formatCurrencyCents(ex.amount_cents * ex.quantity)}
                        </td>
                        <td className="py-2 text-right">
                          {!readOnly && (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleStartEditExpense(ex)}
                                className="rounded p-1 text-slate-400 hover:bg-amber-500/10 hover:text-amber-500"
                                title="Edit expense"
                              >
                                <Edit2 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteExpense(ex.id)}
                                className="rounded p-1 text-slate-400 hover:bg-red-500/10 hover:text-red-500"
                                title="Delete expense"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'photos' && (
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          {!readOnly && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={photoStage}
              onChange={(e) => setPhotoStage(e.target.value as PhotoStage)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {PHOTO_STAGES.map((s) => (
                <option key={s} value={s}>
                  {PHOTO_STAGE_LABELS[s]}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={photoCaption}
              onChange={(e) => setPhotoCaption(e.target.value)}
              placeholder="Caption (e.g. East wall plumbing before drywall)"
              className="min-w-[200px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-amber-400">
              <Upload className="h-3.5 w-3.5" />
              {uploading ? 'Uploading...' : 'Upload Photo'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                disabled={uploading}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void handleUploadPhoto(file);
                }}
              />
            </label>
          </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setPhotoFilter('')}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                photoFilter === ''
                  ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
              }`}
            >
              All ({photos.length})
            </button>
            {PHOTO_STAGES.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setPhotoFilter(s)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  photoFilter === s
                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {PHOTO_STAGE_LABELS[s]}
              </button>
            ))}
          </div>

          {filteredPhotos.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              No photos yet. Save before/during/in-wall photos so you know what is behind the walls.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
              {filteredPhotos.map((ph) => (
                <div
                  key={ph.id}
                  className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <a
                    href={`/api/uploads/${encodeURIComponent(ph.file_path)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="block aspect-video overflow-hidden bg-slate-200 dark:bg-slate-800"
                  >
                    <img
                      src={`/api/uploads/${encodeURIComponent(ph.file_path)}`}
                      alt={ph.caption || PHOTO_STAGE_LABELS[ph.stage]}
                      className="h-full w-full object-cover"
                    />
                  </a>
                  <div className="flex items-start justify-between gap-2 p-2.5 text-xs">
                    <div className="min-w-0">
                      <span className="inline-block rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        {PHOTO_STAGE_LABELS[ph.stage]}
                      </span>
                      {ph.caption && <p className="mt-1 truncate font-medium">{ph.caption}</p>}
                      {ph.taken_at && (
                        <p className="text-[10px] text-slate-500">{ph.taken_at}</p>
                      )}
                    </div>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => handleDeletePhoto(ph.id)}
                        className="shrink-0 rounded p-1 text-slate-400 hover:bg-red-500/10 hover:text-red-500"
                        title="Delete photo"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {showEditor && (
        <ProjectEditorModal
          project={project}
          onSaved={() => {
            setShowEditor(false);
            void loadDetail();
          }}
          onClose={() => setShowEditor(false)}
        />
      )}
    </div>
  );
}
