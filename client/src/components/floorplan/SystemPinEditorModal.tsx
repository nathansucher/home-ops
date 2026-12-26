import { FormEvent, useEffect, useId, useState } from 'react';
import { Trash2, Upload, X } from 'lucide-react';
import { listAssets } from '../../api/assets';
import {
  createSystemPin,
  deleteSystemPin,
  deleteSystemPinPhoto,
  updateSystemPin,
  uploadSystemPinPhoto,
} from '../../api/systemPins';
import { ApiError } from '../../api/client';
import { Asset } from '../../types/asset';
import { Room } from '../../types/floor';
import {
  PIN_TYPES_BY_LAYER,
  PIN_TYPE_META,
  SYSTEM_LAYER_META,
  SystemLayer,
  SystemPin,
  SystemPinType,
} from '../../types/systemPin';
import { Modal } from '../ui/Modal';

interface SystemPinEditorModalProps {
  floorId: string;
  rooms: Room[];
  pin: SystemPin | null;
  defaultPos: { x: number; y: number };
  defaultLayer?: SystemLayer;
  onSaved: (pin: SystemPin) => void;
  onPhotoChanged?: (pin: SystemPin) => void;
  onDeleted: (pinId: string) => void;
  onClose: () => void;
}

const LAYERS: SystemLayer[] = ['plumbing', 'hvac', 'network', 'safety'];

export function SystemPinEditorModal({
  floorId,
  rooms,
  pin,
  defaultPos,
  defaultLayer = 'plumbing',
  onSaved,
  onPhotoChanged,
  onDeleted,
  onClose,
}: SystemPinEditorModalProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [layer, setLayer] = useState<SystemLayer>(pin?.system_layer ?? defaultLayer);
  const [pinType, setPinType] = useState<SystemPinType>(
    pin?.pin_type ?? PIN_TYPES_BY_LAYER[defaultLayer][0]
  );
  const [name, setName] = useState(pin?.name ?? '');
  const [roomId, setRoomId] = useState(pin?.room_id ?? '');
  const [assetId, setAssetId] = useState(pin?.asset_id ?? '');
  const [isShutoff, setIsShutoff] = useState(pin?.is_emergency_shutoff ?? false);
  const [notes, setNotes] = useState(pin?.notes ?? '');
  const [photoPath, setPhotoPath] = useState<string | null>(pin?.photo_path ?? null);

  const [assets, setAssets] = useState<Asset[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listAssets()
      .then((items) => setAssets(items))
      .catch(() => {});
  }, []);

  function handleLayerChange(nextLayer: SystemLayer) {
    setLayer(nextLayer);
    const allowed = PIN_TYPES_BY_LAYER[nextLayer];
    if (!allowed.includes(pinType)) {
      setPinType(allowed[0]);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('Pin name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    const payload = {
      room_id: roomId || null,
      asset_id: assetId || null,
      system_layer: layer,
      pin_type: pinType,
      name: name.trim(),
      x: pin ? pin.x : defaultPos.x,
      y: pin ? pin.y : defaultPos.y,
      is_emergency_shutoff: isShutoff,
      notes: notes.trim(),
    };
    try {
      const saved = pin
        ? await updateSystemPin(pin.id, payload)
        : await createSystemPin(floorId, payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save system pin.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!pin) return;
    if (!window.confirm(`Delete system pin "${pin.name}"?`)) return;
    setSaving(true);
    try {
      await deleteSystemPin(pin.id);
      onDeleted(pin.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete pin.');
    } finally {
      setSaving(false);
    }
  }

  async function handleUploadPhoto(file: File) {
    if (!pin) return;
    setUploading(true);
    setError(null);
    try {
      const updated = await uploadSystemPinPhoto(pin.id, file);
      setPhotoPath(updated.photo_path);
      onPhotoChanged?.(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload photo.');
    } finally {
      setUploading(false);
    }
  }

  async function handleDeletePhoto() {
    if (!pin) return;
    setUploading(true);
    try {
      const updated = await deleteSystemPinPhoto(pin.id);
      setPhotoPath(null);
      onPhotoChanged?.(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove photo.');
    } finally {
      setUploading(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={onClose} preventClose={saving || uploading} maxWidthClass="max-w-lg">
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-base font-semibold">
          {pin ? 'Edit System Pin' : 'Add System Pin'}
        </h2>
        <button
          type="button"
          onClick={onClose}
          disabled={saving || uploading}
          aria-label="Close"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${baseId}-layer`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              System Layer
            </label>
            <select
              id={`${baseId}-layer`}
              value={layer}
              onChange={(e) => handleLayerChange(e.target.value as SystemLayer)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {LAYERS.map((l) => (
                <option key={l} value={l}>
                  {SYSTEM_LAYER_META[l].label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-pin-type`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Pin Type
            </label>
            <select
              id={`${baseId}-pin-type`}
              value={pinType}
              onChange={(e) => setPinType(e.target.value as SystemPinType)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {PIN_TYPES_BY_LAYER[layer].map((t) => (
                <option key={t} value={t}>
                  {PIN_TYPE_META[t].label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor={`${baseId}-name`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Name *
          </label>
          <input
            id={`${baseId}-name`}
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Main Water Shutoff Valve"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 font-medium text-red-700 dark:text-red-300">
          <input
            type="checkbox"
            checked={isShutoff}
            onChange={(e) => setIsShutoff(e.target.checked)}
            className="h-4 w-4 rounded border-red-400 text-red-600 focus:ring-red-500"
          />
          Flag as Emergency Shutoff (appears on Printable Emergency Sheet)
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-room`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Room (optional)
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
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-asset`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Linked Asset (optional)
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
        </div>

        <div>
          <label htmlFor={`${baseId}-notes`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Notes / Shutoff Instructions
          </label>
          <textarea
            id={`${baseId}-notes`}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Quarter-turn yellow lever behind basement access panel"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        {pin && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="font-medium">Photo</div>
            {photoPath ? (
              <div className="space-y-1.5">
                <img
                  src={`/api/uploads/${encodeURIComponent(photoPath)}`}
                  alt={pin.name}
                  className="max-h-36 w-full rounded-lg object-cover"
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={handleDeletePhoto}
                  className="text-[11px] text-red-500 hover:underline"
                >
                  Remove photo
                </button>
              </div>
            ) : (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900">
                <Upload className="h-3.5 w-3.5" />
                {uploading ? 'Uploading...' : 'Upload Valve / Location Photo'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={uploading}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void handleUploadPhoto(f);
                  }}
                />
              </label>
            )}
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-500">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-2">
          <div>
            {pin && (
              <button
                type="button"
                disabled={saving || uploading}
                onClick={handleDelete}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-red-600 hover:bg-red-500/10 disabled:opacity-60 dark:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving || uploading}
              onClick={onClose}
              className="rounded-lg border border-slate-300 px-3.5 py-2 font-medium hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || uploading}
              className="rounded-lg bg-amber-500 px-4 py-2 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
            >
              {saving ? 'Saving...' : pin ? 'Save Changes' : 'Create Pin'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
