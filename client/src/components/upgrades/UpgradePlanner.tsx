import { FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Copy,
  Filter,
  PackageCheck,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  X,
  Zap,
  AlertTriangle,
  ArrowLeftRight,
} from 'lucide-react';
import { createBreaker, listPanels } from '../../api/panels';
import {
  carryOverAccessory,
  createUpgrade,
  deleteSourceMapping,
  deleteUpgrade,
  getUpgrade,
  listUpgrades,
  updateUpgrade,
  upsertFixtureOverrides,
  upsertUpgradeMappings,
} from '../../api/upgrades';
import { ApiError } from '../../api/client';
import {
  Breaker,
  BusSection,
  PanelRole,
  PanelSummary,
} from '../../types/panel';
import {
  MappingAction,
  NecChecklist,
  UpgradeDetail,
  UpgradeSummary,
} from '../../types/upgrade';
import {
  BreakerGeometryMode,
  detectBreakerGeometryMode,
  findCompatibleFreeSlots,
  findFirstOpenSlot,
  formatSlotSummary,
  getBusSectionForSlot,
  getClaimedHalfSlots,
} from '../../utils/panelGeometry';
import { AccessoriesDrawer } from '../panel/AccessoriesDrawer';
import { BreakerEditorModal } from '../panel/BreakerEditorModal';
import { PanelBoard } from '../panel/PanelBoard';
import { Modal } from '../ui/Modal';
import { CutoverConfirmModal } from './CutoverConfirmModal';
import { CutoverSheetPrint } from './CutoverSheetPrint';
import { ShoppingListModal } from './ShoppingListModal';

interface UpgradePlannerProps {
  readOnly?: boolean;
  onMutatedLiveData?: () => void;
}

const EMPTY_CHECKLIST: NecChecklist = {
  spd_230_67: false,
  ext_disconnect_230_85: false,
  grounding_rods: false,
  permit_pulled: false,
};

function parseChecklist(raw: string | undefined): NecChecklist {
  try {
    const parsed = JSON.parse(raw || '{}');
    return {
      spd_230_67: Boolean(parsed.spd_230_67),
      ext_disconnect_230_85: Boolean(parsed.ext_disconnect_230_85),
      grounding_rods: Boolean(parsed.grounding_rods),
      permit_pulled: Boolean(parsed.permit_pulled),
    };
  } catch {
    return { ...EMPTY_CHECKLIST };
  }
}

function checklistsEqual(a: NecChecklist, b: NecChecklist): boolean {
  return (
    a.spd_230_67 === b.spd_230_67 &&
    a.ext_disconnect_230_85 === b.ext_disconnect_230_85 &&
    a.grounding_rods === b.grounding_rods &&
    a.permit_pulled === b.permit_pulled
  );
}

function sameTargetSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

