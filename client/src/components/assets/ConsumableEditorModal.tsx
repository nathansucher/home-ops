import { FormEvent, useEffect, useId, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { listAssets } from '../../api/assets';
import {
  createConsumable,
  deleteConsumable,
  updateConsumable,
} from '../../api/consumables';
import { ApiError } from '../../api/client';
import { listFloors, getFloor } from '../../api/floors';
import { listMaintenanceTasks } from '../../api/maintenance';
import { Asset } from '../../types/asset';
import {
  CONSUMABLE_CATEGORY_LABELS,
  Consumable,
  ConsumableCategory,
} from '../../types/consumable';
import { Room } from '../../types/floor';
import { MaintenanceTask } from '../../types/maintenance';
import { Modal } from '../ui/Modal';

interface ConsumableEditorModalProps {
  item: Consumable | null;
  onSaved: (item: Consumable) => void;
  onDeleted: (id: string) => void;
  onClose: () => void;
}

const CATEGORIES = Object.keys(CONSUMABLE_CATEGORY_LABELS) as ConsumableCategory[];

export function ConsumableEditorModal({
  item,
  onSaved,
  onDeleted,
  onClose,
}: ConsumableEditorModalProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [name, setName] = useState(item?.name ?? '');
  const [category, setCategory] = useState<ConsumableCategory>(item?.category ?? 'hvac_filter');
  const [partSpec, setPartSpec] = useState(item?.part_spec ?? '');
  const [brand, setBrand] = useState(item?.brand ?? '');
  const [quantity, setQuantity] = useState(String(item?.quantity_on_hand ?? 0));
  const [threshold, setThreshold] = useState(String(item?.reorder_threshold ?? 1));
  const [unitCost, setUnitCost] = useState(
    item?.unit_cost_cents != null ? (item.unit_cost_cents / 100).toFixed(2) : ''
  );
  const [purchaseUrl, setPurchaseUrl] = useState(item?.purchase_url ?? '');
  const [assetId, setAssetId] = useState(item?.asset_id ?? '');
  const [taskId, setTaskId] = useState(item?.maintenance_task_id ?? '');
  const [roomId, setRoomId] = useState(item?.room_id ?? '');
  const [notes, setNotes] = useState(item?.notes ?? '');

  const [assets, setAssets] = useState<Asset[]>([]);
  const [tasks, setTasks] = useState<MaintenanceTask[]>([]);
  const [rooms, setRooms] = useState<{ id: string; label: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      listAssets().catch(() => [] as Asset[]),
      listMaintenanceTasks().catch(() => [] as MaintenanceTask[]),
      listFloors()
        .then(async (floors) => {
          const out: { id: string; label: string }[] = [];
          for (const fl of floors) {
            const detail = await getFloor(fl.id).catch(() => null);
            if (!detail) continue;
            detail.rooms.forEach((r: Room) => out.push({ id: r.id, label: `${fl.name} · ${r.name}` }));
          }
          return out;
        })
        .catch(() => [] as { id: string; label: string }[]),
    ]).then(([a, t, r]) => {
      if (!cancelled) {
        setAssets(a);
        setTasks(t);
        setRooms(r);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const qtyNum = Number.parseInt(quantity, 10);
    const threshNum = Number.parseInt(threshold, 10);
    if (!Number.isFinite(qtyNum) || qtyNum < 0) {
      setError('Quantity must be a non-negative integer.');
      return;
    }
    if (!Number.isFinite(threshNum) || threshNum < 0) {
      setError('Reorder threshold must be a non-negative integer.');
      return;
    }
    let costCents: number | null = null;
    if (unitCost.trim() !== '') {
      const parsed = Number.parseFloat(unitCost);
      if (!Number.isFinite(parsed) || parsed < 0) {
        setError('Unit cost must be a valid non-negative dollar amount.');
        return;
      }
      costCents = Math.round(parsed * 100);
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        category,
        part_spec: partSpec.trim(),
        brand: brand.trim(),
        quantity_on_hand: qtyNum,
        reorder_threshold: threshNum,
        unit_cost_cents: costCents,
        purchase_url: purchaseUrl.trim(),
        asset_id: assetId || null,
        maintenance_task_id: taskId || null,
        room_id: roomId || null,
        notes: notes.trim(),
      };
      const saved = item
        ? await updateConsumable(item.id, payload)
        : await createConsumable(payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save item.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!item || !window.confirm(`Delete "${item.name}"?`)) return;
    setSaving(true);
    try {
      await deleteConsumable(item.id);
      onDeleted(item.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete item.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={onClose} preventClose={saving} maxWidthClass="max-w-lg">
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-base font-semibold">
          {item ? 'Edit Consumable / Part' : 'Add Consumable / Part'}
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

      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-name`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              Name *
            </label>
            <input
              id={`${baseId}-name`}
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Furnace Air Filter"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-category`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              Category
            </label>
            <select
              id={`${baseId}-category`}
              value={category}
              onChange={(e) => setCategory(e.target.value as ConsumableCategory)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CONSUMABLE_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-spec`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              Size / Part Spec
            </label>
            <input
              id={`${baseId}-spec`}
              type="text"
              value={partSpec}
              onChange={(e) => setPartSpec(e.target.value)}
              placeholder="e.g. 16x25x4 MERV 11, A19 2700K, CR2032"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-brand`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              Brand
            </label>
            <input
              id={`${baseId}-brand`}
              type="text"
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label htmlFor={`${baseId}-qty`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              On Hand
            </label>
            <input
              id={`${baseId}-qty`}
              type="number"
              min={0}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-threshold`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              Reorder At
            </label>
            <input
              id={`${baseId}-threshold`}
              type="number"
              min={0}
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-cost`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              Unit Cost ($)
            </label>
            <input
              id={`${baseId}-cost`}
              type="number"
              min={0}
              step="0.01"
              value={unitCost}
              onChange={(e) => setUnitCost(e.target.value)}
              placeholder="0.00"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div>
          <label htmlFor={`${baseId}-url`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
            Purchase URL
          </label>
          <input
            id={`${baseId}-url`}
            type="url"
            value={purchaseUrl}
            onChange={(e) => setPurchaseUrl(e.target.value)}
            placeholder="https://..."
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor={`${baseId}-asset`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              Linked Asset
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
          <div>
            <label htmlFor={`${baseId}-task`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              Maintenance Task
            </label>
            <select
              id={`${baseId}-task`}
              value={taskId}
              onChange={(e) => setTaskId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-room`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
              Storage Room
            </label>
            <select
              id={`${baseId}-room`}
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">None</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor={`${baseId}-notes`} className="mb-1 block font-medium text-slate-600 dark:text-slate-300">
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

        <div className="flex items-center justify-between pt-2">
          <div>
            {item && (
              <button
                type="button"
                disabled={saving}
                onClick={handleDelete}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-red-600 hover:bg-red-500/10 dark:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            )}
          </div>
          <div className="flex gap-2">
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
              {saving ? 'Saving...' : item ? 'Save Changes' : 'Add Item'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
