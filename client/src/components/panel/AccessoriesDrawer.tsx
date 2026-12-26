import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, HelpCircle, Plus, ShieldAlert, Trash2, Wrench } from 'lucide-react';
import { createAccessory, deleteAccessory, updateAccessory } from '../../api/panels';
import { ApiError } from '../../api/client';
import {
  ACCESSORY_TYPE_LABELS,
  AccessoryType,
  HealthStatus,
  PanelAccessory,
  PanelDetail,
  UpsertAccessoryInput,
} from '../../types/panel';
import { formatSlotSummary } from '../../utils/panelGeometry';

interface AccessoriesDrawerProps {
  panel: PanelDetail;
  onChanged: () => void;
  readOnly?: boolean;
  highlightedAccessoryId?: string | null;
}

export function AccessoriesDrawer({
  panel,
  onChanged,
  readOnly = false,
  highlightedAccessoryId = null,
}: AccessoriesDrawerProps) {
  const formId = useId();
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const [editing, setEditing] = useState<PanelAccessory | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [accessoryType, setAccessoryType] = useState<AccessoryType>('surge_protector');
  const [name, setName] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [modelNumber, setModelNumber] = useState('');
  const [breakerId, setBreakerId] = useState('');
  const [installDate, setInstallDate] = useState('');
  const [healthStatus, setHealthStatus] = useState<HealthStatus>('ok');
  const [lastInspectedDate, setLastInspectedDate] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setShowForm(false);
    setEditing(null);
    setConfirmDelete(false);
    setError(null);
  }, [panel.id]);

  useEffect(() => {
    if (readOnly) {
      setShowForm(false);
      setEditing(null);
      setConfirmDelete(false);
      setError(null);
    }
  }, [readOnly]);

  useEffect(() => {
    if (!highlightedAccessoryId) return;
    const el = itemRefs.current.get(highlightedAccessoryId);
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [highlightedAccessoryId, panel.id]);

  function openNew() {
    setEditing(null);
    setConfirmDelete(false);
    setAccessoryType('surge_protector');
    setName('');
    setManufacturer('');
    setModelNumber('');
    setBreakerId('');
    setInstallDate('');
    setHealthStatus('ok');
    setLastInspectedDate('');
    setNotes('');
    setError(null);
    setShowForm(true);
  }

  function openEdit(acc: PanelAccessory) {
    setEditing(acc);
    setConfirmDelete(false);
    setAccessoryType(acc.accessory_type);
    setName(acc.name);
    setManufacturer(acc.manufacturer);
    setModelNumber(acc.model_number);
    setBreakerId(acc.breaker_id ?? '');
    setInstallDate(acc.install_date ?? '');
    setHealthStatus(acc.health_status);
    setLastInspectedDate(acc.last_inspected_date ?? '');
    setNotes(acc.notes);
    setError(null);
    setShowForm(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (readOnly) return;
    setError(null);
    setSaving(true);

    const payload: UpsertAccessoryInput = {
      breaker_id: breakerId || null,
      accessory_type: accessoryType,
      name: name.trim(),
      manufacturer: manufacturer.trim(),
      model_number: modelNumber.trim(),
      install_date: installDate || null,
      health_status: healthStatus,
      last_inspected_date: lastInspectedDate || null,
      notes,
    };

    try {
      if (editing) {
        await updateAccessory(editing.id, payload);
      } else {
        await createAccessory(panel.id, payload);
      }
      setShowForm(false);
      setConfirmDelete(false);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save accessory.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    if (readOnly) return;
    setSaving(true);
    try {
      await deleteAccessory(id);
      setShowForm(false);
      setConfirmDelete(false);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete accessory.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Wrench className="h-4 w-4 text-amber-500" />
          <h3 className="text-sm font-semibold">
            Panel Gear &amp; External Accessories ({panel.accessories.length})
          </h3>
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Equipment
          </button>
        )}
      </div>

      {panel.accessories.length === 0 && (!showForm || readOnly) ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Track whole-house surge protectors (SPD), Emporia/Sense energy monitors, transfer switches, generator interlocks, and doorbell transformers wired to this enclosure.
        </p>
      ) : (
        <div className="space-y-2">
          {panel.accessories.map((acc) => {
            const isHighlighted = acc.id === highlightedAccessoryId;
            return (
            <div
              key={acc.id}
              ref={(el) => {
                if (el) itemRefs.current.set(acc.id, el);
                else itemRefs.current.delete(acc.id);
              }}
              onClick={readOnly ? undefined : () => openEdit(acc)}
              className={`flex items-start justify-between gap-3 rounded-xl border bg-slate-50 p-3 dark:bg-slate-950/60 ${
                isHighlighted
                  ? 'border-amber-400 ring-2 ring-amber-400'
                  : 'border-slate-200 dark:border-slate-800'
              } ${
                readOnly ? '' : 'cursor-pointer transition hover:border-amber-500/60'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold">{acc.name}</span>
                  <span className="rounded-sm bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    {ACCESSORY_TYPE_LABELS[acc.accessory_type]}
                  </span>
                  {acc.health_status === 'ok' && (
                    <span className="inline-flex items-center gap-0.5 rounded-sm bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" /> OK
                    </span>
                  )}
                  {acc.health_status === 'replace' && (
                    <span className="inline-flex items-center gap-0.5 rounded-sm bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-500">
                      <ShieldAlert className="h-3 w-3" /> Replace / Fault
                    </span>
                  )}
                  {acc.health_status === 'unknown' && (
                    <span className="inline-flex items-center gap-0.5 rounded-sm bg-slate-500/15 px-1.5 py-0.5 text-[10px] text-slate-500">
                      <HelpCircle className="h-3 w-3" /> Unchecked
                    </span>
                  )}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  {[
                    acc.manufacturer,
                    acc.model_number,
                    acc.breaker_label ? `Fed by: ${acc.breaker_label}` : null,
                    acc.last_inspected_date
                      ? `Inspected: ${acc.last_inspected_date}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
            </div>
            );
          })}
        </div>
      )}

      {showForm && !readOnly && (
        <form
          onSubmit={handleSubmit}
          className="mt-4 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-700 dark:bg-slate-950/70"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">
              {editing ? `Edit: ${editing.name}` : 'New Panel Accessory'}
            </span>
            {editing && !confirmDelete && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                disabled={saving}
                className="inline-flex items-center gap-1 text-xs text-red-500 hover:underline"
              >
                <Trash2 className="h-3 w-3" /> Delete
              </button>
            )}
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <div>
              <label htmlFor={`${formId}-type`} className="mb-1 block text-[11px] font-medium">Type</label>
              <select
                id={`${formId}-type`}
                value={accessoryType}
                onChange={(e) => setAccessoryType(e.target.value as AccessoryType)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                {(Object.keys(ACCESSORY_TYPE_LABELS) as AccessoryType[]).map((t) => (
                  <option key={t} value={t}>
                    {ACCESSORY_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${formId}-name`} className="mb-1 block text-[11px] font-medium">Name</label>
              <input
                id={`${formId}-name`}
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Eaton CHSPT2ULTRA SPD"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-3">
            <div>
              <label htmlFor={`${formId}-manufacturer`} className="mb-1 block text-[11px] font-medium">Manufacturer</label>
              <input
                id={`${formId}-manufacturer`}
                type="text"
                value={manufacturer}
                onChange={(e) => setManufacturer(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor={`${formId}-model`} className="mb-1 block text-[11px] font-medium">Model #</label>
              <input
                id={`${formId}-model`}
                type="text"
                value={modelNumber}
                onChange={(e) => setModelNumber(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor={`${formId}-breaker`} className="mb-1 block text-[11px] font-medium">Fed by Breaker</label>
              <select
                id={`${formId}-breaker`}
                value={breakerId}
                onChange={(e) => setBreakerId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Direct / Service Side / None</option>
                {panel.breakers.map((b) => (
                  <option key={b.id} value={b.id}>
                    #{formatSlotSummary(b.slots)} · {b.label || 'Unnamed'} (
                    {b.amperage ?? '—'}A)
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-3">
            <div>
              <label htmlFor={`${formId}-health`} className="mb-1 block text-[11px] font-medium">
                Health / SPD LED Status
              </label>
              <select
                id={`${formId}-health`}
                value={healthStatus}
                onChange={(e) => setHealthStatus(e.target.value as HealthStatus)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="ok">OK (Protected)</option>
                <option value="replace">Replace / Fault LED</option>
                <option value="unknown">Unknown</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${formId}-install-date`} className="mb-1 block text-[11px] font-medium">Install Date</label>
              <input
                id={`${formId}-install-date`}
                type="date"
                value={installDate}
                onChange={(e) => setInstallDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor={`${formId}-inspected-date`} className="mb-1 block text-[11px] font-medium">Last Inspected</label>
              <input
                id={`${formId}-inspected-date`}
                type="date"
                value={lastInspectedDate}
                onChange={(e) => setLastInspectedDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>

          <div>
            <label htmlFor={`${formId}-notes`} className="mb-1 block text-[11px] font-medium">Notes</label>
            <textarea
              id={`${formId}-notes`}
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-500">
              {error}
            </div>
          )}

          {confirmDelete && editing && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-300">
              <p className="mb-2">
                Delete accessory <strong>{editing.name}</strong>? This cannot be undone.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => handleDelete(editing.id)}
                  disabled={saving}
                  className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                >
                  {saving ? 'Deleting...' : 'Delete Accessory'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  disabled={saving}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  Keep Accessory
                </button>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setConfirmDelete(false);
              }}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              {saving ? 'Saving...' : 'Save Equipment'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