export function UpgradePlanner({ readOnly = false, onMutatedLiveData }: UpgradePlannerProps) {
  const electricianNotesId = useId();
  const [upgrades, setUpgrades] = useState<UpgradeSummary[]>([]);
  const [activePanels, setActivePanels] = useState<PanelSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<UpgradeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [activePrintModal, setActivePrintModal] = useState<'bom' | 'cutover' | null>(null);
  const [cutoverModalMode, setCutoverModalMode] = useState<
    'cutover' | 'revert' | null
  >(null);

  const [targetBreakerModal, setTargetBreakerModal] = useState<{
    breaker: Breaker | null;
    slot: number;
    half: 'A' | 'B';
    busSection: BusSection;
  } | null>(null);

  // Local editable checklist & notes synced from detail
  const [checklist, setChecklist] = useState<NecChecklist>({ ...EMPTY_CHECKLIST });
  const [electricianNotes, setElectricianNotes] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaSaveStatus, setMetaSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [flushingBeforeOpen, setFlushingBeforeOpen] = useState(false);
  const [unmappedOnly, setUnmappedOnly] = useState(false);
  const [autoMapping, setAutoMapping] = useState(false);
  const [autoMapNotice, setAutoMapNotice] = useState<{
    tone: 'info' | 'warning';
    text: string;
  } | null>(null);
  const [confirmDeleteUpgrade, setConfirmDeleteUpgrade] = useState(false);
  const [deletingUpgrade, setDeletingUpgrade] = useState(false);

  const detailRef = useRef<UpgradeDetail | null>(null);
  detailRef.current = detail;
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const checklistRef = useRef<NecChecklist>(checklist);
  const notesRef = useRef<string>(electricianNotes);
  const pendingMetaPromiseRef = useRef<Promise<boolean> | null>(null);
  const metaSaveSeqRef = useRef(0);
  const refreshSeqRef = useRef(0);
  const mutationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const rowFlushersRef = useRef(new Map<string, () => Promise<boolean>>());

  const enqueueUpgradeMutation = useCallback(
    <T,>(task: () => Promise<T>): Promise<T> => {
      const next = mutationQueueRef.current.then(task, task);
      mutationQueueRef.current = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    },
    []
  );

  const handleRowUpdated = useCallback((updated: UpgradeDetail) => {
    if (updated.id !== selectedIdRef.current) return;
    detailRef.current = updated;
    setDetail(updated);
  }, []);

  const registerRowFlusher = useCallback(
    (sourceBreakerId: string, flusher: (() => Promise<boolean>) | null) => {
      if (flusher) {
        rowFlushersRef.current.set(sourceBreakerId, flusher);
      } else {
        rowFlushersRef.current.delete(sourceBreakerId);
      }
    },
    []
  );

  const refreshAll = useCallback(async (preferId?: string | null) => {
    const seq = ++refreshSeqRef.current;
    if (preferId && preferId !== selectedIdRef.current) {
      pendingMetaPromiseRef.current = null;
    }
    try {
      setError(null);
      await mutationQueueRef.current;
      const [uList, pList] = await Promise.all([
        listUpgrades(),
        listPanels('active'),
      ]);
      if (seq !== refreshSeqRef.current) return;

      setUpgrades(uList);
      setActivePanels(pList);

      const targetId =
        preferId && uList.some((u) => u.id === preferId)
          ? preferId
          : uList[0]?.id ?? null;
      if (targetId !== selectedIdRef.current) {
        pendingMetaPromiseRef.current = null;
      }
      selectedIdRef.current = targetId;
      setSelectedId(targetId);

      if (targetId) {
        const d = await getUpgrade(targetId);
        if (seq !== refreshSeqRef.current) return;
        detailRef.current = d;
        setDetail(d);
        const parsedChecklist = parseChecklist(d.checklist_json);
        checklistRef.current = parsedChecklist;
        notesRef.current = d.electrician_notes;
        setChecklist(parsedChecklist);
        setElectricianNotes(d.electrician_notes);
        setMetaSaveStatus('idle');
      } else {
        detailRef.current = null;
        setDetail(null);
        checklistRef.current = { ...EMPTY_CHECKLIST };
        notesRef.current = '';
        setChecklist({ ...EMPTY_CHECKLIST });
        setElectricianNotes('');
        setMetaSaveStatus('idle');
      }
    } catch (err) {
      if (seq === refreshSeqRef.current) {
        setError(
          err instanceof ApiError ? err.message : 'Failed to load upgrade plans.'
        );
      }
    } finally {
      if (seq === refreshSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    setConfirmDeleteUpgrade(false);
  }, [detail?.id]);

  const persistMeta = useCallback(
    (nextChecklist: NecChecklist, nextNotes: string): Promise<boolean> => {
      const current = detailRef.current;
      if (!current || readOnly) return Promise.resolve(true);

      const targetId = current.id;
      const seq = ++metaSaveSeqRef.current;
      setSavingMeta(true);
      setMetaSaveStatus('saving');
      setError(null);

      const run = enqueueUpgradeMutation(async () => {
        try {
          const latest =
            detailRef.current?.id === targetId ? detailRef.current : current;
          const updated = await updateUpgrade(targetId, {
            name: latest.name,
            status: latest.status === 'ready' ? 'ready' : 'draft',
            target_date: latest.target_date,
            electrician_notes: nextNotes,
            checklist_json: JSON.stringify(nextChecklist),
          });
          if (updated.id === selectedIdRef.current) {
            detailRef.current = updated;
            setDetail(updated);
            if (seq === metaSaveSeqRef.current) {
              setMetaSaveStatus('saved');
            }
          }
          return true;
        } catch (err) {
          if (seq === metaSaveSeqRef.current && targetId === selectedIdRef.current) {
            setError(err instanceof ApiError ? err.message : 'Failed to save checklist.');
            setMetaSaveStatus('idle');
          }
          return false;
        } finally {
          if (seq === metaSaveSeqRef.current) {
            setSavingMeta(false);
          }
        }
      });

      let tracked: Promise<boolean>;
      tracked = run.finally(() => {
        if (pendingMetaPromiseRef.current === tracked) {
          pendingMetaPromiseRef.current = null;
        }
      });
      pendingMetaPromiseRef.current = tracked;

      return tracked;
    },
    [enqueueUpgradeMutation, readOnly]
  );

  const flushPendingChanges = useCallback(async (): Promise<boolean> => {
    if (pendingMetaPromiseRef.current) {
      const ok = await pendingMetaPromiseRef.current;
      if (!ok) return false;
    }

    const latest = detailRef.current;
    const locked =
      readOnly || latest?.status === 'completed' || latest?.status === 'cancelled';
    if (latest && !locked) {
      const latestPersisted = parseChecklist(latest.checklist_json);
      if (
        notesRef.current !== latest.electrician_notes ||
        !checklistsEqual(checklistRef.current, latestPersisted)
      ) {
        const ok = await persistMeta(checklistRef.current, notesRef.current);
        if (!ok) return false;
      }
    }

    for (const fn of rowFlushersRef.current.values()) {
      const ok = await fn();
      if (!ok) return false;
    }
    return true;
  }, [persistMeta, readOnly]);

  async function selectUpgrade(id: string) {
    if (id === selectedId) return;
    const ok = await flushPendingChanges();
    if (!ok) return;
    setConfirmDeleteUpgrade(false);
    pendingMetaPromiseRef.current = null;
    setAutoMapNotice(null);
    selectedIdRef.current = id;
    setSelectedId(id);
    await refreshAll(id);
  }

  async function handleSaveMeta() {
    await persistMeta(checklistRef.current, notesRef.current);
  }

  async function handleOpenCutoverSheet() {
    setFlushingBeforeOpen(true);
    try {
      const ok = await flushPendingChanges();
      if (ok) {
        setActivePrintModal('cutover');
      }
    } finally {
      setFlushingBeforeOpen(false);
    }
  }

  async function handleOpenCutoverModal(mode: 'cutover' | 'revert') {
    if (mode === 'cutover') {
      setFlushingBeforeOpen(true);
      try {
        const ok = await flushPendingChanges();
        if (ok) {
          setCutoverModalMode('cutover');
        }
      } finally {
        setFlushingBeforeOpen(false);
      }
    } else {
      setCutoverModalMode('revert');
    }
  }

  async function handleDeleteUpgrade() {
    if (!detail || autoMapping || deletingUpgrade) return;
    setDeletingUpgrade(true);
    try {
      await deleteUpgrade(detail.id);
      setConfirmDeleteUpgrade(false);
      await refreshAll(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete upgrade.');
    } finally {
      setDeletingUpgrade(false);
    }
  }

  async function handleCarryOverAccessory(sourceAccId: string) {
    if (!detail) return;
    try {
      await carryOverAccessory(detail.id, {
        source_accessory_id: sourceAccId,
        target_breaker_id: null,
      });
      await refreshAll(detail.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to carry over accessory.');
    }
  }

  async function handleOverrideChange(
    fixtureId: string,
    targetBreakerId: string | null
  ) {
    const targetId = detailRef.current?.id;
    if (!targetId) return;
    try {
      await enqueueUpgradeMutation(async () => {
        const updated = await upsertFixtureOverrides(targetId, [
          { fixture_id: fixtureId, target_breaker_id: targetBreakerId },
        ]);
        if (updated.id === selectedIdRef.current) {
          detailRef.current = updated;
          setDetail(updated);
        }
      });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Failed to update fixture assignment.'
      );
    }
  }

  async function handleAutoMap() {
    if (!detail || isLocked || autoMapping || deletingUpgrade) return;
    const targetUpgradeId = detail.id;
    setConfirmDeleteUpgrade(false);
    setAutoMapping(true);
    setError(null);
    setAutoMapNotice(null);

    try {
      const ok = await flushPendingChanges();
      if (!ok) return;

      const latest = detailRef.current;
      if (
        !latest ||
        latest.id !== targetUpgradeId ||
        latest.status === 'completed' ||
        latest.status === 'cancelled'
      ) {
        return;
      }
      const outcome = await enqueueUpgradeMutation(async () => {
        const mappedSourceIds = new Set(
          latest.mappings.map((m) => m.source_breaker_id)
        );
        const mappedTargetIds = new Set(
          latest.mappings
            .map((m) => m.target_breaker_id)
            .filter((id): id is string => Boolean(id))
        );

        const unmappedSources = latest.source_panel.breakers.filter(
          (b) => b.device_role !== 'blank' && !mappedSourceIds.has(b.id)
        );
        if (unmappedSources.length === 0) {
          return {
            matched: 0,
            cloned: 0,
            skipped: [] as string[],
            updated: null as UpgradeDetail | null,
            upsertedOk: true,
          };
        }

        const availableTargets = latest.target_panel.breakers.filter(
          (b) => b.device_role !== 'blank' && !mappedTargetIds.has(b.id)
        );
        const usedTargetIds = new Set<string>(mappedTargetIds);
        const claimedHalfSlots = getClaimedHalfSlots(latest.target_panel);
        let hasLowerBusMain = latest.target_panel.breakers.some(
          (b) => b.device_role === 'lower_bus_main'
        );

        const newMappings: {
          source_breaker_id: string;
          target_breaker_id: string;
          action: MappingAction;
          cutover_notes: string;
        }[] = [];
        const skipped: string[] = [];
        let matched = 0;
        let cloned = 0;

        for (const src of unmappedSources) {
          const srcName = src.label.trim() || `#${formatSlotSummary(src.slots)}`;
          const normalizedLabel = src.label.trim().toLowerCase();

          // 1. Try matching an existing unmapped target breaker
          const matchedTarget = normalizedLabel
            ? availableTargets.find(
                (tb) =>
                  !usedTargetIds.has(tb.id) &&
                  tb.label.trim().toLowerCase() === normalizedLabel &&
                  tb.poles === src.poles &&
                  (src.amperage === null ||
                    tb.amperage === null ||
                    tb.amperage === src.amperage)
              )
            : undefined;

          if (matchedTarget) {
            usedTargetIds.add(matchedTarget.id);
            newMappings.push({
              source_breaker_id: src.id,
              target_breaker_id: matchedTarget.id,
              action: 'move',
              cutover_notes: '',
            });
            matched += 1;
            continue;
          }

          // 2. Otherwise clone onto free compatible target panel slots
          if (src.device_role === 'lower_bus_main') {
            if (latest.target_panel.bus_type !== 'split_bus') {
              skipped.push(
                `${srcName}: Lower-Bus Main cannot be cloned to a non-split-bus panel (retire it instead)`
              );
              continue;
            }
            if (hasLowerBusMain) {
              skipped.push(`${srcName}: Target panel already has a Lower-Bus Main`);
              continue;
            }
          }

          const srcMode = detectBreakerGeometryMode(src, latest.source_panel);
          let modesToTry: BreakerGeometryMode[];
          if (src.poles === 1) {
            modesToTry = srcMode === 'tandem' ? ['tandem', '1p_full'] : ['1p_full'];
          } else if (src.poles === 2) {
            if (
              latest.target_panel.phase_layout === 'split_columns' &&
              latest.target_panel.column_layout !== 'single'
            ) {
              modesToTry = ['2p_horizontal'];
            } else if (srcMode === 'quad_2p') {
              modesToTry = ['quad_2p', '2p_vertical'];
            } else {
              modesToTry = ['2p_vertical'];
            }
          } else {
            modesToTry = ['3p_vertical'];
          }

          let chosenSlots = null;
          let chosenMode: BreakerGeometryMode = modesToTry[0];
          for (const candidateMode of modesToTry) {
            const slots = findCompatibleFreeSlots(
              latest.target_panel,
              claimedHalfSlots,
              candidateMode,
              {
                busSection:
                  src.device_role === 'lower_bus_main' ? 'upper' : undefined,
                allowSamePhase: src.device_role === 'spare',
              }
            );
            if (slots) {
              chosenSlots = slots;
              chosenMode = candidateMode;
              break;
            }
          }

          if (!chosenSlots) {
            skipped.push(`${srcName}: No compatible open slots on target panel`);
            continue;
          }

          const poles: 1 | 2 | 3 =
            chosenMode === '1p_full' || chosenMode === 'tandem'
              ? 1
              : chosenMode === '3p_vertical'
                ? 3
                : 2;
          const busSection = getBusSectionForSlot(
            latest.target_panel,
            chosenSlots[0].slot_number
          );
          const safeTargetPanelId =
            src.device_role === 'subpanel_feeder' &&
            src.target_panel_id &&
            src.target_panel_id !== latest.target_panel.id &&
            activePanels.some((p) => p.id === src.target_panel_id)
              ? src.target_panel_id
              : null;

          try {
            const created = await createBreaker(latest.target_panel.id, {
              bus_section: busSection,
              handle_tie_group: src.handle_tie_group,
              poles,
              amperage: src.amperage,
              circuit_voltage: src.circuit_voltage,
              wire_gauge: src.wire_gauge,
              conductor_material: src.conductor_material,
              is_grounded: src.is_grounded,
              is_generator_backed: src.is_generator_backed,
              protection_type: src.protection_type,
              device_role: src.device_role,
              target_panel_id: safeTargetPanelId,
              label: src.label,
              category: src.category,
              color: src.color,
              is_on: src.is_on,
              notes: src.notes,
              slots: chosenSlots,
            });

            for (const s of created.slots) {
              claimedHalfSlots.add(`${s.slot_number}:${s.half_slot}`);
            }
            if (created.device_role === 'lower_bus_main') {
              hasLowerBusMain = true;
            }

            newMappings.push({
              source_breaker_id: src.id,
              target_breaker_id: created.id,
              action: 'move',
              cutover_notes: '',
            });
            cloned += 1;
          } catch (err) {
            const reason =
              err instanceof ApiError ? err.message : 'Failed to create target breaker';
            skipped.push(`${srcName}: ${reason}`);
          }
        }

        if (newMappings.length === 0) {
          return {
            matched,
            cloned,
            skipped,
            updated: null as UpgradeDetail | null,
            upsertedOk: true,
          };
        }

        try {
          const updated = await upsertUpgradeMappings(targetUpgradeId, newMappings);
          if (updated.id === selectedIdRef.current) {
            detailRef.current = updated;
            setDetail(updated);
          }
          return { matched, cloned, skipped, updated, upsertedOk: true };
        } catch (err) {
          const msg =
            err instanceof ApiError ? err.message : 'Failed to save auto-mapped links.';
          skipped.push(msg);
          return {
            matched,
            cloned,
            skipped,
            updated: null as UpgradeDetail | null,
            upsertedOk: false,
          };
        }
      });

      if (
        targetUpgradeId === selectedIdRef.current &&
        (!outcome.upsertedOk || (outcome.cloned > 0 && !outcome.updated))
      ) {
        await refreshAll(targetUpgradeId);
      }

      if (targetUpgradeId !== selectedIdRef.current) return;

      if (!outcome.upsertedOk) {
        const clonedNote =
          outcome.cloned > 0
            ? ` (${outcome.cloned} cloned breaker(s) were created on the target panel and remain unmapped)`
            : '';
        setError(
          `Failed to save auto-mapped circuit links${clonedNote}: ${outcome.skipped.join('; ')}`
        );
        return;
      }

      const mappedTotal = outcome.matched + outcome.cloned;
      if (mappedTotal === 0 && outcome.skipped.length === 0) {
        setAutoMapNotice({
          tone: 'info',
          text: 'All non-blank source circuits are already mapped.',
        });
      } else if (mappedTotal === 0) {
        setError(`Could not auto-map remaining circuits: ${outcome.skipped.join('; ')}`);
      } else {
        const parts: string[] = [];
        if (outcome.matched > 0) parts.push(`${outcome.matched} matched existing`);
        if (outcome.cloned > 0) parts.push(`${outcome.cloned} cloned to open slots`);
        const base = `Auto-mapped ${mappedTotal} circuit(s) (${parts.join(', ')}).`;
        setAutoMapNotice({
          tone: outcome.skipped.length > 0 ? 'warning' : 'info',
          text:
            outcome.skipped.length > 0
              ? `${base} Skipped ${outcome.skipped.length}: ${outcome.skipped.join('; ')}`
              : base,
        });
      }
    } catch (err) {
      if (targetUpgradeId === selectedIdRef.current) {
        setError(err instanceof ApiError ? err.message : 'Auto-map failed.');
      }
    } finally {
      setAutoMapping(false);
    }
  }

  const isLocked =
    readOnly || detail?.status === 'completed' || detail?.status === 'cancelled';

  const persistedChecklist = useMemo(
    () => parseChecklist(detail?.checklist_json),
    [detail?.checklist_json]
  );

  const isMetaDirty = Boolean(
    detail &&
      !isLocked &&
      (electricianNotes !== detail.electrician_notes ||
        !checklistsEqual(checklist, persistedChecklist))
  );

  const nonBlankSourceBreakers = useMemo(
    () =>
      detail?.source_panel.breakers.filter((b) => b.device_role !== 'blank') ?? [],
    [detail]
  );

  const mappedSourceIds = useMemo(
    () => new Set(detail?.mappings.map((m) => m.source_breaker_id) ?? []),
    [detail]
  );

  const unmappedSourceCount = useMemo(
    () => nonBlankSourceBreakers.filter((b) => !mappedSourceIds.has(b.id)).length,
    [nonBlankSourceBreakers, mappedSourceIds]
  );

  const displayedSourceBreakers = useMemo(
    () =>
      unmappedOnly
        ? nonBlankSourceBreakers.filter((b) => !mappedSourceIds.has(b.id))
        : nonBlankSourceBreakers,
    [unmappedOnly, nonBlankSourceBreakers, mappedSourceIds]
  );

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-slate-600 dark:text-slate-400">
        Loading panel upgrade plans...
      </div>
    );
  }

  const carriedSourceIds = new Set(
    detail?.target_panel.accessories
      .map((a) => a.source_accessory_id)
      .filter((id): id is string => Boolean(id)) ?? []
  );

  return (
    <div className="space-y-4">
      {/* Top Upgrade Selector Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {upgrades.map((u) => {
            const active = u.id === selectedId;
            return (
              <button
                key={u.id}
                type="button"
                onClick={() => selectUpgrade(u.id)}
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                  active
                    ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>{u.name}</span>
                <span
                  className={`rounded-sm px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                    u.status === 'completed'
                      ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-400'
                      : u.status === 'cancelled'
                        ? 'bg-slate-500/20 text-slate-700 dark:text-slate-300'
                        : 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
                  }`}
                >
                  {u.status}
                </span>
              </button>
            );
          })}

          {!readOnly && (
            <button
              type="button"
              disabled={activePanels.length === 0}
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Plan Panel Upgrade
            </button>
          )}
        </div>

        {detail && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={flushingBeforeOpen}
              onClick={() => setActivePrintModal('bom')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <PackageCheck className="h-3.5 w-3.5" />
              Shopping List (BOM)
            </button>

            <button
              type="button"
              disabled={flushingBeforeOpen}
              onClick={handleOpenCutoverSheet}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <Printer className="h-3.5 w-3.5" />
              Cutover Sheet
            </button>

            {!readOnly && detail.status === 'completed' && detail.has_revert_snapshot ? (
              <button
                type="button"
                onClick={() => handleOpenCutoverModal('revert')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Revert Cutover
              </button>
            ) : !isLocked ? (
              <button
                type="button"
                disabled={flushingBeforeOpen}
                onClick={() => handleOpenCutoverModal('cutover')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Execute Cutover
              </button>
            ) : null}

            {!readOnly && detail.status !== 'completed' && !confirmDeleteUpgrade && (
              <button
                type="button"
                disabled={deletingUpgrade || flushingBeforeOpen || autoMapping}
                onClick={() => setConfirmDeleteUpgrade(true)}
                className="rounded-xl border border-red-500/30 p-2 text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
                title="Delete Upgrade Plan"
                aria-label="Delete Upgrade Plan"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {!readOnly && confirmDeleteUpgrade && detail && detail.status !== 'completed' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-600 dark:text-red-300">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              Delete upgrade plan <strong>{detail.name}</strong> and its planned target panel{' '}
              <strong>{detail.target_panel.name}</strong>? This cannot be undone.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={deletingUpgrade || autoMapping || flushingBeforeOpen}
              onClick={() => setConfirmDeleteUpgrade(false)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Keep Plan
            </button>
            <button
              type="button"
              disabled={deletingUpgrade || autoMapping || flushingBeforeOpen}
              onClick={handleDeleteUpgrade}
              className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500 disabled:opacity-50"
            >
              {deletingUpgrade ? 'Deleting...' : 'Delete Upgrade Plan'}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-400">
          {error}
        </div>
      )}

      {!detail ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center dark:border-slate-800 dark:bg-slate-900">
          <ArrowLeftRight className="mx-auto mb-3 h-10 w-10 text-amber-600/80 dark:text-amber-500/80" />
          <h2 className="text-base font-semibold mb-1">No Panel Upgrade Plans Yet</h2>
          <p className="mx-auto mb-5 max-w-md text-xs text-slate-600 dark:text-slate-400">
            Plan a swap from an existing panel (like a Bulldog Pushmatic split-bus) to a modern 200A load center—with side-by-side mapping, BOM, cutover sheet, and atomic fixture remapping.
          </p>
          {!readOnly && (
            <button
              type="button"
              disabled={activePanels.length === 0}
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              {activePanels.length === 0
                ? 'Create an Active Panel First'
                : 'Plan First Panel Upgrade'}
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Drift & Swap Warnings */}
          {detail.unmapped_source_breaker_ids.length > 0 && !isLocked && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-500" />
              <span>
                <strong>{detail.unmapped_source_breaker_ids.length}</strong> source circuit(s) are unmapped. Map or retire every live circuit before executing cutover.
              </span>
            </div>
          )}

          {detail.warnings.length > 0 && (
            <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Swap Guardrails &amp; Warnings ({detail.warnings.length})
              </div>
              {detail.warnings.map((w, i) => (
                <div
                  key={i}
                  className={`rounded-lg px-2.5 py-1.5 text-xs ${
                    w.severity === 'warning'
                      ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
                      : 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
                  }`}
                >
                  {w.message}
                </div>
              ))}
            </div>
          )}

          {/* Side-by-Side Mapping Workspace */}
          <div className="grid gap-6 xl:grid-cols-2 items-start">
            {/* Left: Source Circuits + Mapping Controls */}
            <div className="min-w-0 space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">
                      Source: {detail.source_panel.name}
                    </h3>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      Map each live circuit to a breaker in {detail.target_panel.name} or mark retired.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void flushPendingChanges().then((ok) => {
                          if (ok) setUnmappedOnly((v) => !v);
                        });
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                        unmappedOnly
                          ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Filter className="h-3 w-3" />
                      Unmapped only
                      <span className="rounded-sm bg-slate-200 px-1 py-0.2 text-[10px] font-mono dark:bg-slate-800">
                        {unmappedSourceCount}/{nonBlankSourceBreakers.length}
                      </span>
                    </button>

                    {!isLocked && (
                      <button
                        type="button"
                        disabled={autoMapping || deletingUpgrade || unmappedSourceCount === 0}
                        onClick={() => void handleAutoMap()}
                        title="Match existing unmapped target breakers or clone remaining source circuits onto open target slots"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-700 hover:bg-amber-500/25 disabled:opacity-40 dark:text-amber-300"
                      >
                        <Copy className="h-3 w-3" />
                        {autoMapping ? 'Auto-mapping...' : 'Clone / Auto-map'}
                      </button>
                    )}
                  </div>
                </div>

                {autoMapNotice && (
                  <div
                    className={`mb-3 flex items-start justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                      autoMapNotice.tone === 'warning'
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-200'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    <span>{autoMapNotice.text}</span>
                    <button
                      type="button"
                      onClick={() => setAutoMapNotice(null)}
                      aria-label="Dismiss auto-map summary"
                      className="shrink-0 opacity-70 hover:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <div className="space-y-2.5">
                  {displayedSourceBreakers.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                      {unmappedOnly && nonBlankSourceBreakers.length > 0 ? (
                        <>
                          <p className="mb-2 font-medium text-emerald-700 dark:text-emerald-400">
                            All {nonBlankSourceBreakers.length} source circuit(s) are mapped!
                          </p>
                          <button
                            type="button"
                            onClick={() => setUnmappedOnly(false)}
                            className="rounded-lg border border-slate-300 px-3 py-1 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            Show all circuits
                          </button>
                        </>
                      ) : (
                        <p>No non-blank source circuits found on {detail.source_panel.name}.</p>
                      )}
                    </div>
                  ) : (
                    displayedSourceBreakers.map((src) => (
                      <SourceBreakerMappingRow
                        key={`${detail.id}:${src.id}`}
                        upgrade={detail}
                        sourceBreaker={src}
                        locked={Boolean(isLocked)}
                        enqueueMutation={enqueueUpgradeMutation}
                        registerFlusher={registerRowFlusher}
                        onUpdated={handleRowUpdated}
                        onError={setError}
                      />
                    ))
                  )}
                </div>
              </div>

              {/* Carry Over Existing Accessories */}
              {detail.source_panel.accessories.length > 0 && !isLocked && (
                <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-2">
                    Carry Over Existing Accessories
                  </h3>
                  <div className="space-y-2">
                    {detail.source_panel.accessories.map((acc) => {
                      const already = carriedSourceIds.has(acc.id);
                      return (
                        <div
                          key={acc.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/60"
                        >
                          <span>
                            <strong>{acc.name}</strong> ({acc.accessory_type.replace('_', ' ')})
                          </span>
                          <button
                            type="button"
                            disabled={already}
                            onClick={() => handleCarryOverAccessory(acc.id)}
                            className="rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-700 hover:bg-amber-500/25 disabled:opacity-40 dark:text-amber-400"
                          >
                            {already ? 'Carried Over' : '+ Carry Over'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Split-Circuit Fixture Assignments */}
              {detail.split_fixtures.length > 0 && (
                <div className="rounded-2xl border border-amber-500/40 bg-white p-4 dark:bg-slate-900">
                  <h3 className="text-sm font-semibold mb-1">
                    Split-Circuit Fixture Assignments ({detail.split_fixtures.length})
                  </h3>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 mb-3">
                    Assign every floor-plan fixture on a split circuit to its new target breaker before cutover.
                  </p>
                  <div className="space-y-2">
                    {detail.split_fixtures.map((sf) => (
                      <div
                        key={sf.fixture_id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/60"
                      >
                        <div>
                          <span className="font-semibold">{sf.fixture_name}</span>
                          <span className="ml-2 text-[11px] text-slate-600 dark:text-slate-400">
                            {sf.floor_name}
                            {sf.room_name ? ` · ${sf.room_name}` : ''} (from {sf.source_breaker_label})
                          </span>
                        </div>
                        <select
                          disabled={Boolean(isLocked)}
                          value={
                            sf.is_explicitly_set
                              ? sf.assigned_target_breaker_id ?? '__unassign__'
                              : ''
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!val) return;
                            handleOverrideChange(
                              sf.fixture_id,
                              val === '__unassign__' ? null : val
                            );
                          }}
                          className={`rounded-lg border px-2.5 py-1.5 text-xs dark:bg-slate-900 ${
                            sf.is_explicitly_set
                              ? 'border-emerald-500/50'
                              : 'border-red-500/60'
                          }`}
                        >
                          <option value="">— Select Target Breaker —</option>
                          {sf.candidate_target_breaker_ids.map((tid) => {
                            const tb = detail.target_panel.breakers.find(
                              (b) => b.id === tid
                            );
                            if (!tb) return null;
                            return (
                              <option key={tid} value={tid}>
                                #{formatSlotSummary(tb.slots)} · {tb.label || 'Unnamed'} (
                                {tb.amperage ?? '—'}A)
                              </option>
                            );
                          })}
                          <option value="__unassign__">Leave Unassigned</option>
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* NEC Pre-Swap Code Checklist & Electrician Notes */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <ClipboardCheck className="h-4 w-4 text-amber-600 dark:text-amber-500" />
                    NEC Pre-Swap Code Checklist
                  </div>
                  {!isLocked && (
                    <div className="flex items-center gap-2">
                      {savingMeta ? (
                        <span className="text-[11px] text-slate-600 dark:text-slate-400">Saving...</span>
                      ) : isMetaDirty ? (
                        <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                          Unsaved changes
                        </span>
                      ) : metaSaveStatus === 'saved' ? (
                        <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                          Saved
                        </span>
                      ) : null}
                      <button
                        type="button"
                        disabled={savingMeta || !isMetaDirty}
                        onClick={handleSaveMeta}
                        className="rounded-lg bg-amber-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                      >
                        {savingMeta ? 'Saving...' : 'Save Checklist & Notes'}
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid gap-2 sm:grid-cols-2 text-xs">
                  {(
                    [
                      {
                        key: 'spd_230_67',
                        label: 'Whole-House Type 2 SPD (NEC 230.67)',
                      },
                      {
                        key: 'ext_disconnect_230_85',
                        label: 'Exterior Disconnect / Subpanel N/G Isolation (NEC 230.85)',
                      },
                      {
                        key: 'grounding_rods',
                        label: 'Grounding Electrode System & Bonding',
                      },
                      {
                        key: 'permit_pulled',
                        label: 'Utility / AHJ Permit & Inspection',
                      },
                    ] as const
                  ).map((item) => (
                    <label
                      key={item.key}
                      className="flex items-start gap-2 rounded-lg border border-slate-200 p-2 cursor-pointer dark:border-slate-800"
                    >
                      <input
                        type="checkbox"
                        disabled={Boolean(isLocked)}
                        checked={checklist[item.key]}
                        onChange={(e) => {
                          const nextChecklist = {
                            ...checklistRef.current,
                            [item.key]: e.target.checked,
                          };
                          checklistRef.current = nextChecklist;
                          setChecklist(nextChecklist);
                          void persistMeta(nextChecklist, notesRef.current);
                        }}
                        className="mt-0.5 h-4 w-4"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>

                <div>
                  <label htmlFor={electricianNotesId} className="mb-1 block text-xs font-medium">
                    Electrician Notes (Entry Direction, Conduit, Utility Pull)
                  </label>
                  <textarea
                    id={electricianNotesId}
                    rows={2}
                    disabled={Boolean(isLocked)}
                    value={electricianNotes}
                    onChange={(e) => {
                      notesRef.current = e.target.value;
                      setElectricianNotes(e.target.value);
                    }}
                    onBlur={() => {
                      if (!detail || isLocked) return;
                      if (
                        notesRef.current !== detail.electrician_notes ||
                        !checklistsEqual(checklistRef.current, persistedChecklist)
                      ) {
                        void persistMeta(checklistRef.current, notesRef.current);
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
            </div>

            {/* Right: Planned Target Panel Interactive Designer */}
            <div className="min-w-0 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  Target Panel ({detail.target_panel.status}): {detail.target_panel.name}
                </h3>
                {!isLocked && (
                  <button
                    type="button"
                    onClick={() => {
                      const open = findFirstOpenSlot(detail.target_panel);
                      setTargetBreakerModal({
                        breaker: null,
                        slot: open.slot,
                        half: open.half,
                        busSection: open.busSection,
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Target Breaker
                  </button>
                )}
              </div>

              <PanelBoard
                panel={detail.target_panel}
                warnings={detail.target_panel.warnings}
                readOnly={Boolean(isLocked)}
                onSelectBreaker={(breaker) => {
                  if (isLocked) return;
                  setTargetBreakerModal({
                    breaker,
                    slot: breaker.slots[0]?.slot_number ?? 1,
                    half: breaker.slots[0]?.half_slot ?? 'A',
                    busSection: breaker.bus_section,
                  });
                }}
                onClickEmptySlot={
                  isLocked
                    ? undefined
                    : (slot, half, busSection) => {
                        setTargetBreakerModal({
                          breaker: null,
                          slot,
                          half,
                          busSection,
                        });
                      }
                }
              />

              <AccessoriesDrawer
                key={detail.target_panel.id}
                panel={detail.target_panel}
                readOnly={Boolean(isLocked)}
                onChanged={() => refreshAll(detail.id)}
              />
            </div>
          </div>
        </>
      )}

      {showCreateModal && (
        <CreateUpgradeModal
          activePanels={activePanels}
          onCreated={(created) => {
            setShowCreateModal(false);
            refreshAll(created.id);
          }}
          onClose={() => setShowCreateModal(false)}
        />
      )}

      {targetBreakerModal && detail && (
        <BreakerEditorModal
          panel={detail.target_panel}
          allPanels={activePanels}
          breaker={targetBreakerModal.breaker}
          initialSlot={targetBreakerModal.slot}
          initialHalf={targetBreakerModal.half}
          initialBusSection={targetBreakerModal.busSection}
          onSaved={() => {
            setTargetBreakerModal(null);
            refreshAll(detail.id);
          }}
          onDeleted={() => {
            setTargetBreakerModal(null);
            refreshAll(detail.id);
          }}
          onClose={() => setTargetBreakerModal(null)}
        />
      )}

      {activePrintModal === 'bom' && detail && (
        <ShoppingListModal
          upgradeName={detail.name}
          bom={detail.bom}
          onClose={() => setActivePrintModal(null)}
        />
      )}

      {activePrintModal === 'cutover' && detail && (
        <CutoverSheetPrint
          upgrade={detail}
          onClose={() => setActivePrintModal(null)}
        />
      )}

      {cutoverModalMode && detail && (
        <CutoverConfirmModal
          upgrade={detail}
          mode={cutoverModalMode}
          onCompleted={(updated) => {
            setCutoverModalMode(null);
            refreshAll(updated.id);
            onMutatedLiveData?.();
          }}
          onClose={() => setCutoverModalMode(null)}
        />
      )}
    </div>
  );
}

function SourceBreakerMappingRow({
  upgrade,
  sourceBreaker,
  locked,
  enqueueMutation,
  registerFlusher,
  onUpdated,
  onError,
}: {
  upgrade: UpgradeDetail;
  sourceBreaker: Breaker;
  locked: boolean;
  enqueueMutation: <T>(task: () => Promise<T>) => Promise<T>;
  registerFlusher?: (sourceBreakerId: string, flusher: (() => Promise<boolean>) | null) => void;
  onUpdated: (detail: UpgradeDetail) => void;
  onError: (msg: string | null) => void;
}) {
  const existing = useMemo(
    () => upgrade.mappings.filter((m) => m.source_breaker_id === sourceBreaker.id),
    [upgrade.mappings, sourceBreaker.id]
  );
  const persistedAction: MappingAction = existing[0]?.action ?? 'move';
  const persistedTargets = useMemo(
    () =>
      existing
        .map((m) => m.target_breaker_id)
        .filter((id): id is string => Boolean(id)),
    [existing]
  );
  const persistedNotes = existing[0]?.cutover_notes ?? '';
  const existingKey = useMemo(
    () =>
      existing
        .map(
          (m) =>
            `${m.id}:${m.action}:${m.target_breaker_id ?? ''}:${m.cutover_notes}`
        )
        .join('|'),
    [existing]
  );

  const [action, setAction] = useState<MappingAction>(persistedAction);
  const [targetIds, setTargetIds] = useState<string[]>(persistedTargets);
  const [cutoverNotes, setCutoverNotes] = useState(persistedNotes);
  const [saving, setSaving] = useState(false);

  const actionRef = useRef<MappingAction>(action);
  const targetIdsRef = useRef<string[]>(targetIds);
  const cutoverNotesRef = useRef<string>(cutoverNotes);
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null);
  const persistedRef = useRef({
    isMapped: existing.length > 0,
    action: persistedAction,
    targets: persistedTargets,
    notes: persistedNotes,
    locked,
  });
  persistedRef.current = {
    isMapped: existing.length > 0,
    action: persistedAction,
    targets: persistedTargets,
    notes: persistedNotes,
    locked,
  };

  useEffect(() => {
    const p = persistedRef.current;
    actionRef.current = p.action;
    targetIdsRef.current = p.targets;
    cutoverNotesRef.current = p.notes;
    setAction(p.action);
    setTargetIds(p.targets);
    setCutoverNotes(p.notes);
  }, [upgrade.id, sourceBreaker.id, existingKey]);

  const isMapped = existing.length > 0;
  const hasSameTargets = sameTargetSet(targetIds, persistedTargets);
  const isRowDirty = isMapped
    ? action !== persistedAction || !hasSameTargets || cutoverNotes !== persistedNotes
    : action === 'retire' || targetIds.length > 0 || cutoverNotes.length > 0;
  const hasIncompleteMappedRow =
    !locked && isMapped && action !== 'retire' && targetIds.length === 0;

  const targetChoices = upgrade.target_panel.breakers.filter(
    (b) => b.device_role !== 'blank'
  );

  const saveMapping = useCallback(
    (nextAction: MappingAction, nextTargets: string[], notes: string): Promise<boolean> => {
      if (nextAction !== 'retire' && nextTargets.length === 0) {
        return Promise.resolve(false);
      }

      onError(null);
      setSaving(true);
      const targetUpgradeId = upgrade.id;

      const run = enqueueMutation(async () => {
        try {
          const updated =
            nextAction === 'retire'
              ? await upsertUpgradeMappings(targetUpgradeId, [
                  {
                    source_breaker_id: sourceBreaker.id,
                    target_breaker_id: null,
                    action: 'retire',
                    cutover_notes: notes,
                  },
                ])
              : await upsertUpgradeMappings(
                  targetUpgradeId,
                  nextTargets.map((tid) => ({
                    source_breaker_id: sourceBreaker.id,
                    target_breaker_id: tid,
                    action: nextAction,
                    cutover_notes: notes,
                  }))
                );

          const nextExisting = updated.mappings.filter(
            (m) => m.source_breaker_id === sourceBreaker.id
          );
          persistedRef.current = {
            isMapped: nextExisting.length > 0,
            action: nextExisting[0]?.action ?? 'move',
            targets: nextExisting
              .map((m) => m.target_breaker_id)
              .filter((id): id is string => Boolean(id)),
            notes: nextExisting[0]?.cutover_notes ?? '',
            locked: persistedRef.current.locked,
          };
          onUpdated(updated);
          return true;
        } catch (err) {
          onError(err instanceof ApiError ? err.message : 'Failed to save mapping.');
          return false;
        } finally {
          setSaving(false);
        }
      });

      let tracked: Promise<boolean>;
      tracked = run.finally(() => {
        if (inFlightSaveRef.current === tracked) {
          inFlightSaveRef.current = null;
        }
      });
      inFlightSaveRef.current = tracked;

      return tracked;
    },
    [upgrade.id, sourceBreaker.id, enqueueMutation, onUpdated, onError]
  );

  useEffect(() => {
    if (!registerFlusher) return;
    const flushRow = async (): Promise<boolean> => {
      if (inFlightSaveRef.current) {
        const ok = await inFlightSaveRef.current;
        if (!ok) return false;
      }
      const p = persistedRef.current;
      if (p.locked) return true;

      const curAction = actionRef.current;
      const curTargets = targetIdsRef.current;
      const curNotes = cutoverNotesRef.current;
      const sameTargets = sameTargetSet(curTargets, p.targets);
      const dirty = p.isMapped
        ? curAction !== p.action || !sameTargets || curNotes !== p.notes
        : curAction === 'retire' || curTargets.length > 0;
      if (!dirty) return true;
      if (curAction !== 'retire' && curTargets.length === 0) {
        if (p.isMapped) {
          onError(
            `Circuit #${formatSlotSummary(sourceBreaker.slots)} (${sourceBreaker.label || 'Unnamed Circuit'}) has no target breaker selected. Pick a target breaker or click Unmap before continuing.`
          );
          return false;
        }
        return true;
      }
      return saveMapping(curAction, curTargets, curNotes);
    };

    registerFlusher(sourceBreaker.id, flushRow);
    return () => registerFlusher(sourceBreaker.id, null);
  }, [registerFlusher, sourceBreaker.id, sourceBreaker.label, sourceBreaker.slots, saveMapping, onError]);

  function clearMapping(): Promise<boolean> {
    onError(null);
    setSaving(true);
    const targetUpgradeId = upgrade.id;

    const run = enqueueMutation(async () => {
      try {
        const updated = await deleteSourceMapping(targetUpgradeId, sourceBreaker.id);
        persistedRef.current = {
          isMapped: false,
          action: 'move',
          targets: [],
          notes: '',
          locked: persistedRef.current.locked,
        };
        actionRef.current = 'move';
        targetIdsRef.current = [];
        cutoverNotesRef.current = '';
        onUpdated(updated);
        return true;
      } catch (err) {
        onError(err instanceof ApiError ? err.message : 'Failed to clear mapping.');
        return false;
      } finally {
        setSaving(false);
      }
    });

    let tracked: Promise<boolean>;
    tracked = run.finally(() => {
      if (inFlightSaveRef.current === tracked) {
        inFlightSaveRef.current = null;
      }
    });
    inFlightSaveRef.current = tracked;

    return tracked;
  }

  return (
    <div
      className={`rounded-xl border p-3 text-xs space-y-2 ${
        isMapped
          ? 'border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950/60'
          : 'border-amber-500/50 bg-amber-500/5'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono font-bold text-amber-700 dark:text-amber-400">
            #{formatSlotSummary(sourceBreaker.slots)}
          </span>
          <span className="font-semibold">
            {sourceBreaker.label || 'Unnamed Circuit'}
          </span>
          <span className="text-slate-600 dark:text-slate-400">
            ({sourceBreaker.amperage ?? '—'}A {sourceBreaker.poles}P)
          </span>
          {sourceBreaker.handle_tie_group && (
            <span className="rounded-sm bg-purple-500/15 px-1.5 py-0.2 text-[10px] font-semibold text-purple-700 dark:text-purple-300">
              MWBC: {sourceBreaker.handle_tie_group}
            </span>
          )}
          {sourceBreaker.conductor_material === 'aluminum' && (
            <span className="rounded-sm bg-amber-500/20 px-1.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
              AL
            </span>
          )}
          {sourceBreaker.is_grounded === 'no' && (
            <span className="rounded-sm bg-slate-500/20 px-1.5 text-[10px] text-slate-700 dark:text-slate-300">
              2-Wire
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {!locked && saving && (
            <span className="text-[10px] text-slate-600 dark:text-slate-400">Saving...</span>
          )}
          {!locked && !saving && isRowDirty && (
            <span className="text-[10px] font-medium text-amber-700 dark:text-amber-400">
              Unsaved
            </span>
          )}
          <span
            className={`rounded-sm px-1.5 py-0.5 text-[10px] font-bold uppercase ${
              isMapped
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                : 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
            }`}
          >
            {isMapped ? existing[0].action : 'Unmapped'}
          </span>
        </div>
      </div>

      {!locked && (
        <div className="grid gap-2 sm:grid-cols-[100px_minmax(0,1fr)_auto] items-center">
          <select
            value={action}
            disabled={saving}
            onChange={(e) => {
              const nextAct = e.target.value as MappingAction;
              actionRef.current = nextAct;
              setAction(nextAct);
              if (nextAct === 'retire') {
                targetIdsRef.current = [];
                setTargetIds([]);
                void saveMapping('retire', [], cutoverNotesRef.current);
              } else if (nextAct !== 'split') {
                const nextTargets =
                  targetIdsRef.current.length > 1
                    ? [targetIdsRef.current[0]]
                    : targetIdsRef.current;
                if (nextTargets !== targetIdsRef.current) {
                  targetIdsRef.current = nextTargets;
                  setTargetIds(nextTargets);
                }
                if (nextTargets.length > 0) {
                  void saveMapping(nextAct, nextTargets, cutoverNotesRef.current);
                }
              } else if (targetIdsRef.current.length > 0) {
                void saveMapping('split', targetIdsRef.current, cutoverNotesRef.current);
              }
            }}
            className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="move">Move (1→1)</option>
            <option value="split">Split (1→N)</option>
            <option value="merge">Merge (N→1)</option>
            <option value="retire">Retire</option>
          </select>

          {action === 'retire' ? (
            <div className="text-[11px] italic text-slate-600 dark:text-slate-400">
              Circuit will be decommissioned on cutover
            </div>
          ) : action === 'split' ? (
            <SplitTargetPicker
              targetChoices={targetChoices}
              selectedIds={targetIds}
              disabled={saving}
              onToggle={(tid, checked) => {
                const next = checked
                  ? targetIdsRef.current.includes(tid)
                    ? targetIdsRef.current
                    : [...targetIdsRef.current, tid]
                  : targetIdsRef.current.filter((id) => id !== tid);
                targetIdsRef.current = next;
                setTargetIds(next);
                if (next.length > 0) {
                  void saveMapping('split', next, cutoverNotesRef.current);
                }
              }}
            />
          ) : (
            <select
              value={targetIds[0] ?? ''}
              disabled={saving}
              onChange={(e) => {
                const tid = e.target.value;
                const next = tid ? [tid] : [];
                targetIdsRef.current = next;
                setTargetIds(next);
                if (tid) {
                  void saveMapping(actionRef.current, next, cutoverNotesRef.current);
                }
              }}
              className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">— Pick Target Breaker —</option>
              {targetChoices.map((tb) => (
                <option key={tb.id} value={tb.id}>
                  #{formatSlotSummary(tb.slots)} · {tb.label || 'Unnamed'} (
                  {tb.amperage ?? '—'}A {tb.poles}P)
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={saving || !isRowDirty || (action !== 'retire' && targetIds.length === 0)}
              onClick={() => void saveMapping(action, targetIds, cutoverNotes)}
              className="rounded-lg bg-amber-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-500/30 disabled:opacity-40 dark:text-amber-300"
            >
              Save
            </button>
            {isMapped && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void clearMapping()}
                className="rounded-lg border border-slate-300 px-2 py-1.5 text-[11px] text-slate-600 hover:text-red-600 dark:border-slate-700 dark:text-slate-400 dark:hover:text-red-400"
              >
                Unmap
              </button>
            )}
          </div>
        </div>
      )}

      {hasIncompleteMappedRow && (
        <div className="text-[11px] text-amber-700 dark:text-amber-400">
          Select a target breaker or click Unmap to save.
        </div>
      )}

      {!locked && (
        <input
          type="text"
          value={cutoverNotes}
          disabled={saving}
          onChange={(e) => {
            cutoverNotesRef.current = e.target.value;
            setCutoverNotes(e.target.value);
          }}
          onBlur={() => {
            if (
              cutoverNotesRef.current !== persistedNotes &&
              (actionRef.current === 'retire' || targetIdsRef.current.length > 0)
            ) {
              void saveMapping(
                actionRef.current,
                targetIdsRef.current,
                cutoverNotesRef.current
              );
            }
          }}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              cutoverNotesRef.current !== persistedNotes &&
              (actionRef.current === 'retire' || targetIdsRef.current.length > 0)
            ) {
              e.currentTarget.blur();
            }
          }}
          placeholder="Cutover note (e.g., Top entry short wire — land in upper 10 slots)"
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] dark:border-slate-800 dark:bg-slate-900"
        />
      )}
    </div>
  );
}

function SplitTargetPicker({
  targetChoices,
  selectedIds,
  disabled,
  onToggle,
}: {
  targetChoices: Breaker[];
  selectedIds: string[];
  disabled: boolean;
  onToggle: (targetId: string, checked: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  if (targetChoices.length === 0) {
    return (
      <span className="text-[11px] text-slate-600 dark:text-slate-400">
        Add breakers to target panel first
      </span>
    );
  }

  const selectedBreakers = selectedIds
    .map((id) => targetChoices.find((b) => b.id === id))
    .filter((b): b is Breaker => Boolean(b));

  const query = filterText.trim().toLowerCase();
  const filteredChoices = query
    ? targetChoices.filter((tb) => {
        const slotStr = formatSlotSummary(tb.slots).toLowerCase();
        const labelStr = (tb.label || 'unnamed').toLowerCase();
        return slotStr.includes(query) || labelStr.includes(query);
      })
    : targetChoices;

  return (
    <div ref={containerRef} className="relative space-y-1.5">
      <div className="flex flex-wrap items-center gap-1">
        {selectedBreakers.map((tb) => (
          <span
            key={tb.id}
            className="inline-flex items-center gap-1 rounded-md border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-800 dark:text-amber-300"
          >
            <span>
              #{formatSlotSummary(tb.slots)} {tb.label || 'Unnamed'}
            </span>
            {!disabled && (
              <button
                type="button"
                aria-label={`Remove ${tb.label || `Slot #${formatSlotSummary(tb.slots)}`}`}
                onClick={() => onToggle(tb.id, false)}
                className="rounded-xs hover:text-red-500"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        ))}

        <button
          type="button"
          disabled={disabled}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <span>
            {selectedBreakers.length > 0
              ? `Edit targets (${selectedBreakers.length})`
              : 'Pick targets...'}
          </span>
          <ChevronDown className="h-3 w-3" />
        </button>
      </div>

      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-3rem)] rounded-xl border border-slate-200 bg-white p-2 shadow-xl dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 dark:border-slate-700 dark:bg-slate-950">
            <Search className="h-3 w-3 text-slate-500 dark:text-slate-400" />
            <input
              type="text"
              autoFocus
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter by slot or label..."
              className="w-full bg-transparent text-[11px] outline-none placeholder:text-slate-500 dark:placeholder:text-slate-400"
            />
          </div>

          <div className="max-h-48 space-y-1 overflow-y-auto pr-0.5">
            {filteredChoices.length === 0 ? (
              <p className="py-3 text-center text-[11px] text-slate-600 dark:text-slate-400">
                No matching target breakers.
              </p>
            ) : (
              filteredChoices.map((tb) => {
                const checked = selectedIds.includes(tb.id);
                return (
                  <label
                    key={tb.id}
                    className={`flex items-center gap-2 rounded-lg px-2 py-1 text-[11px] cursor-pointer ${
                      checked
                        ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={checked}
                      onChange={(e) => onToggle(tb.id, e.target.checked)}
                    />
                    <span className="truncate">
                      #{formatSlotSummary(tb.slots)} · {tb.label || 'Unnamed'} (
                      {tb.amperage ?? '—'}A)
                    </span>
                  </label>
                );
              })
            )}
          </div>

          <div className="mt-1.5 flex justify-end border-t border-slate-200 pt-1.5 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function CreateUpgradeModal({
  activePanels,
  onCreated,
  onClose,
}: {
  activePanels: PanelSummary[];
  onCreated: (created: UpgradeDetail) => void;
  onClose: () => void;
}) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [name, setName] = useState('200A Panel Upgrade');
  const [sourcePanelId, setSourcePanelId] = useState(activePanels[0]?.id ?? '');
  const [targetName, setTargetName] = useState('New 200A Main Panel');
  const [targetRole, setTargetRole] = useState<PanelRole>('main_service');
  const [targetAmps, setTargetAmps] = useState('200');
  const [targetSlots, setTargetSlots] = useState('40');
  const [targetManufacturer, setTargetManufacturer] = useState('Square D QO');
  const [plugOnNeutral, setPlugOnNeutral] = useState(true);
  const [targetDate, setTargetDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);

    try {
      const created = await createUpgrade({
        name: name.trim(),
        source_panel_id: sourcePanelId,
        target_date: targetDate || null,
        electrician_notes: '',
        checklist_json: JSON.stringify({
          spd_230_67: true,
          ext_disconnect_230_85: targetRole === 'subpanel',
          grounding_rods: true,
          permit_pulled: false,
        }),
        target_panel: {
          name: targetName.trim(),
          location: '',
          panel_role: targetRole,
          bus_type: 'main_breaker',
          breaker_style: 'toggle',
          column_layout: 'odd_even',
          phase_layout: 'alternating_rows',
          plug_on_neutral: plugOnNeutral,
          total_slots: Number.parseInt(targetSlots, 10) || 40,
          split_upper_slots: null,
          main_amperage: Number.parseInt(targetAmps, 10) || 200,
          voltage: '120/240V',
          manufacturer: targetManufacturer.trim(),
          model_number: '',
          notes: '',
          sort_order: 0,
        },
      });
      onCreated(created);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create upgrade plan.');
      setSaving(false);
    }
  }

  return (
    <Modal
      titleId={titleId}
      onClose={onClose}
      preventClose={saving}
      maxWidthClass="max-w-lg"
    >
      <div className="mb-4 flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <Zap className="h-5 w-5 text-amber-600 dark:text-amber-500" />
          <h2 id={titleId} className="text-base font-semibold">
            Plan Panel Upgrade / Swap
          </h2>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={onClose}
          aria-label="Close"
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label htmlFor={`${baseId}-name`} className="mb-1 block text-xs font-medium">
            Upgrade Plan Name
          </label>
          <input
            id={`${baseId}-name`}
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-source-panel`} className="mb-1 block text-xs font-medium">
              Source Panel to Replace
            </label>
            <select
              id={`${baseId}-source-panel`}
              value={sourcePanelId}
              onChange={(e) => setSourcePanelId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              {activePanels.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.breaker_style}, {p.total_slots} spaces)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-target-date`} className="mb-1 block text-xs font-medium">
              Target Date (optional)
            </label>
            <input
              id={`${baseId}-target-date`}
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
            Target Replacement Panel
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div>
              <label htmlFor={`${baseId}-target-name`} className="mb-1 block text-[11px] font-medium">
                Panel Name
              </label>
              <input
                id={`${baseId}-target-name`}
                type="text"
                required
                value={targetName}
                onChange={(e) => setTargetName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor={`${baseId}-target-mfg`} className="mb-1 block text-[11px] font-medium">
                Manufacturer / Series
              </label>
              <input
                id={`${baseId}-target-mfg`}
                type="text"
                value={targetManufacturer}
                onChange={(e) => setTargetManufacturer(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-3">
            <div>
              <label htmlFor={`${baseId}-target-role`} className="mb-1 block text-[11px] font-medium">
                Role (NEC 230.85)
              </label>
              <select
                id={`${baseId}-target-role`}
                value={targetRole}
                onChange={(e) => setTargetRole(e.target.value as PanelRole)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="main_service">Main Service</option>
                <option value="subpanel">Subpanel (Ext Disc)</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${baseId}-target-amps`} className="mb-1 block text-[11px] font-medium">
                Main Amps
              </label>
              <input
                id={`${baseId}-target-amps`}
                type="number"
                value={targetAmps}
                onChange={(e) => setTargetAmps(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor={`${baseId}-target-slots`} className="mb-1 block text-[11px] font-medium">
                Spaces
              </label>
              <input
                id={`${baseId}-target-slots`}
                type="number"
                step={2}
                value={targetSlots}
                onChange={(e) => setTargetSlots(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={plugOnNeutral}
              onChange={(e) => setPlugOnNeutral(e.target.checked)}
              className="h-4 w-4"
            />
            Plug-On Neutral (PoN) Bus Bar
          </label>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-400">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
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
            {saving ? 'Creating...' : 'Create Upgrade Plan'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
