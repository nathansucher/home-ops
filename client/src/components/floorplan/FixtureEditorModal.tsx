import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import {
  createFixture,
  createOutletAccessory,
  deleteFixture,
  deleteOutletAccessory,
  updateFixture,
  updateOutletAccessory,
} from '../../api/floors';
import { getPanel, listPanels } from '../../api/panels';
import { ApiError } from '../../api/client';
import {
  DutyCycle,
  FIXTURE_TYPE_META,
  Fixture,
  FixtureType,
  FloorDetail,
  OutletAccessory,
  isOutletFixtureType,
  outletVoltageForType,
} from '../../types/floor';
import { PanelDetail, PanelSummary } from '../../types/panel';
import { wouldCreateGfciCycle } from '../../utils/floorGeometry';
import { formatSlotSummary } from '../../utils/panelGeometry';
import { Modal } from '../ui/Modal';
import {
  NewOutletAccessoryDraft,
  OutletAccessoriesSection,
  OutletAccessoryItem,
} from './OutletAccessoriesSection';

interface FixtureEditorModalProps {
  floor: FloorDetail;
  fixture: Fixture | null;
  initialPos?: { x: number; y: number };
  onSaved: (fixtureId: string) => void;
  onAccessoriesChanged?: () => void;
  onDeleted: () => void;
  onClose: () => void;
}

function toAccessoryItem(a: OutletAccessory): OutletAccessoryItem {
  return {
    localId: a.id,
    id: a.id,
    catalog_key: a.catalog_key,
    name: a.name,
    category: a.category,
    amps: a.amps,
    voltage: a.voltage === 240 ? 240 : 120,
    quantity: a.quantity,
    duty_cycle: a.duty_cycle ?? 'continuous',
    notes: a.notes,
  };
}

