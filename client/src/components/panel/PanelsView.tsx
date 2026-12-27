import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Cpu,
  Flame,
  Info,
  Plus,
  Printer,
  QrCode,
  Settings2,
  ShieldAlert,
} from 'lucide-react';
import { getPanel, listPanels, updateBreaker } from '../../api/panels';
import { ApiError } from '../../api/client';
import { Breaker, BusSection, PanelDetail, PanelSummary } from '../../types/panel';
import { findFirstOpenSlot } from '../../utils/panelGeometry';
import { AccessoriesDrawer } from './AccessoriesDrawer';
import { BreakerEditorModal } from './BreakerEditorModal';
import { PanelBoard } from './PanelBoard';
import { PanelEditorModal } from './PanelEditorModal';
import { PrintDirectory } from './PrintDirectory';
import { QrLabelModal } from '../ui/QrLabelModal';

interface PanelsViewProps {
  readOnly?: boolean;
  initialPanelId?: string | null;
  initialSelectedBreakerId?: string | null;
  initialSelectedAccessoryId?: string | null;
  jumpNonce?: number | null;
  onJumpConsumed?: (nonce: number) => void;
}

export function PanelsView({
  readOnly = false,
  initialPanelId = null,
  initialSelectedBreakerId = null,
  initialSelectedAccessoryId = null,
  jumpNonce = null,
  onJumpConsumed,
}: PanelsViewProps = {}) {
  const [panels, setPanels] = useState<PanelSummary[]>([]);
  const [statusFilter, setStatusFilter] = useState<'active' | 'archived'>('active');
  const [selectedId, setSelectedId] = useState<string | null>(initialPanelId);
  const [highlightedBreakerId, setHighlightedBreakerId] = useState<string | null>(
    initialSelectedBreakerId
  );
  const [highlightedAccessoryId, setHighlightedAccessoryId] = useState<string | null>(
    initialSelectedAccessoryId
  );
  const [detail, setDetail] = useState<PanelDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [generatorOnly, setGeneratorOnly] = useState(false);
  const [showPrintDirectory, setShowPrintDirectory] = useState(false);
  const [showQrLabel, setShowQrLabel] = useState(false);
  const [showPanelModal, setShowPanelModal] = useState<'create' | 'edit' | null>(null);
  const [breakerModalState, setBreakerModalState] = useState<{
    breaker: Breaker | null;
    slot: number;
    half: 'A' | 'B';
    busSection: BusSection;
  } | null>(null);

  const statusFilterRef = useRef<'active' | 'archived'>(statusFilter);
  statusFilterRef.current = statusFilter;
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const refreshSeqRef = useRef(0);
  const didLoadRef = useRef(false);
  const appliedJumpNonceRef = useRef<number | null>(null);
  const togglingIdsRef = useRef(new Set<string>());

  const refreshAll = useCallback(
    async (
      preferPanelId?: string | null,
      statusOverride?: 'active' | 'archived'
    ) => {
      const seq = ++refreshSeqRef.current;
      const targetStatus = statusOverride ?? statusFilterRef.current;
      try {
        setError(null);
        const list = await listPanels(targetStatus);
        if (seq !== refreshSeqRef.current) return;

        let activeList = list;
        if (
          preferPanelId &&
          targetStatus === 'active' &&
          !list.some((p) => p.id === preferPanelId)
        ) {
          const archived = await listPanels('archived');
          if (seq !== refreshSeqRef.current) return;
          if (archived.some((p) => p.id === preferPanelId)) {
            setStatusFilter('archived');
            statusFilterRef.current = 'archived';
            activeList = archived;
          }
        }
        setPanels(activeList);

        const targetId =
          preferPanelId && activeList.some((p) => p.id === preferPanelId)
            ? preferPanelId
            : activeList[0]?.id ?? null;

        selectedIdRef.current = targetId;
        setSelectedId(targetId);
        if (targetId) {
          const d = await getPanel(targetId);
          if (seq !== refreshSeqRef.current) return;
          setDetail(d);
        } else {
          setDetail(null);
        }
      } catch (err) {
        if (seq === refreshSeqRef.current) {
          setError(err instanceof ApiError ? err.message : 'Failed to load panels.');
        }
      } finally {
        if (seq === refreshSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (jumpNonce != null) {
      if (appliedJumpNonceRef.current === jumpNonce) return;
      appliedJumpNonceRef.current = jumpNonce;
      didLoadRef.current = true;
      setStatusFilter('active');
      statusFilterRef.current = 'active';
      void refreshAll(initialPanelId, 'active');
      setHighlightedBreakerId(initialSelectedBreakerId);
      setHighlightedAccessoryId(initialSelectedAccessoryId);
      onJumpConsumed?.(jumpNonce);
      return;
    }

    if (!didLoadRef.current) {
      didLoadRef.current = true;
      setStatusFilter('active');
      statusFilterRef.current = 'active';
      void refreshAll(initialPanelId, 'active');
      setHighlightedBreakerId(initialSelectedBreakerId);
      setHighlightedAccessoryId(initialSelectedAccessoryId);
    }
  }, [
    refreshAll,
    initialPanelId,
    initialSelectedBreakerId,
    initialSelectedAccessoryId,
    jumpNonce,
    onJumpConsumed,
  ]);

  async function handleStatusFilterChange(nextStatus: 'active' | 'archived') {
    if (nextStatus === statusFilter) return;
    setStatusFilter(nextStatus);
    statusFilterRef.current = nextStatus;
    setHighlightedBreakerId(null);
    setHighlightedAccessoryId(null);
    setBreakerModalState(null);
    setShowPanelModal(null);
    await refreshAll(null, nextStatus);
  }

  async function selectPanel(id: string) {
    const seq = ++refreshSeqRef.current;
    selectedIdRef.current = id;
    setSelectedId(id);
    setHighlightedBreakerId(null);
    setHighlightedAccessoryId(null);
    try {
      const d = await getPanel(id);
      if (seq !== refreshSeqRef.current) return;
      setDetail(d);
      if (
        (d.status === 'active' || d.status === 'archived') &&
        d.status !== statusFilterRef.current
      ) {
        setStatusFilter(d.status);
        statusFilterRef.current = d.status;
        const list = await listPanels(d.status);
        if (seq !== refreshSeqRef.current) return;
        setPanels(list);
      }
    } catch (err) {
      if (seq === refreshSeqRef.current) {
        setError(err instanceof ApiError ? err.message : 'Failed to load panel.');
      }
    }
  }

  async function handleToggleBreaker(breaker: Breaker) {
    if (!detail || detail.status !== 'active') return;
    if (togglingIdsRef.current.has(breaker.id)) return;
    const targetPanelId = detail.id;
    togglingIdsRef.current.add(breaker.id);
    setError(null);
    try {
      await updateBreaker(breaker.id, {
        bus_section: breaker.bus_section,
        handle_tie_group: breaker.handle_tie_group,
        poles: breaker.poles,
        amperage: breaker.amperage,
        circuit_voltage: breaker.circuit_voltage,
        wire_gauge: breaker.wire_gauge,
        conductor_material: breaker.conductor_material,
        is_grounded: breaker.is_grounded,
        is_generator_backed: breaker.is_generator_backed,
        protection_type: breaker.protection_type,
        device_role: breaker.device_role,
        target_panel_id: breaker.target_panel_id,
        label: breaker.label,
        category: breaker.category,
        color: breaker.color,
        is_on: !breaker.is_on,
        notes: breaker.notes,
        slots: breaker.slots,
      });
      const refreshed = await getPanel(targetPanelId);
      if (targetPanelId === selectedIdRef.current) {
        setDetail(refreshed);
      }
    } catch (err) {
      if (targetPanelId === selectedIdRef.current) {
        setError(err instanceof ApiError ? err.message : 'Failed to toggle breaker.');
      }
    } finally {
      togglingIdsRef.current.delete(breaker.id);
    }
  }

  function focusBreaker(breakerId: string) {
    setHighlightedBreakerId(breakerId);
    const el = document.querySelector(`[data-breaker-id="${CSS.escape(breakerId)}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  const isReadOnly = readOnly || Boolean(detail && detail.status !== 'active');

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-slate-400">
        Loading electrical panels...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Panel Selector & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-0.5 dark:border-slate-800 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => void handleStatusFilterChange('active')}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                statusFilter === 'active'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              Active
            </button>
            <button
              type="button"
              onClick={() => void handleStatusFilterChange('archived')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                statusFilter === 'archived'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Archive className="h-3 w-3" />
              Archived
            </button>
          </div>

          {panels.map((p) => {
            const active = p.id === selectedId;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => selectPanel(p.id)}
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                  active
                    ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-300'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>{p.name}</span>
                <span className="rounded-sm bg-slate-200 px-1.5 py-0.5 text-[10px] font-mono dark:bg-slate-800">
                  {p.used_slots}/{p.total_slots}
                </span>
              </button>
            );
          })}

          {statusFilter === 'active' && !readOnly && (
            <button
              type="button"
              onClick={() => setShowPanelModal('create')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Panel
            </button>
          )}
        </div>

        {detail && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setGeneratorOnly((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                generatorOnly
                  ? 'border-emerald-500 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                  : 'border-slate-200 bg-white text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
              }`}
            >
              <Flame className="h-3.5 w-3.5" />
              Generator-Backed
            </button>

            {!isReadOnly && (
              <button
                type="button"
                onClick={() => {
                  const open = findFirstOpenSlot(detail);
                  setBreakerModalState({
                    breaker: null,
                    slot: open.slot,
                    half: open.half,
                    busSection: open.busSection,
                  });
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Breaker
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowPrintDirectory(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Directory
            </button>

            <button
              type="button"
              onClick={() => setShowQrLabel(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <QrCode className="h-3.5 w-3.5" />
              QR Label
            </button>

            {!isReadOnly && (
              <button
                type="button"
                onClick={() => setShowPanelModal('edit')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              >
                <Settings2 className="h-3.5 w-3.5" />
                Panel Settings
              </button>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-500 dark:text-red-300">
          {error}
        </div>
      )}

      {!detail ? (
        statusFilter === 'archived' ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center dark:border-slate-800 dark:bg-slate-900">
            <Archive className="mx-auto mb-3 h-10 w-10 text-slate-400" />
            <h2 className="text-base font-semibold mb-1">No Archived Panels</h2>
            <p className="mx-auto mb-5 max-w-md text-xs text-slate-500 dark:text-slate-400">
              Panels replaced during a completed upgrade cutover are archived here in read-only mode for historical reference.
            </p>
            <button
              type="button"
              onClick={() => void handleStatusFilterChange('active')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 px-4 py-2 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              Back to Active Panels
            </button>
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center dark:border-slate-800 dark:bg-slate-900">
            <Cpu className="mx-auto mb-3 h-10 w-10 text-amber-500/80" />
            <h2 className="text-base font-semibold mb-1">No Electrical Panels Yet</h2>
            <p className="mx-auto mb-5 max-w-md text-xs text-slate-500 dark:text-slate-400">
              Create your first panel—start with a Bulldog Pushmatic split-bus preset, a modern 200A main breaker box, or a garage subpanel.
            </p>
            {!readOnly && (
              <button
                type="button"
                onClick={() => setShowPanelModal('create')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              >
                <Plus className="h-4 w-4" />
                Create First Panel
              </button>
            )}
          </div>
        )
      ) : (
        <>
          {detail.status !== 'active' && (
            <div className="flex items-center gap-2.5 rounded-xl border border-slate-300 bg-slate-100 px-4 py-2.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
              <Archive className="h-4 w-4 shrink-0 text-slate-500" />
              <span>
                <strong>Archived Panel (Read-Only):</strong> Breakers, accessories, and panel settings are preserved for reference and cannot be edited.
              </span>
            </div>
          )}

          {/* Split-bus safety banner */}
          {detail.bus_type === 'split_bus' && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-500" />
              <div>
                <span className="font-bold uppercase tracking-wide">
                  SPLIT-BUS: Multiple Mains — Turn off ALL upper disconnects.
                </span>{' '}
                Turning off the Lower-Bus Main only de-energizes the lower section; upper-section breakers and lugs remain live from the utility meter.
              </div>
            </div>
          )}

          {/* Electrical / NEC Sanity Warnings */}
          {detail.warnings.length > 0 && (
            <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Electrical &amp; NEC Sanity Checks ({detail.warnings.length})
              </div>
              {detail.warnings.map((w, i) => {
                const toneClass =
                  w.code === 'circuit_overload'
                    ? 'bg-red-500/10 text-red-700 dark:text-red-300'
                    : w.severity === 'warning'
                      ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : 'bg-sky-500/10 text-sky-700 dark:text-sky-300';
                const icon =
                  w.severity === 'warning' ? (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  ) : (
                    <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  );

                if (w.breaker_id) {
                  return (
                    <button
                      key={`${w.code}-${i}`}
                      type="button"
                      onClick={() => focusBreaker(w.breaker_id!)}
                      className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition hover:ring-1 hover:ring-amber-500/50 ${toneClass}`}
                    >
                      <span className="flex items-start gap-2">
                        {icon}
                        <span>{w.message}</span>
                      </span>
                      <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide opacity-75">
                        Locate
                      </span>
                    </button>
                  );
                }

                return (
                  <div
                    key={`${w.code}-${i}`}
                    className={`flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-xs ${toneClass}`}
                  >
                    {icon}
                    <span>{w.message}</span>
                  </div>
                );
              })}
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(300px,1fr)] items-start">
            <PanelBoard
              panel={detail}
              warnings={detail.warnings}
              selectedBreakerId={highlightedBreakerId}
              generatorOnlyFilter={generatorOnly}
              readOnly={isReadOnly}
              onSelectBreaker={(breaker) => {
                if (isReadOnly) {
                  setHighlightedBreakerId((prev) =>
                    prev === breaker.id ? null : breaker.id
                  );
                  return;
                }
                setBreakerModalState({
                  breaker,
                  slot: breaker.slots[0]?.slot_number ?? 1,
                  half: breaker.slots[0]?.half_slot ?? 'A',
                  busSection: breaker.bus_section,
                });
              }}
              onToggleBreaker={isReadOnly ? undefined : handleToggleBreaker}
              onClickEmptySlot={
                isReadOnly
                  ? undefined
                  : (slot, half, busSection) =>
                      setBreakerModalState({
                        breaker: null,
                        slot,
                        half,
                        busSection,
                      })
              }
              onJumpToPanel={(pid) => selectPanel(pid)}
            />

            <div className="space-y-4">
              <AccessoriesDrawer
                key={detail.id}
                panel={detail}
                readOnly={isReadOnly}
                highlightedAccessoryId={highlightedAccessoryId}
                onChanged={() => refreshAll(detail.id)}
              />

              {detail.photo_path && (
                <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="mb-2 text-xs font-semibold">Enclosure Photo</div>
                  <img
                    src={`/api/uploads/${encodeURIComponent(detail.photo_path)}`}
                    alt={`${detail.name} enclosure`}
                    className="w-full rounded-xl border border-slate-200 object-contain max-h-72 dark:border-slate-800"
                  />
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {showPanelModal && (
        <PanelEditorModal
          panel={showPanelModal === 'edit' ? detail : null}
          onSaved={(saved) => {
            setShowPanelModal(null);
            refreshAll(saved.id);
          }}
          onPhotoChanged={(updated) => {
            setDetail(updated);
            setPanels((prev) =>
              prev.map((p) =>
                p.id === updated.id ? { ...p, photo_path: updated.photo_path } : p
              )
            );
          }}
          onDeleted={() => {
            setShowPanelModal(null);
            refreshAll(null);
          }}
          onClose={() => setShowPanelModal(null)}
        />
      )}

      {breakerModalState && detail && (
        <BreakerEditorModal
          panel={detail}
          allPanels={panels}
          breaker={breakerModalState.breaker}
          initialSlot={breakerModalState.slot}
          initialHalf={breakerModalState.half}
          initialBusSection={breakerModalState.busSection}
          onSaved={() => {
            setBreakerModalState(null);
            refreshAll(detail.id);
          }}
          onDeleted={() => {
            setBreakerModalState(null);
            refreshAll(detail.id);
          }}
          onClose={() => setBreakerModalState(null)}
        />
      )}

      {showPrintDirectory && detail && (
        <PrintDirectory
          panel={detail}
          onClose={() => setShowPrintDirectory(false)}
        />
      )}

      {showQrLabel && detail && (
        <QrLabelModal
          title={detail.name}
          subtitle={detail.location || (detail.main_amperage ? `${detail.main_amperage}A` : undefined)}
          hashPath={`#panel=${detail.id}`}
          onClose={() => setShowQrLabel(false)}
        />
      )}
    </div>
  );
}
