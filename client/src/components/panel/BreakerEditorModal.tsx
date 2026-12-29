import { FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, PlugZap, Trash2, X } from 'lucide-react';
import {
  createBreaker,
  deleteBreaker,
  getBreakerLoads,
  updateBreaker,
} from '../../api/panels';
import { ApiError } from '../../api/client';
import {
  BREAKER_CATEGORIES,
  Breaker,
  BreakerLoadsResponse,
  BusSection,
  CircuitVoltage,
  ConductorMaterial,
  DEVICE_ROLE_LABELS,
  DeviceRole,
  GroundedState,
  PanelDetail,
  PanelSummary,
  ProtectionType,
  RESIDENTIAL_AMP_PRESETS,
  SlotClaim,
  UpsertBreakerInput,
  WIRE_GAUGE_PRESETS,
  getCircuitLoadStatus,
} from '../../types/panel';
import { DUTY_CYCLE_SHORT_LABELS, formatAmps } from '../../types/floor';
import {
  BreakerGeometryMode,
  defaultSlotsForMode,
  detectBreakerGeometryMode,
  formatSlotSummary,
} from '../../utils/panelGeometry';
import { Modal } from '../ui/Modal';

interface BreakerEditorModalProps {
  panel: PanelDetail;
  allPanels: PanelSummary[];
  breaker: Breaker | null;
  initialSlot?: number;
  initialHalf?: 'A' | 'B';
  initialBusSection?: BusSection;
  onSaved: () => void;
  onDeleted: () => void;
  onClose: () => void;
}

function recommendedWireGauge(amps: number | null, role: DeviceRole): string {
  if (
    role === 'blank' ||
    role === 'spare' ||
    role === 'surge_protector' ||
    !amps ||
    amps <= 0
  ) {
    return '';
  }
  if (amps <= 15) return '14 AWG';
  if (amps <= 20) return '12 AWG';
  if (amps <= 30) return '10 AWG';
  if (amps <= 40) return '8 AWG';
  if (amps <= 60) return '6 AWG';
  if (amps <= 80) return '4 AWG';
  if (amps <= 100) return '2 AWG';
  if (amps <= 125) return '1/0 AWG';
  if (amps <= 150) return '2/0 AWG';
  if (amps <= 200) return '4/0 AWG';
  return '';
}

function isExactPresetAmp(val: string): boolean {
  return RESIDENTIAL_AMP_PRESETS.some((p) => String(p) === val);
}

