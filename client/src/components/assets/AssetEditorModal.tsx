import { FormEvent, useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import { getFloor, listFloors } from '../../api/floors';
import { listPanels } from '../../api/panels';
import { createAsset, updateAsset } from '../../api/assets';
import { ApiError } from '../../api/client';
import {
  ASSET_CATEGORY_LABELS,
  ASSET_STATUS_LABELS,
  Asset,
  AssetCategory,
  AssetStatus,
  UpsertAssetPayload,
} from '../../types/asset';
import { Fixture, FloorSummary, Room } from '../../types/floor';
import { PanelSummary } from '../../types/panel';
import { parseCurrencyToCents } from '../../utils/format';
import { Modal } from '../ui/Modal';

interface AssetEditorModalProps {
  asset: Asset | null;
  onSaved: (asset: Asset) => void;
  onClose: () => void;
}

const CATEGORIES = Object.keys(ASSET_CATEGORY_LABELS) as AssetCategory[];
const STATUSES = Object.keys(ASSET_STATUS_LABELS) as AssetStatus[];

export function AssetEditorModal({ asset, onSaved, onClose }: AssetEditorModalProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [name, setName] = useState(asset?.name ?? '');
  const [category, setCategory] = useState<AssetCategory>(asset?.category ?? 'appliance');
  const [status, setStatus] = useState<AssetStatus>(asset?.status ?? 'active');
  const [manufacturer, setManufacturer] = useState(asset?.manufacturer ?? '');
  const [modelNumber, setModelNumber] = useState(asset?.model_number ?? '');
  const [serialNumber, setSerialNumber] = useState(asset?.serial_number ?? '');
  const [purchaseDate, setPurchaseDate] = useState(asset?.purchase_date ?? '');
  const [installDate, setInstallDate] = useState(asset?.install_date ?? '');
  const [purchasePrice, setPurchasePrice] = useState(
    asset?.purchase_price_cents != null ? (asset.purchase_price_cents / 100).toFixed(2) : ''
  );
  const [warrantyDate, setWarrantyDate] = useState(asset?.warranty_expires_date ?? '');
  const [lifespan, setLifespan] = useState(
    asset?.expected_lifespan_years != null ? String(asset.expected_lifespan_years) : ''
  );
  const [floorId, setFloorId] = useState(asset?.floor_id ?? '');
  const [roomId, setRoomId] = useState(asset?.room_id ?? '');
  const [fixtureId, setFixtureId] = useState(asset?.fixture_id ?? '');
  const [panelId, setPanelId] = useState(asset?.panel_id ?? '');
  const [notes, setNotes] = useState(asset?.notes ?? '');

  const [floors, setFloors] = useState<FloorSummary[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [panels, setPanels] = useState<PanelSummary[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([listFloors(), listPanels()])
      .then(([fl, pn]) => {
        setFloors(fl);
        setPanels(pn.filter((p) => p.status === 'active'));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!floorId) {
      setRooms([]);
      setFixtures([]);
      return;
    }
    let cancelled = false;
    getFloor(floorId)
      .then((d) => {
        if (!cancelled) {
          setRooms(d.rooms);
          setFixtures(d.fixtures);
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
    if (!name.trim()) {
      setError('Asset name is required.');
      return;
    }

    const priceCents = parseCurrencyToCents(purchasePrice);
    if (purchasePrice.trim() !== '' && priceCents === null) {
      setError('Purchase price must be a valid non-negative dollar amount.');
      return;
    }

    const lifespanYears = lifespan.trim() ? Number(lifespan) : null;
    if (
      lifespanYears !== null &&
      (!Number.isInteger(lifespanYears) || lifespanYears < 1 || lifespanYears > 200)
    ) {
      setError('Expected lifespan must be a whole number between 1 and 200 years.');
      return;
    }

    setSaving(true);
    setError(null);

    const payload: UpsertAssetPayload = {
      name: name.trim(),
      category,
      status,
      manufacturer: manufacturer.trim(),
      model_number: modelNumber.trim(),
      serial_number: serialNumber.trim(),
      purchase_date: purchaseDate.trim() || null,
      install_date: installDate.trim() || null,
      purchase_price_cents: priceCents,
      warranty_expires_date: warrantyDate.trim() || null,
      expected_lifespan_years: lifespanYears,
      floor_id: floorId || null,
      room_id: roomId || null,
      fixture_id: fixtureId || null,
      panel_id: panelId || null,
      notes: notes.trim(),
    };

    try {
      const saved = asset
        ? await updateAsset(asset.id, payload)
        : await createAsset(payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save asset.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={onClose} preventClose={saving} maxWidthClass="max-w-2xl">
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-base font-semibold">
          {asset ? 'Edit Asset' : 'New Asset / Appliance'}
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
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor={`${baseId}-name`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Name *
            </label>
            <input
              id={`${baseId}-name`}
              type="text"
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Water Heater, Furnace, Refrigerator"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-status`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Status
            </label>
            <select
              id={`${baseId}-status`}
              value={status}
              onChange={(e) => setStatus(e.target.value as AssetStatus)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {ASSET_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor={`${baseId}-category`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Category
            </label>
            <select
              id={`${baseId}-category`}
              value={category}
              onChange={(e) => setCategory(e.target.value as AssetCategory)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {ASSET_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-manufacturer`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Manufacturer
            </label>
            <input
              id={`${baseId}-manufacturer`}
              type="text"
              value={manufacturer}
              onChange={(e) => setManufacturer(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-model`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Model #
            </label>
            <input
              id={`${baseId}-model`}
              type="text"
              value={modelNumber}
              onChange={(e) => setModelNumber(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor={`${baseId}-serial`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Serial #
            </label>
            <input
              id={`${baseId}-serial`}
              type="text"
              value={serialNumber}
              onChange={(e) => setSerialNumber(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-price`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Purchase Price (USD)
            </label>
            <input
              id={`${baseId}-price`}
              type="text"
              inputMode="decimal"
              value={purchasePrice}
              onChange={(e) => setPurchasePrice(e.target.value)}
              placeholder="e.g. 1200"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-lifespan`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Expected Lifespan (yrs)
            </label>
            <input
              id={`${baseId}-lifespan`}
              type="number"
              min={1}
              max={200}
              value={lifespan}
              onChange={(e) => setLifespan(e.target.value)}
              placeholder="e.g. 12"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor={`${baseId}-purchase-date`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Purchase Date
            </label>
            <input
              id={`${baseId}-purchase-date`}
              type="date"
              value={purchaseDate}
              onChange={(e) => setPurchaseDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-install-date`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Install Date
            </label>
            <input
              id={`${baseId}-install-date`}
              type="date"
              value={installDate}
              onChange={(e) => setInstallDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-warranty-date`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Warranty Expires
            </label>
            <input
              id={`${baseId}-warranty-date`}
              type="date"
              value={warrantyDate}
              onChange={(e) => setWarrantyDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
              Linked Electrical Panel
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
          {floorId && (
            <>
              <div>
                <label htmlFor={`${baseId}-room`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
                  Linked Room
                </label>
                <select
                  id={`${baseId}-room`}
                  value={roomId}
                  onChange={(e) => {
                    const nextRoom = e.target.value;
                    setRoomId(nextRoom);
                    if (nextRoom && fixtureId) {
                      const fx = fixtures.find((item) => item.id === fixtureId);
                      if (fx && fx.room_id && fx.room_id !== nextRoom) {
                        setFixtureId('');
                      }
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
                  Linked Fixture
                </label>
                <select
                  id={`${baseId}-fixture`}
                  value={fixtureId}
                  onChange={(e) => setFixtureId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">None</option>
                  {fixtures
                    .filter((fx) => !roomId || !fx.room_id || fx.room_id === roomId)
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

        <div>
          <label htmlFor={`${baseId}-notes`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
            Notes
          </label>
          <textarea
            id={`${baseId}-notes`}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Filter sizes, warranty registration IDs, service tips..."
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
            {saving ? 'Saving...' : asset ? 'Save Changes' : 'Create Asset'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
