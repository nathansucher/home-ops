import { FormEvent, useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import { getFloor, listFloors } from '../../api/floors';
import { listUpgrades } from '../../api/upgrades';
import { createProject, updateProject } from '../../api/projects';
import { ApiError } from '../../api/client';
import { FloorSummary, Room } from '../../types/floor';
import { UpgradeSummary } from '../../types/upgrade';
import {
  PERMIT_STATUS_LABELS,
  PROJECT_CATEGORY_LABELS,
  PROJECT_STATUS_LABELS,
  PermitStatus,
  ProjectCategory,
  ProjectPriority,
  ProjectStatus,
  ProjectSummary,
  UpsertProjectPayload,
} from '../../types/project';
import { parseCurrencyToCents } from '../../utils/format';
import { Modal } from '../ui/Modal';

interface ProjectEditorModalProps {
  project: ProjectSummary | null;
  onSaved: (project: ProjectSummary) => void;
  onClose: () => void;
}

const CATEGORIES = Object.keys(PROJECT_CATEGORY_LABELS) as ProjectCategory[];
const STATUSES = Object.keys(PROJECT_STATUS_LABELS) as ProjectStatus[];
const PERMIT_STATUSES = Object.keys(PERMIT_STATUS_LABELS) as PermitStatus[];

export function ProjectEditorModal({
  project,
  onSaved,
  onClose,
}: ProjectEditorModalProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [title, setTitle] = useState(project?.title ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const [category, setCategory] = useState<ProjectCategory>(project?.category ?? 'remodel');
  const [status, setStatus] = useState<ProjectStatus>(project?.status ?? 'idea');
  const [priority, setPriority] = useState<ProjectPriority>(project?.priority ?? 'normal');
  const [budget, setBudget] = useState(
    project?.budget_cents != null ? (project.budget_cents / 100).toFixed(2) : ''
  );
  const [startDate, setStartDate] = useState(project?.target_start_date ?? '');
  const [endDate, setEndDate] = useState(project?.target_end_date ?? '');
  const [contractorName, setContractorName] = useState(project?.contractor_name ?? '');
  const [contractorContact, setContractorContact] = useState(project?.contractor_contact ?? '');
  const [permitNumber, setPermitNumber] = useState(project?.permit_number ?? '');
  const [permitStatus, setPermitStatus] = useState<PermitStatus>(project?.permit_status ?? 'none');
  const [floorId, setFloorId] = useState(project?.floor_id ?? '');
  const [roomId, setRoomId] = useState(project?.room_id ?? '');
  const [panelUpgradeId, setPanelUpgradeId] = useState(project?.panel_upgrade_id ?? '');
  const [notes, setNotes] = useState(project?.notes ?? '');

  const [floors, setFloors] = useState<FloorSummary[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [upgrades, setUpgrades] = useState<UpgradeSummary[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([listFloors(), listUpgrades()])
      .then(([fl, up]) => {
        setFloors(fl);
        setUpgrades(up);
      })
      .catch(() => {
        // Optional links stay empty if lookup fails.
      });
  }, []);

  useEffect(() => {
    if (!floorId) {
      setRooms([]);
      return;
    }
    let cancelled = false;
    getFloor(floorId)
      .then((detail) => {
        if (!cancelled) setRooms(detail.rooms);
      })
      .catch(() => {
        if (!cancelled) setRooms([]);
      });
    return () => {
      cancelled = true;
    };
  }, [floorId]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError('Project title is required.');
      return;
    }
    setSaving(true);
    setError(null);

    const budgetCents = parseCurrencyToCents(budget);
    if (budget.trim() !== '' && budgetCents === null) {
      setError('Budget must be a valid non-negative dollar amount.');
      setSaving(false);
      return;
    }

    const payload: UpsertProjectPayload = {
      title: title.trim(),
      description: description.trim(),
      category,
      status,
      priority,
      budget_cents: budgetCents,
      target_start_date: startDate.trim() || null,
      target_end_date: endDate.trim() || null,
      contractor_name: contractorName.trim(),
      contractor_contact: contractorContact.trim(),
      permit_number: permitNumber.trim(),
      permit_status: permitStatus,
      floor_id: floorId || null,
      room_id: roomId || null,
      panel_upgrade_id: panelUpgradeId || null,
      notes: notes.trim(),
    };

    try {
      const saved = project
        ? await updateProject(project.id, payload)
        : await createProject(payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save project.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={onClose} preventClose={saving} maxWidthClass="max-w-2xl">
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-base font-semibold">
          {project ? 'Edit Project' : 'New Home Improvement Project'}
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
            placeholder="e.g. Finish Basement Workshop"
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
              onChange={(e) => setCategory(e.target.value as ProjectCategory)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {PROJECT_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-status`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Status
            </label>
            <select
              id={`${baseId}-status`}
              value={status}
              onChange={(e) => setStatus(e.target.value as ProjectStatus)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PROJECT_STATUS_LABELS[s]}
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
              onChange={(e) => setPriority(e.target.value as ProjectPriority)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="low">Low</option>
              <option value="normal">Normal</option>
              <option value="high">High</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor={`${baseId}-budget`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Budget (USD)
            </label>
            <input
              id={`${baseId}-budget`}
              type="text"
              inputMode="decimal"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="e.g. 5000"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-start-date`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Target Start
            </label>
            <input
              id={`${baseId}-start-date`}
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-end-date`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Target End
            </label>
            <input
              id={`${baseId}-end-date`}
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div>
          <label htmlFor={`${baseId}-description`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Description / Scope
          </label>
          <textarea
            id={`${baseId}-description`}
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What you're building, changing, or replacing..."
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-contractor-name`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Contractor / Vendor Name
            </label>
            <input
              id={`${baseId}-contractor-name`}
              type="text"
              value={contractorName}
              onChange={(e) => setContractorName(e.target.value)}
              placeholder="Optional"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-contractor-contact`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Contractor Contact
            </label>
            <input
              id={`${baseId}-contractor-contact`}
              type="text"
              value={contractorContact}
              onChange={(e) => setContractorContact(e.target.value)}
              placeholder="Phone or email"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-permit-status`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Permit Status
            </label>
            <select
              id={`${baseId}-permit-status`}
              value={permitStatus}
              onChange={(e) => setPermitStatus(e.target.value as PermitStatus)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {PERMIT_STATUSES.map((ps) => (
                <option key={ps} value={ps}>
                  {PERMIT_STATUS_LABELS[ps]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-permit-number`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Permit Number
            </label>
            <input
              id={`${baseId}-permit-number`}
              type="text"
              value={permitNumber}
              onChange={(e) => setPermitNumber(e.target.value)}
              placeholder="Optional"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor={`${baseId}-floor`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Linked Floor
            </label>
            <select
              id={`${baseId}-floor`}
              value={floorId}
              onChange={(e) => {
                setFloorId(e.target.value);
                setRoomId('');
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
            <label htmlFor={`${baseId}-room`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Linked Room
            </label>
            <select
              id={`${baseId}-room`}
              value={roomId}
              disabled={!floorId}
              onChange={(e) => setRoomId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950"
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
            <label htmlFor={`${baseId}-upgrade`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Linked Panel Upgrade
            </label>
            <select
              id={`${baseId}-upgrade`}
              value={panelUpgradeId}
              onChange={(e) => setPanelUpgradeId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {upgrades.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor={`${baseId}-notes`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Notes
          </label>
          <textarea
            id={`${baseId}-notes`}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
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
            {saving ? 'Saving...' : project ? 'Save Changes' : 'Create Project'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