export function BreakerEditorModal({
  panel,
  allPanels,
  breaker,
  initialSlot = 1,
  initialHalf = 'A',
  initialBusSection = 'main',
  onSaved,
  onDeleted,
  onClose,
}: BreakerEditorModalProps) {
  const isEdit = breaker !== null;
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const isSplitColumns = panel.phase_layout === 'split_columns';

  const initialMode: BreakerGeometryMode = breaker
    ? detectBreakerGeometryMode(breaker, panel)
    : initialHalf === 'B' ||
        panel.breakers.some((b) =>
          b.slots.some(
            (s) => s.slot_number === initialSlot && s.half_slot !== initialHalf
          )
        )
      ? 'tandem'
      : isSplitColumns && initialBusSection === 'upper'
        ? '2p_horizontal'
        : '1p_full';

  const initialSlots: SlotClaim[] = breaker
    ? breaker.slots
    : defaultSlotsForMode(
        panel,
        initialMode,
        initialSlot,
        initialMode === 'quad_2p' ? 'B' : initialHalf
      );

  const [geometryMode, setGeometryMode] = useState<BreakerGeometryMode>(initialMode);

  const [slots, setSlots] = useState<SlotClaim[]>(initialSlots);
  const [slotInput, setSlotInput] = useState<string>(() =>
    String(initialSlots[0]?.slot_number ?? initialSlot)
  );

  const [busSection, setBusSection] = useState<BusSection>(
    breaker?.bus_section ??
      (panel.bus_type === 'split_bus' ? initialBusSection : 'main')
  );
  const [label, setLabel] = useState(breaker?.label ?? '');
  const [amperage, setAmperage] = useState<string>(
    isEdit
      ? breaker.amperage !== null
        ? String(breaker.amperage)
        : ''
      : '20'
  );
  const [isCustomAmp, setIsCustomAmp] = useState<boolean>(
    () =>
      isEdit &&
      breaker.amperage !== null &&
      !RESIDENTIAL_AMP_PRESETS.includes(breaker.amperage as never)
  );
  const [deviceRole, setDeviceRole] = useState<DeviceRole>(
    breaker?.device_role ?? 'branch'
  );
  const [protectionType, setProtectionType] = useState<ProtectionType>(
    breaker?.protection_type ?? 'standard'
  );
  const [targetPanelId, setTargetPanelId] = useState<string>(
    breaker?.target_panel_id ?? ''
  );
  const [handleTieGroup, setHandleTieGroup] = useState<string>(
    breaker?.handle_tie_group ?? ''
  );
  const [circuitVoltage, setCircuitVoltage] = useState<string>(
    isEdit
      ? breaker.circuit_voltage ?? ''
      : initialMode === '2p_horizontal'
        ? '240V'
        : '120V'
  );
  const [wireGauge, setWireGauge] = useState<string>(
    isEdit ? breaker.wire_gauge ?? '' : recommendedWireGauge(20, 'branch')
  );
  const [wireGaugeTouched, setWireGaugeTouched] = useState<boolean>(isEdit);
  const [conductorMaterial, setConductorMaterial] = useState<ConductorMaterial>(
    breaker?.conductor_material ?? 'copper'
  );
  const [isGrounded, setIsGrounded] = useState<GroundedState>(
    breaker?.is_grounded ?? 'unknown'
  );
  const [isGeneratorBacked, setIsGeneratorBacked] = useState(
    breaker?.is_generator_backed ?? false
  );
  const [category, setCategory] = useState(breaker?.category ?? 'general');
  const [color, setColor] = useState(breaker?.color ?? '#3b82f6');
  const [isOn, setIsOn] = useState(breaker?.is_on ?? true);
  const [notes, setNotes] = useState(breaker?.notes ?? '');

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loads, setLoads] = useState<BreakerLoadsResponse | null>(null);
  const [loadsLoading, setLoadsLoading] = useState(false);
  const [loadsError, setLoadsError] = useState<string | null>(null);
  const customAmpInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!breaker || breaker.device_role === 'blank') {
      setLoads(null);
      setLoadsError(null);
      return;
    }
    let active = true;
    setLoadsLoading(true);
    setLoadsError(null);
    getBreakerLoads(breaker.id)
      .then((res) => {
        if (active) {
          setLoads(res);
          setLoadsError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setLoads(null);
          setLoadsError(
            err instanceof ApiError ? err.message : 'Failed to load circuit accessories.'
          );
        }
      })
      .finally(() => {
        if (active) setLoadsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [breaker]);

  const anchorSlot = slots[0]?.slot_number ?? initialSlot;
  const anchorHalf = slots[0]?.half_slot ?? initialHalf;

  const occupiedBySlotHalf = useMemo(() => {
    const map = new Map<string, Breaker>();
    for (const b of panel.breakers) {
      if (breaker && b.id === breaker.id) continue;
      for (const s of b.slots) {
        map.set(`${s.slot_number}:${s.half_slot}`, b);
      }
    }
    return map;
  }, [panel.breakers, breaker]);

  const selectedSlotKeys = useMemo(
    () => new Set(slots.map((s) => `${s.slot_number}:${s.half_slot}`)),
    [slots]
  );

  const slotConflicts = useMemo(() => {
    const list: { slotLabel: string; ownerLabel: string }[] = [];
    for (const claim of slots) {
      const owner = occupiedBySlotHalf.get(`${claim.slot_number}:${claim.half_slot}`);
      if (owner) {
        list.push({
          slotLabel: `${claim.slot_number}${claim.half_slot}`,
          ownerLabel: owner.label.trim() || 'existing breaker',
        });
      }
    }
    return list;
  }, [slots, occupiedBySlotHalf]);

  function handleModeChange(nextMode: BreakerGeometryMode) {
    setGeometryMode(nextMode);
    const nextHalf = nextMode === 'quad_2p' ? 'B' : anchorHalf;
    const nextSlots = defaultSlotsForMode(panel, nextMode, anchorSlot, nextHalf);
    setSlots(nextSlots);
    const resultingAnchor = nextSlots[0]?.slot_number ?? anchorSlot;
    setSlotInput(String(resultingAnchor));
    if (panel.bus_type === 'split_bus' && panel.split_upper_slots) {
      setBusSection(resultingAnchor <= panel.split_upper_slots ? 'upper' : 'lower');
    }
    if (nextMode === '2p_vertical' || nextMode === '2p_horizontal' || nextMode === 'quad_2p') {
      if (circuitVoltage === '120V') setCircuitVoltage('240V');
    } else if (nextMode === '1p_full' || nextMode === 'tandem') {
      if (circuitVoltage === '240V' || circuitVoltage === '120/240V') {
        setCircuitVoltage('120V');
      }
    }
  }

  function applyAnchorSlot(
    nextSlot: number,
    nextHalf: 'A' | 'B' = anchorHalf,
    syncInputText = true
  ) {
    const safeSlot = Math.max(1, Math.min(panel.total_slots, nextSlot));
    const nextSlots = defaultSlotsForMode(panel, geometryMode, safeSlot, nextHalf);
    setSlots(nextSlots);
    const resultingAnchor = nextSlots[0]?.slot_number ?? safeSlot;
    if (syncInputText) {
      setSlotInput(String(resultingAnchor));
    }
    if (panel.bus_type === 'split_bus' && panel.split_upper_slots) {
      setBusSection(resultingAnchor <= panel.split_upper_slots ? 'upper' : 'lower');
    }
  }

  function handleAmperageChange(nextAmpStr: string) {
    setAmperage(nextAmpStr);
    if (!wireGaugeTouched && deviceRole !== 'blank') {
      const parsed = Number.parseInt(nextAmpStr, 10);
      setWireGauge(recommendedWireGauge(Number.isFinite(parsed) ? parsed : null, deviceRole));
    }
  }

  function handleDeviceRoleChange(nextRole: DeviceRole) {
    setDeviceRole(nextRole);
    if (nextRole === 'blank') {
      setAmperage('');
      setIsCustomAmp(false);
      setWireGauge('');
      setCircuitVoltage('');
      setIsGeneratorBacked(false);
    } else if (!wireGaugeTouched) {
      const parsed = Number.parseInt(amperage, 10);
      setWireGauge(recommendedWireGauge(Number.isFinite(parsed) ? parsed : null, nextRole));
    }
  }

  function derivedPoles(): 1 | 2 | 3 {
    if (geometryMode === '1p_full' || geometryMode === 'tandem') return 1;
    if (geometryMode === '3p_vertical') return 3;
    return 2;
  }

  function handleCategoryChange(nextCat: string) {
    setCategory(nextCat);
    const found = BREAKER_CATEGORIES.find((c) => c.value === nextCat);
    if (found) setColor(found.color);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!label.trim()) {
      setError('Circuit label is required.');
      return;
    }

    const parsedSlot = Number.parseInt(slotInput, 10);
    const clampedSlot = Number.isFinite(parsedSlot)
      ? Math.max(1, Math.min(panel.total_slots, parsedSlot))
      : anchorSlot;
    const effectiveSlots =
      clampedSlot !== anchorSlot
        ? defaultSlotsForMode(panel, geometryMode, clampedSlot, anchorHalf)
        : slots;
    const effectiveBusSection: BusSection =
      panel.bus_type === 'split_bus'
        ? clampedSlot !== anchorSlot && panel.split_upper_slots
          ? (effectiveSlots[0]?.slot_number ?? clampedSlot) <= panel.split_upper_slots
            ? 'upper'
            : 'lower'
          : busSection
        : 'main';

    const parsedAmps =
      deviceRole === 'blank' || !amperage.trim()
        ? null
        : Number.parseInt(amperage, 10);

    const payload: UpsertBreakerInput = {
      bus_section: effectiveBusSection,
      handle_tie_group: handleTieGroup.trim() ? handleTieGroup.trim() : null,
      poles: derivedPoles(),
      amperage: parsedAmps,
      circuit_voltage:
        deviceRole === 'blank' || !circuitVoltage
          ? null
          : (circuitVoltage as CircuitVoltage),
      wire_gauge:
        deviceRole === 'blank' || !wireGauge.trim() ? null : wireGauge.trim(),
      conductor_material: conductorMaterial,
      is_grounded: isGrounded,
      is_generator_backed: deviceRole === 'blank' ? false : isGeneratorBacked,
      protection_type: protectionType,
      device_role: deviceRole,
      target_panel_id:
        deviceRole === 'subpanel_feeder' && targetPanelId ? targetPanelId : null,
      label: label.trim(),
      category,
      color,
      is_on: isOn,
      notes,
      slots: effectiveSlots,
    };

    setSaving(true);
    try {
      if (isEdit) {
        await updateBreaker(breaker.id, payload);
      } else {
        await createBreaker(panel.id, payload);
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save breaker.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!breaker) return;
    setSaving(true);
    setError(null);
    try {
      await deleteBreaker(breaker.id);
      onDeleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete breaker.');
      setSaving(false);
    }
  }

  const otherPanels = allPanels.filter(
    (p) =>
      p.id !== panel.id &&
      (p.status === 'active' || p.id === breaker?.target_panel_id)
  );
  const preservedMissingTarget =
    Boolean(breaker?.target_panel_id) &&
    !otherPanels.some((p) => p.id === breaker?.target_panel_id);

  return (
    <Modal
      titleId={titleId}
      onClose={onClose}
      preventClose={saving}
      maxWidthClass="max-w-2xl"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-lg font-semibold">
          {isEdit
            ? `Edit Circuit: ${breaker.label || `Slot #${anchorSlot}`}`
            : `Add Circuit at Slot #${anchorSlot}`}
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

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Slot & Geometry */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor={`${baseId}-geometry`} className="mb-1 block text-xs font-medium">
                Breaker Geometry
              </label>
              <select
                id={`${baseId}-geometry`}
                value={geometryMode}
                onChange={(e) => handleModeChange(e.target.value as BreakerGeometryMode)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                  <option value="1p_full">1-Pole (Full Slot)</option>
                  {isSplitColumns ? (
                    <>
                      <option value="2p_horizontal">2-Pole Horizontal (L+R)</option>
                      {(geometryMode === '2p_vertical' ||
                        (isEdit && initialMode === '2p_vertical')) && (
                        <option value="2p_vertical">2-Pole Vertical (Legacy / Non-240V)</option>
                      )}
                      {(geometryMode === '3p_vertical' ||
                        (isEdit && initialMode === '3p_vertical')) && (
                        <option value="3p_vertical">3-Pole Vertical</option>
                      )}
                    </>
                  ) : (
                    <>
                      <option value="2p_vertical">2-Pole Vertical (240V)</option>
                      <option value="3p_vertical">3-Pole Vertical</option>
                    </>
                  )}
                  <option value="tandem">Tandem / Twin (Half-Slot)</option>
                  {(!isSplitColumns ||
                    geometryMode === 'quad_2p' ||
                    (isEdit && initialMode === 'quad_2p')) && (
                    <option value="quad_2p">Quad Inner 2-Pole (1B+3A)</option>
                  )}
                </select>
              </div>

              <div>
                <label htmlFor={`${baseId}-slot`} className="mb-1 block text-xs font-medium">
                  Primary Slot #
                </label>
                <input
                  id={`${baseId}-slot`}
                  type="number"
                  min={1}
                  max={panel.total_slots}
                  value={slotInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSlotInput(val);
                    if (val.trim() === '') return;
                    const parsed = Number.parseInt(val, 10);
                    if (
                      Number.isFinite(parsed) &&
                      parsed >= 1 &&
                      parsed <= panel.total_slots
                    ) {
                      applyAnchorSlot(parsed, anchorHalf, false);
                    }
                  }}
                  onBlur={() => {
                    const parsed = Number.parseInt(slotInput, 10);
                    applyAnchorSlot(
                      Number.isFinite(parsed) ? parsed : anchorSlot,
                      anchorHalf,
                      true
                    );
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>

              {geometryMode === 'tandem' ? (
                <div>
                  <label htmlFor={`${baseId}-tandem-half`} className="mb-1 block text-xs font-medium">
                    Tandem Half
                  </label>
                  <select
                    id={`${baseId}-tandem-half`}
                    value={anchorHalf}
                    onChange={(e) =>
                      applyAnchorSlot(anchorSlot, e.target.value as 'A' | 'B')
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                  >
                    <option value="A">Top Half (A)</option>
                    <option value="B">Bottom Half (B)</option>
                  </select>
                </div>
              ) : geometryMode === 'quad_2p' ? (
                <div>
                  <label htmlFor={`${baseId}-quad-pattern`} className="mb-1 block text-xs font-medium">
                    Quad Pattern
                  </label>
                  <select
                    id={`${baseId}-quad-pattern`}
                    value={slots[0]?.half_slot ?? 'B'}
                    onChange={(e) => {
                      const firstHalf = e.target.value as 'A' | 'B';
                      const nextSlots = defaultSlotsForMode(
                        panel,
                        'quad_2p',
                        anchorSlot,
                        firstHalf
                      );
                      setSlots(nextSlots);
                      setSlotInput(String(nextSlots[0]?.slot_number ?? anchorSlot));
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                  >
                    <option value="B">Inner Pair ({anchorSlot}B + next A)</option>
                    <option value="A">Alternating ({anchorSlot}A + next B)</option>
                  </select>
                </div>
              ) : (
                <div>
                  <span className="mb-1 block text-xs font-medium">Claimed Slots</span>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-mono text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                    {Array.from(new Set(slots.map((s) => s.slot_number))).join(' & ')}
                  </div>
                </div>
              )}
            </div>

            {panel.bus_type === 'split_bus' && (
              <div className="mt-2.5 flex items-center gap-3 text-xs">
                <span className="font-medium text-slate-500">Split-Bus Section:</span>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="radio"
                    name="busSection"
                    checked={busSection === 'upper'}
                    onChange={() => setBusSection('upper')}
                  />
                  Upper Bus (1–{panel.split_upper_slots})
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="radio"
                    name="busSection"
                    checked={busSection === 'lower'}
                    onChange={() => setBusSection('lower')}
                  />
                  Lower Bus ({(panel.split_upper_slots ?? 0) + 1}–{panel.total_slots})
                </label>
              </div>
            )}
            {panel.bus_type === 'split_bus' &&
              deviceRole === 'lower_bus_main' &&
              busSection !== 'upper' && (
                <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                  <strong>Lower-Bus Main</strong> must be in the{' '}
                  <strong>Upper Bus (1–{panel.split_upper_slots})</strong> because it feeds power
                  from the upper bus down to the lower bus. If this breaker is physically in slots{' '}
                  {Array.from(new Set(slots.map((s) => s.slot_number))).join('–')}, close this modal,
                  open <strong>Panel Settings</strong>, and increase{' '}
                  <strong>Upper Bus Slots</strong> first.
                </p>
              )}

            {/* Compact Slot Occupancy Picker & Conflict Status */}
            <div className="mt-3 border-t border-slate-200 pt-2.5 dark:border-slate-800">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
                  <span className="font-medium text-slate-600 dark:text-slate-300">
                    Slot Occupancy
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-xs border border-emerald-500/60 bg-emerald-500/20" />
                    Free
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-xs border border-amber-500/60 bg-amber-500/25" />
                    Half
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-xs bg-slate-400/50 dark:bg-slate-600" />
                    Occupied
                  </span>
                </div>
                {slotConflicts.length > 0 ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-red-600 dark:text-red-400">
                    <AlertTriangle className="h-3 w-3" />
                    Conflict on #{formatSlotSummary(slots)}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3 w-3" />
                    Slots #{formatSlotSummary(slots)} available
                  </span>
                )}
              </div>

              <div className="grid grid-cols-5 sm:grid-cols-10 gap-1">
                {Array.from({ length: panel.total_slots }, (_, idx) => idx + 1).map((slotNum) => {
                  const occA = occupiedBySlotHalf.get(`${slotNum}:A`);
                  const occB = occupiedBySlotHalf.get(`${slotNum}:B`);
                  const isFull = Boolean(occA && occB);
                  const isHalf = Boolean((occA && !occB) || (!occA && occB));
                  const openHalf: 'A' | 'B' = occA ? 'B' : 'A';
                  const isChosen =
                    selectedSlotKeys.has(`${slotNum}:A`) || selectedSlotKeys.has(`${slotNum}:B`);
                  const hasConflictHere =
                    (selectedSlotKeys.has(`${slotNum}:A`) && Boolean(occA)) ||
                    (selectedSlotKeys.has(`${slotNum}:B`) && Boolean(occB));

                  const occTitle = isFull
                    ? `Slot ${slotNum}: Occupied (${occA === occB ? occA!.label || 'Existing' : `${occA!.label || 'A'} / ${occB!.label || 'B'}`})`
                    : isHalf
                      ? `Slot ${slotNum}${openHalf} free (${(occA ?? occB)!.label || 'Half occupied'})`
                      : `Slot ${slotNum}: Free`;

                  return (
                    <button
                      key={slotNum}
                      type="button"
                      disabled={isFull}
                      aria-label={occTitle}
                      aria-pressed={isChosen}
                      title={occTitle}
                      onClick={() => {
                        if (isHalf && !isEdit && geometryMode === '1p_full') {
                          setGeometryMode('tandem');
                          const nextSlots = defaultSlotsForMode(panel, 'tandem', slotNum, openHalf);
                          setSlots(nextSlots);
                          setSlotInput(String(slotNum));
                          if (panel.bus_type === 'split_bus' && panel.split_upper_slots) {
                            setBusSection(slotNum <= panel.split_upper_slots ? 'upper' : 'lower');
                          }
                          return;
                        }
                        const targetHalf = isHalf
                          ? openHalf
                          : geometryMode === 'quad_2p'
                            ? slots[0]?.half_slot ?? 'B'
                            : geometryMode === 'tandem'
                              ? anchorHalf
                              : 'A';
                        applyAnchorSlot(slotNum, targetHalf, true);
                      }}
                      className={`rounded-md border px-1 py-1 text-[10px] font-mono leading-none transition ${
                        hasConflictHere
                          ? 'border-red-500 bg-red-500/20 text-red-700 ring-1 ring-red-500 dark:text-red-200'
                          : isChosen
                            ? 'border-amber-500 bg-amber-500/20 font-bold text-amber-700 ring-1 ring-amber-500 dark:text-amber-300'
                            : isFull
                              ? 'cursor-not-allowed border-slate-200 bg-slate-200/70 text-slate-400 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-500'
                              : isHalf
                                ? 'border-amber-500/50 bg-amber-500/10 text-amber-700 hover:border-amber-500 dark:text-amber-300'
                                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:border-emerald-500 dark:text-emerald-300'
                      }`}
                    >
                      {isHalf ? `${slotNum}${openHalf}` : slotNum}
                    </button>
                  );
                })}
              </div>

              {slotConflicts.length > 0 && (
                <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-600 dark:text-red-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>
                    Slot conflict at{' '}
                    {slotConflicts.map((c) => `${c.slotLabel} (${c.ownerLabel})`).join(', ')}.
                    Choose an open slot or switch to Tandem if sharing a half-slot.
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Label, Amps & Role */}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor={`${baseId}-label`} className="mb-1 block text-xs font-medium">
                Circuit Label
              </label>
              <input
                id={`${baseId}-label`}
                type="text"
                required
                aria-required="true"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Kitchen Outlets, Fridge, HVAC Condenser..."
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <div>
              <label htmlFor={`${baseId}-amp-preset`} className="mb-1 block text-xs font-medium">
                Amperage
              </label>
              <div className="flex gap-1.5">
                <select
                  id={`${baseId}-amp-preset`}
                  value={
                    isCustomAmp || !isExactPresetAmp(amperage) ? 'custom' : amperage
                  }
                  onChange={(e) => {
                    if (e.target.value === 'custom') {
                      setIsCustomAmp(true);
                      requestAnimationFrame(() => {
                        customAmpInputRef.current?.focus();
                        customAmpInputRef.current?.select();
                      });
                    } else {
                      setIsCustomAmp(false);
                      handleAmperageChange(e.target.value);
                    }
                  }}
                  disabled={deviceRole === 'blank'}
                  className="w-1/2 rounded-lg border border-slate-300 bg-slate-50 px-2 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {RESIDENTIAL_AMP_PRESETS.map((amp) => (
                    <option key={amp} value={String(amp)}>
                      {amp}A
                    </option>
                  ))}
                  <option value="custom">Custom</option>
                </select>
                <input
                  ref={customAmpInputRef}
                  type="number"
                  aria-label="Custom amperage"
                  min={1}
                  max={1000}
                  disabled={deviceRole === 'blank'}
                  value={amperage}
                  onChange={(e) => handleAmperageChange(e.target.value)}
                  placeholder="Amps"
                  className="w-1/2 rounded-lg border border-slate-300 bg-slate-50 px-2 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor={`${baseId}-role`} className="mb-1 block text-xs font-medium">
                Device Role
              </label>
              <select
                id={`${baseId}-role`}
                value={deviceRole}
                onChange={(e) => handleDeviceRoleChange(e.target.value as DeviceRole)}
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                {(Object.keys(DEVICE_ROLE_LABELS) as DeviceRole[]).map((role) => (
                  <option key={role} value={role}>
                    {DEVICE_ROLE_LABELS[role]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={`${baseId}-protection`} className="mb-1 block text-xs font-medium">
                Protection Type
              </label>
              <select
                id={`${baseId}-protection`}
                value={protectionType}
                onChange={(e) => setProtectionType(e.target.value as ProtectionType)}
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="standard">Standard Thermal-Mag</option>
                <option value="gfci">GFCI</option>
                <option value="afci">AFCI</option>
                <option value="dual">Dual Function (AFCI+GFCI)</option>
                <option value="gfep">GFEP (Equipment)</option>
              </select>
            </div>

            <div>
              <label htmlFor={`${baseId}-category`} className="mb-1 block text-xs font-medium">
                Category &amp; Color
              </label>
              <div className="flex gap-1.5">
                <select
                  id={`${baseId}-category`}
                  value={category}
                  onChange={(e) => handleCategoryChange(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-2 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {BREAKER_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <input
                  type="color"
                  aria-label="Circuit color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="h-9 w-9 cursor-pointer rounded-lg border border-slate-300 bg-transparent p-0.5 dark:border-slate-700"
                />
              </div>
            </div>
          </div>

          {deviceRole === 'subpanel_feeder' && (
            <div>
              <label htmlFor={`${baseId}-target-panel`} className="mb-1 block text-xs font-medium">
                Fed Subpanel
              </label>
              <select
                id={`${baseId}-target-panel`}
                value={targetPanelId}
                onChange={(e) => setTargetPanelId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">— Select Subpanel —</option>
                {preservedMissingTarget && breaker?.target_panel_id && (
                  <option value={breaker.target_panel_id}>
                    {breaker.target_panel_name || breaker.target_panel_id} (archived / inactive)
                  </option>
                )}
                {otherPanels.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.location || p.total_slots + ' spaces'}
                    {p.status !== 'active' ? ` · ${p.status}` : ''})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Electrical / Wiring Metadata */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Conductor &amp; Electrical Details
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              <div>
                <label htmlFor={`${baseId}-voltage`} className="mb-1 block text-xs font-medium">
                  Voltage
                </label>
                <select
                  id={`${baseId}-voltage`}
                  value={circuitVoltage}
                  disabled={deviceRole === 'blank'}
                  onChange={(e) => setCircuitVoltage(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="">Unspecified</option>
                  <option value="120V">120V</option>
                  <option value="240V">240V (2-Wire+G)</option>
                  <option value="120/240V">120/240V (3-Wire+G)</option>
                </select>
              </div>

              <div>
                <label htmlFor={`${baseId}-wire-gauge`} className="mb-1 block text-xs font-medium">
                  Wire Gauge
                </label>
                <select
                  id={`${baseId}-wire-gauge`}
                  value={wireGauge}
                  disabled={deviceRole === 'blank'}
                  onChange={(e) => {
                    setWireGaugeTouched(true);
                    setWireGauge(e.target.value);
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="">Unknown</option>
                  {WIRE_GAUGE_PRESETS.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor={`${baseId}-conductor`} className="mb-1 block text-xs font-medium">
                  Conductor
                </label>
                <select
                  id={`${baseId}-conductor`}
                  value={conductorMaterial}
                  onChange={(e) =>
                    setConductorMaterial(e.target.value as ConductorMaterial)
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="copper">Copper</option>
                  <option value="aluminum">Aluminum</option>
                  <option value="copper_clad">Copper-Clad Al</option>
                  <option value="unknown">Unknown</option>
                </select>
              </div>

              <div>
                <label htmlFor={`${baseId}-ground`} className="mb-1 block text-xs font-medium">
                  Ground Wire
                </label>
                <select
                  id={`${baseId}-ground`}
                  value={isGrounded}
                  onChange={(e) => setIsGrounded(e.target.value as GroundedState)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="yes">Grounded</option>
                  <option value="no">Ungrounded (2-Wire)</option>
                  <option value="unknown">Unknown</option>
                </select>
              </div>
            </div>

            <div className="mt-3 grid gap-3 sm:grid-cols-2 items-center">
              <div>
                <label htmlFor={`${baseId}-mwbc`} className="mb-1 block text-xs font-medium">
                  MWBC Handle-Tie Group (optional)
                </label>
                <input
                  id={`${baseId}-mwbc`}
                  type="text"
                  value={handleTieGroup}
                  onChange={(e) => setHandleTieGroup(e.target.value)}
                  placeholder="e.g. kitchen-mwbc-1"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>

              <div className="flex flex-wrap gap-4 pt-3 sm:pt-4 text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={deviceRole === 'blank'}
                    checked={isGeneratorBacked}
                    onChange={(e) => setIsGeneratorBacked(e.target.checked)}
                    className="h-4 w-4 rounded"
                  />
                  Generator Backed
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isOn}
                    onChange={(e) => setIsOn(e.target.checked)}
                    className="h-4 w-4 rounded"
                  />
                  Breaker ON
                </label>
              </div>
            </div>
          </div>

          {isEdit && deviceRole !== 'blank' && (
            <BreakerLoadsCard
              estimatedLoadAmps={loads?.estimated_load_amps ?? breaker.estimated_load_amps}
              continuousLoadAmps={loads?.continuous_load_amps ?? breaker.continuous_load_amps}
              intermittentLoadAmps={
                loads?.intermittent_load_amps ?? breaker.intermittent_load_amps
              }
              maxTemporaryAmps={loads?.max_temporary_amps ?? breaker.max_temporary_amps}
              necDesignAmps={loads?.nec_design_amps ?? breaker.nec_design_amps}
              connectedPeakAmps={loads?.connected_peak_amps ?? breaker.connected_peak_amps}
              breakerAmpsInput={amperage}
              loads={loads}
              loading={loadsLoading}
              loadsError={loadsError}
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
              placeholder="Cable routing, shared neutral notes, device quirks..."
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500 dark:text-red-300">
              {error}
            </div>
          )}

          {confirmDelete && isEdit && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-300">
              <div className="flex items-center gap-1.5 font-semibold mb-1">
                <AlertTriangle className="h-4 w-4" />
                Confirm Breaker Deletion
              </div>
              <p className="mb-2">
                {panel.status === 'planned' ? (
                  <>
                    Deleting <strong>{breaker.label || 'this breaker'}</strong> will remove its
                    upgrade circuit mappings and unlink{' '}
                    <strong>{breaker.linked_accessory_count}</strong> panel accessories.
                  </>
                ) : (
                  <>
                    Deleting <strong>{breaker.label || 'this breaker'}</strong> will unlink{' '}
                    <strong>{breaker.linked_fixture_count}</strong> floor-plan fixtures and{' '}
                    <strong>{breaker.linked_accessory_count}</strong> panel accessories.
                  </>
                )}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={saving}
                  className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500"
                >
                  Delete Breaker
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  Keep Breaker
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            {isEdit && !confirmDelete ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 px-3 py-2 text-xs font-medium text-red-500 hover:bg-red-500/10 disabled:opacity-50"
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
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
              >
                {saving ? 'Saving...' : isEdit ? 'Save Circuit' : 'Add Circuit'}
              </button>
            </div>
          </div>
        </form>
    </Modal>
  );
}

function BreakerLoadsCard({
  estimatedLoadAmps,
  continuousLoadAmps,
  intermittentLoadAmps,
  maxTemporaryAmps,
  necDesignAmps,
  connectedPeakAmps,
  breakerAmpsInput,
  loads,
  loading,
  loadsError,
}: {
  estimatedLoadAmps: number;
  continuousLoadAmps: number;
  intermittentLoadAmps: number;
  maxTemporaryAmps: number;
  necDesignAmps: number;
  connectedPeakAmps: number;
  breakerAmpsInput: string;
  loads: BreakerLoadsResponse | null;
  loading: boolean;
  loadsError: string | null;
}) {
  const parsedAmps = Number.parseInt(breakerAmpsInput, 10);
  const breakerAmps = Number.isFinite(parsedAmps) && parsedAmps > 0 ? parsedAmps : null;
  const status = getCircuitLoadStatus(estimatedLoadAmps, breakerAmps, necDesignAmps);
  const fixturesWithLoad =
    loads?.fixtures.filter((f) => f.accessories.length > 0 || f.total_load_amps > 0) ?? [];
  const hasLoad = estimatedLoadAmps > 0 || connectedPeakAmps > 0;
  const peakExceedsOperating = connectedPeakAmps > estimatedLoadAmps + 0.005;
  const peakExceedsBreaker = breakerAmps !== null && connectedPeakAmps > breakerAmps;

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5 dark:border-slate-800 dark:bg-slate-950/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
          <PlugZap className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
          Circuit Load Calculation
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
            status.level === 'overload'
              ? 'bg-red-500/15 text-red-700 dark:text-red-300'
              : status.level === 'high'
                ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                : status.level === 'ok'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
          }`}
        >
          {formatAmps(estimatedLoadAmps)}A
          {breakerAmps ? ` / ${breakerAmps}A` : ''}
          {status.pct !== null ? ` (${status.pct}%)` : ''}
        </span>
      </div>

      {breakerAmps !== null && (
        <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
          <div
            className={`h-full rounded-full transition-all ${
              status.level === 'overload'
                ? 'bg-red-500'
                : status.level === 'high'
                  ? 'bg-amber-500'
                  : 'bg-emerald-500'
            }`}
            style={{ width: `${Math.min(100, status.pct ?? 0)}%` }}
          />
          <div
            className="absolute inset-y-0 left-[80%] w-0.5 bg-slate-500/70 dark:bg-slate-400/70"
            title="80% NEC continuous load limit (applies to 3h+ loads)"
          />
        </div>
      )}

      {hasLoad && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-600 dark:text-slate-400 tabular-nums">
          <span>Continuous: {formatAmps(continuousLoadAmps)}A</span>
          <span>Intermittent: {formatAmps(intermittentLoadAmps)}A</span>
          <span>Max Temp: {formatAmps(maxTemporaryAmps)}A</span>
          {continuousLoadAmps > 0 && breakerAmps !== null && (
            <span
              className={
                necDesignAmps > breakerAmps
                  ? 'font-semibold text-amber-700 dark:text-amber-300'
                  : undefined
              }
            >
              NEC design (125% cont): {formatAmps(necDesignAmps)}A / {breakerAmps}A
            </span>
          )}
          {peakExceedsOperating && (
            <span
              className={
                peakExceedsBreaker
                  ? 'text-amber-700 dark:text-amber-300'
                  : undefined
              }
              title="If all temporary loads run simultaneously"
            >
              All-on peak: {formatAmps(connectedPeakAmps)}A
            </span>
          )}
        </div>
      )}

      {loading ? (
        <div className="text-[11px] text-slate-600 dark:text-slate-400">Loading outlet accessories...</div>
      ) : loadsError ? (
        <div className="text-[11px] text-red-700 dark:text-red-300">{loadsError}</div>
      ) : fixturesWithLoad.length === 0 ? (
        <div className="text-[11px] text-slate-600 dark:text-slate-400">
          No outlet accessories or light fixtures contributing load on this circuit.
        </div>
      ) : (
        <div className="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
          {fixturesWithLoad.map((fx) => (
            <div
              key={fx.fixture_id}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex items-center justify-between gap-2 font-medium">
                <span className="truncate">
                  {fx.fixture_name}
                  <span className="ml-1.5 text-[10px] font-normal text-slate-600 dark:text-slate-400">
                    {fx.room_name ? `${fx.room_name} · ` : ''}
                    {fx.floor_name}
                  </span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                  {formatAmps(fx.total_load_amps)}A
                </span>
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {fx.accessories.length > 0 ? (
                  fx.accessories.map((acc) => (
                    <span
                      key={acc.id}
                      className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    >
                      {acc.name} ×{acc.quantity} ({formatAmps(acc.amps * acc.quantity)}A ·{' '}
                      {DUTY_CYCLE_SHORT_LABELS[acc.duty_cycle] ?? acc.duty_cycle})
                    </span>
                  ))
                ) : (
                  <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                    Light fixture (default {formatAmps(fx.total_load_amps)}A · Continuous)
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
