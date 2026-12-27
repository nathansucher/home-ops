import { FormEvent, useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import { listAssets } from '../../api/assets';
import { getFloor, listFloors } from '../../api/floors';
import { listPanels } from '../../api/panels';
import { createMaintenanceTask, updateMaintenanceTask } from '../../api/maintenance';
import { ApiError } from '../../api/client';
import { Asset } from '../../types/asset';
import { Fixture, FloorSummary, Room } from '../../types/floor';
import { PanelSummary } from '../../types/panel';
import {
  AnchorMode,
  IntervalUnit,
  MAINTENANCE_CATEGORY_LABELS,
  MaintenanceCategory,
  MaintenanceStatus,
  MaintenanceTask,
  ScheduleType,
  TaskPriority,
  UpsertMaintenanceTaskPayload,
} from '../../types/maintenance';
import { parseCurrencyToCents, todayIsoDate } from '../../utils/format';
import { Modal } from '../ui/Modal';

interface MaintenanceTaskModalProps {
  task: MaintenanceTask | null;
  onSaved: (task: MaintenanceTask) => void;
  onClose: () => void;
}

const CATEGORIES = Object.keys(MAINTENANCE_CATEGORY_LABELS) as MaintenanceCategory[];

export function MaintenanceTaskModal({ task, onSaved, onClose }: MaintenanceTaskModalProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [category, setCategory] = useState<MaintenanceCategory>(task?.category ?? 'general');
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? 'normal');
  const [status, setStatus] = useState<MaintenanceStatus>(task?.status ?? 'active');
  const [scheduleType, setScheduleType] = useState<ScheduleType>(task?.schedule_type ?? 'interval');
  const [intervalValue, setIntervalValue] = useState(String(task?.interval_value ?? 90));
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>(task?.interval_unit ?? 'days');
  const [anchorMode, setAnchorMode] = useState<AnchorMode>(task?.anchor_mode ?? 'completion');
  const [nextDueDate, setNextDueDate] = useState(
    task ? (task.next_due_date ?? '') : todayIsoDate()
  );
  const [estimatedMinutes, setEstimatedMinutes] = useState(
    task?.estimated_minutes != null ? String(task.estimated_minutes) : ''
  );
  const [estimatedCost, setEstimatedCost] = useState(
    task?.estimated_cost_cents != null ? (task.estimated_cost_cents / 100).toFixed(2) : ''
  );
  const [consumablesNotes, setConsumablesNotes] = useState(task?.consumables_notes ?? '');
  const [floorId, setFloorId] = useState(task?.floor_id ?? '');
  const [roomId, setRoomId] = useState(task?.room_id ?? '');
  const [fixtureId, setFixtureId] = useState(task?.fixture_id ?? '');
  const [panelId, setPanelId] = useState(task?.panel_id ?? '');
  const [assetId, setAssetId] = useState(task?.asset_id ?? '');

  const [floors, setFloors] = useState<FloorSummary[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [panels, setPanels] = useState<PanelSummary[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([listFloors(), listPanels(), listAssets()])
      .then(([fl, pn, as]) => {
        setFloors(fl);
        setPanels(pn.filter((p) => p.status === 'active'));
        setAssets(as);
      })
      .catch(() => {
        // Optional links stay empty if lookup fails.
      });
  }, []);

  useEffect(() => {
    if (!floorId) {
      setRooms([]);
      setFixtures([]);
      return;
    }
    let cancelled = false;
    getFloor(floorId)
      .then((detail) => {
        if (!cancelled) {
          setRooms(detail.rooms);
          setFixtures(detail.fixtures);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRooms([]);
          setFixtures([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [floorId]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError('Task title is required.');
      return;
    }
    setSaving(true);
    setError(null);

    const parsedInterval = Number(intervalValue);
    if (scheduleType !== 'one_time' && (!Number.isInteger(parsedInterval) || parsedInterval < 1)) {
      setError('Interval must be a positive whole number.');
      setSaving(false);
      return;
    }

    const estMins = estimatedMinutes.trim() ? Number(estimatedMinutes) : null;
    if (estMins !== null && (!Number.isInteger(estMins) || estMins < 0)) {
      setError('Estimated minutes must be a non-negative integer.');
      setSaving(false);
      return;
    }

    const costCents = parseCurrencyToCents(estimatedCost);
    if (estimatedCost.trim() !== '' && costCents === null) {
      setError('Estimated cost must be a valid non-negative dollar amount.');
      setSaving(false);
      return;
    }

    const payload: UpsertMaintenanceTaskPayload = {
      title: title.trim(),
      description: description.trim(),
      category,
      priority,
      status,
      schedule_type: scheduleType,
      interval_value: scheduleType === 'one_time' ? null : parsedInterval,
      interval_unit: scheduleType === 'one_time' ? null : intervalUnit,
      anchor_mode: anchorMode,
      next_due_date: nextDueDate.trim() || null,
      estimated_minutes: estMins,
      estimated_cost_cents: costCents,
      consumables_notes: consumablesNotes.trim(),
      floor_id: floorId || null,
      room_id: roomId || null,
      fixture_id: fixtureId || null,
      panel_id: panelId || null,
      asset_id: assetId || null,
    };

    try {
      const saved = task
        ? await updateMaintenanceTask(task.id, payload)
        : await createMaintenanceTask(payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save maintenance task.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={onClose} preventClose={saving} maxWidthClass="max-w-2xl">
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-base font-semibold">
          {task ? 'Edit Maintenance Task' : 'New Maintenance Task'}
        </h2>
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          aria-label="Close"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        <div>
          <label htmlFor={`${baseId}-title-input`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Title *
          </label>
          <input
            id={`${baseId}-title-input`}
            type="text"
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Replace HVAC Air Filter"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor={`${baseId}-category`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Category
            </label>
            <select
              id={`${baseId}-category`}
              value={category}
              onChange={(e) => setCategory(e.target.value as MaintenanceCategory)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {MAINTENANCE_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-priority`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Priority
            </label>
            <select
              id={`${baseId}-priority`}
              value={priority}
              onChange={(e) => setPriority(e.target.value as TaskPriority)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="low">Low</option>
              <option value="normal">Normal</option>
              <option value="high">High</option>
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-status`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Status
            </label>
            <select
              id={`${baseId}-status`}
              value={status}
              onChange={(e) => setStatus(e.target.value as MaintenanceStatus)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="active">Active</option>
              <option value="paused">Paused</option>
              <option value="archived">Archived</option>
            </select>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor={`${baseId}-schedule-type`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                Schedule Type
              </label>
              <select
                id={`${baseId}-schedule-type`}
                value={scheduleType}
                onChange={(e) => setScheduleType(e.target.value as ScheduleType)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="interval">Recurring Interval</option>
                <option value="seasonal">Seasonal</option>
                <option value="one_time">One-Time</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${baseId}-next-due`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                Next Due Date
              </label>
              <input
                id={`${baseId}-next-due`}
                type="date"
                value={nextDueDate}
                onChange={(e) => setNextDueDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            {scheduleType !== 'one_time' && (
              <div>
                <label htmlFor={`${baseId}-anchor`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                  Recurrence Anchor
                </label>
                <select
                  id={`${baseId}-anchor`}
                  value={anchorMode}
                  onChange={(e) => setAnchorMode(e.target.value as AnchorMode)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="completion">From completion date</option>
                  <option value="schedule">From scheduled due date</option>
                </select>
              </div>
            )}
          </div>

          {scheduleType !== 'one_time' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${baseId}-interval`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                  Every
                </label>
                <input
                  id={`${baseId}-interval`}
                  type="number"
                  min={1}
                  max={3650}
                  value={intervalValue}
                  onChange={(e) => setIntervalValue(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div>
                <label htmlFor={`${baseId}-unit`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                  Unit
                </label>
                <select
                  id={`${baseId}-unit`}
                  value={intervalUnit}
                  onChange={(e) => setIntervalUnit(e.target.value as IntervalUnit)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="days">Days</option>
                  <option value="weeks">Weeks</option>
                  <option value="months">Months</option>
                  <option value="years">Years</option>
                </select>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-est-mins`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Estimated Time (minutes)
            </label>
            <input
              id={`${baseId}-est-mins`}
              type="number"
              min={0}
              value={estimatedMinutes}
              onChange={(e) => setEstimatedMinutes(e.target.value)}
              placeholder="e.g. 15"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-est-cost`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Estimated Cost (USD)
            </label>
            <input
              id={`${baseId}-est-cost`}
              type="text"
              inputMode="decimal"
              value={estimatedCost}
              onChange={(e) => setEstimatedCost(e.target.value)}
              placeholder="e.g. 24.99"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div>
          <label htmlFor={`${baseId}-description`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Description / Steps
          </label>
          <textarea
            id={`${baseId}-description`}
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Instructions or checklist for completing this task..."
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div>
          <label htmlFor={`${baseId}-consumables`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Consumables / Supplies Needed
          </label>
          <input
            id={`${baseId}-consumables`}
            type="text"
            value={consumablesNotes}
            onChange={(e) => setConsumablesNotes(e.target.value)}
            placeholder="e.g. 16x25x1 MERV 11 filter"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-floor`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Linked Floor (optional)
            </label>
            <select
              id={`${baseId}-floor`}
              value={floorId}
              onChange={(e) => {
                setFloorId(e.target.value);
                setRoomId('');
                setFixtureId('');
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {floors.map((fl) => (
                <option key={fl.id} value={fl.id}>
                  {fl.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-panel`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Linked Electrical Panel (optional)
            </label>
            <select
              id={`${baseId}-panel`}
              value={panelId}
              onChange={(e) => setPanelId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {panels.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-asset`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Linked Asset / Appliance (optional)
            </label>
            <select
              id={`${baseId}-asset`}
              value={assetId}
              onChange={(e) => setAssetId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          {floorId && (
            <>
              <div>
                <label htmlFor={`${baseId}-room`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                  Linked Room (optional)
                </label>
                <select
                  id={`${baseId}-room`}
                  value={roomId}
                  onChange={(e) => {
                    const nextRoomId = e.target.value;
                    setRoomId(nextRoomId);
                    if (
                      fixtureId &&
                      nextRoomId &&
                      fixtures.find((fx) => fx.id === fixtureId)?.room_id !== nextRoomId
                    ) {
                      setFixtureId('');
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">None</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${baseId}-fixture`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                  Linked Fixture (optional)
                </label>
                <select
                  id={`${baseId}-fixture`}
                  value={fixtureId}
                  onChange={(e) => setFixtureId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">None</option>
                  {fixtures
                    .filter((fx) => !roomId || fx.room_id === roomId)
                    .map((fx) => (
                      <option key={fx.id} value={fx.id}>
                        {fx.name}
                      </option>
                    ))}
                </select>
              </div>
            </>
          )}
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-500">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg border border-slate-300 px-3.5 py-2 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-amber-500 px-4 py-2 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
          >
            {saving ? 'Saving...' : task ? 'Save Changes' : 'Create Task'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