export function FixtureEditorModal({
  floor,
  fixture,
  initialPos = { x: 200, y: 200 },
  onSaved,
  onAccessoriesChanged,
  onDeleted,
  onClose,
}: FixtureEditorModalProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [name, setName] = useState(fixture?.name ?? '');
  const [fixtureType, setFixtureType] = useState<FixtureType>(
    fixture?.fixture_type ?? 'outlet'
  );
  const [roomId, setRoomId] = useState(fixture?.room_id ?? '');
  const [panels, setPanels] = useState<PanelSummary[]>([]);
  const [selectedPanelId, setSelectedPanelId] = useState(fixture?.panel_id ?? '');
  const [panelDetail, setPanelDetail] = useState<PanelDetail | null>(null);
  const [breakerId, setBreakerId] = useState(fixture?.breaker_id ?? '');
  const [protectedById, setProtectedById] = useState(
    fixture?.protected_by_fixture_id ?? ''
  );
  const [linkedPanelId, setLinkedPanelId] = useState(fixture?.linked_panel_id ?? '');
  const [notes, setNotes] = useState(fixture?.notes ?? '');
  const [accessories, setAccessories] = useState<OutletAccessoryItem[]>(() =>
    (fixture?.accessories ?? []).map(toAccessoryItem)
  );
  const [createdFixtureId, setCreatedFixtureId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const effectiveFixtureId = fixture?.id ?? createdFixtureId;
  const isPersisted = effectiveFixtureId !== null;

  const accessoriesRef = useRef<OutletAccessoryItem[]>(accessories);
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const rowQueuesRef = useRef<Map<string, Promise<void>>>(new Map());

  function applyAccessories(
    updater: (prev: OutletAccessoryItem[]) => OutletAccessoryItem[]
  ) {
    const next = updater(accessoriesRef.current);
    accessoriesRef.current = next;
    setAccessories(next);
  }

  function enqueueRowOp(localId: string, fn: () => Promise<void>): Promise<void> {
    const prev = rowQueuesRef.current.get(localId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    rowQueuesRef.current.set(localId, next);
    void next.finally(() => {
      if (rowQueuesRef.current.get(localId) === next) {
        rowQueuesRef.current.delete(localId);
      }
    });
    return next;
  }

  useEffect(() => {
    if (fixture) {
      const next = (fixture.accessories ?? []).map(toAccessoryItem);
      accessoriesRef.current = next;
      setAccessories(next);
      deletedIdsRef.current.clear();
      rowQueuesRef.current.clear();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixture?.id]);

  useEffect(() => {
    let cancelled = false;
    listPanels('active')
      .then((list) => {
        if (cancelled) return;
        setPanels(list);
        setSelectedPanelId((prev) =>
          !prev && list.length > 0 && !fixture?.breaker_id ? list[0].id : prev
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fixture?.breaker_id]);

  useEffect(() => {
    if (!selectedPanelId) {
      setPanelDetail(null);
      return;
    }
    let cancelled = false;
    getPanel(selectedPanelId)
      .then((detail) => {
        if (!cancelled) setPanelDetail(detail);
      })
      .catch(() => {
        if (!cancelled) setPanelDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPanelId]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);

    const activeFixtureId = fixture?.id ?? createdFixtureId;
    const isPanelLocation = fixtureType === 'panel_location';
    const payload = {
      room_id: roomId || null,
      breaker_id: isPanelLocation ? null : breakerId || null,
      protected_by_fixture_id: isPanelLocation ? null : protectedById || null,
      linked_panel_id:
        isPanelLocation && linkedPanelId ? linkedPanelId : null,
      name: name.trim(),
      fixture_type: fixtureType,
      x: fixture?.x ?? initialPos.x,
      y: fixture?.y ?? initialPos.y,
      notes,
      auto_resolve_room: !activeFixtureId && !roomId,
    };

    try {
      let targetId = activeFixtureId;
      if (targetId) {
        await updateFixture(targetId, payload);
      } else {
        const created = await createFixture(floor.id, payload);
        targetId = created.id;
        setCreatedFixtureId(created.id);
        setRoomId(created.room_id ?? '');
        onAccessoriesChanged?.();
      }

      if (targetId && isOutletFixtureType(fixtureType)) {
        const pending = accessoriesRef.current.filter((item) => !item.id);
        for (const item of pending) {
          const saved = await createOutletAccessory(targetId, {
            catalog_key: item.catalog_key,
            name: item.name,
            category: item.category,
            amps: item.amps,
            voltage: item.voltage,
            quantity: item.quantity,
            duty_cycle: item.duty_cycle,
            notes: item.notes,
          });
          applyAccessories((prev) =>
            prev.map((a) =>
              a.localId === item.localId ? toAccessoryItem(saved) : a
            )
          );
          onAccessoriesChanged?.();
        }
      }
      onSaved(targetId!);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save fixture.');
      setSaving(false);
    }
  }

  function handleFixtureTypeChange(nextType: FixtureType) {
    setError(null);
    if (
      accessoriesRef.current.length > 0 &&
      outletVoltageForType(nextType) !== outletVoltageForType(fixtureType)
    ) {
      setError(
        outletVoltageForType(nextType) === null
          ? 'Remove attached outlet accessories before changing this fixture to a non-outlet type.'
          : 'Remove attached outlet accessories before switching between 120V and 240V outlet types.'
      );
      return;
    }
    setFixtureType(nextType);
  }

  async function handleAddAccessory(draft: NewOutletAccessoryDraft) {
    const existingTargetId = fixture?.id ?? createdFixtureId;
    if (existingTargetId) {
      const created = await createOutletAccessory(existingTargetId, {
        catalog_key: draft.catalog_key,
        name: draft.name,
        category: draft.category,
        amps: draft.amps,
        voltage: draft.voltage,
        quantity: draft.quantity,
        duty_cycle: draft.duty_cycle,
        notes: draft.notes,
      });
      applyAccessories((prev) => [...prev, toAccessoryItem(created)]);
      onAccessoriesChanged?.();
      return;
    }

    const localId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    applyAccessories((prev) => [
      ...prev,
      {
        localId,
        catalog_key: draft.catalog_key,
        name: draft.name,
        category: draft.category,
        amps: draft.amps,
        voltage: draft.voltage,
        quantity: draft.quantity,
        duty_cycle: draft.duty_cycle,
        notes: draft.notes,
      },
    ]);
  }

  function handleUpdateAccessory(
    item: OutletAccessoryItem,
    patch: { amps?: number; quantityDelta?: number; duty_cycle?: DutyCycle }
  ): Promise<void> {
    return enqueueRowOp(item.localId, async () => {
      if (deletedIdsRef.current.has(item.localId)) return;
      const current = accessoriesRef.current.find(
        (a) => a.localId === item.localId
      );
      if (!current) return;

      const nextAmps = patch.amps ?? current.amps;
      const nextDutyCycle = patch.duty_cycle ?? current.duty_cycle;
      const nextQty =
        patch.quantityDelta !== undefined
          ? Math.max(1, Math.min(99, current.quantity + patch.quantityDelta))
          : current.quantity;

      if (current.id) {
        const updated = await updateOutletAccessory(current.id, {
          catalog_key: current.catalog_key,
          name: current.name,
          category: current.category,
          amps: nextAmps,
          voltage: current.voltage,
          quantity: nextQty,
          duty_cycle: nextDutyCycle,
          notes: current.notes,
        });
        if (!deletedIdsRef.current.has(item.localId)) {
          applyAccessories((prev) =>
            prev.map((a) =>
              a.localId === item.localId ? toAccessoryItem(updated) : a
            )
          );
          onAccessoriesChanged?.();
        }
        return;
      }

      applyAccessories((prev) =>
        prev.map((a) =>
          a.localId === item.localId
            ? { ...a, amps: nextAmps, quantity: nextQty, duty_cycle: nextDutyCycle }
            : a
        )
      );
    });
  }

  function handleDeleteAccessory(item: OutletAccessoryItem): Promise<void> {
    deletedIdsRef.current.add(item.localId);
    return enqueueRowOp(item.localId, async () => {
      const current = accessoriesRef.current.find(
        (a) => a.localId === item.localId
      );
      if (!current) return;
      if (current.id) {
        try {
          await deleteOutletAccessory(current.id);
        } catch (err) {
          deletedIdsRef.current.delete(item.localId);
          throw err;
        }
        applyAccessories((prev) =>
          prev.filter((a) => a.localId !== item.localId)
        );
        onAccessoriesChanged?.();
        return;
      }
      applyAccessories((prev) =>
        prev.filter((a) => a.localId !== item.localId)
      );
    });
  }

  async function handleDelete() {
    const targetId = fixture?.id ?? createdFixtureId;
    if (!targetId) return;
    setSaving(true);
    try {
      await deleteFixture(targetId);
      onDeleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete fixture.');
      setSaving(false);
    }
  }

  const upstreamGfciCandidates = floor.fixtures.filter(
    (f) =>
      f.id !== effectiveFixtureId &&
      (f.fixture_type === 'gfci_outlet' || f.fixture_type === 'dead_front_gfci') &&
      !wouldCreateGfciCycle(effectiveFixtureId ?? undefined, f.id, floor.fixtures)
  );

  const selectedUpstreamGfci = protectedById
    ? upstreamGfciCandidates.find((g) => g.id === protectedById) ?? null
    : null;

  let gfciMismatchWarning: string | null = null;
  if (selectedUpstreamGfci) {
    if (
      selectedUpstreamGfci.panel_id &&
      selectedPanelId &&
      selectedUpstreamGfci.panel_id !== selectedPanelId
    ) {
      gfciMismatchWarning = `Selected upstream GFCI "${selectedUpstreamGfci.name}" is on a different panel (${selectedUpstreamGfci.panel_name || 'other panel'}). Downstream loads are normally on the same circuit.`;
    } else if (selectedUpstreamGfci.breaker_id !== (breakerId || null)) {
      const upstreamBreaker = selectedUpstreamGfci.breaker_slots_summary
        ? `#${selectedUpstreamGfci.breaker_slots_summary}`
        : 'Unassigned';
      gfciMismatchWarning = `Selected upstream GFCI "${selectedUpstreamGfci.name}" is on a different breaker (${upstreamBreaker}). Downstream loads are normally on the same circuit.`;
    }
  }

  return (
    <Modal
      titleId={titleId}
      onClose={onClose}
      preventClose={saving}
      maxWidthClass="max-w-lg"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-base font-semibold">
          {isPersisted
            ? `Edit Fixture: ${fixture?.name ?? (name.trim() || 'New Fixture')}`
            : 'Place Electrical Fixture'}
        </h2>
        <button
          type="button"
          disabled={saving}
          onClick={onClose}
          aria-label="Close"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-name`} className="mb-1 block text-xs font-medium">
              Fixture Name
            </label>
            <input
              id={`${baseId}-name`}
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="North Wall Outlet, Fridge, Hall Light..."
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <div>
            <label htmlFor={`${baseId}-type`} className="mb-1 block text-xs font-medium">
              Fixture Type
            </label>
            <select
              id={`${baseId}-type`}
              value={fixtureType}
              onChange={(e) => handleFixtureTypeChange(e.target.value as FixtureType)}
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              {(Object.keys(FIXTURE_TYPE_META) as FixtureType[]).map((t) => (
                <option key={t} value={t}>
                  {FIXTURE_TYPE_META[t].label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor={`${baseId}-room`} className="mb-1 block text-xs font-medium">
            Room
          </label>
          <select
            id={`${baseId}-room`}
            value={roomId}
            onChange={(e) => setRoomId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">
              {isPersisted ? 'Unassigned / Outside Room' : 'Auto-detect from pin location'}
            </option>
            {floor.rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </div>

        {fixtureType === 'panel_location' ? (
          <div>
            <label htmlFor={`${baseId}-linked-panel`} className="mb-1 block text-xs font-medium">
              Linked Electrical Panel (Click pin to jump)
            </label>
            <select
              id={`${baseId}-linked-panel`}
              value={linkedPanelId}
              onChange={(e) => setLinkedPanelId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">— Select Panel —</option>
              {panels.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.location || `${p.total_slots} spaces`})
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Circuit Assignment
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div>
                <label htmlFor={`${baseId}-panel`} className="mb-1 block text-[11px] font-medium">
                  Panel
                </label>
                <select
                  id={`${baseId}-panel`}
                  value={selectedPanelId}
                  onChange={(e) => {
                    setSelectedPanelId(e.target.value);
                    setBreakerId('');
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="">— Select Panel —</option>
                  {panels.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor={`${baseId}-breaker`} className="mb-1 block text-[11px] font-medium">
                  Breaker
                </label>
                <select
                  id={`${baseId}-breaker`}
                  value={breakerId}
                  onChange={(e) => setBreakerId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="">Unassigned (TBD)</option>
                  {panelDetail?.breakers
                    .filter((b) => b.device_role !== 'blank')
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        #{formatSlotSummary(b.slots)} · {b.label || 'Unnamed'} (
                        {b.amperage ?? '—'}A)
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor={`${baseId}-gfci`} className="mb-1 block text-[11px] font-medium">
                Upstream GFCI Protection (LOAD side)
              </label>
              <select
                id={`${baseId}-gfci`}
                value={protectedById}
                onChange={(e) => setProtectedById(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">None / Direct from Breaker</option>
                {upstreamGfciCandidates.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.room_name || floor.name})
                  </option>
                ))}
              </select>
              {gfciMismatchWarning && (
                <div className="mt-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-600 dark:text-amber-300">
                  {gfciMismatchWarning}
                </div>
              )}
            </div>
          </div>
        )}

        {isOutletFixtureType(fixtureType) && (
          <OutletAccessoriesSection
            fixtureType={fixtureType}
            items={accessories}
            disabled={saving}
            onAdd={handleAddAccessory}
            onUpdate={handleUpdateAccessory}
            onDelete={handleDeleteAccessory}
          />
        )}

        <div>
          <label htmlFor={`${baseId}-notes`} className="mb-1 block text-xs font-medium">
            Notes
          </label>
          <textarea
            id={`${baseId}-notes`}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
              {error}
            </div>
          )}

          {confirmDelete && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-300">
              <div className="mb-1 flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4" />
                Confirm Fixture Deletion
              </div>
              <p className="mb-2">
                Delete fixture <strong>{fixture?.name || name || 'this fixture'}</strong>? Any outlet accessories on it will also be removed.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={saving}
                  className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                >
                  {saving ? 'Deleting...' : 'Confirm Delete'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  disabled={saving}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  Keep Fixture
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            {isPersisted && !confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 px-3 py-2 text-xs font-medium text-red-500 hover:bg-red-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            ) : (
              <div />
            )}

            <div className="flex gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs disabled:opacity-50 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                {saving ? 'Saving...' : isPersisted ? 'Save Fixture' : 'Place Fixture'}
              </button>
            </div>
          </div>
        </form>
    </Modal>
  );
}
