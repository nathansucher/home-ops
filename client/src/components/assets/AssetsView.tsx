import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Cpu,
  Edit2,
  FileText,
  Layers,
  Plus,
  QrCode,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { QrLabelModal } from '../ui/QrLabelModal';
import {
  deleteAsset,
  deleteAssetPhoto,
  documentDownloadUrl,
  listAssets,
  listDocuments,
  uploadAssetPhoto,
} from '../../api/assets';
import { ApiError } from '../../api/client';
import {
  ASSET_CATEGORY_LABELS,
  ASSET_STATUS_LABELS,
  Asset,
  AssetCategory,
  HomeDocument,
} from '../../types/asset';
import { formatCurrencyCents, todayIsoDate } from '../../utils/format';
import { AssetEditorModal } from './AssetEditorModal';

interface AssetsViewProps {
  readOnly?: boolean;
  initialAssetId?: string | null;
  jumpNonce?: number | null;
  onJumpConsumed?: (nonce: number) => void;
  onOpenFloor?: (floorId: string, roomId?: string | null) => void;
  onOpenPanel?: (panelId: string) => void;
}

const CATEGORIES = Object.keys(ASSET_CATEGORY_LABELS) as AssetCategory[];

function warrantyTone(date: string | null, today: string): 'expired' | 'soon' | 'active' | 'none' {
  if (!date) return 'none';
  if (date < today) return 'expired';
  const d = new Date(`${date}T00:00:00`);
  const n = new Date(`${today}T00:00:00`);
  const diffDays = Math.round((d.getTime() - n.getTime()) / (1000 * 60 * 60 * 24));
  return diffDays <= 60 ? 'soon' : 'active';
}

