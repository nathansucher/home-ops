import { FormEvent, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Edit2, Plus, Trash2, X } from 'lucide-react';
import { getFloor, listFloors } from '../../api/floors';
import {
  createRoomSpec,
  deleteRoomSpec,
  listRoomSpecs,
  updateRoomSpec,
} from '../../api/assets';
import { ApiError } from '../../api/client';
import { RoomSpec, SPEC_TYPE_LABELS, SpecType } from '../../types/asset';
import { Modal } from '../ui/Modal';

interface RoomOption {
  id: string;
  label: string;
}

const SPEC_TYPES = Object.keys(SPEC_TYPE_LABELS) as SpecType[];

interface RoomSpecsViewProps {
  readOnly?: boolean;
  initialRoomId?: string | null;
}

export function RoomSpecsView({ readOnly = false, initialRoomId }: RoomSpecsViewProps) {
  const [specs, setSpecs] = useState<RoomSpec[]>([]);
  const [roomOptions, setRoomOptions] = useState<RoomOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [roomFilter, setRoomFilter] = useState(initialRoomId ?? '');
  const [typeFilter, setTypeFilter] = useState('');
  const [editing, setEditing] = useState<RoomSpec | null>(null);
  const [showModal, setShowModal] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [specItems, floors] = await Promise.all([listRoomSpecs(), listFloors()]);
      setSpecs(specItems);
      const details = await Promise.all(floors.map((fl) => getFloor(fl.id)));
      const opts: RoomOption[] = [];
      for (const d of details) {
        for (const r of d.rooms) {
          opts.push({ id: r.id, label: `${d.name} · ${r.name}` });
        }
      }
      setRoomOptions(opts);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load room specs.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    return specs.filter((s) => {
      if (roomFilter && s.room_id !== roomFilter) return false;
      if (typeFilter && s.spec_type !== typeFilter) return false;
      return true;
    });
  }, [specs, roomFilter, typeFilter]);

  async function handleDelete(spec: RoomSpec) {
    if (!window.confirm(`Delete room spec "${spec.label}"?`)) return;
    try {
      await deleteRoomSpec(spec.id);
      setSpecs((prev) => prev.filter((s) => s.id !== spec.id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete spec.');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Room Spec Sheets</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Paint colors, swatches, flooring SKUs, bulb types, and filter sizes per room.
          </p>
        </div>
        {!readOnly && (
          <button
            type="button"
            disabled={roomOptions.length === 0}
            onClick={() => {
              setEditing(null);
              setShowModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Spec
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          value={roomFilter}
          onChange={(e) => setRoomFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
        >
          <option value="">All Rooms</option>
          {roomOptions.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
        >
          <option value="">All Types</option>
          {SPEC_TYPES.map((t) => (
            <option key={t} value={t}>
              {SPEC_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      {loading ? (
        <p className="py-8 text-center text-xs text-slate-500">Loading room specs...</p>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900/60">
          <p className="text-sm font-medium">No room specs recorded</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {roomOptions.length === 0
              ? 'Create a room in Electrical → Floors first to attach specs.'
              : 'Save paint codes, tile/grout, bulb Kelvin ratings, and flooring SKUs.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((s) => (
            <div
              key={s.id}
              className="rounded-xl border border-slate-200 bg-white p-4 text-xs dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  {s.color_hex && (
                    <span
                      className="mt-0.5 h-7 w-7 shrink-0 rounded-lg border border-black/15 shadow-xs"
                      style={{ backgroundColor: s.color_hex }}
                      title={s.color_hex}
                    />
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">{s.label}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {s.floor_name} · {s.room_name} · {SPEC_TYPE_LABELS[s.spec_type]}
                    </div>
                  </div>
                </div>
                {!readOnly && (
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(s);
                        setShowModal(true);
                      }}
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                      title="Edit"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(s)}
                      className="rounded p-1 text-slate-400 hover:bg-red-500/10 hover:text-red-500"
                      title="Delete"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
              <div className="mt-2.5 space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                {(s.brand || s.color_name) && (
                  <div>
                    {[s.brand, s.color_name].filter(Boolean).join(' — ')}
                    {s.color_hex ? ` (${s.color_hex})` : ''}
                  </div>
                )}
                {s.finish_or_sku && <div>Finish / SKU: {s.finish_or_sku}</div>}
                {s.dimensions_or_qty && <div>Size / Qty: {s.dimensions_or_qty}</div>}
                {s.notes && (
                  <p className="whitespace-pre-wrap text-slate-500 dark:text-slate-400">
                    {s.notes}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {showModal && (
        <RoomSpecModal
          spec={editing}
          roomOptions={roomOptions}
          defaultRoomId={roomFilter || roomOptions[0]?.id || ''}
          onSaved={() => {
            setShowModal(false);
            setEditing(null);
            void load();
          }}
          onClose={() => {
            setShowModal(false);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function RoomSpecModal({
  spec,
  roomOptions,
  defaultRoomId,
  onSaved,
  onClose,
}: {
  spec: RoomSpec | null;
  roomOptions: RoomOption[];
  defaultRoomId: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [roomId, setRoomId] = useState(spec?.room_id ?? defaultRoomId);
  const [specType, setSpecType] = useState<SpecType>(spec?.spec_type ?? 'paint');
  const [label, setLabel] = useState(spec?.label ?? '');
  const [brand, setBrand] = useState(spec?.brand ?? '');
  const [colorName, setColorName] = useState(spec?.color_name ?? '');
  const [colorHex, setColorHex] = useState(spec?.color_hex ?? '');
  const [finishOrSku, setFinishOrSku] = useState(spec?.finish_or_sku ?? '');
  const [dimensionsOrQty, setDimensionsOrQty] = useState(spec?.dimensions_or_qty ?? '');
  const [notes, setNotes] = useState(spec?.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!roomId || !label.trim()) {
      setError('Room and label are required.');
      return;
    }
    setSaving(true);
    setError(null);
    const payload = {
      room_id: roomId,
      spec_type: specType,
      label: label.trim(),
      brand: brand.trim(),
      color_name: colorName.trim(),
      color_hex: colorHex.trim() || null,
      finish_or_sku: finishOrSku.trim(),
      dimensions_or_qty: dimensionsOrQty.trim(),
      notes: notes.trim(),
    };
    try {
      if (spec) await updateRoomSpec(spec.id, payload);
      else await createRoomSpec(payload);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save room spec.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={onClose} preventClose={saving} maxWidthClass="max-w-lg">
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-base font-semibold">
          {spec ? 'Edit Room Spec' : 'Add Room Spec'}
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
            <label htmlFor={`${baseId}-room`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Room *
            </label>
            <select
              id={`${baseId}-room`}
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {roomOptions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-type`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Type
            </label>
            <select
              id={`${baseId}-type`}
              value={specType}
              onChange={(e) => setSpecType(e.target.value as SpecType)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {SPEC_TYPES.map((t) => (
                <option key={t} value={t}>
                  {SPEC_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor={`${baseId}-label`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Label *
          </label>
          <input
            id={`${baseId}-label`}
            type="text"
            required
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. Walls, Trim, Recessed Bulbs, LVP Plank"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-brand`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Brand
            </label>
            <input
              id={`${baseId}-brand`}
              type="text"
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              placeholder="e.g. Sherwin-Williams"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-color-name`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Color Name
            </label>
            <input
              id={`${baseId}-color-name`}
              type="text"
              value={colorName}
              onChange={(e) => setColorName(e.target.value)}
              placeholder="e.g. Agreeable Gray"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor={`${baseId}-color-hex`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Color Hex
            </label>
            <input
              id={`${baseId}-color-hex`}
              type="text"
              value={colorHex}
              onChange={(e) => setColorHex(e.target.value)}
              placeholder="#d1cbc1"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-finish`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Finish / SKU
            </label>
            <input
              id={`${baseId}-finish`}
              type="text"
              value={finishOrSku}
              onChange={(e) => setFinishOrSku(e.target.value)}
              placeholder="Eggshell / SW 7029"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-size`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Size / Qty
            </label>
            <input
              id={`${baseId}-size`}
              type="text"
              value={dimensionsOrQty}
              onChange={(e) => setDimensionsOrQty(e.target.value)}
              placeholder="e.g. 2 spare boxes"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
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
            {saving ? 'Saving...' : 'Save Spec'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