export function AssetsView({
  readOnly = false,
  initialAssetId,
  jumpNonce,
  onJumpConsumed,
  onOpenFloor,
  onOpenPanel,
}: AssetsViewProps) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [linkedDocs, setLinkedDocs] = useState<HomeDocument[]>([]);
  const [showEditor, setShowEditor] = useState(false);
  const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [showQrLabel, setShowQrLabel] = useState(false);

  const today = todayIsoDate();

  const loadAssets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const items = await listAssets();
      setAssets(items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load assets.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  useEffect(() => {
    if (initialAssetId && jumpNonce != null) {
      setSelectedId(initialAssetId);
      onJumpConsumed?.(jumpNonce);
    }
  }, [initialAssetId, jumpNonce, onJumpConsumed]);

  useEffect(() => {
    if (!selectedId) {
      setLinkedDocs([]);
      return;
    }
    let cancelled = false;
    listDocuments({ asset_id: selectedId })
      .then((docs) => {
        if (!cancelled) setLinkedDocs(docs);
      })
      .catch(() => {
        if (!cancelled) setLinkedDocs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const selected = useMemo(
    () => assets.find((a) => a.id === selectedId) ?? null,
    [assets, selectedId]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assets.filter((a) => {
      if (categoryFilter && a.category !== categoryFilter) return false;
      if (
        q &&
        !a.name.toLowerCase().includes(q) &&
        !a.manufacturer.toLowerCase().includes(q) &&
        !a.model_number.toLowerCase().includes(q) &&
        !a.serial_number.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [assets, categoryFilter, searchQuery]);

  async function handleDelete(asset: Asset) {
    if (!window.confirm(`Delete asset "${asset.name}"?`)) return;
    try {
      await deleteAsset(asset.id);
      setAssets((prev) => prev.filter((a) => a.id !== asset.id));
      if (selectedId === asset.id) setSelectedId(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete asset.');
    }
  }

  async function handlePhotoUpload(assetId: string, file: File) {
    setUploadingPhoto(true);
    setError(null);
    try {
      const updated = await uploadAssetPhoto(assetId, file);
      setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload photo.');
    } finally {
      setUploadingPhoto(false);
    }
  }

  async function handlePhotoDelete(assetId: string) {
    try {
      const updated = await deleteAssetPhoto(assetId);
      setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete photo.');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Appliances &amp; Equipment</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Track serial numbers, purchase history, warranties, and expected lifespans.
          </p>
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={() => {
              setEditingAsset(null);
              setShowEditor(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Plus className="h-3.5 w-3.5" />
            New Asset
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
        >
          <option value="">All Categories</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {ASSET_CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search name, model, serial..."
            className="w-56 rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-2.5 text-xs outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
          />
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 grid grid-cols-1 gap-3 sm:grid-cols-2 content-start">
          {loading ? (
            <div className="col-span-full rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900">
              Loading assets...
            </div>
          ) : filtered.length === 0 ? (
            <div className="col-span-full rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900/60">
              <p className="text-sm font-medium">No assets match</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Add your furnace, water heater, kitchen appliances, or network gear.
              </p>
            </div>
          ) : (
            filtered.map((a) => {
              const wt = warrantyTone(a.warranty_expires_date, today);
              const isSelected = selectedId === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setSelectedId(a.id)}
                  className={`rounded-xl border bg-white p-4 text-left transition dark:bg-slate-900 ${
                    isSelected
                      ? 'border-amber-500/60 ring-1 ring-amber-500/30'
                      : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">{a.name}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {[a.manufacturer, a.model_number].filter(Boolean).join(' ') ||
                          ASSET_CATEGORY_LABELS[a.category]}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        a.status === 'needs_repair'
                          ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                          : a.status === 'retired'
                            ? 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                            : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {ASSET_STATUS_LABELS[a.status]}
                    </span>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    {a.room_name && <span>{a.room_name}</span>}
                    {wt === 'soon' && (
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        Warranty {a.warranty_expires_date}
                      </span>
                    )}
                    {wt === 'expired' && (
                      <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                        Warranty expired
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <aside className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          {!selected ? (
            <p className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              Select an asset to inspect details, photo, warranty, and linked documents.
            </p>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">{selected.name}</h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {ASSET_CATEGORY_LABELS[selected.category]} · {ASSET_STATUS_LABELS[selected.status]}
                  </p>
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setShowQrLabel(true)}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    title="Printable QR Label"
                  >
                    <QrCode className="h-3.5 w-3.5" />
                  </button>
                  {!readOnly && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAsset(selected);
                          setShowEditor(true);
                        }}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="Edit asset"
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(selected)}
                        className="rounded-lg p-1.5 text-red-500 hover:bg-red-500/10"
                        title="Delete asset"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {selected.photo_path ? (
                <div className="space-y-1.5">
                  <a
                    href={`/api/uploads/${encodeURIComponent(selected.photo_path)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="block overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700"
                  >
                    <img
                      src={`/api/uploads/${encodeURIComponent(selected.photo_path)}`}
                      alt={selected.name}
                      className="max-h-44 w-full object-cover"
                    />
                  </a>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => handlePhotoDelete(selected.id)}
                      className="text-[11px] text-red-500 hover:underline"
                    >
                      Remove photo
                    </button>
                  )}
                </div>
              ) : !readOnly ? (
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800">
                  <Upload className="h-3.5 w-3.5" />
                  {uploadingPhoto ? 'Uploading...' : 'Add Photo / Nameplate'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={uploadingPhoto}
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void handlePhotoUpload(selected.id, file);
                    }}
                  />
                </label>
              ) : null}

              <dl className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-950/60">
                  <dt className="text-slate-500">Manufacturer</dt>
                  <dd className="font-medium">{selected.manufacturer || '—'}</dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-950/60">
                  <dt className="text-slate-500">Model #</dt>
                  <dd className="font-mono font-medium">{selected.model_number || '—'}</dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-950/60">
                  <dt className="text-slate-500">Serial #</dt>
                  <dd className="font-mono font-medium">{selected.serial_number || '—'}</dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-950/60">
                  <dt className="text-slate-500">Purchase Price</dt>
                  <dd className="font-medium">{formatCurrencyCents(selected.purchase_price_cents)}</dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-950/60">
                  <dt className="text-slate-500">
                    {!selected.install_date?.trim() && selected.purchase_date?.trim()
                      ? 'Purchased'
                      : 'Installed'}
                  </dt>
                  <dd className="font-medium">
                    {selected.install_date?.trim() || selected.purchase_date?.trim() || '—'}
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-950/60">
                  <dt className="text-slate-500">Warranty Expires</dt>
                  <dd className="font-medium">{selected.warranty_expires_date || '—'}</dd>
                </div>
              </dl>

              {(selected.floor_id || selected.panel_id) && (
                <div className="flex flex-wrap gap-2">
                  {selected.floor_id && (
                    <button
                      type="button"
                      onClick={() => onOpenFloor?.(selected.floor_id!, selected.room_id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                    >
                      <Layers className="h-3 w-3 text-emerald-500" />
                      {selected.room_name ?? selected.floor_name ?? 'Floor'}
                    </button>
                  )}
                  {selected.panel_id && (
                    <button
                      type="button"
                      onClick={() => onOpenPanel?.(selected.panel_id!)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                    >
                      <Cpu className="h-3 w-3 text-amber-500" />
                      {selected.panel_name ?? 'Panel'}
                    </button>
                  )}
                </div>
              )}

              {selected.notes && (
                <p className="whitespace-pre-wrap text-slate-700 dark:text-slate-300">
                  {selected.notes}
                </p>
              )}

              <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
                <div className="mb-2 font-semibold">
                  Linked Documents ({linkedDocs.length})
                </div>
                {linkedDocs.length === 0 ? (
                  <p className="text-slate-500 dark:text-slate-400">
                    No manuals or receipts linked yet. Upload them under Documents.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {linkedDocs.map((d) => (
                      <a
                        key={d.id}
                        href={documentDownloadUrl(d.id, true)}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                      >
                        <FileText className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                        <span className="truncate font-medium">{d.title}</span>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>

      {showEditor && (
        <AssetEditorModal
          asset={editingAsset}
          onSaved={(saved) => {
            setShowEditor(false);
            setEditingAsset(null);
            setAssets((prev) => {
              const idx = prev.findIndex((a) => a.id === saved.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = saved;
                return next;
              }
              return [saved, ...prev];
            });
            setSelectedId(saved.id);
          }}
          onClose={() => {
            setShowEditor(false);
            setEditingAsset(null);
          }}
        />
      )}
      {showQrLabel && selected && (
        <QrLabelModal
          title={selected.name}
          subtitle={[selected.manufacturer, selected.model_number].filter(Boolean).join(' ') || undefined}
          hashPath={`#asset=${selected.id}`}
          onClose={() => setShowQrLabel(false)}
        />
      )}
    </div>
  );
}
